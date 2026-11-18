from collections import defaultdict
from collections.abc import Iterable
from datetime import date
from uuid import UUID

from django.db.models import Prefetch, Q
from django.utils import timezone

from apps.domain.models import Ordinance, OrdinanceMpa, OrdinanceRelationship


_EFFECT_BEARING_TYPES = {"amends", "replaces", "repeals"}
_TERMINAL_TYPES = {"replaces", "repeals"}


def _value(record, name, default=None):
    if isinstance(record, dict):
        return record.get(name, default)
    return getattr(record, name, default)


def _identifier(record, name):
    value = _value(record, name)
    if value is not None:
        return str(value)
    return None


def relationship_effective_date(relation, source_ordinance):
    return (
        _value(relation, "effective_date")
        or _value(source_ordinance, "effectivity_date")
        or _value(source_ordinance, "date_enacted")
    )


def _amendment_order_key(relation, source_ordinance):
    return (
        relationship_effective_date(relation, source_ordinance),
        _value(source_ordinance, "effectivity_date")
        or _value(source_ordinance, "date_enacted"),
    )


def _amendment_order_is_determinable(order_keys):
    for index, first in enumerate(order_keys):
        for second in order_keys[index + 1 :]:
            if first[0] is None or second[0] is None:
                return False
            if first[0] != second[0]:
                continue
            if (
                first[1] is None
                or second[1] is None
                or first[1] == second[1]
            ):
                return False
    return True


def _relationship_projection(relation, effective_date):
    return {
        "relationship_id": _value(relation, "relationship_id"),
        "relationship_type": _value(relation, "relationship_type"),
        "source_ordinance_id": UUID(
            _identifier(relation, "source_ordinance_id")
        ),
        "target_ordinance_id": UUID(
            _identifier(relation, "target_ordinance_id")
        ),
        "effective_date": effective_date.isoformat() if effective_date else None,
    }


def _ambiguous_result(as_of, candidate_ids, reason, conflicts=None):
    return {
        "state": "ambiguous",
        "as_of": as_of.isoformat(),
        "current_ordinance_id": None,
        "latest_amendment_context": None,
        "candidate_ordinance_ids": [
            UUID(value) for value in sorted(candidate_ids)
        ],
        "scheduled_relationships": [],
        "ambiguity_reason": reason,
        "conflicts": conflicts or [],
    }


