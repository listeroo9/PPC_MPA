import json
import uuid

from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.domain.models import (
    ApprovalRequest,
    Mpa,
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    User,
)
from apps.domain.services.lifecycle import (
    validate_boundary_transition,
    validate_component_transition,
    validate_mpa_transition,
)
from apps.domain.services.spatial import (
    validate_boundary_geometry,
    validate_boundary_revision,
)
from apps.domain.services.activity_icons import lock_proposal_icons
from apps.domain.services.notifications import notify_active_admins

from .errors import (
    ApprovalPermissionError,
    ApprovalRequestConflict,
    UnsupportedApprovalOperation,
    workflow_error,
)
from .proposals import (
    LEGACY_TARGET_ONLY_OPERATIONS,
    describe_request,
    get_proposal_operation,
    json_safe,
    normalize_submitted_payload,
)
from .snapshots import boundary_snapshot, component_snapshot, mpa_snapshot

_SUPPORTED = LEGACY_TARGET_ONLY_OPERATIONS


def _user_for_submission(requester):
    requester_id = getattr(requester, "pk", None)
    if requester_id is None:
        raise workflow_error(
            ApprovalPermissionError,
            "requester_invalid",
            "An active Admin or Staff requester is required.",
        )
    try:
        # FOR NO KEY UPDATE OF users: still serializes against status, role and
        # password changes or deletion of this account, but does not block the
        # foreign-key checks of concurrent notification inserts (which would
        # deadlock with the create-proposal advisory locks) and no longer locks
        # the shared roles row.
        current = (
            User.objects.select_for_update(no_key=True, of=("self",))
            .select_related("role")
            .get(pk=requester_id)
        )
    except User.DoesNotExist as exc:
        raise workflow_error(
            ApprovalPermissionError,
            "requester_invalid",
            "An active Admin or Staff requester is required.",
        ) from exc
    if current.status != "active" or current.role.role_code not in {"admin", "staff"}:
        raise workflow_error(
            ApprovalPermissionError,
            "requester_not_permitted",
            "Only active Admin and Staff users may submit approval requests.",
        )
    return current


def _validate_payload(request_type, action, payload):
    if not isinstance(payload, dict):
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_payload_invalid",
            "The proposed payload must be a JSON object.",
        )
    if (request_type, action) not in _SUPPORTED:
        raise workflow_error(
            UnsupportedApprovalOperation,
            "unsupported_approval_operation",
            "This approval request type and action are not implemented.",
            request_type=request_type,
            action=action,
        )
    if payload:
        raise workflow_error(
            UnsupportedApprovalOperation,
            "approval_payload_unsupported",
            "This workflow accepts typed targets and reason only; arbitrary payload changes are not supported.",
        )
    try:
        json.dumps(payload, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_payload_invalid",
            "The proposed payload must contain JSON-safe values.",
        ) from exc


