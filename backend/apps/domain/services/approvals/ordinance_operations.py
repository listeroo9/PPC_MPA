"""Phase 2B B3: ordinance creation and correction proposals.

Registers two proposal operations on the B1 framework:

* ``ordinance/create`` - a new ordinance aggregate, validated with
  ``OrdinanceAggregateWriteSerializer`` and applied with ``create_ordinance``;
  approval fills ``result_ordinance_id``.
* ``ordinance/update`` - a correction of an existing ordinance, validated with
  ``OrdinanceCorrectionSerializer`` (correction reason and source required)
  and applied with ``correct_ordinance``.

Most ordinance rules (verified source documents, rule/section ownership, rule
scope, MPA association dependencies, the primary-ordinance guard) live inside
those commands. Submission therefore dry-runs the real command in a savepoint
that is always rolled back (``preflight``), and approval re-applies it for real,
so every rule is checked at both points without being duplicated and pending
proposals never leave rows in ordinance tables.

Ordinance numbers: the database does not enforce uniqueness and
``create_ordinance`` allows legally distinct instruments to share a number.
Proposals follow the manual MPA entry convention: a number already used by an
active ordinance with the same issuing body and title is refused as the same
instrument (correct it instead); any other reuse of an active number needs
``"confirm_distinct_instrument": true`` in the proposal.

Caches: the public MPA projection contains no ordinance data, and research
responses are not server-cached (Phase 2B B1 finding), so approving these
proposals invalidates no cache.
"""

from django.db.models import Q

from apps.domain.models import (
    ApprovalRequest,
    Mpa,
    MpaSpatialComponent,
    Ordinance,
    OrdinanceDate,
    OrdinanceMpa,
    OrdinanceRelationship,
    OrdinanceRule,
    OrdinanceSection,
    SourceDocument,
)
from apps.domain.services.errors import LegalValidationError
from apps.domain.services.legal_date_integrity import LEGAL_DATE_CODES
from apps.domain.services.ordinance_commands import (
    OrdinanceCommandConflict,
    correct_ordinance,
    create_ordinance,
)

from .errors import ApprovalRequestConflict, workflow_error
from .handlers import AppliedApproval, approval_context
from .proposals import (
    ProposalOperation,
    advisory_xact_lock,
    ProposalTarget,
    dry_run,
    get_proposal_operation,
    json_value,
    model_row_snapshot,
    register_proposal_operation,
    serializer_payload_validator,
)

CONFIRM_DISTINCT_KEY = "confirm_distinct_instrument"
# UX-11B: the Staff requester's acknowledgement of a correction's legal-standing impact, stored with the proposal. It is checked at
# submission only; approval always reassesses and needs the reviewer's own confirmation (ProposalVerification).
LEGAL_IMPACT_KEY = "legal_impact_confirmation"


def _payload_error(message, **details):
    return workflow_error(
        ApprovalRequestConflict, "approval_payload_invalid", message, **details
    )


def _validator(serializer_name):
    """Strict API serializer validation plus the proposal-only confirm flag."""

    def validate(payload):
        from apps.api import serializers as api_serializers

        data = dict(payload) if isinstance(payload, dict) else payload
        confirm = data.pop(CONFIRM_DISTINCT_KEY, False) if isinstance(data, dict) else False
        if not isinstance(confirm, bool):
            raise _payload_error(
                f"{CONFIRM_DISTINCT_KEY} must be true or false.", field=CONFIRM_DISTINCT_KEY
            )
        serializer_class = getattr(api_serializers, serializer_name)
        validated = dict(serializer_payload_validator(serializer_class)(data))
        validated[CONFIRM_DISTINCT_KEY] = confirm
        return validated

    return validate


def _command_values(payload):
    return {key: value for key, value in payload.items() if key not in (CONFIRM_DISTINCT_KEY, LEGAL_IMPACT_KEY)}


def _command_conflict(exc):
    return workflow_error(ApprovalRequestConflict, "ordinance_command_conflict", str(exc))


def _target_mismatch(message):
    return workflow_error(ApprovalRequestConflict, "approval_target_mismatch", message)


def _target_missing(message):
    return workflow_error(ApprovalRequestConflict, "approval_target_missing", message)


# --- Ordinance number rule ------------------------------------------------------


