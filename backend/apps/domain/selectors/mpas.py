from django.db.models import Count, Prefetch

from apps.domain.models import Mpa, MpaComponentBoundaryVersion, MpaSpatialComponent


def _component_count(queryset):
    return queryset.annotate(component_count=Count("spatial_components"))


def list_mpas():
    return _component_count(
        Mpa.objects.filter(deleted_at__isnull=True).order_by("name", "mpa_id")
    )


def get_mpa(mpa_id):
    return _component_count(
        Mpa.objects.filter(deleted_at__isnull=True, mpa_id=mpa_id)
    )


def list_public_mpa_sources():
    boundary_versions = Prefetch(
        "boundary_versions",
        queryset=MpaComponentBoundaryVersion.objects.order_by(
            "-created_at", "boundary_version_id"
        ),
        to_attr="api_boundary_versions",
    )
    components = (
        MpaSpatialComponent.objects.filter(status="active")
        .order_by("display_order", "spatial_component_id")
        .select_related("mpa")
        .prefetch_related(boundary_versions)
    )
    return (
        Mpa.objects.filter(
            status="active",
            archived_at__isnull=True,
            deleted_at__isnull=True,
        )
        .order_by("name", "mpa_id")
        .prefetch_related(
            Prefetch(
                "spatial_components",
                queryset=components,
                to_attr="api_spatial_components",
            )
        )
    )
