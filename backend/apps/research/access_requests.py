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
from django.db.models import F, Value
from django.db.models.functions import Greatest
from django.utils import timezone

from apps.domain.models import (
    AuditLog,
    ResearchAccessRequest,
    ResearchApiClaim,
)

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
    generate_claim_secret,
    parse_claim_secret_prefix,
    unknown_claim_digest,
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
    requested_scopes,
    organization=None,
    now=None,
):
    """Submit a pending request. Unauthenticated by design (throttling lives in
    Phase R4B). Creates no user, role or credential. Duplicate emails are allowed."""
    now = now or timezone.now()
    name, email, purpose, organization = _clean_requester(
        requester_name=requester_name,
        requester_email=requester_email,
        purpose=purpose,
        organization=organization,
    )
    scopes = _clean_scopes(requested_scopes)
    request = ResearchAccessRequest.objects.create(
        request_id=uuid.uuid4(),
        requester_name=name,
        requester_email=email,
        organization=organization,
        purpose=purpose,
        requested_scopes=scopes,
        status="pending",
        submitted_at=now,
    )
    _record_audit(
        actor=None,
        entity_type="research_access_request",
        entity_id=request.request_id,
        action="research_access_request_submitted",
        target_label=_request_label(request),
        details="Research access request submitted.",
        metadata={"request_id": str(request.request_id), "requested_scopes": scopes},
        now=now,
    )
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
    granted_scopes,
    claim_lifetime_days=CLAIM_LIFETIME_DAYS_DEFAULT,
    token_lifetime_days=TOKEN_LIFETIME_DAYS_DEFAULT,
    admin_note=None,
    now=None,
):
    """Approve a pending request and issue its first one-time claim.

    Active Admin only. Granted scopes must be a non-empty subset of the requested
    scopes (the Admin can narrow, never widen). Both lifetimes are Admin-selected
    finite presets; the API token's lifetime starts at redemption, not here.
    Returns IssuedClaim (secret shown once) or None if the request does not exist.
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
    granted = _clean_scopes(granted_scopes)
    if not set(granted) <= set(request.requested_scopes):
        raise ResearchClientValidationError("Granted scopes must be a subset of the requested scopes.")
    note = _clean_note(admin_note, required=False)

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
    claim, secret = _issue_claim(request, now)
    _record_audit(
        actor=admin,
        entity_type="research_access_request",
        entity_id=request.request_id,
        action="research_access_request_approved",
        target_label=_request_label(request),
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
    return IssuedClaim(request=request, claim=claim, secret=secret)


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
        raise ResearchClientStateError("This access request has already been claimed.")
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


def claim_access_request(raw_claim_secret, *, now=None):
    """Redeem a one-time claim secret exactly once.

    Returns IssuedResearchCredential (the API token is shown once, never stored).
    Every failure raises the same generic ClaimInvalid. The API token's expiry is
    `claim time + token_lifetime_days`, i.e. its lifetime starts here, and the
    client is created by the one existing credential generator.
    """
    now = now or timezone.now()
    prefix = parse_claim_secret_prefix(raw_claim_secret)
    presented = (
        digest_claim_secret(raw_claim_secret) if isinstance(raw_claim_secret, str) else unknown_claim_digest()
    )

    # Unlocked lookup + constant-time compare first, so wrong secrets never take locks.
    candidate = None
    if prefix is not None:
        candidate = ResearchApiClaim.objects.filter(claim_prefix=prefix).only("claim_id", "request_id", "claim_hash").first()
    expected = candidate.claim_hash if candidate is not None else unknown_claim_digest()
    if not hmac.compare_digest(presented.encode("ascii"), expected.encode("ascii")) or candidate is None:
        raise ClaimInvalid(GENERIC_CLAIM_FAILURE)

    try:
        with transaction.atomic():
            # Request first, then claim (same order as approve / re-issue).
            request = _lock_request(candidate.request_id)
            claim = ResearchApiClaim.objects.select_for_update().filter(pk=candidate.claim_id).first()
            if (
                request is None
                or claim is None
                or request.status != "approved"
                or claim.claimed_at is not None
                or claim.invalidated_at is not None
                or not now < claim.expires_at
            ):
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
