import uuid

from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.domain.models import (
    AuditLog,
    Mpa,
    MpaSpatialComponent,
    Ordinance,
    OrdinanceMpa,
    OrdinanceRelationship,
    OrdinanceRule,
    OrdinanceSection,
)
from apps.domain.models.enums import (
    OrdinanceLegalStatus,
    OrdinanceRelationshipType,
    OrdinanceRuleType,
)
from apps.domain.services.errors import DomainValidationError, ValidationResult
from apps.domain.services.legal import validate_ordinance_relationship
from apps.domain.services.scope import validate_rule_scope


class OrdinanceCommandConflict(Exception):
    pass


def _record_audit(*, actor, ordinance, action, entity_type, entity_id, metadata, mpa=None):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        mpa=mpa,
        ordinance=ordinance,
        status="Success",
        module="Ordinance System",
        target_label=f"Ordinance No. {ordinance.ordinance_number}",
        details=f"{action.replace('_', ' ').capitalize()} for ordinance {ordinance.ordinance_number}.",
        metadata=metadata,
        created_at=timezone.now(),
    )


def _active_ordinance(ordinance_id, *, lock=False):
    queryset = Ordinance.objects
    if lock:
        queryset = queryset.select_for_update()
    return queryset.filter(
        ordinance_id=ordinance_id,
        deleted_at__isnull=True,
        lifecycle_status="active",
    ).first()


def _required_trimmed(values, fields):
    result = ValidationResult()
    for field in fields:
        value = values.get(field)
        if not isinstance(value, str) or not value.strip():
            result.add_error(
                f"ordinance_{field}_required",
                f"{field.replace('_', ' ').capitalize()} is required.",
                field=field,
            )
    result.raise_if_invalid()


def _validate_rule_scope(ordinance, *, scope_type, component_id):
    result = ValidationResult()
    if scope_type == "entire_mpa":
        if component_id is not None:
            result.add_error(
                "rule_scope_target_mismatch",
                "An Entire MPA rule cannot include a component ID.",
            )
        return result
    if scope_type != "component" or component_id is None:
        result.add_error(
            "rule_scope_required",
            "Choose Entire MPA or an exact spatial component scope.",
        )
        return result
    return validate_rule_scope(ordinance, component_id=component_id)


def create_ordinance(*, actor, **values):
    _required_trimmed(values, ("ordinance_number", "title", "issuing_body"))
    if values["legal_status"] not in OrdinanceLegalStatus.values:
        result = ValidationResult()
        result.add_error("ordinance_legal_status_invalid", "Legal status is not supported.")
        result.raise_if_invalid()
    try:
        with transaction.atomic():
            now = timezone.now()
            ordinance = Ordinance.objects.create(
                ordinance_id=uuid.uuid4(),
                ordinance_number=values["ordinance_number"].strip(),
                title=values["title"].strip(),
                summary=(values.get("summary") or "").strip() or None,
                issuing_body=values["issuing_body"].strip(),
                date_enacted=values.get("date_enacted"),
                effectivity_date=values.get("effectivity_date"),
                source_reference=(values.get("source_reference") or "").strip() or None,
                legal_status=values["legal_status"],
                lifecycle_status="active",
                retired_at=None,
                retired_by=None,
                retirement_reason=None,
                is_active=values["legal_status"] == "active",
                created_by=actor,
                created_at=now,
                updated_at=now,
                deleted_at=None,
            )
            _record_audit(
                actor=actor,
                ordinance=ordinance,
                action="ordinance_created",
                entity_type="ordinance",
                entity_id=ordinance.ordinance_id,
                metadata={"changed_fields": sorted(values)},
            )
            return ordinance
    except IntegrityError as exc:
        raise OrdinanceCommandConflict(
            "An ordinance with this issuing body, number, and enactment date already exists."
        ) from exc


