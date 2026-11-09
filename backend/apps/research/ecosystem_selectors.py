"""Research API ecosystem selectors (Phase R7B).

Eligibility (all must hold; otherwise omitted from the list/count and a generic 404 on detail):

    verification_status = 'verified'   (the Phase R7A release rule; Admin-verified, immutable until
                                        returned to unreviewed)
    linked MPA not genuinely deleted   (archived / inactive MPAs stay: a verified historical record
                                        must not vanish when its MPA is later archived)

The release CHECK from migration 013 already guarantees that a verified row has a classified kind,
an area in canonical hectares, provenance and `verified_at`; this module does NOT re-implement those
rules or add a second verification system. It only adds a fail-closed backstop on the three fields
the serializer requires, in SQL so that count/pagination and detail stay consistent.

Provenance (source_reference / source_document) is deliberately not read or exposed. Every query reads
an explicit column list, so excluded columns (recorded_by, verified_by, notes, free-text status, source
data, timestamps) are never even loaded.
"""

from django.db.models import F

from apps.domain.models import EcosystemRecord


def eligible_ecosystem_records():
    return (
        EcosystemRecord.objects.select_related("mpa")
        .only(
            "ecosystem_record_id", "ecosystem_type", "record_kind", "observation_date", "area_value",
            "area_unit", "verified_at", "mpa_id",
            "mpa__name", "mpa__mpa_type", "mpa__status", "mpa__archived_at",
        )
        .filter(
            verification_status="verified",
            mpa__deleted_at__isnull=True,
        )
        .filter(
            record_kind__isnull=False,
            area_value__isnull=False,
            verified_at__isnull=False,
        )
        # Newest observation first; undated baselines naturally sort last; mpa and id give a total order,
        # so several verified monitoring records on the same date stay distinct and stable.
        .order_by(F("observation_date").desc(nulls_last=True), "mpa_id", "ecosystem_record_id")
    )


def get_eligible_ecosystem_record(record_id):
    return eligible_ecosystem_records().filter(ecosystem_record_id=record_id).first()


def build_ecosystem_records(records):
    """Plain research dicts for a page of eligible records (no per-row queries)."""
    return [
        {
            "id": record.ecosystem_record_id,
            "ecosystem_type": record.ecosystem_type,
            "record_kind": record.record_kind,
            "observation_date": record.observation_date,
            # The manually entered recorded area of this single record, exactly as stored.
            "area_value": record.area_value,
            "area_unit": record.area_unit,
            "verified_at": record.verified_at,
            "mpa": {
                "id": record.mpa_id,
                "name": record.mpa.name,
                "mpa_type": record.mpa.mpa_type,
                # True only means the MPA is currently in the separate Research MPA dataset.
                "research_mpa_available": record.mpa.status == "active" and record.mpa.archived_at is None,
            },
        }
        for record in records
    ]
