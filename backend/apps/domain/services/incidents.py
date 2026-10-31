import re
import uuid

from django.contrib.gis.geos import Point
from django.db import transaction
from django.utils import timezone

from apps.domain.models import AuditLog, FieldIncident, FieldIncidentAnalysis, Mpa
from apps.domain.services.errors import DomainValidationError, ValidationResult
from apps.domain.services.notifications import create_notification, notify_active_admins

INCIDENT_EDITABLE_STATES = {"draft", "returned"}
STAFF_STATUS_TRANSITIONS = {
    "Open": {"Investigating"},
    "Investigating": {"Open", "Resolved"},
    "Resolved": {"Investigating", "Open"},
}
ADMIN_STATUS_TRANSITIONS = {
    **STAFF_STATUS_TRANSITIONS,
    "Open": {"Investigating", "Archived"},
    "Investigating": {"Open", "Resolved", "Archived"},
    "Resolved": {"Investigating", "Open", "Archived"},
}


class FieldIncidentConflict(Exception):
    pass


class FieldIncidentPermissionError(Exception):
    pass


def _normalize_text(value):
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", value.lower())).strip()


def derive_incident_analysis(incident):
    normalized_text = _normalize_text(
        " ".join(
            value or ""
            for value in (
                incident.violation_type,
                incident.suspects,
                incident.evidence_description,
                incident.location_description,
                incident.notes,
                incident.incident_narrative,
                incident.immediate_action,
            )
        )
    )
    risk_keywords = (
        ("cyanide", "Poisonous fishing method detected"),
        ("dynamite", "Explosive fishing detected"),
        ("trawling", "Destructive trawling detected"),
        ("oil spill", "Oil spill pollution detected"),
        ("coral", "Coral reef sensitivity increased"),
        ("poaching", "Wildlife poaching behavior detected"),
        ("illegal nets", "Illegal net fishing detected"),
        ("multiple boats", "Multiple vessel activity present"),
        ("night operation", "Night operation carries enforcement risk"),
        ("illegal fishing", "Illegal fishing risk observed"),
    )
    detected_risk_factors = [
        label for phrase, label in risk_keywords if phrase in normalized_text
    ]
    suspects = (incident.suspects or "").lower()
    if (
        ("boat" in suspects or "vessel" in suspects)
        and "Multiple vessel activity present" not in detected_risk_factors
    ):
        detected_risk_factors.append("Multiple vessel activity present")

    manual_severity_weight = {
        "critical": 4,
        "high": 3,
        "medium": 2,
        "low": 1,
    }.get((incident.severity or "").lower(), 0)
    severity_signals = (
        "cyanide",
        "dynamite",
        "oil spill",
        "poaching",
        "trawling",
        "coral",
        "illegal nets",
        "multiple boats",
        "night operation",
    )
    signal_count = sum(phrase in normalized_text for phrase in severity_signals)
    severity_score = min(4, manual_severity_weight + min(signal_count, 3))
    suggested_severity = (
        "Critical"
        if severity_score >= 4
        else "High"
        if severity_score == 3
        else "Medium"
        if severity_score == 2
        else "Low"
    )

    priority_score = severity_score * 20 + len(detected_risk_factors) * 8 + (
        6 if incident.suspects else 0
    )
    priority_level = (
        "CRITICAL"
        if priority_score >= 80
        or severity_score >= 4
        or "dynamite" in normalized_text
        or "cyanide" in normalized_text
        else "HIGH"
        if priority_score >= 60 or severity_score == 3
        else "MEDIUM"
        if priority_score >= 35 or severity_score == 2
        else "LOW"
    )

    if any("Explosive" in factor or "Poisonous" in factor for factor in detected_risk_factors):
        recommended_action = "Immediate patrol coordination recommended."
    elif any("Oil spill" in factor for factor in detected_risk_factors):
        recommended_action = "Dispatch a pollution response team and monitor water quality."
    elif any("Coral reef" in factor for factor in detected_risk_factors):
        recommended_action = "Coordinate reef protection and compliance patrols."
    elif any("Wildlife poaching" in factor for factor in detected_risk_factors):
        recommended_action = "Notify wildlife enforcement and secure the perimeter."
    else:
        recommended_action = "Review field details and assign a coordinated patrol response."

    summary_parts = []
    if incident.violation_type:
        summary_parts.append(incident.violation_type)
    if detected_risk_factors:
        summary_parts.append(detected_risk_factors[0])
    summary_base = (
        f"{'; '.join(summary_parts)}."
        if summary_parts
        else "Field incident recorded."
    )
    summary = (
        f"{summary_base} "
        f"{'High-risk activity flagged for operations.' if detected_risk_factors else 'Incident appears routine but should be monitored.'}"
    )
    return {
        "summary": summary,
        "recommended_action": recommended_action,
        "suggested_severity": suggested_severity,
        "priority_level": priority_level,
        "detected_risk_factors": detected_risk_factors,
    }


