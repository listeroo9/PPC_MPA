import ipaddress
import re
import secrets
import uuid

from django.apps import apps
from django.conf import settings
from django.contrib.auth.hashers import check_password, get_hasher, identify_hasher
from django.db import transaction
from django.db.models import Q
from django.utils.dateparse import parse_datetime
from django.utils import timezone

from apps.domain.models import AuditLog, Notification, Role, User
from apps.domain.services.notifications import create_notification

from .models import LoginMfaChallenge, RefreshTokenSession, UserEmailVerification
from .passwords import hash_password, verify_password
from .services import (
    invalidate_identity_challenges,
    invalidate_login_mfa_challenges,
    normalize_email,
)


class IdentityOperationError(Exception):
    pass


class EmergencyRecoveryError(IdentityOperationError):
    def __init__(self, detail, reason):
        super().__init__(detail)
        self.reason = reason


_TEST_ACCOUNT_AUDIT_ACTIONS = {
    "admin_emergency_recovery",
    "admin_password_reset",
    "password_changed",
    "password_reset_by_admin",
    "user_activated",
    "user_created",
    "user_deactivated",
    "user_email_changed",
    "user_permanently_deleted",
    "user_profile_updated",
    "user_role_changed",
    "user_suspended",
}
_TEST_ACCOUNT_NOTIFICATION_TYPES = {
    "account_role_changed",
    "admin_emergency_recovery",
    "password_reset_by_admin",
}


def _is_synthetic_test_account(email):
    local_part, _, domain = email.lower().partition("@")
    if domain.endswith((".invalid", ".test")):
        return True
    return (
        domain in {"example.com", "verification.example.com"}
        and re.match(
            r"^(?:mfa|phase\d+[a-z0-9]*|probe|test|x)[-_]",
            local_part,
        )
        is not None
    )


def _domain_user_references(user_id):
    references = []
    for model in apps.get_models():
        if model in {User, AuditLog, Notification}:
            continue
        for field in model._meta.fields:
            if getattr(getattr(field, "remote_field", None), "model", None) is User:
                count = model.objects.filter(**{field.attname: user_id}).count()
                if count:
                    references.append(f"{model._meta.db_table}.{field.name}")
    return references


def _foreign_key_history_exists(queryset, model, excluded_fields):
    return any(
        queryset.filter(**{f"{field.attname}__isnull": False}).exists()
        for field in model._meta.fields
        if field.many_to_one
        and field.name not in excluded_fields
        and getattr(getattr(field, "remote_field", None), "model", None) is not User
    )


def _assert_no_meaningful_user_history(target):
    domain_references = _domain_user_references(target.user_id)
    if domain_references:
        raise IdentityOperationError(
            "This account is linked to domain history and cannot be permanently deleted. Deactivate it instead."
        )

    synthetic_account = _is_synthetic_test_account(target.email)
    notifications = Notification.objects.filter(recipient_user_id=target.user_id)
    if notifications.exists():
        has_non_test_notifications = notifications.exclude(
            notification_type__in=_TEST_ACCOUNT_NOTIFICATION_TYPES
        ).exists()
        if (
            not synthetic_account
            or has_non_test_notifications
            or _foreign_key_history_exists(
                notifications,
                Notification,
                {"recipient_user"},
            )
        ):
            raise IdentityOperationError(
                "This account has notification history and cannot be permanently deleted. Deactivate it instead."
            )

    account_audits = AuditLog.objects.filter(
        Q(actor_user_id=target.user_id)
        | Q(entity_type="user", entity_id=target.user_id)
    )
    if not account_audits.exists():
        return
    if not synthetic_account or _foreign_key_history_exists(
        account_audits,
        AuditLog,
        {"actor_user"},
    ):
        raise IdentityOperationError(
            "This account has audit history and cannot be permanently deleted. Deactivate it instead."
        )

    safe_audit_rows = account_audits.filter(
        entity_type="user",
        entity_id=target.user_id,
        action__in=_TEST_ACCOUNT_AUDIT_ACTIONS,
    )
    if account_audits.exclude(pk__in=safe_audit_rows.values("pk")).exists():
        raise IdentityOperationError(
            "This account has audit history that cannot be classified as test-only. Deactivate it instead."
        )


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


