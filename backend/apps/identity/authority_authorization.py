"""Protected Account Authority authorization for Admin-to-Admin account operations (Phase 3E-3A).

Which operations are protected (the target is, or becomes, an Admin):
- suspending, deactivating or reactivating an Admin (any status change of an Admin account);
- demoting an Admin, promoting Staff to Admin (any role change involving Admin);
- creating an Admin account;
- changing ANOTHER Admin's email address (an Admin may still change their own);
- resetting another Admin's password (Phase 3E-3B; this replaces the old recovery-key requirement on that
  routine path);
- permanently deleting an Admin account (Phase 3E-3D; Staff deletion is unchanged). Its audit rows are
  attached to the ACTOR, not the target, so an authorization or a denial never becomes "history" that blocks
  the deletion it concerns (the target id is in the metadata);
- Emergency Recover Admin (Phase 3E-3C): the holder's password + TOTP are required IN ADDITION to the
  existing Recovery Key, and a Protected Authority holder (active or pending) is never a valid target.
Everything else in user management (Staff accounts, display names, ...) keeps the plain ``IsAdmin`` rule.
Authority transfer, revocation and recovery are later phases.
An active Protected Authority holder's account cannot be taken over through email change or password reset
by anyone: the holder's assignment has to be revoked first.

Two layers, both fail closed:
1. ``authorize_protected_operation`` (called by the view BEFORE any account transaction, never inside an
   atomic block) proves the caller is an active protected-authority holder: usable Admin, active
   assignment, current password and a fresh, unused TOTP code (``authority_totp``). It returns an
   ``AuthorityAuthorization`` bound to the actor, the operation, the target and the exact sensitive
   change (``scope``). Every refusal is audited without credentials.
2. The account services recompute the sensitive scope from the LOCKED target row inside their own
   transaction and refuse unless a matching, fresh authorization is supplied and the actor still holds an
   active assignment. So no caller can skip the gate by omission, and an authorization cannot be reused for
   another target, another operation or a different change.

There is no bypass: no holder, a pending or revoked assignment, a missing or invalid encryption key, a
locked holder, a wrong password and a wrong or replayed code are all denied. The TOTP code is consumed by
verification (committed on its own), so if the account operation later fails the code stays consumed, which
is the safe direction.
"""

import hashlib
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from django.db import connection, transaction
from django.utils import timezone

from apps.domain.models import AuditLog, ProtectedAuthorityHolder, User

from .authority_totp import (
    AuthorityTotpError,
    AuthorityTotpTransactionError,
    encryption_is_configured,
    holder_is_locked,
    register_failed_attempt,
    verify_holder_totp,
)
from .passwords import verify_password

logger = logging.getLogger("apps")

OPERATION_UPDATE = "admin_account_update"
OPERATION_CREATE = "admin_account_create"
OPERATION_PASSWORD_RESET = "admin_password_reset"
OPERATION_EMERGENCY_RECOVERY = "admin_emergency_recovery"
OPERATION_DELETE = "admin_account_delete"
OPERATION_NOMINATE = "authority_nominate"
OPERATION_COSIGN = "authority_cosign"
OPERATION_CANCEL_NOMINATION = "authority_nomination_cancel"
OPERATION_STEP_DOWN = "authority_step_down"
OPERATION_REVOKE_PROPOSE = "authority_revoke_propose"
OPERATION_REVOKE_APPROVE = "authority_revoke_approve"
OPERATION_REVOKE_CANCEL = "authority_revoke_cancel"
STEP_DOWN_SCOPE = ("step_down",)
DELETE_SCOPE = ("delete",)
EMERGENCY_RECOVERY_SCOPE = ("emergency_recover",)
PASSWORD_RESET_SCOPE = ("reset_password",)
AUTHORIZATION_MAX_AGE = timedelta(seconds=120)

DENIED_MESSAGE = "This action requires Protected Authority verification."
FAILED_MESSAGE = "Protected Authority verification failed."


class ProtectedOperationDenied(Exception):
    """Refusal. ``code`` is machine readable; the message is generic and never names a credential."""

    def __init__(self, code="protected_authority_required", reason="authority_required"):
        super().__init__(FAILED_MESSAGE if code == "protected_authority_verification_failed" else DENIED_MESSAGE)
        self.code = code
        self.reason = reason


@dataclass(frozen=True)
class AuthorityAuthorization:
    actor_id: uuid.UUID
    operation: str
    target_id: uuid.UUID | None
    scope: tuple
    issued_at: datetime


# --------------------------------------------------------------------------- classification
def update_scope(target, role_code, status, email=None, actor_id=None):
    """Sensitive parts of an account update; an empty tuple means the update is not protected."""
    scope = []
    if (
        email is not None
        and target.user_id != actor_id  # your own email stays a self-service change
        and ("admin" in (target.role_code, role_code))
        and str(email).strip().lower() != str(target.email).strip().lower()
    ):
        scope.append("email")
    if role_code is not None and role_code != target.role_code and "admin" in (target.role_code, role_code):
        scope.append("demote" if target.role_code == "admin" else "promote")
    if target.role_code == "admin" and status is not None and status != target.status:
        scope.append(f"status:{status}")
    return tuple(sorted(scope))


