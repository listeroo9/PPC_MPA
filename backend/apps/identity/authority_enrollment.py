"""Protected Authority enrollment service (Phase 3E-2B).

Takes a PENDING assignment (created by the operator bootstrap command or an accepted transfer, both later
phases) to ACTIVE after the holder proves they control an authenticator. It is deliberately narrow:

- It is not a grant operation. It never creates an assignment, never changes a user's role or status and
  never touches any other account; it only enrolls the account that is named, and only if a pending
  assignment for that same account already exists.
- There is no endpoint. A later authenticated endpoint must pass the SESSION user's id (never a
  client-supplied id) and sit behind the project's throttles.

Workflow
1. ``begin_enrollment(user_id, current_password)``: checks eligibility, then the password, generates a
   fresh TOTP secret, stores it ENCRYPTED on the pending row and returns the provisioning data once.
2. ``confirm_enrollment(user_id, current_password, code)``: password, then a TOTP code for the stored
   secret (replay-protected, lockout-counted), then activation. Activation happens only after both
   succeed, in its own transaction that re-checks everything under row locks.

Transaction boundaries (fail closed): both functions run in autocommit, never inside an open atomic block,
because failed-attempt counts, lockouts and consumed codes must survive any later error (see
``authority_totp``). Each step commits on its own. A failure after the code was consumed leaves the code
consumed and the assignment pending, which is the safe direction.

Provisioning-secret boundary: the plaintext secret exists only (a) in memory during ``begin_enrollment``
and (b) in the returned ``EnrollmentProvisioning``, whose repr and str are redacted. It is never stored in
plaintext, logged, audited or raised, and there is no way to read it again; losing it means starting over.
The later endpoint must return it only in that one response (``Cache-Control: no-store``, TLS only) and must
not log the response body.
"""

import logging
import uuid
from dataclasses import dataclass, field
from datetime import timedelta

from django.db import DatabaseError, connection, transaction
from django.utils import timezone

from apps.domain.models import AuditLog, AuthorityRequest, ProtectedAuthorityHolder, User

from .authority_bootstrap import BOOTSTRAP_PENDING_VALIDITY
from .authority_totp import (
    AuthorityCryptoUnavailable,
    AuthorityTotpError,
    AuthorityTotpTransactionError,
    build_otpauth_uri,
    encryption_is_configured,
    generate_totp_secret,
    holder_is_locked,
    register_failed_attempt,
    store_totp_secret,
    verify_holder_totp,
)
from .authority_enrollment_challenge import issue_enrollment_challenge
from .passwords import verify_password

logger = logging.getLogger("apps")

ISSUER = "PPC MPA Protected Authority"
GENERIC_FAILURE = "Enrollment could not be completed."


@dataclass(frozen=True)
class EnrollmentProvisioning:
    secret: str = field(repr=False)
    uri: str = field(repr=False)

    def __repr__(self):
        return "EnrollmentProvisioning(<redacted>)"

    __str__ = __repr__


@dataclass(frozen=True)
class EnrollmentResult:
    ok: bool
    # ok | invalid | replayed | locked | unavailable. Show one generic message to the user.
    reason: str
    provisioning: EnrollmentProvisioning | None = None


# ------------------------------------------------------------------ helpers
def _require_top_level():
    if connection.in_atomic_block:
        raise AuthorityTotpTransactionError()


def _eligible_user(user):
    return bool(
        user is not None
        and user.status == "active"
        and not user.must_change_password
        and user.role.role_code == "admin"
    )


TRANSFER_ENROLLMENT_VALIDITY = timedelta(days=3)


def enrollment_deadline(holder):
    """Pending assignments must be enrolled within a fixed time of being granted: ``BOOTSTRAP_PENDING_VALIDITY``
    for a bootstrap, ``TRANSFER_ENROLLMENT_VALIDITY`` for an addition accepted by the nominee (granted_at is the
    moment of acceptance). Other origins have no deadline here. Expiry only REFUSES; nothing is revoked or
    deleted by merely observing it."""
    if holder.granted_how == "bootstrap":
        return holder.granted_at + BOOTSTRAP_PENDING_VALIDITY
    if holder.granted_how == "transfer":
        return holder.granted_at + TRANSFER_ENROLLMENT_VALIDITY
    return None


def _expired(holder, now):
    deadline = enrollment_deadline(holder)
    return deadline is not None and deadline <= now


