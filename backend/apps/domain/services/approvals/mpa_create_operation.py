"""Phase 2B B4: new MPA creation proposals (``mpa/create``).

The payload is the manual MPA entry payload, validated with
``ManualMpaEntryCreateSerializer``, and approval runs ``create_manual_mpa_entry``
(an atomic command) with the approving Admin as actor. It creates the MPA, a
new or reused ordinance and its link, components, boundary drafts and baseline
ecosystem records in one transaction, and fills ``result_mpa_id``.

Geometry is never published by this approval:

* ``apply_immediately`` is refused in Staff proposals, so every proposed
  geometry becomes a ``draft`` boundary version (never current/verified).
* Those drafts are attributed to the requester (``created_by``), so the Staff
  author can submit them through the existing boundary approval, and an Admin
  can still edit or apply them explicitly. Verification and publication stay
  separate, explicit workflows.

Submission dry-runs the same command in an always-rolled-back savepoint, so
every manual-entry rule (ordinance selection and same-number rules, component
hierarchy, child containment, ecosystem rules) is checked at submission and
again at approval without duplication, and pending proposals leave no rows.

MPA identity: a proposal conflicts with an existing (non-deleted) MPA, or a
pending ``mpa/create`` proposal, when the normalized names match and the
barangay, municipality and province do not contradict each other (a field
blank on either side does not contradict). If all three are present and equal
on both sides it is the same MPA and is refused; otherwise an existing record
needs ``"confirm_distinct_mpa": true``. Same-name MPAs in a different location
are distinct and allowed.
"""

from apps.core.public_cache import PUBLIC_MPA_CACHE_KEY
from apps.domain.models import (
    ApprovalRequest,
    EcosystemRecord,
    Mpa,
    MpaComponentBoundaryVersion,
    Ordinance,
)
from apps.domain.services.boundary_versions import (
    BoundaryVersionConflict,
    _record_boundary_audit as record_boundary_audit,
)
from apps.domain.services.ecosystems import EcosystemRecordConflict
from apps.domain.services.manual_mpa_entry import create_manual_mpa_entry
from apps.domain.services.ordinance_commands import OrdinanceCommandConflict
from apps.domain.services.spatial_components import ComponentMetadataConflict

from .errors import ApprovalRequestConflict, workflow_error
from .handlers import AppliedApproval, approval_context
from .mpa_operations import mpa_record_snapshot
from .proposals import (
    ProposalOperation,
    advisory_xact_lock,
    ProposalTarget,
    dry_run,
    get_proposal_operation,
    register_proposal_operation,
    serializer_payload_validator,
)

CONFIRM_DISTINCT_MPA_KEY = "confirm_distinct_mpa"
LOCATION_FIELDS = ("barangay", "municipality", "province")


def _payload_error(code, message, **details):
    return workflow_error(ApprovalRequestConflict, code, message, **details)


def _validate_payload(payload):
    from apps.api.serializers import ManualMpaEntryCreateSerializer

    data = dict(payload) if isinstance(payload, dict) else payload
    confirm = data.pop(CONFIRM_DISTINCT_MPA_KEY, False) if isinstance(data, dict) else False
    if not isinstance(confirm, bool):
        raise _payload_error(
            "approval_payload_invalid",
            f"{CONFIRM_DISTINCT_MPA_KEY} must be true or false.",
            field=CONFIRM_DISTINCT_MPA_KEY,
        )
    # Refuse the publication bypass before the serializer applies its default.
    components = data.get("components") if isinstance(data, dict) else None
    for index, component in enumerate(components if isinstance(components, list) else []):
        if isinstance(component, dict) and component.get("apply_immediately") not in (None, False):
            raise _payload_error(
                "apply_immediately_not_permitted",
                "A proposal cannot publish boundaries directly. Proposed geometry "
                "becomes a boundary draft that needs separate verification.",
                component_index=index,
            )
    validated = dict(serializer_payload_validator(ManualMpaEntryCreateSerializer)(data))
    validated[CONFIRM_DISTINCT_MPA_KEY] = confirm
    return validated


# --- MPA identity -----------------------------------------------------------------


def _normalize(value):
    return " ".join(value.casefold().split()) if isinstance(value, str) else ""


def identity_relation(proposed, existing):
    """'same', 'possible' or None for two MPA value mappings."""
    if _normalize(proposed.get("name")) != _normalize(existing.get("name")):
        return None
    complete = True
    for field in LOCATION_FIELDS:
        left, right = _normalize(proposed.get(field)), _normalize(existing.get(field))
        if left and right and left != right:
            return None
        if not (left and right):
            complete = False
    return "same" if complete else "possible"


