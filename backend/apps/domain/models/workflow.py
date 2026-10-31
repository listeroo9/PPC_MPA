from django.db import models

from .enums import (
    ApprovalAction,
    ApprovalRequestType,
    ApprovalStatus,
)


class ApprovalRequest(models.Model):
    approval_request_id = models.UUIDField(primary_key=True)
    legacy_request_id = models.CharField(max_length=100, null=True, blank=True)
    request_type = models.CharField(max_length=24, choices=ApprovalRequestType.choices)
    action = models.CharField(max_length=16, choices=ApprovalAction.choices)
    requester = models.ForeignKey(
        "domain.User",
        db_column="requester_id",
        on_delete=models.RESTRICT,
        related_name="approval_requests_submitted",
    )
    reviewer = models.ForeignKey(
        "domain.User",
        db_column="reviewer_id",
        on_delete=models.RESTRICT,
        related_name="approval_requests_reviewed",
        null=True,
        blank=True,
    )
    target_entity_type = models.CharField(max_length=100, null=True, blank=True)
    target_entity_id = models.UUIDField(null=True, blank=True)
    status = models.CharField(max_length=16, choices=ApprovalStatus.choices)
    reason = models.TextField(null=True, blank=True)
    rejection_reason = models.TextField(null=True, blank=True)
    approval_notes = models.TextField(null=True, blank=True)
    proposed_payload = models.JSONField()
    previous_snapshot = models.JSONField(null=True, blank=True)
    submitted_at = models.DateTimeField()
    reviewed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()
    target_mpa = models.ForeignKey(
        "domain.Mpa",
        db_column="target_mpa_id",
        on_delete=models.RESTRICT,
        related_name="approval_requests_targeting_mpa",
        null=True,
        blank=True,
    )
    target_spatial_component = models.ForeignKey(
        "domain.MpaSpatialComponent",
        db_column="target_spatial_component_id",
        on_delete=models.RESTRICT,
        related_name="approval_requests_targeting_component",
        null=True,
        blank=True,
    )
    target_boundary_version = models.ForeignKey(
        "domain.MpaComponentBoundaryVersion",
        db_column="target_boundary_version_id",
        on_delete=models.RESTRICT,
        related_name="approval_requests_targeting_version",
        null=True,
        blank=True,
    )
    target_ordinance = models.ForeignKey(
        "domain.Ordinance",
        db_column="target_ordinance_id",
        on_delete=models.RESTRICT,
        related_name="approval_requests_targeting_ordinance",
        null=True,
        blank=True,
    )
    result_mpa = models.ForeignKey(
        "domain.Mpa",
        db_column="result_mpa_id",
        on_delete=models.RESTRICT,
        related_name="approval_requests_resulting_mpa",
        null=True,
        blank=True,
    )
    result_spatial_component = models.ForeignKey(
        "domain.MpaSpatialComponent",
        db_column="result_spatial_component_id",
        on_delete=models.RESTRICT,
        related_name="approval_requests_resulting_component",
        null=True,
        blank=True,
    )
    result_boundary_version = models.ForeignKey(
        "domain.MpaComponentBoundaryVersion",
        db_column="result_boundary_version_id",
        on_delete=models.RESTRICT,
        related_name="approval_requests_resulting_version",
        null=True,
        blank=True,
    )
    result_ordinance = models.ForeignKey(
        "domain.Ordinance",
        db_column="result_ordinance_id",
        on_delete=models.RESTRICT,
        related_name="approval_requests_resulting_ordinance",
        null=True,
        blank=True,
    )
    decision_note = models.TextField(null=True, blank=True)
    approved_snapshot = models.JSONField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "approval_requests"

    def __str__(self):
        return f"{self.request_type} {self.action} ({self.status})"


class Notification(models.Model):
    notification_id = models.UUIDField(primary_key=True)
    recipient_user = models.ForeignKey(
        "domain.User",
        db_column="recipient_user_id",
        on_delete=models.RESTRICT,
        related_name="notifications",
    )
    request = models.ForeignKey(
        ApprovalRequest,
        db_column="request_id",
        on_delete=models.SET_NULL,
        related_name="notifications",
        null=True,
        blank=True,
    )
    mpa = models.ForeignKey(
        "domain.Mpa",
        db_column="mpa_id",
        on_delete=models.SET_NULL,
        related_name="notifications",
        null=True,
        blank=True,
    )
    ordinance = models.ForeignKey(
        "domain.Ordinance",
        db_column="ordinance_id",
        on_delete=models.SET_NULL,
        related_name="notifications",
        null=True,
        blank=True,
    )
    notification_type = models.CharField(max_length=100)
    title = models.CharField(max_length=255)
    message = models.TextField()
    rejection_reason = models.TextField(null=True, blank=True)
    is_read = models.BooleanField()
    created_at = models.DateTimeField()
    read_at = models.DateTimeField(null=True, blank=True)
    spatial_component = models.ForeignKey(
        "domain.MpaSpatialComponent",
        db_column="spatial_component_id",
        on_delete=models.SET_NULL,
        related_name="notifications",
        null=True,
        blank=True,
    )
    boundary_version = models.ForeignKey(
        "domain.MpaComponentBoundaryVersion",
        db_column="boundary_version_id",
        on_delete=models.SET_NULL,
        related_name="notifications",
        null=True,
        blank=True,
    )
    deduplication_key = models.TextField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "notifications"

    def __str__(self):
        return self.title


class AuditLog(models.Model):
    audit_log_id = models.UUIDField(primary_key=True)
    actor_user = models.ForeignKey(
        "domain.User",
        db_column="actor_user_id",
        on_delete=models.SET_NULL,
        related_name="audit_events",
        null=True,
        blank=True,
    )
    action = models.CharField(max_length=150)
    entity_type = models.CharField(max_length=100, null=True, blank=True)
    entity_id = models.UUIDField(null=True, blank=True)
    mpa = models.ForeignKey(
        "domain.Mpa",
        db_column="mpa_id",
        on_delete=models.SET_NULL,
        related_name="audit_events",
        null=True,
        blank=True,
    )
    ordinance = models.ForeignKey(
        "domain.Ordinance",
        db_column="ordinance_id",
        on_delete=models.SET_NULL,
        related_name="audit_events",
        null=True,
        blank=True,
    )
    status = models.CharField(max_length=32)
    module = models.CharField(max_length=100, null=True, blank=True)
    target_label = models.TextField(null=True, blank=True)
    details = models.TextField(null=True, blank=True)
    metadata = models.JSONField(null=True, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    device = models.CharField(max_length=64, null=True, blank=True)
    browser = models.TextField(null=True, blank=True)
    severity = models.CharField(max_length=32, null=True, blank=True)
    created_at = models.DateTimeField()
    approval_request = models.ForeignKey(
        ApprovalRequest,
        db_column="approval_request_id",
        on_delete=models.RESTRICT,
        related_name="audit_events",
        null=True,
        blank=True,
    )

    class Meta:
        managed = False
        db_table = "audit_logs"

    def __str__(self):
        return f"{self.action} ({self.status})"


class SystemSetting(models.Model):
    setting_key = models.CharField(max_length=100, primary_key=True)
    setting_value = models.JSONField()
    updated_by = models.ForeignKey(
        "domain.User",
        db_column="updated_by",
        on_delete=models.SET_NULL,
        related_name="updated_system_settings",
        null=True,
        blank=True,
    )
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "system_settings"

    def __str__(self):
        return self.setting_key
