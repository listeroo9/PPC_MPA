"""Research access requests and one-time claims (Phase R4A, domain layer only).

Flow:  researcher submits a request (no account)  ->  Admin approves/rejects  ->
approval issues a one-time claim secret (shown once to the Admin for out-of-band
delivery)  ->  researcher redeems the claim exactly once  ->  a normal Research
API credential is created through the existing credential generator, with its
lifetime starting at the moment of redemption.

No HTTP endpoints, UI or email exist yet (Phase R4B). Researchers never get a
`users` row or any dashboard role. Requester email is unverified and is never
treated as identity proof or enforced unique.

Lock order is always: request row -> claim rows, so approve / re-issue / redeem
cannot deadlock each other.
"""

from dataclasses import dataclass, field
from datetime import timedelta
import hmac
import uuid

from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.db.models import F, Q, Value
from django.db.models.functions import Greatest
from django.utils import timezone

from apps.domain.models import (
    AuditLog,
    ResearchAccessGrant,
    ResearchAccessRequest,
    ResearchAccessRequestItem,
    ResearchApiClaim,
    ResearchApiClient,
)

from .grants import (
    CONFIRMATION_DECLINED,
    CONFIRMATION_PENDING,
    DECLINE_REASON,
    apply_decisions,
    create_grant_from_decisions,
    create_request_items,
    decide_request_items,
    ensure_all_request_items,
    grant_is_usable,
    grant_summary,
)
from .request_items import legacy_decisions, legacy_items, parse_decisions, parse_submission
from .scopes import InvalidResearchScope, normalize_research_scopes
from .services import (
    _MAX_TOKEN_GENERATION_ATTEMPTS,
    _TEXT_LIMITS,
    IssuedResearchCredential,
    ResearchClientError,
    ResearchClientStateError,
    ResearchClientValidationError,
    _create_client,
    _require_active_admin,
)
from .tokens import (
    digest_claim_secret,
    digest_status_code,
    generate_claim_secret,
    generate_status_code,
    parse_claim_secret_prefix,
    parse_status_code_prefix,
    unknown_claim_digest,
    unknown_status_digest,
)

# Short-lived Researcher Access model. Admin selects both at approval; finite only.
CLAIM_LIFETIME_DAYS_OPTIONS = (1, 3, 7)
CLAIM_LIFETIME_DAYS_DEFAULT = 1
TOKEN_LIFETIME_DAYS_OPTIONS = (1, 3, 7, 14, 30)
TOKEN_LIFETIME_DAYS_DEFAULT = 3

# research_api_clients.organization is NOT NULL/non-blank; independent
# researchers (no organization on the request) get this label on their client.
INDEPENDENT_RESEARCHER_ORGANIZATION = "Independent researcher"

_ADMIN_NOTE_MAX = 2000
_MODULE = "Research API Access"
GENERIC_CLAIM_FAILURE = "Invalid or expired claim."


class ClaimInvalid(ResearchClientError):
    """Single generic failure for every unredeemable claim (unknown, malformed,
    wrong secret, used, expired, invalidated, request not approved). Never says which."""


@dataclass(frozen=True)
class IssuedClaim:
    """Returned once at approval/re-issue. The plaintext claim secret is never stored."""

    request: ResearchAccessRequest
    claim: ResearchApiClaim
    secret: str = field(repr=False)


# ---------------------------------------------------------------- validation
def _required_text(value, label, limit):
    if not isinstance(value, str) or not value.strip():
        raise ResearchClientValidationError(f"{label} is required.")
    value = value.strip()
    if len(value) > limit:
        raise ResearchClientValidationError(f"{label} must be at most {limit} characters.")
    return value


