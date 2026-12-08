import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import date

from django.db import transaction
from django.utils import timezone

from apps.core.public_cache import (
    PUBLIC_MPA_CACHE_KEY,
    invalidate_public_cache_on_commit,
)
from apps.domain.models import AuditLog, Mpa
from apps.domain.services.errors import DomainValidationError, ValidationResult

# POL-01 whole-MPA classification policy. The project's adopted framework is
# Locally Managed MPA / NIPAS Protected Seascape: only these may be newly
# assigned (create, a changed mpa_type, a new Staff proposal). Marine Sanctuary
# and Marine Reserve were assignable in earlier versions; records holding them
# keep them (an unchanged value is always valid, so unrelated corrections still
# save) and nothing here rewrites or converts them. No database change.
ASSIGNABLE_MPA_TYPES = frozenset({
    "locally-managed",
    "nipas-seascape",
})
EARLIER_MPA_TYPES = frozenset({
    "marine sanctuary",
    "marine reserve",
})
# Every value the system recognises (existing records may hold any of them).
SUPPORTED_MPA_TYPES = ASSIGNABLE_MPA_TYPES | EARLIER_MPA_TYPES

_earlier_assignment_allowed = ContextVar(
    "earlier_mpa_classification_assignment_allowed", default=False
)


@contextmanager
def previously_submitted_request_rules():
    """Approve a proposal under the classification rules it was submitted under.

    A proposal stored before the POL-01 policy may assign Marine Sanctuary or
    Marine Reserve. Approving it re-validates the payload; inside this scope that
    earlier value stays acceptable, so pending requests are not invalidated.
    Every new submission is validated outside this scope and so can only assign
    an adopted classification. Unknown values are never accepted here.
    """
    token = _earlier_assignment_allowed.set(True)
    try:
        yield
    finally:
        _earlier_assignment_allowed.reset(token)


def _classification_assignable(mpa_type):
    if mpa_type in ASSIGNABLE_MPA_TYPES:
        return True
    return mpa_type in EARLIER_MPA_TYPES and _earlier_assignment_allowed.get()

WRITABLE_MPA_FIELDS = frozenset({
    "name",
    "short_name",
    "mpa_type",
    "sitio",
    "barangay",
    "municipality",
    "province",
    "declared_area_ha",
    "location_description",
    "date_established",
    "public_description",
    "public_history",
})


class ArchivedMpaMetadataConflict(Exception):
    pass


def _validate_metadata(values, *, current_mpa=None):
    result = ValidationResult()

    unsupported_fields = sorted(set(values) - WRITABLE_MPA_FIELDS)
    if unsupported_fields:
        result.add_error(
            "mpa_metadata_fields_unsupported",
            "Only MPA metadata fields can be changed.",
            unsupported_fields=unsupported_fields,
        )

    name = values.get("name", getattr(current_mpa, "name", None))
    if not isinstance(name, str) or not name.strip():
        result.add_error("mpa_name_required", "MPA name is required.", field="name")
    elif len(name) > 255:
        result.add_error("mpa_name_too_long", "MPA name must be 255 characters or fewer.", field="name")

    mpa_type = values.get("mpa_type", getattr(current_mpa, "mpa_type", None))
    current_type = getattr(current_mpa, "mpa_type", None)
    if not isinstance(mpa_type, str) or not mpa_type.strip():
        result.add_error("mpa_type_required", "MPA type is required.", field="mpa_type")
    elif len(mpa_type) > 64:
        result.add_error("mpa_type_too_long", "MPA type must be 64 characters or fewer.", field="mpa_type")
    elif mpa_type != current_type and not _classification_assignable(mpa_type):
        result.add_error(
            "mpa_type_unsupported",
            "Choose Locally Managed MPA or NIPAS Protected Seascape. Other "
            "classifications are kept only on records that already hold them.",
            field="mpa_type",
            supported_values=sorted(ASSIGNABLE_MPA_TYPES),
        )

    declared_area_ha = values.get(
        "declared_area_ha", getattr(current_mpa, "declared_area_ha", None)
    )
    if declared_area_ha is not None and declared_area_ha < 0:
        result.add_error(
            "mpa_declared_area_negative",
            "Declared MPA area cannot be negative.",
            field="declared_area_ha",
        )

    # POL-05: an establishment date cannot lie in the future (today, past and missing are valid). Only a new or
    # changed value is checked, so a record that already holds a later date is not invalidated by an unrelated edit;
    # an Admin edit or an approved proposal that sets the date re-runs this check. "Today" is the Manila calendar day.
    if "date_established" in values:
        date_established = values.get("date_established")
        if (
            isinstance(date_established, date)
            and date_established != getattr(current_mpa, "date_established", None)
            and date_established > timezone.localdate()
        ):
            result.add_error(
                "mpa_date_established_future",
                "Date established cannot be in the future. Enter the documented date (today or earlier), "
                "or leave it blank if it is not recorded.",
                field="date_established",
            )

    return result


