from django.contrib.postgres.fields import ArrayField
from django.db import models


class ResearchApiClient(models.Model):
    """Admin-issued, read-only Research API credential (SQL: research_api_clients).

    Not a dashboard user. Only the public token prefix and a keyed digest of
    the token are stored; the plaintext token is never persisted.
    """

    research_client_id = models.UUIDField(primary_key=True)
    name = models.CharField(max_length=200)
    organization = models.CharField(max_length=255)
    contact_email = models.CharField(max_length=320)
    purpose = models.TextField()
    status = models.CharField(max_length=16)
    token_prefix = models.CharField(max_length=16, unique=True)
    token_hash = models.CharField(max_length=64, unique=True)
    scopes = ArrayField(models.TextField())
    created_by = models.ForeignKey(
        "domain.User",
        db_column="created_by",
        on_delete=models.RESTRICT,
        related_name="issued_research_clients",
    )
    created_at = models.DateTimeField()
    expires_at = models.DateTimeField(null=True, blank=True)
    last_used_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_by = models.ForeignKey(
        "domain.User",
        db_column="revoked_by",
        on_delete=models.RESTRICT,
        related_name="revoked_research_clients",
        null=True,
        blank=True,
    )
    revocation_reason = models.TextField(null=True, blank=True)
    rotated_from_client = models.ForeignKey(
        "self",
        db_column="rotated_from_client_id",
        on_delete=models.RESTRICT,
        related_name="rotated_successors",
        null=True,
        blank=True,
    )

    class Meta:
        managed = False
        db_table = "research_api_clients"

    def __str__(self):
        # Never include token material.
        return f"Research API client {self.name} ({self.token_prefix})"

    def __repr__(self):
        return f"<ResearchApiClient {self.research_client_id} prefix={self.token_prefix}>"


class ResearchApiAccessLog(models.Model):
    """Per-request Research API access metadata (SQL: research_api_access_logs)."""

    access_log_id = models.UUIDField(primary_key=True)
    research_client = models.ForeignKey(
        ResearchApiClient,
        db_column="research_client_id",
        on_delete=models.RESTRICT,
        related_name="access_logs",
    )
    requested_at = models.DateTimeField()
    method = models.CharField(max_length=10)
    path = models.CharField(max_length=2048)
    status_code = models.SmallIntegerField()
    scope = models.CharField(max_length=64, null=True, blank=True)
    result_count = models.IntegerField(null=True, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.CharField(max_length=512, null=True, blank=True)

    class Meta:
        managed = False
        db_table = "research_api_access_logs"

    def __str__(self):
        return f"{self.method} {self.path} ({self.status_code})"
