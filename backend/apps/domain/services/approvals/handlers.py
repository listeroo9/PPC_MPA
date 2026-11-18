from dataclasses import dataclass

from django.db import IntegrityError
from django.utils import timezone

from apps.domain.models import (
    Mpa,
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
)
from apps.domain.services.lifecycle import (
    validate_boundary_promotion_candidate,
    validate_boundary_transition,
    validate_component_transition,
)
from apps.domain.services.spatial import validate_boundary_revision
from apps.domain.services.scope import validate_component_ordinance_context

from .errors import (
    ApprovalRequestConflict,
    UnsupportedApprovalOperation,
    workflow_error,
)
from .snapshots import (
    boundary_snapshot,
    component_snapshot,
    mpa_snapshot,
)


@dataclass(frozen=True)
class AppliedApproval:
    result_mpa_id: object = None
    result_spatial_component_id: object = None
    result_boundary_version_id: object = None
    result_ordinance_id: object = None
    previous_snapshot: dict | None = None
    approved_snapshot: dict | None = None
    context: dict | None = None


def _unsupported(request):
    raise workflow_error(
        UnsupportedApprovalOperation,
        "unsupported_approval_operation",
        "This approval request type and action are not implemented.",
        request_type=request.request_type,
        action=request.action,
    )


def _validate_empty_payload(request):
    if request.proposed_payload != {}:
        _unsupported(request)


def _context(request, *, result=None, label, mpa_id=None,
             component_id=None, boundary_version_id=None, ordinance_id=None):
    target_id = (
        request.target_mpa_id
        if request.request_type == "mpa"
        else request.target_spatial_component_id
        if request.request_type == "mpa_component"
        else request.target_boundary_version_id
        if request.request_type == "mpa_boundary"
        else request.target_ordinance_id
    )
    if isinstance(result, dict):
        result_id = (
            result.get("mpa_id")
            or result.get("spatial_component_id")
            or result.get("boundary_version_id")
            or result.get("ordinance_id")
        )
    else:
        result_id = getattr(result, "pk", None)
    return {
        "target": {"id": str(target_id)} if target_id else None,
        "result": result,
        "target_id": target_id,
        "result_id": result_id,
        "target_label": label,
        "mpa_id": mpa_id,
        "spatial_component_id": component_id,
        "boundary_version_id": boundary_version_id,
        "ordinance_id": ordinance_id,
    }


# Public name for proposal operations that build their own decision context.
approval_context = _context


def approve_boundary_request(
    request,
    reviewer,
    *,
    verification_note=None,
    source_checked=None,
):
    if request.action != "update":
        _unsupported(request)
    payload = request.proposed_payload
    if not isinstance(payload, dict) or payload:
        _unsupported(request)
    if source_checked is not None and not isinstance(source_checked, bool):
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_payload_invalid",
            "source_checked must be a boolean when supplied.",
        )
    version_id = request.target_boundary_version_id
    component_id = request.target_spatial_component_id
    if not version_id or not component_id:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_target_mismatch",
            "Boundary approval requires typed component and boundary-version targets.",
        )
    component = MpaSpatialComponent.objects.select_for_update().get(
        pk=component_id
    )
    mpa = Mpa.objects.select_for_update().get(pk=component.mpa_id)
    related_components = list(
        MpaSpatialComponent.objects.select_for_update()
        .filter(parent_component_id=component_id, status="active")
        .order_by("spatial_component_id")
    )
    list(
        MpaComponentBoundaryVersion.objects.select_for_update()
        .filter(
            spatial_component_id__in=[
                child.spatial_component_id for child in related_components
            ],
            status="current",
        )
        .order_by("spatial_component_id", "boundary_version_id")
    )
    if component.parent_component_id:
        parent = (
            MpaSpatialComponent.objects.select_for_update()
            .filter(pk=component.parent_component_id)
            .first()
        )
        if parent is not None:
            list(
                MpaComponentBoundaryVersion.objects.select_for_update()
                .filter(spatial_component_id=parent.spatial_component_id, status="current")
                .order_by("boundary_version_id")
            )
    version = (
        MpaComponentBoundaryVersion.objects.select_for_update()
        .filter(pk=version_id, spatial_component_id=component_id)
        .first()
    )
    if version is None:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_target_mismatch",
            "The requested boundary version does not belong to its target component.",
        )
    if request.target_mpa_id and request.target_mpa_id != component.mpa_id:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_target_mismatch",
            "The typed MPA target does not match the boundary component.",
        )
    if mpa.status != "active" or mpa.archived_at is not None:
        raise workflow_error(
            ApprovalRequestConflict,
            "stale_boundary_request",
            "Boundaries cannot be promoted for an archived or inactive MPA.",
        )
    current_versions = list(
        MpaComponentBoundaryVersion.objects.select_for_update()
        .filter(spatial_component_id=component_id, status="current")
        .order_by("boundary_version_id")
    )
    if version.status != "pending":
        raise workflow_error(
            ApprovalRequestConflict,
            "stale_boundary_request",
            "The proposed boundary is no longer pending.",
        )
    validation = validate_boundary_promotion_candidate(version, component=component)
    validation.raise_if_invalid()
    if len(current_versions) > 1:
        raise workflow_error(
            ApprovalRequestConflict,
            "multiple_current_boundaries",
            "The component has multiple current boundary versions.",
        )
    previous = boundary_snapshot(current_versions[0]) if current_versions else None
    transition = validate_boundary_transition(
        "pending",
        "current",
        approved=True,
        actor_role_code="admin",
    )
    transition.raise_if_invalid(    )
    if version.source_ordinance_id:
        from apps.domain.models import Ordinance

        ordinance = Ordinance.objects.get(pk=version.source_ordinance_id)
        validate_component_ordinance_context(component, ordinance).raise_if_invalid()
    revision = validate_boundary_revision(
        component,
        version.geometry,
        revision_ordinance=(
            Ordinance.objects.get(pk=version.source_ordinance_id)
            if version.source_ordinance_id
            else None
        ),
    )
    revision.raise_if_invalid()
    now = timezone.now()
    for current in current_versions:
        current.status = "historical"
        current.updated_at = now
        current.save(update_fields=("status", "updated_at"))
    version.status = "current"
    version.verification_status = "verified"
    version.verified_by = reviewer
    version.verified_at = now
    if verification_note is not None:
        version.verification_note = verification_note
    if source_checked is not None:
        version.source_checked = source_checked
    version.updated_at = now
    try:
        version.save(
            update_fields=(
                "status",
                "verification_status",
                "verified_by",
                "verified_at",
                "verification_note",
                "source_checked",
                "updated_at",
            )
        )
    except IntegrityError as exc:
        raise workflow_error(
            ApprovalRequestConflict,
            "boundary_promotion_conflict",
            "Another boundary promotion changed this component concurrently.",
        ) from exc
    approved = boundary_snapshot(version)
    return AppliedApproval(
        result_boundary_version_id=version.boundary_version_id,
        previous_snapshot=previous,
        approved_snapshot=approved,
        context=_context(
            request,
            result=approved,
            label=f"{component.name} — boundary revision",
            mpa_id=mpa.mpa_id,
            component_id=component.spatial_component_id,
            boundary_version_id=version.boundary_version_id,
        ),
    )


