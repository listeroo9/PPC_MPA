"""Research access request serializers (Phase R4B).

Input serializers are SHAPE-ONLY: every business rule (scope subsets, presets,
required fields, state transitions) stays in access_requests.py. Values are
passed through raw (JSONField) so the service sees exactly what was sent — e.g.
`True` or `3.0` are rejected by the service's own preset check, not re-implemented here.

The Admin payload is built with explicit keys and never includes claim
prefixes/hashes, token hashes, or any secret.
"""

from django.utils import timezone
from rest_framework import serializers

from apps.api.serializers import StrictMetadataSerializer
from apps.domain.models import (
    AuditLog,
    ResearchAccessGrant,
    ResearchAccessRequest,
    ResearchAccessRequestItem,
    ResearchApiClaim,
)

from .admin_serializers import effective_research_client_status
from .grants import grant_summary
from .targets import eligible_target_ids, target_labels


class PublicSubmitRequestSerializer(StrictMetadataSerializer):
    requester_name = serializers.JSONField(required=False)
    requester_email = serializers.JSONField(required=False)
    organization = serializers.JSONField(required=False, allow_null=True)
    purpose = serializers.JSONField(required=False)
    # Legacy (all records per dataset) OR the Phase 2C-D item payload; never both.
    requested_scopes = serializers.JSONField(required=False)
    items = serializers.JSONField(required=False)
    requested_token_lifetime_days = serializers.JSONField(required=False, allow_null=True)


class ApproveRequestSerializer(StrictMetadataSerializer):
    # Legacy (approve listed datasets as requested) OR per-item decisions; never both.
    granted_scopes = serializers.JSONField(required=False)
    items = serializers.JSONField(required=False)
    claim_lifetime_days = serializers.JSONField(required=False)
    token_lifetime_days = serializers.JSONField(required=False)
    admin_note = serializers.JSONField(required=False, allow_null=True)


class RejectRequestSerializer(StrictMetadataSerializer):
    admin_note = serializers.JSONField(required=False, allow_null=True)


def _iso(value):
    return value.isoformat() if value is not None else None


def _claim_state(latest_claim, any_claimed, now):
    if latest_claim is None:
        return "none"
    if any_claimed:
        return "claimed"
    if latest_claim.invalidated_at is not None:
        return "invalidated"
    if latest_claim.expires_at <= now:
        return "expired"
    return "active"