def resolve_legal_state(
    ordinances: Iterable,
    relationships: Iterable,
    as_of: date | None = None,
) -> dict:
    """Resolve one MPA's legal state as of a date without mutating records."""
    resolution_date = as_of or timezone.localdate()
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

    scheduled = []
    effective_relations = []
    for relation in valid_relations:
        relationship_type = _value(relation, "relationship_type")
        if relationship_type not in _EFFECT_BEARING_TYPES:
            continue
        source_id = _identifier(relation, "source_ordinance_id")
        effective_date = relationship_effective_date(
            relation, records_by_id[source_id]
        )
        if effective_date is not None and effective_date > resolution_date:
            scheduled.append(_relationship_projection(relation, effective_date))
        else:
            effective_relations.append(relation)

    scheduled.sort(
        key=lambda item: (
            item["effective_date"] or "",
            item["relationship_type"],
            str(item["source_ordinance_id"]),
            str(item["target_ordinance_id"]),
        )
    )

    cycle = _has_effect_cycle(effective_relations)
    if cycle:
        result = _ambiguous_result(
            resolution_date, [], "effect_relationship_cycle"
        )
        result["scheduled_relationships"] = scheduled
        return result

    terminal_by_target = defaultdict(list)
    for relation in effective_relations:
        if _value(relation, "relationship_type") in _TERMINAL_TYPES:
            terminal_by_target[
                _identifier(relation, "target_ordinance_id")
            ].append(relation)
    terminal_conflicts = {
        target_id: rows
        for target_id, rows in terminal_by_target.items()
        if len(rows) > 1
    }
    if terminal_conflicts:
        conflicts = [
            {
                "target_ordinance_id": UUID(target_id),
                "relationship_ids": [
                    _value(relation, "relationship_id")
                    for relation in rows
                ],
            }
            for target_id, rows in sorted(terminal_conflicts.items())
        ]
        result = _ambiguous_result(
            resolution_date,
            [],
            "conflicting_terminal_relationships",
            conflicts,
        )
        result["scheduled_relationships"] = scheduled
        return result

    replaced_targets = {
        target_id
        for target_id, rows in terminal_by_target.items()
        if _value(rows[0], "relationship_type") == "replaces"
    }
    repealed_targets = {
        target_id
        for target_id, rows in terminal_by_target.items()
        if _value(rows[0], "relationship_type") == "repeals"
    }
    amendment_sources = {
        _identifier(relation, "source_ordinance_id")
        for relation in effective_relations
        if _value(relation, "relationship_type") == "amends"
    }
    amendment_targets = {
        _identifier(relation, "target_ordinance_id")
        for relation in effective_relations
        if _value(relation, "relationship_type") == "amends"
    }
    all_effect_targets = {
        _identifier(relation, "target_ordinance_id")
        for relation in valid_relations
        if _value(relation, "relationship_type") in _EFFECT_BEARING_TYPES
    }
    repeal_sources = {
        _identifier(relation, "source_ordinance_id")
        for relation in effective_relations
        if _value(relation, "relationship_type") == "repeals"
    }
    replacement_sources = {
        _identifier(relation, "source_ordinance_id")
        for relation in effective_relations
        if _value(relation, "relationship_type") == "replaces"
    }
    future_sources = {
        str(item["source_ordinance_id"]) for item in scheduled
    }

    candidates = []
    for record_id, record in records_by_id.items():
        legal_status = _value(record, "legal_status")
        if record_id in replaced_targets or record_id in repealed_targets:
            continue
        if record_id in amendment_sources or record_id in repeal_sources:
            continue
        if record_id in future_sources and record_id not in replacement_sources:
            continue
        relationship_establishes_candidate = (
            record_id in all_effect_targets
            or record_id in amendment_targets
            or record_id in replacement_sources
        )
        if legal_status != "active" and not relationship_establishes_candidate:
            continue
        candidates.append(record_id)

    if len(candidates) > 1:
        result = _ambiguous_result(
            resolution_date, candidates, "multiple_current_candidates"
        )
        result["scheduled_relationships"] = scheduled
        return result

    if not candidates:
        if repealed_targets or any(
            _value(record, "legal_status") == "repealed"
            for record in records_by_id.values()
        ):
            state = "repealed"
        elif replaced_targets or any(
            _value(record, "legal_status") == "replaced"
            for record in records_by_id.values()
        ):
            state = "replaced"
        else:
            state = "none"
        return {
            "state": state,
            "as_of": resolution_date.isoformat(),
            "current_ordinance_id": None,
            "latest_amendment_context": None,
            "candidate_ordinance_ids": [],
            "scheduled_relationships": scheduled,
            "ambiguity_reason": None,
            "conflicts": [],
        }

    current_id = candidates[0]
    reachable_targets = {current_id}
    visited_targets = set()
    amendments = []
    while reachable_targets:
        target_id = reachable_targets.pop()
        if target_id in visited_targets:
            continue
        visited_targets.add(target_id)
        next_amendments = [
            relation
            for relation in effective_relations
            if _value(relation, "relationship_type") == "amends"
            and _identifier(relation, "target_ordinance_id") == target_id
        ]
        amendments.extend(next_amendments)
        reachable_targets.update(
            _identifier(relation, "source_ordinance_id")
            for relation in next_amendments
            if _identifier(relation, "source_ordinance_id")
            not in visited_targets
        )

    latest_amendment = None
    if amendments:
        order_keys = [
            _amendment_order_key(
                relation,
                records_by_id[_identifier(relation, "source_ordinance_id")],
            )
            for relation in amendments
        ]
        if len(amendments) > 1 and not _amendment_order_is_determinable(
            order_keys
        ):
            result = _ambiguous_result(
                resolution_date,
                candidates,
                "amendment_order_indeterminate",
                [
                    {
                        "relationship_id": _value(relation, "relationship_id"),
                        "source_ordinance_id": UUID(
                            _identifier(relation, "source_ordinance_id")
                        ),
                        "effective_date": (
                            key[0].isoformat() if key[0] is not None else None
                        ),
                    }
                    for relation, key in zip(amendments, order_keys)
                ],
            )
            result["scheduled_relationships"] = scheduled
            return result
        latest_amendment = max(
            amendments,
            key=lambda relation: _amendment_order_key(
                relation,
                records_by_id[_identifier(relation, "source_ordinance_id")],
            ),
        )

    amendment_context = None
    if latest_amendment is not None:
        source_id = _identifier(latest_amendment, "source_ordinance_id")
        effective_date = relationship_effective_date(
            latest_amendment, records_by_id[source_id]
        )
        amendment_context = {
            "ordinance_id": UUID(source_id),
            "relationship_id": _value(latest_amendment, "relationship_id"),
            "effective_date": (
                effective_date.isoformat() if effective_date is not None else None
            ),
        }
    return {
        "state": "amended" if latest_amendment is not None else "current",
        "as_of": resolution_date.isoformat(),
        "current_ordinance_id": UUID(current_id),
        "latest_amendment_context": amendment_context,
        "candidate_ordinance_ids": [UUID(current_id)],
        "scheduled_relationships": scheduled,
        "ambiguity_reason": None,
        "conflicts": [],
    }