def _pending_assignment(user_id, now=None):
    """(user, pending holder) for this exact account, or (None, None). Never creates anything, and an
    expired bootstrap assignment is not enrollable."""
    now = now or timezone.now()
    user = User.objects.select_related("role").filter(pk=user_id).first()
    if not _eligible_user(user):
        return None, None
    holder = ProtectedAuthorityHolder.objects.filter(
        user_id=user_id, status="pending_enrollment"
    ).first()
    if holder is None or _expired(holder, now):
        return None, None
    return user, holder


def _audit(*, action, user_id, holder_id, status, reason):
    """Own transaction so a failure record cannot be rolled back with anything else. No secrets."""
    with transaction.atomic():
        _write_audit(action, user_id, holder_id, status, reason)


def _write_audit(action, user_id, holder_id, status, reason):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user_id=user_id,
        action=action,
        entity_type="user",
        entity_id=user_id,
        status=status,
        module="Identity",
        target_label="Protected authority",
        details=f"{action.replace('_', ' ').capitalize()}.",
        metadata={"holder_id": str(holder_id), "reason": reason},
        severity="high",
        created_at=timezone.now(),
    )


def _password_ok(user, current_password):
    if not isinstance(current_password, str) or not current_password:
        return False
    return verify_password(current_password, user.password_hash)


def _fail(user_id, holder_id, now, reason, *, action, audit_reason=None):
    if reason != "locked":
        _audit(
            action=action, user_id=user_id, holder_id=holder_id, status="Failure",
            reason=audit_reason or reason,
        )
    logger.info("event=authority_enrollment result=%s holder=%s", reason, holder_id)
    return EnrollmentResult(False, reason)


def _check_password_step(user, holder, current_password, now, action):
    """None when the password is right; otherwise a failure result (counted against the lockout)."""
    if holder_is_locked(holder.pk, now=now):
        return _fail(user.pk, holder.pk, now, "locked", action=action)
    if _password_ok(user, current_password):
        return None
    counted = register_failed_attempt(holder.pk, now=now, statuses=("pending_enrollment",))
    return _fail(user.pk, holder.pk, now, "locked" if counted.reason == "locked" else "invalid", action=action)


# ------------------------------------------------------------------ step 1
def begin_enrollment(*, user_id, current_password, challenge_check, now=None):
    """Start (or restart) enrollment and return the provisioning secret exactly once.

    ``challenge_check(user, holder)`` is REQUIRED and runs after the password is proven and before any secret
    is issued; it must return True only for a fresh, unused, session-bound enrollment email code that it has
    just consumed. It is a mandatory argument so the second factor cannot be skipped by omission. A failed
    check counts against the same lockout window as a wrong password.
    """
    _require_top_level()
    if not encryption_is_configured():
        raise AuthorityCryptoUnavailable()
    now = now or timezone.now()
    user, holder = _pending_assignment(user_id, now)
    if holder is None:
        logger.info("event=authority_enrollment result=unavailable")
        return EnrollmentResult(False, "unavailable")

    failure = _check_password_step(user, holder, current_password, now, "authority_enrollment_failed")
    if failure is not None:
        return failure
    if not challenge_check(user, holder):
        counted = register_failed_attempt(holder.pk, now=now, statuses=("pending_enrollment",))
        return _fail(
            user.pk, holder.pk, now, "locked" if counted.reason == "locked" else "invalid",
            action="authority_enrollment_failed", audit_reason="email_code_invalid",
        )

    secret = generate_totp_secret()
    try:
        store_totp_secret(holder.pk, secret)  # encrypts; keeps the failure/lockout window
    except AuthorityTotpError:
        return EnrollmentResult(False, "unavailable")  # for example the assignment changed meanwhile
    _audit(
        action="authority_enrollment_started",
        user_id=user.pk,
        holder_id=holder.pk,
        status="Success",
        reason="secret_issued",
    )
    logger.info("event=authority_enrollment result=started holder=%s", holder.pk)
    uri = build_otpauth_uri(secret, user.email, ISSUER)
    return EnrollmentResult(True, "ok", EnrollmentProvisioning(secret=secret, uri=uri))