def _lock_identity(mpa_values):
    """Serialize concurrent proposals and approvals for the same MPA name."""
    advisory_xact_lock("mpa_create", _normalize(mpa_values.get("name")))


def _same_name_mpas(name):
    wanted = _normalize(name)
    return sorted(
        (
            row
            for row in Mpa.objects.filter(deleted_at__isnull=True).only(
                "mpa_id", "name", "status", *LOCATION_FIELDS
            )
            if _normalize(row.name) == wanted
        ),
        key=lambda row: str(row.mpa_id),
    )


def _check_existing_identity(mpa_values, *, confirmed):
    same, possible = [], []
    for row in _same_name_mpas(mpa_values.get("name")):
        relation = identity_relation(
            mpa_values, {"name": row.name, **{f: getattr(row, f) for f in LOCATION_FIELDS}}
        )
        if relation == "same":
            same.append(row)
        elif relation == "possible":
            possible.append(row)
    if same:
        raise _payload_error(
            "mpa_duplicate_conflict",
            "An MPA with this name and location already exists. Update or reactivate "
            "that record instead of creating a new one.",
            mpa_ids=[str(row.mpa_id) for row in same],
        )
    if possible and not confirmed:
        raise _payload_error(
            "mpa_identity_confirmation_required",
            "An MPA with this name exists and its location does not rule out a match. "
            f"Confirm that this is a distinct MPA with {CONFIRM_DISTINCT_MPA_KEY}.",
            mpa_ids=[str(row.mpa_id) for row in possible],
        )


def check_new_mpa_identity(mpa_values, *, confirmed=False):
    """Serialize and check a new MPA's identity against existing MPAs.

    Shared by Staff ``mpa/create`` proposals and the Admin manual-entry
    endpoint, so both paths give the same result: an MPA with the same name and
    a fully matching location is refused (``mpa_duplicate_conflict``); a
    same-name MPA whose location does not rule out a match needs
    ``confirm_distinct_mpa``. Call inside the transaction that creates the MPA.
    """
    _lock_identity(mpa_values)
    _check_existing_identity(mpa_values, confirmed=confirmed)


# --- Operation callables ----------------------------------------------------------


def _resolve(*, mpa_id, spatial_component_id, boundary_version_id, ordinance_id, payload):
    if mpa_id or spatial_component_id or boundary_version_id or ordinance_id:
        raise _payload_error(
            "approval_target_mismatch", "A new MPA proposal cannot have an existing target."
        )
    mpa_values = payload["mpa"]
    _lock_identity(mpa_values)
    _check_existing_identity(mpa_values, confirmed=payload[CONFIRM_DISTINCT_MPA_KEY])
    return ProposalTarget(label=f"{mpa_values['name']} (new MPA)")


