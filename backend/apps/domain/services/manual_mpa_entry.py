import uuid

from django.db import transaction

from apps.domain.models import Ordinance, OrdinanceDate
from apps.domain.services.boundary_versions import (
    apply_boundary_as_admin,
    create_boundary_draft,
)
from apps.domain.services.ecosystems import create_ecosystem_record
from apps.domain.services.mpas import create_mpa
from apps.domain.services.ordinance_commands import (
    OrdinanceCommandConflict,
    associate_ordinance_with_mpa_from_manual_entry,
    create_ordinance,
)
from apps.domain.services.spatial_components import create_spatial_component


def _normalize_legal_identity(value):
    return " ".join(value.casefold().split())


def _existing_ordinance_conflicts(ordinance, *, title, adoption_date, approval_date):
    conflicts = []
    if _normalize_legal_identity(ordinance.title) != _normalize_legal_identity(title):
        conflicts.append("title")

    requested_dates = {
        "adoption": adoption_date,
        "approval": approval_date,
    }
    role_aliases = {"adopted": "adoption", "approved": "approval"}
    existing_dates = {}
    for row in OrdinanceDate.objects.filter(ordinance=ordinance):
        role = role_aliases.get(row.date_role, row.date_role)
        if role in requested_dates:
            existing_dates.setdefault(role, set()).add(row.date_value)
    for role, requested in requested_dates.items():
        if requested is not None and existing_dates.get(role) and requested not in existing_dates[role]:
            conflicts.append(f"{role} date")
        if len(existing_dates.get(role, ())) > 1:
            conflicts.append(f"{role} dates")
    return conflicts


_RECORDED_DATE_LABELS = {"date_enacted": "enacted date", "effectivity_date": "effectivity date"}


def _reused_ordinance_date_conflicts(ordinance, ordinance_values):
    """
    Enacted and effectivity dates supplied for an Ordinance that is being reused (UX-11B). They take no part in identity matching;
    they are only checked against the stored record, which stays authoritative: a supplied date that differs from the stored one, or
    that the stored record does not have, is refused (never overwritten or silently filled in). A date left blank is not a conflict.
    """
    conflicts = []
    for field, label in _RECORDED_DATE_LABELS.items():
        supplied = ordinance_values.get(field)
        if supplied is not None and getattr(ordinance, field) != supplied:
            conflicts.append(label)
    return conflicts


def _resolve_existing_ordinance(
    *,
    ordinance_values,
    adoption_date,
    approval_date,
    has_rules,
):
    number = _normalize_legal_identity(ordinance_values["ordinance_number"])
    issuing_body = _normalize_legal_identity(ordinance_values["issuing_body"])
    number_matches = [
        row.ordinance_id
        for row in Ordinance.objects.filter(
            deleted_at__isnull=True,
            lifecycle_status="active",
        ).only("ordinance_id", "ordinance_number")
        if _normalize_legal_identity(row.ordinance_number) == number
    ]
    candidates = list(
        Ordinance.objects.select_for_update()
        .filter(ordinance_id__in=number_matches)
        .order_by("created_at", "ordinance_id")
    )
    identity_matches = [
        row for row in candidates
        if _normalize_legal_identity(row.issuing_body) == issuing_body
    ]
    selected_id = ordinance_values.get("existing_ordinance_id")
    if selected_id is not None:
        selected = next((row for row in candidates if row.pk == selected_id), None)
        if selected is None:
            raise OrdinanceCommandConflict(
                "The selected Ordinance must match the entered Ordinance number."
            )
        if has_rules:
            raise OrdinanceCommandConflict(
                "Rules cannot be added while linking an existing Ordinance. "
                "Use the Ordinance correction workflow to change its legal content."
            )
        return selected

    if len(identity_matches) > 1:
        raise OrdinanceCommandConflict(
            "More than one registered Ordinance matches this number and issuing body. "
            "Select the intended existing Ordinance."
        )
    if identity_matches:
        existing = identity_matches[0]
        conflicts = _existing_ordinance_conflicts(
            existing,
            title=ordinance_values["title"],
            adoption_date=adoption_date,
            approval_date=approval_date,
        )
        if conflicts:
            if ordinance_values.get("confirm_distinct_instrument", False):
                return None
            fields = ", ".join(conflicts)
            raise OrdinanceCommandConflict(
                f"An Ordinance with this number and issuing body already exists, "
                f"but its {fields} differ. Select the existing record to use it, "
                "correct the registered record through the Ordinance correction workflow, "
                "or explicitly confirm this is a legally distinct instrument."
            )
        if has_rules:
            raise OrdinanceCommandConflict(
                "An existing Ordinance matches this legal basis. Select it to link the MPA; "
                "its rules cannot be silently replaced or appended."
            )
        return existing

    if candidates and not ordinance_values.get("confirm_distinct_instrument", False):
        raise OrdinanceCommandConflict(
            "An Ordinance with this number exists under a different issuing body. "
            "Confirm that this is a legally distinct instrument before registering it."
        )
    return None