def _refresh_analysis(incident):
    values = derive_incident_analysis(incident)
    analysis, created = FieldIncidentAnalysis.objects.get_or_create(
        incident=incident,
        defaults={"analysis_id": uuid.uuid4(), "created_at": timezone.now(), **values},
    )
    if not created:
        for field, value in values.items():
            setattr(analysis, field, value)
        analysis.save(update_fields=(*values.keys(),))
    return analysis


def _audit(*, actor, incident, action, previous_status=None, new_status=None):
    metadata = {
        "incident_id": str(incident.incident_id),
        "mpa_id": str(incident.mpa_id) if incident.mpa_id else None,
    }
    if previous_status is not None:
        metadata["previous_status"] = previous_status
    if new_status is not None:
        metadata["new_status"] = new_status
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action=action,
        entity_type="field_incident",
        entity_id=incident.incident_id,
        mpa=incident.mpa,
        status="Success",
        module="Field Incidents",
        target_label=f"Field incident {incident.incident_id}",
        details=f"{action.replace('_', ' ').capitalize()} for incident {incident.incident_id}.",
        metadata=metadata,
        created_at=timezone.now(),
    )


def _staff_actor(actor):
    if actor.role_code != "staff":
        raise FieldIncidentPermissionError("Only Staff can create or edit incident reports.")


def _require_incident_owner(incident, actor):
    if incident.reported_by_id != actor.user_id:
        raise FieldIncidentPermissionError("Only the reporting Staff member can edit this report.")
    if incident.review_status not in INCIDENT_EDITABLE_STATES:
        raise FieldIncidentConflict(
            f"Incident reports in {incident.review_status} status cannot be edited."
        )


def _validate_submission(incident):
    result = ValidationResult()
    if not (incident.violation_type or "").strip():
        result.add_error("incident_violation_required", "Violation type is required.")
    if not (incident.incident_narrative or "").strip():
        result.add_error("incident_narrative_required", "Incident narrative is required.")
    if incident.mpa_id is None:
        result.add_error("incident_mpa_required", "Select the affected MPA.")
    if not incident.report_source:
        result.add_error("incident_source_required", "Select the report source.")
    if not incident.severity:
        result.add_error("incident_severity_required", "Select incident severity.")
    if not incident.priority:
        result.add_error("incident_priority_required", "Select incident priority.")
    if not incident.location_certainty:
        result.add_error(
            "incident_location_certainty_required",
            "Select the location certainty.",
        )
    if incident.location_certainty == "exact" and incident.location is None:
        result.add_error(
            "incident_exact_location_required",
            "Exact location certainty requires precise coordinates.",
        )
    if (
        incident.location_certainty == "approximate"
        and not (incident.location_description or "").strip()
    ):
        result.add_error(
            "incident_approximate_description_required",
            "Describe the approximate location.",
        )
    if incident.mpa_id is not None:
        mpa_is_active = Mpa.objects.filter(
            mpa_id=incident.mpa_id,
            deleted_at__isnull=True,
            status="active",
            archived_at__isnull=True,
        ).exists()
        if not mpa_is_active:
            result.add_error("incident_mpa_unavailable", "Select an active MPA.")
    result.raise_if_invalid()


def _writable_incident_fields(fields):
    values = dict(fields)
    if "latitude" in values or "longitude" in values:
        latitude = values.pop("latitude", None)
        longitude = values.pop("longitude", None)
        values["location"] = (
            Point(longitude, latitude, srid=4326)
            if latitude is not None and longitude is not None
            else None
        )
    if "mpa_id" in values:
        values["mpa_id"] = values.pop("mpa_id")
    return values


@transaction.atomic
def create_field_incident_draft(*, actor, **fields):
    _staff_actor(actor)
    now = timezone.now()
    values = _writable_incident_fields(fields)
    incident = FieldIncident.objects.create(
        incident_id=uuid.uuid4(),
        reported_by=actor,
        status="Open",
        review_status="draft",
        reported_at=now,
        created_at=now,
        updated_at=now,
        **values,
    )
    _refresh_analysis(incident)
    _audit(actor=actor, incident=incident, action="field_incident_draft_created")
    return incident


@transaction.atomic
def update_field_incident_draft(*, incident_id, actor, **fields):
    _staff_actor(actor)
    incident = FieldIncident.objects.select_for_update().filter(
        incident_id=incident_id
    ).first()
    if incident is None:
        return None
    _require_incident_owner(incident, actor)
    values = _writable_incident_fields(fields)
    for field, value in values.items():
        setattr(incident, field, value)
    incident.updated_at = timezone.now()
    incident.save()
    _refresh_analysis(incident)
    _audit(actor=actor, incident=incident, action="field_incident_draft_updated")
    return incident


