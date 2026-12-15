import uuid

from django.db import transaction
from django.utils import timezone

from apps.domain.models import (
    AuditLog,
    EffectivenessAssessment,
    MeatAssessmentResponse,
    MeatItem,
    Mpa,
)
from apps.domain.services.notifications import create_notification, notify_active_admins
from apps.domain.services.errors import DomainValidationError, ValidationResult
from apps.domain.services.lifecycle_commands import (
    LifecyclePermissionDenied,
    _normalized_reason,
    _require_active_admin,
)

MEAT_ITEM_COUNT = 48
MEAT_LEVEL_REQUIREMENTS = {
    1: (20, 1),
    2: (31, 3),
    3: (47, 5),
    4: (63, 7),
}
MEAT_FOCUS_ITEM_CODES = {
    "management-plan": ("1.2.1", "1.2.2", "1.2.4", "3.1.1", "4.1.2"),
    "management-body": ("1.2.3", "1.4.1", "1.4.2", "3.1.3", "3.1.6", "4.1.1", "4.1.4"),
    "legal-instrument": ("1.3.1", "1.3.2", "1.3.3"),
    "community-participation": ("1.1.1", "1.1.2"),
    "financing": ("1.4.3", "2.1.6", "3.1.2", "3.1.9", "4.1.3", "4.1.11"),
    "iec": ("1.4.4", "2.1.7", "2.1.8", "3.1.5", "4.1.7"),
    "enforcement": ("1.4.5", "1.4.6", "2.1.1", "2.1.2", "2.1.3", "2.1.4", "2.1.5", "3.1.4", "3.1.10", "4.1.8"),
    "monitoring-evaluation": ("1.1.3", "1.4.7", "2.1.9", "3.1.7", "3.1.8", "3.1.11", "4.1.5", "4.1.6"),
    "site-development": ("4.1.9", "4.1.10"),
}


class MeatAssessmentConflict(Exception):
    def __init__(self, message, *, code="meat_assessment_conflict"):
        super().__init__(message)
        self.code = code


INACTIVE_MESSAGE = "This MEAT assessment is inactive. An Admin must reactivate it before it can be edited, submitted, reviewed or returned."


def _require_active_lifecycle(assessment):
    """Called on a row already locked with select_for_update, so a concurrent lifecycle change is serialized before or after."""
    if assessment.lifecycle_status != "active":
        raise MeatAssessmentConflict(INACTIVE_MESSAGE, code="meat_assessment_inactive")


class MeatAssessmentPermissionError(Exception):
    pass


def _validate_mpa(mpa_id, *, assessment_date=None, require_establishment=False):
    result = ValidationResult()
    mpa = Mpa.objects.filter(
        mpa_id=mpa_id,
        deleted_at__isnull=True,
    ).exclude(status="archived").filter(archived_at__isnull=True).first()
    if mpa is None:
        result.add_error("meat_mpa_unavailable", "Select an active MPA.")
        result.raise_if_invalid()
    if require_establishment and (
        mpa.date_established is None or assessment_date is None
    ):
        result.add_error(
            "meat_mpa_age_unresolved",
            "MPA establishment and assessment dates are required to determine age eligibility.",
        )
        result.raise_if_invalid()
    return mpa


def _audit(*, actor, assessment, action, changed_fields=None, extra_metadata=None):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action=action,
        entity_type="effectiveness_assessment",
        entity_id=assessment.assessment_id,
        mpa=assessment.mpa,
        status="Success",
        module="MEAT Assessment",
        target_label=f"{assessment.mpa.name} · {assessment.assessment_date}",
        details=f"{action.replace('_', ' ').capitalize()} for assessment {assessment.assessment_id}.",
        metadata={
            "assessment_id": str(assessment.assessment_id),
            "mpa_id": str(assessment.mpa_id),
            "changed_fields": sorted(changed_fields or []),
            **(extra_metadata or {}),
        },
        created_at=timezone.now(),
    )


def _editable_assessment(*, assessment_id, actor):
    if actor.role_code != "staff":
        raise MeatAssessmentPermissionError("Only Staff can edit MEAT assessments.")
    assessment = (
        EffectivenessAssessment.objects.select_for_update()
        .select_related("mpa")
        .filter(
            assessment_id=assessment_id,
            submitted_by_id=actor.user_id,
        )
        .first()
    )
    if assessment is None:
        return None
    _require_active_lifecycle(assessment)
    if assessment.status not in {"draft", "returned"}:
        raise MeatAssessmentConflict(
            f"Assessments in {assessment.status} status cannot be edited."
        )
    return assessment