@transaction.atomic
def create_manual_mpa_entry(
    *,
    actor,
    mpa_values,
    ordinance_values,
    adoption_date=None,
    approval_date=None,
    components,
    ecosystems=(),
    rules=(),
):
    ordinance_values = dict(ordinance_values)
    existing_ordinance_id = ordinance_values.pop("existing_ordinance_id", None)
    confirm_distinct_instrument = ordinance_values.pop(
        "confirm_distinct_instrument", False
    )
    if existing_ordinance_id is not None:
        ordinance_values["existing_ordinance_id"] = existing_ordinance_id
    ordinance_values["confirm_distinct_instrument"] = confirm_distinct_instrument
    ordinance = _resolve_existing_ordinance(
        ordinance_values=ordinance_values,
        adoption_date=adoption_date,
        approval_date=approval_date,
        has_rules=bool(rules),
    )
    reused_ordinance = ordinance is not None
    ordinance_values.pop("existing_ordinance_id", None)
    ordinance_values.pop("confirm_distinct_instrument", None)
    if reused_ordinance:
        date_conflicts = _reused_ordinance_date_conflicts(ordinance, ordinance_values)
        if date_conflicts:
            raise OrdinanceCommandConflict(
                f"The existing Ordinance {ordinance.ordinance_number} has a different recorded "
                f"{' and '.join(date_conflicts)} (or none). Leave the date blank to link this Ordinance, or change the "
                "registered record through the Ordinance correction workflow."
            )

    mpa = create_mpa(actor=actor, **mpa_values)
    if ordinance is None:
        ordinance = create_ordinance(
            actor=actor,
            metadata=ordinance_values,
            mpa_associations=[{
                "mpa_id": mpa.mpa_id,
                "relationship_scope": "primary",
                "is_primary": True,
            }],
            rules=rules,
        )
    else:
        if existing_ordinance_id is not None and ordinance.pk != existing_ordinance_id:
            raise OrdinanceCommandConflict(
                "The selected Ordinance changed while the entry was being submitted."
            )
        associate_ordinance_with_mpa_from_manual_entry(
            ordinance_id=ordinance.ordinance_id,
            mpa_id=mpa.mpa_id,
            actor=actor,
            relationship_scope="primary",
            is_primary=True,
        )

    if not reused_ordinance:
        for role, value in (("adoption", adoption_date), ("approval", approval_date)):
            if value is not None:
                OrdinanceDate.objects.create(
                    ordinance_date_id=uuid.uuid4(),
                    ordinance=ordinance,
                    date_role=role,
                    date_value=value,
                    source_document=None,
                    source_page=None,
                    verification_status="unreviewed",
                    provenance=None,
                )

    by_key = {item["client_key"]: item for item in components}
    pending = dict(by_key)
    created_components = {}
    created_ids = {}
    created_boundary_versions = {}
    while pending:
        ready = [
            item for item in pending.values()
            if item.get("parent_client_key") is None
            or item["parent_client_key"] in created_components
        ]
        if not ready:
            raise ValueError("Component hierarchy could not be resolved.")
        for values in ready:
            parent_key = values.get("parent_client_key")
            component = create_spatial_component(
                mpa_id=mpa.mpa_id,
                actor=actor,
                establishing_ordinance_id=ordinance.ordinance_id,
                name=values["name"],
                component_type=values["component_type"],
                parent_component_id=(
                    created_components[parent_key].spatial_component_id
                    if parent_key is not None
                    else None
                ),
                display_order=values["display_order"],
            )
            created_components[values["client_key"]] = component
            created_ids[values["client_key"]] = component.spatial_component_id
            pending.pop(values["client_key"])

            geometry = values.get("geometry")
            coordinate_source = values.get("coordinate_source")
            declared_area = values.get("declared_area_ha")
            if geometry is not None or coordinate_source is not None or declared_area is not None:
                parent_version = (
                    created_boundary_versions.get(parent_key)
                    if parent_key is not None
                    else None
                )
                boundary_values = {
                    "component_id": component.spatial_component_id,
                    "actor": actor,
                    "geometry": geometry,
                    "source_ordinance_id": ordinance.ordinance_id,
                    "declared_area_ha": declared_area,
                    "coordinate_source": coordinate_source,
                }
                if values.get("apply_immediately"):
                    version = apply_boundary_as_admin(**boundary_values)
                else:
                    version = create_boundary_draft(
                        **boundary_values,
                        parent_geometry=(
                            parent_version.geometry
                            if parent_version is not None
                            else None
                        ),
                    )
                if version is not None:
                    created_boundary_versions[values["client_key"]] = version

    for values in ecosystems:
        create_ecosystem_record(
            mpa_id=mpa.mpa_id,
            actor=actor,
            record_kind="baseline",
            **values,
        )

    return {
        "mpa_id": mpa.mpa_id,
        "ordinance_id": ordinance.ordinance_id,
        "component_ids": created_ids,
    }
