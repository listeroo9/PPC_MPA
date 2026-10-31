import uuid

from django.db import transaction
from django.utils import timezone

from apps.domain.models import AuditLog, Role, User
from apps.domain.services.notifications import create_notification

from .models import RefreshTokenSession
from .passwords import hash_password, verify_password


class IdentityOperationError(Exception):
    pass


def _write_audit(*, actor, target, action, metadata=None):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action=action,
        entity_type="user",
        entity_id=target.user_id,
        status="Success",
        module="Identity",
        target_label="User account",
        details=f"{action.replace('_', ' ').capitalize()}.",
        metadata=metadata or {},
        created_at=timezone.now(),
    )


def revoke_all_refresh_sessions(user_id, *, revoked_at=None):
    return RefreshTokenSession.objects.filter(
        user_id=user_id,
        revoked_at__isnull=True,
    ).update(revoked_at=revoked_at or timezone.now())


def _validate_password(password):
    if len(password) < 8:
        raise IdentityOperationError("Password must be at least 8 characters long.")


@transaction.atomic
def update_my_profile(*, user_id, display_name):
    user = User.objects.select_for_update().get(pk=user_id)
    display_name = display_name.strip()
    if not display_name:
        raise IdentityOperationError("Display name cannot be empty.")
    if len(display_name) > 200:
        raise IdentityOperationError("Display name cannot exceed 200 characters.")
    if user.display_name != display_name:
        user.display_name = display_name
        user.save(update_fields=["display_name"])
        user.refresh_from_db(fields=["updated_at"])
        _write_audit(
            actor=user,
            target=user,
            action="user_profile_updated",
            metadata={"fields": ["display_name"]},
        )
    return user


@transaction.atomic
def change_my_password(
    *,
    user_id,
    current_password,
    new_password,
    confirm_new_password,
):
    user = User.objects.select_for_update().get(pk=user_id)
    if not verify_password(current_password, user.password_hash):
        raise IdentityOperationError("Current password is incorrect.")
    if new_password != confirm_new_password:
        raise IdentityOperationError("New password confirmation does not match.")
    _validate_password(new_password)
    if verify_password(new_password, user.password_hash):
        raise IdentityOperationError("New password must be different from the current password.")

    user.password_hash = hash_password(new_password)
    user.must_change_password = False
    user.save(update_fields=["password_hash", "must_change_password"])
    revoke_all_refresh_sessions(user.user_id)
    _write_audit(actor=user, target=user, action="password_changed")
    return user


@transaction.atomic
def create_managed_user(
    *,
    actor,
    display_name,
    email,
    role_code,
    initial_password,
    status="active",
):
    email = email.strip().lower()
    display_name = display_name.strip()
    if not display_name:
        raise IdentityOperationError("Display name cannot be empty.")
    if len(display_name) > 200:
        raise IdentityOperationError("Display name cannot exceed 200 characters.")
    _validate_password(initial_password)
    if role_code not in {"admin", "staff"}:
        raise IdentityOperationError("Role must be Admin or Staff.")
    if status not in {"active", "inactive", "suspended"}:
        raise IdentityOperationError("Select a valid account status.")
    if User.objects.filter(email__iexact=email).exists():
        raise IdentityOperationError("An account with this email already exists.")

    try:
        role = Role.objects.get(role_code=role_code)
    except Role.DoesNotExist as exc:
        raise IdentityOperationError("The selected role is unavailable.") from exc

    now = timezone.now()
    target = User.objects.create(
        user_id=uuid.uuid4(),
        role=role,
        email=email,
        display_name=display_name,
        password_hash=hash_password(initial_password),
        must_change_password=False,
        status=status,
        created_at=now,
        updated_at=now,
    )
    _write_audit(
        actor=actor,
        target=target,
        action="user_created",
        metadata={"role": role_code, "status": status},
    )
    return target


def _lock_active_admin_ids():
    return list(
        User.objects.select_for_update(of=("self",))
        .filter(status="active", role__role_code="admin")
        .order_by("user_id")
        .values_list("user_id", flat=True)
    )