def _clean_requester(*, requester_name, requester_email, purpose, organization):
    name = _required_text(requester_name, "Requester name", _TEXT_LIMITS["name"])
    email = _required_text(requester_email, "Requester email", _TEXT_LIMITS["contact_email"])
    try:
        validate_email(email)
    except DjangoValidationError as exc:
        raise ResearchClientValidationError("Requester email is invalid.") from exc
    purpose = _required_text(purpose, "Purpose", _TEXT_LIMITS["purpose"])
    if organization is None:
        organization = None
    elif isinstance(organization, str):
        organization = organization.strip() or None  # blank -> NULL (optional)
        if organization is not None and len(organization) > _TEXT_LIMITS["organization"]:
            raise ResearchClientValidationError(
                f"Organization must be at most {_TEXT_LIMITS['organization']} characters."
            )
    else:
        raise ResearchClientValidationError("Organization must be text.")
    return name, email, purpose, organization


def _clean_scopes(scopes):
    try:
        return normalize_research_scopes(scopes)
    except InvalidResearchScope as exc:
        raise ResearchClientValidationError(str(exc)) from exc


def _clean_preset(value, options, label):
    # `type(...) is int` also rejects bool (True == 1).
    if type(value) is not int or value not in options:
        raise ResearchClientValidationError(
            f"{label} must be one of {', '.join(str(option) for option in options)} days."
        )
    return value


def _clean_note(note, *, required):
    if note is None or (isinstance(note, str) and not note.strip()):
        if required:
            raise ResearchClientValidationError("An admin note is required.")
        return None
    if not isinstance(note, str):
        raise ResearchClientValidationError("Admin note must be text.")
    note = note.strip()
    if len(note) > _ADMIN_NOTE_MAX:
        raise ResearchClientValidationError(f"Admin note must be at most {_ADMIN_NOTE_MAX} characters.")
    return note


# --------------------------------------------------------------------- audit
def _record_audit(*, actor, entity_type, entity_id, action, target_label, details, metadata, now):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        status="Success",
        module=_MODULE,
        target_label=target_label,
        details=details,
        # Ids, prefixes and scopes only: never a secret, token, hash or email.
        metadata=metadata,
        created_at=now,
    )


def _request_label(request):
    return f"Access request from {request.requester_name}"


# ------------------------------------------------------------------ requests
@transaction.atomic
def create_access_request(
    *,
    requester_name,
    requester_email,
    purpose,
    requested_scopes=None,
    organization=None,
    items=None,
    requested_token_lifetime_days=None,
    now=None,
):
    """Submit a pending request. Unauthenticated by design. Creates no user, role or
    credential. Duplicate emails are allowed.

    Phase 2C-D: ``items`` (dataset + target selection, see request_items) or the legacy
    ``requested_scopes`` array (= explicit 'all' items); both together is rejected. The
    whole payload is validated before anything is written. A one-time status code is
    generated; only its prefix + keyed digest are stored and the plaintext is attached
    to the returned instance as ``issued_status_code`` (shown once, never persisted).
    """
    now = now or timezone.now()
    name, email, purpose, organization = _clean_requester(
        requester_name=requester_name,
        requester_email=requester_email,
        purpose=purpose,
        organization=organization,
    )
    requested = parse_submission(items=items, requested_scopes=requested_scopes)
    if requested is None:
        requested = legacy_items(_clean_scopes(requested_scopes))
    scopes = sorted(item.scope for item in requested)
    advisory_days = None
    if requested_token_lifetime_days is not None:
        advisory_days = _clean_preset(requested_token_lifetime_days, TOKEN_LIFETIME_DAYS_OPTIONS, "Requested access duration")
    for _ in range(_MAX_TOKEN_GENERATION_ATTEMPTS):
        status_code = generate_status_code()
        try:
            with transaction.atomic():
                request = ResearchAccessRequest.objects.create(
                    request_id=uuid.uuid4(),
                    requester_name=name,
                    requester_email=email,
                    organization=organization,
                    purpose=purpose,
                    requested_scopes=scopes,
                    status="pending",
                    submitted_at=now,
                    requested_token_lifetime_days=advisory_days,
                    status_prefix=status_code.prefix,
                    status_hash=status_code.digest,
                )
        except IntegrityError:
            continue  # status-code prefix/digest collision (astronomically unlikely)
        break
    else:
        raise ResearchClientError("A unique request status code could not be generated.")
    create_request_items(request, requested, now)
    _record_audit(
        actor=None,
        entity_type="research_access_request",
        entity_id=request.request_id,
        action="research_access_request_submitted",
        target_label=_request_label(request),
        details="Research access request submitted.",
        metadata={
            "request_id": str(request.request_id),
            "requested_scopes": scopes,
            # Modes and counts only: never the description text or the record ids.
            "items": [
                {"scope": item.scope, "target_mode": item.target_mode, "selected_count": len(item.target_ids)}
                for item in requested
            ],
        },
        now=now,
    )
    request.issued_status_code = status_code.plaintext
    return request


