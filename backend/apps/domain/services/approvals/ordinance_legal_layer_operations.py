"""Phase 2B B8b: Staff-proposed ordinance legal lifecycle operations.

Registers ``ordinance/amend``, ``ordinance/replace`` and ``ordinance/repeal`` on the B1 proposal framework. Each proposal
carries the NEW legal instrument (the same payload as the Admin legal-layer endpoints, validated with
``OrdinanceLegalLayerWriteSerializer``) and targets the existing ordinance being amended, replaced or repealed
(``target_ordinance_id``). Approval applies ``amend_ordinance`` / ``replace_ordinance`` / ``repeal_ordinance`` unchanged:
it creates the new ordinance and an amends/replaces/repeals relationship, writes the commands' own audit rows (linked to the
request and requester by the framework) and records the new ordinance in ``result_ordinance_id``.

What these operations never do:

* write while pending or rejected (rejection only finalizes the request; submission dry-runs the real command in a
  savepoint that is rolled back);
* change ``ordinances.legal_status``. Legal effect and MPA standing stay derived from the relationships (B8a);
* verify anything. The written citation (``metadata.source_reference``) is recorded on the relationship, which keeps the
  command's ``verification_status = "unreviewed"`` and no source document; the operation accepts no verification input,
  so Admin approval cannot mark a citation or document verified.

Rules enforced at submission AND again at approval (validate, resolve the target, compare the stale snapshot, apply):

* a meaningful written citation is required;
* all three operations require an explicit effective date, which may be in the future (the event stays scheduled until then);
  no effective date may precede the target's own enactment/effectivity;
* the target must be an active ordinance; the new instrument must share an MPA with a target that has MPA links;
* the command enforces self-reference, supported type, shared MPAs, duplicate relationship, cycle and
  "target already has a scheduled or effective replacement or repeal";
* the outcome may not make any affected MPA's legal state, or the target's own effect, newly ambiguous, today or on the
  effective date;
* the new instrument follows the ordinance-number rule of ``ordinance/create`` (``confirm_distinct_instrument``).

Duplicates and concurrency: submissions and approvals for one target, and for one new-instrument identity, are serialized
with advisory locks; a second pending proposal for the same target and action, a second pending replacement or repeal
for the same target, or a pending proposal for the same new instrument is refused.

Stale detection: the base snapshot holds the target's full aggregate, the connected legal-relationship graph with the
dates it depends on, and the dependencies of the new instrument (MPAs, rule components, same-number ordinances).

Caches: the public MPA projection contains no ordinance data and research responses are not server-cached (B1/B3
finding, re-verified by tests), so these approvals invalidate nothing.
"""

import dataclasses
import datetime

from django.utils import timezone

from apps.domain.models import ApprovalRequest, Ordinance, OrdinanceMpa, OrdinanceRelationship
from apps.domain.selectors import legal as legal_selectors
from apps.domain.services.ordinance_commands import (
    OrdinanceCommandConflict,
    amend_ordinance,
    repeal_ordinance,
    replace_ordinance,
)

from .errors import ApprovalRequestConflict, workflow_error
from .handlers import AppliedApproval, approval_context
from .ordinance_operations import (
    CONFIRM_DISTINCT_KEY,
    _check_ordinance_number,
    _command_conflict,
    _command_values,
    _create_dependencies_snapshot,
    _normalize,
    _result_summary,
    _target_mismatch,
    _target_missing,
    _validator,
    ordinance_aggregate_snapshot,
)
from .proposals import (
    ProposalOperation,
    ProposalTarget,
    advisory_xact_lock,
    dry_run,
    get_proposal_operation,
    json_value,
    model_row_snapshot,
    register_proposal_operation,
)

LEGAL_LAYER_ACTIONS = ("amend", "replace", "repeal")
TERMINAL_ACTIONS = ("replace", "repeal")
_EFFECT_TYPES = ("amends", "replaces", "repeals")


@dataclasses.dataclass(frozen=True)
class _Spec:
    action: str
    relationship_type: str
    command: object
    noun: str  # "Amendment" / "Replacement" / "Repeal"


_SPECS = {
    "amend": _Spec("amend", "amends", amend_ordinance, "Amendment"),
    "replace": _Spec("replace", "replaces", replace_ordinance, "Replacement"),
    "repeal": _Spec("repeal", "repeals", repeal_ordinance, "Repeal"),
}


