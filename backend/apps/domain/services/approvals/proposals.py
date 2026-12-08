"""Shared mechanics for approval proposals that carry a change payload.

A proposal stores the requested change in ``approval_requests.proposed_payload``
and never writes domain tables while it is pending. Each registered operation
supplies, for one (request_type, action) pair:

* ``validate_payload`` - strict validation, run at submission and again at
  approval (a proposal that no longer validates cannot be approved);
* ``resolve_target`` - locks and checks the typed target records;
* ``base_snapshot`` - JSON-safe state of the records the change depends on.
  It is stored as ``previous_snapshot`` at submission and compared with the
  live state at approval, so a stale proposal is refused;
* ``apply`` - applies the validated change through existing domain commands,
  with the approving Admin as actor.

Rejection never calls the operation: it only finalizes the request, so the
payload and base snapshot are kept as history and domain records are untouched.

The lifecycle and boundary workflows keep their target-only contract and cannot
be registered here. Production operations are registered once per process from
``DomainConfig.ready()`` (see ``mpa_operations.py``).
"""

import contextlib
import contextvars
import dataclasses
import datetime
import decimal
import hashlib
import json
import uuid
from dataclasses import dataclass
from typing import Callable

from django.db import connection, transaction

from apps.domain.models import Mpa, MpaSpatialComponent, Ordinance
from apps.domain.services.errors import DomainValidationError
from apps.domain.services.mpas import previously_submitted_request_rules

from .errors import ApprovalRequestConflict, workflow_error
from .handlers import AppliedApproval, approval_context

# Target-only workflows implemented in submit.py / handlers.py.
LEGACY_TARGET_ONLY_OPERATIONS = frozenset(
    {
        ("mpa_boundary", "update"),
        ("mpa", "archive"),
        ("mpa", "reactivate"),
        ("mpa_component", "retire"),
        ("mpa_component", "reactivate"),
    }
)


@dataclass(frozen=True)
class ProposalTarget:
    mpa_id: object = None
    spatial_component_id: object = None
    boundary_version_id: object = None
    ordinance_id: object = None
    label: str | None = None


@dataclass(frozen=True)
class ProposalVerification:
    """Explicit Admin verification supplied with an approval decision."""

    note: str | None = None
    source_checked: bool | None = None
    # UX-11B: the reviewer's confirmation of an ordinance correction's assessed legal-standing impact.
    legal_impact_confirmation: str | None = None


@dataclass(frozen=True)
class ProposalOperation:
    request_type: str
    action: str
    # payload dict -> validated values; raises DomainValidationError.
    validate_payload: Callable[[dict], object]
    # (mpa_id, spatial_component_id, boundary_version_id, ordinance_id, payload)
    # -> ProposalTarget; locks and checks the targets.
    resolve_target: Callable[..., ProposalTarget]
    # (target, payload=validated) -> JSON-safe dict, or None when there is
    # no base record.
    base_snapshot: Callable[..., dict | None]
    # (request, reviewer, payload, target, verification) -> AppliedApproval.
    apply: Callable[..., AppliedApproval]
    # (target, payload) -> bool. Required for create operations, which have
    # no target to compare.
    find_duplicate: Callable[..., bool] | None = None
    # (target, payload, requester) -> None. Submission-only check, e.g. a
    # dry run of the domain command; approval re-validates by applying.
    preflight: Callable[..., None] | None = None
    # request -> label for audit and notifications.
    describe: Callable[..., str] | None = None
    reason_required: bool = False
    accepts_verification: bool = False
    # Approval can remove a public MPA from the public map (see visibility.py).
    checks_public_visibility: bool = False
    public_cache_keys: tuple[str, ...] = ()


_REGISTRY: dict[tuple[str, str], ProposalOperation] = {}


def register_proposal_operation(operation):
    key = (operation.request_type, operation.action)
    if key in LEGACY_TARGET_ONLY_OPERATIONS:
        raise ValueError(f"{key} is a target-only workflow and cannot carry a payload.")
    if key in _REGISTRY:
        raise ValueError(f"A proposal operation is already registered for {key}.")
    if operation.action == "create" and operation.find_duplicate is None:
        raise ValueError("Create proposals must define their own duplicate rule.")
    _REGISTRY[key] = operation
    return operation


def unregister_proposal_operation(request_type, action):
    _REGISTRY.pop((request_type, action), None)


def get_proposal_operation(request_type, action):
    return _REGISTRY.get((request_type, action))