def _normalize(value):
    return " ".join(value.casefold().split()) if isinstance(value, str) else ""


def _active_same_number(number, *, exclude_id=None):
    queryset = Ordinance.objects.filter(deleted_at__isnull=True, lifecycle_status="active")
    if exclude_id is not None:
        queryset = queryset.exclude(pk=exclude_id)
    wanted = _normalize(number)
    return sorted(
        (
            row
            for row in queryset.only(
                "ordinance_id", "ordinance_number", "issuing_body", "title"
            )
            if _normalize(row.ordinance_number) == wanted
        ),
        key=lambda row: str(row.ordinance_id),
    )


def _check_ordinance_number(*, number, issuing_body, title, confirmed, exclude_id=None):
    matches = _active_same_number(number, exclude_id=exclude_id)
    if not matches:
        return
    same_instrument = [
        row
        for row in matches
        if _normalize(row.issuing_body) == _normalize(issuing_body)
        and _normalize(row.title) == _normalize(title)
    ]
    if same_instrument:
        raise workflow_error(
            ApprovalRequestConflict,
            "ordinance_duplicate_instrument_conflict",
            "An active Ordinance with this number, issuing body and title already "
            "exists. Propose a correction to that record instead.",
            ordinance_ids=[str(row.ordinance_id) for row in same_instrument],
        )
    if not confirmed:
        raise workflow_error(
            ApprovalRequestConflict,
            "ordinance_number_confirmation_required",
            "An active Ordinance already uses this number. Confirm that this is a "
            f"legally distinct instrument with {CONFIRM_DISTINCT_KEY}.",
            ordinance_ids=[str(row.ordinance_id) for row in matches],
        )


# --- Snapshots ------------------------------------------------------------------


def _rows(queryset, order):
    return [model_row_snapshot(row) for row in queryset.order_by(*order)]


def ordinance_aggregate_snapshot(ordinance_id):
    """Every column of the ordinance and its dependent legal records."""
    ordinance = Ordinance.objects.get(pk=ordinance_id)
    return {
        "ordinance": model_row_snapshot(ordinance),
        "dates": _rows(
            OrdinanceDate.objects.filter(ordinance_id=ordinance_id), ("ordinance_date_id",)
        ),
        "mpa_links": _rows(
            OrdinanceMpa.objects.filter(ordinance_id=ordinance_id), ("mpa_id",)
        ),
        "sections": _rows(
            OrdinanceSection.objects.filter(ordinance_id=ordinance_id), ("section_id",)
        ),
        "rules": _rows(OrdinanceRule.objects.filter(ordinance_id=ordinance_id), ("rule_id",)),
        "relationships": _rows(
            OrdinanceRelationship.objects.filter(
                Q(source_ordinance_id=ordinance_id) | Q(target_ordinance_id=ordinance_id)
            ),
            ("relationship_id",),
        ),
        "source_documents": _rows(
            SourceDocument.objects.filter(ordinance_id=ordinance_id),
            ("source_document_id",),
        ),
    }


def _state(instance, fields):
    return {field: json_value(getattr(instance, field)) for field in fields}


def _create_dependencies_snapshot(payload):
    """State the new ordinance depends on: its MPAs, their primary links,
    rule components, and active ordinances sharing its number."""
    associations = payload.get("mpa_associations") or []
    mpa_ids = sorted({item["mpa_id"] for item in associations}, key=str)
    primary_ids = sorted(
        {item["mpa_id"] for item in associations if item.get("is_primary")}, key=str
    )
    component_ids = sorted(
        {
            rule["spatial_component_id"]
            for rule in payload.get("rules") or []
            if rule.get("spatial_component_id") is not None
        },
        key=str,
    )
    metadata = payload.get("metadata") or {}
    return {
        "mpas": [
            _state(mpa, ("mpa_id", "status", "archived_at", "deleted_at"))
            for mpa in Mpa.objects.filter(mpa_id__in=mpa_ids).order_by("mpa_id")
        ],
        "primary_links": [
            _state(link, ("ordinance_id", "mpa_id", "is_primary"))
            for link in OrdinanceMpa.objects.filter(
                mpa_id__in=primary_ids, is_primary=True
            ).order_by("mpa_id", "ordinance_id")
        ],
        "components": [
            _state(component, ("spatial_component_id", "mpa_id", "status", "retired_at"))
            for component in MpaSpatialComponent.objects.filter(
                spatial_component_id__in=component_ids
            ).order_by("spatial_component_id")
        ],
        "same_number_ordinances": [
            str(row.ordinance_id)
            for row in _active_same_number(metadata.get("ordinance_number", ""))
        ],
    }


