"""Authoritative MPA and component lifecycle commands (Phase 2E-H).

One implementation of the four lifecycle state changes, shared by
  * the approval handlers (``approvals/handlers.py``), which apply an approved
    Staff or Admin request, and
  * the direct Admin operations below (``admin_*``), which an Admin performs
    without creating an approval request.

``apply_mpa_lifecycle`` / ``apply_component_lifecycle`` own the locking, the
transition and stale-state checks, the parent/child/containment checks (through
``lifecycle.validate_*_transition``) and the archival/retirement metadata
(``archived_by`` / ``retired_by`` is always the actor who applied the change).
They run inside the caller's transaction and never write audit rows or
notifications, so each route records exactly what actually happened.

The direct Admin operations add: a defence-in-depth active-Admin check on the
reloaded user, a required reason for archive and retirement, an AuditLog entry
that says the change was a direct Admin operation (no approval request exists
and none is implied), the shared public-visibility acknowledgement for
component changes, and public-cache invalidation. They send no notifications.
"""

import uuid
from dataclasses import dataclass

from django.db import transaction
from django.utils import timezone

from apps.core.public_cache import (
    PUBLIC_MPA_CACHE_KEY,
    invalidate_public_cache_on_commit,
)
from apps.domain.models import (
    AuditLog,
    Mpa,
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    User,
)

from .errors import DomainValidationError, ValidationResult
from .lifecycle import validate_component_transition, validate_mpa_transition

MAX_REASON_LENGTH = 4000


class LifecycleTargetMissing(DomainValidationError):
    domain_code = "lifecycle_target_missing"


class LifecycleStateConflict(DomainValidationError):
    """The target is not in the state the change assumes (stale request)."""

    domain_code = "lifecycle_state_conflict"


class LifecyclePermissionDenied(DomainValidationError):
    domain_code = "lifecycle_permission_denied"


def _error(error_type, code, message, **details):
    result = ValidationResult()
    result.add_error(code, message, **details)
    return error_type(result)


@dataclass(frozen=True)
class LifecycleOutcome:
    entity: object
    previous_snapshot: dict
    new_snapshot: dict


def _normalized_reason(reason, *, required, noun):
    text = reason.strip() if isinstance(reason, str) else ""
    if required and not text:
        raise _error(
            DomainValidationError,
            "action_reason_required",
            f"A non-empty reason is required to {noun}.",
            field="reason",
        )
    if len(text) > MAX_REASON_LENGTH:
        raise _error(
            DomainValidationError,
            "action_reason_too_long",
            f"The reason must be {MAX_REASON_LENGTH} characters or fewer.",
            field="reason",
        )
    return text or None


# --- Shared commands (run inside the caller's transaction) -------------------


def apply_mpa_lifecycle(*, mpa_id, target_status, actor, reason=None, require_reason=True):
    """Archive (``archived``) or reactivate (``active``) an MPA.

    ``require_reason=False`` is for approval handlers: the request was already
    required to carry a reason when it was submitted.
    """
    from .approvals.snapshots import mpa_snapshot

    if target_status not in {"archived", "active"}:
        raise _error(
            DomainValidationError, "mpa_status_invalid",
            "Requested MPA lifecycle status is not supported.", target_status=target_status,
        )
    text = _normalized_reason(
        reason, required=require_reason and target_status == "archived", noun="archive an MPA"
    )
    mpa = (
        Mpa.objects.select_for_update()
        .filter(pk=mpa_id, deleted_at__isnull=True)
        .first()
    )
    if mpa is None:
        raise _error(LifecycleTargetMissing, "mpa_target_missing", "The target MPA no longer exists.")
    validate_mpa_transition(mpa, target_status).raise_if_invalid()
    if mpa.status == target_status:
        raise _error(
            LifecycleStateConflict, "stale_mpa_request",
            "The MPA already has the requested lifecycle status.",
        )
    previous = mpa_snapshot(mpa)
    now = timezone.now()
    archiving = target_status == "archived"
    mpa.status = target_status
    mpa.archived_at = now if archiving else None
    mpa.archived_by = actor if archiving else None
    mpa.archive_reason = text if archiving else None
    mpa.updated_at = now
    mpa.save(update_fields=("status", "archived_at", "archived_by", "archive_reason", "updated_at"))
    return LifecycleOutcome(mpa, previous, mpa_snapshot(mpa))