@transaction.atomic
def update_managed_user(
    *,
    actor,
    user_id,
    display_name=None,
    role_code=None,
    status=None,
):
    active_admin_ids = _lock_active_admin_ids()
    try:
        target = User.objects.select_for_update().select_related("role").get(pk=user_id)
    except User.DoesNotExist:
        raise

    if display_name is not None:
        display_name = display_name.strip()
        if not display_name:
            raise IdentityOperationError("Display name cannot be empty.")
        if len(display_name) > 200:
            raise IdentityOperationError("Display name cannot exceed 200 characters.")
    if role_code is not None and role_code not in {"admin", "staff"}:
        raise IdentityOperationError("Role must be Admin or Staff.")
    if status is not None and status not in {"active", "inactive", "suspended"}:
        raise IdentityOperationError("Select a valid account status.")
    if display_name is None and role_code is None and status is None:
        raise IdentityOperationError("Provide at least one account field to update.")

    role_changed = role_code is not None and role_code != target.role_code
    status_changed = status is not None and status != target.status
    name_changed = display_name is not None and display_name != target.display_name

    if target.user_id == actor.user_id:
        if role_changed:
            raise IdentityOperationError("You cannot change your own role.")
        if status_changed:
            raise IdentityOperationError("You cannot change your own account status.")

    if (
        target.user_id in active_admin_ids
        and (role_code is not None and role_code != "admin"
             or status is not None and status != "active")
        and len(active_admin_ids) <= 1
    ):
        raise IdentityOperationError("The last active Admin account cannot be removed.")

    fields_to_update = []
    previous_role = target.role_code
    previous_status = target.status
    if name_changed:
        target.display_name = display_name
        fields_to_update.append("display_name")
    if role_changed:
        try:
            target.role = Role.objects.get(role_code=role_code)
        except Role.DoesNotExist as exc:
            raise IdentityOperationError("The selected role is unavailable.") from exc
        fields_to_update.append("role")
    if status_changed:
        target.status = status
        fields_to_update.append("status")

    if fields_to_update:
        target.save(update_fields=fields_to_update)
        target.refresh_from_db(fields=["updated_at"])

    if name_changed:
        _write_audit(
            actor=actor,
            target=target,
            action="user_profile_updated",
            metadata={"fields": ["display_name"]},
        )
    if role_changed:
        revoke_all_refresh_sessions(target.user_id)
        _write_audit(
            actor=actor,
            target=target,
            action="user_role_changed",
            metadata={"previous_role": previous_role, "new_role": role_code},
        )
        create_notification(
            recipient_user_id=target.user_id,
            notification_type="account_role_changed",
            title="Account role changed",
            message="An administrator changed your account role.",
            deduplication_key=f"account-role-changed:{target.user_id}:{uuid.uuid4()}",
        )
    if status_changed:
        action = {
            "active": "user_activated",
            "inactive": "user_deactivated",
            "suspended": "user_suspended",
        }[status]
        _write_audit(
            actor=actor,
            target=target,
            action=action,
            metadata={"previous_status": previous_status, "new_status": status},
        )
    if status in {"inactive", "suspended"}:
        revoke_all_refresh_sessions(target.user_id)

    return target


@transaction.atomic
def reset_managed_user_password(
    *,
    actor,
    user_id,
    temporary_password,
    confirm_temporary_password,
):
    _validate_password(temporary_password)
    if temporary_password != confirm_temporary_password:
        raise IdentityOperationError("Temporary password confirmation does not match.")
    try:
        target = User.objects.select_for_update().select_related("role").get(pk=user_id)
    except User.DoesNotExist:
        raise
    if target.user_id == actor.user_id:
        raise IdentityOperationError("You cannot reset your own password through User Management.")
    if target.role_code == "admin" and RefreshTokenSession.objects.filter(
        user_id=target.user_id,
        revoked_at__isnull=True,
        expires_at__gt=timezone.now(),
    ).exists():
        raise IdentityOperationError(
            "Cannot reset an Admin account while it has an active authenticated session."
        )

    target.password_hash = hash_password(temporary_password)
    target.must_change_password = True
    target.save(update_fields=["password_hash", "must_change_password"])
    revoke_all_refresh_sessions(target.user_id)
    _write_audit(
        actor=actor,
        target=target,
        action="password_reset_by_admin",
        metadata={"temporary_password_required": True},
    )
    create_notification(
        recipient_user_id=target.user_id,
        notification_type="password_reset_by_admin",
        title="Password reset by administrator",
        message=(
            "Your password was reset by another administrator. "
            "You must change your temporary password after signing in."
        ),
        deduplication_key=f"password-reset:{target.user_id}:{uuid.uuid4()}",
    )
    return target
