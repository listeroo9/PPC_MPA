import uuid

from django.db import transaction
from django.utils import timezone

from apps.core.public_cache import (
    PUBLIC_MPA_CACHE_KEY,
    invalidate_public_cache_on_commit,
)
from apps.domain.models import (
    AuditLog,
    Mpa,
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    Ordinance,
    OrdinanceMpa,
)
from apps.domain.services.errors import (
    LifecycleValidationError,
    SpatialValidationError,
    ValidationResult,
)
from apps.domain.services.lifecycle import validate_component_parent_assignment
from apps.domain.services.spatial import validate_child_containment

SUPPORTED_COMPONENT_TYPES = frozenset({
    "reserve",
    "sanctuary",
    "fish-sanctuary",
    "zone",
    "reef",
    "island",
    "buffer",
})

WRITABLE_COMPONENT_FIELDS = frozenset({
    "name",
    "component_type",
    "parent_component_id",
    "display_order",
    "zone_name",
    "site_name",
    "boundary_description",
})


class ComponentMetadataConflict(Exception):
    pass


def _validate_component_metadata(values, *, current_component=None):
    result = ValidationResult()
    unsupported_fields = sorted(set(values) - WRITABLE_COMPONENT_FIELDS)
    if unsupported_fields:
        result.add_error(
            "component_metadata_fields_unsupported",
            "Only spatial component metadata fields can be changed.",
            unsupported_fields=unsupported_fields,
        )

    name = values.get("name", getattr(current_component, "name", None))
    if not isinstance(name, str) or not name.strip():
        result.add_error(
            "component_name_required",
            "Component name is required.",
            field="name",
        )
    elif len(name) > 255:
        result.add_error(
            "component_name_too_long",
            "Component name must be 255 characters or fewer.",
            field="name",
        )

    component_type = values.get(
        "component_type", getattr(current_component, "component_type", None)
    )
    current_type = getattr(current_component, "component_type", None)
    if not isinstance(component_type, str) or not component_type.strip():
        result.add_error(
            "component_type_required",
            "Component type is required.",
            field="component_type",
        )
    elif len(component_type) > 100:
        result.add_error(
            "component_type_too_long",
            "Component type must be 100 characters or fewer.",
            field="component_type",
        )
    elif component_type not in SUPPORTED_COMPONENT_TYPES and component_type != current_type:
        result.add_error(
            "component_type_unsupported",
            "Choose a supported spatial component type.",
            field="component_type",
            supported_values=sorted(SUPPORTED_COMPONENT_TYPES),
        )

    display_order = values.get(
        "display_order", getattr(current_component, "display_order", None)
    )
    if isinstance(display_order, bool) or not isinstance(display_order, int):
        result.add_error(
            "component_display_order_invalid",
            "Display order must be a non-negative integer.",
            field="display_order",
        )
    elif display_order < 0 or display_order > 2_147_483_647:
        result.add_error(
            "component_display_order_invalid",
            "Display order must be between 0 and 2147483647.",
            field="display_order",
        )

    return result


def _validate_parent(*, component_id, parent_component_id, mpa_id):
    if parent_component_id is None:
        return
    result = validate_component_parent_assignment(
        component_id=component_id,
        proposed_parent_id=parent_component_id,
        mpa_id=mpa_id,
    )
    result.raise_if_invalid(LifecycleValidationError)


def _same_id(left, right):
    if left is None or right is None:
        return left is None and right is None
    return str(left) == str(right)


def validate_parent_change_containment(component, new_parent_id) -> ValidationResult:
    """Check a re-parented component against its new parent's boundary.

    Applies only when both the component and the new parent have a current
    boundary; otherwise the boundary workflows enforce containment when the
    missing geometry is published. The current-version rows are locked so a
    concurrent boundary promotion cannot slip between check and commit.
    Geometry and boundary versions are only read, never changed.
    """
    result = ValidationResult()
    if new_parent_id is None:
        return result
    rows = list(
        MpaComponentBoundaryVersion.objects.select_for_update()
        .filter(
            spatial_component_id__in=(component.spatial_component_id, new_parent_id),
            status="current",
        )
        .order_by("spatial_component_id", "boundary_version_id")
    )
    child_geometry = next(
        (
            row.geometry
            for row in rows
            if _same_id(row.spatial_component_id, component.spatial_component_id)
        ),
        None,
    )
    parent_geometry = next(
        (row.geometry for row in rows if _same_id(row.spatial_component_id, new_parent_id)),
        None,
    )
    if child_geometry is None or parent_geometry is None:
        return result
    containment = validate_child_containment(child_geometry, parent_geometry)
    result.errors.extend(containment.errors)
    result.warnings.extend(containment.warnings)
    result.metrics.update(containment.metrics)
    return result


