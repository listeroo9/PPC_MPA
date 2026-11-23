"""Nominating and adding another Protected Authority holder (Phase 3E-4C-A).

Lifecycle, mapped onto the existing SQL states (no schema change):

    request ``proposed``  -> a holder proposed adding an existing Admin (password + TOTP, bound to the nominee)
                             and, when two or more holders exist, ANOTHER holder cosigned (password + TOTP)
    request ``accepted``  -> the nominee, signed in, explicitly accepted (password). Their PENDING assignment
                             (``granted_how = 'transfer'``, ``granted_by`` = proposer) is created in the same
                             transaction. Nothing is active yet.
    assignment ``active`` -> the nominee completes the existing enrollment workflow (password, enrollment email
                             code, TOTP); that activation also marks the request ``completed``.
    ``cancelled`` / ``expired`` -> nobody gains authority. Cancelling an accepted request revokes the still
                             pending assignment (kept in history).

Rules
- Only an active holder proposes, cosigns or cancels, always through ``authorize_protected_operation``
  (password + fresh TOTP, bound to operation, nominee and request) and re-checked here inside the transaction.
- With exactly one active holder the first holder may nominate the second alone; with two or more, acceptance
  is refused until ANOTHER active holder (not the proposer, never the nominee) has cosigned. The count is taken
  at acceptance, under lock.
- No self-nomination; the nominee must be an active, usable Admin without a live assignment; one open proposal
  per nominee (database unique index); a proposal is valid for ``PROPOSAL_VALIDITY``, and an accepted nominee
  must enroll within ``TRANSFER_ENROLLMENT_VALIDITY`` (enforced in enrollment, including at final activation).
- Stale proposals are marked ``expired`` when next observed (this frees the unique slot); a stale pending
  assignment is revoked (never deleted) when the nominee is nominated again.
- Lock order is the project's: Admin user rows, then the authority advisory lock, then request/holder rows.
  TOTP verification (outside any transaction) happens in the view via ``authorize_protected_operation``.
- Audit rows carry no credentials. Nothing here activates authority, grants it through user updates, or
  revokes an ACTIVE holder.
"""

import logging
import uuid
from datetime import timedelta

from django.db import IntegrityError, connection, transaction
from django.utils import timezone

from apps.domain.models import AuditLog, AuthorityRequest, ProtectedAuthorityHolder, User

from .authority_authorization import (
    OPERATION_CANCEL_NOMINATION,
    OPERATION_COSIGN,
    OPERATION_NOMINATE,
    require_authorization,
)
from .authority_enrollment import TRANSFER_ENROLLMENT_VALIDITY, enrollment_deadline
from .passwords import verify_password

logger = logging.getLogger("apps")

PROPOSAL_VALIDITY = timedelta(days=7)
KIND = "add"


class NominationError(Exception):
    """A controlled refusal. Messages are generic enough for the caller and never contain credentials."""

    def __init__(self, message, reason, status=400):
        super().__init__(message)
        self.reason = reason
        self.status = status


# --------------------------------------------------------------------------- scopes (authorization binding)
def nominate_scope():
    return ("nominate",)


def cosign_scope(request_id):
    return (f"cosign:{request_id}",)


def cancel_scope(request_id):
    return (f"cancel:{request_id}",)


# --------------------------------------------------------------------------- helpers
def is_active_holder(user_id):
    return ProtectedAuthorityHolder.objects.filter(user_id=user_id, status="active").exists()


def _eligible(user):
    return bool(
        user is not None
        and user.status == "active"
        and not user.must_change_password
        and user.role.role_code == "admin"
    )


def _lock(user_ids):
    """Admin rows first, then the listed users, then the authority advisory lock."""
    from .account_services import _lock_active_admin_ids

    _lock_active_admin_ids()
    users = list(
        User.objects.select_for_update(of=("self",))
        .select_related("role")
        .filter(pk__in=list(user_ids))
        .order_by("user_id")
    )
    with connection.cursor() as cursor:
        cursor.execute("SELECT authority_serialize()")
    return {user.pk: user for user in users}


def _audit_in_tx(*, action, actor_id, request, status="Success", reason, extra=None):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user_id=actor_id,
        action=action,
        entity_type="authority_request",
        entity_id=request.pk if request is not None else None,
        status=status,
        module="Identity",
        target_label="Protected authority nomination",
        details=f"{action.replace('_', ' ').capitalize()}.",
        metadata={
            "reason": reason,
            "request_id": str(request.pk) if request is not None else None,
            "nominee_id": str(request.subject_user_id) if request is not None else None,
            **(extra or {}),
        },
        severity="high",
        created_at=timezone.now(),
    )


