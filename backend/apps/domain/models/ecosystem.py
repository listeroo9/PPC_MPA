from django.db import models

from .enums import EcosystemRecordKind


class EcosystemRecord(models.Model):
    ecosystem_record_id = models.UUIDField(primary_key=True)
    mpa = models.ForeignKey(
        "domain.Mpa",
        db_column="mpa_id",
        on_delete=models.RESTRICT,
        related_name="ecosystem_records",
    )
    ecosystem_type = models.CharField(max_length=64)
    area_value = models.DecimalField(
        max_digits=14, decimal_places=4, null=True, blank=True
    )
    area_unit = models.CharField(max_length=32)
    observation_date = models.DateField(null=True, blank=True)
    status = models.CharField(max_length=32, null=True, blank=True)
    source_reference = models.TextField(null=True, blank=True)
    recorded_by = models.ForeignKey(
        "domain.User",
        db_column="recorded_by",
        on_delete=models.SET_NULL,
        related_name="recorded_ecosystem_data",
        null=True,
        blank=True,
    )
    notes = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()
    record_kind = models.CharField(
        max_length=16,
        choices=EcosystemRecordKind.choices,
        null=True,
        blank=True,
    )
    source_document = models.ForeignKey(
        "domain.SourceDocument",
        db_column="source_document_id",
        on_delete=models.RESTRICT,
        related_name="ecosystem_records",
        null=True,
        blank=True,
    )

    # Release marker (migration 013): only `unreviewed` or `verified` for ecosystems. A verified
    # record is DB-immutable until returned to unreviewed.
    verification_status = models.CharField(max_length=16, default="unreviewed")
    verified_by = models.ForeignKey(
        "domain.User",
        db_column="verified_by",
        on_delete=models.SET_NULL,
        related_name="verified_ecosystem_records",
        null=True,
        blank=True,
    )
    verified_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "ecosystem_records"

    def __str__(self):
        return f"{self.mpa.name}: {self.ecosystem_type}"