def _has_effect_cycle(relations):
    adjacency = defaultdict(list)
    for relation in relations:
        if _value(relation, "relationship_type") in _EFFECT_BEARING_TYPES:
            adjacency[_identifier(relation, "source_ordinance_id")].append(
                _identifier(relation, "target_ordinance_id")
            )
    visiting = set()
    visited = set()

    def visit(node):
        if node in visiting:
            return True
        if node in visited:
            return False
        visiting.add(node)
        if any(visit(neighbor) for neighbor in adjacency.get(node, ())):
            return True
        visiting.remove(node)
        visited.add(node)
        return False

    return any(visit(node) for node in list(adjacency) if node not in visited)


def legal_resolutions_for_mpas(mpa_ids, as_of: date | None = None):
    mpa_ids = list(mpa_ids)
    if not mpa_ids:
        return {}

    links = OrdinanceMpa.objects.filter(mpa_id__in=mpa_ids).select_related("mpa")
    ordinances = list(
        Ordinance.objects.filter(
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
            scoped_records, scoped_relationships, as_of=as_of
        )
    return result


def primary_ordinance_status_for_mpas(mpa_ids, as_of: date | None = None):
    mpa_ids = list(mpa_ids)
    if not mpa_ids:
        return {}

    resolutions = legal_resolutions_for_mpas(mpa_ids, as_of=as_of)
    current_ids = {
        str(resolution["current_ordinance_id"])
        for resolution in resolutions.values()
        if resolution["current_ordinance_id"] is not None
    }
    primary_links = {
        (str(link.mpa_id), str(link.ordinance_id)): link
        for link in OrdinanceMpa.objects.filter(
            mpa_id__in=mpa_ids,
            ordinance_id__in=current_ids,
            is_primary=True,
        ).select_related("ordinance")
    }

    result = {}
    for mpa_id in mpa_ids:
        key = str(mpa_id)
        resolution = resolutions[key]
        if resolution["state"] == "ambiguous":
            result[key] = {"status": "ambiguous", "ordinance": None}
            continue

        current_id = resolution["current_ordinance_id"]
        link = primary_links.get((key, str(current_id))) if current_id else None
        if link is None:
            result[key] = {"status": "available", "ordinance": None}
            continue

        result[key] = {
            "status": "linked",
            "ordinance": {
                "id": str(link.ordinance_id),
                "number": link.ordinance.ordinance_number,
                "title": link.ordinance.title,
            },
        }
    return result


# ---------------------------------------------------------------------------------------------------------------------
# Per-ordinance legal EFFECT (B8a). A read-only projection of recorded amend/replace/repeal relationships as of a date.
# It reuses the resolver's vocabulary, effective-date rule (``relationship_effective_date``) and cycle idea; it does NOT
# decide which ordinance governs an MPA (that remains ``resolve_legal_state``) and never reads or writes the stored
# ``legal_status`` except to report whether the recorded value agrees.
# ---------------------------------------------------------------------------------------------------------------------

LEGAL_EFFECT_STATES = ("no_effect", "amended", "replaced", "repealed", "ambiguous")
_RECORDED_FOR_EFFECT = {"amended": "amended", "replaced": "replaced", "repealed": "repealed"}


def _nodes_on_effect_cycle(relations):
    adjacency = defaultdict(set)
    for relation in relations:
        adjacency[_identifier(relation, "source_ordinance_id")].add(
            _identifier(relation, "target_ordinance_id")
        )
    on_cycle = set()
    for start in list(adjacency):
        seen, stack = set(), list(adjacency[start])
        while stack:
            node = stack.pop()
            if node == start:
                on_cycle.add(start)
                break
            if node in seen:
                continue
            seen.add(node)
            stack.extend(adjacency.get(node, ()))
    return on_cycle


def _recorded_status_consistent(recorded, state):
    if state == "ambiguous" or recorded is None:
        return None
    return recorded == _RECORDED_FOR_EFFECT.get(state, "active")


def ordinance_legal_effects(ordinances, relationships, as_of: date | None = None, mpa_links=None) -> dict:
    """Project each ordinance's recorded legal effect (keyed by ordinance id string) as of a date, without mutating records.

    ``state`` is one of LEGAL_EFFECT_STATES. ``no_effect`` means no effective amendment, replacement or repeal is recorded;
    it does not assert that the ordinance is in force. Relationships dated after ``as_of`` are reported as scheduled and do
    not change the state until their effective date.

    ``mpa_links`` (ordinance id string -> set of MPA id strings) adds ``mpa_scope``: whether the relationships that produce an
    amended/replaced/repealed effect are effective in all, some or none of the ordinance's linked MPAs. A relationship is
    effective for an MPA only when both of its ordinances are linked to that MPA, the same scoping the MPA resolver uses, so
    the effect is a fact about recorded relationships and NOT a universal status of the ordinance.
    """
    resolution_date = as_of or timezone.localdate()
    records_by_id = {
        _identifier(record, "ordinance_id"): record
        for record in ordinances
        if _identifier(record, "ordinance_id") is not None
    }
    effective, scheduled = [], []
    for relation in relationships:
        if _value(relation, "relationship_type") not in _EFFECT_BEARING_TYPES:
            continue
        source_id = _identifier(relation, "source_ordinance_id")
        target_id = _identifier(relation, "target_ordinance_id")
        if source_id not in records_by_id or target_id not in records_by_id:
            continue
        effective_date = relationship_effective_date(relation, records_by_id[source_id])
        if effective_date is not None and effective_date > resolution_date:
            scheduled.append((relation, effective_date))
        else:
            effective.append((relation, effective_date))

    on_cycle = _nodes_on_effect_cycle([relation for relation, _ in effective])
    result = {}
    for record_id, record in records_by_id.items():
        incoming = [item for item in effective if _identifier(item[0], "target_ordinance_id") == record_id]
        terminal = [item for item in incoming if _value(item[0], "relationship_type") in _TERMINAL_TYPES]
        ambiguity_reason = None
        if record_id in on_cycle:
            state, ambiguity_reason = "ambiguous", "effect_relationship_cycle"
        elif len(terminal) > 1:
            state, ambiguity_reason = "ambiguous", "conflicting_terminal_relationships"
        elif terminal:
            state = "replaced" if _value(terminal[0][0], "relationship_type") == "replaces" else "repealed"
        elif any(_value(item[0], "relationship_type") == "amends" for item in incoming):
            state = "amended"
        else:
            state = "no_effect"

        effects = []
        for status, items in (("effective", effective), ("scheduled", scheduled)):
            for relation, effective_date in items:
                source_id = _identifier(relation, "source_ordinance_id")
                target_id = _identifier(relation, "target_ordinance_id")
                if record_id not in (source_id, target_id):
                    continue
                direction = "incoming" if target_id == record_id else "outgoing"
                other = records_by_id[source_id if direction == "incoming" else target_id]
                effects.append({
                    "relationship_id": _identifier(relation, "relationship_id"),
                    "relationship_type": _value(relation, "relationship_type"),
                    "direction": direction,
                    "status": status,
                    "effective_date": effective_date.isoformat() if effective_date else None,
                    "other_ordinance": {
                        "ordinance_id": _identifier(other, "ordinance_id"),
                        "ordinance_number": _value(other, "ordinance_number"),
                        "title": _value(other, "title"),
                    },
                })
        effects.sort(key=lambda item: (item["effective_date"] or "", item["relationship_type"], item["direction"], item["relationship_id"] or ""))
        scheduled_incoming = sorted(
            effective_date.isoformat()
            for relation, effective_date in scheduled
            if _identifier(relation, "target_ordinance_id") == record_id
        )
        recorded = _value(record, "legal_status")
        mpa_scope, linked_count = None, None
        if mpa_links is not None:
            own = set(mpa_links.get(record_id, ()))
            linked_count = len(own)
            if state in ("amended", "replaced", "repealed"):
                acting = [
                    item for item in incoming
                    if (_value(item[0], "relationship_type") in _TERMINAL_TYPES if state != "amended"
                        else _value(item[0], "relationship_type") == "amends")
                ]
                covered = set()
                for relation, _ in acting:
                    covered |= own & set(mpa_links.get(_identifier(relation, "source_ordinance_id"), ()))
                if not own:
                    mpa_scope = "unlinked"
                elif covered == own:
                    mpa_scope = "all_linked_mpas"
                elif not covered:
                    mpa_scope = "no_linked_mpa"
                else:
                    mpa_scope = "some_linked_mpas"
        result[record_id] = {
            "state": state,
            "as_of": resolution_date.isoformat(),
            "ambiguity_reason": ambiguity_reason,
            "effects": effects,
            "scheduled_incoming_count": len(scheduled_incoming),
            "next_transition_date": scheduled_incoming[0] if scheduled_incoming else None,
            "recorded_status": recorded,
            "recorded_status_consistent": _recorded_status_consistent(recorded, state),
            "mpa_scope": mpa_scope,
            "linked_mpa_count": linked_count,
        }
    return result


def legal_effects_for_ordinances(
    ordinance_ids, as_of: date | None = None, *, mpa_id=None, known=None, include_mpa_scope=False
) -> dict:
    """Legal effects for the requested ordinances, from every recorded effect-bearing relationship.

    With ``mpa_id`` the graph is restricted to ordinances linked to that MPA (the same scoping the MPA resolver uses), so
    the result answers "what is this ordinance's effect for this MPA". Without it the relationships are taken at face value.
    ``known`` (id string -> Ordinance already loaded by the caller) avoids re-reading those rows.
    ``include_mpa_scope`` adds ``mpa_scope`` (one extra query, however many ordinances) for list presentation.
    """
    requested = [str(value) for value in ordinance_ids]
    if not requested:
        return {}
    relations = list(
        OrdinanceRelationship.objects.filter(
            relationship_type__in=_EFFECT_BEARING_TYPES,
            source_ordinance__deleted_at__isnull=True,
            target_ordinance__deleted_at__isnull=True,
        ).select_related("source_ordinance", "target_ordinance")
    )
    records = {}
    for relation in relations:
        records[str(relation.source_ordinance_id)] = relation.source_ordinance
        records[str(relation.target_ordinance_id)] = relation.target_ordinance
    known = {str(key): value for key, value in (known or {}).items()}
    missing = [key for key in requested if key not in known]
    for key in requested:
        if key in known:
            records[key] = known[key]
    if missing:
        for record in Ordinance.objects.filter(pk__in=missing, deleted_at__isnull=True):
            records[str(record.ordinance_id)] = record
    if mpa_id is not None:
        linked = {
            str(value)
            for value in OrdinanceMpa.objects.filter(mpa_id=mpa_id).values_list("ordinance_id", flat=True)
        }
        records = {key: value for key, value in records.items() if key in linked}
    mpa_links = None
    if include_mpa_scope and mpa_id is None:
        mpa_links = defaultdict(set)
        for ordinance_id, linked_mpa_id in OrdinanceMpa.objects.filter(ordinance_id__in=list(records)).values_list("ordinance_id", "mpa_id"):
            mpa_links[str(ordinance_id)].add(str(linked_mpa_id))
    effects = ordinance_legal_effects(records.values(), relations, as_of=as_of, mpa_links=mpa_links)
    return {key: effects[key] for key in requested if key in effects}