def approve_mpa_lifecycle_request(request, reviewer):
    if request.action not in {"archive", "reactivate"}:
        _unsupported(request)
    _validate_empty_payload(request)
    if request.target_mpa_id is None:
        _unsupported(request)
    mpa = Mpa.objects.select_for_update().filter(pk=request.target_mpa_id).first()
    if mpa is None:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_target_missing",
            "The target MPA no longer exists.",
        )
    target_status = "archived" if request.action == "archive" else "active"
    from apps.domain.services.lifecycle import validate_mpa_transition

    validate_mpa_transition(mpa, target_status).raise_if_invalid()
    if mpa.status == target_status:
        raise workflow_error(
            ApprovalRequestConflict,
            "stale_mpa_request",
            "The MPA already has the requested lifecycle status.",
        )
    previous = mpa_snapshot(mpa)
    now = timezone.now()
    mpa.status = target_status
    mpa.archived_at = now if target_status == "archived" else None
    mpa.archived_by = reviewer if target_status == "archived" else None
    mpa.archive_reason = (
        request.reason.strip()
        if target_status == "archived" and request.reason and request.reason.strip()
        else None
    )
    mpa.updated_at = now
    mpa.save(
        update_fields=(
            "status",
            "archived_at",
            "archived_by",
            "archive_reason",
            "updated_at",
        )
    )
    approved = mpa_snapshot(mpa)
    return AppliedApproval(
        result_mpa_id=mpa.mpa_id,
        previous_snapshot=previous,
        approved_snapshot=approved,
        context=_context(
            request, result=approved, label=mpa.name, mpa_id=mpa.mpa_id
        ),
    )


