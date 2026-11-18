"""Phase 2B B2: MPA metadata and spatial component proposals.

Registers three proposal operations on the B1 framework:

* ``mpa/update`` - MPA metadata change, applied with ``update_mpa``;
* ``mpa_component/create`` - new component metadata, applied with
  ``create_spatial_component`` (geometry is added later as a boundary draft);
* ``mpa_component/update`` - component metadata or parent change, applied
  with ``update_spatial_component``.

Payloads are validated with the same strict API write serializers the Admin
endpoints use, plus the commands' own metadata validation. Targets are locked
and re-checked at submission and at approval: active (non-archived,
non-deleted) MPA, active component, same-MPA parent without cycles, and, for a
parent change, containment of the component's current boundary within the new
parent's current boundary. Base snapshots cover every writable field plus
lifecycle state, so any later change makes the proposal stale.

A change to ``declared_area_ha`` must carry ``declared_area_source`` (a
justification plus a linked source ordinance and/or written reference); it is
recorded as provenance on approval. Component operations are checked for
public visibility impact at approval (``visibility.py``).

Lock order follows the existing commands (parent, then MPA for create;
component, then MPA, then new parent for update) to avoid deadlocks with the
Admin direct paths.
"""

import uuid

from apps.core.public_cache import PUBLIC_MPA_CACHE_KEY
from apps.domain.models import (
    ApprovalRequest,
    Mpa,
    MpaSpatialComponent,
    Ordinance,
    OrdinanceMpa,
)
from apps.domain.selectors.legal import legal_effects_for_ordinances
from apps.domain.services.errors import (
    LifecycleValidationError,
    SpatialValidationError,
)
from apps.domain.services.lifecycle import validate_component_parent_assignment
from apps.domain.services.mpas import (
    WRITABLE_MPA_FIELDS,
    ArchivedMpaMetadataConflict,
    _validate_metadata as validate_mpa_metadata,
    update_mpa,
)
from apps.domain.services.spatial_components import (
    WRITABLE_COMPONENT_FIELDS,
    ComponentMetadataConflict,
    _validate_component_metadata as validate_component_metadata,
    create_spatial_component,
    update_spatial_component,
    validate_parent_change_containment,
)

from .errors import ApprovalRequestConflict, workflow_error
from .handlers import AppliedApproval, approval_context
from .proposals import (
    ProposalOperation,
    ProposalTarget,
    get_proposal_operation,
    json_value,
    register_proposal_operation,
    serializer_payload_validator,
)


def _api_serializer_validator(serializer_name):
    """Validate with an API write serializer, imported lazily.

    The serializers live in ``apps.api``, which depends on the domain app, so
    they are resolved at call time rather than at import time.
    """

    def validate(payload):
        from apps.api import serializers as api_serializers

        serializer_class = getattr(api_serializers, serializer_name)
        return serializer_payload_validator(serializer_class)(payload)

    return validate


# --- Snapshots ----------------------------------------------------------------


_json_value = json_value


def _snapshot(instance, fields):
    return {field: _json_value(getattr(instance, field)) for field in fields}


MPA_SNAPSHOT_FIELDS = (
    "mpa_id",
    *sorted(WRITABLE_MPA_FIELDS),
    "status",
    "archived_at",
    "archived_by_id",
    "archive_reason",
    "deleted_at",
    "updated_at",
)
MPA_STATE_FIELDS = ("mpa_id", "status", "archived_at", "deleted_at")
COMPONENT_SNAPSHOT_FIELDS = (
    "spatial_component_id",
    "mpa_id",
    *sorted(WRITABLE_COMPONENT_FIELDS),
    "status",
    "retired_at",
    "retired_by_id",
    "retirement_reason",
    "updated_at",
)
COMPONENT_STATE_FIELDS = (
    "spatial_component_id",
    "mpa_id",
    "parent_component_id",
    "status",
    "retired_at",
)


def mpa_record_snapshot(mpa):
    return _snapshot(mpa, MPA_SNAPSHOT_FIELDS)