def update_ordinance(*, ordinance_id, actor, **values):
    if not values:
        result = ValidationResult()
        result.add_error("ordinance_update_empty", "Provide at least one field to update.")
        result.raise_if_invalid()
    for field in ("ordinance_number", "title", "issuing_body"):
        if field in values and (not isinstance(values[field], str) or not values[field].strip()):
            result = ValidationResult()
            result.add_error(
                f"ordinance_{field}_required",
                f"{field.replace('_', ' ').capitalize()} cannot be empty.",
                field=field,
            )
            result.raise_if_invalid()
    if "legal_status" in values and values["legal_status"] not in OrdinanceLegalStatus.values:
        result = ValidationResult()
        result.add_error("ordinance_legal_status_invalid", "Legal status is not supported.")
        result.raise_if_invalid()
    try:
        with transaction.atomic():
            ordinance = _active_ordinance(ordinance_id, lock=True)
            if ordinance is None:
                return None
            before = {}
            for field, value in values.items():
                if field in {"ordinance_number", "title", "issuing_body"}:
                    value = value.strip()
                elif field in {"summary", "source_reference"}:
                    value = (value or "").strip() or None
                before[field] = getattr(ordinance, field)
                setattr(ordinance, field, value)
            ordinance.updated_at = timezone.now()
            ordinance.save(update_fields=[*values, "updated_at"])
            _record_audit(
                actor=actor,
                ordinance=ordinance,
                action="ordinance_updated",
                entity_type="ordinance",
                entity_id=ordinance.ordinance_id,
                metadata={
                    "changed_fields": sorted(values),
                    "previous_values": {
                        key: value.isoformat() if hasattr(value, "isoformat") else value
                        for key, value in before.items()
                    },
                },
            )
            return ordinance
    except IntegrityError as exc:
        raise OrdinanceCommandConflict(
            "An ordinance with this issuing body, number, and enactment date already exists."
        ) from exc


def associate_ordinance_with_mpa(
    *, ordinance_id, mpa_id, actor, relationship_scope="applicable", is_primary=False
):
    if not relationship_scope.strip():
        result = ValidationResult()
        result.add_error("association_scope_required", "Association scope is required.")
        result.raise_if_invalid()
    with transaction.atomic():
        ordinance = _active_ordinance(ordinance_id, lock=True)
        mpa = Mpa.objects.select_for_update().filter(
            mpa_id=mpa_id,
            deleted_at__isnull=True,
        ).first()
        if ordinance is None or mpa is None:
            return None
        existing = OrdinanceMpa.objects.select_for_update().filter(
            ordinance_id=ordinance_id,
            mpa_id=mpa_id,
        ).first()
        if existing:
            raise OrdinanceCommandConflict("This ordinance is already associated with that MPA.")
        link = OrdinanceMpa.objects.create(
            ordinance=ordinance,
            mpa=mpa,
            relationship_scope=relationship_scope.strip(),
            is_primary=is_primary,
            created_at=timezone.now(),
        )
        _record_audit(
            actor=actor,
            ordinance=ordinance,
            action="ordinance_mpa_associated",
            entity_type="ordinance_mpa",
            entity_id=ordinance.ordinance_id,
            mpa=mpa,
            metadata={
                "mpa_id": str(mpa.mpa_id),
                "relationship_scope": link.relationship_scope,
                "is_primary": link.is_primary,
            },
        )
        return link


def update_ordinance_mpa_association(
    *, ordinance_id, mpa_id, actor, relationship_scope=None, is_primary=None
):
    values = {}
    if relationship_scope is not None:
        values["relationship_scope"] = relationship_scope.strip()
    if is_primary is not None:
        values["is_primary"] = is_primary
    if not values or ("relationship_scope" in values and not values["relationship_scope"]):
        result = ValidationResult()
        result.add_error("association_update_invalid", "Provide a non-empty association field.")
        result.raise_if_invalid()
    with transaction.atomic():
        ordinance = _active_ordinance(ordinance_id, lock=True)
        if ordinance is None:
            return None
        link = OrdinanceMpa.objects.select_for_update().filter(
            ordinance_id=ordinance_id,
            mpa_id=mpa_id,
        ).first()
        if link is None:
            return None
        for field, value in values.items():
            setattr(link, field, value)
        link.save(update_fields=list(values))
        _record_audit(
            actor=actor,
            ordinance=ordinance,
            action="ordinance_mpa_association_updated",
            entity_type="ordinance_mpa",
            entity_id=ordinance.ordinance_id,
            mpa=link.mpa,
            metadata={"changed_fields": values, "mpa_id": str(mpa_id)},
        )
        return link


