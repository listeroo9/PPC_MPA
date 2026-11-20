"""Grant storage helpers (Phase 2C-B, migration 016).

Requested access (request items + targets) is stored apart from approved access
(grant + grant items + grant targets); every credential references a grant.

Phase 2C-B added the storage and the 'all'-item helpers used for legacy payloads;
Phase 2C-D adds the item-based writers (request items with researcher picks, Admin
decisions and matches, direct grants with explicit records) further below. The SQL
triggers in migration 016 enforce the structural rules regardless of the caller.
"""

import uuid

from apps.domain.models import (
    ResearchAccessGrant,
    ResearchAccessGrantItem,
    ResearchAccessRequestItem,
)
from apps.domain.models.research import TARGET_MODE_ALL

from .scopes import ORDINANCES_READ

TARGET_KIND_MPA = "mpa"
TARGET_KIND_ORDINANCE = "ordinance"

CONFIRMATION_NOT_REQUIRED = "not_required"
CONFIRMATION_ACCEPTED = "accepted"
USABLE_CONFIRMATIONS = frozenset({CONFIRMATION_NOT_REQUIRED, CONFIRMATION_ACCEPTED})


def target_kind_for_scope(scope: str) -> str:
    """Dataset -> target kind. Mirrors ck_research_access_*_items_scope_kind."""
    return TARGET_KIND_ORDINANCE if scope == ORDINANCES_READ else TARGET_KIND_MPA


def ensure_all_request_items(request, now):
    """Give a PENDING request one 'all' item per requested scope it lacks.

    New requests get their items here at submission. Requests that existed
    before migration 016 were backfilled; this also covers any request created
    by an older process during a deployment window.
    """
    existing = set(
        ResearchAccessRequestItem.objects.filter(request_id=request.request_id).values_list("scope", flat=True)
    )
    missing = [scope for scope in request.requested_scopes if scope not in existing]
    ResearchAccessRequestItem.objects.bulk_create(
        [
            ResearchAccessRequestItem(
                request_item_id=uuid.uuid4(),
                request_id=request.request_id,
                scope=scope,
                target_kind=target_kind_for_scope(scope),
                target_mode=TARGET_MODE_ALL,
                assisted_description=None,
                decision="pending",
                created_at=now,
            )
            for scope in missing
        ]
    )


def decide_request_items(request, *, approved_scopes, admin, now):
    """Record the per-dataset decision: approved for granted scopes, rejected otherwise."""
    approved = set(approved_scopes)
    items = ResearchAccessRequestItem.objects.filter(request_id=request.request_id, decision="pending")
    items.filter(scope__in=approved).update(decision="approved", decided_at=now, decided_by=admin)
    items.exclude(scope__in=approved).update(decision="rejected", decided_at=now, decided_by=admin)


def active_grant_scopes(grant_id) -> set[str]:
    """Datasets of the grant that are not revoked (the grant itself must also be live)."""
    return set(
        ResearchAccessGrantItem.objects.filter(
            grant_id=grant_id, revoked_at__isnull=True, grant__revoked_at__isnull=True
        ).values_list("scope", flat=True)
    )


def load_effective_grants(grant_id, client_scopes) -> tuple:
    """Effective per-dataset access of a credential, read fresh on every request.

    ONE query (items LEFT JOIN targets). Returns ((scope, TargetScope, grant_item_id), ...)
    sorted by scope, keeping only datasets that are BOTH in the credential's own
    scopes AND an unrevoked item of the grant (intersection: neither source alone
    authorizes anything). Grant-level revocation/confirmation is checked by the
    caller (grant_is_usable) before this is used.
    """
    from .access_scope import MODE_ALL, MODE_SELECTED, TargetScope

    allowed_scopes = set(client_scopes or ())
    rows = (
        ResearchAccessGrantItem.objects.filter(grant_id=grant_id, revoked_at__isnull=True, scope__in=allowed_scopes)
        .values_list("grant_item_id", "scope", "target_mode", "target_kind", "targets__mpa_id", "targets__ordinance_id")
        .order_by("scope")
    )
    items = {}
    for item_id, scope, mode, kind, mpa_id, ordinance_id in rows:
        entry = items.setdefault(scope, {"item_id": item_id, "mode": mode, "ids": set()})
        target_id = mpa_id if kind == TARGET_KIND_MPA else ordinance_id
        if target_id is not None:
            entry["ids"].add(target_id)
    effective = []
    for scope, entry in sorted(items.items()):
        if entry["mode"] == MODE_ALL:
            target = TargetScope(MODE_ALL)
        else:
            # 'selected' with no rows (never valid in SQL) still fails closed: nothing.
            target = TargetScope(MODE_SELECTED, frozenset(entry["ids"]))
        effective.append((scope, target, entry["item_id"]))
    return tuple(effective)