@contextlib.contextmanager
def registered_proposal_operation(operation):
    register_proposal_operation(operation)
    try:
        yield operation
    finally:
        unregister_proposal_operation(operation.request_type, operation.action)


@contextlib.contextmanager
def overridden_proposal_operation(operation):
    """Temporarily replace a registered operation (test support)."""
    key = (operation.request_type, operation.action)
    if key in LEGACY_TARGET_ONLY_OPERATIONS:
        raise ValueError(f"{key} is a target-only workflow and cannot carry a payload.")
    previous = _REGISTRY.get(key)
    _REGISTRY[key] = operation
    try:
        yield operation
    finally:
        if previous is None:
            _REGISTRY.pop(key, None)
        else:
            _REGISTRY[key] = previous


def json_value(value):
    """Convert a model field value to a JSON-safe snapshot value."""
    if value is None or isinstance(value, (str, bool, int, float)):
        return value
    if isinstance(value, (dict, list)):
        return json.loads(json.dumps(value, default=str, sort_keys=True))
    if isinstance(value, decimal.Decimal):
        return str(value)
    if isinstance(value, (datetime.date, datetime.datetime)):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    return str(value)


def model_row_snapshot(instance, *, exclude=()):
    """Every concrete column of a row, JSON-safe (used for stale detection)."""
    return {
        field.attname: json_value(getattr(instance, field.attname))
        for field in instance._meta.concrete_fields
        if field.attname not in exclude
    }


def advisory_xact_lock(namespace, identity):
    """Take a transaction-level advisory lock for a proposal identity.

    Serializes concurrent create proposals (and their approvals) for the same
    identity, which have no row to lock. Call it at the start of
    ``resolve_target``: after the requester/reviewer and request row locks and
    before any domain row lock, so the lock order stays consistent.
    """
    digest = hashlib.sha256(f"{namespace}:{identity}".encode()).digest()
    key = int.from_bytes(digest[:8], "big", signed=True)
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s)", [key])


class _DryRunRollback(Exception):
    pass


def dry_run(command):
    """Run ``command()`` in a savepoint that is always rolled back.

    Lets submission apply every rule an existing domain command enforces
    without duplicating them and without leaving any domain rows behind.
    Validation errors raised by the command propagate unchanged.
    """
    try:
        with transaction.atomic():
            result = command()
            raise _DryRunRollback(result)
    except _DryRunRollback as rollback:
        return rollback.args[0]


def json_safe(value):
    """Return a canonical JSON copy of ``value`` or raise a payload error."""
    try:
        encoded = json.dumps(value, allow_nan=False, sort_keys=True)
    except (TypeError, ValueError) as exc:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_payload_invalid",
            "The proposal must contain JSON-safe values.",
        ) from exc
    return json.loads(encoded)


def normalize_submitted_payload(payload):
    if not isinstance(payload, dict) or not payload:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_payload_invalid",
            "A proposal requires a non-empty JSON object payload.",
        )
    return json_safe(payload)


def serializer_payload_validator(serializer_class, *, context=None):
    """Build a validator that reuses a strict DRF write serializer."""

    def validate(payload):
        serializer = serializer_class(data=payload, context=dict(context or {}))
        if not serializer.is_valid():
            raise workflow_error(
                ApprovalRequestConflict,
                "approval_payload_invalid",
                "The proposed payload is invalid.",
                errors=json.loads(json.dumps(serializer.errors)),
            )
        return serializer.validated_data

    return validate


def _changed_keys(stored, current):
    if not isinstance(stored, dict) or not isinstance(current, dict):
        return None
    return sorted(
        key
        for key in set(stored) | set(current)
        if stored.get(key) != current.get(key)
    )


def ensure_not_stale(request, current_snapshot):
    current = json_safe(current_snapshot) if current_snapshot is not None else None
    stored = request.previous_snapshot
    if stored != current:
        raise workflow_error(
            ApprovalRequestConflict,
            "stale_proposal",
            "The record changed after this proposal was submitted. Reject it "
            "and ask for a new proposal based on the current record.",
            request_type=request.request_type,
            action=request.action,
            changed_fields=_changed_keys(stored, current),
        )


def stored_targets(request):
    return {
        "mpa_id": request.target_mpa_id,
        "spatial_component_id": request.target_spatial_component_id,
        "boundary_version_id": request.target_boundary_version_id,
        "ordinance_id": request.target_ordinance_id,
    }