def component_record_snapshot(component):
    return _snapshot(component, COMPONENT_SNAPSHOT_FIELDS)


# --- Target checks ------------------------------------------------------------


def _target_mismatch(message):
    return workflow_error(ApprovalRequestConflict, "approval_target_mismatch", message)


def _target_missing(message):
    return workflow_error(ApprovalRequestConflict, "approval_target_missing", message)


def _locked_mpa(mpa_id):
    mpa = Mpa.objects.select_for_update().filter(pk=mpa_id).first()
    if mpa is None or mpa.deleted_at is not None:
        raise _target_missing("The target MPA does not exist.")
    return mpa


def _require_active_mpa(mpa, message):
    if mpa.status != "active" or mpa.archived_at is not None:
        raise workflow_error(
            ApprovalRequestConflict, "mpa_not_active_conflict", message, status=mpa.status
        )


def _same_id(left, right):
    if left is None or right is None:
        return left is None and right is None
    return str(left) == str(right)


def _command_conflict(exc):
    return workflow_error(ApprovalRequestConflict, "target_state_conflict", str(exc))


# --- mpa/update ---------------------------------------------------------------


# A change to the declared legal area must carry a justification and a source:
#   "declared_area_source": {
#       "justification": "...",                # required
#       "source_ordinance_id": "<uuid>",       # and/or
#       "source_reference": "written citation" # (at least one source)
#   }
# The source ordinance must exist, be lifecycle-active, legally operative
# (active or amended) and linked to the MPA. A written reference is recorded as
# unverified provenance; approval does not verify it.
DECLARED_AREA_SOURCE_KEY = "declared_area_source"
_DECLARED_AREA_SOURCE_FIELDS = frozenset(
    {"justification", "source_ordinance_id", "source_reference"}
)
_OPERATIVE_LEGAL_STATUSES = frozenset({"active", "amended"})


def _payload_error(message, **details):
    return workflow_error(
        ApprovalRequestConflict, "approval_payload_invalid", message, **details
    )


def _trimmed_text(value, *, field, max_length):
    if not isinstance(value, str) or not value.strip():
        raise _payload_error(f"{field} must be non-empty text.", field=field)
    if len(value.strip()) > max_length:
        raise _payload_error(
            f"{field} must be {max_length} characters or fewer.", field=field
        )
    return value.strip()


def _validate_declared_area_source(value):
    field = DECLARED_AREA_SOURCE_KEY
    if not isinstance(value, dict):
        raise _payload_error("declared_area_source must be an object.", field=field)
    unknown = sorted(set(value) - _DECLARED_AREA_SOURCE_FIELDS)
    if unknown:
        raise _payload_error(
            "declared_area_source contains unsupported fields.",
            field=field,
            unsupported_fields=unknown,
        )
    justification = _trimmed_text(
        value.get("justification"), field=f"{field}.justification", max_length=4000
    )
    ordinance_id = value.get("source_ordinance_id")
    if ordinance_id is not None:
        try:
            ordinance_id = uuid.UUID(str(ordinance_id))
        except ValueError as exc:
            raise _payload_error(
                "source_ordinance_id must be a valid UUID.",
                field=f"{field}.source_ordinance_id",
            ) from exc
    reference = value.get("source_reference")
    if reference is not None:
        reference = _trimmed_text(
            reference, field=f"{field}.source_reference", max_length=2000
        )
    if ordinance_id is None and reference is None:
        raise _payload_error(
            "Provide a linked source ordinance or a written source reference.",
            field=field,
        )
    return {
        "justification": justification,
        "source_ordinance_id": ordinance_id,
        "source_reference": reference,
    }


def _validate_mpa_update_payload(payload):
    data = dict(payload) if isinstance(payload, dict) else payload
    source = data.pop(DECLARED_AREA_SOURCE_KEY, None) if isinstance(data, dict) else None
    validated = dict(_api_serializer_validator("MpaUpdateSerializer")(data))
    if source is not None:
        validated[DECLARED_AREA_SOURCE_KEY] = _validate_declared_area_source(source)
    return validated


