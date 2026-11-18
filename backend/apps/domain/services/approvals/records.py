import uuid

from django.utils import timezone

from apps.domain.models import AuditLog
from apps.domain.services.notifications import create_notification


def record_decision_side_effects(
    *,
    request,
    reviewer,
    decision,
    previous_snapshot,
    approved_snapshot,
    context,
    reason=None,
):
    now = timezone.now()
    target_label = context["target_label"]
    metadata = {
        "approval_request_id": str(request.approval_request_id),
        "request_type": request.request_type,
        "requested_action": request.action,
        "requester_id": str(request.requester_id),
        "reviewer_id": str(reviewer.pk),
        "target": context["target"],
        "result": context.get("result"),
        "previous_snapshot": previous_snapshot,
        "approved_snapshot": approved_snapshot,
        "reason": reason,
    }
    # Present only for decisions that carried them (Phase 2B).
    for key in ("public_visibility", "provenance"):
        if context.get(key) is not None:
            metadata[key] = context[key]
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=reviewer,
        action=f"approval_request_{decision}",
        entity_type=request.request_type,
        entity_id=(
            context.get("result_id")
            or context.get("target_id")
            or request.approval_request_id
        ),
        mpa_id=context.get("mpa_id"),
        ordinance_id=context.get("ordinance_id"),
        status=decision,
        module="Approvals",
        target_label=target_label,
        details=reason or f"Approval request {decision}.",
        metadata=metadata,
        created_at=now,
        approval_request=request,
    )
    deduplication_key = (
        f"approval:{request.approval_request_id}:{decision}:{request.requester_id}"
    )
    if decision == "approved":
        title = f"{request.request_type.replace('_', ' ').title()} request approved"
        message = f"Your request for {target_label} was approved."
        notification_type = "approval_approved"
    else:
        title = f"{request.request_type.replace('_', ' ').title()} request rejected"
        message = f"Your request for {target_label} was rejected."
        notification_type = "approval_rejected"
    create_notification(
        recipient_user_id=request.requester_id,
        request_id=request.approval_request_id,
        mpa_id=context.get("mpa_id"),
        ordinance_id=context.get("ordinance_id"),
        spatial_component_id=context.get("spatial_component_id"),
        boundary_version_id=context.get("boundary_version_id"),
        notification_type=notification_type,
        title=title,
        message=message,
        rejection_reason=reason if decision == "rejected" else None,
        deduplication_key=deduplication_key,
        created_at=now,
    )