# ------------------------------------------------------------------ step 2
def confirm_enrollment(*, user_id, current_password, code, now=None):
    """Activate the pending assignment after a correct password AND a valid, unused authenticator code."""
    _require_top_level()
    if not encryption_is_configured():
        raise AuthorityCryptoUnavailable()
    now = now or timezone.now()
    action = "authority_enrollment_failed"
    user, holder = _pending_assignment(user_id, now)
    if holder is None:
        logger.info("event=authority_enrollment result=unavailable")
        return EnrollmentResult(False, "unavailable")

    failure = _check_password_step(user, holder, current_password, now, action)
    if failure is not None:
        return failure

    checked = verify_holder_totp(holder.pk, code, now=now, statuses=("pending_enrollment",))
    if not checked.ok:
        return _fail(user.pk, holder.pk, now, checked.reason, action=action)

    # Both factors passed (and the code is consumed). Activate under locks, re-checking everything.
    return _activate(user.pk, holder.pk, now)


def _activate(user_id, holder_id, now):
    with transaction.atomic():
        user = (
            User.objects.select_for_update()
            .select_related("role")
            .filter(pk=user_id)
            .first()
        )
        holder = (
            ProtectedAuthorityHolder.objects.select_for_update()
            .filter(pk=holder_id, user_id=user_id)
            .first()
        )
        server_now = timezone.now()  # expiry is judged on SERVER time, inside the activation transaction
        if (
            not _eligible_user(user)
            or holder is None
            or holder.status != "pending_enrollment"
            or not holder.totp_secret_enc
            or holder.totp_last_counter is None  # a code must actually have been accepted
            or _expired(holder, server_now)
            # An addition may only complete while the nominee's accepted request is still open.
            or (
                holder.granted_how == "transfer"
                and not AuthorityRequest.objects.select_for_update()
                .filter(subject_user_id=user_id, kind="add", state="accepted")
                .exists()
            )
        ):
            result = EnrollmentResult(False, "unavailable")
        else:
            ProtectedAuthorityHolder.objects.filter(pk=holder.pk).update(
                status="active",
                activated_at=now,
                totp_enrolled_at=now,
            )  # database triggers re-check active-Admin eligibility and the last-holder rules
            if holder.granted_how == "transfer":
                AuthorityRequest.objects.filter(
                    subject_user_id=user_id, kind="add", state="accepted"
                ).update(state="completed", decided_at=server_now)
            _write_audit(
                "authority_enrollment_completed", user_id, holder_id, "Success", "enrolled"
            )
            result = EnrollmentResult(True, "ok")
    if not result.ok:
        _audit(
            action="authority_enrollment_failed",
            user_id=user_id,
            holder_id=holder_id,
            status="Failure",
            reason="not_activatable",
        )
    logger.info("event=authority_enrollment result=%s holder=%s", result.reason, holder_id)
    return result


# ------------------------------------------------------------------ step 0 (email code) and status
def pending_enrollment_for(user_id, *, now=None):
    """The caller's own pending, unexpired, eligible assignment, else None (read-only)."""
    _user, holder = _pending_assignment(user_id, now or timezone.now())
    return holder


def start_enrollment_challenge(*, user_id, current_password, session_jti, now=None):
    """Send the enrollment-specific email code (password required). Returns ``(result, issued_or_None)``.

    May raise ``EnrollmentChallengeCooldown`` or ``MfaEmailDeliveryFailed``; neither changes any state."""
    _require_top_level()
    if not encryption_is_configured():
        raise AuthorityCryptoUnavailable()
    now = now or timezone.now()
    user, holder = _pending_assignment(user_id, now)
    if holder is None:
        logger.info("event=authority_enrollment result=unavailable")
        return EnrollmentResult(False, "unavailable"), None
    failure = _check_password_step(user, holder, current_password, now, "authority_enrollment_failed")
    if failure is not None:
        return failure, None
    issued = issue_enrollment_challenge(user=user, session_jti=session_jti, now=now)
    _audit(
        action="authority_enrollment_challenge_issued",
        user_id=user.pk,
        holder_id=holder.pk,
        status="Success",
        reason="email_code_sent",
    )
    return EnrollmentResult(True, "ok"), issued


def authority_state(user_id, *, now=None):
    """``"active"``, ``"pending"`` (enrollable) or ``"none"`` for the session payload (``/auth/me/``).

    Never raises: on a database where migration 017 has not been applied it answers ``"none"`` so signing in and the
    rest of the app keep working (the query runs in a savepoint so it cannot poison a surrounding transaction)."""
    now = now or timezone.now()
    try:
        with transaction.atomic():
            holder = ProtectedAuthorityHolder.objects.filter(user_id=user_id).exclude(status="revoked").first()
    except DatabaseError:
        return "none"
    if holder is None:
        return "none"
    if holder.status == "active":
        return "active"
    return "none" if _expired(holder, now) else "pending"
