"""Involuntary revocation of an ACTIVE Protected Authority holder (Phase 3E-4D-A).

Ordinary institutional revocation only. Break-glass and offline-custodian recovery are NOT here.

It uses the existing ``authority_requests`` rows (``kind = 'revoke'``, ``subject_user_id`` = the target, no schema
change):

    ``proposed``   a holder (not the target) proposed the revocation (password + fresh TOTP, bound to this
                   operation and this target)
    ``completed``  a DIFFERENT holder (not the proposer, not the target) approved (password + fresh TOTP, bound to
                   this exact request); the approval records the cosign and revokes the target's assignment in the
                   SAME transaction, so a revocation can only ever exist together with both authorizations
    ``cancelled``  the proposer withdrew it (password + fresh TOTP)
    ``expired``    nobody approved in time (marked when next observed; this also frees the one-open-request slot)

Two-person rule (never one holder alone, never the target)
- The proposer and the approver are two different, usable, ACTIVE holders, and neither is the target. The target
  can neither propose, approve nor cancel their own removal.
- "Usable" = an active assignment whose account is an active Admin not forced to change its password. At least two
  usable NON-target holders must exist to propose and at approval time, so ordinary revocation can never remove the
  last usable holder (the target's removal always leaves the proposer and the approver). With fewer, it is refused.
- Everything is rechecked inside the final transaction under the project's lock order (Admin rows, then the authority
  advisory lock, then request and holder rows): proposer and approver still usable holders, target still an active
  holder, request open and unexpired. Concurrent approvals serialize; the second finds the request completed.
- The only function that revokes ANOTHER holder is ``approve_revocation``, and it requires a valid, fresh
  authorization bound to the approver and the request. There is no other way in: no endpoint, service or payload.

Effects: the assignment is REVOKED (status, time, the approver as ``revoked_by``, a reason); the row and the request
are history and are never deleted or reactivated. The target's Admin account is untouched (status, role, credentials),
so it keeps ordinary Admin permissions, but loses every protected operation at once, and any authorization it held
stops working. The target and the audit log are informed; audit rows carry no credentials.
"""

import logging
import uuid
from datetime import timedelta

from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.domain.models import AuditLog, AuthorityRequest, ProtectedAuthorityHolder, User
from apps.domain.services.notifications import create_notification

from .authority_authorization import (
    OPERATION_REVOKE_APPROVE,
    OPERATION_REVOKE_CANCEL,
    OPERATION_REVOKE_PROPOSE,
    require_authorization,
)
from .authority_nomination import _lock, is_active_holder

logger = logging.getLogger("apps")

KIND = "revoke"
PROPOSAL_VALIDITY = timedelta(days=3)


class RevocationError(Exception):
    """A controlled refusal; messages never contain credentials."""

    def __init__(self, message, reason, status=400):
        super().__init__(message)
        self.reason = reason
        self.status = status


class RevocationExpired(RevocationError):
    def __init__(self):
        super().__init__("This revocation proposal has expired.", "expired")


def propose_scope():
    return ("revoke-propose",)


def approve_scope(request_id):
    return (f"revoke-approve:{request_id}",)


def cancel_scope(request_id):
    return (f"revoke-cancel:{request_id}",)


# --------------------------------------------------------------------------- helpers
def _usable_holders():
    return ProtectedAuthorityHolder.objects.filter(
        status="active",
        user__status="active",
        user__must_change_password=False,
        user__role__role_code="admin",
    )


def _is_usable_holder(user_id):
    return _usable_holders().filter(user_id=user_id).exists()


def _usable_non_target(target_id):
    return _usable_holders().exclude(user_id=target_id)


def _audit_in_tx(*, action, actor_id, request, reason, status="Success", extra=None):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user_id=actor_id,
        action=action,
        entity_type="authority_request",
        entity_id=request.pk if request is not None else None,
        status=status,
        module="Identity",
        target_label="Protected authority revocation",
        details=f"{action.replace('_', ' ').capitalize()}.",
        metadata={
            "reason": reason,
            "request_id": str(request.pk) if request is not None else None,
            "target_id": str(request.subject_user_id) if request is not None else None,
            "proposed_by": str(request.proposed_by_id) if request is not None and request.proposed_by_id else None,
            **(extra or {}),
        },
        severity="high",
        created_at=timezone.now(),
    )


def record_refusal(*, actor_id, reason, request_id=None, target_id=None):
    try:
        with transaction.atomic():
            AuditLog.objects.create(
                audit_log_id=uuid.uuid4(),
                actor_user_id=actor_id,
                action="authority_revocation_refused",
                entity_type="authority_request",
                entity_id=request_id,
                status="Failure",
                module="Identity",
                target_label="Protected authority revocation",
                details="Authority revocation refused.",
                metadata={"reason": reason, "request_id": str(request_id) if request_id else None,
                          "target_id": str(target_id) if target_id else None},
                severity="high",
                created_at=timezone.now(),
            )
    except Exception:  # noqa: BLE001 - an audit problem must not mask the refusal
        logger.info("event=authority_revocation result=refused reason=%s", reason)


