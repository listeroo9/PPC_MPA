from django.db import DatabaseError, connection

from apps.domain.models import MpaComponentBoundaryVersion, MpaSpatialComponent

from .errors import LifecycleValidationError, ValidationResult
from .spatial import validate_child_containment, validate_boundary_geometry

_COMPONENT_STATES = {"active", "retired"}
_MPA_STATES = {"active", "pending", "review", "archived"}
_BOUNDARY_STATES = {"draft", "pending", "current", "historical", "rejected"}
_VERIFICATION_STATES = {
    "unreviewed",
    "reviewed",
    "verified",
    "rejected",
    "unresolved",
}
_VERIFICATION_TRANSITIONS = {
    None: {"unreviewed", "reviewed", "verified", "rejected", "unresolved"},
    "unreviewed": {"reviewed", "verified", "rejected", "unresolved"},
    "reviewed": {"verified", "rejected", "unresolved"},
    "verified": {"rejected"},
    "rejected": set(),
    "unresolved": {"reviewed", "rejected"},
}
_BOUNDARY_TRANSITIONS = {
    "draft": {"pending", "current", "rejected"},
    "pending": {"current", "rejected"},
    "current": {"historical"},
    "historical": set(),
    "rejected": set(),
}


def _result_error(code, message, **details):
    result = ValidationResult()
    result.add_error(code, message, **details)
    return result


def validate_component_transition(component, target_status) -> ValidationResult:
    current_status = getattr(component, "status", None)
    result = ValidationResult()
    if target_status not in _COMPONENT_STATES:
        result.add_error(
            "component_status_invalid",
            "Requested component lifecycle status is not supported.",
            target_status=target_status,
        )
        return result
    if current_status not in _COMPONENT_STATES:
        result.add_error(
            "component_status_invalid",
            "Current component lifecycle status is not supported.",
            current_status=current_status,
        )
        return result
    if current_status == target_status:
        return result

    if current_status == "active" and target_status == "retired":
        if MpaSpatialComponent.objects.filter(
            parent_component_id=component.spatial_component_id,
            status="active",
        ).exists():
            result.add_error(
                "active_children_prevent_retirement",
                "A component with active children cannot be retired.",
                component_id=str(component.spatial_component_id),
            )
        return result

    if current_status == "retired" and target_status == "active":
        if component.parent_component_id is None:
            return result
        parent = MpaSpatialComponent.objects.filter(
            spatial_component_id=component.parent_component_id
        ).only("spatial_component_id", "mpa_id", "status").first()
        if parent is None:
            result.add_error(
                "parent_component_missing",
                "A component cannot be reactivated because its parent is missing.",
            )
            return result
        if parent.mpa_id != component.mpa_id:
            result.add_error(
                "parent_mpa_mismatch",
                "Parent and child components must belong to the same MPA.",
            )
        if parent.status != "active":
            result.add_error(
                "parent_component_inactive",
                "A component cannot be reactivated beneath an inactive parent.",
                parent_component_id=str(parent.spatial_component_id),
            )
            return result
        child_boundary = MpaComponentBoundaryVersion.objects.filter(
            spatial_component_id=component.spatial_component_id,
            status="current",
        ).values_list("geometry", flat=True).first()
        parent_boundary = MpaComponentBoundaryVersion.objects.filter(
            spatial_component_id=parent.spatial_component_id,
            status="current",
        ).values_list("geometry", flat=True).first()
        if child_boundary is not None and parent_boundary is None:
            result.add_error(
                "parent_current_boundary_missing",
                "The parent has no current operational boundary for containment validation.",
            )
            return result
        if child_boundary is not None and parent_boundary is not None:
            containment = validate_child_containment(child_boundary, parent_boundary)
            result.errors.extend(containment.errors)
            result.warnings.extend(containment.warnings)
            result.metrics.update(containment.metrics)
        return result

    result.add_error(
        "component_transition_not_allowed",
        f"Component lifecycle transition {current_status} → {target_status} is not allowed.",
        current_status=current_status,
        target_status=target_status,
    )
    return result


def validate_mpa_transition(mpa, target_status) -> ValidationResult:
    current_status = getattr(mpa, "status", None)
    result = ValidationResult()
    if current_status not in _MPA_STATES or target_status not in _MPA_STATES:
        result.add_error(
            "mpa_status_invalid",
            "Requested MPA lifecycle status is not supported.",
            current_status=current_status,
            target_status=target_status,
        )
        return result
    if current_status == target_status:
        return result
    if current_status == "active" and target_status == "archived":
        return result
    if current_status == "archived" and target_status == "active":
        return result
    result.add_error(
        "mpa_transition_not_allowed",
        f"MPA lifecycle transition {current_status} → {target_status} is not allowed.",
        current_status=current_status,
        target_status=target_status,
    )
    return result