def record_refusal(*, actor_id, reason, request_id=None, nominee_id=None):
    """Own transaction; never raises into the caller's error path."""
    try:
        with transaction.atomic():
            AuditLog.objects.create(
                audit_log_id=uuid.uuid4(),
                actor_user_id=actor_id,
                action="authority_nomination_refused",
                entity_type="authority_request",
                entity_id=request_id,
                status="Failure",
                module="Identity",
                target_label="Protected authority nomination",
                details="Authority nomination refused.",
                metadata={"reason": reason, "request_id": str(request_id) if request_id else None,
                          "nominee_id": str(nominee_id) if nominee_id else None},
                severity="high",
                created_at=timezone.now(),
            )
    except Exception:  # noqa: BLE001 - an audit problem must not mask the refusal
        logger.info("event=authority_nomination result=refused reason=%s", reason)


def _live_assignment(user_id):
    return ProtectedAuthorityHolder.objects.filter(user_id=user_id).exclude(status="revoked").first()


def _assignment_blocks(holder, now):
    """A live assignment blocks a new nomination unless it is a stale (expired) pending one."""
    if holder is None:
        return False
    if holder.status == "active":
        return True
    deadline = enrollment_deadline(holder)
    return deadline is None or deadline > now


def _expire_stale_requests(subject_id, now):
    """Mark open requests of this nominee that can no longer succeed as expired (frees the unique slot)."""
    stale = AuthorityRequest.objects.select_for_update().filter(
        subject_user_id=subject_id, kind=KIND, state__in=("proposed", "accepted")
    )
    for request in stale:
        if request.state == "proposed" and request.expires_at <= now:
            AuthorityRequest.objects.filter(pk=request.pk).update(state="expired", decided_at=now)
        elif request.state == "accepted":
            assignment = ProtectedAuthorityHolder.objects.filter(
                user_id=subject_id, status="pending_enrollment", granted_how="transfer"
            ).first()
            if assignment is None or enrollment_deadline(assignment) <= now:
                AuthorityRequest.objects.filter(pk=request.pk).update(state="expired", decided_at=now)


def _open_request(request_id):
    return AuthorityRequest.objects.select_for_update().filter(pk=request_id, kind=KIND).first()


def _require_open(request, now, *, states=("proposed",)):
    if request is None:
        raise NominationError("This nomination is not available.", "not_found", 404)
    if request.state not in states:
        raise NominationError("This nomination is no longer open.", "not_open")
    if request.state == "proposed" and request.expires_at <= now:
        raise NominationExpired()  # the caller marks it expired in its own transaction (a raise rolls this one back)


class NominationExpired(NominationError):
    def __init__(self):
        super().__init__("This nomination has expired.", "expired")


def _mark_expired(request_id, now):
    with transaction.atomic():
        AuthorityRequest.objects.filter(pk=request_id, state="proposed", expires_at__lte=now).update(
            state="expired", decided_at=now
        )


# --------------------------------------------------------------------------- precheck (read only)
def precheck_proposal(*, actor_id, nominee_id, now=None):
    """What the proposal service will enforce, so a holder is not asked to spend a code on a nomination that
    cannot succeed. Raises ``NominationError``."""
    now = now or timezone.now()
    if actor_id == nominee_id:
        raise NominationError("You cannot nominate yourself.", "self_nomination")
    nominee = User.objects.select_related("role").filter(pk=nominee_id).first()
    if not _eligible(nominee):
        raise NominationError("The nominee must be an active, usable Admin.", "nominee_ineligible")
    if _assignment_blocks(_live_assignment(nominee_id), now):
        raise NominationError("This account already has a Protected Authority assignment.", "already_assigned")
    open_request = AuthorityRequest.objects.filter(
        subject_user_id=nominee_id, kind=KIND, state__in=("proposed", "accepted")
    ).first()
    if open_request is not None:
        if open_request.state == "accepted":
            # Open only while the nominee's pending assignment can still be enrolled.
            assignment = ProtectedAuthorityHolder.objects.filter(
                user_id=nominee_id, status="pending_enrollment", granted_how="transfer"
            ).first()
            still_open = assignment is not None and enrollment_deadline(assignment) > now
        else:
            still_open = open_request.expires_at > now
        if still_open:
            raise NominationError("A nomination for this account is already open.", "duplicate_proposal")


def precheck_cosign(*, actor_id, request_id, now=None):
    now = now or timezone.now()
    request = AuthorityRequest.objects.filter(pk=request_id, kind=KIND).first()
    if request is None or request.state != "proposed" or request.expires_at <= now:
        raise NominationError("This nomination is not open.", "not_open")
    if actor_id in (request.proposed_by_id, request.subject_user_id):
        raise NominationError("A different holder must cosign this nomination.", "cosigner_not_independent")
    if request.cosigned_by_id is not None:
        raise NominationError("This nomination has already been cosigned.", "already_cosigned")
    return request


