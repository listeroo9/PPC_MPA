from django.db import models

from .enums import AssessmentLifecycleStatus, AssessmentStatus


class EffectivenessAssessment(models.Model):
    assessment_id = models.UUIDField(primary_key=True)
    mpa = models.ForeignKey(
        "domain.Mpa",
        db_column="mpa_id",
        on_delete=models.RESTRICT,
        related_name="effectiveness_assessments",
    )
    assessment_date = models.DateField()
    submitted_by = models.ForeignKey(
        "domain.User",
        db_column="submitted_by",
        on_delete=models.RESTRICT,
        related_name="submitted_assessments",
    )
    status = models.CharField(max_length=16, choices=AssessmentStatus.choices)
    evaluator_name = models.CharField(max_length=200)
    evaluator_organization = models.CharField(max_length=255, null=True, blank=True)
    evaluator_role = models.CharField(max_length=128, null=True, blank=True)
    notes = models.TextField(null=True, blank=True)
    admin_feedback = models.TextField(null=True, blank=True)
    reviewed_by = models.ForeignKey(
        "domain.User",
        db_column="reviewed_by",
        on_delete=models.SET_NULL,
        related_name="reviewed_assessments",
        null=True,
        blank=True,
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    returned_by = models.ForeignKey(
        "domain.User",
        db_column="returned_by",
        on_delete=models.SET_NULL,
        related_name="returned_assessments",
        null=True,
        blank=True,
    )
    returned_at = models.DateTimeField(null=True, blank=True)
    # Migration 020: administrative lifecycle, separate from ``status``. The four columns hold the LATEST lifecycle action;
    # the full history is in audit_logs. SQL guards keep a transition lifecycle-only and freeze an inactive assessment.
    lifecycle_status = models.CharField(
        max_length=16, choices=AssessmentLifecycleStatus.choices, default=AssessmentLifecycleStatus.ACTIVE
    )
    lifecycle_changed_at = models.DateTimeField(null=True, blank=True)
    lifecycle_changed_by = models.ForeignKey(
        "domain.User",
        db_column="lifecycle_changed_by",
        on_delete=models.RESTRICT,
        related_name="lifecycle_changed_assessments",
        null=True,
        blank=True,
    )
    lifecycle_reason = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "effectiveness_assessments"

    def __str__(self):
        return f"{self.mpa.name} assessment ({self.assessment_date})"


class MeatItem(models.Model):
    meat_item_id = models.UUIDField(primary_key=True)
    item_code = models.CharField(max_length=16, unique=True)
    level_number = models.IntegerField()
    section_code = models.CharField(max_length=16, null=True, blank=True)
    title = models.TextField()
    guide_question = models.TextField()
    verification_guidance = models.TextField(null=True, blank=True)
    max_points = models.SmallIntegerField()
    is_threshold = models.BooleanField()
    sequence_number = models.IntegerField(unique=True)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "meat_items"

    def __str__(self):
        return f"{self.item_code}: {self.title}"


class MeatAssessmentResponse(models.Model):
    response_id = models.UUIDField(primary_key=True)
    assessment = models.ForeignKey(
        EffectivenessAssessment,
        db_column="assessment_id",
        on_delete=models.CASCADE,
        related_name="responses",
    )
    meat_item = models.ForeignKey(
        MeatItem,
        db_column="meat_item_id",
        on_delete=models.RESTRICT,
        related_name="assessment_responses",
    )
    actual_points = models.SmallIntegerField(null=True, blank=True)
    remarks = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "meat_assessment_responses"

    def __str__(self):
        return f"{self.meat_item.item_code} response"