def _mpa_changes(payload):
    return {key: value for key, value in payload.items() if key != DECLARED_AREA_SOURCE_KEY}


def _derived_effect_problem(ordinance_id, mpa_id):
    """The recorded status is not maintained from legal relationships, so also refuse a source that an effective
    replacement or repeal (among this MPA's own ordinances, as of today) has already superseded. A future-dated event does
    not count until its effective date. Fail safe: an ambiguous outcome is refused too, because legal evidence must not rest
    on an ordinance whose standing cannot be determined (conflicting replacements/repeals, which supersede it either way, or
    a relationship cycle)."""
    effect = legal_effects_for_ordinances([ordinance_id], mpa_id=mpa_id).get(str(ordinance_id))
    if effect and effect["state"] == "ambiguous":
        reason = {
            "conflicting_terminal_relationships": "more than one effective replacement or repeal is recorded for it",
            "effect_relationship_cycle": "its legal relationships form a cycle",
        }.get(effect["ambiguity_reason"], "its legal relationships do not give a single outcome")
        return f"The source ordinance's legal standing for this MPA is ambiguous ({reason}); resolve it before citing it as a source."
    if not effect or effect["state"] not in ("replaced", "repealed"):
        return None
    by = next(
        (item for item in effect["effects"]
         if item["direction"] == "incoming" and item["status"] == "effective"
         and item["relationship_type"] in ("replaces", "repeals")),
        None,
    )
    reference = ""
    if by is not None:
        when = f" effective {by['effective_date']}" if by["effective_date"] else ""
        reference = f" by Ordinance {by['other_ordinance']['ordinance_number']}{when}"
    return f"The source ordinance has been {effect['state']}{reference} for this MPA and is no longer operative."


def _check_source_ordinance(ordinance_id, mpa_id):
    # Read without a row lock: ordinance commands lock the ordinance before the
    # MPA, so locking here (after the MPA) could deadlock. The check runs again
    # inside the approval transaction.
    ordinance = Ordinance.objects.filter(pk=ordinance_id).first()
    problem = None
    if ordinance is None or ordinance.deleted_at is not None:
        problem = "The source ordinance does not exist."
    elif ordinance.lifecycle_status != "active":
        problem = "The source ordinance is retired."
    elif ordinance.legal_status not in _OPERATIVE_LEGAL_STATUSES:
        problem = f"The source ordinance is {ordinance.legal_status} and no longer operative."
    elif not OrdinanceMpa.objects.filter(ordinance_id=ordinance_id, mpa_id=mpa_id).exists():
        problem = "The source ordinance is not linked to this MPA."
    else:
        problem = _derived_effect_problem(ordinance_id, mpa_id)
    if problem is not None:
        raise workflow_error(
            ApprovalRequestConflict,
            "declared_area_source_ordinance_invalid",
            problem,
            source_ordinance_id=str(ordinance_id),
        )
    return ordinance


def direct_edit_declared_area_provenance(source, *, mpa, new_value):
    """Admin direct edits follow the proposal rule for the declared legal area.

    Returns the provenance to audit, or None when the value does not change.
    Raises ``declared_area_source_required`` when it changes without a source.
    """
    if new_value == mpa.declared_area_ha:
        return None
    if source is None:
        raise workflow_error(
            ApprovalRequestConflict,
            "declared_area_source_required",
            "Changing the declared legal area requires a justification and a supporting "
            "source (a linked source ordinance or a written reference).",
            field="declared_area_ha",
        )
    validated = _validate_declared_area_source(source)
    if validated["source_ordinance_id"] is not None:
        _check_source_ordinance(validated["source_ordinance_id"], mpa.mpa_id)
    ordinance_id = validated["source_ordinance_id"]
    return {
        "field": "declared_area_ha",
        "previous_value": _json_value(mpa.declared_area_ha),
        "approved_value": _json_value(new_value),
        "justification": validated["justification"],
        "source_ordinance_id": str(ordinance_id) if ordinance_id else None,
        "source_ordinance_number": (
            Ordinance.objects.filter(pk=ordinance_id).values_list("ordinance_number", flat=True).first()
            if ordinance_id
            else None
        ),
        "source_reference": validated["source_reference"],
        "source_reference_verification": "unverified" if validated["source_reference"] else None,
    }


