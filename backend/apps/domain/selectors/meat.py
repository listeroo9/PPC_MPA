from django.db.models import F

from apps.domain.models import EffectivenessAssessment, MeatItem


def list_meat_items():
    return MeatItem.objects.order_by("sequence_number", "meat_item_id")


def list_meat_assessments(*, actor, lifecycle=None, status=None):
    """Operational list (Admin: every assessment; Staff: their own). Inactive assessments are included unless
    ``lifecycle`` filters them: they stay readable as history. ``status`` filters the workflow status."""
    queryset = EffectivenessAssessment.objects.select_related(
        "mpa",
        "submitted_by",
        "reviewed_by",
        "returned_by",
        "lifecycle_changed_by",
    ).prefetch_related("responses__meat_item")
    if actor.role_code != "admin":
        queryset = queryset.filter(submitted_by_id=actor.user_id)
    if lifecycle is not None:
        queryset = queryset.filter(lifecycle_status=lifecycle)
    if status is not None:
        queryset = queryset.filter(status=status)
    return queryset.order_by("-assessment_date", "-created_at", "assessment_id")


def get_meat_assessment(assessment_id):
    return (
        EffectivenessAssessment.objects.select_related(
            "mpa",
            "submitted_by",
            "reviewed_by",
            "returned_by",
            "lifecycle_changed_by",
        )
        .prefetch_related("responses__meat_item")
        .filter(assessment_id=assessment_id)
    )


def latest_reviewed_meat_assessments(*, mpa_id=None, mpa_ids=None):
    """Each MPA's recognized result: its latest ACTIVE reviewed assessment, for active, unarchived, undeleted MPAs only.

    Public callers also pass ``mpa_ids``: the MPAs the public MPA projection discloses. An inactive (deactivated)
    assessment is never selected, so the next active reviewed one becomes the result; with none, the MPA has no result.

    Order: assessment date, then review time (missing last), then id, all descending. ``reviewed_at`` is set once by
    the review and is frozen afterwards (an SQL guard forbids changing it with a lifecycle action), so deactivating and
    reactivating an assessment cannot change precedence; ``updated_at`` is not used because every UPDATE refreshes it.
    """
    queryset = EffectivenessAssessment.objects.filter(
        status="reviewed",
        lifecycle_status="active",
        mpa__status="active",
        mpa__archived_at__isnull=True,
        mpa__deleted_at__isnull=True,
    ).select_related("mpa").prefetch_related("responses__meat_item")
    if mpa_id is not None:
        queryset = queryset.filter(mpa_id=mpa_id)
    if mpa_ids is not None:
        queryset = queryset.filter(mpa_id__in=mpa_ids)
    queryset = queryset.order_by(
        "mpa_id",
        "-assessment_date",
        F("reviewed_at").desc(nulls_last=True),
        "-assessment_id",
    )
    if mpa_id is None:
        queryset = queryset.distinct("mpa_id")
    return queryset
