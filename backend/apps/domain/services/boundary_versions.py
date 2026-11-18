import json
import uuid

from django.contrib.gis.geos import GEOSGeometry, MultiPolygon, Polygon
from django.contrib.gis.geos.error import GEOSException
from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.core.public_cache import (
    PUBLIC_MPA_CACHE_KEY,
    invalidate_public_cache_on_commit,
)
from apps.core.request_limits import validate_boundary_geojson
from apps.domain.models import (
    AuditLog,
    Mpa,
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    Ordinance,
    User,
)
from apps.domain.services.approvals import submit_approval_request
from apps.domain.services.errors import DomainValidationError, ValidationResult
from apps.domain.services.lifecycle import validate_boundary_transition
from apps.domain.services.spatial import (
    validate_boundary_geometry,
    validate_boundary_revision,
    validate_child_containment,
)


class BoundaryVersionConflict(Exception):
    pass


class BoundaryApplicationPermissionError(Exception):
    pass


class BoundaryDraftPermissionError(DomainValidationError):
    domain_code = "boundary_draft_permission_denied"


def _ensure_draft_editor(version, actor):
    """Allow only the draft's creator or an active Admin to edit or submit it.

    A draft without a recorded creator (legacy rows, or a creator whose
    account was removed) is Admin-only. The actor's role and status are read
    from the database under lock rather than trusted from the request.
    """
    actor_id = getattr(actor, "pk", None)
    current = None
    if actor_id is not None:
        current = (
            User.objects.select_for_update(of=("self",))
            .select_related("role")
            .filter(pk=actor_id)
            .first()
        )
    if current is not None and current.status == "active":
        role_code = current.role.role_code
        if role_code == "admin":
            return
        if (
            role_code == "staff"
            and version.created_by_id is not None
            and version.created_by_id == current.pk
        ):
            return
    result = ValidationResult()
    result.add_error(
        "boundary_draft_permission_denied",
        "Only the draft's creator or an Admin may edit or submit this boundary draft.",
        boundary_version_id=str(version.boundary_version_id),
    )
    raise BoundaryDraftPermissionError(result)


def _geometry_from_geojson(value):
    validate_boundary_geojson(value)
    try:
        geometry = GEOSGeometry(json.dumps(value), srid=4326)
    except (GEOSException, TypeError, ValueError) as exc:
        raise ValueError("Geometry must be valid GeoJSON.") from exc
    if isinstance(geometry, Polygon):
        geometry = MultiPolygon(geometry, srid=4326)
    if not isinstance(geometry, MultiPolygon):
        raise ValueError("Geometry must be a Polygon or MultiPolygon.")
    geometry.srid = 4326
    return geometry


def _locked_active_component(component_id):
    component = (
        MpaSpatialComponent.objects.select_for_update()
        .filter(pk=component_id)
        .first()
    )
    if component is None:
        return None, None
    mpa = Mpa.objects.select_for_update().filter(pk=component.mpa_id).first()
    if (
        component.status != "active"
        or mpa is None
        or mpa.status != "active"
        or mpa.archived_at is not None
        or mpa.deleted_at is not None
    ):
        raise BoundaryVersionConflict(
            "Boundary changes require an active component under an active MPA."
        )
    return component, mpa


def _resolve_source_ordinance(component, ordinance_id):
    if ordinance_id is None:
        return None
    ordinance = Ordinance.objects.filter(pk=ordinance_id).first()
    if ordinance is None:
        raise BoundaryVersionConflict("The source ordinance does not exist.")
    return ordinance


def _validate_revision(component, geometry, ordinance):
    validate_boundary_revision(
        component,
        geometry,
        revision_ordinance=ordinance,
    ).raise_if_invalid()


def _record_boundary_audit(
    *, actor, component, version, action, fields, metadata=None
):
    audit_metadata = {"changed_fields": fields}
    if metadata:
        audit_metadata.update(metadata)
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action=action,
        entity_type="boundary_version",
        entity_id=version.boundary_version_id,
        mpa_id=component.mpa_id,
        status="Success",
        module="MPA Spatial",
        target_label=f"{component.name} boundary",
        details=f"{action.replace('_', ' ').capitalize()}: {component.name} boundary.",
        metadata=audit_metadata,
        created_at=timezone.now(),
    )