# --- Payload rules (no database) ---------------------------------------------------


def _is_meaningful_citation(text):
    """A written legal citation: not blank, not a placeholder. At least 6 characters, 3 letters or digits, one letter."""
    text = (text or "").strip()
    return len(text) >= 6 and sum(ch.isalnum() for ch in text) >= 3 and any(ch.isalpha() for ch in text)


def _validate_for(spec):
    base = _validator("OrdinanceLegalLayerWriteSerializer")

    def validate(payload):
        validated = base(payload)
        citation = ((validated.get("metadata") or {}).get("source_reference") or "").strip()
        if not _is_meaningful_citation(citation):
            raise workflow_error(
                ApprovalRequestConflict,
                "legal_citation_required",
                "A legal citation is required: enter the written reference (for example the ordinance number, date and "
                "section) in the new instrument's source reference. It is recorded as unverified.",
                field="metadata.source_reference",
            )
        # Required for all three operations at the PROPOSAL level only. The Admin direct legal-layer command still accepts an
        # undated amendment (the instrument's own dates then apply); a Staff proposal states the date explicitly.
        if validated.get("effective_date") is None:
            raise workflow_error(
                ApprovalRequestConflict,
                "legal_effective_date_required",
                f"{spec.noun} requires an explicit effective date. A future date keeps the event scheduled until it takes effect.",
                field="effective_date",
            )
        return validated

    return validate


# --- Target checks ----------------------------------------------------------------


def _check_effective_date(target, payload):
    effective = payload.get("effective_date")
    floor = target.effectivity_date or target.date_enacted
    if effective is not None and floor is not None and effective < floor:
        raise workflow_error(
            ApprovalRequestConflict,
            "legal_effective_date_invalid",
            f"The effective date {effective.isoformat()} is earlier than the target ordinance's own "
            f"{'effectivity' if target.effectivity_date else 'enactment'} date {floor.isoformat()}.",
            field="effective_date",
        )


def _check_mpa_scope(target, payload):
    target_mpas = {str(pk) for pk in OrdinanceMpa.objects.filter(ordinance_id=target.ordinance_id).values_list("mpa_id", flat=True)}
    new_mpas = {str(item["mpa_id"]) for item in payload.get("mpa_associations") or []}
    if target_mpas and not (target_mpas & new_mpas):
        raise workflow_error(
            ApprovalRequestConflict,
            "legal_layer_mpa_scope_invalid",
            "The new instrument must be linked to at least one MPA of the ordinance it affects; otherwise the legal "
            "relationship would not be effective in any MPA.",
            target_mpa_ids=sorted(target_mpas),
        )


def _resolver(spec):
    def resolve(*, mpa_id, spatial_component_id, boundary_version_id, ordinance_id, payload):
        if ordinance_id is None or mpa_id or spatial_component_id or boundary_version_id:
            raise _target_mismatch(f"An ordinance {spec.action} proposal requires only an ordinance target.")
        metadata = payload["metadata"]
        # Serialize proposals and approvals for this target and for this new-instrument identity (shared with ordinance/create).
        advisory_xact_lock("ordinance_legal_layer", str(ordinance_id))
        advisory_xact_lock(
            "ordinance_create",
            f"{_normalize(metadata['ordinance_number'])}|{_normalize(metadata['issuing_body'])}",
        )
        target = Ordinance.objects.select_for_update().filter(pk=ordinance_id, deleted_at__isnull=True).first()
        if target is None:
            raise _target_missing("The target ordinance does not exist.")
        if target.lifecycle_status != "active":
            raise workflow_error(
                ApprovalRequestConflict,
                "ordinance_retired_conflict",
                f"A retired ordinance cannot be the target of a {spec.action} proposal. Reactivate it first.",
            )
        _check_ordinance_number(
            number=metadata["ordinance_number"],
            issuing_body=metadata["issuing_body"],
            title=metadata["title"],
            confirmed=payload[CONFIRM_DISTINCT_KEY],
        )
        _check_effective_date(target, payload)
        _check_mpa_scope(target, payload)
        return ProposalTarget(ordinance_id=target.ordinance_id, label=f"Ordinance {target.ordinance_number}")

    return resolve


# --- Stale snapshot ---------------------------------------------------------------