def _record_mpa_audit(*, actor, mpa, action, changed_fields, provenance=None):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action=action,
        entity_type="mpa",
        entity_id=mpa.mpa_id,
        mpa=mpa,
        status="Success",
        module="MPA System",
        target_label=mpa.name,
        details=f"{action.replace('_', ' ').capitalize()} for {mpa.name}.",
        metadata={
            "changed_fields": sorted(changed_fields),
            **({"declared_area_provenance": provenance} if provenance else {}),
        },
        created_at=timezone.now(),
    )


@transaction.atomic
def create_mpa(*, actor, **values):
    _validate_metadata(values).raise_if_invalid()
    declared_area_ha = values.get("declared_area_ha")
    now = timezone.now()
    mpa = Mpa.objects.create(
        mpa_id=uuid.uuid4(),
        name=values["name"],
        short_name=values.get("short_name"),
        mpa_type=values["mpa_type"],
        sitio=values.get("sitio"),
        barangay=values.get("barangay"),
        municipality=values.get("municipality"),
        province=values.get("province"),
        declared_area_ha=declared_area_ha,
        location_description=values.get("location_description"),
        status="active",
        date_established=values.get("date_established"),
        public_description=values.get("public_description"),
        public_history=values.get("public_history"),
        created_by=actor,
        archived_at=None,
        archived_by=None,
        archive_reason=None,
        created_at=now,
        updated_at=now,
        deleted_at=None,
    )
    _record_mpa_audit(
        actor=actor,
        mpa=mpa,
        action="mpa_created",
        changed_fields=values,
    )
    invalidate_public_cache_on_commit(PUBLIC_MPA_CACHE_KEY)
    return mpa


@transaction.atomic
def update_mpa(*, mpa_id, actor, provenance=None, **values):
    if not values:
        result = ValidationResult()
        result.add_error("mpa_update_empty", "Provide at least one metadata field to update.")
        result.raise_if_invalid()

    mpa = Mpa.objects.select_for_update().filter(
        mpa_id=mpa_id,
        deleted_at__isnull=True,
    ).first()
    if mpa is None:
        return None
    if mpa.status == "archived" or mpa.archived_at is not None:
        raise ArchivedMpaMetadataConflict(
            "Archived MPA metadata cannot be edited. Reactivate it through the lifecycle workflow first."
        )

    _validate_metadata(values, current_mpa=mpa).raise_if_invalid()
    for field, value in values.items():
        if field in WRITABLE_MPA_FIELDS:
            setattr(mpa, field, value)
    mpa.updated_at = timezone.now()
    mpa.save(update_fields=[*values.keys(), "updated_at"])
    _record_mpa_audit(
        actor=actor,
        mpa=mpa,
        action="mpa_metadata_updated",
        changed_fields=values,
        provenance=provenance,
    )
    invalidate_public_cache_on_commit(PUBLIC_MPA_CACHE_KEY)
    return mpa