def _issue_claim(request, now):
    """Create a new live claim for a locked, approved request."""
    expires_at = now + timedelta(days=request.claim_lifetime_days)
    for _ in range(_MAX_TOKEN_GENERATION_ATTEMPTS):
        generated = generate_claim_secret()
        try:
            with transaction.atomic():
                claim = ResearchApiClaim.objects.create(
                    claim_id=uuid.uuid4(),
                    request=request,
                    claim_prefix=generated.prefix,
                    claim_hash=generated.digest,
                    created_at=now,
                    expires_at=expires_at,
                )
        except IntegrityError:
            # Prefix/digest collision (astronomically unlikely); regenerate.
            continue
        return claim, generated.plaintext
    raise ResearchClientError("A unique claim secret could not be generated.")


def _lock_request(request_id):
    return ResearchAccessRequest.objects.select_for_update().filter(pk=request_id).first()


@transaction.atomic
def approve_access_request(
    *,
    actor,
    request_id,
    granted_scopes=None,
    items=None,
    claim_lifetime_days=CLAIM_LIFETIME_DAYS_DEFAULT,
    token_lifetime_days=TOKEN_LIFETIME_DAYS_DEFAULT,
    admin_note=None,
    now=None,
):
    """Approve a pending request (wholly or partially) and issue its first one-time claim.

    Active Admin only. Phase 2C-D: per-dataset ``items`` decisions (narrowing only;
    assisted datasets may receive Admin-matched records with a note) or the legacy
    ``granted_scopes`` array (each granted dataset approved exactly as requested).
    Everything happens in ONE transaction under the request row lock: Admin matches
    and decisions, the request, the complete grant, then the claim. Once the claim
    exists the database freezes the grant's contents. Returns IssuedClaim (secret shown
    once) or None if the request does not exist.
    """
    admin = _require_active_admin(actor)
    now = now or timezone.now()
    request = _lock_request(request_id)
    if request is None:
        return None
    if request.status != "pending":
        raise ResearchClientStateError("Only a pending access request can be approved.")
    claim_days = _clean_preset(claim_lifetime_days, CLAIM_LIFETIME_DAYS_OPTIONS, "Claim lifetime")
    token_days = _clean_preset(token_lifetime_days, TOKEN_LIFETIME_DAYS_OPTIONS, "API token lifetime")
    note = _clean_note(admin_note, required=False)

    ensure_all_request_items(request, now)  # requests stored before item support
    request_items = list(
        ResearchAccessRequestItem.objects.filter(request_id=request.request_id)
        .prefetch_related("targets")
        .order_by("scope")
    )
    decisions = parse_decisions(request_items, items=items, granted_scopes=granted_scopes)
    if decisions is None:
        granted = _clean_scopes(granted_scopes)
        if not set(granted) <= set(request.requested_scopes):
            raise ResearchClientValidationError("Granted scopes must be a subset of the requested scopes.")
        decisions = legacy_decisions(request_items, granted)
    approved = [decision for decision in decisions if decision.approved]
    if not approved:
        raise ResearchClientValidationError(
            "Approve at least one dataset, or reject the request (a reason is required)."
        )
    granted = sorted(decision.item.scope for decision in approved)

    request_rows = apply_decisions(request, decisions, admin=admin, now=now)
    request.status = "approved"
    request.reviewed_at = now
    request.reviewed_by = admin
    request.granted_scopes = granted
    request.claim_lifetime_days = claim_days
    request.token_lifetime_days = token_days
    request.admin_note = note
    request.save(
        update_fields=[
            "status", "reviewed_at", "reviewed_by", "granted_scopes",
            "claim_lifetime_days", "token_lifetime_days", "admin_note",
        ]
    )
    grant = create_grant_from_decisions(request, decisions, request_rows, admin=admin, now=now)
    claim, secret = _issue_claim(request, now)  # after this the grant contents are frozen

    label = _request_label(request)
    _record_audit(
        actor=admin,
        entity_type="research_access_request",
        entity_id=request.request_id,
        action="research_access_request_approved",
        target_label=label,
        details="Research access request approved.",
        metadata={
            "request_id": str(request.request_id),
            "claim_id": str(claim.claim_id),
            "claim_prefix": claim.claim_prefix,
            "requested_scopes": list(request.requested_scopes),
            "granted_scopes": granted,
            "claim_lifetime_days": claim_days,
            "token_lifetime_days": token_days,
            "claim_expires_at": claim.expires_at.isoformat(),
        },
        now=now,
    )
    _record_grant_audits(request, grant, decisions, admin=admin, label=label, now=now)
    issued = IssuedClaim(request=request, claim=claim, secret=secret)
    return issued