def _legal_graph_snapshot(ordinance_id):
    """The connected amend/replace/repeal graph around the target, with the fields effective-date logic reads."""
    seen, frontier, relations = {ordinance_id}, [ordinance_id], {}
    while frontier:
        rows = OrdinanceRelationship.objects.filter(
            relationship_type__in=_EFFECT_TYPES, source_ordinance_id__in=frontier
        ) | OrdinanceRelationship.objects.filter(relationship_type__in=_EFFECT_TYPES, target_ordinance_id__in=frontier)
        frontier = []
        for row in rows:
            relations[row.relationship_id] = row
            for other in (row.source_ordinance_id, row.target_ordinance_id):
                if other not in seen:
                    seen.add(other)
                    frontier.append(other)
    fields = ("ordinance_id", "effectivity_date", "date_enacted", "legal_status", "lifecycle_status", "deleted_at")
    return {
        "relationships": [
            {
                "relationship_id": str(row.relationship_id),
                "relationship_type": row.relationship_type,
                "source_ordinance_id": str(row.source_ordinance_id),
                "target_ordinance_id": str(row.target_ordinance_id),
                "effective_date": json_value(row.effective_date),
            }
            for row in sorted(relations.values(), key=lambda item: str(item.relationship_id))
        ],
        "ordinances": [
            {field: json_value(getattr(ordinance, field)) for field in fields}
            for ordinance in Ordinance.objects.filter(pk__in=seen).order_by("ordinance_id")
        ],
    }


def _base_snapshot(target, *, payload):
    dependencies = _create_dependencies_snapshot(payload)
    dependencies.pop("primary_links", None)  # the primary-ordinance guard does not apply to legal layers
    return {
        "target": ordinance_aggregate_snapshot(target.ordinance_id),
        "legal_graph": _legal_graph_snapshot(target.ordinance_id),
        "dependencies": dependencies,
    }


# --- Duplicates -------------------------------------------------------------------


def _duplicate_for(spec):
    def find(*, target, payload):
        metadata = payload["metadata"]
        number, body = _normalize(metadata["ordinance_number"]), _normalize(metadata["issuing_body"])
        pending = ApprovalRequest.objects.filter(
            status="pending", request_type="ordinance", action__in=("create", *LEGAL_LAYER_ACTIONS)
        )
        for other in pending:
            if other.action in LEGAL_LAYER_ACTIONS and other.target_ordinance_id == target.ordinance_id:
                # The same operation again, or a second replacement/repeal (only one terminal event can act on a target).
                if other.action == spec.action or (other.action in TERMINAL_ACTIONS and spec.action in TERMINAL_ACTIONS):
                    return True
            other_metadata = other.proposed_payload.get("metadata") if isinstance(other.proposed_payload, dict) else None
            if (
                isinstance(other_metadata, dict)
                and _normalize(other_metadata.get("ordinance_number")) == number
                and _normalize(other_metadata.get("issuing_body")) == body
            ):
                return True
        return False

    return find


# --- Apply (shared by the submission dry run and the real approval) -----------------


def _ambiguity_signature(mpa_ids, target_id, dates):
    out = {}
    for day in dates:
        for mpa, resolution in legal_selectors.legal_resolutions_for_mpas(mpa_ids, as_of=day).items():
            out[f"{day.isoformat()}:mpa:{mpa}"] = resolution["state"]
        effect = legal_selectors.legal_effects_for_ordinances([target_id], as_of=day).get(str(target_id))
        out[f"{day.isoformat()}:ordinance"] = effect["state"] if effect else None
    return out


