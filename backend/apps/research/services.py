"""Research API credential service layer (Phase 1).

Admin-only primitives for issuing, revoking and rotating credentials, plus
per-request token verification. Admin HTTP endpoints/UI are a later phase.
"""

from dataclasses import dataclass, field
from datetime import timedelta
import hmac
import uuid

from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone

from apps.domain.models import AuditLog, ResearchApiClient, User

from .grants import active_grant_scopes, create_direct_grant_from_items, grant_is_usable, load_effective_grants
from .principal import ResearchPrincipal
from .scopes import InvalidResearchScope, normalize_research_scopes
from .tokens import (
    digest_research_token,
    generate_research_token,
    parse_research_token_prefix,
    unknown_client_digest,
)

LAST_USED_WRITE_INTERVAL = timedelta(seconds=60)
_MAX_TOKEN_GENERATION_ATTEMPTS = 5
_TEXT_LIMITS = {"name": 200, "organization": 255, "contact_email": 320, "purpose": 4000}


class ResearchClientError(Exception):
    pass


class ResearchClientPermissionError(ResearchClientError):
    pass


class ResearchClientValidationError(ResearchClientError):
    pass


class ResearchClientStateError(ResearchClientError):
    pass


@dataclass(frozen=True)
class IssuedResearchCredential:
    """Returned once at issue/rotation time. The plaintext is never stored."""

    client: ResearchApiClient
    token: str = field(repr=False)


def _require_active_admin(actor) -> User:
    actor_id = getattr(actor, "pk", None)
    # FOR NO KEY UPDATE (not FOR UPDATE): still serializes against changes to this
    # Admin, but does not block the FOR KEY SHARE that inserting a client
    # (created_by FK) or a request needs. FOR UPDATE here deadlocked a claim
    # redemption (request lock -> client insert) against an Admin re-issue
    # (admin lock -> request lock).
    admin = (
        User.objects.select_for_update(no_key=True)
        .select_related("role")
        .filter(pk=actor_id)
        .first()
        if actor_id is not None
        else None
    )
    if (
        admin is None
        or admin.status != "active"
        or admin.must_change_password
        or admin.role.role_code != "admin"
    ):
        raise ResearchClientPermissionError(
            "Only an active Admin may manage Research API credentials."
        )
    return admin


def _clean_text(values: dict) -> dict:
    cleaned = {}
    for key, limit in _TEXT_LIMITS.items():
        value = values.get(key)
        if not isinstance(value, str) or not value.strip():
            raise ResearchClientValidationError(f"{key.replace('_', ' ').capitalize()} is required.")
        value = value.strip()
        if len(value) > limit:
            raise ResearchClientValidationError(
                f"{key.replace('_', ' ').capitalize()} must be at most {limit} characters."
            )
        cleaned[key] = value
    try:
        validate_email(cleaned["contact_email"])
    except DjangoValidationError as exc:
        raise ResearchClientValidationError("Contact email is invalid.") from exc
    return cleaned


def _clean_expiry(expires_at, now):
    if expires_at is None:
        return None
    if timezone.is_naive(expires_at):
        raise ResearchClientValidationError("Expiration must be timezone-aware.")
    if expires_at <= now:
        raise ResearchClientValidationError("Expiration must be in the future.")
    return expires_at


def _audit(*, actor, client, action, details, metadata):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action=action,
        entity_type="research_api_client",
        entity_id=client.research_client_id,
        status="Success",
        module="Research API Access",
        target_label=f"{client.name} ({client.organization})",
        details=details,
        # Prefix only: never the token, secret, or digest.
        metadata={"token_prefix": client.token_prefix, **metadata},
        created_at=timezone.now(),
    )


def _create_client(*, admin, text, scopes, expires_at, now, grant, rotated_from=None):
    """Create a credential on `grant` (migration 016: every credential references
    the grant that authorizes it; the database refuses revoked or unconfirmed grants
    and scopes outside the grant)."""
    for _ in range(_MAX_TOKEN_GENERATION_ATTEMPTS):
        generated = generate_research_token()
        try:
            with transaction.atomic():
                client = ResearchApiClient.objects.create(
                    research_client_id=uuid.uuid4(),
                    status="active",
                    token_prefix=generated.prefix,
                    token_hash=generated.digest,
                    scopes=scopes,
                    created_by=admin,
                    created_at=now,
                    expires_at=expires_at,
                    rotated_from_client=rotated_from,
                    grant=grant,
                    **text,
                )
        except IntegrityError:
            # Prefix/digest collision (astronomically unlikely); regenerate.
            continue
        return IssuedResearchCredential(client=client, token=generated.plaintext)
    raise ResearchClientError("A unique research API credential could not be generated.")