def _record_grant_audits(request, grant, decisions, *, admin, label, now):
    """Grant creation / partial approval / Admin matching. Counts and modes only:
    never record ids, descriptions, notes or secrets."""
    per_item = [
        {
            "scope": decision.item.scope,
            "requested_mode": decision.item.target_mode,
            "decision": "approved" if decision.approved else "rejected",
            "granted_mode": decision.grant_mode,
            "kept": len(decision.keep_target_ids),
            "matched": len(decision.matched_target_ids),
            "narrowed_to": len(decision.narrowed_target_ids),
        }
        for decision in decisions
    ]
    base = {"request_id": str(request.request_id), "grant_id": str(grant.grant_id)}
    _record_audit(
        actor=admin, entity_type="research_access_grant", entity_id=grant.grant_id,
        action="research_grant_created", target_label=label, details="Research access grant created.",
        metadata={**base, "researcher_confirmation": grant.researcher_confirmation, "items": per_item}, now=now,
    )
    researcher_counts = {}
    for decision in decisions:
        researcher_counts[decision.item.request_item_id] = sum(
            1 for target in decision.item.targets.all() if target.origin == "researcher"
        )
    partial = any(
        not decision.approved
        or decision.narrowed_target_ids
        or (decision.item.target_mode != "all" and len(decision.keep_target_ids) < researcher_counts[decision.item.request_item_id])
        for decision in decisions
    )
    if partial:
        _record_audit(
            actor=admin, entity_type="research_access_request", entity_id=request.request_id,
            action="research_access_request_partially_approved", target_label=label,
            details="Research access request approved in part.", metadata={**base, "items": per_item}, now=now,
        )
    matched = [decision for decision in decisions if decision.matched_target_ids]
    if matched:
        _record_audit(
            actor=admin, entity_type="research_access_request", entity_id=request.request_id,
            action="research_access_targets_matched", target_label=label,
            details="Records matched to an assisted description; researcher confirmation required.",
            metadata={**base, "datasets": [{"scope": d.item.scope, "matched": len(d.matched_target_ids)} for d in matched]},
            now=now,
        )