def create_ordinance_section(*, ordinance_id, actor, **values):
    _required_trimmed(values, ("section_label", "content"))
    try:
        with transaction.atomic():
            ordinance = _active_ordinance(ordinance_id, lock=True)
            if ordinance is None:
                return None
            section = OrdinanceSection.objects.create(
                section_id=uuid.uuid4(),
                ordinance=ordinance,
                source_document=None,
                section_label=values["section_label"].strip(),
                sequence_number=values["sequence_number"],
                title=(values.get("title") or "").strip() or None,
                content=values["content"],
                category=(values.get("category") or "").strip() or None,
                source_page=None,
                source_reference=None,
                verification_status="unreviewed",
                provenance=None,
                created_at=timezone.now(),
                updated_at=timezone.now(),
            )
            _record_audit(
                actor=actor,
                ordinance=ordinance,
                action="ordinance_section_created",
                entity_type="ordinance_section",
                entity_id=section.section_id,
                metadata={"section_label": section.section_label, "sequence_number": section.sequence_number},
            )
            return section
    except IntegrityError as exc:
        raise OrdinanceCommandConflict(
            "A section with this label already exists for the ordinance."
        ) from exc


def update_ordinance_section(*, ordinance_id, section_id, actor, **values):
    if not values:
        result = ValidationResult()
        result.add_error("section_update_empty", "Provide at least one section field to update.")
        result.raise_if_invalid()
    try:
        with transaction.atomic():
            ordinance = _active_ordinance(ordinance_id, lock=True)
            if ordinance is None:
                return None
            section = OrdinanceSection.objects.select_for_update().filter(
                section_id=section_id,
                ordinance_id=ordinance_id,
            ).first()
            if section is None:
                return None
            for field, value in values.items():
                if field == "section_label" and not value.strip():
                    result = ValidationResult()
                    result.add_error("section_label_required", "Section label cannot be empty.")
                    result.raise_if_invalid()
                setattr(section, field, value.strip() if isinstance(value, str) else value)
            section.updated_at = timezone.now()
            section.save(update_fields=[*values, "updated_at"])
            _record_audit(
                actor=actor,
                ordinance=ordinance,
                action="ordinance_section_updated",
                entity_type="ordinance_section",
                entity_id=section.section_id,
                metadata={"changed_fields": sorted(values)},
            )
            return section
    except IntegrityError as exc:
        raise OrdinanceCommandConflict(
            "A section with this label already exists for the ordinance."
        ) from exc


def list_ordinance_sections(ordinance_id):
    return OrdinanceSection.objects.filter(
        ordinance_id=ordinance_id
    ).order_by("sequence_number", "section_id")