def validate_component_parent_assignment(
    *,
    component_id,
    proposed_parent_id,
    mpa_id,
) -> ValidationResult:
    result = ValidationResult()
    if proposed_parent_id is None:
        return result
    if component_id is not None and str(component_id) == str(proposed_parent_id):
        result.add_error(
            "component_self_parent",
            "A component cannot be its own parent.",
            component_id=str(component_id),
        )
        return result

    parent = MpaSpatialComponent.objects.filter(
        spatial_component_id=proposed_parent_id
    ).only("spatial_component_id", "mpa_id", "status").first()
    if parent is None:
        result.add_error(
            "parent_component_missing",
            "Proposed parent component does not exist.",
            parent_component_id=str(proposed_parent_id),
        )
        return result
    if parent.mpa_id != mpa_id:
        result.add_error(
            "parent_mpa_mismatch",
            "Parent and child components must belong to the same MPA.",
            component_mpa_id=str(mpa_id),
            parent_mpa_id=str(parent.mpa_id),
        )
    if parent.status != "active":
        result.add_error(
            "parent_component_inactive",
            "An active component cannot be assigned to an inactive parent.",
            parent_component_id=str(proposed_parent_id),
        )
    if component_id is None:
        return result

    component_mpa_id = MpaSpatialComponent.objects.filter(
        spatial_component_id=component_id
    ).values_list("mpa_id", flat=True).first()
    if component_mpa_id is None:
        result.add_error(
            "component_missing",
            "Component does not exist.",
            component_id=str(component_id),
        )
        return result
    if component_mpa_id != mpa_id:
        result.add_error(
            "component_mpa_mismatch",
            "Component must belong to the specified MPA.",
            component_mpa_id=str(component_mpa_id),
            mpa_id=str(mpa_id),
        )

    sql = """
        WITH RECURSIVE ancestors(spatial_component_id, parent_component_id) AS (
            SELECT spatial_component_id, parent_component_id
            FROM mpa_spatial_components
            WHERE spatial_component_id = %s
          UNION
            SELECT parent.spatial_component_id, parent.parent_component_id
            FROM mpa_spatial_components AS parent
            JOIN ancestors AS child
              ON parent.spatial_component_id = child.parent_component_id
        )
        SELECT EXISTS (
            SELECT 1 FROM ancestors WHERE spatial_component_id = %s
        )
    """
    try:
        with connection.cursor() as cursor:
            cursor.execute(sql, [proposed_parent_id, component_id])
            creates_cycle = cursor.fetchone()[0]
    except DatabaseError as exc:
        error = _result_error(
            "hierarchy_validation_failed",
            "Database could not validate the proposed component hierarchy.",
        )
        raise LifecycleValidationError(error) from exc
    if creates_cycle:
        result.add_error(
            "component_hierarchy_cycle",
            "The proposed parent assignment would create a component hierarchy cycle.",
            component_id=str(component_id),
            parent_component_id=str(proposed_parent_id),
        )
    return result


def validate_boundary_transition(
    current_status,
    target_status,
    *,
    approved=False,
    actor_role_code=None,
) -> ValidationResult:
    result = ValidationResult()
    if current_status not in _BOUNDARY_STATES:
        result.add_error(
            "boundary_status_invalid",
            "Current boundary lifecycle status is not supported.",
            current_status=current_status,
        )
        return result
    if target_status not in _BOUNDARY_STATES:
        result.add_error(
            "boundary_status_invalid",
            "Requested boundary lifecycle status is not supported.",
            target_status=target_status,
        )
        return result
    if target_status == current_status:
        return result
    if target_status not in _BOUNDARY_TRANSITIONS[current_status]:
        result.add_error(
            "boundary_transition_not_allowed",
            f"Boundary transition {current_status} → {target_status} is not allowed.",
            current_status=current_status,
            target_status=target_status,
        )
        return result
    if current_status == "pending" and target_status == "current" and not approved:
        result.add_error(
            "boundary_transition_requires_approval",
            "Promoting a pending boundary requires an approved workflow.",
            target_status=target_status,
        )
    if (
        target_status in {"current", "historical", "rejected"}
        and actor_role_code != "admin"
    ):
        result.add_error(
            "boundary_transition_requires_admin",
            "Only an Admin may publish, historicalize, or reject a boundary version.",
            target_status=target_status,
        )
    return result