@transaction.atomic
def reject_access_request(*, actor, request_id, admin_note, now=None):
    """Reject a pending request. Active Admin only; a note is required."""
    admin = _require_active_admin(actor)
    now = now or timezone.now()
    request = _lock_request(request_id)
    if request is None:
        return None
    if request.status != "pending":
        raise ResearchClientStateError("Only a pending access request can be rejected.")
    note = _clean_note(admin_note, required=True)
    ensure_all_request_items(request, now)
    decide_request_items(request, approved_scopes=(), admin=admin, now=now)
    request.status = "rejected"
    request.reviewed_at = now
    request.reviewed_by = admin
    request.admin_note = note
    request.save(update_fields=["status", "reviewed_at", "reviewed_by", "admin_note"])
    _record_audit(
        actor=admin,
        entity_type="research_access_request",
        entity_id=request.request_id,
        action="research_access_request_rejected",
        target_label=_request_label(request),
        details="Research access request rejected.",
        metadata={"request_id": str(request.request_id)},
        now=now,
    )
    return request


@transaction.atomic
def create_claim(*, actor, request_id, now=None):
    """Admin re-issue of a claim for an approved, not-yet-claimed request.

    Sets `invalidated_at` on every older live (unclaimed, uninvalidated) claim —
    never touching `expires_at` — then issues a new claim. The old secret fails
    immediately with the same generic ClaimInvalid.
    """
    admin = _require_active_admin(actor)
    now = now or timezone.now()
    request = _lock_request(request_id)
    if request is None:
        return None
    if request.status != "approved":
        raise ResearchClientStateError("A claim can only be issued for an approved access request.")
    claims = ResearchApiClaim.objects.filter(request_id=request.request_id)
    if claims.filter(claimed_at__isnull=False).exists():
        raise ResearchClientStateError(
            "This access request has already been claimed, so a new claim link cannot be issued. If the researcher lost "
            "the token, revoke the credential in Research API Access and ask them to submit a new request."
        )
    grant = ResearchAccessGrant.objects.filter(request_id=request.request_id).first()
    if grant is None or grant.revoked_at is not None or grant.researcher_confirmation == CONFIRMATION_DECLINED:
        raise ResearchClientStateError(
            "This access was declined or revoked; the researcher needs to submit a new request."
        )
    live = claims.filter(claimed_at__isnull=True, invalidated_at__isnull=True)
    invalidated_ids = [str(pk) for pk in live.values_list("claim_id", flat=True)]
    # Greatest(): invalidated_at must stay >= created_at even under clock skew.
    live.update(invalidated_at=Greatest(Value(now), F("created_at")))
    claim, secret = _issue_claim(request, now)
    _record_audit(
        actor=admin,
        entity_type="research_access_request",
        entity_id=request.request_id,
        action="research_claim_issued",
        target_label=_request_label(request),
        details="Research claim re-issued.",
        metadata={
            "request_id": str(request.request_id),
            "claim_id": str(claim.claim_id),
            "claim_prefix": claim.claim_prefix,
            "invalidated_claim_ids": invalidated_ids,
            "claim_expires_at": claim.expires_at.isoformat(),
        },
        now=now,
    )
    return IssuedClaim(request=request, claim=claim, secret=secret)


class ConfirmationRequired(ResearchClientError):
    """The claim is valid but its grant contains Admin-matched records the researcher
    has not accepted yet. Only ever raised to the holder of a valid claim secret."""


class NothingToDecline(ResearchClientError):
    """The claim is valid but its grant has no pending Admin-matched records."""


def _verify_claim_secret(raw_claim_secret):
    """Unlocked lookup + constant-time compare, so wrong secrets never take locks."""
    prefix = parse_claim_secret_prefix(raw_claim_secret)
    presented = (
        digest_claim_secret(raw_claim_secret) if isinstance(raw_claim_secret, str) else unknown_claim_digest()
    )
    candidate = None
    if prefix is not None:
        candidate = ResearchApiClaim.objects.filter(claim_prefix=prefix).only("claim_id", "request_id", "claim_hash").first()
    expected = candidate.claim_hash if candidate is not None else unknown_claim_digest()
    if not hmac.compare_digest(presented.encode("ascii"), expected.encode("ascii")) or candidate is None:
        raise ClaimInvalid(GENERIC_CLAIM_FAILURE)
    return candidate