def _target_and_snapshot(
    *,
    request_type,
    action,
    target_mpa_id,
    target_component_id,
    target_boundary_version_id,
):
    if request_type == "mpa":
        if target_mpa_id is None or target_component_id or target_boundary_version_id:
            raise workflow_error(
                ApprovalRequestConflict,
                "approval_target_mismatch",
                "MPA lifecycle requests require only a typed MPA target.",
            )
        mpa = Mpa.objects.select_for_update().filter(pk=target_mpa_id).first()
        if mpa is None:
            raise workflow_error(
                ApprovalRequestConflict,
                "approval_target_missing",
                "The target MPA does not exist.",
            )
        next_status = "archived" if action == "archive" else "active"
        validate_mpa_transition(mpa, next_status).raise_if_invalid()
        if mpa.status == next_status:
            raise workflow_error(
                ApprovalRequestConflict,
                "stale_mpa_request",
                "The MPA already has the requested lifecycle status.",
            )
        return mpa.mpa_id, None, None, mpa_snapshot(mpa)

    if request_type == "mpa_component":
        if target_component_id is None or target_boundary_version_id:
            raise workflow_error(
                ApprovalRequestConflict,
                "approval_target_mismatch",
                "Component lifecycle requests require a typed component target.",
            )
        component = (
            MpaSpatialComponent.objects.select_for_update()
            .filter(pk=target_component_id)
            .first()
        )
        if component is None:
            raise workflow_error(
                ApprovalRequestConflict,
                "approval_target_missing",
                "The target component does not exist.",
            )
        if target_mpa_id and target_mpa_id != component.mpa_id:
            raise workflow_error(
                ApprovalRequestConflict,
                "approval_target_mismatch",
                "The typed MPA target does not match the component's MPA.",
            )
        if action == "retire":
            list(
                MpaSpatialComponent.objects.select_for_update()
                .filter(parent_component_id=component.spatial_component_id, status="active")
                .order_by("spatial_component_id")
            )
        elif component.parent_component_id:
            MpaSpatialComponent.objects.select_for_update().filter(
                pk=component.parent_component_id
            ).first()
        target_status = "retired" if action == "retire" else "active"
        validate_component_transition(component, target_status).raise_if_invalid()
        if component.status == target_status:
            raise workflow_error(
                ApprovalRequestConflict,
                "stale_component_request",
                "The component already has the requested lifecycle status.",
            )
        mpa = Mpa.objects.select_for_update().get(pk=component.mpa_id)
        if mpa.status != "active" or mpa.archived_at is not None:
            raise workflow_error(
                ApprovalRequestConflict,
                "stale_component_request",
                "A component lifecycle request cannot be submitted beneath an archived or inactive MPA.",
            )
        if target_status == "active" and (
            mpa.status != "active" or mpa.archived_at is not None
        ):
            raise workflow_error(
                ApprovalRequestConflict,
                "stale_component_request",
                "A component cannot be reactivated beneath an archived or inactive MPA.",
            )
        return (
            component.mpa_id,
            component.spatial_component_id,
            None,
            component_snapshot(component),
        )

    if request_type == "mpa_boundary":
        if not target_component_id or not target_boundary_version_id:
            raise workflow_error(
                ApprovalRequestConflict,
                "approval_target_mismatch",
                "Boundary requests require typed component and boundary-version targets.",
            )
        component = (
            MpaSpatialComponent.objects.select_for_update()
            .filter(pk=target_component_id)
            .first()
        )
        if component is None:
            raise workflow_error(
                ApprovalRequestConflict,
                "approval_target_missing",
                "The target component does not exist.",
            )
        mpa = Mpa.objects.select_for_update().filter(pk=component.mpa_id).first()
        if mpa is None or mpa.status != "active" or mpa.archived_at is not None:
            raise workflow_error(
                ApprovalRequestConflict,
                "stale_boundary_request",
                "A boundary revision cannot be submitted for an archived or inactive MPA.",
            )
        list(
            MpaSpatialComponent.objects.select_for_update()
            .filter(parent_component_id=component.spatial_component_id, status="active")
            .order_by("spatial_component_id")
        )
        if target_mpa_id and target_mpa_id != component.mpa_id:
            raise workflow_error(
                ApprovalRequestConflict,
                "approval_target_mismatch",
                "The typed MPA target does not match the boundary component's MPA.",
            )
        version = (
            MpaComponentBoundaryVersion.objects.select_for_update()
            .filter(
                pk=target_boundary_version_id,
                spatial_component_id=component.spatial_component_id,
            )
            .first()
        )
        if version is None or version.status != "pending":
            raise workflow_error(
                ApprovalRequestConflict,
                "stale_boundary_request",
                "Only a pending boundary version can be submitted for approval.",
            )
        validate_boundary_transition(
            "draft", "pending", actor_role_code="staff"
        ).raise_if_invalid()
        validate_boundary_geometry(version.geometry).raise_if_invalid()
        validate_boundary_revision(
            component,
            version.geometry,
            revision_ordinance=version.source_ordinance,
        ).raise_if_invalid()
        current_version = (
            MpaComponentBoundaryVersion.objects.select_for_update()
            .filter(spatial_component_id=component.spatial_component_id, status="current")
            .order_by("boundary_version_id")
            .first()
        )
        previous = boundary_snapshot(current_version) if current_version else None
        return (
            component.mpa_id,
            component.spatial_component_id,
            version.boundary_version_id,
            previous,
        )
    raise workflow_error(
        UnsupportedApprovalOperation,
        "unsupported_approval_operation",
        "This approval request type is not implemented.",
        request_type=request_type,
        action=action,
    )