def _result_summary(ordinance):
    return {
        "ordinance_id": str(ordinance.ordinance_id),
        "ordinance_number": ordinance.ordinance_number,
        "title": ordinance.title,
        "legal_status": ordinance.legal_status,
        "lifecycle_status": ordinance.lifecycle_status,
    }


# --- ordinance/create -------------------------------------------------------------


def _resolve_create(*, mpa_id, spatial_component_id, boundary_version_id, ordinance_id, payload):
    if mpa_id or spatial_component_id or boundary_version_id or ordinance_id:
        raise _target_mismatch("An ordinance create proposal cannot have an existing target.")
    metadata = payload["metadata"]
    # Serialize create proposals (and approvals) for the same number and
    # issuing body, so the pending-duplicate check cannot race.
    advisory_xact_lock(
        "ordinance_create",
        f"{_normalize(metadata['ordinance_number'])}|{_normalize(metadata['issuing_body'])}",
    )
    _check_ordinance_number(
        number=metadata["ordinance_number"],
        issuing_body=metadata["issuing_body"],
        title=metadata["title"],
        confirmed=payload[CONFIRM_DISTINCT_KEY],
    )
    return ProposalTarget(label=f"Ordinance {metadata['ordinance_number']} (new)")


def _create_base(target, *, payload):
    return _create_dependencies_snapshot(payload)


def _duplicate_create(*, target, payload):
    metadata = payload["metadata"]
    number = _normalize(metadata["ordinance_number"])
    issuing_body = _normalize(metadata["issuing_body"])
    # Legal-layer proposals (B8b) also create an ordinance, so they count as pending instruments too.
    pending = ApprovalRequest.objects.filter(
        status="pending", request_type="ordinance", action__in=("create", "amend", "replace", "repeal")
    ).values_list("proposed_payload", flat=True)
    for other in pending:
        other_metadata = other.get("metadata") if isinstance(other, dict) else None
        if not isinstance(other_metadata, dict):
            continue
        if (
            _normalize(other_metadata.get("ordinance_number")) == number
            and _normalize(other_metadata.get("issuing_body")) == issuing_body
        ):
            return True
    return False


def _preflight_create(*, target, payload, requester):
    try:
        created = dry_run(lambda: create_ordinance(actor=requester, **_command_values(payload)))
    except OrdinanceCommandConflict as exc:
        raise _command_conflict(exc) from exc
    if created is None:
        raise _command_conflict("The ordinance could not be created.")


def _describe_create(request):
    payload = request.proposed_payload if isinstance(request.proposed_payload, dict) else {}
    metadata = payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {}
    number = metadata.get("ordinance_number")
    return f"Ordinance {number} (new)" if number else "new ordinance"


def _apply_create(*, request, reviewer, payload, target, verification):
    try:
        created = create_ordinance(actor=reviewer, **_command_values(payload))
    except OrdinanceCommandConflict as exc:
        raise _command_conflict(exc) from exc
    if created is None:
        raise _command_conflict("The ordinance could not be created.")
    ordinance = Ordinance.objects.get(pk=created.ordinance_id)
    context = approval_context(
        request,
        result=_result_summary(ordinance),
        label=f"Ordinance {ordinance.ordinance_number}",
        ordinance_id=ordinance.ordinance_id,
    )
    context["result_id"] = ordinance.ordinance_id
    return AppliedApproval(
        result_ordinance_id=ordinance.ordinance_id,
        approved_snapshot=ordinance_aggregate_snapshot(ordinance.ordinance_id),
        context=context,
    )


# --- ordinance/update (correction) ----------------------------------------------