def _ordinance_state(row):
    return {
        "ordinance_id": str(row.ordinance_id),
        "issuing_body": row.issuing_body,
        "title": row.title,
        "legal_status": row.legal_status,
        "lifecycle_status": row.lifecycle_status,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


def _base(target, *, payload):
    """State the new MPA depends on: same-name MPAs and same-number ordinances."""
    number = _normalize(payload["ordinance"].get("ordinance_number"))
    ordinances = sorted(
        (
            row
            for row in Ordinance.objects.filter(deleted_at__isnull=True)
            if _normalize(row.ordinance_number) == number
        ),
        key=lambda row: str(row.ordinance_id),
    )
    return {
        "same_name_mpas": [
            {"mpa_id": str(row.mpa_id), "status": row.status, **{f: getattr(row, f) for f in LOCATION_FIELDS}}
            for row in _same_name_mpas(payload["mpa"].get("name"))
        ],
        "same_number_ordinances": [_ordinance_state(row) for row in ordinances],
    }


def _duplicate(*, target, payload):
    pending = ApprovalRequest.objects.filter(
        status="pending", request_type="mpa", action="create"
    ).values_list("proposed_payload", flat=True)
    for other in pending:
        other_mpa = other.get("mpa") if isinstance(other, dict) else None
        if isinstance(other_mpa, dict) and identity_relation(payload["mpa"], other_mpa):
            return True
    return False


def _run_entry(payload, actor):
    try:
        return create_manual_mpa_entry(
            actor=actor,
            mpa_values=dict(payload["mpa"]),
            ordinance_values=dict(payload["ordinance"]),
            adoption_date=payload.get("adoption_date"),
            approval_date=payload.get("approval_date"),
            components=payload["components"],
            ecosystems=payload.get("ecosystems", []),
            rules=payload.get("rules", []),
        )
    except (
        OrdinanceCommandConflict,
        ComponentMetadataConflict,
        BoundaryVersionConflict,
        EcosystemRecordConflict,
    ) as exc:
        raise _payload_error("manual_mpa_entry_conflict", str(exc)) from exc
    except ValueError as exc:
        raise _payload_error("approval_payload_invalid", str(exc)) from exc


def _preflight(*, target, payload, requester):
    dry_run(lambda: _run_entry(payload, requester))


def _describe(request):
    payload = request.proposed_payload if isinstance(request.proposed_payload, dict) else {}
    mpa = payload.get("mpa") if isinstance(payload.get("mpa"), dict) else {}
    return f"{mpa['name']} (new MPA)" if mpa.get("name") else "new MPA"


def _apply(*, request, reviewer, payload, target, verification):
    created = _run_entry(payload, reviewer)
    mpa_id = created["mpa_id"]
    component_ids = created["component_ids"]
    drafts = MpaComponentBoundaryVersion.objects.filter(
        spatial_component_id__in=list(component_ids.values())
    )
    # Proposed geometry stays an unpublished draft owned by its author.
    if drafts.exclude(status="draft").exists():
        raise _payload_error(
            "proposal_publication_conflict",
            "A new MPA proposal produced a non-draft boundary version.",
        )
    drafts.update(created_by=request.requester_id)
    # Make the ownership hand-over explicit in each draft's audit history:
    # actor = approving Admin, approval_requester_id = Staff author (added by
    # the proposal audit scope), changed_fields.created_by = final owner.
    for draft in drafts.select_related("spatial_component").order_by("boundary_version_id"):
        record_boundary_audit(
            actor=reviewer,
            component=draft.spatial_component,
            version=draft,
            action="boundary_draft_owner_assigned",
            fields={"created_by": str(request.requester_id)},
            metadata={
                "previous_created_by": str(reviewer.pk),
                "owner_basis": "proposal_requester",
                "status": draft.status,
                "verification_status": draft.verification_status,
            },
        )
    mpa = Mpa.objects.get(pk=mpa_id)
    ordinance = Ordinance.objects.get(pk=created["ordinance_id"])
    existing_id = payload["ordinance"].get("existing_ordinance_id")
    approved = {
        "mpa": mpa_record_snapshot(mpa),
        "ordinance": {
            "ordinance_id": str(ordinance.ordinance_id),
            "ordinance_number": ordinance.ordinance_number,
            "reused_existing": existing_id is not None
            and str(existing_id) == str(ordinance.ordinance_id),
        },
        "component_ids": {key: str(value) for key, value in component_ids.items()},
        "boundary_drafts": [
            {
                "boundary_version_id": str(row.boundary_version_id),
                "spatial_component_id": str(row.spatial_component_id),
                "status": row.status,
                "verification_status": row.verification_status,
                "created_by": str(request.requester_id),
            }
            for row in drafts.order_by("spatial_component_id", "boundary_version_id")
        ],
        "ecosystem_record_ids": sorted(
            str(pk)
            for pk in EcosystemRecord.objects.filter(mpa_id=mpa_id).values_list(
                "ecosystem_record_id", flat=True
            )
        ),
    }
    context = approval_context(
        request,
        result={"mpa_id": str(mpa_id), "name": mpa.name},
        label=mpa.name,
        mpa_id=mpa_id,
        ordinance_id=ordinance.ordinance_id,
    )
    context["result_id"] = mpa_id
    return AppliedApproval(result_mpa_id=mpa_id, approved_snapshot=approved, context=context)


MPA_CREATE_PROPOSAL = ProposalOperation(
    request_type="mpa",
    action="create",
    validate_payload=_validate_payload,
    resolve_target=_resolve,
    base_snapshot=_base,
    apply=_apply,
    find_duplicate=_duplicate,
    describe=_describe,
    preflight=_preflight,
    public_cache_keys=(PUBLIC_MPA_CACHE_KEY,),
)


def register_mpa_create_proposal_operation():
    """Register the B4 operation once per process (called from DomainConfig.ready)."""
    if get_proposal_operation("mpa", "create") is not MPA_CREATE_PROPOSAL:
        register_proposal_operation(MPA_CREATE_PROPOSAL)