def create_boundary_draft(
    *,
    component_id,
    actor,
    geometry=None,
    source_ordinance_id=None,
    effective_date=None,
    declared_area_ha=None,
    coordinate_source=None,
    parent_geometry=None,
):
    if geometry is not None:
        geometry = _geometry_from_geojson(geometry)
    try:
        with transaction.atomic():
            component, _ = _locked_active_component(component_id)
            if component is None:
                return None
            ordinance = _resolve_source_ordinance(component, source_ordinance_id)
            if ordinance is not None:
                from apps.domain.services.scope import validate_component_ordinance_context

                validate_component_ordinance_context(
                    component, ordinance
                ).raise_if_invalid()
            if geometry is not None and parent_geometry is not None:
                validate_boundary_geometry(geometry).raise_if_invalid()
                validate_child_containment(
                    geometry, parent_geometry
                ).raise_if_invalid()
            elif geometry is not None:
                _validate_revision(component, geometry, ordinance)
            now = timezone.now()
            version = MpaComponentBoundaryVersion.objects.create(
                boundary_version_id=uuid.uuid4(),
                spatial_component=component,
                geometry=geometry,
                status="draft",
                verification_status=None,
                created_by=actor,
                created_at=now,
                updated_at=now,
                source_ordinance=ordinance,
                effective_date=effective_date,
                declared_area_ha=declared_area_ha,
                coordinate_source=coordinate_source,
            )
            _record_boundary_audit(
                actor=actor,
                component=component,
                version=version,
                action="boundary_draft_created",
                fields={
                    "geometry": "updated" if geometry is not None else None,
                    "source_ordinance_id": str(ordinance.pk) if ordinance else None,
                    "effective_date": effective_date.isoformat() if effective_date else None,
                    "declared_area_ha": str(declared_area_ha) if declared_area_ha is not None else None,
                    "coordinate_source": coordinate_source is not None,
                },
            )
            invalidate_public_cache_on_commit(PUBLIC_MPA_CACHE_KEY)
            return version
    except IntegrityError as exc:
        raise BoundaryVersionConflict(
            "The boundary draft could not be saved because its target changed."
        ) from exc


def update_boundary_draft(
    *,
    boundary_version_id,
    actor,
    geometry=None,
    source_ordinance_id=None,
    effective_date=None,
    declared_area_ha=None,
    coordinate_source=None,
    fields_present,
):
    try:
        with transaction.atomic():
            version_hint = MpaComponentBoundaryVersion.objects.filter(
                pk=boundary_version_id
            ).values("spatial_component_id").first()
            if version_hint is None:
                return None
            component, _ = _locked_active_component(
                version_hint["spatial_component_id"]
            )
            if component is None:
                return None
            version = (
                MpaComponentBoundaryVersion.objects.select_for_update()
                .filter(
                    pk=boundary_version_id,
                    spatial_component_id=component.spatial_component_id,
                )
                .first()
            )
            if version is None:
                return None
            _ensure_draft_editor(version, actor)
            if version.status != "draft":
                raise BoundaryVersionConflict(
                    "Only an editable draft boundary version can be updated."
                )
            if geometry is not None:
                version.geometry = _geometry_from_geojson(geometry)
            if "source_ordinance_id" in fields_present:
                version.source_ordinance = _resolve_source_ordinance(
                    component, source_ordinance_id
                )
            if "effective_date" in fields_present:
                version.effective_date = effective_date
            if "declared_area_ha" in fields_present:
                version.declared_area_ha = declared_area_ha
            if "coordinate_source" in fields_present:
                version.coordinate_source = coordinate_source
            if version.geometry is not None:
                _validate_revision(component, version.geometry, version.source_ordinance)
            elif version.source_ordinance is not None:
                from apps.domain.services.scope import validate_component_ordinance_context

                validate_component_ordinance_context(
                    component, version.source_ordinance
                ).raise_if_invalid()
            version.updated_at = timezone.now()
            version.save(
                update_fields=[
                    "geometry",
                    "source_ordinance",
                    "effective_date",
                    "declared_area_ha",
                    "coordinate_source",
                    "updated_at",
                ]
            )
            _record_boundary_audit(
                actor=actor,
                component=component,
                version=version,
                action="boundary_draft_updated",
                fields={
                    field: (
                        "updated"
                        if field == "geometry"
                        else str(getattr(version, field))
                        if getattr(version, field) is not None
                        else None
                    )
                    for field in fields_present
                },
            )
            return version
    except IntegrityError as exc:
        raise BoundaryVersionConflict(
            "The boundary draft could not be updated because its target changed."
        ) from exc


