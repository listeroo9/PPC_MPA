from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.core.public_cache import (
    PUBLIC_MPA_CACHE_KEY,
    invalidate_public_cache_on_commit,
)
from apps.domain.models import ApprovalRequest, User

from .errors import (
    ApprovalPermissionError,
    ApprovalRequestFinalized,
    ApprovalRequestNotFound,
    ApprovalRequestConflict,
    workflow_error,
)
from .handlers import apply_approval, reject_boundary_request, reject_non_boundary_request
from .records import record_decision_side_effects


def _reviewer_for_update(reviewer):
    reviewer_id = getattr(reviewer, "pk", None)
    if reviewer_id is None:
        raise workflow_error(
            ApprovalPermissionError,
            "reviewer_invalid",
            "A valid active Admin reviewer is required.",
        )
    try:
        current = User.objects.select_for_update().select_related("role").get(
            pk=reviewer_id
        )
    except User.DoesNotExist as exc:
        raise workflow_error(
            ApprovalPermissionError,
            "reviewer_invalid",
            "A valid active Admin reviewer is required.",
        ) from exc
    if current.status != "active" or current.role.role_code != "admin":
        raise workflow_error(
            ApprovalPermissionError,
            "reviewer_not_admin",
            "Only an active Admin may decide approval requests.",
        )
    return current


def _locked_pending_request(request_id):
    try:
        request = ApprovalRequest.objects.select_for_update().get(
            pk=request_id
        )
    except ApprovalRequest.DoesNotExist as exc:
        raise workflow_error(
            ApprovalRequestNotFound,
            "approval_request_not_found",
            "Approval request was not found.",
        ) from exc
    if request.status != "pending":
        raise workflow_error(
            ApprovalRequestFinalized,
            "approval_request_finalized",
            "Only a pending approval request can be decided.",
            status=request.status,
        )
    return request


def _verify_self_review(request, reviewer):
    if request.requester_id == reviewer.user_id:
        raise workflow_error(
            ApprovalPermissionError,
            "self_review_forbidden",
            "A requester cannot approve or reject their own request.",
        )


def approve_request(
    request_id,
    reviewer,
    *,
    decision_note=None,
    verification_note=None,
    source_checked=None,
):
    if request_id is None:
        raise workflow_error(
            ApprovalRequestNotFound,
            "approval_request_not_found",
            "Approval request was not found.",
        )
    if verification_note is not None and (
        not isinstance(verification_note, str) or len(verification_note) > 4000
    ):
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_payload_invalid",
            "verification_note must be a string of at most 4000 characters.",
        )
    if decision_note is not None and (
        not isinstance(decision_note, str) or len(decision_note) > 4000
    ):
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_payload_invalid",
            "decision_note must be a string of at most 4000 characters.",
        )
    try:
        with transaction.atomic():
            current_reviewer = _reviewer_for_update(reviewer)
            request = _locked_pending_request(request_id)
            _verify_self_review(request, current_reviewer)
            if request.request_type != "mpa_boundary" and (
                verification_note is not None or source_checked is not None
            ):
                raise workflow_error(
                    ApprovalRequestConflict,
                    "approval_payload_unsupported",
                    "Verification metadata is only valid for a boundary request.",
                )
            applied = apply_approval(
                request,
                current_reviewer,
                "approved",
                verification_note=verification_note,
                source_checked=source_checked,
            )
            now = timezone.now()
            request.status = "approved"
            request.reviewer = current_reviewer
            request.reviewed_at = now
            request.updated_at = now
            request.decision_note = decision_note
            request.result_mpa_id = applied.result_mpa_id
            request.result_spatial_component_id = (
                applied.result_spatial_component_id
            )
            request.result_boundary_version_id = applied.result_boundary_version_id
            request.result_ordinance_id = applied.result_ordinance_id
            request.approved_snapshot = applied.approved_snapshot
            request.save(
                update_fields=(
                    "status",
                    "reviewer",
                    "reviewed_at",
                    "updated_at",
                    "decision_note",
                    "result_mpa",
                    "result_spatial_component",
                    "result_boundary_version",
                    "result_ordinance",
                    "approved_snapshot",
                )
            )
            record_decision_side_effects(
                request=request,
                reviewer=current_reviewer,
                decision="approved",
                previous_snapshot=applied.previous_snapshot,
                approved_snapshot=applied.approved_snapshot,
                context=applied.context,
                reason=decision_note,
            )
            if request.request_type in {"mpa", "mpa_component", "mpa_boundary"}:
                invalidate_public_cache_on_commit(PUBLIC_MPA_CACHE_KEY)
            return request
    except IntegrityError as exc:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_decision_conflict",
            "The approval decision conflicted with a database integrity rule.",
        ) from exc


def reject_request(request_id, reviewer, reason):
    if not isinstance(reason, str) or not reason.strip():
        raise workflow_error(
            ApprovalRequestConflict,
            "rejection_reason_required",
            "A non-empty rejection reason is required.",
        )
    normalized_reason = reason.strip()
    try:
        with transaction.atomic():
            current_reviewer = _reviewer_for_update(reviewer)
            request = _locked_pending_request(request_id)
            _verify_self_review(request, current_reviewer)
            request.rejection_reason = normalized_reason
            if request.request_type == "mpa_boundary":
                applied = reject_boundary_request(request, current_reviewer)
            else:
                applied = reject_non_boundary_request(request)
            now = timezone.now()
            request.status = "rejected"
            request.reviewer = current_reviewer
            request.reviewed_at = now
            request.updated_at = now
            request.decision_note = normalized_reason
            request.save(
                update_fields=(
                    "status",
                    "reviewer",
                    "reviewed_at",
                    "updated_at",
                    "decision_note",
                    "rejection_reason",
                )
            )
            record_decision_side_effects(
                request=request,
                reviewer=current_reviewer,
                decision="rejected",
                previous_snapshot=applied.previous_snapshot,
                approved_snapshot=None,
                context=applied.context,
                reason=normalized_reason,
            )
            return request
    except IntegrityError as exc:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_decision_conflict",
            "The rejection conflicted with a database integrity rule.",
        ) from exc
