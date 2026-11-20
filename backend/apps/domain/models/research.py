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
    # Migration 016: the approved grant that authorizes this credential.
    # Immutable; rotation successors share their predecessor's grant.
    grant = models.ForeignKey(
        "domain.ResearchAccessGrant",
        db_column="grant_id",
        on_delete=models.RESTRICT,
        related_name="clients",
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
    # Migration 016 (populated from Phase 2C-C).
    grant_item = models.ForeignKey(
        "domain.ResearchAccessGrantItem",
        db_column="grant_item_id",
        on_delete=models.RESTRICT,
        related_name="access_logs",
        null=True,
        blank=True,
    )
    target_filter_id = models.UUIDField(null=True, blank=True)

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
    # Migration 016 (used from Phase 2C-D): advisory lifetime asked for by the
    # researcher, and the prefix/keyed digest of the one-time status code.
    requested_token_lifetime_days = models.SmallIntegerField(null=True, blank=True)
    status_prefix = models.CharField(max_length=16, null=True, blank=True)
    status_hash = models.CharField(max_length=64, null=True, blank=True)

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


# ---------------------------------------------------------------------------
# Migration 016: requested access (items + targets) is stored apart from
# approved access (grants + grant items + grant targets). A request never
# authorizes anything; credentials reference a grant.
# ---------------------------------------------------------------------------

TARGET_MODE_SELECTED = "selected"
TARGET_MODE_ASSISTED = "assisted"
TARGET_MODE_ALL = "all"


class ResearchAccessRequestItem(models.Model):
    """One requested dataset (scope) with its own target mode (SQL: research_access_request_items)."""

    request_item_id = models.UUIDField(primary_key=True)
    request = models.ForeignKey(
        ResearchAccessRequest,
        db_column="request_id",
        on_delete=models.RESTRICT,
        related_name="items",
    )
    scope = models.CharField(max_length=64)
    target_kind = models.CharField(max_length=16)
    target_mode = models.CharField(max_length=16)
    assisted_description = models.TextField(null=True, blank=True)
    decision = models.CharField(max_length=16)
    decided_at = models.DateTimeField(null=True, blank=True)
    decided_by = models.ForeignKey(
        "domain.User",
        db_column="decided_by",
        on_delete=models.RESTRICT,
        related_name="decided_research_request_items",
        null=True,
        blank=True,
    )
    resolution_note = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "research_access_request_items"

    def __str__(self):
        return f"Requested {self.scope} ({self.target_mode}, {self.decision})"


class ResearchAccessRequestItemTarget(models.Model):
    """A requested target record (SQL: research_access_request_item_targets).

    origin 'researcher' = picked by the researcher; 'admin_resolution' = matched
    by an Admin from an assisted description (needs researcher confirmation).
    """

    request_item_target_id = models.UUIDField(primary_key=True)
    request_item = models.ForeignKey(
        ResearchAccessRequestItem,
        db_column="request_item_id",
        on_delete=models.RESTRICT,
        related_name="targets",
    )
    target_kind = models.CharField(max_length=16)
    mpa = models.ForeignKey(
        "domain.Mpa",
        db_column="mpa_id",
        on_delete=models.RESTRICT,
        related_name="+",
        null=True,
        blank=True,
    )
    ordinance = models.ForeignKey(
        "domain.Ordinance",
        db_column="ordinance_id",
        on_delete=models.RESTRICT,
        related_name="+",
        null=True,
        blank=True,
    )
    origin = models.CharField(max_length=24)
    resolved_by = models.ForeignKey(
        "domain.User",
        db_column="resolved_by",
        on_delete=models.RESTRICT,
        related_name="+",
        null=True,
        blank=True,
    )
    resolved_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "research_access_request_item_targets"

    @property
    def target_id(self):
        return self.mpa_id if self.target_kind == "mpa" else self.ordinance_id


class ResearchAccessGrant(models.Model):
    """Approved access (SQL: research_access_grants). request NULL = direct Admin issue."""

    grant_id = models.UUIDField(primary_key=True)
    request = models.OneToOneField(
        ResearchAccessRequest,
        db_column="request_id",
        on_delete=models.RESTRICT,
        related_name="grant",
        null=True,
        blank=True,
    )
    created_by = models.ForeignKey(
        "domain.User",
        db_column="created_by",
        on_delete=models.RESTRICT,
        related_name="created_research_grants",
    )
    created_at = models.DateTimeField()
    researcher_confirmation = models.CharField(max_length=16)
    researcher_responded_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_by = models.ForeignKey(
        "domain.User",
        db_column="revoked_by",
        on_delete=models.RESTRICT,
        related_name="revoked_research_grants",
        null=True,
        blank=True,
    )
    revocation_reason = models.TextField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "research_access_grants"

    def __str__(self):
        return f"Research access grant {self.grant_id} ({self.researcher_confirmation})"


class ResearchAccessGrantItem(models.Model):
    """One approved dataset of a grant (SQL: research_access_grant_items)."""

    grant_item_id = models.UUIDField(primary_key=True)
    grant = models.ForeignKey(
        ResearchAccessGrant,
        db_column="grant_id",
        on_delete=models.RESTRICT,
        related_name="items",
    )
    scope = models.CharField(max_length=64)
    target_kind = models.CharField(max_length=16)
    target_mode = models.CharField(max_length=16)
    source_request_item = models.OneToOneField(
        ResearchAccessRequestItem,
        db_column="source_request_item_id",
        on_delete=models.RESTRICT,
        related_name="grant_item",
        null=True,
        blank=True,
    )
    created_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_by = models.ForeignKey(
        "domain.User",
        db_column="revoked_by",
        on_delete=models.RESTRICT,
        related_name="revoked_research_grant_items",
        null=True,
        blank=True,
    )
    revocation_reason = models.TextField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "research_access_grant_items"

    def __str__(self):
        return f"Granted {self.scope} ({self.target_mode})"


class ResearchAccessGrantItemTarget(models.Model):
    """An approved target record (SQL: research_access_grant_item_targets)."""

    grant_item_target_id = models.UUIDField(primary_key=True)
    grant_item = models.ForeignKey(
        ResearchAccessGrantItem,
        db_column="grant_item_id",
        on_delete=models.RESTRICT,
        related_name="targets",
    )
    target_kind = models.CharField(max_length=16)
    mpa = models.ForeignKey(
        "domain.Mpa",
        db_column="mpa_id",
        on_delete=models.RESTRICT,
        related_name="+",
        null=True,
        blank=True,
    )
    ordinance = models.ForeignKey(
        "domain.Ordinance",
        db_column="ordinance_id",
        on_delete=models.RESTRICT,
        related_name="+",
        null=True,
        blank=True,
    )
    origin = models.CharField(max_length=24)
    source_request_target = models.ForeignKey(
        ResearchAccessRequestItemTarget,
        db_column="source_request_target_id",
        on_delete=models.RESTRICT,
        related_name="grant_targets",
        null=True,
        blank=True,
    )
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "research_access_grant_item_targets"

    @property
    def target_id(self):
        return self.mpa_id if self.target_kind == "mpa" else self.ordinance_id