def submit_boundary_draft(*, boundary_version_id, requester):
    try:
        with transaction.atomic():
            requester_id = getattr(requester, "pk", None)
            if requester_id is not None:
                User.objects.select_for_update().filter(pk=requester_id).first()
            version_hint = MpaComponentBoundaryVersion.objects.filter(
                pk=boundary_version_id
            ).values("spatial_component_id").first()
            if version_hint is None:
                return None, None
            component, _ = _locked_active_component(
                version_hint["spatial_component_id"]
            )
            if component is None:
                return None, None
            version = (
                MpaComponentBoundaryVersion.objects.select_for_update()
                .filter(
                    pk=boundary_version_id,
                    spatial_component_id=component.spatial_component_id,
                )
                .first()
            )
            if version is None:
                return None, None
            _ensure_draft_editor(version, requester)
            if version.status != "draft":
                raise BoundaryVersionConflict(
                    "Only an editable draft boundary version can be submitted."
                )
            competing = MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=component.spatial_component_id,
                status="pending",
            ).exists()
            if competing:
                raise BoundaryVersionConflict(
                    "A pending boundary request already exists for this component."
                )
            validate_boundary_transition(
                "draft",
                "pending",
                actor_role_code=getattr(requester, "role_code", "staff"),
            ).raise_if_invalid()
            _validate_revision(
                component,
                version.geometry,
                version.source_ordinance,
            )
            version.status = "pending"
            version.updated_at = timezone.now()
            version.save(update_fields=["status", "updated_at"])
            request = submit_approval_request(
                requester=requester,
                request_type="mpa_boundary",
                action="update",
                target_mpa_id=component.mpa_id,
                target_spatial_component_id=component.spatial_component_id,
                target_boundary_version_id=version.boundary_version_id,
            )
            _record_boundary_audit(
                actor=requester,
                component=component,
                version=version,
                action="boundary_draft_submitted",
                fields={"approval_request_id": str(request.approval_request_id)},
            )
            return version, request
    except IntegrityError as exc:
        raise BoundaryVersionConflict(
            "The boundary request could not be submitted because another request was created."
        ) from exc
    except DomainValidationError:
        raise