@transaction.atomic
def submit_field_incident(*, incident_id, actor):
    _staff_actor(actor)
    incident = FieldIncident.objects.select_for_update().filter(
        incident_id=incident_id,
        reported_by_id=actor.user_id,
    ).first()
    if incident is None:
        return None
    if incident.review_status not in INCIDENT_EDITABLE_STATES:
        raise FieldIncidentConflict(
            f"Incident reports in {incident.review_status} status cannot be submitted."
        )
    _validate_submission(incident)
    was_returned = incident.review_status == "returned"
    incident.review_status = "pending_review"
    incident.updated_at = timezone.now()
    incident.save(update_fields=("review_status", "updated_at"))
    _audit(
        actor=actor,
        incident=incident,
        action="field_incident_resubmitted" if was_returned else "field_incident_submitted",
    )
    notify_active_admins(
        event_key="field_incident_submitted",
        entity_id=incident.incident_id,
        title="Field incident submitted",
        message=f"A field incident report for {incident.mpa.name} is ready for review.",
        mpa_id=incident.mpa_id,
        created_at=incident.updated_at,
    )
    return incident


@transaction.atomic
def review_field_incident(*, incident_id, actor, approve, feedback=None):
    if actor.role_code != "admin":
        raise FieldIncidentPermissionError("Only Admin can review incident reports.")
    incident = FieldIncident.objects.select_for_update().filter(
        incident_id=incident_id
    ).first()
    if incident is None:
        return None
    if incident.review_status != "pending_review":
        raise FieldIncidentConflict("Only pending reports can be reviewed.")
    now = timezone.now()
    incident.reviewed_by = actor
    incident.reviewed_at = now
    incident.updated_at = now
    if approve:
        incident.review_status = "approved"
        incident.status = "Open"
        action = "field_incident_approved"
        update_fields = (
            "review_status",
            "reviewed_by",
            "reviewed_at",
            "status",
            "updated_at",
        )
    else:
        if not (feedback or "").strip():
            result = ValidationResult()
            result.add_error(
                "incident_review_feedback_required",
                "Provide feedback when returning an incident report.",
            )
            result.raise_if_invalid()
        incident.review_status = "returned"
        incident.review_feedback = feedback.strip()
        action = "field_incident_returned"
        update_fields = (
            "review_status",
            "reviewed_by",
            "reviewed_at",
            "review_feedback",
            "updated_at",
        )
    incident.save(update_fields=update_fields)
    _audit(actor=actor, incident=incident, action=action)
    if approve:
        notification_type = "field_incident_approved"
        title = "Field incident approved"
        message = f"Your field incident report for {incident.mpa.name} was approved."
        reason = None
    else:
        notification_type = "field_incident_returned"
        title = "Field incident returned"
        reason = incident.review_feedback
        message = f"Your field incident report for {incident.mpa.name} was returned. Feedback: {reason}"
    create_notification(
        recipient_user_id=incident.reported_by_id,
        notification_type=notification_type,
        title=title,
        message=message,
        rejection_reason=reason,
        mpa_id=incident.mpa_id,
        deduplication_key=(
            f"{notification_type}:{incident.incident_id}:"
            f"{incident.reported_by_id}:{now.isoformat()}"
        ),
        created_at=now,
    )
    return incident


@transaction.atomic
def change_field_incident_status(*, incident_id, actor, new_status):
    if actor.role_code not in {"admin", "staff"}:
        raise FieldIncidentPermissionError("Only Admin or Staff can change incident status.")
    incident = FieldIncident.objects.select_for_update().filter(
        incident_id=incident_id
    ).first()
    if incident is None:
        return None
    if incident.review_status != "approved":
        raise FieldIncidentConflict("Only approved incidents can change operational status.")
    previous_status = incident.status
    transitions = (
        ADMIN_STATUS_TRANSITIONS
        if actor.role_code == "admin"
        else STAFF_STATUS_TRANSITIONS
    )
    if new_status not in transitions.get(previous_status, set()):
        raise FieldIncidentConflict(
            f"Transition from {previous_status} to {new_status} is not allowed."
        )
    incident.status = new_status
    incident.updated_at = timezone.now()
    incident.save(update_fields=("status", "updated_at"))
    _audit(
        actor=actor,
        incident=incident,
        action="field_incident_status_changed",
        previous_status=previous_status,
        new_status=new_status,
    )
    if actor.user_id != incident.reported_by_id:
        create_notification(
            recipient_user_id=incident.reported_by_id,
            notification_type="field_incident_status_changed",
            title="Field incident status updated",
            message=(
                f"The status of your field incident for {incident.mpa.name} "
                f"changed from {previous_status} to {new_status}."
            ),
            mpa_id=incident.mpa_id,
            deduplication_key=(
                f"field_incident_status_changed:{incident.incident_id}:"
                f"{incident.reported_by_id}:{incident.updated_at.isoformat()}"
            ),
            created_at=incident.updated_at,
        )
    return incident