def _live_claim_or_invalid(request, claim, now):
    if (
        request is None
        or claim is None
        or request.status != "approved"
        or claim.claimed_at is not None
        or claim.invalidated_at is not None
        or not now < claim.expires_at
    ):
        raise ClaimInvalid(GENERIC_CLAIM_FAILURE)


def preview_claim(raw_claim_secret, *, now=None):
    """What a valid, unredeemed claim would grant. Read-only: redeems nothing.

    Only the holder of the one-time claim secret gets this (the public request
    reference alone is never enough). Every failure is the generic ClaimInvalid.
    """
    now = now or timezone.now()
    candidate = _verify_claim_secret(raw_claim_secret)
    request = ResearchAccessRequest.objects.filter(pk=candidate.request_id).first()
    claim = ResearchApiClaim.objects.filter(pk=candidate.claim_id).first()
    _live_claim_or_invalid(request, claim, now)
    grant = ResearchAccessGrant.objects.filter(request_id=request.request_id).first()
    if grant is None or grant.revoked_at is not None or grant.researcher_confirmation == CONFIRMATION_DECLINED:
        raise ClaimInvalid(GENERIC_CLAIM_FAILURE)
    summary = grant_summary(grant)
    return {
        "confirmation_required": grant.researcher_confirmation == CONFIRMATION_PENDING,
        "token_lifetime_days": request.token_lifetime_days,
        "claim_expires_at": claim.expires_at.isoformat(),
        "datasets": [
            {
                "scope": item["scope"],
                "target_kind": item["target_kind"],
                "target_mode": item["target_mode"],
                "targets": [
                    {
                        "id": target["id"],
                        "label": target["label"],
                        # The researcher sees which records THEY chose and which were matched for them.
                        "source": "matched_by_admin" if target["origin"] == "admin_resolution" else "selected_by_you"
                        if target["origin"] == "researcher" else "chosen_by_admin",
                    }
                    for target in item["targets"]
                ],
            }
            for item in summary["items"]
        ],
    }