def create_ordinance_rule(*, ordinance_id, actor, **values):
    if values["rule_type"] not in OrdinanceRuleType.values:
        result = ValidationResult()
        result.add_error("rule_type_invalid", "Rule type is not supported.")
        result.raise_if_invalid()
    with transaction.atomic():
        ordinance = _active_ordinance(ordinance_id, lock=True)
        if ordinance is None:
            return None
        scope_result = _validate_rule_scope(
            ordinance,
            scope_type=values["scope_type"],
            component_id=values.get("spatial_component_id"),
        )
        scope_result.raise_if_invalid()
        section_id = values.get("section_id")
        section = None
        if section_id is not None:
            section = OrdinanceSection.objects.filter(
                section_id=section_id,
                ordinance_id=ordinance_id,
            ).first()
            if section is None:
                result = ValidationResult()
                result.add_error("rule_section_mismatch", "The selected section does not belong to this ordinance.")
                result.raise_if_invalid()
        rule = OrdinanceRule.objects.create(
            rule_id=uuid.uuid4(),
            ordinance=ordinance,
            section=section,
            spatial_component_id=values.get("spatial_component_id"),
            source_document=None,
            rule_type=values["rule_type"],
            description=values["description"].strip(),
            scope=(values.get("scope") or "").strip() or None,
            icon_key=(values.get("icon_key") or "").strip() or None,
            source_page=None,
            verification_status="unreviewed",
            provenance=None,
            created_at=timezone.now(),
            updated_at=timezone.now(),
        )
        _record_audit(
            actor=actor,
            ordinance=ordinance,
            action="ordinance_rule_created",
            entity_type="ordinance_rule",
            entity_id=rule.rule_id,
            metadata={
                "rule_type": rule.rule_type,
                "scope_type": values["scope_type"],
                "spatial_component_id": str(rule.spatial_component_id) if rule.spatial_component_id else None,
            },
        )
        return rule


def update_ordinance_rule(*, ordinance_id, rule_id, actor, **values):
    with transaction.atomic():
        ordinance = _active_ordinance(ordinance_id, lock=True)
        if ordinance is None:
            return None
        rule = OrdinanceRule.objects.select_for_update().filter(
            rule_id=rule_id,
            ordinance_id=ordinance_id,
        ).first()
        if rule is None:
            return None
        scope_type = values.get(
            "scope_type",
            "component" if rule.spatial_component_id is not None else "entire_mpa",
        )
        component_id = values.get("spatial_component_id", rule.spatial_component_id)
        _validate_rule_scope(
            ordinance,
            scope_type=scope_type,
            component_id=component_id,
        ).raise_if_invalid()
        if "rule_type" in values and values["rule_type"] not in OrdinanceRuleType.values:
            result = ValidationResult()
            result.add_error("rule_type_invalid", "Rule type is not supported.")
            result.raise_if_invalid()
        if "section_id" in values:
            section_id = values.pop("section_id")
            if section_id is None:
                rule.section = None
            else:
                section = OrdinanceSection.objects.filter(
                    section_id=section_id,
                    ordinance_id=ordinance_id,
                ).first()
                if section is None:
                    result = ValidationResult()
                    result.add_error("rule_section_mismatch", "The selected section does not belong to this ordinance.")
                    result.raise_if_invalid()
                rule.section = section
        values.pop("scope_type", None)
        if "spatial_component_id" in values:
            rule.spatial_component_id = component_id
            values.pop("spatial_component_id")
        for field, value in values.items():
            setattr(rule, field, value.strip() if isinstance(value, str) else value)
        rule.updated_at = timezone.now()
        rule.save(update_fields=[
            "section", "spatial_component", *values.keys(), "updated_at",
        ])
        _record_audit(
            actor=actor,
            ordinance=ordinance,
            action="ordinance_rule_updated",
            entity_type="ordinance_rule",
            entity_id=rule.rule_id,
            metadata={"changed_fields": sorted(values), "scope_type": scope_type},
        )
        return rule


def create_ordinance_relationship(*, ordinance_id, actor, **values):
    try:
        with transaction.atomic():
            source = _active_ordinance(ordinance_id, lock=True)
            target = _active_ordinance(values["target_ordinance_id"], lock=True)
            if source is None or target is None:
                return None
            validation = validate_ordinance_relationship(
                source, target, values["relationship_type"]
            )
            validation.raise_if_invalid()
            relationship = OrdinanceRelationship.objects.create(
                relationship_id=uuid.uuid4(),
                source_ordinance=source,
                target_ordinance=target,
                relationship_type=values["relationship_type"],
                affected_section=None,
                source_document=None,
                source_page=None,
                source_reference=None,
                verification_status="unreviewed",
                created_by=actor,
                created_at=timezone.now(),
                effective_date=values.get("effective_date"),
                note=(values.get("note") or "").strip() or None,
            )
            _record_audit(
                actor=actor,
                ordinance=source,
                action="ordinance_relationship_created",
                entity_type="ordinance_relationship",
                entity_id=relationship.relationship_id,
                metadata={
                    "source_ordinance_id": str(source.ordinance_id),
                    "target_ordinance_id": str(target.ordinance_id),
                    "relationship_type": relationship.relationship_type,
                },
            )
            return relationship
    except IntegrityError as exc:
        raise OrdinanceCommandConflict(
            "This legal relationship already exists."
        ) from exc


