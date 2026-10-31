from apps.domain.models import MpaComponentBoundaryVersion, MpaSpatialComponent


def list_components(mpa_id):
    return (
        MpaSpatialComponent.objects.filter(mpa_id=mpa_id)
        .select_related("parent_component", "source_ordinance", "ordinance")
        .defer("boundary")
        .order_by("display_order", "name", "spatial_component_id")
    )


def get_component(component_id):
    return MpaSpatialComponent.objects.filter(
        spatial_component_id=component_id
    ).select_related(
        "mpa", "parent_component", "source_ordinance", "ordinance"
    ).defer("boundary")


def list_boundary_history(component_id):
    return (
        MpaComponentBoundaryVersion.objects.filter(
            spatial_component_id=component_id
        )
        .select_related("verified_by", "source_ordinance")
        .defer("geometry")
        .order_by("-effective_date", "-created_at", "boundary_version_id")
    )


def get_boundary_version(boundary_version_id):
    return MpaComponentBoundaryVersion.objects.filter(
        boundary_version_id=boundary_version_id
    ).select_related(
        "spatial_component", "verified_by", "source_ordinance"
    )


def get_current_operational_boundary(component_id):
    return MpaComponentBoundaryVersion.objects.filter(
        spatial_component_id=component_id, status="current"
    ).select_related(
        "spatial_component", "verified_by", "source_ordinance"
    )