def _verify_emergency_recovery_key(recovery_key):
    encoded_hash = getattr(settings, "EMERGENCY_RECOVERY_KEY_HASH", "")
    if not encoded_hash:
        raise EmergencyRecoveryError(
            "Emergency recovery is unavailable.",
            "recovery_key_not_configured",
        )
    try:
        hasher = identify_hasher(encoded_hash)
        if hasher.algorithm != get_hasher().algorithm:
            raise ValueError("Recovery-key hash must use the current password hasher.")
        hasher.decode(encoded_hash)
        if hasher.must_update(encoded_hash):
            raise ValueError("Recovery-key hash must be rotated.")
    except (AttributeError, IndexError, KeyError, TypeError, ValueError, OverflowError):
        raise EmergencyRecoveryError(
            "Emergency recovery is unavailable.",
            "recovery_key_configuration_invalid",
        ) from None
    return check_password(recovery_key, encoded_hash)


def _write_emergency_recovery_audit(
    *,
    actor_id,
    target_id,
    status,
    reason,
    request_ip=None,
    reactivation_not_before=None,
):
    now = timezone.now()
    metadata = {"result": status.lower(), "reason": reason}
    if reactivation_not_before is not None:
        metadata["reactivation_not_before"] = reactivation_not_before.isoformat()
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user_id=actor_id,
        action="admin_emergency_recovery",
        entity_type="user",
        entity_id=target_id,
        status=status,
        module="Identity",
        target_label="Admin account",
        details=(
            "Emergency Admin recovery completed."
            if status == "Success"
            else "Emergency Admin recovery was rejected."
        ),
        metadata=metadata,
        ip_address=request_ip,
        severity="high",
        created_at=now,
    )
    return now


def record_emergency_recovery_failure(
    *,
    actor_id,
    target_id,
    reason,
    request_ip=None,
):
    _write_emergency_recovery_audit(
        actor_id=actor_id,
        target_id=target_id,
        status="Failure",
        reason=reason,
        request_ip=request_ip,
    )