def validate_boundary_verification(
    boundary,
    target_verification_status,
    *,
    reviewer_id=None,
    reviewed_at=None,
    actor_role_code=None,
) -> ValidationResult:
    result = ValidationResult()
    if target_verification_status is None:
        return result
    if target_verification_status not in _VERIFICATION_STATES:
        result.add_error(
            "verification_status_invalid",
            "Requested boundary verification status is not supported.",
            verification_status=target_verification_status,
        )
        return result
    current_status = getattr(boundary, "verification_status", None)
    if current_status == target_verification_status:
        return result
    if target_verification_status not in _VERIFICATION_TRANSITIONS.get(
        current_status, set()
    ):
        result.add_error(
            "verification_transition_not_allowed",
            "Boundary verification transition is not allowed.",
            current_status=current_status,
            target_status=target_verification_status,
        )
        return result

    if actor_role_code not in {"admin", "staff"}:
        result.add_error(
            "verification_actor_invalid",
            "Only an Admin or Staff member may change boundary verification state.",
        )
    if target_verification_status in {"reviewed", "verified", "rejected"}:
        if reviewer_id is None:
            result.add_error(
                "reviewer_required",
                "A reviewer is required for a boundary verification decision.",
            )
        if reviewed_at is None:
            result.add_error(
                "review_timestamp_required",
                "A review timestamp is required for a boundary verification decision.",
            )
    if target_verification_status == "verified":
        if actor_role_code != "admin":
            result.add_error(
                "verification_requires_admin",
                "Only an Admin may perform final boundary verification.",
            )
        geometry_result = validate_boundary_geometry(boundary.geometry)
        result.errors.extend(geometry_result.errors)
    if target_verification_status == "rejected" and actor_role_code != "admin":
        result.add_error(
            "verification_requires_admin",
            "Only an Admin may reject a boundary verification.",
        )
    if current_status not in _VERIFICATION_STATES | {None}:
        result.add_error(
            "verification_status_invalid",
            "Current boundary verification status is not supported.",
            current_status=current_status,
        )
    return result


def validate_boundary_promotion_candidate(
    proposed_boundary,
    *,
    component=None,
) -> ValidationResult:
    result = ValidationResult()
    if proposed_boundary.status != "pending":
        result.add_error(
            "boundary_not_pending",
            "Only a pending boundary version may be considered for promotion.",
            boundary_version_id=str(proposed_boundary.boundary_version_id),
        )
        return result
    if component is not None:
        if proposed_boundary.spatial_component_id != component.spatial_component_id:
            result.add_error(
                "boundary_component_mismatch",
                "Proposed boundary version does not belong to the supplied component.",
                boundary_component_id=str(proposed_boundary.spatial_component_id),
                component_id=str(component.spatial_component_id),
            )
            return result
        from .spatial import validate_boundary_revision

        validation = validate_boundary_revision(component, proposed_boundary.geometry)
        result.errors.extend(validation.errors)
        result.warnings.extend(validation.warnings)
        result.metrics.update(validation.metrics)
    else:
        result.errors.extend(
            validate_boundary_geometry(proposed_boundary.geometry).errors
        )
    if proposed_boundary.spatial_component_id:
        current_versions = MpaComponentBoundaryVersion.objects.filter(
            spatial_component_id=proposed_boundary.spatial_component_id,
            status="current",
        ).values_list("boundary_version_id", flat=True)
        current_version_ids = list(current_versions)
        result.metrics["current_boundary_version_ids"] = [
            str(version_id) for version_id in current_version_ids
        ]
        if len(current_version_ids) > 1:
            result.add_error(
                "multiple_current_boundaries",
                "Component has multiple current boundary versions.",
                component_id=str(proposed_boundary.spatial_component_id),
                boundary_version_ids=[str(value) for value in current_version_ids],
            )
        competing = MpaComponentBoundaryVersion.objects.filter(
            spatial_component_id=proposed_boundary.spatial_component_id,
            status="pending",
        ).exclude(pk=proposed_boundary.boundary_version_id).exists()
        if competing:
            result.add_error(
                "competing_pending_boundary",
                "Another pending boundary version exists for this component.",
                component_id=str(proposed_boundary.spatial_component_id),
            )
    return result
