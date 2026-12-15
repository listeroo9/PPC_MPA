"""Research API effectiveness (MEAT) selectors (Phase R6A).

Eligibility (ALL must hold, otherwise the assessment is omitted from the list/count/pagination and
the detail view returns the same generic 404 as an unknown id):

    status = 'reviewed'                      (terminal, immutable in the service layer)
    lifecycle_status = 'active'              (an Admin-deactivated assessment is never research data, migration 020)
    linked MPA not genuinely deleted         (archived / inactive MPAs stay listed)
    linked MPA date_established IS NOT NULL  (the review service requires it: the authoritative
                                              age-gated calculation needs it)
    catalog has exactly MEAT_ITEM_COUNT items
    exactly one response for every catalog item

The last conditions are a purely structural publication-integrity guard: completeness of a
`reviewed` row is guaranteed only by the domain service layer, not by a DB trigger, so a malformed
row is never exposed as a partial / final-looking assessment. No scoring or submission logic is
duplicated here: `calculate_meat_result` (domain) remains the sole scoring authority and its output
is served verbatim. Nothing is stored; results are derived at request time from the MPA's CURRENT
`date_established` (not an assessment-time snapshot).

Every query reads an explicit column list, so internal columns (evaluator/reviewer identity, notes,
admin_feedback, remarks, verification_guidance, timestamps) are never loaded.
"""

from types import SimpleNamespace

from django.db.models import Count, IntegerField, OuterRef, Subquery
from django.db.models.functions import Coalesce

from apps.domain.models import EffectivenessAssessment, MeatAssessmentResponse, MeatItem
from apps.domain.services.meat import MEAT_ITEM_COUNT, calculate_meat_result

_ITEM_FIELDS = (
    "meat_item_id", "item_code", "level_number", "section_code", "title", "guide_question",
    "max_points", "is_threshold", "sequence_number",
)


def _catalog_items():
    return list(MeatItem.objects.only(*_ITEM_FIELDS).order_by("sequence_number", "meat_item_id"))


def eligible_effectiveness_assessments():
    """Reviewed assessments that satisfy the full publication-integrity rule (see module docstring)."""
    if MeatItem.objects.count() != MEAT_ITEM_COUNT:
        return EffectivenessAssessment.objects.none()  # fail closed: no authoritative catalog
    responses = MeatAssessmentResponse.objects.filter(assessment_id=OuterRef("pk")).order_by().values("assessment_id")
    total = Subquery(responses.annotate(n=Count("response_id")).values("n"), output_field=IntegerField())
    distinct = Subquery(
        responses.annotate(n=Count("meat_item_id", distinct=True)).values("n"), output_field=IntegerField()
    )
    return (
        EffectivenessAssessment.objects.select_related("mpa")
        .only(
            "assessment_id", "assessment_date", "status", "reviewed_at", "mpa_id",
            "mpa__name", "mpa__mpa_type", "mpa__status", "mpa__archived_at", "mpa__date_established",
        )
        .annotate(integrity_total=Coalesce(total, 0), integrity_distinct=Coalesce(distinct, 0))
        .filter(
            status="reviewed",
            lifecycle_status="active",
            mpa__deleted_at__isnull=True,
            mpa__date_established__isnull=False,
            integrity_total=MEAT_ITEM_COUNT,
            integrity_distinct=MEAT_ITEM_COUNT,
        )
        .order_by("-assessment_date", "mpa_id", "assessment_id")
    )


def get_eligible_effectiveness_assessment(assessment_id):
    return eligible_effectiveness_assessments().filter(assessment_id=assessment_id).first()


def build_effectiveness_records(assessments):
    """Project a page of eligible assessments into plain research dicts with a fixed number of queries.

    Defence in depth: the structural check is repeated on the already-loaded catalog and responses;
    a row that fails it is dropped (fail closed) rather than published.
    """
    assessments = list(assessments)
    if not assessments:
        return []
    items = _catalog_items()
    if len(items) != MEAT_ITEM_COUNT:
        return []
    catalog_ids = {item.meat_item_id for item in items}
    rows = MeatAssessmentResponse.objects.filter(assessment_id__in=[a.assessment_id for a in assessments]).values(
        "assessment_id", "meat_item_id", "actual_points"
    )
    by_assessment = {}
    for row in rows:
        by_assessment.setdefault(row["assessment_id"], []).append(row)

    records = []
    for assessment in assessments:
        responses = by_assessment.get(assessment.assessment_id, [])
        item_ids = [row["meat_item_id"] for row in responses]
        if len(item_ids) != len(items) or set(item_ids) != catalog_ids:
            continue
        points = {row["meat_item_id"]: row["actual_points"] for row in responses}
        result = calculate_meat_result(
            items=items,
            responses=[SimpleNamespace(meat_item_id=item_id, actual_points=value) for item_id, value in points.items()],
            assessment_date=assessment.assessment_date,
            establishment_date=assessment.mpa.date_established,
        )
        mpa = assessment.mpa
        records.append(
            {
                "id": assessment.assessment_id,
                "assessment_date": assessment.assessment_date,
                "status": assessment.status,
                "reviewed_at": assessment.reviewed_at,
                "mpa": {
                    "id": assessment.mpa_id,
                    "name": mpa.name,
                    "mpa_type": mpa.mpa_type,
                    # The MPA's CURRENT value at request time (used by the result's age gates); not a snapshot.
                    "date_established": mpa.date_established,
                    # True only means the MPA is currently in the separate Research MPA dataset.
                    "research_mpa_available": mpa.status == "active" and mpa.archived_at is None,
                },
                "result": result,
                "responses": [
                    {
                        "item_code": item.item_code,
                        "sequence": item.sequence_number,
                        "level_number": item.level_number,
                        "section_code": item.section_code,
                        "title": item.title,
                        "guide_question": item.guide_question,
                        "max_points": item.max_points,
                        "is_threshold": item.is_threshold,
                        "actual_points": points[item.meat_item_id],
                    }
                    for item in items
                ],
            }
        )
    return records