def approve_component_lifecycle_request(request, reviewer):
    if request.action not in {"retire", "reactivate"}:
        _unsupported(request)
    _validate_empty_payload(request)
    if request.target_spatial_component_id is None:
        _unsupported(request)
    component = (
        MpaSpatialComponent.objects.select_for_update()
        .filter(pk=request.target_spatial_component_id)
        .first()
    )
    if component is None:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_target_missing",
            "The target component no longer exists.",
        )
    mpa = Mpa.objects.select_for_update().get(pk=component.mpa_id)
    target_status = "retired" if request.action == "retire" else "active"
    if mpa.status != "active" or mpa.archived_at is not None:
        raise workflow_error(
            ApprovalRequestConflict,
            "stale_component_request",
            "A component lifecycle request cannot be applied beneath an archived or inactive MPA.",
        )
    if target_status == "retired":
        list(
            MpaSpatialComponent.objects.select_for_update()
            .filter(parent_component_id=component.spatial_component_id, status="active")
            .order_by("spatial_component_id")
        )
    elif component.parent_component_id:
        parent = (
            MpaSpatialComponent.objects.select_for_update()
            .filter(pk=component.parent_component_id)
            .first()
        )
        if parent is not None:
            list(
                MpaComponentBoundaryVersion.objects.select_for_update()
                .filter(
                    spatial_component_id__in=(
                        component.spatial_component_id,
                        parent.spatial_component_id,
                    ),
                    status="current",
                )
                .order_by("spatial_component_id", "boundary_version_id")
            )
    validate_component_transition(component, target_status).raise_if_invalid()
    if component.status == target_status:
        raise workflow_error(
            ApprovalRequestConflict,
            "stale_component_request",
            "The component already has the requested lifecycle status.",
        )
    previous = component_snapshot(component)
    now = timezone.now()
    component.status = target_status
    component.retired_at = now if target_status == "retired" else None
    component.retired_by = reviewer if target_status == "retired" else None
    component.retirement_reason = (
        request.reason.strip()
        if target_status == "retired" and request.reason and request.reason.strip()
        else None
    )
    component.updated_at = now
    component.save(
        update_fields=(
            "status",
            "retired_at",
            "retired_by",
            "retirement_reason",
            "updated_at",
        )
    )
    approved = component_snapshot(component)
    return AppliedApproval(
        result_spatial_component_id=component.spatial_component_id,
        previous_snapshot=previous,
        approved_snapshot=approved,
        context=_context(
            request,
            result=approved,
            label=component.name,
            mpa_id=mpa.mpa_id,
            component_id=component.spatial_component_id,
        ),
    )


def apply_approval(
    request,
    reviewer,
    decision,
    *,
    verification_note=None,
    source_checked=None,
):
    if request.request_type == "mpa_boundary" and decision == "approved":
        return approve_boundary_request(
            request,
            reviewer,
            verification_note=verification_note,
            source_checked=source_checked,
        )
    if request.request_type == "mpa" and decision == "approved":
        return approve_mpa_lifecycle_request(request, reviewer)
    if request.request_type == "mpa_component" and decision == "approved":
        return approve_component_lifecycle_request(request, reviewer)
    if request.request_type == "mpa_boundary" and decision == "rejected":
        return reject_boundary_request(request, reviewer)
    if request.request_type in {"mpa", "mpa_component"} and decision == "rejected":
        return reject_non_boundary_request(request)
    if request.request_type == "ordinance":
        _unsupported(request)
    _unsupported(request)


def reject_boundary_request(request, reviewer):
    if request.action != "update" or request.proposed_payload != {}:
        _unsupported(request)
    component_id = request.target_spatial_component_id
    version_id = request.target_boundary_version_id
    if not component_id or not version_id:
        _unsupported(request)
    component = MpaSpatialComponent.objects.select_for_update().filter(
        pk=component_id
    ).first()
    if component is None:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_target_missing",
            "The target component no longer exists.",
        )
    version = MpaComponentBoundaryVersion.objects.select_for_update().filter(
        pk=version_id,
        spatial_component_id=component_id,
    ).first()
    if version is None or version.status != "pending":
        raise workflow_error(
            ApprovalRequestConflict,
            "stale_boundary_request",
            "The proposed boundary is no longer pending.",
        )
    previous = boundary_snapshot(version)
    now = timezone.now()
    version.status = "rejected"
    version.verification_status = "rejected"
    version.verified_by = reviewer
    version.verified_at = now
    version.verification_note = request.rejection_reason
    version.updated_at = now
    version.save(
        update_fields=(
            "status",
            "verification_status",
            "verified_by",
            "verified_at",
            "verification_note",
            "updated_at",
        )
    )
    return AppliedApproval(
        previous_snapshot=previous,
        approved_snapshot=None,
        context=_context(
            request,
            result=None,
            label=f"{component.name} — boundary revision",
            mpa_id=component.mpa_id,
            component_id=component.spatial_component_id,
            boundary_version_id=version.boundary_version_id,
        ),
    )


def reject_non_boundary_request(request):
    _validate_empty_payload(request)
    if request.request_type == "mpa" and request.action in {"archive", "reactivate"}:
        if request.target_mpa_id is None:
            _unsupported(request)
        mpa = Mpa.objects.select_for_update().filter(pk=request.target_mpa_id).first()
        if mpa is None:
            raise workflow_error(
                ApprovalRequestConflict,
                "approval_target_missing",
                "The target MPA no longer exists.",
            )
        snapshot = mpa_snapshot(mpa)
        return AppliedApproval(
            previous_snapshot=snapshot,
            approved_snapshot=None,
            context=_context(
                request, label=mpa.name, mpa_id=mpa.mpa_id
            ),
        )
    if request.request_type == "mpa_component" and request.action in {
        "retire",
        "reactivate",
    }:
        component = MpaSpatialComponent.objects.select_for_update().filter(
            pk=request.target_spatial_component_id
        ).first()
        if component is None:
            raise workflow_error(
                ApprovalRequestConflict,
                "approval_target_missing",
                "The target component no longer exists.",
            )
        snapshot = component_snapshot(component)
        return AppliedApproval(
            previous_snapshot=snapshot,
            approved_snapshot=None,
            context=_context(
                request,
                label=component.name,
                mpa_id=component.mpa_id,
                component_id=component.spatial_component_id,
            ),
        )
    _unsupported(request)