@transaction.atomic
def issue_research_client(
    *,
    actor,
    name,
    organization,
    contact_email,
    purpose,
    scopes=None,
    items=None,
    expires_at=None,
):
    """Direct Admin issue (no researcher request).

    Phase 2C-D: ``items`` = explicit per-dataset ``selected`` records (origin
    admin_issued) or ``all``. The legacy ``scopes`` array still means explicit 'all'
    items; supplying both is rejected. The credential gets exactly the granted datasets.
    """
    from .request_items import DirectItem, parse_direct_items

    admin = _require_active_admin(actor)
    now = timezone.now()
    text = _clean_text(
        {"name": name, "organization": organization, "contact_email": contact_email, "purpose": purpose}
    )
    if items is not None and scopes is not None:
        raise ResearchClientValidationError("Send either items or scopes, not both.")
    if items is not None:
        direct_items = parse_direct_items(items)
    else:
        try:
            direct_items = [DirectItem(scope=scope, target_mode="all") for scope in normalize_research_scopes(scopes)]
        except InvalidResearchScope as exc:
            raise ResearchClientValidationError(str(exc)) from exc
    normalized_scopes = sorted(item.scope for item in direct_items)
    expiry = _clean_expiry(expires_at, now)
    grant = create_direct_grant_from_items(admin=admin, items=direct_items, now=now)
    issued = _create_client(
        admin=admin, text=text, scopes=normalized_scopes, expires_at=expiry, now=now, grant=grant
    )
    _audit(
        actor=admin,
        client=issued.client,
        action="research_client_issued",
        details=f"Issued Research API credential for {issued.client.name}.",
        metadata={
            "client_id": str(issued.client.research_client_id),
            "client_name": issued.client.name,
            "scopes": normalized_scopes,
            "expires_at": expiry.isoformat() if expiry else None,
            "grant_id": str(grant.grant_id),
            # Modes and counts only (no record ids).
            "items": [
                {"scope": item.scope, "target_mode": item.target_mode, "targets": len(item.target_ids)}
                for item in direct_items
            ],
        },
    )
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=admin,
        action="research_grant_created",
        entity_type="research_access_grant",
        entity_id=grant.grant_id,
        status="Success",
        module="Research API Access",
        target_label=f"{issued.client.name} ({issued.client.organization})",
        details="Research access grant created by direct Admin issue.",
        metadata={
            "grant_id": str(grant.grant_id),
            "request_id": None,
            "researcher_confirmation": grant.researcher_confirmation,
            "items": [
                {"scope": item.scope, "granted_mode": item.target_mode, "targets": len(item.target_ids)}
                for item in direct_items
            ],
        },
        created_at=now,
    )
    return issued


def _revoke_locked(*, admin, client, reason, now):
    if client.status == "revoked":
        raise ResearchClientStateError("This Research API credential is already revoked.")
    client.status = "revoked"
    client.revoked_at = now
    client.revoked_by = admin
    client.revocation_reason = (reason or "").strip() or None
    client.save(update_fields=["status", "revoked_at", "revoked_by", "revocation_reason"])


@transaction.atomic
def revoke_research_client(*, actor, client_id, reason=None):
    admin = _require_active_admin(actor)
    client = ResearchApiClient.objects.select_for_update().filter(pk=client_id).first()
    if client is None:
        return None
    _revoke_locked(admin=admin, client=client, reason=reason, now=timezone.now())
    _audit(
        actor=admin,
        client=client,
        action="research_client_revoked",
        details=f"Revoked Research API credential for {client.name}.",
        metadata={
            "client_id": str(client.research_client_id),
            "client_name": client.name,
            "scopes": list(client.scopes),
            "reason": client.revocation_reason,
        },
    )
    return client


@transaction.atomic
def rotate_research_client(*, actor, client_id, expires_at=None, keep_expiry=True):
    """Issue a replacement credential and revoke the old one atomically.

    The old plaintext was never stored, so rotation always produces a fresh
    secret. Metadata and scopes carry over; the successor records its origin.
    """
    admin = _require_active_admin(actor)
    now = timezone.now()
    old = ResearchApiClient.objects.select_for_update().filter(pk=client_id).first()
    if old is None:
        return None
    if old.status != "active":
        raise ResearchClientStateError("Only an active Research API credential can be rotated.")
    if old.expires_at is not None and old.expires_at <= now:
        # Rotating an expired credential must not revive it without a limit.
        raise ResearchClientStateError(
            "An expired Research API credential cannot be rotated. Issue a new credential instead."
        )
    if keep_expiry and expires_at is None:
        expiry = old.expires_at
    else:
        expiry = _clean_expiry(expires_at, now)
    text = {
        "name": old.name,
        "organization": old.organization,
        "contact_email": old.contact_email,
        "purpose": old.purpose,
    }
    # The successor keeps the SAME grant (never a copy) and never more datasets
    # than the grant still allows; a revoked grant item is not carried over, and a
    # revoked / unconfirmed grant never yields a usable replacement.
    if not grant_is_usable(old.grant):
        raise ResearchClientStateError(
            "This credential's access grant was revoked. Issue a new credential instead."
        )
    allowed = active_grant_scopes(old.grant_id)
    scopes = [scope for scope in normalize_research_scopes(old.scopes) if scope in allowed]
    if not scopes:
        raise ResearchClientStateError(
            "This credential's grant no longer allows any dataset. Issue a new credential instead."
        )
    issued = _create_client(
        admin=admin,
        text=text,
        scopes=scopes,
        expires_at=expiry,
        now=now,
        grant=old.grant,
        rotated_from=old,
    )
    _revoke_locked(
        admin=admin,
        client=old,
        reason=f"Rotated to credential {issued.client.token_prefix}.",
        now=now,
    )
    _audit(
        actor=admin,
        client=issued.client,
        action="research_client_rotated",
        details=f"Rotated Research API credential for {old.name}.",
        metadata={
            "client_id": str(issued.client.research_client_id),
            "client_name": issued.client.name,
            "scopes": list(issued.client.scopes),
            "previous_client_id": str(old.research_client_id),
            "previous_token_prefix": old.token_prefix,
        },
    )
    return issued


