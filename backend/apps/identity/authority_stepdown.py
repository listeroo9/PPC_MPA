"""Voluntary Protected Authority step-down (Phase 3E-4C-B).

An ACTIVE holder may relinquish THEIR OWN authority, and only while at least one OTHER usable holder remains.
There is deliberately no function here (or anywhere) that revokes another holder.

Rules
- Authorization: the holder's current password and a fresh TOTP code, bound to this operation and to the
  holder themself (``authorize_protected_operation``), plus an explicit confirmation at the API. It is
  re-checked inside the transaction, so a stale or reused authorization, or one issued before the holder was
  revoked, is refused.
- A "usable successor" is another ACTIVE assignment whose account is an active Admin that is not forced to
  change its password. Pending, revoked and unusable holders never count. Counted under lock, inside the
  transaction, after the authority advisory lock (Admin rows first, then the advisory lock, then holder rows),
  so two simultaneous step-downs cannot leave nobody: the second waits, recounts and is refused. The database's
  deferred last-holder trigger is the final backstop.
- The assignment is REVOKED (status, time, the holder as ``revoked_by`` and a reason); the row is never
  deleted or edited otherwise, and a revoked row can never be reactivated. The underlying Admin account is not
  touched in any way: it keeps its status, role and credentials, and its normal Admin permissions, and it
  immediately loses every protected operation. Authority can only return through a new legitimate nomination
  and enrollment (a new row).
- Open nominations the holder proposed are left as they are: acceptance then refuses them (the proposer is no
  longer a holder), but a nominee who has ALREADY been accepted may still finish enrolling.
- Audit rows carry no credentials.
"""

import logging
import uuid

from django.db import connection, transaction
from django.utils import timezone

from apps.domain.models import AuditLog, ProtectedAuthorityHolder, User

from .authority_authorization import OPERATION_STEP_DOWN, STEP_DOWN_SCOPE, require_authorization

logger = logging.getLogger("apps")


class StepDownError(Exception):
    """A controlled refusal; messages never contain credentials."""

    def __init__(self, message, reason, status=400):
        super().__init__(message)
        self.reason = reason
        self.status = status


def _usable_successors(actor_id):
    return (
        ProtectedAuthorityHolder.objects.filter(
            status="active",
            user__status="active",
            user__must_change_password=False,
            user__role__role_code="admin",
        )
        .exclude(user_id=actor_id)
    )


def precheck_step_down(*, actor_id):
    """Read-only: what the service will enforce, so a holder is not asked to spend a one-time code on a
    step-down that cannot succeed."""
    if not ProtectedAuthorityHolder.objects.filter(user_id=actor_id, status="active").exists():
        raise StepDownError("You do not hold Protected Authority.", "not_a_holder")
    if not _usable_successors(actor_id).exists():
        raise StepDownError(
            "You cannot step down while no other active, usable holder would remain.", "no_successor"
        )


def _write_audit(*, action, actor_id, status, reason, holder_id=None, remaining=None):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user_id=actor_id,
        action=action,
        entity_type="user",
        entity_id=actor_id,
        status=status,
        module="Identity",
        target_label="Protected authority step-down",
        details=f"{action.replace('_', ' ').capitalize()}.",
        metadata={
            "reason": reason,
            "holder_id": str(holder_id) if holder_id else None,
            "remaining_usable_holders": remaining,
        },
        severity="high",
        created_at=timezone.now(),
    )


def record_refusal(*, actor_id, reason):
    """Own transaction; never raises into the caller's error path."""
    try:
        with transaction.atomic():
            _write_audit(action="authority_step_down_refused", actor_id=actor_id, status="Failure", reason=reason)
    except Exception:  # noqa: BLE001 - an audit problem must not mask the refusal
        logger.info("event=authority_step_down result=refused reason=%s", reason)


def step_down(*, actor, authorization, now=None):
    """Revoke the signed-in holder's OWN assignment. Returns the revoked assignment."""
    now = now or timezone.now()
    with transaction.atomic():
        from .account_services import _lock_active_admin_ids

        _lock_active_admin_ids()  # Admin rows first (the usable successors are among them)...
        with connection.cursor() as cursor:
            cursor.execute("SELECT authority_serialize()")  # ...then the authority advisory lock
        require_authorization(
            authorization,
            actor=actor,
            operation=OPERATION_STEP_DOWN,
            target_id=actor.user_id,
            scope=STEP_DOWN_SCOPE,
        )
        holder = (
            ProtectedAuthorityHolder.objects.select_for_update()
            .filter(user_id=actor.user_id, status="active")
            .first()
        )
        if holder is None:
            raise StepDownError("You do not hold Protected Authority.", "not_a_holder")
        remaining = _usable_successors(actor.user_id).count()
        if remaining < 1:
            raise StepDownError(
                "You cannot step down while no other active, usable holder would remain.", "no_successor"
            )
        ProtectedAuthorityHolder.objects.filter(pk=holder.pk).update(
            status="revoked",
            revoked_at=now,
            revoked_by_id=actor.user_id,
            revoke_reason="Voluntary step-down by the holder.",
        )
        _write_audit(
            action="authority_step_down_completed",
            actor_id=actor.user_id,
            status="Success",
            reason="voluntary",
            holder_id=holder.pk,
            remaining=remaining,
        )
    logger.info("event=authority_step_down result=completed holder=%s", holder.pk)
    return ProtectedAuthorityHolder.objects.get(pk=holder.pk)