def submit_approval_request(
    *,
    requester,
    request_type,
    action,
    proposed_payload=None,
    target_mpa_id=None,
    target_spatial_component_id=None,
    target_boundary_version_id=None,
    target_ordinance_id=None,
    reason=None,
):
    operation = get_proposal_operation(request_type, action)
    if operation is not None:
        return _submit_proposal(
            operation,
            requester=requester,
            proposed_payload=proposed_payload,
            targets={
                "mpa_id": target_mpa_id,
                "spatial_component_id": target_spatial_component_id,
                "boundary_version_id": target_boundary_version_id,
                "ordinance_id": target_ordinance_id,
            },
            reason=reason,
        )
    proposed_payload = {} if proposed_payload is None else proposed_payload
    _validate_payload(request_type, action, proposed_payload)
    if target_ordinance_id is not None:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_target_mismatch",
            "This approval workflow does not accept an ordinance target.",
        )
    normalized_reason = reason.strip() if isinstance(reason, str) else None
    if action in {"archive", "retire"} and not normalized_reason:
        raise workflow_error(
            ApprovalRequestConflict,
            "action_reason_required",
            "A non-empty reason is required for archive and retire requests.",
        )
    try:
        with transaction.atomic():
            current_requester = _user_for_submission(requester)
            mpa_id, component_id, boundary_id, previous = _target_and_snapshot(
                request_type=request_type,
                action=action,
                target_mpa_id=target_mpa_id,
                target_component_id=target_spatial_component_id,
                target_boundary_version_id=target_boundary_version_id,
            )
            existing = ApprovalRequest.objects.filter(
                status="pending",
                request_type=request_type,
                action=action,
                target_mpa_id=mpa_id,
                target_spatial_component_id=component_id,
                target_boundary_version_id=boundary_id,
            ).exists()
            if existing:
                raise workflow_error(
                    ApprovalRequestConflict,
                    "duplicate_pending_request",
                    "A pending request already exists for this target and action.",
                )
            now = timezone.now()
            request = ApprovalRequest.objects.create(
                approval_request_id=uuid.uuid4(),
                request_type=request_type,
                action=action,
                requester=current_requester,
                status="pending",
                target_entity_type=request_type,
                target_entity_id=(
                    target_boundary_version_id
                    if request_type == "mpa_boundary"
                    else target_spatial_component_id
                    if request_type == "mpa_component"
                    else target_mpa_id
                ),
                reason=normalized_reason,
                proposed_payload=proposed_payload,
                previous_snapshot=previous,
                submitted_at=now,
                created_at=now,
                updated_at=now,
                target_mpa_id=mpa_id,
                target_spatial_component_id=component_id,
                target_boundary_version_id=boundary_id,
            )
            target_name = (
                Mpa.objects.filter(pk=mpa_id)
                .values_list("name", flat=True)
                .first()
            )
            target_label = target_name or request_type.replace("_", " ")
            notify_active_admins(
                event_key="approval_submitted",
                entity_id=request.approval_request_id,
                title="Approval request submitted",
                message=f"A {request_type.replace('_', ' ')} request for {target_label} is ready for review.",
                request_id=request.approval_request_id,
                mpa_id=mpa_id,
                spatial_component_id=component_id,
                boundary_version_id=boundary_id,
                created_at=now,
            )
            return request
    except IntegrityError as exc:
        raise workflow_error(
            ApprovalRequestConflict,
            "duplicate_pending_request",
            "A pending request already exists or a typed target violated an integrity rule.",
        ) from exc


_ENTITY_TARGET_BY_TYPE = {
    "mpa": "mpa_id",
    "mpa_component": "spatial_component_id",
    "mpa_boundary": "boundary_version_id",
    "ordinance": "ordinance_id",
}


def _submit_proposal(operation, *, requester, proposed_payload, targets, reason):
    """Store a validated proposal without changing any domain record."""
    payload = normalize_submitted_payload(proposed_payload)
    validated = operation.validate_payload(payload)
    normalized_reason = reason.strip() if isinstance(reason, str) else None
    if operation.reason_required and not normalized_reason:
        raise workflow_error(
            ApprovalRequestConflict,
            "action_reason_required",
            "A non-empty reason is required for this proposal.",
        )
    request_type = operation.request_type
    action = operation.action
    try:
        with transaction.atomic():
            current_requester = _user_for_submission(requester)
            target = operation.resolve_target(**targets, payload=validated)
            base = operation.base_snapshot(target, payload=validated)
            previous = json_safe(base) if base is not None else None
            if operation.find_duplicate is not None:
                duplicate = operation.find_duplicate(target=target, payload=validated)
            else:
                duplicate = ApprovalRequest.objects.filter(
                    status="pending",
                    request_type=request_type,
                    action=action,
                    target_mpa_id=target.mpa_id,
                    target_spatial_component_id=target.spatial_component_id,
                    target_boundary_version_id=target.boundary_version_id,
                    target_ordinance_id=target.ordinance_id,
                ).exists()
            if duplicate:
                raise workflow_error(
                    ApprovalRequestConflict,
                    "duplicate_pending_request",
                    "A pending request already exists for this target and action.",
                )
            # Outside the dry run's savepoint, so the icons stay locked until the pending request is stored.
            lock_proposal_icons(payload)
            if operation.preflight is not None:
                operation.preflight(
                    target=target, payload=validated, requester=current_requester
                )
            now = timezone.now()
            request = ApprovalRequest.objects.create(
                approval_request_id=uuid.uuid4(),
                request_type=request_type,
                action=action,
                requester=current_requester,
                status="pending",
                target_entity_type=request_type,
                target_entity_id=getattr(target, _ENTITY_TARGET_BY_TYPE[request_type]),
                reason=normalized_reason,
                proposed_payload=payload,
                previous_snapshot=previous,
                submitted_at=now,
                created_at=now,
                updated_at=now,
                target_mpa_id=target.mpa_id,
                target_spatial_component_id=target.spatial_component_id,
                target_boundary_version_id=target.boundary_version_id,
                target_ordinance_id=target.ordinance_id,
            )
            label = target.label or describe_request(request, operation)
            notify_active_admins(
                event_key="approval_submitted",
                entity_id=request.approval_request_id,
                title="Approval request submitted",
                message=(
                    f"A {request_type.replace('_', ' ')} {action} proposal for "
                    f"{label} is ready for review."
                ),
                request_id=request.approval_request_id,
                mpa_id=target.mpa_id,
                spatial_component_id=target.spatial_component_id,
                boundary_version_id=target.boundary_version_id,
                created_at=now,
            )
            return request
    except IntegrityError as exc:
        raise workflow_error(
            ApprovalRequestConflict,
            "duplicate_pending_request",
            "A pending request already exists or a typed target violated an integrity rule.",
        ) from exc