def build_request_payloads(requests, *, now=None, include_detail=False):
    """Admin-facing payloads for a list of ResearchAccessRequest.

    The list view uses 3 bulk queries whatever the page size. ``include_detail``
    (single-request views: detail / approve / reject / re-issue) adds the per-dataset
    ``items`` with labelled targets and the ``grant`` summary, which cost a few
    queries per request and are therefore never built for list pages.
    """
    requests = list(requests)
    if not requests:
        return []
    now = now or timezone.now()
    ids = [request.request_id for request in requests]

    claims_by_request = {}
    for claim in (
        ResearchApiClaim.objects.filter(request_id__in=ids)
        .select_related("research_client")
        .order_by("request_id", "-created_at", "-claim_id")
    ):
        claims_by_request.setdefault(claim.request_id, []).append(claim)

    email_by_request = {}
    for event in AuditLog.objects.filter(
        entity_id__in=ids,
        action__in=("research_access_email_sent", "research_access_email_failed"),
    ).order_by("-created_at"):
        kind = (event.metadata or {}).get("kind")
        if kind in ("claim", "rejection"):
            email_by_request.setdefault((event.entity_id, kind), event.action)

    # Phase 2C-D: per-dataset items (with requested / matched targets) and the grant.
    items_by_request = {}
    request_items = list(
        ResearchAccessRequestItem.objects.filter(request_id__in=ids).prefetch_related("targets").order_by("scope")
    ) if include_detail else []
    mpa_ids = [t.mpa_id for item in request_items for t in item.targets.all() if t.mpa_id]
    ordinance_ids = [t.ordinance_id for item in request_items for t in item.targets.all() if t.ordinance_id]
    labels = target_labels(mpa_ids, ordinance_ids)
    available = {}
    for item in request_items:
        ids_for_item = [t.target_id for t in item.targets.all()]
        available[item.request_item_id] = eligible_target_ids(item.scope, ids_for_item) if ids_for_item else set()
        items_by_request.setdefault(item.request_id, []).append(
            {
                "id": str(item.request_item_id),
                "scope": item.scope,
                "target_kind": item.target_kind,
                "target_mode": item.target_mode,
                # Researcher's own words (internal; shown to Admins only).
                "assisted_description": item.assisted_description,
                "decision": item.decision,
                "resolution_note": item.resolution_note,
                "targets": [
                    {
                        "id": str(target.target_id),
                        "label": labels.get(target.target_id),
                        "origin": target.origin,
                        "currently_available": target.target_id in available[item.request_item_id],
                    }
                    for target in sorted(item.targets.all(), key=lambda row: (row.origin, str(row.target_id)))
                ],
            }
        )
    grants = (
        {grant.request_id: grant for grant in ResearchAccessGrant.objects.filter(request_id__in=ids)}
        if include_detail
        else {}
    )

    payloads = []
    for request in requests:
        detail = (
            {
                "items": items_by_request.get(request.request_id, []),
                "grant": grant_summary(grants[request.request_id]) if request.request_id in grants else None,
            }
            if include_detail
            else {}
        )
        claims = claims_by_request.get(request.request_id, [])
        latest = claims[0] if claims else None
        redeemed = next((claim for claim in claims if claim.claimed_at is not None), None)
        state = _claim_state(latest, redeemed is not None, now)
        shown = redeemed or latest
        credential = None
        if redeemed is not None and redeemed.research_client is not None:
            client = redeemed.research_client
            credential = {
                "client_id": str(client.research_client_id),
                "token_prefix": client.token_prefix,
                "scopes": list(client.scopes),
                "effective_status": effective_research_client_status(client, now=now),
                "expires_at": _iso(client.expires_at),
                "last_used_at": _iso(client.last_used_at),
            }
        reviewer = request.reviewed_by
        sent = {
            "claim": email_by_request.get((request.request_id, "claim")),
            "rejection": email_by_request.get((request.request_id, "rejection")),
        }

        def delivery(action):
            return {"research_access_email_sent": "sent", "research_access_email_failed": "failed"}.get(action, "none")

        payloads.append(
            {
                "id": str(request.request_id),
                "requester_name": request.requester_name,
                # Unverified: displayed to Admins for contact, never proof of identity.
                "requester_email": request.requester_email,
                "organization": request.organization,
                "purpose": request.purpose,
                "requested_scopes": list(request.requested_scopes),
                "status": request.status,
                "submitted_at": _iso(request.submitted_at),
                "reviewed_at": _iso(request.reviewed_at),
                "reviewed_by": (
                    {"id": str(reviewer.user_id), "display_name": reviewer.display_name}
                    if reviewer is not None
                    else None
                ),
                "granted_scopes": list(request.granted_scopes) if request.granted_scopes else None,
                "claim_lifetime_days": request.claim_lifetime_days,
                "token_lifetime_days": request.token_lifetime_days,
                "admin_note": request.admin_note,
                "claim": {
                    "state": state,
                    "expires_at": _iso(shown.expires_at) if shown else None,
                    "claimed_at": _iso(redeemed.claimed_at) if redeemed else None,
                    "invalidated_at": _iso(latest.invalidated_at) if latest else None,
                    "claims_issued": len(claims),
                },
                **detail,
                "credential": credential,
                "claim_email": delivery(sent["claim"]),
                "rejection_email": delivery(sent["rejection"]),
                # Phase 2C-D additions (additive; legacy clients ignore them).
                "requested_token_lifetime_days": request.requested_token_lifetime_days,
            }
        )
    return payloads