def _responses_by_item(assessment):
    return {
        response.meat_item_id: response
        for response in MeatAssessmentResponse.objects.select_related("meat_item").filter(
            assessment=assessment
        )
    }


def calculate_meat_result(*, items, responses, assessment_date, establishment_date):
    response_points = {
        response.meat_item_id: response.actual_points
        for response in responses
    }
    level_scores = {
        level: sum(
            (response_points.get(item.meat_item_id) or 0)
            for item in items
            if item.level_number == level
        )
        for level in range(1, 5)
    }
    thresholds_satisfied = {
        level: all(
            response_points.get(item.meat_item_id) == item.max_points
            for item in items
            if item.level_number == level and item.is_threshold
        )
        for level in range(1, 5)
    }
    total = sum(level_scores.values())
    elapsed_years = assessment_date.year - establishment_date.year
    if (
        (assessment_date.month, assessment_date.day)
        < (establishment_date.month, establishment_date.day)
    ):
        elapsed_years -= 1
    age_ok = {
        level: elapsed_years >= requirement[1]
        for level, requirement in MEAT_LEVEL_REQUIREMENTS.items()
    }
    level1 = (
        age_ok[1]
        and level_scores[1] >= MEAT_LEVEL_REQUIREMENTS[1][0]
        and thresholds_satisfied[1]
    )
    level2 = (
        level1
        and age_ok[2]
        and level_scores[1] + level_scores[2] >= MEAT_LEVEL_REQUIREMENTS[2][0]
        and thresholds_satisfied[2]
    )
    level3 = (
        level2
        and age_ok[3]
        and sum(level_scores[level] for level in (1, 2, 3))
        >= MEAT_LEVEL_REQUIREMENTS[3][0]
        and thresholds_satisfied[3]
    )
    level4 = (
        level3
        and age_ok[4]
        and total >= MEAT_LEVEL_REQUIREMENTS[4][0]
        and thresholds_satisfied[4]
    )
    rating = (
        "Unresolved (24)"
        if total == 24
        else "Fair"
        if total < 24
        else "Good"
        if total <= 39
        else "Very Good"
        if total <= 61
        else "Excellent"
    )
    achieved = (
        "Institutionalized"
        if level4
        else "Sustained"
        if level3
        else "Strengthened"
        if level2
        else "Established"
        if level1
        else "Under Establishment"
    )
    items_by_code = {item.item_code: item for item in items}
    responses_by_item = {
        response.meat_item_id: response.actual_points
        for response in responses
    }
    management_focus_scores = {}
    for focus, item_codes in MEAT_FOCUS_ITEM_CODES.items():
        focus_items = [items_by_code[code] for code in item_codes if code in items_by_code]
        actual = sum(responses_by_item.get(item.meat_item_id) or 0 for item in focus_items)
        maximum = sum(item.max_points for item in focus_items)
        management_focus_scores[focus] = {
            "actual": actual,
            "max": maximum,
            "percentage": (actual / maximum * 100) if maximum else 0,
            "item_codes": [item.item_code for item in focus_items],
        }
    return {
        "level_scores": {str(level): level_scores[level] for level in range(1, 5)},
        "total_cumulative_score": total,
        "overall_rating": rating,
        "management_level_achieved": achieved,
        "thresholds_satisfied": {str(level): thresholds_satisfied[level] for level in range(1, 5)},
        "age_years": elapsed_years,
        "management_focus_scores": management_focus_scores,
    }


def _validate_responses(*, assessment, require_complete):
    items = list(MeatItem.objects.order_by("sequence_number", "meat_item_id"))
    result = ValidationResult()
    if len(items) != MEAT_ITEM_COUNT:
        result.add_error(
            "meat_catalog_incomplete",
            "The authoritative MEAT catalog must contain exactly 48 items.",
            expected=MEAT_ITEM_COUNT,
            actual=len(items),
        )
        result.raise_if_invalid(MeatAssessmentValidationError)
    responses = list(
        MeatAssessmentResponse.objects.select_related("meat_item").filter(
            assessment=assessment
        )
    )
    response_map = {response.meat_item_id: response for response in responses}
    missing = [
        item.item_code for item in items if item.meat_item_id not in response_map
        or (require_complete and response_map[item.meat_item_id].actual_points is None)
    ]
    invalid = []
    for response in responses:
        value = response.actual_points
        allowed = {None, 0, response.meat_item.max_points}
        if value not in allowed:
            invalid.append(response.meat_item.item_code)
    if missing:
        result.add_error(
            "meat_responses_incomplete",
            "Every MEAT item must have an answer before submission.",
            missing_item_codes=missing,
        )
    if invalid:
        result.add_error(
            "meat_response_points_invalid",
            "MEAT points must be zero or the item's maximum value.",
            invalid_item_codes=invalid,
        )
    result.raise_if_invalid(MeatAssessmentValidationError)
    return items, responses