def _resolve_update(*, mpa_id, spatial_component_id, boundary_version_id, ordinance_id, payload):
    if ordinance_id is None or mpa_id or spatial_component_id or boundary_version_id:
        raise _target_mismatch("An ordinance correction requires only an ordinance target.")
    ordinance = (
        Ordinance.objects.select_for_update()
        .filter(pk=ordinance_id, deleted_at__isnull=True)
        .first()
    )
    if ordinance is None:
        raise _target_missing("The target ordinance does not exist.")
    if ordinance.lifecycle_status != "active":
        raise workflow_error(
            ApprovalRequestConflict,
            "ordinance_retired_conflict",
            "Retired ordinances cannot be corrected. Reactivate it first.",
        )
    metadata = payload.get("metadata") or {}
    if "ordinance_number" in metadata and _normalize(metadata["ordinance_number"]) != _normalize(
        ordinance.ordinance_number
    ):
        _check_ordinance_number(
            number=metadata["ordinance_number"],
            issuing_body=metadata.get("issuing_body", ordinance.issuing_body),
            title=metadata.get("title", ordinance.title),
            confirmed=payload[CONFIRM_DISTINCT_KEY],
            exclude_id=ordinance.ordinance_id,
        )
    return ProposalTarget(
        ordinance_id=ordinance.ordinance_id,
        label=f"Ordinance {ordinance.ordinance_number}",
    )


def _update_base(target, *, payload):
    return ordinance_aggregate_snapshot(target.ordinance_id)


def _correct(target, payload, actor, *, legal_impact_confirmation=None):
    try:
        corrected = correct_ordinance(
            ordinance_id=target.ordinance_id,
            actor=actor,
            legal_impact_confirmation=legal_impact_confirmation,
            **_command_values(payload),
        )
    except OrdinanceCommandConflict as exc:
        raise _command_conflict(exc) from exc
    except LegalValidationError as exc:
        # The legal-date safeguard reports the same codes and details to Staff and reviewers as to Admin direct corrections.
        issue = next((item for item in exc.result.errors if item.code in LEGAL_DATE_CODES), None)
        if issue is None:
            raise
        raise workflow_error(ApprovalRequestConflict, issue.code, issue.message, **issue.details) from exc
    if corrected is None:
        raise _target_missing("The target ordinance is no longer active.")
    return corrected


def _preflight_update(*, target, payload, requester):
    dry_run(lambda: _correct(target, payload, requester, legal_impact_confirmation=payload.get(LEGAL_IMPACT_KEY)))


def _apply_update(*, request, reviewer, payload, target, verification):
    # Reassessed against the current state; only the reviewer's confirmation counts (never the requester's stored one).
    corrected = _correct(target, payload, reviewer, legal_impact_confirmation=verification.legal_impact_confirmation)
    ordinance = Ordinance.objects.get(pk=corrected.ordinance_id)
    context = approval_context(
        request,
        result=_result_summary(ordinance),
        label=f"Ordinance {ordinance.ordinance_number}",
        ordinance_id=ordinance.ordinance_id,
    )
    context["result_id"] = ordinance.ordinance_id
    return AppliedApproval(
        result_ordinance_id=ordinance.ordinance_id,
        approved_snapshot=ordinance_aggregate_snapshot(ordinance.ordinance_id),
        context=context,
    )


# --- Registration -----------------------------------------------------------------

ORDINANCE_CREATE_PROPOSAL = ProposalOperation(
    request_type="ordinance",
    action="create",
    validate_payload=_validator("OrdinanceAggregateWriteSerializer"),
    resolve_target=_resolve_create,
    base_snapshot=_create_base,
    apply=_apply_create,
    find_duplicate=_duplicate_create,
    describe=_describe_create,
    preflight=_preflight_create,
    public_cache_keys=(),
)

ORDINANCE_UPDATE_PROPOSAL = ProposalOperation(
    request_type="ordinance",
    action="update",
    validate_payload=_validator("OrdinanceCorrectionSerializer"),
    resolve_target=_resolve_update,
    base_snapshot=_update_base,
    apply=_apply_update,
    preflight=_preflight_update,
    public_cache_keys=(),
)

ORDINANCE_PROPOSAL_OPERATIONS = (ORDINANCE_CREATE_PROPOSAL, ORDINANCE_UPDATE_PROPOSAL)


def register_ordinance_proposal_operations():
    """Register B3 operations once per process (called from DomainConfig.ready)."""
    for operation in ORDINANCE_PROPOSAL_OPERATIONS:
        if get_proposal_operation(operation.request_type, operation.action) is operation:
            continue
        register_proposal_operation(operation)