def _resolve_mpa_update(*, mpa_id, spatial_component_id, boundary_version_id, ordinance_id, payload):
    if mpa_id is None or spatial_component_id or boundary_version_id or ordinance_id:
        raise _target_mismatch("An MPA update proposal requires only an MPA target.")
    mpa = _locked_mpa(mpa_id)
    _require_active_mpa(
        mpa,
        "Archived MPA metadata cannot be changed. Reactivate it through the lifecycle workflow first.",
    )
    changes = _mpa_changes(payload)
    validate_mpa_metadata(changes, current_mpa=mpa).raise_if_invalid()
    source = payload.get(DECLARED_AREA_SOURCE_KEY)
    if (
        "declared_area_ha" in changes
        and changes["declared_area_ha"] != mpa.declared_area_ha
        and source is None
    ):
        raise workflow_error(
            ApprovalRequestConflict,
            "declared_area_source_required",
            "Changing the declared legal area requires a justification and a supporting "
            "source (a linked source ordinance or a written reference).",
            field="declared_area_ha",
        )
    if source is not None and source["source_ordinance_id"] is not None:
        _check_source_ordinance(source["source_ordinance_id"], mpa.mpa_id)
    return ProposalTarget(mpa_id=mpa.mpa_id, label=mpa.name)


def _mpa_update_base(target, *, payload):
    return mpa_record_snapshot(Mpa.objects.get(pk=target.mpa_id))


def _declared_area_provenance(request, payload, approved):
    source = payload.get(DECLARED_AREA_SOURCE_KEY)
    if source is None:
        return None
    ordinance_id = source["source_ordinance_id"]
    previous = request.previous_snapshot if isinstance(request.previous_snapshot, dict) else {}
    return {
        "field": "declared_area_ha",
        "previous_value": previous.get("declared_area_ha"),
        "approved_value": approved.get("declared_area_ha"),
        "justification": source["justification"],
        "source_ordinance_id": str(ordinance_id) if ordinance_id else None,
        "source_ordinance_number": (
            Ordinance.objects.filter(pk=ordinance_id)
            .values_list("ordinance_number", flat=True)
            .first()
            if ordinance_id
            else None
        ),
        "source_ordinance_checks": (
            "exists, lifecycle active, legally operative, linked to MPA"
            if ordinance_id
            else None
        ),
        "source_reference": source["source_reference"],
        # Approval reviews the proposal; it does not verify a written citation.
        "source_reference_verification": (
            "unverified" if source["source_reference"] else None
        ),
    }


def _apply_mpa_update(*, request, reviewer, payload, target, verification):
    try:
        updated = update_mpa(mpa_id=target.mpa_id, actor=reviewer, **_mpa_changes(payload))
    except ArchivedMpaMetadataConflict as exc:
        raise _command_conflict(exc) from exc
    if updated is None:
        raise _target_missing("The target MPA no longer exists.")
    mpa = Mpa.objects.get(pk=updated.mpa_id)
    approved = mpa_record_snapshot(mpa)
    context = approval_context(request, result=approved, label=mpa.name, mpa_id=mpa.mpa_id)
    provenance = _declared_area_provenance(request, payload, approved)
    if provenance is not None:
        context["provenance"] = provenance
    return AppliedApproval(
        result_mpa_id=mpa.mpa_id,
        approved_snapshot=approved,
        context=context,
    )


# --- mpa_component/create -----------------------------------------------------