def claim_access_request(raw_claim_secret, *, accept_matched_targets=False, now=None):
    """Redeem a one-time claim secret exactly once.

    Returns IssuedResearchCredential (the API token is shown once, never stored).
    Every failure raises the same generic ClaimInvalid, EXCEPT a valid claim whose grant
    still awaits the researcher's acceptance of Admin-matched records: that raises
    ConfirmationRequired unless ``accept_matched_targets`` is True, in which case the
    acceptance and the credential are recorded in the same transaction. The API token's
    expiry is `claim time + token_lifetime_days`.
    """
    now = now or timezone.now()
    candidate = _verify_claim_secret(raw_claim_secret)
    try:
        with transaction.atomic():
            # Request first, then claim (same order as approve / re-issue / decline).
            request = _lock_request(candidate.request_id)
            claim = ResearchApiClaim.objects.select_for_update().filter(pk=candidate.claim_id).first()
            _live_claim_or_invalid(request, claim, now)
            grant = ResearchAccessGrant.objects.select_for_update().filter(request_id=request.request_id).first()
            if grant is None or grant.revoked_at is not None or grant.researcher_confirmation == CONFIRMATION_DECLINED:
                raise ClaimInvalid(GENERIC_CLAIM_FAILURE)
            if grant.researcher_confirmation == CONFIRMATION_PENDING:
                if accept_matched_targets is not True:
                    raise ConfirmationRequired(
                        "Review the records matched to your description and accept them to claim your access."
                    )
                grant.researcher_confirmation = "accepted"
                grant.researcher_responded_at = now
                grant.save(update_fields=["researcher_confirmation", "researcher_responded_at"])
                _record_audit(
                    actor=None, entity_type="research_access_grant", entity_id=grant.grant_id,
                    action="research_access_matches_accepted", target_label=_request_label(request),
                    details="Researcher accepted the records matched to their description.",
                    metadata={"request_id": str(request.request_id), "grant_id": str(grant.grant_id)}, now=now,
                )
            if not grant_is_usable(grant):
                raise ClaimInvalid(GENERIC_CLAIM_FAILURE)

            issued = _create_client(
                admin=request.reviewed_by,
                text={
                    "name": request.requester_name,
                    "organization": request.organization or INDEPENDENT_RESEARCHER_ORGANIZATION,
                    "contact_email": request.requester_email,
                    "purpose": request.purpose,
                },
                scopes=list(request.granted_scopes),
                expires_at=now + timedelta(days=request.token_lifetime_days),
                now=now,
                grant=grant,
            )
            claim.claimed_at = now
            claim.research_client = issued.client
            claim.save(update_fields=["claimed_at", "research_client"])
            _record_audit(
                actor=None,
                entity_type="research_access_request",
                entity_id=request.request_id,
                action="research_access_claimed",
                target_label=_request_label(request),
                details="Research access claimed.",
                metadata={
                    "request_id": str(request.request_id),
                    "claim_id": str(claim.claim_id),
                    "client_id": str(issued.client.research_client_id),
                    "token_prefix": issued.client.token_prefix,
                    "scopes": list(issued.client.scopes),
                    "token_expires_at": issued.client.expires_at.isoformat(),
                },
                now=now,
            )
    except IntegrityError as exc:
        # Database backstop (unique redeemed-claim index): treat a lost race as reuse.
        raise ClaimInvalid(GENERIC_CLAIM_FAILURE) from exc
    return IssuedResearchCredential(client=issued.client, token=issued.token)


@transaction.atomic
def decline_claim(raw_claim_secret, *, now=None):
    """The researcher declines Admin-matched records: the grant is declined AND revoked,
    every live claim of the request is invalidated, and no credential can ever be
    issued from it. A new request is needed for different records."""
    now = now or timezone.now()
    candidate = _verify_claim_secret(raw_claim_secret)
    request = _lock_request(candidate.request_id)
    claim = ResearchApiClaim.objects.select_for_update().filter(pk=candidate.claim_id).first()
    _live_claim_or_invalid(request, claim, now)
    grant = ResearchAccessGrant.objects.select_for_update().filter(request_id=request.request_id).first()
    if grant is None or grant.revoked_at is not None:
        raise ClaimInvalid(GENERIC_CLAIM_FAILURE)
    if grant.researcher_confirmation != CONFIRMATION_PENDING:
        raise NothingToDecline("There are no matched records awaiting your decision.")
    grant.researcher_confirmation = CONFIRMATION_DECLINED
    grant.researcher_responded_at = now
    grant.revoked_at = now
    grant.revocation_reason = DECLINE_REASON
    grant.save(update_fields=["researcher_confirmation", "researcher_responded_at", "revoked_at", "revocation_reason"])
    live = ResearchApiClaim.objects.filter(request_id=request.request_id, claimed_at__isnull=True, invalidated_at__isnull=True)
    live.update(invalidated_at=Greatest(Value(now), F("created_at")))
    _record_audit(
        actor=None, entity_type="research_access_grant", entity_id=grant.grant_id,
        action="research_access_matches_declined", target_label=_request_label(request),
        details="Researcher declined the records matched to their description; the grant was revoked.",
        metadata={"request_id": str(request.request_id), "grant_id": str(grant.grant_id)}, now=now,
    )
    return request


# ------------------------------------------------------------------ status lookup
GENERIC_STATUS_FAILURE = "Not found."


class StatusLookupInvalid(ResearchClientError):
    """Single generic failure for every unmatched reference/status code."""


