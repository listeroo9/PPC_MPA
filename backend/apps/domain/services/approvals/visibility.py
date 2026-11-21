"""Public-map visibility impact of approval decisions (Phase 2B, Option D).

The publication policy is unchanged: an MPA is public only while every active
top-level component has an eligible boundary (``publication.project_public_mpa``).
Approving some component changes can therefore hide a currently public MPA,
for example a new top-level component that has no boundary yet.

Approvals that can have this effect are evaluated inside the decision
transaction: visibility is computed before and after the change is applied.
If a public MPA would disappear, the Admin must acknowledge that specific MPA
in the same decision; otherwise the approval is refused and rolled back. An
acknowledgement sent when there is no such impact is refused too, so it can't
act as a blanket confirmation.
"""

from apps.domain.models import Mpa
from apps.domain.selectors.mpas import list_public_mpa_sources
from apps.domain.services.publication import project_public_mpa

from .errors import ApprovalRequestConflict, workflow_error

# Target-only workflows whose approval can hide a public MPA.
# Retiring the last active top-level component leaves the MPA without a top-level component, which the
# publication policy hides (publication.project_public_mpa), so it needs the same acknowledgement as
# reactivation (Phase 2E-H).
LEGACY_VISIBILITY_CHECKED = frozenset({("mpa_component", "reactivate"), ("mpa_component", "retire")})

# How a lifecycle action hides the MPA. Without an entry, the wording describes a component that lacks a
# published boundary (the reactivation and new-component case).
VISIBILITY_CONSEQUENCE = {
    ("mpa_component", "retire"): (
        "because it would no longer have any active top-level component with a published boundary. "
        "Reactivate a component to restore it"
    ),
}
_DEFAULT_CONSEQUENCE = "until the affected component has a published boundary"


def mpa_is_publicly_visible(mpa_id):
    """Whether the MPA currently appears in the public MPA projection."""
    if mpa_id is None:
        return False
    source = list_public_mpa_sources().filter(mpa_id=mpa_id).first()
    return source is not None and project_public_mpa(source) is not None


def validate_acknowledgement_shape(acknowledgement):
    if acknowledgement is None:
        return None
    if not isinstance(acknowledgement, dict) or acknowledgement.get("mpa_id") is None:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_payload_invalid",
            "A public visibility acknowledgement must name the affected MPA.",
        )
    return acknowledgement


def refuse_unexpected_acknowledgement(acknowledgement):
    if acknowledgement is not None:
        raise workflow_error(
            ApprovalRequestConflict,
            "public_visibility_acknowledgement_unexpected",
            "This approval does not remove an MPA from the public map, so no "
            "acknowledgement applies.",
        )


def evaluate_public_visibility_impact(
    *, mpa_id, was_visible, acknowledgement, verb="Approving this request", consequence=None
):
    """Compare post-change visibility with ``was_visible`` and enforce acknowledgement.

    Must run after the change is applied, inside the same transaction, so a
    refusal rolls the change back. Returns the audit record of an acknowledged
    impact, or None when there is no impact.
    """
    hides = was_visible and not mpa_is_publicly_visible(mpa_id)
    if not hides:
        refuse_unexpected_acknowledgement(acknowledgement)
        return None
    mpa_name = Mpa.objects.filter(pk=mpa_id).values_list("name", flat=True).first()
    acknowledged_id = acknowledgement.get("mpa_id") if acknowledgement else None
    if acknowledged_id is None or str(acknowledged_id) != str(mpa_id):
        raise workflow_error(
            ApprovalRequestConflict,
            "unacknowledged_public_visibility_conflict",
            f"{verb} removes {mpa_name or 'the MPA'} from the public map "
            f"{consequence or _DEFAULT_CONSEQUENCE}. Acknowledge that "
            "MPA explicitly to continue.",
            mpa_id=str(mpa_id),
            mpa_name=mpa_name,
            acknowledged_mpa_id=str(acknowledged_id) if acknowledged_id is not None else None,
        )
    return {
        "mpa_id": str(mpa_id),
        "mpa_name": mpa_name,
        "hidden_from_public_map": True,
        "acknowledged": True,
    }


def apply_with_public_visibility_check(
    *, mpa_id, acknowledgement, apply, actor, verb="Saving this change", consequence=None
):
    """Run a direct Admin change under the same public-visibility rule as approvals.

    The change and the before/after visibility check share one transaction, so
    an unacknowledged change that would remove a public MPA from the public map
    is refused and rolled back. An acknowledged impact is audited.
    """
    import uuid as _uuid

    from django.db import transaction
    from django.utils import timezone

    from apps.domain.models import AuditLog

    validate_acknowledgement_shape(acknowledgement)
    with transaction.atomic():
        was_visible = mpa_is_publicly_visible(mpa_id)
        result = apply()
        impact = evaluate_public_visibility_impact(
            mpa_id=mpa_id,
            was_visible=was_visible,
            acknowledgement=acknowledgement,
            verb=verb,
            consequence=consequence,
        )
        if impact is not None:
            AuditLog.objects.create(
                audit_log_id=_uuid.uuid4(),
                actor_user=actor,
                action="public_visibility_impact_acknowledged",
                entity_type="mpa",
                entity_id=mpa_id,
                mpa_id=mpa_id,
                status="Success",
                module="MPA Spatial",
                target_label=impact.get("mpa_name") or "MPA",
                details="Admin acknowledged that a direct component change removes this MPA from the public map.",
                metadata={"public_visibility": impact},
                created_at=timezone.now(),
            )
        return result, impact