def _resolve_component_create(
    *, mpa_id, spatial_component_id, boundary_version_id, ordinance_id, payload
):
    if mpa_id is None or spatial_component_id or boundary_version_id or ordinance_id:
        raise _target_mismatch("A component create proposal requires only an MPA target.")
    values = dict(payload)
    validate_component_metadata(values).raise_if_invalid()
    parent_id = values.get("parent_component_id")
    if parent_id is not None:
        MpaSpatialComponent.objects.select_for_update().filter(pk=parent_id).first()
    mpa = _locked_mpa(mpa_id)
    _require_active_mpa(mpa, "Components can only be proposed for an active MPA.")
    validate_component_parent_assignment(
        component_id=None, proposed_parent_id=parent_id, mpa_id=mpa.mpa_id
    ).raise_if_invalid(LifecycleValidationError)
    return ProposalTarget(mpa_id=mpa.mpa_id, label=f"{values['name']} (new component)")


def _component_create_base(target, *, payload):
    mpa = Mpa.objects.get(pk=target.mpa_id)
    parent_id = payload.get("parent_component_id")
    parent = (
        MpaSpatialComponent.objects.filter(pk=parent_id).first()
        if parent_id is not None
        else None
    )
    return {
        "mpa": _snapshot(mpa, MPA_STATE_FIELDS),
        "parent": _snapshot(parent, COMPONENT_STATE_FIELDS) if parent else None,
    }


def _normalized_name(value):
    return value.strip().casefold() if isinstance(value, str) else None


def _duplicate_component_create(*, target, payload):
    name = _normalized_name(payload.get("name"))
    parent_id = payload.get("parent_component_id")
    pending = ApprovalRequest.objects.filter(
        status="pending",
        request_type="mpa_component",
        action="create",
        target_mpa_id=target.mpa_id,
    ).values_list("proposed_payload", flat=True)
    for other in pending:
        if not isinstance(other, dict):
            continue
        if _normalized_name(other.get("name")) == name and _same_id(
            other.get("parent_component_id") or None, parent_id
        ):
            return True
    return False


def _describe_component_create(request):
    payload = request.proposed_payload if isinstance(request.proposed_payload, dict) else {}
    name = payload.get("name")
    return f"{name} (new component)" if isinstance(name, str) and name.strip() else "new component"


def _apply_component_create(*, request, reviewer, payload, target, verification):
    try:
        created = create_spatial_component(mpa_id=target.mpa_id, actor=reviewer, **payload)
    except ComponentMetadataConflict as exc:
        raise _command_conflict(exc) from exc
    if created is None:
        raise _target_missing("The target MPA no longer exists.")
    component = MpaSpatialComponent.objects.get(pk=created.spatial_component_id)
    approved = component_record_snapshot(component)
    context = approval_context(
        request,
        result=approved,
        label=component.name,
        mpa_id=component.mpa_id,
        component_id=component.spatial_component_id,
    )
    context["result_id"] = component.spatial_component_id
    return AppliedApproval(
        result_spatial_component_id=component.spatial_component_id,
        approved_snapshot=approved,
        context=context,
    )


# --- mpa_component/update -----------------------------------------------------