def apply_component_lifecycle(*, component_id, target_status, actor, reason=None, require_reason=True):
    """Retire (``retired``) or reactivate (``active``) a spatial component."""
    from .approvals.snapshots import component_snapshot

    if target_status not in {"retired", "active"}:
        raise _error(
            DomainValidationError, "component_status_invalid",
            "Requested component lifecycle status is not supported.", target_status=target_status,
        )
    text = _normalized_reason(
        reason, required=require_reason and target_status == "retired", noun="retire a component"
    )
    component = MpaSpatialComponent.objects.select_for_update().filter(pk=component_id).first()
    if component is None:
        raise _error(
            LifecycleTargetMissing, "component_target_missing", "The target component no longer exists."
        )
    mpa = Mpa.objects.select_for_update().get(pk=component.mpa_id)
    if mpa.status != "active" or mpa.archived_at is not None or mpa.deleted_at is not None:
        raise _error(
            LifecycleStateConflict, "stale_component_request",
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
                    spatial_component_id__in=(component.spatial_component_id, parent.spatial_component_id),
                    status="current",
                )
                .order_by("spatial_component_id", "boundary_version_id")
            )
    validate_component_transition(component, target_status).raise_if_invalid()
    if component.status == target_status:
        raise _error(
            LifecycleStateConflict, "stale_component_request",
            "The component already has the requested lifecycle status.",
        )
    previous = component_snapshot(component)
    now = timezone.now()
    retiring = target_status == "retired"
    component.status = target_status
    component.retired_at = now if retiring else None
    component.retired_by = actor if retiring else None
    component.retirement_reason = text if retiring else None
    component.updated_at = now
    component.save(update_fields=("status", "retired_at", "retired_by", "retirement_reason", "updated_at"))
    return LifecycleOutcome(component, previous, component_snapshot(component))


# --- Direct Admin operations --------------------------------------------------


def _require_active_admin(actor):
    actor_id = getattr(actor, "pk", None)
    current = (
        User.objects.select_for_update(no_key=True, of=("self",)).select_related("role").filter(pk=actor_id).first()
        if actor_id is not None
        else None
    )
    if current is None or current.status != "active" or current.role.role_code != "admin":
        raise _error(
            LifecyclePermissionDenied, "lifecycle_admin_required",
            "Only an active Admin may perform a lifecycle change directly.",
        )
    return current


def _audit(*, actor, action, entity_type, entity_id, mpa_id, label, module, outcome, reason, extra):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        mpa_id=mpa_id,
        status="Success",
        module=module,
        target_label=label,
        details=f"{action.replace('_', ' ').capitalize()}: {label} (direct Admin operation, no approval request).",
        metadata={
            "route": "direct_admin",
            "independent_review": False,
            "actor_id": str(actor.pk),
            "reason": reason,
            "previous_snapshot": outcome.previous_snapshot,
            "new_snapshot": outcome.new_snapshot,
            **extra,
        },
        created_at=timezone.now(),
    )


@transaction.atomic
def admin_set_mpa_lifecycle(*, mpa_id, target_status, actor, reason=None):
    admin = _require_active_admin(actor)
    outcome = apply_mpa_lifecycle(
        mpa_id=mpa_id, target_status=target_status, actor=admin, reason=reason
    )
    mpa = outcome.entity
    archived = target_status == "archived"
    _audit(
        actor=admin,
        action="mpa_archived" if archived else "mpa_reactivated",
        entity_type="mpa",
        entity_id=mpa.mpa_id,
        mpa_id=mpa.mpa_id,
        label=mpa.name,
        module="MPA System",
        outcome=outcome,
        reason=mpa.archive_reason if archived else _normalized_reason(reason, required=False, noun=""),
        extra={"operation": "archive" if archived else "reactivate", "mpa_id": str(mpa.mpa_id)},
    )
    invalidate_public_cache_on_commit(PUBLIC_MPA_CACHE_KEY)
    return mpa


def admin_set_component_lifecycle(*, component_id, target_status, actor, reason=None, acknowledgement=None):
    from .approvals.visibility import (
        VISIBILITY_CONSEQUENCE,
        apply_with_public_visibility_check,
    )

    mpa_id = (
        MpaSpatialComponent.objects.filter(pk=component_id).values_list("mpa_id", flat=True).first()
    )
    if mpa_id is None:
        raise _error(
            LifecycleTargetMissing, "component_target_missing", "The target component no longer exists."
        )
    retiring = target_status == "retired"
    operation = "retire" if retiring else "reactivate"

    def apply():
        admin = _require_active_admin(actor)
        outcome = apply_component_lifecycle(
            component_id=component_id, target_status=target_status, actor=admin, reason=reason
        )
        component = outcome.entity
        _audit(
            actor=admin,
            action="component_retired" if retiring else "component_reactivated",
            entity_type="spatial_component",
            entity_id=component.spatial_component_id,
            mpa_id=component.mpa_id,
            label=component.name,
            module="MPA Spatial",
            outcome=outcome,
            reason=component.retirement_reason if retiring else _normalized_reason(reason, required=False, noun=""),
            extra={
                "operation": operation,
                "mpa_id": str(component.mpa_id),
                "spatial_component_id": str(component.spatial_component_id),
            },
        )
        invalidate_public_cache_on_commit(PUBLIC_MPA_CACHE_KEY)
        return component

    component, _ = apply_with_public_visibility_check(
        mpa_id=mpa_id,
        acknowledgement=acknowledgement,
        actor=actor,
        apply=apply,
        verb="Retiring this component" if retiring else "Reactivating this component",
        consequence=VISIBILITY_CONSEQUENCE.get(("mpa_component", operation)),
    )
    return component
