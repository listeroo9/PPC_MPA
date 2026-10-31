from django.db import DatabaseError

from apps.domain.models import (
    MpaSpatialComponent,
    OrdinanceMpa,
    OrdinanceSpatialSource,
)

from .errors import ScopeValidationError, ValidationResult


def _identifier(value):
    if value is None:
        return None
    identifier = getattr(value, "pk", None)
    if identifier is not None:
        return identifier
    return getattr(value, "ordinance_id", value)


def validate_same_mpa_component(component, mpa_id) -> ValidationResult:
    result = ValidationResult()
    component_mpa_id = getattr(component, "mpa_id", None)
    if component_mpa_id is None:
        component_mpa_id = getattr(component, "mpa", None)
        component_mpa_id = getattr(component_mpa_id, "mpa_id", component_mpa_id)
    if str(component_mpa_id) != str(_identifier(mpa_id)):
        result.add_error(
            "component_mpa_mismatch",
            "Spatial component must belong to the specified MPA.",
            component_mpa_id=str(component_mpa_id),
            mpa_id=str(_identifier(mpa_id)),
        )
    return result


def validate_component_ordinance_context(
    component,
    ordinance,
) -> ValidationResult:
    result = ValidationResult()
    if ordinance is None:
        return result
    ordinance_id = _identifier(ordinance)
    mpa_id = getattr(component, "mpa_id", None)
    try:
        linked = OrdinanceMpa.objects.filter(
            ordinance_id=ordinance_id,
            mpa_id=mpa_id,
        ).exists()
    except DatabaseError as exc:
        result.add_error(
            "ordinance_context_lookup_failed",
            "Could not validate ordinance and component MPA association.",
        )
        raise ScopeValidationError(result) from exc
    if not linked:
        result.add_error(
            "ordinance_mpa_association_missing",
            "The ordinance must be associated with the component's MPA.",
            ordinance_id=str(ordinance_id),
            mpa_id=str(mpa_id),
        )
    return result


def validate_rule_scope(
    ordinance,
    *,
    component=None,
    component_id=None,
) -> ValidationResult:
    result = ValidationResult()
    if component is None and component_id is None:
        result.metrics["scope_type"] = "entire_mpa"
        return result
    if component is None:
        component = (
            MpaSpatialComponent.objects.filter(
                spatial_component_id=component_id
            )
            .only("spatial_component_id", "mpa_id", "status")
            .first()
        )
    if component is None:
        result.add_error(
            "component_scope_missing",
            "The scoped spatial component does not exist.",
            component_id=str(component_id),
        )
        return result
    scope_result = validate_component_ordinance_context(component, ordinance)
    result.errors.extend(scope_result.errors)
    result.metrics["scope_type"] = "component"
    result.metrics["spatial_component_id"] = str(component.spatial_component_id)
    if component.status == "retired":
        result.add_warning(
            "retired_component_scope",
            "The rule retains its exact scope to a retired component.",
            component_id=str(component.spatial_component_id),
        )
    return result


def validate_spatial_source_context(
    *,
    ordinance,
    component=None,
    boundary_version=None,
) -> ValidationResult:
    result = ValidationResult()
    if component is None and boundary_version is not None:
        component = boundary_version.spatial_component
    if component is None:
        if boundary_version is not None:
            result.add_error(
                "boundary_component_missing",
                "Boundary provenance requires an identifiable component.",
            )
        return result
    result.errors.extend(
        validate_component_ordinance_context(component, ordinance).errors
    )
    if boundary_version is not None:
        if boundary_version.spatial_component_id != component.spatial_component_id:
            result.add_error(
                "boundary_component_mismatch",
                "Boundary version must belong to the specified spatial component.",
                boundary_component_id=str(boundary_version.spatial_component_id),
                component_id=str(component.spatial_component_id),
            )
        if boundary_version.source_ordinance_id not in {None, _identifier(ordinance)}:
            result.add_warning(
                "boundary_revision_ordinance_differs",
                "The provenance ordinance differs from the boundary version's revision ordinance.",
                provenance_ordinance_id=str(_identifier(ordinance)),
                revision_ordinance_id=str(boundary_version.source_ordinance_id),
            )
    return result


def validate_spatial_source_record(source: OrdinanceSpatialSource) -> ValidationResult:
    result = ValidationResult()
    component = source.spatial_component
    if component is not None:
        result.errors.extend(
            validate_component_ordinance_context(component, source.ordinance).errors
        )
    version = source.boundary_version
    if version is not None:
        if component is None:
            result.add_error(
                "boundary_component_missing",
                "Boundary provenance requires an identifiable component.",
            )
        elif version.spatial_component_id != component.spatial_component_id:
            result.add_error(
                "boundary_component_mismatch",
                "Boundary version must belong to the spatial-source component.",
            )
        if version.source_ordinance_id not in {None, source.ordinance_id}:
            result.add_warning(
                "boundary_revision_ordinance_differs",
                "The source ordinance differs from the boundary version's revision ordinance.",
            )
    return result