def _notify(user_id, kind, title, message, request, now):
    create_notification(
        recipient_user_id=user_id,
        notification_type=f"authority_revocation_{kind}",
        title=title,
        message=message,
        deduplication_key=f"authority-revocation:{request.pk}:{kind}:{user_id}",
        created_at=now,
    )


def _mark_expired(request_id, now):
    with transaction.atomic():
        updated = AuthorityRequest.objects.filter(
            pk=request_id, kind=KIND, state="proposed", expires_at__lte=now
        ).update(state="expired", decided_at=now)
        if updated:
            request = AuthorityRequest.objects.get(pk=request_id)
            _audit_in_tx(action="authority_revocation_expired", actor_id=None, request=request, reason="expired")


def _expire_stale(target_id, now):
    for request in AuthorityRequest.objects.select_for_update().filter(
        subject_user_id=target_id, kind=KIND, state="proposed", expires_at__lte=now
    ):
        AuthorityRequest.objects.filter(pk=request.pk).update(state="expired", decided_at=now)
        _audit_in_tx(action="authority_revocation_expired", actor_id=None, request=request, reason="expired")


def _load_open(request_id):
    request = AuthorityRequest.objects.select_for_update().filter(pk=request_id, kind=KIND).first()
    if request is None:
        raise RevocationError("This revocation proposal is not available.", "not_found", 404)
    if request.state != "proposed":
        raise RevocationError("This revocation proposal is no longer open.", "not_open")
    return request


# --------------------------------------------------------------------------- read-only precheck
def precheck_proposal(*, actor_id, target_id, now=None):
    """What the proposal service enforces, so a holder is not asked to spend a one-time code on a request that
    cannot succeed. Raises ``RevocationError``."""
    now = now or timezone.now()
    if actor_id == target_id:
        raise RevocationError("You cannot propose your own revocation; use voluntary step-down.", "self_target")
    if not _is_usable_holder(actor_id):
        raise RevocationError("You are not a usable Protected Authority holder.", "proposer_not_usable")
    if not ProtectedAuthorityHolder.objects.filter(user_id=target_id, status="active").exists():
        raise RevocationError("The target does not hold active Protected Authority.", "target_not_active_holder")
    if _usable_non_target(target_id).count() < 2:
        raise RevocationError(
            "Ordinary revocation needs at least two usable holders other than the target.", "insufficient_holders"
        )
    open_request = AuthorityRequest.objects.filter(subject_user_id=target_id, kind=KIND, state="proposed").first()
    if open_request is not None and open_request.expires_at > now:
        raise RevocationError("A revocation proposal for this holder is already open.", "duplicate_proposal")


def precheck_approve(*, actor_id, request_id, now=None):
    now = now or timezone.now()
    request = AuthorityRequest.objects.filter(pk=request_id, kind=KIND).first()
    if request is None or request.state != "proposed" or request.expires_at <= now:
        raise RevocationError("This revocation proposal is not open.", "not_open")
    if actor_id == request.subject_user_id:
        raise RevocationError("The target cannot approve their own removal.", "target_cannot_approve")
    if actor_id == request.proposed_by_id:
        raise RevocationError("A different holder than the proposer must approve.", "approver_not_independent")
    return request


def precheck_cancel(*, actor_id, request_id):
    request = AuthorityRequest.objects.filter(pk=request_id, kind=KIND).first()
    if request is None or request.state != "proposed":
        raise RevocationError("This revocation proposal is not open.", "not_open")
    if actor_id != request.proposed_by_id:
        raise RevocationError("Only the proposer can cancel this proposal.", "not_proposer", 403)
    return request


# --------------------------------------------------------------------------- propose
@transaction.atomic
def propose_revocation(*, actor, target_id, authorization, note=None, now=None):
    now = now or timezone.now()
    if actor.user_id == target_id:
        raise RevocationError("You cannot propose your own revocation; use voluntary step-down.", "self_target")
    _lock([actor.user_id, target_id])
    require_authorization(
        authorization, actor=actor, operation=OPERATION_REVOKE_PROPOSE, target_id=target_id, scope=propose_scope()
    )
    if not _is_usable_holder(actor.user_id):
        raise RevocationError("You are not a usable Protected Authority holder.", "proposer_not_usable")
    if not ProtectedAuthorityHolder.objects.filter(user_id=target_id, status="active").exists():
        raise RevocationError("The target does not hold active Protected Authority.", "target_not_active_holder")
    if _usable_non_target(target_id).count() < 2:
        raise RevocationError(
            "Ordinary revocation needs at least two usable holders other than the target.", "insufficient_holders"
        )
    _expire_stale(target_id, now)
    try:
        with transaction.atomic():
            request = AuthorityRequest.objects.create(
                request_id=uuid.uuid4(), kind=KIND, subject_user_id=target_id, proposed_by_id=actor.user_id,
                state="proposed", reason=(note or None), expires_at=now + PROPOSAL_VALIDITY,
                created_at=now, updated_at=now,
            )
    except IntegrityError:
        raise RevocationError("A revocation proposal for this holder is already open.", "duplicate_proposal") from None
    _audit_in_tx(action="authority_revocation_proposed", actor_id=actor.user_id, request=request, reason="proposed")
    _notify(
        target_id, "proposed", "Revocation of your Protected Authority proposed",
        "Two other authority holders must approve before your Protected Authority is revoked.", request, now,
    )
    return request


