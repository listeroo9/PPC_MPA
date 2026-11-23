from django.db import models


class ProtectedAuthorityHolder(models.Model):
    """Protected Account Authority assignment (SQL: protected_authority_holders, migration 017).

    Append-only history. A row is pending_enrollment, active or revoked; the database refuses
    deletes, resurrection of revoked rows and removal of the last active holder. Authority is
    granted only by services or commands, never by the migration.
    """

    holder_id = models.UUIDField(primary_key=True)
    user = models.ForeignKey(
        "domain.User",
        db_column="user_id",
        on_delete=models.RESTRICT,
        related_name="authority_assignments",
    )
    status = models.CharField(max_length=24)
    granted_how = models.CharField(max_length=16)
    granted_by = models.ForeignKey(
        "domain.User",
        db_column="granted_by",
        on_delete=models.RESTRICT,
        related_name="authority_grants_made",
        null=True,
        blank=True,
    )
    granted_at = models.DateTimeField()
    activated_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_by = models.ForeignKey(
        "domain.User",
        db_column="revoked_by",
        on_delete=models.RESTRICT,
        related_name="authority_revocations_made",
        null=True,
        blank=True,
    )
    revoke_reason = models.TextField(null=True, blank=True)
    totp_secret_enc = models.BinaryField(null=True, blank=True)
    totp_enrolled_at = models.DateTimeField(null=True, blank=True)
    totp_last_counter = models.BigIntegerField(null=True, blank=True)
    failed_attempts = models.IntegerField(default=0)
    locked_until = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "protected_authority_holders"


class AuthorityRequest(models.Model):
    """Proposal, cosign or waiting period for add/transfer/revoke/recovery (SQL: authority_requests)."""

    request_id = models.UUIDField(primary_key=True)
    kind = models.CharField(max_length=16)
    subject_user = models.ForeignKey(
        "domain.User",
        db_column="subject_user_id",
        on_delete=models.RESTRICT,
        related_name="authority_requests_about",
    )
    proposed_by = models.ForeignKey(
        "domain.User",
        db_column="proposed_by",
        on_delete=models.RESTRICT,
        related_name="authority_requests_proposed",
        null=True,
        blank=True,
    )
    cosigned_by = models.ForeignKey(
        "domain.User",
        db_column="cosigned_by",
        on_delete=models.RESTRICT,
        related_name="authority_requests_cosigned",
        null=True,
        blank=True,
    )
    cosigned_at = models.DateTimeField(null=True, blank=True)
    state = models.CharField(max_length=16)
    reason = models.TextField(null=True, blank=True)
    not_before = models.DateTimeField(null=True, blank=True)
    expires_at = models.DateTimeField()
    decided_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "authority_requests"