# Effective access of a request, for its own researcher (Phase 2C-G1). The request ``status`` stays
# the historical review decision; ``access`` says whether that approval is usable NOW. One coarse
# value, no reason: revocation, expiry and a decline all read "ended", so no Admin detail leaks.
ACCESS_NONE = "none"                       # pending or rejected: nothing was granted
ACCESS_AWAITING_CONFIRMATION = "awaiting_confirmation"  # matched records wait for the researcher
ACCESS_READY_TO_CLAIM = "ready_to_claim"   # approved, claim not redeemed yet
ACCESS_ACTIVE = "active"                   # claimed, and a live credential can read at least one dataset
ACCESS_ENDED = "ended"                     # declined, revoked (wholly or every dataset) or expired


def _effective_request_access(request, grant, claimed, confirmation, *, now=None):
    if request.status != "approved" or grant is None:
        return ACCESS_NONE
    if (
        confirmation == CONFIRMATION_DECLINED
        or grant.revoked_at is not None
        or not grant.items.filter(revoked_at__isnull=True).exists()
    ):
        return ACCESS_ENDED
    if not claimed:
        return ACCESS_AWAITING_CONFIRMATION if confirmation == CONFIRMATION_PENDING else ACCESS_READY_TO_CLAIM
    now = now or timezone.now()
    live = ResearchApiClient.objects.filter(grant_id=grant.grant_id, status="active").filter(
        Q(expires_at__isnull=True) | Q(expires_at__gt=now)
    )
    return ACCESS_ACTIVE if live.exists() else ACCESS_ENDED


def lookup_request_status(reference, raw_status_code):
    """Researcher-facing status of their own request (reference + one-time status code).

    Generic failure for every mismatch; constant-time digest compare. Returns no
    Admin note, reviewer identity, record ids, labels or secrets.
    """
    prefix = parse_status_code_prefix(raw_status_code)
    presented = digest_status_code(raw_status_code) if isinstance(raw_status_code, str) else unknown_status_digest()
    request = None
    if prefix is not None:
        request = ResearchAccessRequest.objects.filter(status_prefix=prefix).first()
    expected = request.status_hash if request is not None and request.status_hash else unknown_status_digest()
    if (
        not hmac.compare_digest(presented.encode("ascii"), expected.encode("ascii"))
        or request is None
        or not isinstance(reference, str)
        or reference.strip().lower() != str(request.request_id)
    ):
        raise StatusLookupInvalid(GENERIC_STATUS_FAILURE)

    items = list(ResearchAccessRequestItem.objects.filter(request_id=request.request_id).order_by("scope"))
    grant = ResearchAccessGrant.objects.filter(request_id=request.request_id).first()
    claimed = ResearchApiClaim.objects.filter(request_id=request.request_id, claimed_at__isnull=False).exists()
    confirmation = grant.researcher_confirmation if grant is not None else None
    access = _effective_request_access(request, grant, claimed, confirmation)
    if request.status == "pending":
        next_step = "Your request is waiting for review."
    elif request.status == "rejected":
        next_step = "Your request was not approved. Contact the program office if you have questions."
    elif access == ACCESS_ENDED:
        next_step = "This access is no longer available. Submit a new request if you still need data."
    elif claimed:
        next_step = (
            "Your access was claimed. Use the API token you received when claiming. If you did not save it, it cannot be "
            "shown again: ask the program office to revoke it, then submit a new request."
        )
    elif confirmation == CONFIRMATION_PENDING:
        next_step = "Approved. Open the claim link from your email to review the records matched to your description."
    else:
        next_step = "Approved. Open the claim link from your email to receive your API token."
    return {
        "status": request.status,
        "submitted_at": request.submitted_at.isoformat(),
        "reviewed_at": request.reviewed_at.isoformat() if request.reviewed_at else None,
        "items": [
            {"scope": item.scope, "target_mode": item.target_mode, "decision": item.decision}
            for item in items
        ],
        "confirmation": confirmation,
        "claimed": claimed,
        "access": access,
        "next_step": next_step,
    }