def _resolve_component_update(
    *, mpa_id, spatial_component_id, boundary_version_id, ordinance_id, payload
):
    if spatial_component_id is None or boundary_version_id or ordinance_id:
        raise _target_mismatch("A component update proposal requires a component target.")
    component = (
        MpaSpatialComponent.objects.select_for_update()
        .filter(pk=spatial_component_id)
        .first()
    )
    if component is None:
        raise _target_missing("The target component does not exist.")
    if mpa_id is not None and not _same_id(mpa_id, component.mpa_id):
        raise _target_mismatch("The MPA target does not match the component's MPA.")
    mpa = _locked_mpa(component.mpa_id)
    _require_active_mpa(mpa, "Components can only be changed for an active MPA.")
    if component.status != "active" or component.retired_at is not None:
        raise workflow_error(
            ApprovalRequestConflict,
            "component_retired_conflict",
            "Retired component metadata is read-only. Use the lifecycle workflow for reactivation.",
        )
    values = dict(payload)
    validate_component_metadata(values, current_component=component).raise_if_invalid()
    if "parent_component_id" in values and not _same_id(
        values["parent_component_id"], component.parent_component_id
    ):
        new_parent_id = values["parent_component_id"]
        if new_parent_id is not None:
            MpaSpatialComponent.objects.select_for_update().filter(pk=new_parent_id).first()
        validate_component_parent_assignment(
            component_id=component.spatial_component_id,
            proposed_parent_id=new_parent_id,
            mpa_id=component.mpa_id,
        ).raise_if_invalid(LifecycleValidationError)
        validate_parent_change_containment(component, new_parent_id).raise_if_invalid(
            SpatialValidationError
        )
    return ProposalTarget(
        mpa_id=component.mpa_id,
        spatial_component_id=component.spatial_component_id,
        label=component.name,
    )


def _component_update_base(target, *, payload):
    return {
        "component": component_record_snapshot(
            MpaSpatialComponent.objects.get(pk=target.spatial_component_id)
        ),
        "mpa": _snapshot(Mpa.objects.get(pk=target.mpa_id), MPA_STATE_FIELDS),
    }


def _apply_component_update(*, request, reviewer, payload, target, verification):
    try:
        updated = update_spatial_component(
            component_id=target.spatial_component_id, actor=reviewer, **payload
        )
    except ComponentMetadataConflict as exc:
        raise _command_conflict(exc) from exc
    if updated is None:
        raise _target_missing("The target component no longer exists.")
    component = MpaSpatialComponent.objects.get(pk=updated.spatial_component_id)
    approved = component_record_snapshot(component)
    context = approval_context(
        request,
        result=approved,
        label=component.name,
        mpa_id=component.mpa_id,
        component_id=component.spatial_component_id,
    )
    context["result_id"] = component.spatial_component_id
    return AppliedApproval(
        result_spatial_component_id=component.spatial_component_id,
        approved_snapshot=approved,
        context=context,
    )


# --- Registration -------------------------------------------------------------

MPA_UPDATE_PROPOSAL = ProposalOperation(
    request_type="mpa",
    action="update",
    validate_payload=_validate_mpa_update_payload,
    resolve_target=_resolve_mpa_update,
    base_snapshot=_mpa_update_base,
    apply=_apply_mpa_update,
    public_cache_keys=(PUBLIC_MPA_CACHE_KEY,),
)

COMPONENT_CREATE_PROPOSAL = ProposalOperation(
    request_type="mpa_component",
    action="create",
    validate_payload=_api_serializer_validator("SpatialComponentCreateSerializer"),
    resolve_target=_resolve_component_create,
    base_snapshot=_component_create_base,
    apply=_apply_component_create,
    find_duplicate=_duplicate_component_create,
    describe=_describe_component_create,
    public_cache_keys=(PUBLIC_MPA_CACHE_KEY,),
    checks_public_visibility=True,
)

COMPONENT_UPDATE_PROPOSAL = ProposalOperation(
    request_type="mpa_component",
    action="update",
    validate_payload=_api_serializer_validator("SpatialComponentUpdateSerializer"),
    resolve_target=_resolve_component_update,
    base_snapshot=_component_update_base,
    apply=_apply_component_update,
    public_cache_keys=(PUBLIC_MPA_CACHE_KEY,),
    checks_public_visibility=True,
)

MPA_PROPOSAL_OPERATIONS = (
    MPA_UPDATE_PROPOSAL,
    COMPONENT_CREATE_PROPOSAL,
    COMPONENT_UPDATE_PROPOSAL,
)


def register_mpa_proposal_operations():
    """Register B2 operations once per process (called from DomainConfig.ready)."""
    for operation in MPA_PROPOSAL_OPERATIONS:
        if get_proposal_operation(operation.request_type, operation.action) is operation:
            continue
        register_proposal_operation(operation)