def update_ordinance_relationship(*, relationship_id, actor, **values):
    try:
        with transaction.atomic():
            relationship = OrdinanceRelationship.objects.select_for_update().filter(
                relationship_id=relationship_id
            ).first()
            if relationship is None:
                return None
            source = _active_ordinance(relationship.source_ordinance_id, lock=True)
            target_id = values.get("target_ordinance_id", relationship.target_ordinance_id)
            target = _active_ordinance(target_id, lock=True)
            if source is None or target is None:
                return None
            relationship_type = values.get(
                "relationship_type", relationship.relationship_type
            )
            validate_ordinance_relationship(source, target, relationship_type).raise_if_invalid()
            if "target_ordinance_id" in values:
                relationship.target_ordinance = target
            if "relationship_type" in values:
                relationship.relationship_type = relationship_type
            if "effective_date" in values:
                relationship.effective_date = values["effective_date"]
            if "note" in values:
                relationship.note = values["note"].strip() or None
            relationship.save(
                update_fields=[
                    "target_ordinance",
                    "relationship_type",
                    "effective_date",
                    "note",
                ]
            )
            _record_audit(
                actor=actor,
                ordinance=source,
                action="ordinance_relationship_updated",
                entity_type="ordinance_relationship",
                entity_id=relationship.relationship_id,
                metadata={
                    "target_ordinance_id": str(target.ordinance_id),
                    "relationship_type": relationship.relationship_type,
                },
            )
            return relationship
    except IntegrityError as exc:
        raise OrdinanceCommandConflict(
            "This legal relationship would duplicate an existing relationship."
        ) from exc


def retire_ordinance(*, ordinance_id, actor, reason):
    reason = reason.strip()
    if not reason:
        result = ValidationResult()
        result.add_error("retirement_reason_required", "A retirement reason is required.")
        result.raise_if_invalid()
    with transaction.atomic():
        ordinance = _active_ordinance(ordinance_id, lock=True)
        if ordinance is None:
            return None
        ordinance.lifecycle_status = "retired"
        ordinance.retired_at = timezone.now()
        ordinance.retired_by = actor
        ordinance.retirement_reason = reason
        ordinance.updated_at = timezone.now()
        ordinance.save(update_fields=[
            "lifecycle_status", "retired_at", "retired_by",
            "retirement_reason", "updated_at",
        ])
        _record_audit(
            actor=actor,
            ordinance=ordinance,
            action="ordinance_retired",
            entity_type="ordinance",
            entity_id=ordinance.ordinance_id,
            metadata={"reason": reason},
        )
        return ordinance


def reactivate_ordinance(*, ordinance_id, actor):
    with transaction.atomic():
        ordinance = Ordinance.objects.select_for_update().filter(
            ordinance_id=ordinance_id,
            deleted_at__isnull=True,
            lifecycle_status="retired",
        ).first()
        if ordinance is None:
            return None
        ordinance.lifecycle_status = "active"
        ordinance.retired_at = None
        ordinance.retired_by = None
        ordinance.retirement_reason = None
        ordinance.updated_at = timezone.now()
        ordinance.save(update_fields=[
            "lifecycle_status", "retired_at", "retired_by",
            "retirement_reason", "updated_at",
        ])
        _record_audit(
            actor=actor,
            ordinance=ordinance,
            action="ordinance_reactivated",
            entity_type="ordinance",
            entity_id=ordinance.ordinance_id,
            metadata={},
        )
        return ordinance