def grant_is_usable(grant) -> bool:
    """A credential may be created on this grant (mirrors research_client_grant_guard)."""
    return grant is not None and grant.revoked_at is None and grant.researcher_confirmation in USABLE_CONFIRMATIONS


# ============================================================================
# Phase 2C-D: item-based requests, Admin decisions, direct grants, lifecycle.
# Every function runs inside the caller's transaction; the SQL triggers of
# migration 016 re-check every structural rule (no widening, provenance,
# confirmation gating, freeze once a claim or credential exists).
# ============================================================================

CONFIRMATION_PENDING = "pending"
CONFIRMATION_DECLINED = "declined"
DECLINE_REASON = "Researcher declined the records matched to their description."


def _target_fields(kind, target_id):
    if kind == TARGET_KIND_MPA:
        return {"mpa_id": target_id, "ordinance_id": None}
    return {"mpa_id": None, "ordinance_id": target_id}


def create_request_items(request, requested_items, now):
    """Store a PENDING request's datasets (RequestedItem list) and researcher picks."""
    from apps.domain.models import ResearchAccessRequestItemTarget

    for requested in requested_items:
        item = ResearchAccessRequestItem.objects.create(
            request_item_id=uuid.uuid4(),
            request_id=request.request_id,
            scope=requested.scope,
            target_kind=requested.target_kind,
            target_mode=requested.target_mode,
            assisted_description=requested.description,
            decision="pending",
            created_at=now,
        )
        ResearchAccessRequestItemTarget.objects.bulk_create(
            [
                ResearchAccessRequestItemTarget(
                    request_item_target_id=uuid.uuid4(),
                    request_item=item,
                    target_kind=requested.target_kind,
                    origin="researcher",
                    created_at=now,
                    **_target_fields(requested.target_kind, target_id),
                )
                for target_id in requested.target_ids
            ]
        )


def apply_decisions(request, decisions, *, admin, now):
    """Record Admin matches and per-dataset decisions on a LOCKED, still-pending request.

    Must run BEFORE the request leaves 'pending' (the SQL refuses targets/decisions
    on a decided request). Returns {request_item_id: {target_id: request_target_row}}.
    """
    from apps.domain.models import ResearchAccessRequestItemTarget

    for decision in decisions:
        item = decision.item
        if decision.matched_target_ids:
            ResearchAccessRequestItemTarget.objects.bulk_create(
                [
                    ResearchAccessRequestItemTarget(
                        request_item_target_id=uuid.uuid4(),
                        request_item=item,
                        target_kind=item.target_kind,
                        origin="admin_resolution",
                        resolved_by=admin,
                        resolved_at=now,
                        created_at=now,
                        **_target_fields(item.target_kind, target_id),
                    )
                    for target_id in decision.matched_target_ids
                ]
            )
        ResearchAccessRequestItem.objects.filter(pk=item.pk).update(
            resolution_note=decision.resolution_note,
            decision="approved" if decision.approved else "rejected",
            decided_at=now,
            decided_by=admin,
        )
    rows = {}
    for target in ResearchAccessRequestItemTarget.objects.filter(request_item__request_id=request.request_id):
        rows.setdefault(target.request_item_id, {})[target.target_id] = target
    return rows