def _record_component_audit(*, actor, mpa, component, action, values):
    metadata = {}
    for field, value in values.items():
        metadata[field] = (
            str(value) if field == "parent_component_id" and value is not None else value
        )
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action=action,
        entity_type="spatial_component",
        entity_id=component.spatial_component_id,
        mpa=mpa,
        status="Success",
        module="MPA Spatial",
        target_label=component.name,
        details=f"{action.replace('_', ' ').capitalize()}: {component.name}.",
        metadata={"changed_fields": metadata},
        created_at=timezone.now(),
    )


def _get_active_mpa_for_update(mpa_id):
    mpa = Mpa.objects.select_for_update().filter(
        mpa_id=mpa_id,
        deleted_at__isnull=True,
    ).first()
    if mpa is None:
        return None
    if mpa.status != "active" or mpa.archived_at is not None:
        raise ComponentMetadataConflict(
            "Components can only be changed for an active MPA."
        )
    return mpa


@transaction.atomic
def create_spatial_component(
    *, mpa_id, actor, establishing_ordinance_id=None, **values
):
    _validate_component_metadata(values).raise_if_invalid()
    parent_component_id = values.get("parent_component_id")
    if parent_component_id is not None:
        proposed_parent = MpaSpatialComponent.objects.filter(
            spatial_component_id=parent_component_id
        ).only("mpa_id").first()
        if proposed_parent is not None and proposed_parent.mpa_id == mpa_id:
            MpaSpatialComponent.objects.select_for_update().filter(
                spatial_component_id=parent_component_id
            ).first()
    mpa = _get_active_mpa_for_update(mpa_id)
    if mpa is None:
        return None
    establishing_ordinance = None
    if establishing_ordinance_id is not None:
        establishing_ordinance = Ordinance.objects.filter(
            ordinance_id=establishing_ordinance_id,
            deleted_at__isnull=True,
        ).first()
        if establishing_ordinance is None or not OrdinanceMpa.objects.filter(
            ordinance_id=establishing_ordinance_id,
            mpa_id=mpa.mpa_id,
        ).exists():
            result = ValidationResult()
            result.add_error(
                "component_establishing_ordinance_unlinked",
                "The establishing Ordinance must be linked to this MPA.",
                field="establishing_ordinance_id",
            )
            result.raise_if_invalid(LifecycleValidationError)

    _validate_parent(
        component_id=None,
        parent_component_id=parent_component_id,
        mpa_id=mpa.mpa_id,
    )

    now = timezone.now()
    component = MpaSpatialComponent.objects.create(
        spatial_component_id=uuid.uuid4(),
        mpa=mpa,
        source_ordinance=establishing_ordinance,
        parent_component_id=parent_component_id,
        name=values["name"],
        component_type=values["component_type"],
        zone_name=values.get("zone_name"),
        site_name=values.get("site_name"),
        boundary_description=values.get("boundary_description"),
        geometry_status="candidate",
        verification_status="unreviewed",
        display_order=values["display_order"],
        status="active",
        retired_at=None,
        retired_by=None,
        retirement_reason=None,
        created_at=now,
        updated_at=now,
    )
    _record_component_audit(
        actor=actor,
        mpa=mpa,
        component=component,
        action="spatial_component_created",
        values={
            **values,
            **(
                {"source_ordinance_id": str(establishing_ordinance.pk)}
                if establishing_ordinance is not None
                else {}
            ),
        },
    )
    invalidate_public_cache_on_commit(PUBLIC_MPA_CACHE_KEY)
    return component


@transaction.atomic
def update_spatial_component(*, component_id, actor, **values):
    if not values:
        result = ValidationResult()
        result.add_error(
            "component_update_empty",
            "Provide at least one metadata field to update.",
        )
        result.raise_if_invalid()

    component = MpaSpatialComponent.objects.select_for_update().filter(
        spatial_component_id=component_id
    ).first()
    if component is None:
        return None

    mpa = _get_active_mpa_for_update(component.mpa_id)
    if mpa is None:
        return None
    if component.status != "active" or component.retired_at is not None:
        raise ComponentMetadataConflict(
            "Retired component metadata is read-only. Use the lifecycle workflow for reactivation."
        )

    _validate_component_metadata(values, current_component=component).raise_if_invalid()
    if "parent_component_id" in values:
        _validate_parent(
            component_id=component.spatial_component_id,
            parent_component_id=values["parent_component_id"],
            mpa_id=component.mpa_id,
        )
        if not _same_id(values["parent_component_id"], component.parent_component_id):
            validate_parent_change_containment(
                component, values["parent_component_id"]
            ).raise_if_invalid(SpatialValidationError)

    for field, value in values.items():
        if field in WRITABLE_COMPONENT_FIELDS:
            setattr(component, field, value)
    component.updated_at = timezone.now()
    update_fields = [
        "parent_component" if field == "parent_component_id" else field
        for field in values
    ]
    component.save(update_fields=[*update_fields, "updated_at"])
    _record_component_audit(
        actor=actor,
        mpa=mpa,
        component=component,
        action="spatial_component_metadata_updated",
        values=values,
    )
    invalidate_public_cache_on_commit(PUBLIC_MPA_CACHE_KEY)
    return component
