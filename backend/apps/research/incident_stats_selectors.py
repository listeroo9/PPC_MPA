"""Research API incident statistics selectors (Phase R8A).

ANONYMOUS AGGREGATES ONLY. One row per (MPA, reporting year); raw incident rows never reach Python and no
incident id, coordinate, free text, person, analysis or attachment is read. The queryset is one grouped
SQL query over an explicit column list.

Inclusion (all must hold):
    review_status = 'approved'                               (draft / pending_review / returned are excluded)
    status IN (Open, Investigating, Resolved, Archived)      (an approved incident later Archived STAYS in the
                                                              historical statistics; Archived is a terminal
                                                              Admin-set operational status, not "invalid")
    mpa_id IS NOT NULL and the MPA is not genuinely deleted  (archived / inactive MPAs stay, flagged by
                                                              research_mpa_available)

Year = calendar year of `reported_at` in Asia/Manila (NOT NULL, so there is no fallback and no null bucket).

Breakdowns (severity, resolution) use the CURRENT status at request time. Category / cause is not available
(violation_type is free text and there is no taxonomy), so none is derived.

Small-count policy: when a row's total is below RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT (default 5) BOTH
breakdowns are withheld (all-or-nothing, so nothing can be recovered by subtraction); the total is always shown.
"""

from zoneinfo import ZoneInfo

from django.conf import settings
from django.db.models import Count, Q
from django.db.models.functions import ExtractYear

from apps.domain.models import FieldIncident

from .access_scope import restrict_queryset

REPORTING_TIME_ZONE = ZoneInfo("Asia/Manila")

COUNTED_STATUSES = ("Open", "Investigating", "Resolved", "Archived")
# Stored severity value -> published key, in the fixed published order.
SEVERITY_ORDER = (("Low", "low"), ("Medium", "medium"), ("High", "high"), ("Critical", "critical"))


def incident_statistics_rows(target=None):
    """Grouped queryset of plain dicts, one per (MPA, reporting year), newest year first.

    `target` (access_scope.TargetScope) restricts the incidents by MPA BEFORE
    grouping, so totals and the suppression threshold of every visible row are
    exactly the unrestricted ones (each group belongs to a single MPA). None means
    unrestricted (internal callers only; research views always pass a target).
    """
    incidents = FieldIncident.objects.filter(
        review_status="approved",
        status__in=COUNTED_STATUSES,
        mpa__isnull=False,
        mpa__deleted_at__isnull=True,
    )
    if target is not None:
        incidents = restrict_queryset(incidents, target, "mpa_id")
    return (
        incidents
        .annotate(year=ExtractYear("reported_at", tzinfo=REPORTING_TIME_ZONE))
        .values("mpa_id", "year", "mpa__name", "mpa__mpa_type", "mpa__status", "mpa__archived_at")
        .annotate(
            total=Count("incident_id"),
            sev_low=Count("incident_id", filter=Q(severity="Low")),
            sev_medium=Count("incident_id", filter=Q(severity="Medium")),
            sev_high=Count("incident_id", filter=Q(severity="High")),
            sev_critical=Count("incident_id", filter=Q(severity="Critical")),
            res_resolved=Count("incident_id", filter=Q(status="Resolved")),
            res_archived=Count("incident_id", filter=Q(status="Archived")),
        )
        # (mpa_id, year) is the group key, so this is a total order.
        .order_by("-year", "mpa__name", "mpa_id")
    )


def min_breakdown_count() -> int:
    return settings.RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT


def build_incident_statistics(rows):
    """Plain research dicts for a page of grouped rows (no queries)."""
    threshold = min_breakdown_count()
    records = []
    for row in rows:
        total = row["total"]
        suppressed = total < threshold
        by_severity = None
        by_resolution = None
        if not suppressed:
            counts = {"low": row["sev_low"], "medium": row["sev_medium"], "high": row["sev_high"], "critical": row["sev_critical"]}
            by_severity = [{"severity": key, "count": counts[key]} for _, key in SEVERITY_ORDER]
            # Anything else stored (NULL / unexpected text) is counted, never dropped.
            by_severity.append({"severity": "unspecified", "count": total - sum(counts.values())})
            resolved = row["res_resolved"]
            archived = row["res_archived"]
            by_resolution = {"resolved": resolved, "unresolved": total - resolved - archived, "archived": archived}
        records.append(
            {
                "id": f"{row['mpa_id']}-{row['year']}",
                "mpa": {
                    "id": row["mpa_id"],
                    "name": row["mpa__name"],
                    "mpa_type": row["mpa__mpa_type"],
                    # True only means the MPA is currently in the separate Research MPA dataset.
                    "research_mpa_available": row["mpa__status"] == "active" and row["mpa__archived_at"] is None,
                },
                "year": row["year"],
                "total_incidents": total,
                "breakdowns_suppressed": suppressed,
                "by_severity": by_severity,
                "by_resolution": by_resolution,
            }
        )
    return records