def _apply_checked(spec, target_id, payload, actor):
    """Run the real legal-layer command and refuse a newly ambiguous outcome (rolls back with the caller's transaction)."""
    values = _command_values(payload)
    today = timezone.localdate()
    effective = values.get("effective_date")
    dates = [today] + ([effective] if isinstance(effective, datetime.date) and effective > today else [])
    mpa_ids = sorted(
        {pk for pk in OrdinanceMpa.objects.filter(ordinance_id=target_id).values_list("mpa_id", flat=True)}
        | {item["mpa_id"] for item in values.get("mpa_associations") or []},
        key=str,
    )
    before = _ambiguity_signature(mpa_ids, target_id, dates)
    try:
        created = spec.command(target_ordinance_id=target_id, actor=actor, **values)
    except OrdinanceCommandConflict as exc:
        raise _command_conflict(exc) from exc
    if created is None:
        raise _target_missing("The target ordinance is no longer active.")
    after = _ambiguity_signature(mpa_ids, target_id, dates)
    introduced = sorted(key for key, state in after.items() if state == "ambiguous" and before.get(key) != "ambiguous")
    if introduced:
        raise workflow_error(
            ApprovalRequestConflict,
            "legal_outcome_ambiguous",
            f"This {spec.action} would leave the legal outcome ambiguous for an affected MPA or for the target ordinance, "
            "so it cannot be proposed or approved. Resolve the conflicting legal relationships first.",
            scopes=introduced,
        )
    return created


def _preflight_for(spec):
    def preflight(*, target, payload, requester):
        dry_run(lambda: _apply_checked(spec, target.ordinance_id, payload, requester))

    return preflight


def _describe_for(spec):
    def describe(request):
        payload = request.proposed_payload if isinstance(request.proposed_payload, dict) else {}
        metadata = payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {}
        target = Ordinance.objects.filter(pk=request.target_ordinance_id).values_list("ordinance_number", flat=True).first()
        new = metadata.get("ordinance_number")
        return f"{spec.noun} of Ordinance {target or '?'}" + (f" by Ordinance {new}" if new else "")

    return describe


def _apply_for(spec):
    def apply(*, request, reviewer, payload, target, verification):
        created = _apply_checked(spec, target.ordinance_id, payload, reviewer)
        ordinance = Ordinance.objects.get(pk=created.ordinance_id)
        target_number = Ordinance.objects.filter(pk=target.ordinance_id).values_list("ordinance_number", flat=True).first()
        relationship = OrdinanceRelationship.objects.get(
            source_ordinance_id=ordinance.ordinance_id,
            target_ordinance_id=target.ordinance_id,
            relationship_type=spec.relationship_type,
        )
        result = {
            **_result_summary(ordinance),
            "relationship": {
                "relationship_id": str(relationship.relationship_id),
                "relationship_type": relationship.relationship_type,
                "target_ordinance_id": str(target.ordinance_id),
                "effective_date": json_value(relationship.effective_date),
                "source_reference": relationship.source_reference,
                # A written citation stays unverified; approval never verifies it.
                "verification_status": relationship.verification_status,
            },
        }
        context = approval_context(
            request,
            result=result,
            label=f"{spec.noun} of Ordinance {target_number} by Ordinance {ordinance.ordinance_number}",
            ordinance_id=target.ordinance_id,
        )
        return AppliedApproval(
            result_ordinance_id=ordinance.ordinance_id,
            approved_snapshot={
                "new_ordinance": ordinance_aggregate_snapshot(ordinance.ordinance_id),
                "target": ordinance_aggregate_snapshot(target.ordinance_id),
                "relationship": model_row_snapshot(relationship),
            },
            context=context,
        )

    return apply


# --- Registration -----------------------------------------------------------------


def _operation(spec):
    return ProposalOperation(
        request_type="ordinance",
        action=spec.action,
        validate_payload=_validate_for(spec),
        resolve_target=_resolver(spec),
        base_snapshot=_base_snapshot,
        apply=_apply_for(spec),
        find_duplicate=_duplicate_for(spec),
        describe=_describe_for(spec),
        preflight=_preflight_for(spec),
        public_cache_keys=(),
    )


ORDINANCE_AMEND_PROPOSAL = _operation(_SPECS["amend"])
ORDINANCE_REPLACE_PROPOSAL = _operation(_SPECS["replace"])
ORDINANCE_REPEAL_PROPOSAL = _operation(_SPECS["repeal"])
ORDINANCE_LEGAL_LAYER_OPERATIONS = (ORDINANCE_AMEND_PROPOSAL, ORDINANCE_REPLACE_PROPOSAL, ORDINANCE_REPEAL_PROPOSAL)


def register_ordinance_legal_layer_operations():
    """Register the B8b operations once per process (called from DomainConfig.ready)."""
    for operation in ORDINANCE_LEGAL_LAYER_OPERATIONS:
        if get_proposal_operation(operation.request_type, operation.action) is operation:
            continue
        register_proposal_operation(operation)