@transaction.atomic
def emergency_recover_admin(
    *,
    actor_id,
    target_id,
    current_password,
    recovery_key,
    confirm_target,
    request_ip=None,
):
    if not confirm_target:
        raise EmergencyRecoveryError(
            "Explicitly confirm the target Admin account.",
            "target_confirmation_missing",
        )

    active_admin_ids = _lock_active_admin_ids()
    locked_users = {
        user.user_id: user
        for user in User.objects.select_for_update()
        .select_related("role")
        .filter(pk__in={actor_id, target_id})
        .order_by("user_id")
    }
    actor = locked_users.get(actor_id)
    if (
        actor is None
        or actor.status != "active"
        or actor.role_code != "admin"
        or actor.must_change_password
        or actor.user_id not in active_admin_ids
    ):
        raise EmergencyRecoveryError(
            "Emergency recovery is not available for this account.",
            "actor_not_eligible",
        )

    password_is_valid = verify_password(current_password, actor.password_hash)
    key_is_valid = _verify_emergency_recovery_key(recovery_key)
    if not password_is_valid or not key_is_valid:
        raise EmergencyRecoveryError(
            "Emergency recovery credentials are invalid.",
            "credentials_invalid",
        )

    if actor.user_id == target_id:
        raise EmergencyRecoveryError(
            "You cannot use emergency recovery on your own account.",
            "self_recovery_rejected",
        )

    target = locked_users.get(target_id)
    if target is None:
        raise User.DoesNotExist
    if target.role_code != "admin":
        raise EmergencyRecoveryError(
            "Emergency recovery is only available for another Admin account.",
            "target_not_admin",
        )
    if target.status != "active" or target.must_change_password:
        raise EmergencyRecoveryError(
            "The target Admin account is not eligible for emergency recovery.",
            "target_not_active",
        )

    now = timezone.now()
    temporary_password = secrets.token_urlsafe(24)
    target.status = "suspended"
    target.password_hash = hash_password(temporary_password)
    target.must_change_password = True
    target.updated_at = now
    target.save(
        update_fields=[
            "status",
            "password_hash",
            "must_change_password",
            "updated_at",
        ]
    )
    invalidate_identity_challenges(target.user_id)
    revoke_all_refresh_sessions(target.user_id, revoked_at=now)
    reactivation_not_before = (
        now + settings.SIMPLE_JWT["ACCESS_TOKEN_LIFETIME"]
    )
    _write_emergency_recovery_audit(
        actor_id=actor.user_id,
        target_id=target.user_id,
        status="Success",
        reason="recovery_completed",
        request_ip=request_ip,
        reactivation_not_before=reactivation_not_before,
    )
    event_id = uuid.uuid4()
    create_notification(
        recipient_user_id=target.user_id,
        notification_type="admin_emergency_recovery",
        title="Emergency account recovery",
        message=(
            "Emergency recovery was performed on your account. It remains suspended "
            "pending independent owner verification."
        ),
        deduplication_key=f"admin-emergency-recovery:{event_id}:{target.user_id}",
        created_at=now,
    )
    other_admin_ids = User.objects.filter(
        status="active",
        role__role_code="admin",
    ).exclude(user_id=actor.user_id).values_list("user_id", flat=True)
    for admin_id in other_admin_ids:
        create_notification(
            recipient_user_id=admin_id,
            notification_type="admin_emergency_recovery",
            title="Emergency Admin recovery completed",
            message=(
                f"An Admin account ({target.email}) was suspended during emergency "
                "recovery and requires independent owner verification."
            ),
            deduplication_key=f"admin-emergency-recovery:{event_id}:{admin_id}",
            created_at=now,
        )
    return target, temporary_password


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
    invalidate_login_mfa_challenges(user.user_id)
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
    email = normalize_email(email)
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
    UserEmailVerification.objects.create(user_id=target.user_id)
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
def permanently_delete_managed_user(
    *,
    actor_id,
    user_id,
    current_password,
):
    _lock_active_admin_ids()
    try:
        actor = User.objects.select_for_update(of=("self",)).get(pk=actor_id)
        target = (
            User.objects.select_for_update(of=("self",))
            .select_related("role")
            .defer("password_hash")
            .get(pk=user_id)
        )
    except User.DoesNotExist:
        raise

    if (
        actor.status != "active"
        or actor.must_change_password
        or actor.role_code != "admin"
    ):
        raise IdentityOperationError("An active Admin account is required.")
    if actor.user_id == target.user_id:
        raise IdentityOperationError("You cannot permanently delete your own account.")
    if not verify_password(current_password, actor.password_hash):
        raise IdentityOperationError("The current Admin password is incorrect.")

    if target.role_code == "admin":
        remaining_active_admins = User.objects.filter(
            status="active",
            must_change_password=False,
            role__role_code="admin",
        ).exclude(pk=target.pk)
        if not remaining_active_admins.exists():
            raise IdentityOperationError(
                "The last active usable Admin account cannot be deleted."
            )

    _assert_no_meaningful_user_history(target)

    target_email = target.email
    target_role = target.role_code
    target_id = target.user_id

    if _is_synthetic_test_account(target_email):
        AuditLog.objects.filter(
            Q(actor_user_id=target_id)
            | Q(entity_type="user", entity_id=target_id)
        ).delete()
        Notification.objects.filter(recipient_user_id=target_id).delete()

    RefreshTokenSession.objects.filter(user_id=target_id).delete()
    LoginMfaChallenge.objects.filter(user_id=target_id).delete()
    UserEmailVerification.objects.filter(user_id=target_id).delete()
    target.delete()

    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action="user_permanently_deleted",
        entity_type="user",
        entity_id=target_id,
        status="Success",
        module="Identity",
        target_label="User account",
        details=f"Permanently deleted account {target_email}.",
        metadata={"target_email": target_email, "target_role": target_role},
        created_at=timezone.now(),
    )


