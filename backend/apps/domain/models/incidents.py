from django.contrib.gis.db import models

from .enums import (
    IncidentLocationCertainty,
    IncidentOperationalStatus,
    IncidentPriority,
    IncidentReportSource,
    IncidentReviewStatus,
    IncidentSeverity,
)


class FieldIncident(models.Model):
    incident_id = models.UUIDField(primary_key=True)
    mpa = models.ForeignKey(
        "domain.Mpa",
        db_column="mpa_id",
        on_delete=models.RESTRICT,
        related_name="field_incidents",
        null=True,
        blank=True,
    )
    reported_by = models.ForeignKey(
        "domain.User",
        db_column="reported_by",
        on_delete=models.RESTRICT,
        related_name="reported_field_incidents",
    )
    violation_type = models.CharField(max_length=150, null=True, blank=True)
    severity = models.CharField(
        max_length=32, choices=IncidentSeverity.choices, null=True, blank=True
    )
    priority = models.CharField(
        max_length=32, choices=IncidentPriority.choices, null=True, blank=True
    )
    status = models.CharField(
        max_length=32,
        choices=IncidentOperationalStatus.choices,
        default=IncidentOperationalStatus.OPEN,
    )
    suspects = models.TextField(null=True, blank=True)
    evidence_description = models.TextField(null=True, blank=True)
    location_description = models.TextField(null=True, blank=True)
    raw_location_text = models.TextField(null=True, blank=True)
    location = models.PointField(srid=4326, null=True, blank=True)
    notes = models.TextField(null=True, blank=True)
    occurred_at = models.DateTimeField(null=True, blank=True)
    report_source = models.CharField(
        max_length=32, choices=IncidentReportSource.choices, null=True, blank=True
    )
    source_description = models.TextField(null=True, blank=True)
    location_certainty = models.CharField(
        max_length=16,
        choices=IncidentLocationCertainty.choices,
        null=True,
        blank=True,
    )
    incident_narrative = models.TextField(null=True, blank=True)
    immediate_action = models.TextField(null=True, blank=True)
    immediate_response_required = models.BooleanField(default=False)
    review_status = models.CharField(
        max_length=16,
        choices=IncidentReviewStatus.choices,
        default=IncidentReviewStatus.DRAFT,
    )
    reviewed_by = models.ForeignKey(
        "domain.User",
        db_column="reviewed_by",
        on_delete=models.SET_NULL,
        related_name="reviewed_field_incidents",
        null=True,
        blank=True,
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_feedback = models.TextField(null=True, blank=True)
    reported_at = models.DateTimeField()
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "field_incidents"

    def __str__(self):
        return self.violation_type or str(self.incident_id)


class FieldIncidentAnalysis(models.Model):
    analysis_id = models.UUIDField(primary_key=True)
    incident = models.OneToOneField(
        FieldIncident,
        db_column="incident_id",
        on_delete=models.RESTRICT,
        related_name="analysis",
    )
    summary = models.TextField(null=True, blank=True)
    recommended_action = models.TextField(null=True, blank=True)
    suggested_severity = models.CharField(max_length=32, null=True, blank=True)
    priority_level = models.CharField(max_length=32, null=True, blank=True)
    detected_risk_factors = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "field_incident_analysis"

    def __str__(self):
        return f"Analysis for incident {self.incident_id}"
