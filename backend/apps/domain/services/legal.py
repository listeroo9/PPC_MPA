from django.db import DatabaseError

from apps.domain.models import OrdinanceMpa
from apps.domain.models.enums import OrdinanceRelationshipType
from apps.domain.selectors.legal import resolve_legal_state

from .errors import LegalValidationError, ValidationResult


def validate_ordinance_relationship(
    source_ordinance,
    target_ordinance,
    relationship_type,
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
    return result


def resolve_mpa_legal_state(ordinances, relationships):
    """Reuse the Phase 10C-4 read resolver; never mutate legal records."""
    return resolve_legal_state(ordinances, relationships)