@transaction.atomic
def update_managed_user(
    *,
    actor,
    user_id,
    display_name=None,
    email=None,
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
    if email is not None:
        email = normalize_email(email)
        if User.objects.filter(email__iexact=email).exclude(pk=target.pk).exists():
            raise IdentityOperationError("An account with this email already exists.")
    if role_code is not None and role_code not in {"admin", "staff"}:
        raise IdentityOperationError("Role must be Admin or Staff.")
    if status is not None and status not in {"active", "inactive", "suspended"}:
        raise IdentityOperationError("Select a valid account status.")
    if display_name is None and email is None and role_code is None and status is None:
        raise IdentityOperationError("Provide at least one account field to update.")

    role_changed = role_code is not None and role_code != target.role_code
    status_changed = status is not None and status != target.status
    name_changed = display_name is not None and display_name != target.display_name
    email_changed = email is not None and email != normalize_email(target.email)

    if status == "active":
        recovery = AuditLog.objects.filter(
            entity_type="user",
            entity_id=target.user_id,
            action="admin_emergency_recovery",
            status="Success",
        ).order_by("-created_at").first()
        if recovery is not None:
            reactivation_not_before = recovery.metadata.get(
                "reactivation_not_before"
            )
            if not isinstance(reactivation_not_before, str):
                raise IdentityOperationError(
                    "Cannot safely reactivate this account because its recovery safety deadline is unavailable."
                )
            reactivation_not_before = parse_datetime(reactivation_not_before)
            if (
                reactivation_not_before is None
                or timezone.is_naive(reactivation_not_before)
            ):
                raise IdentityOperationError(
                    "Cannot safely reactivate this account because its recovery safety deadline is invalid."
                )
            if reactivation_not_before > timezone.now():
                raise IdentityOperationError(
                    "Wait for the target Admin's existing access tokens to expire before reactivation."
                )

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
    if email_changed:
        target.email = email
        fields_to_update.append("email")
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

    if role_changed or status_changed:
        invalidate_login_mfa_challenges(target.user_id)
    if email_changed or status_changed and status != "active":
        invalidate_identity_challenges(target.user_id)

    if email_changed:
        UserEmailVerification.objects.update_or_create(
            user_id=target.user_id,
            defaults={
                "email_verified": False,
                "verified_email": None,
                "email_verified_at": None,
            },
        )
        revoke_all_refresh_sessions(target.user_id)
        _write_audit(
            actor=actor,
            target=target,
            action="user_email_changed",
            metadata={"fields": ["email"]},
        )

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
    current_password=None,
    recovery_key=None,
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
    is_admin_target = target.role_code == "admin"
    if is_admin_target:
        if (
            actor.role_code != "admin"
            or actor.status != "active"
            or actor.must_change_password
        ):
            raise IdentityOperationError("Administrator verification failed.")
        password_is_valid = verify_password(
            current_password or "",
            actor.password_hash,
        )
        try:
            recovery_key_is_valid = _verify_emergency_recovery_key(
                recovery_key or ""
            )
        except EmergencyRecoveryError:
            raise IdentityOperationError(
                "Administrator verification failed."
            ) from None
        if not password_is_valid or not recovery_key_is_valid:
            raise IdentityOperationError("Administrator verification failed.")

    target.password_hash = hash_password(temporary_password)
    target.must_change_password = True
    target.save(update_fields=["password_hash", "must_change_password"])
    invalidate_login_mfa_challenges(target.user_id)
    revoke_all_refresh_sessions(target.user_id)
    _write_audit(
        actor=actor,
        target=target,
        action="admin_password_reset" if is_admin_target else "password_reset_by_admin",
        metadata=(
            {
                "target_role": "Admin",
                "recovery_authorized": True,
                "temporary_password_required": True,
            }
            if is_admin_target
            else {"temporary_password_required": True}
        ),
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