def create_grant_from_decisions(request, decisions, request_rows, *, admin, now):
    """The grant of an APPROVED request, written completely in one go (the SQL freezes it
    as soon as the claim is issued). Admin-matched records make it 'pending' confirmation."""
    from apps.domain.models import ResearchAccessGrantItemTarget

    approved = [decision for decision in decisions if decision.approved]
    needs_confirmation = any(decision.matched_target_ids for decision in approved)
    grant = ResearchAccessGrant.objects.create(
        grant_id=uuid.uuid4(),
        request=request,
        created_by=admin,
        created_at=now,
        researcher_confirmation=CONFIRMATION_PENDING if needs_confirmation else CONFIRMATION_NOT_REQUIRED,
    )
    for decision in approved:
        item = decision.item
        grant_item = ResearchAccessGrantItem.objects.create(
            grant_item_id=uuid.uuid4(),
            grant=grant,
            scope=item.scope,
            target_kind=item.target_kind,
            target_mode=decision.grant_mode,
            source_request_item=item,
            created_at=now,
        )
        rows = request_rows.get(item.request_item_id, {})
        targets = [(target_id, "researcher", rows[target_id]) for target_id in decision.keep_target_ids]
        targets += [(target_id, "admin_resolution", rows[target_id]) for target_id in decision.matched_target_ids]
        targets += [(target_id, "admin_narrowed_all", None) for target_id in decision.narrowed_target_ids]
        ResearchAccessGrantItemTarget.objects.bulk_create(
            [
                ResearchAccessGrantItemTarget(
                    grant_item_target_id=uuid.uuid4(),
                    grant_item=grant_item,
                    target_kind=item.target_kind,
                    origin=origin,
                    source_request_target=source,
                    created_at=now,
                    **_target_fields(item.target_kind, target_id),
                )
                for target_id, origin, source in targets
            ]
        )
    return grant


def create_direct_grant_from_items(*, admin, items, now):
    """Direct Admin issue (no request): explicit 'all' or 'selected' (admin_issued) per dataset."""
    from apps.domain.models import ResearchAccessGrantItemTarget

    grant = ResearchAccessGrant.objects.create(
        grant_id=uuid.uuid4(), request=None, created_by=admin, created_at=now,
        researcher_confirmation=CONFIRMATION_NOT_REQUIRED,
    )
    for direct in items:
        kind = target_kind_for_scope(direct.scope)
        grant_item = ResearchAccessGrantItem.objects.create(
            grant_item_id=uuid.uuid4(), grant=grant, scope=direct.scope, target_kind=kind,
            target_mode=direct.target_mode, created_at=now,
        )
        ResearchAccessGrantItemTarget.objects.bulk_create(
            [
                ResearchAccessGrantItemTarget(
                    grant_item_target_id=uuid.uuid4(), grant_item=grant_item, target_kind=kind,
                    origin="admin_issued", created_at=now, **_target_fields(kind, target_id),
                )
                for target_id in direct.target_ids
            ]
        )
    return grant


def grant_summary(grant, *, include_availability=False):
    """Plain description of a grant for Admin payloads / claim preview (no secrets).

    ``include_availability`` (Admin credential detail only) adds ``currently_available`` per
    target: whether it still passes that dataset's research eligibility right now
    (``targets.eligible_target_ids``, the same rule the access summary and data selectors
    apply). It changes no authorization and gives no reason.
    """
    from .targets import eligible_target_ids, target_labels

    items = list(grant.items.prefetch_related("targets").order_by("scope"))
    mpa_ids = [t.mpa_id for i in items for t in i.targets.all() if t.mpa_id]
    ordinance_ids = [t.ordinance_id for i in items for t in i.targets.all() if t.ordinance_id]
    labels = target_labels(mpa_ids, ordinance_ids)
    available = {}
    if include_availability:
        for item in items:
            ids = [target.target_id for target in item.targets.all()]
            if ids:
                available[item.grant_item_id] = eligible_target_ids(item.scope, ids)

    def target_entry(item, target):
        entry = {"id": str(target.target_id), "label": labels.get(target.target_id), "origin": target.origin}
        if include_availability:
            entry["currently_available"] = target.target_id in available.get(item.grant_item_id, set())
        return entry

    return {
        "id": str(grant.grant_id),
        "researcher_confirmation": grant.researcher_confirmation,
        "researcher_responded_at": grant.researcher_responded_at.isoformat() if grant.researcher_responded_at else None,
        "revoked_at": grant.revoked_at.isoformat() if grant.revoked_at else None,
        "items": [
            {
                "id": str(item.grant_item_id),
                "scope": item.scope,
                "target_kind": item.target_kind,
                "target_mode": item.target_mode,
                "revoked_at": item.revoked_at.isoformat() if item.revoked_at else None,
                "targets": [
                    target_entry(item, target)
                    for target in sorted(item.targets.all(), key=lambda row: (row.origin, str(row.target_id)))
                ],
            }
            for item in items
        ],
    }