def precheck_cancel(*, request_id):
    request = AuthorityRequest.objects.filter(pk=request_id, kind=KIND).first()
    if request is None or request.state not in ("proposed", "accepted"):
        raise NominationError("This nomination is not open.", "not_open")
    return request


# --------------------------------------------------------------------------- propose
@transaction.atomic
def propose_nomination(*, actor, nominee_id, authorization, note=None, now=None):
    now = now or timezone.now()
    if actor.user_id == nominee_id:
        raise NominationError("You cannot nominate yourself.", "self_nomination")
    users = _lock([actor.user_id, nominee_id])
    require_authorization(
        authorization, actor=actor, operation=OPERATION_NOMINATE, target_id=nominee_id, scope=nominate_scope()
    )
    nominee = users.get(nominee_id)
    if not _eligible(nominee):
        raise NominationError("The nominee must be an active, usable Admin.", "nominee_ineligible")
    if _assignment_blocks(_live_assignment(nominee_id), now):
        raise NominationError("This account already has a Protected Authority assignment.", "already_assigned")
    _expire_stale_requests(nominee_id, now)
    try:
        with transaction.atomic():  # a savepoint, so the unique-index failure leaves the outer one usable
            request = AuthorityRequest.objects.create(
                request_id=uuid.uuid4(),
                kind=KIND,
                subject_user_id=nominee_id,
                proposed_by_id=actor.user_id,
                state="proposed",
                reason=(note or None),
                expires_at=now + PROPOSAL_VALIDITY,
                created_at=now,
                updated_at=now,
            )
    except IntegrityError:
        raise NominationError("A nomination for this account is already open.", "duplicate_proposal") from None
    _audit_in_tx(action="authority_nomination_proposed", actor_id=actor.user_id, request=request, reason="proposed")
    return request


# --------------------------------------------------------------------------- cosign
def cosign_nomination(*, actor, request_id, authorization, now=None):
    now = now or timezone.now()
    try:
        return _cosign_in_tx(actor=actor, request_id=request_id, authorization=authorization, now=now)
    except NominationExpired:
        _mark_expired(request_id, now)
        raise


@transaction.atomic
def _cosign_in_tx(*, actor, request_id, authorization, now):
    request = AuthorityRequest.objects.filter(pk=request_id, kind=KIND).first()
    if request is None:
        raise NominationError("This nomination is not available.", "not_found", 404)
    _lock([actor.user_id, request.subject_user_id, request.proposed_by_id])
    require_authorization(
        authorization, actor=actor, operation=OPERATION_COSIGN,
        target_id=request.subject_user_id, scope=cosign_scope(request.pk),
    )
    request = _open_request(request_id)
    _require_open(request, now)
    if actor.user_id in (request.proposed_by_id, request.subject_user_id):
        raise NominationError("A different holder must cosign this nomination.", "cosigner_not_independent")
    if request.cosigned_by_id is not None:
        raise NominationError("This nomination has already been cosigned.", "already_cosigned")
    AuthorityRequest.objects.filter(pk=request.pk).update(cosigned_by_id=actor.user_id, cosigned_at=now)
    request.refresh_from_db()
    _audit_in_tx(action="authority_nomination_cosigned", actor_id=actor.user_id, request=request, reason="cosigned")
    return request


# --------------------------------------------------------------------------- nominee acceptance
def accept_nomination(*, nominee, request_id, current_password, now=None):
    """The signed-in nominee explicitly accepts; their pending assignment is created (not activated)."""
    _require_top_level()
    now = now or timezone.now()
    fresh = User.objects.select_related("role").filter(pk=nominee.user_id).first()
    if not _eligible(fresh) or not isinstance(current_password, str) or not verify_password(
        current_password, fresh.password_hash
    ):
        raise NominationError("This nomination could not be accepted.", "credentials_invalid")
    try:
        return _accept_in_tx(nominee_id=nominee.user_id, request_id=request_id, now=now)
    except NominationExpired:
        _mark_expired(request_id, now)
        raise