class MeatAssessmentValidationError(DomainValidationError):
    domain_code = "meat_assessment_validation_error"


@transaction.atomic
def create_meat_draft(*, actor, mpa_id, assessment_date, evaluator_name="", evaluator_organization=None, evaluator_role=None, notes=None):
    if actor.role_code != "staff":
        raise MeatAssessmentPermissionError("Only Staff can create MEAT assessments.")
    mpa = _validate_mpa(mpa_id, assessment_date=assessment_date)
    now = timezone.now()
    assessment = EffectivenessAssessment.objects.create(
        assessment_id=uuid.uuid4(),
        mpa=mpa,
        assessment_date=assessment_date,
        submitted_by=actor,
        status="draft",
        evaluator_name=evaluator_name.strip(),
        evaluator_organization=(evaluator_organization or "").strip() or None,
        evaluator_role=(evaluator_role or "").strip() or None,
        notes=(notes or "").strip() or None,
        created_at=now,
        updated_at=now,
    )
    _audit(actor=actor, assessment=assessment, action="meat_assessment_created")
    return assessment


@transaction.atomic
def update_meat_assessment(*, assessment_id, actor, **values):
    assessment = _editable_assessment(assessment_id=assessment_id, actor=actor)
    if assessment is None:
        return None
    changed_fields = set(values)
    if "mpa_id" in values:
        assessment.mpa = _validate_mpa(
            values.pop("mpa_id"), assessment_date=values.get("assessment_date", assessment.assessment_date)
        )
    for field in ("assessment_date", "evaluator_name", "evaluator_organization", "evaluator_role", "notes"):
        if field in values:
            value = values[field]
            if field in {"evaluator_organization", "evaluator_role", "notes"}:
                value = (value or "").strip() or None
            elif field == "evaluator_name":
                value = value.strip()
            setattr(assessment, field, value)
    if not assessment.assessment_date:
        result = ValidationResult()
        result.add_error("meat_assessment_date_required", "Evaluation date is required.")
        result.raise_if_invalid(MeatAssessmentValidationError)
    _validate_mpa(assessment.mpa_id, assessment_date=assessment.assessment_date)
    assessment.updated_at = timezone.now()
    assessment.save()
    _audit(
        actor=actor,
        assessment=assessment,
        action="meat_assessment_updated",
        changed_fields=changed_fields,
    )
    return assessment


@transaction.atomic
def save_meat_responses(*, assessment_id, actor, responses):
    assessment = _editable_assessment(assessment_id=assessment_id, actor=actor)
    if assessment is None:
        return None
    item_codes = [entry["item_code"] for entry in responses]
    items = {
        item.item_code: item
        for item in MeatItem.objects.filter(item_code__in=item_codes)
    }
    invalid_codes = sorted(set(item_codes) - set(items))
    if invalid_codes:
        result = ValidationResult()
        result.add_error(
            "meat_item_unknown",
            "Responses reference items outside the authoritative MEAT catalog.",
            item_codes=invalid_codes,
        )
        result.raise_if_invalid(MeatAssessmentValidationError)
    seen = set()
    for entry in responses:
        code = entry["item_code"]
        if code in seen:
            result = ValidationResult()
            result.add_error(
                "meat_response_duplicate",
                "A response may be supplied only once per item.",
                item_code=code,
            )
            result.raise_if_invalid(MeatAssessmentValidationError)
        seen.add(code)
        points = entry.get("actual_points")
        if points is not None and points not in {0, items[code].max_points}:
            result = ValidationResult()
            result.add_error(
                "meat_response_points_invalid",
                "MEAT points must be zero or the item's maximum value.",
                item_code=code,
                max_points=items[code].max_points,
            )
            result.raise_if_invalid(MeatAssessmentValidationError)
    now = timezone.now()
    existing_responses = {
        response.meat_item_id: response
        for response in MeatAssessmentResponse.objects.filter(
            assessment=assessment,
            meat_item_id__in=[item.meat_item_id for item in items.values()],
        )
    }
    for entry in responses:
        item = items[entry["item_code"]]
        response = existing_responses.get(item.meat_item_id)
        if response is None:
            MeatAssessmentResponse.objects.create(
                response_id=uuid.uuid4(),
                assessment=assessment,
                meat_item=item,
                actual_points=entry.get("actual_points"),
                remarks=entry.get("remarks"),
                created_at=now,
                updated_at=now,
            )
        else:
            response.actual_points = entry.get("actual_points")
            response.remarks = entry.get("remarks")
            response.updated_at = now
            response.save(
                update_fields=["actual_points", "remarks", "updated_at"]
            )
    assessment.updated_at = now
    assessment.save(update_fields=["updated_at"])
    _audit(
        actor=actor,
        assessment=assessment,
        action="meat_assessment_responses_saved",
        changed_fields={"responses"},
    )
    return assessment


