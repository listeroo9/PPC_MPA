from django.db import DatabaseError

from apps.domain.models import OrdinanceMpa, OrdinanceRelationship
from apps.domain.models.enums import OrdinanceRelationshipType
from apps.domain.selectors.legal import (
    relationship_effective_date,
    resolve_legal_state,
)

from .errors import LegalValidationError, ValidationResult


def effective_date_floor(ordinance):
    """The earliest date a relationship's EXPLICIT effective date may have for this target: its effectivity, else its enactment."""
    return getattr(ordinance, "effectivity_date", None) or getattr(ordinance, "date_enacted", None)


def effective_date_floor_issue(target_ordinance, effective_date):
    """
    The existing Phase 2B rule (first enforced for Staff legal-layer proposals), now shared by every legal-layer path (UX-11B):
    an explicit relationship effective date may not precede the target's own effectivity, else enactment, date. No floor applies
    when the relationship has no explicit date (the source instrument's own dates then apply) or the target records neither date.
    Returns the refusal message, or None.
    """
    floor = effective_date_floor(target_ordinance)
    if effective_date is None or floor is None or effective_date >= floor:
        return None
    basis = "effectivity" if getattr(target_ordinance, "effectivity_date", None) else "enactment"
    return (
        f"The effective date {effective_date.isoformat()} is earlier than the target ordinance's own "
        f"{basis} date {floor.isoformat()}."
    )


def validate_ordinance_relationship(
    source_ordinance,
    target_ordinance,
    relationship_type,
    *,
    effective_date=None,
    exclude_relationship_id=None,
) -> ValidationResult:
    result = ValidationResult()
    source_id = source_ordinance.ordinance_id
    target_id = target_ordinance.ordinance_id
    if source_id == target_id:
        result.add_error(
            "ordinance_relationship_self_reference",
            "An ordinance cannot have a legal relationship with itself.",
        )
    if relationship_type not in OrdinanceRelationshipType.values:
        result.add_error(
            "ordinance_relationship_type_invalid",
            "Legal relationship type is not supported.",
            relationship_type=relationship_type,
        )
        return result
    floor_issue = effective_date_floor_issue(target_ordinance, effective_date)
    if floor_issue is not None:
        result.add_error(
            "legal_effective_date_invalid",
            floor_issue,
            field="effective_date",
        )
    try:
        source_mpas = set(
            OrdinanceMpa.objects.filter(ordinance_id=source_id).values_list(
                "mpa_id", flat=True
            )
        )
        target_mpas = set(
            OrdinanceMpa.objects.filter(ordinance_id=target_id).values_list(
                "mpa_id", flat=True
            )
        )
        relationships = list(
            OrdinanceRelationship.objects.select_related("source_ordinance")
        )
    except DatabaseError as exc:
        result.add_error(
            "ordinance_association_lookup_failed",
            "Could not validate legal relationship MPA context.",
        )
        raise LegalValidationError(result) from exc
    if source_mpas and target_mpas and source_mpas.isdisjoint(target_mpas):
        result.add_error(
            "ordinance_relationship_mpa_mismatch",
            "Related ordinances must share an associated MPA.",
            relationship_type=relationship_type,
        )
    existing_relations = [
        relation
        for relation in relationships
        if relation.relationship_id != exclude_relationship_id
    ]
    duplicate = next(
        (
            relation
            for relation in existing_relations
            if relation.source_ordinance_id == source_id
            and relation.target_ordinance_id == target_id
            and relation.relationship_type == relationship_type
        ),
        None,
    )
    if duplicate is not None:
        result.add_error(
            "ordinance_relationship_duplicate",
            "This legal relationship already exists.",
            relationship_type=relationship_type,
        )
    if relationship_type in {
        OrdinanceRelationshipType.AMENDS,
        OrdinanceRelationshipType.REPLACES,
        OrdinanceRelationshipType.REPEALS,
    } and source_id != target_id:
        effect_relations = [
            relation
            for relation in existing_relations
            if relation.relationship_type
            in {
                OrdinanceRelationshipType.AMENDS,
                OrdinanceRelationshipType.REPLACES,
                OrdinanceRelationshipType.REPEALS,
            }
        ]
        if _would_create_effect_cycle(
            source_id, target_id, effect_relations
        ):
            result.add_error(
                "ordinance_relationship_cycle",
                "This legal relationship would create a cycle in the legal history.",
                relationship_type=relationship_type,
            )
        terminal_relationships = [
            relation
            for relation in existing_relations
            if relation.target_ordinance_id == target_id
            and relation.relationship_type
            in {
                OrdinanceRelationshipType.REPLACES,
                OrdinanceRelationshipType.REPEALS,
            }
        ]
        if terminal_relationships:
            proposed_effective_date = (
                effective_date
                or source_ordinance.effectivity_date
                or source_ordinance.date_enacted
            )
            previous_effective_dates = [
                relationship_effective_date(
                    relation, relation.source_ordinance
                )
                for relation in terminal_relationships
            ]
            if (
                relationship_type
                in {
                    OrdinanceRelationshipType.REPLACES,
                    OrdinanceRelationshipType.REPEALS,
                }
                or proposed_effective_date is None
                or any(value is None for value in previous_effective_dates)
                or proposed_effective_date >= min(previous_effective_dates)
            ):
                result.add_error(
                    "ordinance_relationship_target_terminal",
                    "This Ordinance already has a scheduled or effective replacement or repeal; target its successor instead.",
                    relationship_type=relationship_type,
                )
    return result


def _would_create_effect_cycle(source_id, target_id, relationships):
    adjacency = {}
    for relation in relationships:
        adjacency.setdefault(relation.source_ordinance_id, []).append(
            relation.target_ordinance_id
        )
    pending = [target_id]
    visited = set()
    while pending:
        current_id = pending.pop()
        if current_id == source_id:
            return True
        if current_id in visited:
            continue
        visited.add(current_id)
        pending.extend(adjacency.get(current_id, ()))
    return False


def resolve_mpa_legal_state(ordinances, relationships):
    """Reuse the Phase 10C-4 read resolver; never mutate legal records."""
    return resolve_legal_state(ordinances, relationships)
