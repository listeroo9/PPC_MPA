from django.db.models import Q

from apps.domain.models import FieldIncident


def list_field_incidents(*, actor):
    queryset = FieldIncident.objects.select_related(
        "mpa",
        "reported_by",
        "reviewed_by",
        "analysis",
    )
    if actor.role_code != "admin":
        queryset = queryset.filter(
            Q(review_status="approved") | Q(reported_by_id=actor.user_id)
        )
    return queryset.order_by("-reported_at", "-created_at", "incident_id")


def get_field_incident(incident_id):
    return FieldIncident.objects.select_related(
        "mpa",
        "reported_by",
        "reviewed_by",
        "analysis",
    ).filter(incident_id=incident_id)


def list_public_field_incidents(*, mpa_id=None):
    queryset = FieldIncident.objects.select_related("mpa").filter(
        review_status="approved",
        status__in=("Open", "Investigating", "Resolved"),
        mpa__isnull=False,
        mpa__deleted_at__isnull=True,
        mpa__status="active",
        mpa__archived_at__isnull=True,
    )
    if mpa_id is not None:
        queryset = queryset.filter(mpa_id=mpa_id)
    return queryset.order_by("-reported_at", "-occurred_at", "incident_id")
