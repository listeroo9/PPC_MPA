"""Initial Protected Authority bootstrap (Phase 3E-4A).

Creates the FIRST pending assignment, and nothing more. It is a trusted-operator action (the management
command ``bootstrap_protected_authority``); there is no API and nothing calls it at startup or from a
migration.

What it does and does not do
- It inserts one ``pending_enrollment`` row (``granted_how = 'bootstrap'``). It never activates authority and
  never creates, stores or sees a TOTP secret: the nominee completes ``authority_enrollment`` themselves, with
  their password and an authenticator they control.
- It refuses unless the target is an active, usable Admin and NO active holder exists. There is no override.
- A pending bootstrap stays valid for ``BOOTSTRAP_PENDING_VALIDITY``. While valid, a second bootstrap is
  refused. Once it has expired (abandoned), a new bootstrap may replace it: the old row is REVOKED (never
  deleted or edited otherwise) and the new row is inserted in the same transaction, so authority history is
  preserved. Only a bootstrap-origin pending row can be replaced; anything else pending is refused.
- Concurrency: everything is decided under the project's authority advisory lock, after the existing Admin
  row locks and the target row lock (users first, then the advisory lock, then holder rows). The database
  partial unique indexes (one live assignment per user, one live bootstrap) are the final backstop.
- Fails closed when migration 017 is missing.

This is distinct from transfer: a transfer is proposed by an existing holder and accepted by the nominee
(a later phase); bootstrap exists only while no holder has ever become active.
"""

import getpass
import logging
import socket
import uuid
from dataclasses import dataclass
from datetime import timedelta

from django.db import DatabaseError, IntegrityError, connection, transaction
from django.utils import timezone

from apps.domain.models import AuditLog, ProtectedAuthorityHolder, User

logger = logging.getLogger("apps")

BOOTSTRAP_PENDING_VALIDITY = timedelta(days=7)


class BootstrapError(Exception):
    """A refusal. Messages are operator-facing and never contain credentials."""

    def __init__(self, message, reason):
        super().__init__(message)
        self.reason = reason


@dataclass(frozen=True)
class BootstrapResult:
    holder_id: uuid.UUID
    user_id: uuid.UUID
    expires_at: object
    replaced_holder_id: uuid.UUID | None = None


def migration_017_applied():
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT to_regclass('public.protected_authority_holders') IS NOT NULL "
            "AND to_regclass('public.authority_requests') IS NOT NULL "
            "AND to_regprocedure('authority_serialize()') IS NOT NULL"
        )
        return bool(cursor.fetchone()[0])


def find_account(email):
    """Existing account by exact (case-insensitive) email, else None. Never creates anything."""
    if not isinstance(email, str) or not email.strip():
        return None
    matches = list(User.objects.select_related("role").filter(email__iexact=email.strip())[:2])
    return matches[0] if len(matches) == 1 else None


def _eligible(user):
    return bool(
        user is not None
        and user.status == "active"
        and not user.must_change_password
        and user.role.role_code == "admin"
    )


def _operator_context():
    try:
        os_user = getpass.getuser()
    except Exception:  # noqa: BLE001 - informational only
        os_user = "unknown"
    return {"operator_os_user": os_user, "host": socket.gethostname()}


def _audit(*, action, status, user_id, reason, holder_id=None, replaced_holder_id=None):
    with transaction.atomic():
        AuditLog.objects.create(
            audit_log_id=uuid.uuid4(),
            actor_user_id=None,  # a server-side operator action, not a signed-in user
            action=action,
            entity_type="user",
            entity_id=user_id,
            status=status,
            module="Identity",
            target_label="Protected authority bootstrap",
            details=f"{action.replace('_', ' ').capitalize()}.",
            metadata={
                "reason": reason,
                "holder_id": str(holder_id) if holder_id else None,
                "replaced_holder_id": str(replaced_holder_id) if replaced_holder_id else None,
                **_operator_context(),
            },
            severity="high",
            created_at=timezone.now(),
        )


