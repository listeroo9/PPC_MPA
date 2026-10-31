from apps.domain.models import Mpa, MpaComponentBoundaryVersion, MpaSpatialComponent, Ordinance


def _date(value):
    return value.isoformat() if value is not None else None


def mpa_snapshot(mpa):
    return {
        "mpa_id": str(mpa.mpa_id),
        "name": mpa.name,
        "mpa_type": mpa.mpa_type,
        "barangay": mpa.barangay,
        "location_description": mpa.location_description,
        "status": mpa.status,
        "date_established": _date(mpa.date_established),
        "archived_at": _date(mpa.archived_at),
        "archived_by": str(mpa.archived_by_id) if mpa.archived_by_id else None,
        "archive_reason": mpa.archive_reason,
    }


def component_snapshot(component):
    return {
        "spatial_component_id": str(component.spatial_component_id),
        "mpa_id": str(component.mpa_id),
        "parent_component_id": (
            str(component.parent_component_id)
            if component.parent_component_id
            else None
        ),
        "name": component.name,
        "component_type": component.component_type,
        "zone_name": component.zone_name,
        "site_name": component.site_name,
        "boundary_description": component.boundary_description,
        "display_order": component.display_order,
        "status": component.status,
        "retired_at": _date(component.retired_at),
        "retired_by": str(component.retired_by_id) if component.retired_by_id else None,
        "retirement_reason": component.retirement_reason,
    }


def boundary_snapshot(boundary):
    return {
        "boundary_version_id": str(boundary.boundary_version_id),
        "spatial_component_id": str(boundary.spatial_component_id),
        "status": boundary.status,
        "verification_status": boundary.verification_status,
        "verified_by": str(boundary.verified_by_id) if boundary.verified_by_id else None,
        "verified_at": _date(boundary.verified_at),
        "verification_note": boundary.verification_note,
        "source_checked": boundary.source_checked,
        "source_ordinance_id": (
            str(boundary.source_ordinance_id) if boundary.source_ordinance_id else None
        ),
        "effective_date": _date(boundary.effective_date),
        "declared_area_ha": (
            str(boundary.declared_area_ha)
            if boundary.declared_area_ha is not None
            else None
        ),
        "geometry_srid": boundary.geometry.srid if boundary.geometry else None,
        "geometry_type": boundary.geometry.geom_type if boundary.geometry else None,
    }


def ordinance_snapshot(ordinance):
    return {
        "ordinance_id": str(ordinance.ordinance_id),
        "ordinance_number": ordinance.ordinance_number,
        "title": ordinance.title,
        "issuing_body": ordinance.issuing_body,
        "legal_status": ordinance.legal_status,
        "lifecycle_status": ordinance.lifecycle_status,
        "retired_at": _date(ordinance.retired_at),
        "retired_by": str(ordinance.retired_by_id) if ordinance.retired_by_id else None,
        "retirement_reason": ordinance.retirement_reason,
    }


def target_snapshot(request):
    if request.request_type == "mpa":
        target = Mpa.objects.get(pk=request.target_mpa_id)
        return mpa_snapshot(target)
    if request.request_type == "mpa_component":
        target = MpaSpatialComponent.objects.get(
            pk=request.target_spatial_component_id
        )
        return component_snapshot(target)
    if request.request_type == "mpa_boundary":
        target = MpaComponentBoundaryVersion.objects.get(
            pk=request.target_boundary_version_id
        )
        return boundary_snapshot(target)
    if request.request_type == "ordinance":
        target = Ordinance.objects.get(pk=request.target_ordinance_id)
        return ordinance_snapshot(target)
    raise ValueError(f"Unsupported approval request type: {request.request_type}")
