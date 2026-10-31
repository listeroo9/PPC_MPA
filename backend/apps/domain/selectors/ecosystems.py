from apps.domain.models import EcosystemRecord


def list_ecosystem_records(*, mpa_id=None):
    records = EcosystemRecord.objects.filter(
        mpa__deleted_at__isnull=True,
    ).select_related("mpa")
    if mpa_id is not None:
        records = records.filter(mpa_id=mpa_id)
    return records.order_by("mpa__name", "ecosystem_type", "observation_date", "created_at", "ecosystem_record_id")


def get_ecosystem_record(record_id):
    return (
        EcosystemRecord.objects.filter(
            ecosystem_record_id=record_id,
            mpa__deleted_at__isnull=True,
        )
        .select_related("mpa")
    )
