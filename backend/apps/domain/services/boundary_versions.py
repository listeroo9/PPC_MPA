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
from apps.domain.services.errors import DomainValidationError
from apps.domain.services.lifecycle import validate_boundary_transition
from apps.domain.services.spatial import validate_boundary_revision


class BoundaryVersionConflict(Exception):
    pass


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
            "Boundary drafts require an active component under an active MPA."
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


def _record_boundary_audit(*, actor, component, version, action, fields):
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
        metadata={"changed_fields": fields},
        created_at=timezone.now(),
    )


def create_boundary_draft(
    *,
    component_id,
    actor,
    geometry,
    source_ordinance_id=None,
    effective_date=None,
    declared_area_ha=None,
):
    geometry = _geometry_from_geojson(geometry)
    try:
        with transaction.atomic():
            component, _ = _locked_active_component(component_id)
            if component is None:
                return None
            ordinance = _resolve_source_ordinance(component, source_ordinance_id)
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
            )
            _record_boundary_audit(
                actor=actor,
                component=component,
                version=version,
                action="boundary_draft_created",
                fields={
                    "geometry": "updated",
                    "source_ordinance_id": str(ordinance.pk) if ordinance else None,
                    "effective_date": effective_date.isoformat() if effective_date else None,
                    "declared_area_ha": str(declared_area_ha) if declared_area_ha is not None else None,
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
            _validate_revision(
                component,
                version.geometry,
                version.source_ordinance,
            )
            version.updated_at = timezone.now()
            version.save(
                update_fields=[
                    "geometry",
                    "source_ordinance",
                    "effective_date",
                    "declared_area_ha",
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