def apply_boundary_as_admin(
    *,
    actor,
    component_id=None,
    boundary_version_id=None,
    geometry=None,
    source_ordinance_id=None,
    effective_date=None,
    declared_area_ha=None,
    coordinate_source=None,
    fields_present=None,
):
    if (component_id is None) == (boundary_version_id is None):
        raise ValueError("Provide either a component ID or a draft boundary version ID.")
    if geometry is not None:
        geometry = _geometry_from_geojson(geometry)

    try:
        with transaction.atomic():
            actor_id = getattr(actor, "pk", None)
            current_actor = (
                User.objects.select_for_update()
                .select_related("role")
                .filter(pk=actor_id)
                .first()
            )
            if (
                current_actor is None
                or current_actor.status != "active"
                or current_actor.role.role_code != "admin"
            ):
                raise BoundaryApplicationPermissionError(
                    "Only an active Admin may apply a boundary directly."
                )

            if boundary_version_id is not None:
                version_hint = MpaComponentBoundaryVersion.objects.filter(
                    pk=boundary_version_id
                ).values("spatial_component_id").first()
                if version_hint is None:
                    return None
                component_id = version_hint["spatial_component_id"]

            component, mpa = _locked_active_component(component_id)
            if component is None:
                return None

            list(
                MpaSpatialComponent.objects.select_for_update()
                .filter(parent_component_id=component_id, status="active")
                .order_by("spatial_component_id")
            )
            if component.parent_component_id:
                parent = (
                    MpaSpatialComponent.objects.select_for_update()
                    .filter(pk=component.parent_component_id)
                    .first()
                )
                if parent is not None:
                    list(
                        MpaComponentBoundaryVersion.objects.select_for_update()
                        .filter(
                            spatial_component_id=parent.spatial_component_id,
                            status="current",
                        )
                        .order_by("boundary_version_id")
                    )

            current_versions = list(
                MpaComponentBoundaryVersion.objects.select_for_update()
                .filter(spatial_component_id=component_id, status="current")
                .order_by("boundary_version_id")
            )
            if len(current_versions) > 1:
                raise BoundaryVersionConflict(
                    "The component has multiple current boundary versions."
                )
            if MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=component_id,
                status="pending",
            ).exists():
                raise BoundaryVersionConflict(
                    "A pending boundary request exists for this component. "
                    "Resolve it through Admin Approvals before applying another boundary."
                )

            if boundary_version_id is None:
                if geometry is None:
                    raise ValueError("Boundary geometry is required to apply a boundary.")
                ordinance = _resolve_source_ordinance(component, source_ordinance_id)
                if ordinance is not None:
                    from apps.domain.services.scope import validate_component_ordinance_context

                    validate_component_ordinance_context(
                        component, ordinance
                    ).raise_if_invalid()
                _validate_revision(component, geometry, ordinance)
                version = None
                version_fields = {
                    "geometry": "updated",
                    "source_ordinance_id": str(ordinance.pk) if ordinance else None,
                    "effective_date": effective_date.isoformat() if effective_date else None,
                    "declared_area_ha": str(declared_area_ha) if declared_area_ha is not None else None,
                    "coordinate_source": coordinate_source is not None,
                }
            else:
                version = (
                    MpaComponentBoundaryVersion.objects.select_for_update()
                    .filter(
                        pk=boundary_version_id,
                        spatial_component_id=component_id,
                    )
                    .first()
                )
                if version is None:
                    return None
                if version.status != "draft":
                    raise BoundaryVersionConflict(
                        "Only an editable draft boundary can be applied directly."
                    )
                fields_present = fields_present or set()
                if geometry is not None:
                    version.geometry = geometry
                if "source_ordinance_id" in fields_present:
                    version.source_ordinance = _resolve_source_ordinance(
                        component, source_ordinance_id
                    )
                if "effective_date" in fields_present:
                    version.effective_date = effective_date
                if "declared_area_ha" in fields_present:
                    version.declared_area_ha = declared_area_ha
                if "coordinate_source" in fields_present:
                    version.coordinate_source = coordinate_source
                ordinance = version.source_ordinance
                if ordinance is not None:
                    from apps.domain.services.scope import validate_component_ordinance_context

                    validate_component_ordinance_context(
                        component, ordinance
                    ).raise_if_invalid()
                _validate_revision(component, version.geometry, ordinance)
                version_fields = {
                    field: (
                        "updated"
                        if field == "geometry"
                        else str(getattr(version, field))
                        if getattr(version, field) is not None
                        else None
                    )
                    for field in fields_present
                }

            validate_boundary_transition(
                "draft",
                "current",
                actor_role_code="admin",
            ).raise_if_invalid()

            now = timezone.now()
            previous_version = current_versions[0] if current_versions else None
            for current in current_versions:
                current.status = "historical"
                current.updated_at = now
                current.save(update_fields=("status", "updated_at"))

            if version is None:
                version = MpaComponentBoundaryVersion.objects.create(
                    boundary_version_id=uuid.uuid4(),
                    spatial_component=component,
                    geometry=geometry,
                    status="current",
                    verification_status="verified",
                    verified_by=current_actor,
                    verified_at=now,
                    created_by=current_actor,
                    created_at=now,
                    updated_at=now,
                    source_ordinance=ordinance,
                    effective_date=effective_date,
                    declared_area_ha=declared_area_ha,
                    coordinate_source=coordinate_source,
                )
            else:
                version.status = "current"
                version.verification_status = "verified"
                version.verified_by = current_actor
                version.verified_at = now
                version.updated_at = now
                version.save(
                    update_fields=(
                        "geometry",
                        "source_ordinance",
                        "effective_date",
                        "declared_area_ha",
                        "coordinate_source",
                        "status",
                        "verification_status",
                        "verified_by",
                        "verified_at",
                        "updated_at",
                    )
                )

            _record_boundary_audit(
                actor=current_actor,
                component=component,
                version=version,
                action="boundary_applied_by_admin",
                fields=version_fields,
                metadata={
                    "mpa_id": str(mpa.mpa_id),
                    "component_id": str(component.spatial_component_id),
                    "boundary_version_id": str(version.boundary_version_id),
                    "applied_at": now.isoformat(),
                    "previous_current_boundary_version_id": (
                        str(previous_version.boundary_version_id)
                        if previous_version
                        else None
                    ),
                },
            )
            invalidate_public_cache_on_commit(PUBLIC_MPA_CACHE_KEY)
            return version
    except IntegrityError as exc:
        raise BoundaryVersionConflict(
            "The boundary could not be applied because its target changed."
        ) from exc