@transaction.atomic
def revoke_grant_item(*, actor, grant_id, grant_item_id, reason):
    """Admin revokes ONE dataset of a grant. Effective on the next research request;
    the row and its targets are kept for history; other datasets stay usable.
    Returns the item, None if it does not belong to that grant; 409 if already revoked."""
    from apps.domain.models import ResearchAccessGrantItem

    admin = _require_active_admin(actor)
    if not isinstance(reason, str) or not reason.strip():
        raise ResearchClientValidationError("A reason is required.")
    reason = reason.strip()
    if len(reason) > 1000:
        raise ResearchClientValidationError("Reason must be at most 1000 characters.")
    item = (
        ResearchAccessGrantItem.objects.select_for_update()
        .filter(pk=grant_item_id, grant_id=grant_id)
        .first()
    )
    if item is None:
        return None
    if item.revoked_at is not None:
        raise ResearchClientStateError("This dataset was already revoked.")
    now = timezone.now()
    item.revoked_at = now
    item.revoked_by = admin
    item.revocation_reason = reason
    item.save(update_fields=["revoked_at", "revoked_by", "revocation_reason"])
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=admin,
        action="research_grant_item_revoked",
        entity_type="research_access_grant",
        entity_id=item.grant_id,
        status="Success",
        module="Research API Access",
        target_label=f"Research access grant {item.grant_id}",
        details=f"Revoked dataset {item.scope} of a research access grant.",
        metadata={"grant_id": str(item.grant_id), "grant_item_id": str(item.grant_item_id), "scope": item.scope, "reason": reason},
        created_at=now,
    )
    return item


def authenticate_research_token(raw_token, *, now=None):
    """Return a ResearchPrincipal for a valid, active, unexpired token, else None.

    Reads the database on every call (no cache) so revocation is immediate.
    All failure modes return None so callers can respond with one generic 401.
    """
    now = now or timezone.now()
    prefix = parse_research_token_prefix(raw_token)
    client = None
    if prefix is not None:
        client = (
            ResearchApiClient.objects.filter(token_prefix=prefix)
            .select_related("grant")
            .only(
                "research_client_id",
                "name",
                "organization",
                "status",
                "token_prefix",
                "token_hash",
                "scopes",
                "expires_at",
                "last_used_at",
                "grant__grant_id",
                "grant__revoked_at",
                "grant__researcher_confirmation",
            )
            .first()
        )
    presented = digest_research_token(raw_token) if isinstance(raw_token, str) else unknown_client_digest()
    expected = client.token_hash if client is not None else unknown_client_digest()
    digest_matches = hmac.compare_digest(presented.encode("ascii"), expected.encode("ascii"))
    if client is None or not digest_matches:
        return None
    if client.status != "active":
        return None
    if client.expires_at is not None and client.expires_at <= now:
        return None
    # Phase 2C-C: a revoked grant, or one whose Admin-matched targets the researcher
    # has not accepted (pending) or declined, authorizes nothing -> same generic 401.
    if not grant_is_usable(client.grant):
        return None
    grants = load_effective_grants(client.grant_id, client.scopes)

    if client.last_used_at is None or client.last_used_at < now - LAST_USED_WRITE_INTERVAL:
        # Coalesced, conditional write: at most one update per interval.
        ResearchApiClient.objects.filter(pk=client.pk, status="active").filter(
            Q(last_used_at__isnull=True) | Q(last_used_at__lt=now - LAST_USED_WRITE_INTERVAL)
        ).update(last_used_at=now)

    return ResearchPrincipal(
        client_id=client.research_client_id,
        client_name=client.name,
        organization=client.organization,
        token_prefix=client.token_prefix,
        # Effective datasets = the credential's own scopes ∩ unrevoked grant items.
        scopes=frozenset(scope for scope, _, _ in grants),
        expires_at=client.expires_at,
        grant_id=client.grant_id,
        grants=grants,
    )