def assess_bootstrap(user, *, now=None):
    """Read-only. Returns ``("ok", abandoned_holder_or_None)`` or raises ``BootstrapError``."""
    now = now or timezone.now()
    if not _eligible(user):
        raise BootstrapError("The account must be an active, usable Admin.", "target_ineligible")
    if ProtectedAuthorityHolder.objects.filter(status="active").exists():
        raise BootstrapError(
            "An active Protected Authority holder already exists. Bootstrap is only for the very first holder; "
            "use the authority transfer workflow instead.",
            "active_holder_exists",
        )
    live = list(ProtectedAuthorityHolder.objects.filter(status="pending_enrollment").order_by("granted_at"))
    abandoned = None
    for holder in live:
        expired = holder.granted_at + BOOTSTRAP_PENDING_VALIDITY <= now
        if holder.granted_how != "bootstrap" or not expired:
            raise BootstrapError(
                "A pending Protected Authority assignment already exists and is still valid. "
                "Let the nominee complete enrollment, or wait until it expires.",
                "pending_assignment_valid",
            )
        abandoned = abandoned or holder
    return "ok", abandoned


def bootstrap_pending_authority(*, user_id, now=None):
    """Create the first pending assignment for ``user_id`` (or replace an abandoned pending bootstrap)."""
    now = now or timezone.now()
    try:
        if not migration_017_applied():
            raise BootstrapError("Migration 017 (protected authority) has not been applied.", "migration_missing")
        from .account_services import _lock_active_admin_ids

        with transaction.atomic():
            _lock_active_admin_ids()  # existing Admin lock order: users first...
            user = (
                User.objects.select_for_update(of=("self",))
                .select_related("role")
                .filter(pk=user_id)
                .first()
            )
            with connection.cursor() as cursor:
                cursor.execute("SELECT authority_serialize()")  # ...then the authority advisory lock
            _status, abandoned = assess_bootstrap(user, now=now)
            replaced_id = None
            if abandoned is not None:
                ProtectedAuthorityHolder.objects.filter(pk=abandoned.pk).update(
                    status="revoked",
                    revoked_at=now,
                    revoke_reason="Abandoned initial bootstrap, replaced by a new bootstrap.",
                )
                replaced_id = abandoned.pk
            holder = ProtectedAuthorityHolder.objects.create(
                holder_id=uuid.uuid4(),
                user=user,
                status="pending_enrollment",
                granted_how="bootstrap",
                granted_at=now,
                created_at=now,
                updated_at=now,
            )
            _audit(
                action="authority_bootstrap_pending_created",
                status="Success",
                user_id=user.pk,
                reason="replaced_abandoned" if replaced_id else "initial",
                holder_id=holder.pk,
                replaced_holder_id=replaced_id,
            )
    except BootstrapError as error:
        if error.reason != "migration_missing":
            _record_refusal(user_id, error.reason)
        raise
    except IntegrityError:
        # The partial unique indexes: a concurrent bootstrap won the race, or the user already holds a live row.
        _record_refusal(user_id, "concurrent_or_duplicate")
        raise BootstrapError(
            "A bootstrap for this account or another pending bootstrap already exists.", "concurrent_or_duplicate"
        ) from None
    except DatabaseError:
        raise BootstrapError(
            "The protected authority tables could not be used. Check that migration 017 is applied.",
            "migration_missing",
        ) from None
    logger.info("event=authority_bootstrap result=created holder=%s", holder.pk)
    return BootstrapResult(
        holder_id=holder.pk,
        user_id=user.pk,
        expires_at=now + BOOTSTRAP_PENDING_VALIDITY,
        replaced_holder_id=replaced_id,
    )


def _record_refusal(user_id, reason):
    try:
        if user_id is None or not User.objects.filter(pk=user_id).exists():
            logger.info("event=authority_bootstrap result=refused reason=%s", reason)
            return
        _audit(action="authority_bootstrap_refused", status="Failure", user_id=user_id, reason=reason)
    except DatabaseError:  # never mask the refusal itself
        logger.info("event=authority_bootstrap result=refused reason=%s", reason)