def _validate_submission(*, assessment):
    _validate_mpa(
        assessment.mpa_id,
        assessment_date=assessment.assessment_date,
        require_establishment=True,
    )
    items, responses = _validate_responses(assessment=assessment, require_complete=True)
    calculate_meat_result(
        items=items,
        responses=responses,
        assessment_date=assessment.assessment_date,
        establishment_date=assessment.mpa.date_established,
    )
    return items, responses


@transaction.atomic
def submit_meat_assessment(*, assessment_id, actor):
    assessment = _editable_assessment(assessment_id=assessment_id, actor=actor)
    if assessment is None:
        return None
    previous_status = assessment.status
    _validate_submission(assessment=assessment)
    assessment.status = "submitted"
    assessment.updated_at = timezone.now()
    assessment.save(update_fields=["status", "updated_at"])
    _audit(
        actor=actor,
        assessment=assessment,
        action=(
            "meat_assessment_resubmitted"
            if previous_status == "returned"
            else "meat_assessment_submitted"
        ),
    )
    notify_active_admins(
        event_key="meat_assessment_submitted",
        entity_id=assessment.assessment_id,
        title="MEAT assessment submitted",
        message=f"A MEAT assessment for {assessment.mpa.name} is ready for review.",
        mpa_id=assessment.mpa_id,
        created_at=assessment.updated_at,
    )
    return assessment


@transaction.atomic
def return_meat_assessment(*, assessment_id, actor, reason):
    if actor.role_code != "admin":
        raise MeatAssessmentPermissionError("Only Admin can return MEAT assessments.")
    reason = (reason or "").strip()
    if not reason:
        result = ValidationResult()
        result.add_error("meat_return_reason_required", "A return reason is required.")
        result.raise_if_invalid(MeatAssessmentValidationError)
    assessment = (
        EffectivenessAssessment.objects.select_for_update()
        .select_related("mpa")
        .filter(assessment_id=assessment_id)
        .first()
    )
    if assessment is None:
        return None
    _require_active_lifecycle(assessment)
    if assessment.status != "submitted":
        raise MeatAssessmentConflict("Only submitted assessments can be returned.")
    assessment.status = "returned"
    assessment.admin_feedback = reason
    assessment.returned_by = actor
    assessment.returned_at = timezone.now()
    assessment.updated_at = assessment.returned_at
    assessment.save(
        update_fields=[
            "status",
            "admin_feedback",
            "returned_by",
            "returned_at",
            "updated_at",
        ]
    )
    _audit(actor=actor, assessment=assessment, action="meat_assessment_returned")
    create_notification(
        recipient_user_id=assessment.submitted_by_id,
        notification_type="meat_assessment_returned",
        title="MEAT assessment returned",
        message=f"Your MEAT assessment for {assessment.mpa.name} was returned. Reason: {reason}",
        rejection_reason=reason,
        mpa_id=assessment.mpa_id,
        deduplication_key=(
            f"meat_assessment_returned:{assessment.assessment_id}:"
            f"{assessment.submitted_by_id}:{assessment.returned_at.isoformat()}"
        ),
        created_at=assessment.returned_at,
    )
    return assessment


@transaction.atomic
def review_meat_assessment(*, assessment_id, actor):
    if actor.role_code != "admin":
        raise MeatAssessmentPermissionError("Only Admin can review MEAT assessments.")
    assessment = (
        EffectivenessAssessment.objects.select_for_update()
        .select_related("mpa")
        .filter(assessment_id=assessment_id)
        .first()
    )
    if assessment is None:
        return None
    _require_active_lifecycle(assessment)
    if assessment.status != "submitted":
        raise MeatAssessmentConflict("Only submitted assessments can be reviewed.")
    _validate_submission(assessment=assessment)
    now = timezone.now()
    assessment.status = "reviewed"
    assessment.reviewed_by = actor
    assessment.reviewed_at = now
    assessment.updated_at = now
    assessment.save(
        update_fields=["status", "reviewed_by", "reviewed_at", "updated_at"]
    )
    _audit(actor=actor, assessment=assessment, action="meat_assessment_reviewed")
    create_notification(
        recipient_user_id=assessment.submitted_by_id,
        notification_type="meat_assessment_reviewed",
        title="MEAT assessment reviewed",
        message=f"Your MEAT assessment for {assessment.mpa.name} has been reviewed.",
        mpa_id=assessment.mpa_id,
        deduplication_key=(
            f"meat_assessment_reviewed:{assessment.assessment_id}:"
            f"{assessment.submitted_by_id}:{now.isoformat()}"
        ),
        created_at=now,
    )
    return assessment


