from django.db.models import Count

from apps.domain.models import Mpa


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