def create_scope(role_code, email):
    if role_code != "admin":
        return ()
    digest = hashlib.sha256(str(email).strip().lower().encode("utf-8")).hexdigest()[:12]
    return (f"create_admin:{digest}",)


# --------------------------------------------------------------------------- audit
def _audit(*, actor_id, status, reason, operation, scope, target_id=None, action):
    with transaction.atomic():
        AuditLog.objects.create(
            audit_log_id=uuid.uuid4(),
            actor_user_id=actor_id,
            action=action,
            entity_type="user",
            entity_id=actor_id if operation == OPERATION_DELETE else (target_id or actor_id),
            status=status,
            module="Identity",
            target_label="Admin account",
            details=f"{action.replace('_', ' ').capitalize()}.",
            metadata={
                "operation": operation,
                "scope": [item.split(":")[0] for item in scope],
                "target_user_id": str(target_id) if target_id else None,
                "reason": reason,
            },
            severity="high",
            created_at=timezone.now(),
        )


def record_denial(*, actor_id, operation, scope, target_id, reason):
    _audit(
        actor_id=actor_id, status="Failure", reason=reason, operation=operation, scope=scope,
        target_id=target_id, action="protected_admin_operation_denied",
    )


# --------------------------------------------------------------------------- layer 1: verification
def authorize_protected_operation(
    *, actor, operation, target_id, scope, current_password, code, now=None,
):
    """Verify the holder and return an authorization bound to this operation, target and scope."""
    if connection.in_atomic_block:
        raise AuthorityTotpTransactionError()
    now = now or timezone.now()
    context = dict(actor_id=actor.user_id, operation=operation, scope=scope, target_id=target_id)

    def deny(reason, *, failed_verification=False):
        record_denial(reason=reason, **context)
        logger.info("event=protected_operation result=denied reason=%s", reason)
        raise ProtectedOperationDenied(
            "protected_authority_verification_failed" if failed_verification else "protected_authority_required",
            reason,
        )

    if not encryption_is_configured():
        deny("authority_unavailable")  # an unset or malformed key is never a bypass
    fresh = User.objects.select_related("role").filter(pk=actor.user_id).first()
    if (
        fresh is None
        or fresh.status != "active"
        or fresh.must_change_password
        or fresh.role.role_code != "admin"
    ):
        deny("actor_ineligible")
    holder = ProtectedAuthorityHolder.objects.filter(user_id=actor.user_id, status="active").first()
    if holder is None:  # no assignment, pending, revoked, or no holder exists at all
        deny("no_active_authority")
    if not current_password or not code:
        deny("credentials_missing", failed_verification=True)
    if holder_is_locked(holder.pk, now=now):
        deny("locked", failed_verification=True)

    if not verify_password(str(current_password), fresh.password_hash):
        register_failed_attempt(holder.pk, now=now, statuses=("active",))
        deny("invalid_credentials", failed_verification=True)
    try:
        checked = verify_holder_totp(holder.pk, str(code), now=now, statuses=("active",))
    except AuthorityTotpTransactionError:
        raise
    except AuthorityTotpError:
        deny("authority_unavailable")
    if not checked.ok:
        deny("locked" if checked.reason == "locked" else "invalid_credentials", failed_verification=True)

    _audit(
        actor_id=actor.user_id, status="Success", reason="verified", target_id=target_id,
        action="protected_admin_operation_authorized", **{k: v for k, v in context.items() if k in ("operation", "scope")},
    )
    return AuthorityAuthorization(
        actor_id=actor.user_id, operation=operation, target_id=target_id, scope=tuple(scope), issued_at=now,
    )


# --------------------------------------------------------------------------- layer 2: in-transaction check
def require_authorization(authorization, *, actor, operation, target_id, scope):
    """Called inside the account transaction. Raises ``ProtectedOperationDenied`` unless a matching,
    fresh authorization was issued to this actor and the actor still holds an active assignment."""
    valid = (
        isinstance(authorization, AuthorityAuthorization)
        and authorization.actor_id == actor.user_id
        and authorization.operation == operation
        and authorization.target_id == target_id
        and authorization.scope == tuple(scope)
        and timezone.now() - authorization.issued_at <= AUTHORIZATION_MAX_AGE
        and timezone.now() >= authorization.issued_at - timedelta(seconds=5)
    )
    if not valid:
        raise ProtectedOperationDenied("protected_authority_required", "authorization_missing_or_mismatched")
    still_holder = (
        ProtectedAuthorityHolder.objects.select_for_update()  # users are locked first, then holder rows
        .filter(user_id=actor.user_id, status="active")
        .exists()
    )
    if not still_holder:
        raise ProtectedOperationDenied("protected_authority_required", "no_active_authority")