@transaction.atomic
def _accept_in_tx(*, nominee_id, request_id, now):
    peek = AuthorityRequest.objects.filter(pk=request_id, kind=KIND).first()
    if peek is None or peek.subject_user_id != nominee_id:  # only the nominee, never someone else
        raise NominationError("This nomination is not available.", "not_found", 404)
    users = _lock([nominee_id, peek.proposed_by_id])
    request = _open_request(request_id)
    _require_open(request, now)
    nominee = users.get(nominee_id)
    if not _eligible(nominee):
        raise NominationError("This nomination could not be accepted.", "nominee_ineligible")
    active = ProtectedAuthorityHolder.objects.filter(status="active")
    active_count = active.count()
    if active_count == 0:
        raise NominationError("There is no active holder to add to.", "no_active_holder")
    if not active.filter(user_id=request.proposed_by_id).exists():
        raise NominationError("The proposing holder no longer holds authority.", "proposer_not_active")
    if active_count >= 2:
        cosigner_ok = request.cosigned_by_id is not None and active.filter(user_id=request.cosigned_by_id).exists()
        if not cosigner_ok:
            raise NominationError("Another holder must cosign this nomination first.", "cosign_required")
    existing = _live_assignment(nominee_id)
    if existing is not None:
        if _assignment_blocks(existing, now):
            raise NominationError("This account already has a Protected Authority assignment.", "already_assigned")
        ProtectedAuthorityHolder.objects.filter(pk=existing.pk).update(  # stale pending: revoked, kept in history
            status="revoked", revoked_at=now,
            revoke_reason="Expired pending assignment, replaced by a new accepted nomination.",
        )
    holder = ProtectedAuthorityHolder.objects.create(
        holder_id=uuid.uuid4(), user_id=nominee_id, status="pending_enrollment", granted_how="transfer",
        granted_by_id=request.proposed_by_id, granted_at=now, created_at=now, updated_at=now,
    )
    AuthorityRequest.objects.filter(pk=request.pk).update(state="accepted")
    _audit_in_tx(
        action="authority_nomination_accepted", actor_id=nominee_id, request=request, reason="accepted",
        extra={"holder_id": str(holder.pk), "enroll_within_days": TRANSFER_ENROLLMENT_VALIDITY.days},
    )
    return holder


def _require_top_level():
    if connection.in_atomic_block:
        raise RuntimeError("Nomination acceptance must not run inside an open transaction.")


# --------------------------------------------------------------------------- decline / cancel
def decline_nomination(*, nominee, request_id, current_password, now=None):
    _require_top_level()
    now = now or timezone.now()
    fresh = User.objects.select_related("role").filter(pk=nominee.user_id).first()
    if not _eligible(fresh) or not isinstance(current_password, str) or not verify_password(
        current_password, fresh.password_hash
    ):
        raise NominationError("This nomination could not be declined.", "credentials_invalid")
    return _close_request(request_id, now=now, actor_id=nominee.user_id, nominee_only=True,
                          action="authority_nomination_declined", reason="declined_by_nominee")


def cancel_nomination(*, actor, request_id, authorization, now=None):
    now = now or timezone.now()
    return _close_request(request_id, now=now, actor_id=actor.user_id, nominee_only=False,
                          action="authority_nomination_cancelled", reason="cancelled_by_holder",
                          actor=actor, authorization=authorization)


@transaction.atomic
def _close_request(request_id, *, now, actor_id, nominee_only, action, reason, actor=None, authorization=None):
    peek = AuthorityRequest.objects.filter(pk=request_id, kind=KIND).first()
    if peek is None or (nominee_only and peek.subject_user_id != actor_id):
        raise NominationError("This nomination is not available.", "not_found", 404)
    _lock([actor_id, peek.subject_user_id, peek.proposed_by_id])
    if not nominee_only:
        require_authorization(
            authorization, actor=actor, operation=OPERATION_CANCEL_NOMINATION,
            target_id=peek.subject_user_id, scope=cancel_scope(peek.pk),
        )
    request = _open_request(request_id)
    if request is None or request.state not in ("proposed", "accepted"):
        raise NominationError("This nomination is no longer open.", "not_open")
    if request.state == "accepted":
        pending = ProtectedAuthorityHolder.objects.select_for_update().filter(
            user_id=request.subject_user_id, status="pending_enrollment", granted_how="transfer"
        ).first()
        if pending is not None:  # never touches an ACTIVE holder (an active one means the request completed)
            ProtectedAuthorityHolder.objects.filter(pk=pending.pk).update(
                status="revoked", revoked_at=now, revoke_reason=f"Nomination closed: {reason}.",
            )
    AuthorityRequest.objects.filter(pk=request.pk).update(state="cancelled", decided_at=now)
    _audit_in_tx(action=action, actor_id=actor_id, request=request, reason=reason)
    request.refresh_from_db()
    return request


# --------------------------------------------------------------------------- reads
def visible_nominations(user_id, *, now=None):
    """Open nominations the caller may see: their own (as nominee) or, for an active holder, all open ones."""
    now = now or timezone.now()
    queryset = AuthorityRequest.objects.select_related("subject_user", "proposed_by", "cosigned_by").filter(
        kind=KIND, state__in=("proposed", "accepted")
    )
    if not is_active_holder(user_id):
        queryset = queryset.filter(subject_user_id=user_id)
    return [request for request in queryset.order_by("created_at") if request.state == "accepted" or request.expires_at > now]
