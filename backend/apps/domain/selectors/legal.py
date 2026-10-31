from collections.abc import Iterable
from uuid import UUID

from django.db.models import Prefetch, Q

from apps.domain.models import Ordinance, OrdinanceMpa, OrdinanceRelationship


def _value(record, name, default=None):
    if isinstance(record, dict):
        return record.get(name, default)
    return getattr(record, name, default)


def _identifier(record, name):
    value = _value(record, name)
    if value is not None:
        return str(value)
    return None


def _date_key(record):
    effective_date = (
        _value(record, "effectivity_date")
        or _value(record, "effective_date")
        or _value(record, "date_enacted")
    )
    created_at = _value(record, "created_at")
    return (
        effective_date.isoformat() if effective_date is not None else "",
        created_at.isoformat() if created_at is not None else "",
        _identifier(record, "ordinance_id") or "",
    )


def resolve_legal_state(
    ordinances: Iterable,
    relationships: Iterable,
) -> dict:
    """Resolve one MPA's current legal instrument without mutating records."""
    records = list(ordinances)
    relations = list(relationships)
    records_by_id = {
        _identifier(record, "ordinance_id"): record
        for record in records
        if _identifier(record, "ordinance_id") is not None
    }
    valid_relations = [
        relation
        for relation in relations
        if _identifier(relation, "source_ordinance_id") in records_by_id
        and _identifier(relation, "target_ordinance_id") in records_by_id
    ]

    replaced_targets = {
        _identifier(relation, "target_ordinance_id")
        for relation in valid_relations
        if _value(relation, "relationship_type") == "replaces"
    }
    repealed_targets = {
        _identifier(relation, "target_ordinance_id")
        for relation in valid_relations
        if _value(relation, "relationship_type") == "repeals"
    }
    amendment_sources = {
        _identifier(relation, "source_ordinance_id")
        for relation in valid_relations
        if _value(relation, "relationship_type") == "amends"
    }
    amendment_targets = {
        _identifier(relation, "target_ordinance_id")
        for relation in valid_relations
        if _value(relation, "relationship_type") == "amends"
    }
    repeal_sources = {
        _identifier(relation, "source_ordinance_id")
        for relation in valid_relations
        if _value(relation, "relationship_type") == "repeals"
    }

    candidates = []
    for record_id, record in records_by_id.items():
        if _value(record, "lifecycle_status", "active") != "active":
            continue
        legal_status = _value(record, "legal_status")
        is_amended_base = record_id in amendment_targets
        if legal_status != "active" and not is_amended_base:
            continue
        if record_id in replaced_targets or record_id in repealed_targets:
            continue
        if record_id in amendment_sources or record_id in repeal_sources:
            continue
        candidates.append(record_id)

    if len(candidates) > 1:
        return {
            "state": "ambiguous",
            "current_ordinance_id": None,
            "latest_amendment_context": None,
            "candidate_ordinance_ids": [UUID(value) for value in sorted(candidates)],
        }

    if not candidates:
        state = "repealed" if repealed_targets else "none"
        if state == "none" and any(
            _value(record, "legal_status") == "replaced"
            for record in records_by_id.values()
        ):
            state = "replaced"
        elif state == "none" and any(
            _value(record, "legal_status") == "repealed"
            for record in records_by_id.values()
        ):
            state = "repealed"
        return {
            "state": state,
            "current_ordinance_id": None,
            "latest_amendment_context": None,
            "candidate_ordinance_ids": [],
        }

    current_id = candidates[0]
    amendment_targets_to_visit = {current_id}
    visited_amendment_targets = set()
    amendments = []
    while amendment_targets_to_visit:
        target_id = amendment_targets_to_visit.pop()
        if target_id in visited_amendment_targets:
            continue
        visited_amendment_targets.add(target_id)
        next_amendments = [
            relation
            for relation in valid_relations
            if _value(relation, "relationship_type") == "amends"
            and _identifier(relation, "target_ordinance_id") == target_id
        ]
        amendments.extend(next_amendments)
        amendment_targets_to_visit.update(
            _identifier(relation, "source_ordinance_id")
            for relation in next_amendments
            if _identifier(relation, "source_ordinance_id")
            not in visited_amendment_targets
        )
    latest_amendment = max(
        amendments,
        key=lambda relation: _amendment_date_key(
            relation,
            records_by_id[_identifier(relation, "source_ordinance_id")],
        ),
        default=None,
    )
    amendment_context = None
    if latest_amendment is not None:
        amendment_context = {
            "ordinance_id": UUID(
                _identifier(latest_amendment, "source_ordinance_id")
            ),
            "relationship_id": _value(latest_amendment, "relationship_id"),
        }
    return {
        "state": "amended" if latest_amendment is not None else "current",
        "current_ordinance_id": UUID(current_id),
        "latest_amendment_context": amendment_context,
        "candidate_ordinance_ids": [UUID(current_id)],
    }


def _amendment_date_key(relation, source_ordinance):
    relationship_effective_date = _value(relation, "effective_date")
    ordinance_effective_date = (
        _value(source_ordinance, "effectivity_date")
        or _value(source_ordinance, "date_enacted")
    )
    effective_date = relationship_effective_date or ordinance_effective_date
    relationship_created_at = _value(relation, "created_at")
    return (
        effective_date.isoformat() if effective_date is not None else "",
        _date_key(source_ordinance),
        relationship_created_at.isoformat()
        if relationship_created_at is not None
        else "",
        _identifier(relation, "relationship_id") or "",
    )


def legal_resolutions_for_mpas(mpa_ids):
    mpa_ids = list(mpa_ids)
    if not mpa_ids:
        return {}

    links = OrdinanceMpa.objects.filter(mpa_id__in=mpa_ids).select_related("mpa")
    ordinances = list(
        Ordinance.objects.filter(
            lifecycle_status="active",
            deleted_at__isnull=True,
            mpa_links__mpa_id__in=mpa_ids,
        )
        .distinct()
        .prefetch_related(
            Prefetch("mpa_links", queryset=links, to_attr="api_legal_mpa_links")
        )
    )
    ordinance_ids = [record.ordinance_id for record in ordinances]
    relationships = list(
        OrdinanceRelationship.objects.filter(
            Q(source_ordinance_id__in=ordinance_ids)
            | Q(target_ordinance_id__in=ordinance_ids)
        )
        .select_related("source_ordinance", "target_ordinance")
    )

    result = {}
    for mpa_id in mpa_ids:
        scoped_records = [
            record
            for record in ordinances
            if any(
                link.mpa_id == mpa_id
                for link in getattr(record, "api_legal_mpa_links", [])
            )
        ]
        scoped_ids = {record.ordinance_id for record in scoped_records}
        scoped_relationships = [
            relation
            for relation in relationships
            if relation.source_ordinance_id in scoped_ids
            and relation.target_ordinance_id in scoped_ids
        ]
        result[str(mpa_id)] = resolve_legal_state(
            scoped_records, scoped_relationships
        )
    return result
