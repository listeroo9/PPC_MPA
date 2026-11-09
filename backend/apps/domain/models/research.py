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


class ResearchAccessRequest(models.Model):
    """A researcher's access request (SQL: research_access_requests).

    The requester has no account; requester_email is unverified and
    intentionally not unique. Admin approval produces a one-time claim.
    """

    request_id = models.UUIDField(primary_key=True)
    requester_name = models.CharField(max_length=200)
    requester_email = models.CharField(max_length=320)
    organization = models.CharField(max_length=255, null=True, blank=True)
    purpose = models.TextField()
    requested_scopes = ArrayField(models.TextField())
    status = models.CharField(max_length=16)
    submitted_at = models.DateTimeField()
    reviewed_at = models.DateTimeField(null=True, blank=True)
    reviewed_by = models.ForeignKey(
        "domain.User",
        db_column="reviewed_by",
        on_delete=models.RESTRICT,
        related_name="reviewed_research_requests",
        null=True,
        blank=True,
    )
    granted_scopes = ArrayField(models.TextField(), null=True, blank=True)
    claim_lifetime_days = models.SmallIntegerField(null=True, blank=True)
    token_lifetime_days = models.SmallIntegerField(null=True, blank=True)
    admin_note = models.TextField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "research_access_requests"

    def __str__(self):
        return f"Research access request {self.request_id} ({self.status})"

    def __repr__(self):
        return f"<ResearchAccessRequest {self.request_id} status={self.status}>"


class ResearchApiClaim(models.Model):
    """One-time claim for an approved request (SQL: research_api_claims).

    Only a prefix and a keyed digest are stored; the plaintext claim secret is
    never persisted.
    """

    claim_id = models.UUIDField(primary_key=True)
    request = models.ForeignKey(
        ResearchAccessRequest,
        db_column="request_id",
        on_delete=models.RESTRICT,
        related_name="claims",
    )
    research_client = models.ForeignKey(
        ResearchApiClient,
        db_column="research_client_id",
        on_delete=models.RESTRICT,
        related_name="claims",
        null=True,
        blank=True,
    )
    claim_prefix = models.CharField(max_length=16, unique=True)
    claim_hash = models.CharField(max_length=64, unique=True)
    created_at = models.DateTimeField()
    expires_at = models.DateTimeField()
    claimed_at = models.DateTimeField(null=True, blank=True)
    invalidated_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "research_api_claims"

    def __str__(self):
        # Never include secret material.
        return f"Research API claim {self.claim_prefix}"

    def __repr__(self):
        return f"<ResearchApiClaim {self.claim_id} prefix={self.claim_prefix}>"