LIFECYCLE_TARGETS = {
    # target: (required current state, audit action, notification type, verb for messages)
    "inactive": ("active", "meat_assessment_deactivated", "meat_assessment_deactivated", "deactivate"),
    "active": ("inactive", "meat_assessment_reactivated", "meat_assessment_reactivated", "reactivate"),
}


@transaction.atomic
def set_meat_assessment_lifecycle(*, assessment_id, actor, target, reason):
    """Deactivate (``target="inactive"``) or reactivate (``target="active"``) a MEAT assessment. Admin only.

    * Works in every workflow status and never changes it (an SQL trigger enforces this too: a transition may change
      only the lifecycle columns).
    * Reactivation restores the record exactly; it does not re-review or re-check the MPA. Whether a reactivated
      Reviewed assessment is recognized again is decided by the existing selectors (MPA eligibility, integrity).
    * The row is locked like every workflow command (select_for_update), so a concurrent edit, submission, review or
      return is serialized: whichever commits first wins and the other sees the new state.
    * No cache is invalidated: public MEAT and Research responses are built per request and are not server-cached
      (see system_settings.public_assessment_dates_shown and the Research README).
    """
    if target not in LIFECYCLE_TARGETS:
        raise ValueError("Unsupported MEAT lifecycle target.")
    required_state, action, notification_type, verb = LIFECYCLE_TARGETS[target]
    if getattr(actor, "role_code", None) != "admin":
        raise MeatAssessmentPermissionError(f"Only Admin can {verb} MEAT assessments.")
    text = _normalized_reason(reason, required=True, noun=f"{verb} a MEAT assessment")
    try:
        admin = _require_active_admin(actor)
    except LifecyclePermissionDenied as exc:
        raise MeatAssessmentPermissionError(f"Only an active Admin can {verb} MEAT assessments.") from exc
    assessment = (
        EffectivenessAssessment.objects.select_for_update(of=("self",))
        .select_related("mpa")
        .filter(assessment_id=assessment_id)
        .first()
    )
    if assessment is None:
        return None
    if assessment.lifecycle_status != required_state:
        raise MeatAssessmentConflict(
            f"This MEAT assessment is already {assessment.lifecycle_status}.",
            code="meat_assessment_lifecycle_stale",
        )
    previous = assessment.lifecycle_status
    now = timezone.now()
    assessment.lifecycle_status = target
    assessment.lifecycle_changed_at = now
    assessment.lifecycle_changed_by = admin
    assessment.lifecycle_reason = text
    assessment.updated_at = now
    assessment.save(
        update_fields=[
            "lifecycle_status",
            "lifecycle_changed_at",
            "lifecycle_changed_by",
            "lifecycle_reason",
            "updated_at",
        ]
    )
    _audit(
        actor=admin,
        assessment=assessment,
        action=action,
        changed_fields={"lifecycle_status"},
        extra_metadata={
            "reason": text,
            "previous_lifecycle_status": previous,
            "new_lifecycle_status": target,
            # Unchanged by design; recorded so the audit trail shows which workflow state was (de)activated.
            "workflow_status": assessment.status,
        },
    )
    deactivated = target == "inactive"
    create_notification(
        recipient_user_id=assessment.submitted_by_id,
        notification_type=notification_type,
        title="MEAT assessment deactivated" if deactivated else "MEAT assessment reactivated",
        message=(
            f"Your MEAT assessment for {assessment.mpa.name} ({assessment.assessment_date}) was deactivated by an Admin "
            f"and is no longer part of recognized results. Reason: {text}"
            if deactivated
            else f"Your MEAT assessment for {assessment.mpa.name} ({assessment.assessment_date}) was reactivated by an Admin "
            f"with its {assessment.status} status unchanged. Reason: {text}"
        ),
        rejection_reason=text if deactivated else None,
        mpa_id=assessment.mpa_id,
        deduplication_key=(
            f"{notification_type}:{assessment.assessment_id}:{assessment.submitted_by_id}:{now.isoformat()}"
        ),
        created_at=now,
    )
    return assessment
