from apps.domain.models import EffectivenessAssessment, MeatItem


def list_meat_items():
    return MeatItem.objects.order_by("sequence_number", "meat_item_id")


def list_meat_assessments(*, actor):
    queryset = EffectivenessAssessment.objects.select_related(
        "mpa",
        "submitted_by",
        "reviewed_by",
        "returned_by",
    ).prefetch_related("responses__meat_item")
    if actor.role_code != "admin":
        queryset = queryset.filter(submitted_by_id=actor.user_id)
    return queryset.order_by("-assessment_date", "-created_at", "assessment_id")


def get_meat_assessment(assessment_id):
    return (
        EffectivenessAssessment.objects.select_related(
            "mpa",
            "submitted_by",
            "reviewed_by",
            "returned_by",
        )
        .prefetch_related("responses__meat_item")
        .filter(assessment_id=assessment_id)
    )


def latest_reviewed_meat_assessments(*, mpa_id=None, mpa_ids=None):
    """Each MPA's latest reviewed assessment, for active, unarchived, undeleted MPAs only.

    Public callers also pass ``mpa_ids``: the MPAs the public MPA projection discloses.
    """
    queryset = EffectivenessAssessment.objects.filter(
        status="reviewed",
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
        "-updated_at",
        "-assessment_id",
    )
    if mpa_id is None:
        queryset = queryset.distinct("mpa_id")
    return queryset