# --- Audit attribution ------------------------------------------------------
#
# Domain commands write their own audit rows with the approving Admin as actor.
# While a proposal is applied, those rows are linked to the approval request
# and record the requester, so both identities stay in the audit history.

_ACTIVE_PROPOSAL = contextvars.ContextVar("active_approval_proposal", default=None)


@contextlib.contextmanager
def proposal_audit_scope(request):
    token = _ACTIVE_PROPOSAL.set(
        (request.approval_request_id, request.requester_id)
    )
    try:
        yield
    finally:
        _ACTIVE_PROPOSAL.reset(token)


def attribute_audit_entry(audit_log):
    active = _ACTIVE_PROPOSAL.get()
    if active is None:
        return
    request_id, requester_id = active
    if audit_log.approval_request_id is None:
        audit_log.approval_request_id = request_id
    if audit_log.approval_request_id != request_id:
        return
    if audit_log.metadata is None or isinstance(audit_log.metadata, dict):
        metadata = dict(audit_log.metadata or {})
        metadata.setdefault("approval_request_id", str(request_id))
        metadata.setdefault("approval_requester_id", str(requester_id))
        audit_log.metadata = metadata


def attribute_audit_entry_on_save(sender, instance, **kwargs):
    attribute_audit_entry(instance)


# --- Decisions --------------------------------------------------------------


def _default_label(request):
    if request.target_spatial_component_id:
        name = (
            MpaSpatialComponent.objects.filter(pk=request.target_spatial_component_id)
            .values_list("name", flat=True)
            .first()
        )
        if name:
            return name
    if request.target_mpa_id:
        name = (
            Mpa.objects.filter(pk=request.target_mpa_id)
            .values_list("name", flat=True)
            .first()
        )
        if name:
            return name
    if request.target_ordinance_id:
        number = (
            Ordinance.objects.filter(pk=request.target_ordinance_id)
            .values_list("ordinance_number", flat=True)
            .first()
        )
        if number:
            return f"Ordinance {number}"
    return f"new {request.request_type.replace('_', ' ')}"


def describe_request(request, operation):
    if operation.describe is not None:
        return operation.describe(request)
    return _default_label(request)


def _decision_context(request, operation):
    return approval_context(
        request,
        label=describe_request(request, operation),
        mpa_id=request.target_mpa_id,
        component_id=request.target_spatial_component_id,
        boundary_version_id=request.target_boundary_version_id,
        ordinance_id=request.target_ordinance_id,
    )


def approve_proposal(
    request,
    reviewer,
    operation,
    *,
    verification_note=None,
    source_checked=None,
    legal_impact_confirmation=None,
):
    try:
        validated = operation.validate_payload(request.proposed_payload)
    except DomainValidationError as exc:
        raise workflow_error(
            ApprovalRequestConflict,
            "proposal_revalidation_conflict",
            "The proposal no longer passes validation and cannot be approved.",
            issues=[
                {"code": issue.code, "detail": issue.message, "context": issue.details}
                for issue in exc.result.errors
            ],
        ) from exc
    # POL-01: a proposal pending from before the classification policy keeps the
    # classification rules it was submitted under (new submissions are already
    # held to the adopted framework), so it is never silently invalidated.
    with previously_submitted_request_rules():
        target = operation.resolve_target(**stored_targets(request), payload=validated)
        ensure_not_stale(request, operation.base_snapshot(target, payload=validated))
        with proposal_audit_scope(request):
            applied = operation.apply(
                request=request,
                reviewer=reviewer,
                payload=validated,
                target=target,
                verification=ProposalVerification(
                    note=verification_note,
                    source_checked=source_checked,
                    legal_impact_confirmation=legal_impact_confirmation,
                ),
            )
    if not isinstance(applied, AppliedApproval):
        raise TypeError("Proposal operations must return an AppliedApproval.")
    changes = {}
    if applied.approved_snapshot is not None:
        changes["approved_snapshot"] = json_safe(applied.approved_snapshot)
    if applied.previous_snapshot is None:
        changes["previous_snapshot"] = request.previous_snapshot
    if applied.context is None:
        changes["context"] = _decision_context(request, operation)
    return dataclasses.replace(applied, **changes) if changes else applied


def reject_proposal(request, operation):
    return AppliedApproval(
        previous_snapshot=request.previous_snapshot,
        approved_snapshot=None,
        context=_decision_context(request, operation),
    )