# --------------------------------------------------------------------------- approve (executes the revocation)
def approve_revocation(*, actor, request_id, authorization, now=None):
    now = now or timezone.now()
    try:
        return _approve_in_tx(actor=actor, request_id=request_id, authorization=authorization, now=now)
    except RevocationExpired:
        _mark_expired(request_id, now)
        raise


@transaction.atomic
def _approve_in_tx(*, actor, request_id, authorization, now):
    peek = AuthorityRequest.objects.filter(pk=request_id, kind=KIND).first()
    if peek is None:
        raise RevocationError("This revocation proposal is not available.", "not_found", 404)
    _lock([actor.user_id, peek.subject_user_id, peek.proposed_by_id])
    require_authorization(
        authorization, actor=actor, operation=OPERATION_REVOKE_APPROVE,
        target_id=peek.subject_user_id, scope=approve_scope(peek.pk),
    )
    request = _load_open(request_id)
    if request.expires_at <= now:
        raise RevocationExpired()
    target_id = request.subject_user_id
    if actor.user_id == target_id:
        raise RevocationError("The target cannot approve their own removal.", "target_cannot_approve")
    if actor.user_id == request.proposed_by_id:
        raise RevocationError("A different holder than the proposer must approve.", "approver_not_independent")
    if request.cosigned_by_id is not None:
        raise RevocationError("This revocation proposal is no longer open.", "not_open")
    if not _is_usable_holder(actor.user_id):
        raise RevocationError("You are not a usable Protected Authority holder.", "approver_not_usable")
    if not _is_usable_holder(request.proposed_by_id):
        raise RevocationError("The proposing holder is no longer a usable holder.", "proposer_not_usable")
    target_holder = (
        ProtectedAuthorityHolder.objects.select_for_update().filter(user_id=target_id, status="active").first()
    )
    if target_holder is None:
        raise RevocationError("The target no longer holds active Protected Authority.", "target_not_active_holder")
    remaining = _usable_non_target(target_id).count()
    if remaining < 2:
        raise RevocationError(
            "Ordinary revocation needs at least two usable holders other than the target.", "insufficient_holders"
        )
    ProtectedAuthorityHolder.objects.filter(pk=target_holder.pk).update(
        status="revoked", revoked_at=now, revoked_by_id=actor.user_id,
        revoke_reason="Involuntary revocation approved by two independent holders.",
    )
    AuthorityRequest.objects.filter(pk=request.pk).update(
        cosigned_by_id=actor.user_id, cosigned_at=now, state="completed", decided_at=now
    )
    request.refresh_from_db()
    _audit_in_tx(
        action="authority_revocation_completed", actor_id=actor.user_id, request=request, reason="approved",
        extra={"approved_by": str(actor.user_id), "holder_id": str(target_holder.pk), "remaining_usable_holders": remaining},
    )
    _notify(
        target_id, "completed", "Your Protected Authority was revoked",
        "Two independent authority holders approved the revocation. Your Admin account is unchanged.", request, now,
    )
    logger.info("event=authority_revocation result=completed holder=%s", target_holder.pk)
    return request


# --------------------------------------------------------------------------- cancel
@transaction.atomic
def cancel_revocation(*, actor, request_id, authorization, now=None):
    now = now or timezone.now()
    peek = AuthorityRequest.objects.filter(pk=request_id, kind=KIND).first()
    if peek is None:
        raise RevocationError("This revocation proposal is not available.", "not_found", 404)
    _lock([actor.user_id, peek.subject_user_id, peek.proposed_by_id])
    require_authorization(
        authorization, actor=actor, operation=OPERATION_REVOKE_CANCEL,
        target_id=peek.subject_user_id, scope=cancel_scope(peek.pk),
    )
    request = _load_open(request_id)
    if actor.user_id != request.proposed_by_id:
        raise RevocationError("Only the proposer can cancel this proposal.", "not_proposer", 403)
    AuthorityRequest.objects.filter(pk=request.pk).update(state="cancelled", decided_at=now)
    request.refresh_from_db()
    _audit_in_tx(action="authority_revocation_cancelled", actor_id=actor.user_id, request=request, reason="cancelled_by_proposer")
    return request


# --------------------------------------------------------------------------- reads
def visible_revocations(user_id, *, now=None):
    """Open revocation proposals, visible to every active holder (the target included) and to nobody else."""
    now = now or timezone.now()
    if not is_active_holder(user_id):
        return []
    queryset = AuthorityRequest.objects.select_related("subject_user", "proposed_by", "cosigned_by").filter(
        kind=KIND, state="proposed"
    )
    return [item for item in queryset.order_by("created_at") if item.expires_at > now]
