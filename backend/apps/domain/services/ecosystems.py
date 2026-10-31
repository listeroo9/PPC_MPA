import uuid

from django.db import transaction
from django.utils import timezone

from apps.domain.models import AuditLog, EcosystemRecord, Mpa
from apps.domain.services.errors import DomainValidationError, ValidationResult

SUPPORTED_ECOSYSTEM_TYPES = frozenset({"mangrove", "seagrass", "coral-reef"})
SUPPORTED_RECORD_KINDS = frozenset({"baseline", "monitoring"})
WRITABLE_ECOSYSTEM_FIELDS = frozenset({
    "ecosystem_type",
    "area_value",
    "area_unit",
    "record_kind",
    "observation_date",
    "status",
    "source_reference",
    "notes",
})


class EcosystemRecordConflict(Exception):
    pass


def _validate_values(values, *, current_record=None):
    result = ValidationResult()
    unsupported_fields = sorted(set(values) - WRITABLE_ECOSYSTEM_FIELDS)
    if unsupported_fields:
        result.add_error(
            "ecosystem_record_fields_unsupported",
            "Only ecosystem record data fields can be changed.",
            unsupported_fields=unsupported_fields,
        )

    ecosystem_type = values.get(
        "ecosystem_type",
        getattr(current_record, "ecosystem_type", None),
    )
    if ecosystem_type not in SUPPORTED_ECOSYSTEM_TYPES:
        result.add_error(
            "ecosystem_type_unsupported",
            "Choose a supported ecosystem type.",
            field="ecosystem_type",
            supported_values=sorted(SUPPORTED_ECOSYSTEM_TYPES),
        )

    record_kind = values.get("record_kind", getattr(current_record, "record_kind", None))
    is_legacy_unknown_update = current_record is not None and record_kind is None
    if record_kind not in SUPPORTED_RECORD_KINDS and not is_legacy_unknown_update:
        result.add_error(
            "ecosystem_record_kind_unsupported",
            "New and updated records must be explicitly classified as baseline or monitoring.",
            field="record_kind",
        )
    observation_date = values.get(
        "observation_date",
        getattr(current_record, "observation_date", None),
    )
    if record_kind == "monitoring" and observation_date is None:
        result.add_error(
            "ecosystem_monitoring_date_required",
            "Monitoring records require an observation date.",
            field="observation_date",
        )

    area_value = values.get("area_value", getattr(current_record, "area_value", None))
    if area_value is not None and area_value < 0:
        result.add_error(
            "ecosystem_area_negative",
            "Ecosystem area cannot be negative.",
            field="area_value",
        )
    area_unit = values.get("area_unit", getattr(current_record, "area_unit", None))
    if not isinstance(area_unit, str) or not area_unit.strip():
        result.add_error(
            "ecosystem_area_unit_required",
            "Area unit is required and must be explicit.",
            field="area_unit",
        )
    result.raise_if_invalid()


def _record_audit(*, actor, record, action, changed_fields):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action=action,
        entity_type="ecosystem_record",
        entity_id=record.ecosystem_record_id,
        mpa=record.mpa,
        status="Success",
        module="Ecosystem Inventory",
        target_label=f"{record.mpa.name} · {record.ecosystem_type}",
        details=f"{action.replace('_', ' ').capitalize()} for {record.mpa.name}.",
        metadata={"changed_fields": sorted(changed_fields)},
        created_at=timezone.now(),
    )


@transaction.atomic
def create_ecosystem_record(*, mpa_id, actor, **values):
    _validate_values(values)
    mpa = Mpa.objects.select_for_update().filter(
        mpa_id=mpa_id,
        deleted_at__isnull=True,
    ).first()
    if mpa is None:
        return None
    if mpa.status == "archived" or mpa.archived_at is not None:
        raise EcosystemRecordConflict(
            "Ecosystem records cannot be added to an archived MPA."
        )
    now = timezone.now()
    record = EcosystemRecord.objects.create(
        ecosystem_record_id=uuid.uuid4(),
        mpa=mpa,
        ecosystem_type=values["ecosystem_type"],
        area_value=values.get("area_value"),
        area_unit=values["area_unit"].strip(),
        record_kind=values["record_kind"],
        observation_date=values.get("observation_date"),
        status=(values.get("status") or "").strip() or None,
        source_reference=(values.get("source_reference") or "").strip() or None,
        recorded_by=actor,
        notes=(values.get("notes") or "").strip() or None,
        created_at=now,
        updated_at=now,
    )
    _record_audit(
        actor=actor,
        record=record,
        action="ecosystem_record_created",
        changed_fields=values,
    )
    return record


@transaction.atomic
def update_ecosystem_record(*, record_id, actor, **values):
    if not values:
        result = ValidationResult()
        result.add_error(
            "ecosystem_record_update_empty",
            "Provide at least one ecosystem record field to update.",
        )
        result.raise_if_invalid()
    record = EcosystemRecord.objects.select_for_update().select_related("mpa").filter(
        ecosystem_record_id=record_id,
        mpa__deleted_at__isnull=True,
    ).first()
    if record is None:
        return None
    if record.mpa.status == "archived" or record.mpa.archived_at is not None:
        raise EcosystemRecordConflict(
            "Ecosystem records for an archived MPA are read-only. Reactivate the MPA first."
        )
    _validate_values(values, current_record=record)
    for field, value in values.items():
        if field in {"area_unit", "status", "source_reference", "notes"}:
            value = (value or "").strip() or None
        setattr(record, field, value)
    record.updated_at = timezone.now()
    record.save(update_fields=[*values.keys(), "updated_at"])
    _record_audit(
        actor=actor,
        record=record,
        action="ecosystem_record_updated",
        changed_fields=values,
    )
    return record
