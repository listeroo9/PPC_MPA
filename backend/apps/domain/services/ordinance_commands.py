import re
import uuid
from decimal import Decimal, InvalidOperation

from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone

from apps.core.public_cache import (
    PUBLIC_MPA_LEGAL_CACHE_KEY,
    invalidate_public_cache_on_commit,
)
from apps.domain.models import (
    AuditLog,
    ApprovalRequest,
    Mpa,
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    Notification,
    Ordinance,
    OrdinanceDate,
    OrdinanceDeclaredArea,
    OrdinanceMapReference,
    OrdinanceMpa,
    OrdinanceRelationship,
    OrdinanceRule,
    OrdinanceSection,
    OrdinanceSpatialPoint,
    OrdinanceSpatialSource,
    SourceDocument,
)
from apps.domain.models.enums import (
    OrdinanceLegalStatus,
    OrdinanceRelationshipType,
    OrdinanceRuleType,
)
from apps.domain.services.activity_icons import validate_rule_icon_change, validate_rule_icons
from apps.domain.services.errors import DomainValidationError, ValidationResult
from apps.domain.services.legal import validate_ordinance_relationship
from apps.domain.services.legal_date_integrity import LegalDateCorrection, changed_legal_dates
from apps.domain.services.scope import validate_rule_scope


class OrdinanceCommandConflict(Exception):
    pass


def _validate_rule_penalty_fields(*, rule_type, penalty_amount, penalty_currency):
    result = ValidationResult()
    amount = None
    if penalty_amount is not None:
        try:
            amount = Decimal(str(penalty_amount))
        except (InvalidOperation, TypeError, ValueError):
            result.add_error(
                "rule_penalty_amount_invalid",
                "Penalty amount must be a nonnegative number with at most two decimal places.",
                field="penalty_amount",
            )
        else:
            if not amount.is_finite():
                result.add_error(
                    "rule_penalty_amount_invalid",
                    "Penalty amount must be nonnegative and fit numeric(14,2).",
                    field="penalty_amount",
                )
            else:
                amount_tuple = amount.as_tuple()
                whole_digits = max(len(amount_tuple.digits) + amount_tuple.exponent, 0)
                decimal_places = max(-amount_tuple.exponent, 0)
                if (
                    amount < 0
                    or whole_digits > 12
                    or decimal_places > 2
                ):
                    result.add_error(
                        "rule_penalty_amount_invalid",
                        "Penalty amount must be nonnegative and fit numeric(14,2).",
                        field="penalty_amount",
                    )
    if rule_type != "penalty" and (
        penalty_amount is not None or penalty_currency is not None
    ):
        result.add_error(
            "rule_penalty_fields_type_mismatch",
            "Penalty amount and currency are only valid for penalty rules.",
        )
    if penalty_currency is not None:
        if not isinstance(penalty_currency, str) or re.fullmatch(
            r"[A-Z]{3}", penalty_currency
        ) is None:
            result.add_error(
                "rule_penalty_currency_invalid",
                "Use an uppercase three-letter currency code.",
                field="penalty_currency",
            )
        if penalty_amount is None:
            result.add_error(
                "rule_penalty_currency_amount_required",
                "Penalty currency requires a penalty amount.",
                field="penalty_currency",
            )
    result.raise_if_invalid()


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


def _reject_legacy_ordinance_mutation():
    result = ValidationResult()
    result.add_error(
        "ordinance_correction_endpoint_required",
        "Use the Admin correction endpoint with a reason and verified source.",
    )
    result.raise_if_invalid()


def _correction_snapshot_value(value):
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if hasattr(value, "isoformat"):
        return value.isoformat()
    if hasattr(value, "hex"):
        return str(value)
    if isinstance(value, dict):
        return {
            str(key): _correction_snapshot_value(item)
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [_correction_snapshot_value(item) for item in value]
    return str(value)


def _rule_correction_snapshot(rule):
    return {
        "rule_id": str(rule.rule_id),
        "rule_type": rule.rule_type,
        "rule_label": rule.rule_label,
        "description": rule.description,
        "scope": rule.scope,
        "scope_type": (
            "component" if rule.spatial_component_id is not None else "entire_mpa"
        ),
        "spatial_component_id": (
            str(rule.spatial_component_id)
            if rule.spatial_component_id is not None
            else None
        ),
        "section_id": str(rule.section_id) if rule.section_id else None,
        "icon_key": rule.icon_key,
        "penalty_amount": (
            str(rule.penalty_amount) if rule.penalty_amount is not None else None
        ),
        "penalty_currency": rule.penalty_currency,
    }


def _section_correction_snapshot(section):
    return {
        "section_id": str(section.section_id),
        "section_label": section.section_label,
        "sequence_number": section.sequence_number,
        "title": section.title,
        "content": section.content,
        "category": section.category,
        "source_document_id": (
            str(section.source_document_id) if section.source_document_id else None
        ),
        "source_page": section.source_page,
        "source_reference": section.source_reference,
        "verification_status": section.verification_status,
        "provenance": _correction_snapshot_value(section.provenance),
    }


def _association_correction_snapshot(links):
    return [
        {
            "mpa_id": str(link.mpa_id),
            "relationship_scope": link.relationship_scope,
            "is_primary": link.is_primary,
        }
        for link in sorted(links, key=lambda row: str(row.mpa_id))
    ]


def _validate_association_removal_dependencies(ordinance_id, mpa_id):
    if OrdinanceRelationship.objects.filter(
        Q(source_ordinance_id=ordinance_id, target_ordinance__mpa_links__mpa_id=mpa_id)
        | Q(target_ordinance_id=ordinance_id, source_ordinance__mpa_links__mpa_id=mpa_id)
    ).exists():
        return "MPA association is part of the Ordinance's legal relationship history."
    if OrdinanceRule.objects.filter(
        ordinance_id=ordinance_id,
        spatial_component__mpa_id=mpa_id,
    ).exists():
        return "MPA association has component-scoped Ordinance rules."
    if OrdinanceDeclaredArea.objects.filter(
        ordinance_id=ordinance_id,
        spatial_component__mpa_id=mpa_id,
    ).exists():
        return "MPA association has declared-area dependencies."
    if OrdinanceSpatialSource.objects.filter(
        ordinance_id=ordinance_id,
        spatial_component__mpa_id=mpa_id,
    ).exists():
        return "MPA association has spatial-source dependencies."
    if MpaSpatialComponent.objects.filter(
        source_ordinance_id=ordinance_id,
        mpa_id=mpa_id,
    ).exists():
        return "MPA association is referenced by source spatial components."
    return None


def correct_ordinance(
    *,
    ordinance_id,
    actor,
    correction_reason,
    source_document_id=None,
    source_reference=None,
    metadata=None,
    rules=None,
    sections=None,
    mpa_associations=None,
    legal_impact_confirmation=None,
):
    reason = correction_reason.strip() if isinstance(correction_reason, str) else ""
    evidence_reference = (
        source_reference.strip() if isinstance(source_reference, str) else ""
    )
    metadata = dict(metadata or {})
    rules = list(rules or [])
    sections = list(sections or [])
    mpa_associations = list(mpa_associations or [])
    result = ValidationResult()
    if not reason:
        result.add_error(
            "correction_reason_required",
            "A non-empty correction reason is required.",
            field="correction_reason",
        )
    if source_document_id is None and not evidence_reference:
        result.add_error(
            "correction_source_required",
            "Provide a verified source document or source reference.",
            field="source_reference",
        )
    if not metadata and not rules and not sections and not mpa_associations:
        result.add_error(
            "correction_changes_required",
            "Provide at least one Ordinance correction.",
        )
    allowed_metadata = {
        "ordinance_number",
        "title",
        "issuing_body",
        "summary",
        "date_enacted",
        "effectivity_date",
        "source_reference",
    }
    invalid_metadata = sorted(set(metadata) - allowed_metadata)
    if invalid_metadata:
        result.add_error(
            "correction_metadata_field_invalid",
            "Correction includes unsupported or legally controlled fields.",
            fields=invalid_metadata,
        )
    for field in ("ordinance_number", "title", "issuing_body"):
        if field in metadata and (
            not isinstance(metadata[field], str) or not metadata[field].strip()
        ):
            result.add_error(
                f"ordinance_{field}_required",
                f"{field.replace('_', ' ').capitalize()} cannot be empty.",
                field=field,
            )
    result.raise_if_invalid()

    try:
        with transaction.atomic():
            ordinance = Ordinance.objects.select_for_update().filter(
                ordinance_id=ordinance_id,
                deleted_at__isnull=True,
                lifecycle_status="active",
            ).first()
            if ordinance is None:
                return None

            source_document = None
            if source_document_id is not None:
                source_document = SourceDocument.objects.select_for_update().filter(
                    source_document_id=source_document_id,
                    ordinance_id=ordinance_id,
                    verification_status="verified",
                ).first()
                if source_document is None:
                    result = ValidationResult()
                    result.add_error(
                        "correction_source_document_invalid",
                        "Source document must exist, belong to this Ordinance, and be verified.",
                        field="source_document_id",
                    )
                    result.raise_if_invalid()

            # UX-11B: a change of the enactment or effectivity date (including clearing one) is assessed against the legal
            # history; the rows it depends on are locked here, before anything is written. Other corrections are not assessed.
            date_changes = changed_legal_dates(ordinance, metadata)
            date_assessment = (
                LegalDateCorrection(
                    ordinance,
                    date_changes,
                    # MPAs this same correction links, unlinks or re-links: assessed together with the MPAs linked now.
                    association_mpa_ids=[
                        mpa_id
                        for item in (mpa_associations or [])
                        for mpa_id in (item.get("mpa_id"), item.get("replacement_mpa_id"))
                        if mpa_id is not None
                    ],
                )
                if date_changes
                else None
            )

            metadata_before = {
                field: _correction_snapshot_value(getattr(ordinance, field))
                for field in metadata
            }
            metadata_after = {}
            for field, value in metadata.items():
                if field in {
                    "ordinance_number",
                    "title",
                    "issuing_body",
                }:
                    value = value.strip()
                elif field in {"summary", "source_reference"}:
                    value = (value or "").strip() or None
                setattr(ordinance, field, value)
                metadata_after[field] = _correction_snapshot_value(value)
            if metadata:
                ordinance.updated_at = timezone.now()
                ordinance.save(update_fields=[*metadata, "updated_at"])

            rule_ids = [item["rule_id"] for item in rules]
            if len(rule_ids) != len(set(rule_ids)):
                result = ValidationResult()
                result.add_error(
                    "correction_rule_duplicate",
                    "A rule may be corrected only once per request.",
                )
                result.raise_if_invalid()
            locked_rules = {
                row.rule_id: row
                for row in OrdinanceRule.objects.select_for_update().filter(
                    ordinance_id=ordinance_id,
                    rule_id__in=rule_ids,
                )
            }
            if len(locked_rules) != len(rule_ids):
                result = ValidationResult()
                result.add_error(
                    "correction_rule_not_found",
                    "Each corrected rule must belong to this Ordinance.",
                )
                result.raise_if_invalid()
            rule_changes = []
            for payload in rules:
                rule = locked_rules[payload["rule_id"]]
                before = _rule_correction_snapshot(rule)
                changes = dict(payload)
                changes.pop("rule_id")
                resulting_type = rule.rule_type
                resulting_amount = changes.get(
                    "penalty_amount", rule.penalty_amount
                )
                resulting_currency = changes.get(
                    "penalty_currency", rule.penalty_currency
                )
                _validate_rule_penalty_fields(
                    rule_type=resulting_type,
                    penalty_amount=resulting_amount,
                    penalty_currency=resulting_currency,
                )
                scope_type = changes.get(
                    "scope_type",
                    "component"
                    if changes.get(
                        "spatial_component_id", rule.spatial_component_id
                    )
                    is not None
                    else "entire_mpa",
                )
                component_id = changes.get(
                    "spatial_component_id", rule.spatial_component_id
                )
                _validate_rule_scope(
                    ordinance,
                    scope_type=scope_type,
                    component_id=component_id,
                ).raise_if_invalid()
                if "icon_key" in changes:
                    validate_rule_icon_change(rule, rule_type=rule.rule_type, icon_key=changes["icon_key"])
                changes.pop("scope_type", None)
                if "spatial_component_id" in changes:
                    rule.spatial_component_id = component_id
                    changes.pop("spatial_component_id")
                for field, value in changes.items():
                    if isinstance(value, str):
                        value = value.strip() or None if field != "description" else value.strip()
                    setattr(rule, field, value)
                rule.updated_at = timezone.now()
                rule.save(
                    update_fields=[
                        "spatial_component",
                        *changes.keys(),
                        "updated_at",
                    ]
                )
                rule_changes.append({
                    "before": before,
                    "after": _rule_correction_snapshot(rule),
                })

            section_ids = [item["section_id"] for item in sections]
            if len(section_ids) != len(set(section_ids)):
                result = ValidationResult()
                result.add_error(
                    "correction_section_duplicate",
                    "A section may be corrected only once per request.",
                )
                result.raise_if_invalid()
            locked_sections = {
                row.section_id: row
                for row in OrdinanceSection.objects.select_for_update().filter(
                    ordinance_id=ordinance_id,
                    section_id__in=section_ids,
                )
            }
            if len(locked_sections) != len(section_ids):
                result = ValidationResult()
                result.add_error(
                    "correction_section_not_found",
                    "Each corrected section must belong to this Ordinance.",
                )
                result.raise_if_invalid()
            section_changes = []
            for payload in sections:
                section = locked_sections[payload["section_id"]]
                before = _section_correction_snapshot(section)
                changes = dict(payload)
                changes.pop("section_id")
                if "source_document_id" in changes:
                    section_source_id = changes.pop("source_document_id")
                    if section_source_id is not None:
                        section_source = SourceDocument.objects.filter(
                            source_document_id=section_source_id,
                            ordinance_id=ordinance_id,
                        ).first()
                        if section_source is None:
                            result = ValidationResult()
                            result.add_error(
                                "correction_section_source_invalid",
                                "Section source document must belong to this Ordinance.",
                                field="source_document_id",
                            )
                            result.raise_if_invalid()
                    section.source_document_id = section_source_id
                for field, value in changes.items():
                    if isinstance(value, str):
                        value = value.strip() or None if field != "content" else value
                    setattr(section, field, value)
                section.updated_at = timezone.now()
                section.save(
                    update_fields=[
                        "source_document",
                        *changes.keys(),
                        "updated_at",
                    ]
                )
                section_changes.append({
                    "before": before,
                    "after": _section_correction_snapshot(section),
                })

            links = list(
                OrdinanceMpa.objects.select_for_update()
                .filter(ordinance_id=ordinance_id)
                .order_by("mpa_id")
            )
            links_by_mpa = {link.mpa_id: link for link in links}
            association_before = _association_correction_snapshot(links)
            requested_mpa_ids = {
                item["mpa_id"] for item in mpa_associations
            } | {
                item["replacement_mpa_id"]
                for item in mpa_associations
                if item.get("replacement_mpa_id") is not None
            }
            locked_mpas = {
                row.mpa_id: row
                for row in Mpa.objects.select_for_update().filter(
                    mpa_id__in=requested_mpa_ids,
                    deleted_at__isnull=True,
                )
            }
            if len(locked_mpas) != len(requested_mpa_ids):
                result = ValidationResult()
                result.add_error(
                    "correction_mpa_not_found",
                    "Each MPA association target must exist and be available.",
                )
                result.raise_if_invalid()

            for item in mpa_associations:
                action = item["action"]
                mpa_id = item["mpa_id"]
                link = links_by_mpa.get(mpa_id)
                if action == "add":
                    if link is not None:
                        result = ValidationResult()
                        result.add_error(
                            "correction_mpa_association_exists",
                            "This Ordinance is already associated with that MPA.",
                            mpa_id=str(mpa_id),
                        )
                        result.raise_if_invalid()
                    is_primary = item.get("is_primary", False)
                    if is_primary:
                        OrdinanceMpa.objects.filter(
                            ordinance_id=ordinance_id, is_primary=True
                        ).update(is_primary=False)
                    link = OrdinanceMpa.objects.create(
                        ordinance=ordinance,
                        mpa=locked_mpas[mpa_id],
                        relationship_scope=item["relationship_scope"].strip(),
                        is_primary=is_primary,
                        created_at=timezone.now(),
                    )
                    links_by_mpa[mpa_id] = link
                    continue
                if link is None:
                    result = ValidationResult()
                    result.add_error(
                        "correction_mpa_association_missing",
                        "The referenced MPA association does not exist.",
                        mpa_id=str(mpa_id),
                    )
                    result.raise_if_invalid()
                if action in {"remove", "replace"}:
                    dependency = _validate_association_removal_dependencies(
                        ordinance_id, mpa_id
                    )
                    if dependency:
                        result = ValidationResult()
                        result.add_error(
                            "correction_mpa_association_dependency",
                            dependency,
                            mpa_id=str(mpa_id),
                        )
                        result.raise_if_invalid()
                    was_primary = link.is_primary
                    link.delete()
                    links_by_mpa.pop(mpa_id)
                    if action == "replace":
                        replacement_id = item["replacement_mpa_id"]
                        if replacement_id == mpa_id:
                            result = ValidationResult()
                            result.add_error(
                                "correction_mpa_replacement_invalid",
                                "Replacement MPA must differ from the current association.",
                            )
                            result.raise_if_invalid()
                        if replacement_id in links_by_mpa:
                            result = ValidationResult()
                            result.add_error(
                                "correction_mpa_association_exists",
                                "Replacement MPA is already associated with this Ordinance.",
                                mpa_id=str(replacement_id),
                            )
                            result.raise_if_invalid()
                        replacement_primary = item.get("is_primary", was_primary)
                        if replacement_primary:
                            OrdinanceMpa.objects.filter(
                                ordinance_id=ordinance_id, is_primary=True
                            ).update(is_primary=False)
                        replacement = OrdinanceMpa.objects.create(
                            ordinance=ordinance,
                            mpa=locked_mpas[replacement_id],
                            relationship_scope=item["relationship_scope"].strip(),
                            is_primary=replacement_primary,
                            created_at=timezone.now(),
                        )
                        links_by_mpa[replacement_id] = replacement
                    continue
                updated_values = {}
                if "relationship_scope" in item:
                    scope = item["relationship_scope"].strip()
                    if not scope:
                        result = ValidationResult()
                        result.add_error(
                            "association_scope_required",
                            "Association scope cannot be empty.",
                        )
                        result.raise_if_invalid()
                    updated_values["relationship_scope"] = scope
                if "is_primary" in item:
                    if item["is_primary"]:
                        OrdinanceMpa.objects.filter(
                            ordinance_id=ordinance_id, is_primary=True
                        ).exclude(mpa_id=mpa_id).update(is_primary=False)
                    updated_values["is_primary"] = item["is_primary"]
                for field, value in updated_values.items():
                    setattr(link, field, value)
                link.save(update_fields=list(updated_values))

            final_links = list(
                OrdinanceMpa.objects.filter(ordinance_id=ordinance_id)
            )
            association_after = _association_correction_snapshot(final_links)
            changed_resources = []
            if metadata:
                changed_resources.append("ordinance")
            if rule_changes:
                changed_resources.append("rules")
            if section_changes:
                changed_resources.append("sections")
            if mpa_associations:
                changed_resources.append("mpa_associations")
            # Refuses (and rolls back every write above) an inconsistent or unconfirmed legal-date correction.
            legal_date_summary = (
                date_assessment.finish(ordinance, confirmation=legal_impact_confirmation)
                if date_assessment is not None
                else None
            )
            _record_audit(
                actor=actor,
                ordinance=ordinance,
                action="ordinance_corrected",
                entity_type="ordinance",
                entity_id=ordinance.ordinance_id,
                metadata={
                    "correction_reason": reason,
                    "source_document_id": (
                        str(source_document.source_document_id)
                        if source_document is not None
                        else None
                    ),
                    "source_reference": evidence_reference or None,
                    "changed_resources": changed_resources,
                    "metadata": {
                        "before": metadata_before,
                        "after": metadata_after,
                    },
                    "rules": rule_changes,
                    "sections": section_changes,
                    "mpa_associations": {
                        "before": association_before,
                        "after": association_after,
                    },
                    **(
                        {"legal_date_assessment": legal_date_summary}
                        if legal_date_summary is not None
                        else {}
                    ),
                },
            )
            invalidate_public_cache_on_commit(PUBLIC_MPA_LEGAL_CACHE_KEY)
            return ordinance
    except IntegrityError as exc:
        raise OrdinanceCommandConflict(
            "Correction conflicts with existing Ordinance data."
        ) from exc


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


def _create_ordinance_record(*, actor, metadata):
    _required_trimmed(metadata, ("ordinance_number", "title", "issuing_body"))
    now = timezone.now()
    return Ordinance.objects.create(
        ordinance_id=uuid.uuid4(),
        ordinance_number=metadata["ordinance_number"].strip(),
        title=metadata["title"].strip(),
        summary=(metadata.get("summary") or "").strip() or None,
        issuing_body=metadata["issuing_body"].strip(),
        date_enacted=metadata.get("date_enacted"),
        effectivity_date=metadata.get("effectivity_date"),
        source_reference=(metadata.get("source_reference") or "").strip() or None,
        legal_status=OrdinanceLegalStatus.ACTIVE,
        lifecycle_status="active",
        retired_at=None,
        retired_by=None,
        retirement_reason=None,
        is_active=True,
        created_by=actor,
        created_at=now,
        updated_at=now,
        deleted_at=None,
    )


def _create_aggregate_dates(*, ordinance, date_roles):
    return [
        OrdinanceDate.objects.create(
            ordinance_date_id=uuid.uuid4(),
            ordinance=ordinance,
            date_role=item["date_role"],
            date_value=item["date_value"],
            source_document=None,
            source_page=None,
            verification_status="unreviewed",
            provenance=None,
        )
        for item in date_roles
    ]


def _create_aggregate_mpa_associations(
    *,
    ordinance,
    associations,
    enforce_active_primary_guard=False,
):
    result = ValidationResult()
    mpa_ids = [item["mpa_id"] for item in associations]
    if len(mpa_ids) != len(set(mpa_ids)):
        result.add_error(
            "ordinance_mpa_duplicate",
            "An MPA may be associated only once with an Ordinance.",
        )
    if sum(bool(item.get("is_primary", False)) for item in associations) > 1:
        result.add_error(
            "ordinance_mpa_primary_conflict",
            "At most one MPA association may be primary.",
        )
    for association in associations:
        scope = association.get("relationship_scope")
        if not isinstance(scope, str) or not scope.strip():
            result.add_error(
                "association_scope_required",
                "Association scope is required.",
            )
    result.raise_if_invalid()

    locked_mpas = {
        row.mpa_id: row
        for row in Mpa.objects.select_for_update()
        .filter(mpa_id__in=mpa_ids, deleted_at__isnull=True)
        .order_by("mpa_id")
    }
    if len(locked_mpas) != len(set(mpa_ids)):
        result = ValidationResult()
        result.add_error(
            "ordinance_mpa_unavailable",
            "Each associated MPA must exist and be available.",
        )
        result.raise_if_invalid()
    ineligible = [
        str(mpa_id)
        for mpa_id, mpa in locked_mpas.items()
        if mpa.status != "active"
    ]
    if ineligible:
        result = ValidationResult()
        result.add_error(
            "ordinance_mpa_ineligible",
            "Only active MPAs can be associated with a new Ordinance.",
            mpa_ids=ineligible,
        )
        result.raise_if_invalid()

    if enforce_active_primary_guard:
        primary_mpa_ids = [
            association["mpa_id"]
            for association in associations
            if association.get("is_primary", False)
        ]
        if primary_mpa_ids:
            from apps.domain.selectors.legal import (
                primary_ordinance_status_for_mpas,
            )

            primary_statuses = primary_ordinance_status_for_mpas(primary_mpa_ids)
            for mpa_id in primary_mpa_ids:
                status = primary_statuses[str(mpa_id)]
                if status["status"] == "ambiguous":
                    result = ValidationResult()
                    result.add_error(
                        "ordinance_mpa_primary_status_ambiguous",
                        "The MPA's current primary Ordinance could not be determined. "
                        "Resolve its legal history before registering another primary association.",
                        mpa_id=str(mpa_id),
                    )
                    result.raise_if_invalid()
                if status["status"] == "linked":
                    ordinance_number = status["ordinance"]["number"]
                    result = ValidationResult()
                    result.add_error(
                        "ordinance_mpa_primary_conflict",
                        f"This MPA already has a primary Ordinance association with "
                        f"Ordinance {ordinance_number}. Use Amend, Replace, or Repeal "
                        "if the new legal instrument changes that Ordinance.",
                        mpa_id=str(mpa_id),
                        ordinance_number=ordinance_number,
                    )
                    result.raise_if_invalid()

    now = timezone.now()
    created = []
    for association in associations:
        link = OrdinanceMpa.objects.create(
            ordinance=ordinance,
            mpa=locked_mpas[association["mpa_id"]],
            relationship_scope=association["relationship_scope"].strip(),
            is_primary=association.get("is_primary", False),
            created_at=now,
        )
        created.append(link)
    return created


def _create_aggregate_sections(*, ordinance, sections):
    labels = [item["section_label"].strip().casefold() for item in sections]
    sequences = [item["sequence_number"] for item in sections]
    client_keys = [
        item["client_key"] for item in sections if item.get("client_key") is not None
    ]
    result = ValidationResult()
    if len(labels) != len(set(labels)):
        result.add_error(
            "ordinance_section_label_duplicate",
            "Section labels must be unique within the new Ordinance.",
        )
    if len(sequences) != len(set(sequences)):
        result.add_error(
            "ordinance_section_sequence_duplicate",
            "Section sequence numbers must be unique within the new Ordinance.",
        )
    if len(client_keys) != len(set(client_keys)):
        result.add_error(
            "ordinance_section_client_key_duplicate",
            "Client section keys must be unique within the submission.",
        )
    result.raise_if_invalid()

    section_by_key = {}
    created = []
    now = timezone.now()
    try:
        for values in sections:
            label = values.get("section_label")
            content = values.get("content")
            _required_trimmed(
                {"section_label": label, "content": content},
                ("section_label", "content"),
            )
            sequence_number = values.get("sequence_number")
            if not isinstance(sequence_number, int) or sequence_number < 0:
                result = ValidationResult()
                result.add_error(
                    "ordinance_section_sequence_invalid",
                    "Section sequence number must be a nonnegative integer.",
                )
                result.raise_if_invalid()
            section = OrdinanceSection.objects.create(
                section_id=uuid.uuid4(),
                ordinance=ordinance,
                source_document=None,
                section_label=label.strip(),
                sequence_number=sequence_number,
                title=(values.get("title") or "").strip() or None,
                content=content,
                category=(values.get("category") or "").strip() or None,
                source_page=values.get("source_page"),
                source_reference=(values.get("source_reference") or "").strip() or None,
                verification_status="unreviewed",
                provenance=values.get("provenance"),
                created_at=now,
                updated_at=now,
            )
            created.append(section)
            client_key = values.get("client_key")
            if client_key is not None:
                section_by_key[client_key] = section
    except IntegrityError as exc:
        raise OrdinanceCommandConflict(
            "A section label conflicts with existing Ordinance data."
        ) from exc
    return created, section_by_key


def _create_aggregate_rules(*, ordinance, rules, section_by_key):
    created = []
    now = timezone.now()
    # Every rule of a new ordinance (including an amendment, replacement or repeal) is a new assignment, also when it was copied.
    validate_rule_icons([(values.get("rule_type"), values.get("icon_key"), True) for values in rules])
    for values in rules:
        rule_type = values.get("rule_type")
        if rule_type not in OrdinanceRuleType.values:
            result = ValidationResult()
            result.add_error(
                "rule_type_invalid",
                "Rule type is not supported.",
            )
            result.raise_if_invalid()
        label = values.get("rule_label")
        description = values.get("description")
        _required_trimmed(
            {"rule_label": label, "description": description},
            ("rule_label", "description"),
        )
        _validate_rule_penalty_fields(
            rule_type=rule_type,
            penalty_amount=values.get("penalty_amount"),
            penalty_currency=values.get("penalty_currency"),
        )
        scope_result = _validate_rule_scope(
            ordinance,
            scope_type=values.get("scope_type"),
            component_id=values.get("spatial_component_id"),
        )
        scope_result.raise_if_invalid()
        section_key = values.get("section_key")
        section = section_by_key.get(section_key) if section_key is not None else None
        if section_key is not None and section is None:
            result = ValidationResult()
            result.add_error(
                "rule_section_mismatch",
                "Rule section_key must identify a section in this submission.",
                section_key=section_key,
            )
            result.raise_if_invalid()

        rule = OrdinanceRule.objects.create(
            rule_id=uuid.uuid4(),
            ordinance=ordinance,
            section=section,
            spatial_component_id=values.get("spatial_component_id"),
            source_document=None,
            rule_type=rule_type,
            rule_label=label.strip(),
            description=description.strip(),
            scope=(values.get("scope") or "").strip() or None,
            icon_key=(values.get("icon_key") or "").strip() or None,
            penalty_amount=values.get("penalty_amount"),
            penalty_currency=values.get("penalty_currency"),
            source_page=values.get("source_page"),
            verification_status="unreviewed",
            provenance=values.get("provenance"),
            created_at=now,
            updated_at=now,
        )
        created.append(rule)
    return created


def _create_ordinance_aggregate(*, actor, payload, relationship=None):
    metadata = dict(payload.get("metadata") or {})
    date_roles = list(payload.get("date_roles") or [])
    associations = list(payload.get("mpa_associations") or [])
    sections = list(payload.get("sections") or [])
    rules = list(payload.get("rules") or [])
    _required_trimmed(metadata, ("ordinance_number", "title", "issuing_body"))
    try:
        with transaction.atomic():
            target = None
            relationship_type = None
            effective_date = None
            if relationship is not None:
                target_id = relationship["target_ordinance_id"]
                target = _active_ordinance(target_id, lock=True)
                if target is None:
                    return None
                relationship_type = relationship["relationship_type"]
                effective_date = relationship.get("effective_date")
                list(
                    OrdinanceRelationship.objects.select_for_update().filter(
                        target_ordinance_id=target_id,
                        relationship_type__in=(
                            OrdinanceRelationshipType.REPLACES,
                            OrdinanceRelationshipType.REPEALS,
                        ),
                    ).order_by("relationship_id")
                )

            ordinance = _create_ordinance_record(actor=actor, metadata=metadata)
            _create_aggregate_dates(ordinance=ordinance, date_roles=date_roles)
            created_associations = _create_aggregate_mpa_associations(
                ordinance=ordinance,
                associations=associations,
                enforce_active_primary_guard=relationship is None,
            )
            created_sections, section_by_key = _create_aggregate_sections(
                ordinance=ordinance,
                sections=sections,
            )
            created_rules = _create_aggregate_rules(
                ordinance=ordinance,
                rules=rules,
                section_by_key=section_by_key,
            )
            created_relationship = None
            if relationship is not None:
                validate_ordinance_relationship(
                    ordinance,
                    target,
                    relationship_type,
                    effective_date=effective_date,
                ).raise_if_invalid()
                created_relationship = OrdinanceRelationship.objects.create(
                    relationship_id=uuid.uuid4(),
                    source_ordinance=ordinance,
                    target_ordinance=target,
                    relationship_type=relationship_type,
                    affected_section=None,
                    source_document=None,
                    source_page=None,
                    source_reference=(
                        (metadata.get("source_reference") or "").strip() or None
                    ),
                    verification_status="unreviewed",
                    created_by=actor,
                    created_at=timezone.now(),
                    effective_date=effective_date,
                    note=(relationship.get("note") or "").strip() or None,
                )

            if relationship is None:
                action = "ordinance_created"
            else:
                action = {
                    OrdinanceRelationshipType.AMENDS: "ordinance_amended",
                    OrdinanceRelationshipType.REPLACES: "ordinance_replaced",
                    OrdinanceRelationshipType.REPEALS: "ordinance_repealed",
                }[relationship_type]
            audit_metadata = {
                "ordinance_id": str(ordinance.ordinance_id),
                "instrument": {
                    field: (
                        value.isoformat() if hasattr(value, "isoformat") else value
                    )
                    for field, value in metadata.items()
                },
                "mpa_associations": [
                    {
                        "mpa_id": str(link.mpa_id),
                        "relationship_scope": link.relationship_scope,
                        "is_primary": link.is_primary,
                    }
                    for link in created_associations
                ],
                "section_ids": [str(section.section_id) for section in created_sections],
                "rule_ids": [str(rule.rule_id) for rule in created_rules],
                "source_reference": ordinance.source_reference,
            }
            if created_relationship is not None:
                audit_metadata.update({
                    "target_ordinance_id": str(target.ordinance_id),
                    "relationship_id": str(created_relationship.relationship_id),
                    "relationship_type": relationship_type,
                    "effective_date": (
                        effective_date.isoformat() if effective_date else None
                    ),
                })
            _record_audit(
                actor=actor,
                ordinance=ordinance,
                action=action,
                entity_type="ordinance",
                entity_id=ordinance.ordinance_id,
                metadata=audit_metadata,
            )
            invalidate_public_cache_on_commit(PUBLIC_MPA_LEGAL_CACHE_KEY)
            return ordinance
    except IntegrityError as exc:
        raise OrdinanceCommandConflict(
            "Ordinance aggregate conflicts with existing legal data."
        ) from exc


def create_ordinance(*, actor, **payload):
    if "legal_status" in payload:
        result = ValidationResult()
        result.add_error(
            "ordinance_legal_status_not_selectable",
            "New Ordinances use the active baseline legal status.",
            field="legal_status",
        )
        result.raise_if_invalid()
    return _create_ordinance_aggregate(actor=actor, payload=payload)


def _create_legal_layer(
    *,
    target_ordinance_id,
    relationship_type,
    actor,
    effective_date=None,
    relationship_note=None,
    **payload,
):
    relationship = {
        "target_ordinance_id": target_ordinance_id,
        "relationship_type": relationship_type,
        "effective_date": effective_date,
        "note": relationship_note,
    }
    return _create_ordinance_aggregate(
        actor=actor,
        payload=payload,
        relationship=relationship,
    )


def amend_ordinance(
    *, target_ordinance_id, actor, effective_date=None, relationship_note=None, **payload
):
    return _create_legal_layer(
        target_ordinance_id=target_ordinance_id,
        relationship_type=OrdinanceRelationshipType.AMENDS,
        actor=actor,
        effective_date=effective_date,
        relationship_note=relationship_note,
        **payload,
    )


def replace_ordinance(
    *, target_ordinance_id, actor, effective_date=None, relationship_note=None, **payload
):
    return _create_legal_layer(
        target_ordinance_id=target_ordinance_id,
        relationship_type=OrdinanceRelationshipType.REPLACES,
        actor=actor,
        effective_date=effective_date,
        relationship_note=relationship_note,
        **payload,
    )


def repeal_ordinance(
    *, target_ordinance_id, actor, effective_date=None, relationship_note=None, **payload
):
    return _create_legal_layer(
        target_ordinance_id=target_ordinance_id,
        relationship_type=OrdinanceRelationshipType.REPEALS,
        actor=actor,
        effective_date=effective_date,
        relationship_note=relationship_note,
        **payload,
    )


def update_ordinance(*, ordinance_id, actor, **values):
    _reject_legacy_ordinance_mutation()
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
    _reject_legacy_ordinance_mutation()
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


def associate_ordinance_with_mpa_from_manual_entry(
    *, ordinance_id, mpa_id, actor, relationship_scope="primary", is_primary=True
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
        if ordinance is None or mpa is None or mpa.status != "active":
            return None
        if OrdinanceMpa.objects.select_for_update().filter(
            ordinance_id=ordinance_id,
            mpa_id=mpa_id,
        ).exists():
            raise OrdinanceCommandConflict(
                "This Ordinance is already associated with that MPA."
            )
        try:
            link = OrdinanceMpa.objects.create(
                ordinance=ordinance,
                mpa=mpa,
                relationship_scope=relationship_scope.strip(),
                is_primary=is_primary,
                created_at=timezone.now(),
            )
        except IntegrityError as exc:
            raise OrdinanceCommandConflict(
                "This Ordinance cannot be linked with the requested primary association."
            ) from exc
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
                "source": "manual_mpa_entry",
            },
        )
        invalidate_public_cache_on_commit(PUBLIC_MPA_LEGAL_CACHE_KEY)
        return link


def update_ordinance_mpa_association(
    *, ordinance_id, mpa_id, actor, relationship_scope=None, is_primary=None
):
    _reject_legacy_ordinance_mutation()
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
    _reject_legacy_ordinance_mutation()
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
    _reject_legacy_ordinance_mutation()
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
    _reject_legacy_ordinance_mutation()
    if values["rule_type"] not in OrdinanceRuleType.values:
        result = ValidationResult()
        result.add_error("rule_type_invalid", "Rule type is not supported.")
        result.raise_if_invalid()
    _validate_rule_penalty_fields(
        rule_type=values["rule_type"],
        penalty_amount=values.get("penalty_amount"),
        penalty_currency=values.get("penalty_currency"),
    )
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
        validate_rule_icons([(values["rule_type"], values.get("icon_key"), True)])
        rule = OrdinanceRule.objects.create(
            rule_id=uuid.uuid4(),
            ordinance=ordinance,
            section=section,
            spatial_component_id=values.get("spatial_component_id"),
            source_document=None,
            rule_type=values["rule_type"],
            rule_label=(values.get("rule_label") or "").strip() or None,
            description=values["description"].strip(),
            scope=(values.get("scope") or "").strip() or None,
            icon_key=(values.get("icon_key") or "").strip() or None,
            penalty_amount=values.get("penalty_amount"),
            penalty_currency=values.get("penalty_currency"),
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
    _reject_legacy_ordinance_mutation()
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
        resulting_rule_type = values.get("rule_type", rule.rule_type)
        resulting_penalty_amount = values.get("penalty_amount", rule.penalty_amount)
        resulting_penalty_currency = values.get(
            "penalty_currency", rule.penalty_currency
        )
        _validate_rule_penalty_fields(
            rule_type=resulting_rule_type,
            penalty_amount=resulting_penalty_amount,
            penalty_currency=resulting_penalty_currency,
        )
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
        validate_rule_icon_change(rule, rule_type=resulting_rule_type, icon_key=values.get("icon_key", rule.icon_key))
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
    _reject_legacy_ordinance_mutation()
    try:
        with transaction.atomic():
            source = _active_ordinance(ordinance_id, lock=True)
            target = _active_ordinance(values["target_ordinance_id"], lock=True)
            if source is None or target is None:
                return None
            validation = validate_ordinance_relationship(
                source,
                target,
                values["relationship_type"],
                effective_date=values.get("effective_date"),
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
    _reject_legacy_ordinance_mutation()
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
            validate_ordinance_relationship(
                source,
                target,
                relationship_type,
                effective_date=values.get(
                    "effective_date", relationship.effective_date
                ),
                exclude_relationship_id=relationship.relationship_id,
            ).raise_if_invalid()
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
        invalidate_public_cache_on_commit(PUBLIC_MPA_LEGAL_CACHE_KEY)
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
        invalidate_public_cache_on_commit(PUBLIC_MPA_LEGAL_CACHE_KEY)
        return ordinance


def force_delete_ordinance(*, ordinance_id, actor, reason):
    if reason not in {"erroneous", "test", "duplicate"}:
        raise ValueError("Deletion reason must identify an erroneous, test, or duplicate record.")

    with transaction.atomic():
        ordinance = Ordinance.objects.select_for_update().filter(
            ordinance_id=ordinance_id,
            deleted_at__isnull=True,
        ).first()
        if ordinance is None:
            return None

        dependency_counts = {
            "dates": OrdinanceDate.objects.filter(ordinance_id=ordinance_id).count(),
            "sections": OrdinanceSection.objects.filter(ordinance_id=ordinance_id).count(),
            "rules": OrdinanceRule.objects.filter(ordinance_id=ordinance_id).count(),
            "declared_areas": OrdinanceDeclaredArea.objects.filter(ordinance_id=ordinance_id).count(),
            "map_references": OrdinanceMapReference.objects.filter(ordinance_id=ordinance_id).count(),
            "spatial_sources": OrdinanceSpatialSource.objects.filter(ordinance_id=ordinance_id).count(),
            "spatial_points": OrdinanceSpatialPoint.objects.filter(spatial_source__ordinance_id=ordinance_id).count(),
            "source_documents": SourceDocument.objects.filter(ordinance_id=ordinance_id).count(),
            "relationship_links": OrdinanceRelationship.objects.filter(
                Q(source_ordinance_id=ordinance_id) | Q(target_ordinance_id=ordinance_id)
            ).count(),
            "mpa_links": OrdinanceMpa.objects.filter(ordinance_id=ordinance_id).count(),
        }

        snapshot = {
            "ordinance_id": str(ordinance.ordinance_id),
            "ordinance_number": ordinance.ordinance_number,
            "title": ordinance.title,
            "issuing_body": ordinance.issuing_body,
            "legal_status": ordinance.legal_status,
            "lifecycle_status": ordinance.lifecycle_status,
            "created_at": ordinance.created_at.isoformat(),
            "deleted_by": str(actor.user_id),
            "reason": reason,
            "force_deleted": True,
            "dependencies": dependency_counts,
        }

        try:
            AuditLog.objects.create(
                audit_log_id=uuid.uuid4(),
                actor_user=actor,
                action="ordinance_force_deleted",
                entity_type="ordinance",
                entity_id=ordinance.ordinance_id,
                ordinance=ordinance,
                status="Success",
                module="Ordinance System",
                target_label=f"Ordinance No. {ordinance.ordinance_number}",
                details=(
                    f"Administrative force delete of Ordinance {ordinance.ordinance_number}: {reason}."
                ),
                metadata=snapshot,
                created_at=timezone.now(),
            )

            OrdinanceRelationship.objects.filter(
                Q(source_ordinance_id=ordinance_id) | Q(target_ordinance_id=ordinance_id)
            ).delete()
            ApprovalRequest.objects.filter(
                Q(target_ordinance_id=ordinance_id) | Q(result_ordinance_id=ordinance_id)
            ).delete()
            OrdinanceMpa.objects.filter(ordinance_id=ordinance_id).delete()
            MpaSpatialComponent.objects.filter(
                Q(ordinance_id=ordinance_id) | Q(source_ordinance_id=ordinance_id)
            ).update(ordinance_id=None, source_ordinance_id=None)
            MpaComponentBoundaryVersion.objects.filter(
                source_ordinance_id=ordinance_id
            ).update(source_ordinance_id=None)
            OrdinanceSpatialPoint.objects.filter(
                spatial_source__ordinance_id=ordinance_id,
            ).delete()
            OrdinanceSpatialSource.objects.filter(ordinance_id=ordinance_id).delete()
            OrdinanceRule.objects.filter(ordinance_id=ordinance_id).delete()
            OrdinanceSection.objects.filter(ordinance_id=ordinance_id).delete()
            OrdinanceDate.objects.filter(ordinance_id=ordinance_id).delete()
            OrdinanceDeclaredArea.objects.filter(ordinance_id=ordinance_id).delete()
            OrdinanceMapReference.objects.filter(ordinance_id=ordinance_id).delete()
            SourceDocument.objects.filter(ordinance_id=ordinance_id).delete()
            Notification.objects.filter(ordinance_id=ordinance_id).delete()
            ordinance.delete()
        except IntegrityError as exc:
            raise OrdinanceCommandConflict(
                "The Ordinance has an unrecognized dependency and was not force-deleted."
            ) from exc
        invalidate_public_cache_on_commit(PUBLIC_MPA_LEGAL_CACHE_KEY)
        return snapshot


def delete_ordinance(
    *, ordinance_id, actor, reason, merge_into_ordinance_id=None
):
    if reason not in {"erroneous", "test", "duplicate"}:
        raise ValueError("Deletion reason must identify an erroneous, test, or duplicate record.")

    with transaction.atomic():
        ordinance = Ordinance.objects.select_for_update().filter(
            ordinance_id=ordinance_id,
            deleted_at__isnull=True,
        ).first()
        if ordinance is None:
            return None

        merge_target = None
        if merge_into_ordinance_id is not None:
            merge_target = Ordinance.objects.select_for_update().filter(
                ordinance_id=merge_into_ordinance_id,
                deleted_at__isnull=True,
                lifecycle_status="active",
                legal_status="active",
            ).first()
            if (
                merge_target is None
                or merge_target.ordinance_id == ordinance.ordinance_id
                or " ".join(merge_target.ordinance_number.casefold().split())
                != " ".join(ordinance.ordinance_number.casefold().split())
            ):
                raise OrdinanceCommandConflict(
                    "Choose a different active Ordinance with the same number to preserve this record's links."
                )

        blockers = []
        if ordinance.legal_status != "active" or ordinance.lifecycle_status != "active":
            blockers.append("non-active legal status or lifecycle")
        if OrdinanceRelationship.objects.filter(
            Q(source_ordinance_id=ordinance_id)
            | Q(target_ordinance_id=ordinance_id)
        ).exists():
            blockers.append("legal relationships")
        if ApprovalRequest.objects.filter(
            Q(target_ordinance_id=ordinance_id)
            | Q(result_ordinance_id=ordinance_id)
        ).exists():
            blockers.append("approval history")
        if merge_target is None:
            if OrdinanceMpa.objects.filter(ordinance_id=ordinance_id).exists():
                blockers.append("MPA associations")
            if MpaSpatialComponent.objects.filter(
                Q(ordinance_id=ordinance_id) | Q(source_ordinance_id=ordinance_id)
            ).exists():
                blockers.append("spatial component provenance")
            if MpaComponentBoundaryVersion.objects.filter(
                source_ordinance_id=ordinance_id
            ).exists():
                blockers.append("boundary provenance")
            if OrdinanceDate.objects.filter(
                ordinance_id=ordinance_id,
                verification_status="verified",
            ).exists():
                blockers.append("verified legal dates")
            if SourceDocument.objects.filter(
                ordinance_id=ordinance_id,
                verification_status__in={"reviewed", "verified"},
            ).exists():
                blockers.append("reviewed source documents")
            if OrdinanceSection.objects.filter(
                ordinance_id=ordinance_id,
                verification_status="verified",
            ).exists():
                blockers.append("verified legal sections")
            if OrdinanceRule.objects.filter(
                ordinance_id=ordinance_id,
                verification_status="verified",
            ).exists():
                blockers.append("verified legal rules")
            if OrdinanceRule.objects.filter(
                ordinance_id=ordinance_id,
                spatial_component_id__isnull=False,
            ).exists():
                blockers.append("rules linked to spatial components")
            if OrdinanceDeclaredArea.objects.filter(
                ordinance_id=ordinance_id,
            ).filter(
                Q(spatial_component_id__isnull=False)
                | Q(verification_status="verified")
            ).exists():
                blockers.append("verified or component-linked declared areas")
            if OrdinanceMapReference.objects.filter(
                ordinance_id=ordinance_id,
                verification_status="verified",
            ).exists():
                blockers.append("verified map references")
            if OrdinanceSpatialSource.objects.filter(
                ordinance_id=ordinance_id,
            ).filter(
                Q(boundary_version_id__isnull=False)
                | Q(spatial_component_id__isnull=False)
                | Q(verification_status="verified")
            ).exists():
                blockers.append("verified or boundary/component-linked spatial sources")
            if OrdinanceSpatialPoint.objects.filter(
                spatial_source__ordinance_id=ordinance_id,
                verification_status="verified",
            ).exists():
                blockers.append("verified spatial points")
        else:
            transferable_groups = (
                (OrdinanceSection, "sections"),
                (OrdinanceRule, "rules"),
                (SourceDocument, "source documents"),
                (OrdinanceDeclaredArea, "declared areas"),
                (OrdinanceMapReference, "map references"),
                (OrdinanceSpatialSource, "spatial sources"),
            )
            for model, label in transferable_groups:
                if (
                    model.objects.filter(ordinance_id=ordinance_id).exists()
                    and model.objects.filter(
                        ordinance_id=merge_target.ordinance_id
                    ).exists()
                ):
                    blockers.append(
                        f"both records contain {label}; they cannot be merged unambiguously"
                    )

            target_links = {
                link.mpa_id: link
                for link in OrdinanceMpa.objects.filter(
                    ordinance_id=merge_target.ordinance_id
                )
            }
            for source_link in OrdinanceMpa.objects.filter(
                ordinance_id=ordinance_id
            ):
                target_link = target_links.get(source_link.mpa_id)
                if target_link and (
                    target_link.relationship_scope != source_link.relationship_scope
                    or target_link.is_primary != source_link.is_primary
                ):
                    blockers.append(
                        "the canonical record has a conflicting MPA association"
                    )
                    break

            role_aliases = {"adopted": "adoption", "approved": "approval"}
            target_dates = {}
            for row in OrdinanceDate.objects.filter(
                ordinance_id=merge_target.ordinance_id
            ):
                role = role_aliases.get(row.date_role, row.date_role)
                target_dates.setdefault(role, set()).add(row.date_value)
            for row in OrdinanceDate.objects.filter(ordinance_id=ordinance_id):
                role = role_aliases.get(row.date_role, row.date_role)
                values = target_dates.get(role, set())
                if values and values != {row.date_value}:
                    blockers.append(
                        f"the canonical record has conflicting {role} dates"
                    )
                    break
        if blockers:
            raise OrdinanceCommandConflict(
                "This Ordinance cannot be deleted because it has "
                + ", ".join(blockers)
                + (
                    ". Preserve the legal history or resolve those dependencies first."
                    if merge_target is None
                    else ". Resolve the conflicting records before retrying."
                )
            )

        dependency_counts = {
            "dates": OrdinanceDate.objects.filter(ordinance_id=ordinance_id).count(),
            "sections": OrdinanceSection.objects.filter(ordinance_id=ordinance_id).count(),
            "rules": OrdinanceRule.objects.filter(ordinance_id=ordinance_id).count(),
            "declared_areas": OrdinanceDeclaredArea.objects.filter(
                ordinance_id=ordinance_id
            ).count(),
            "map_references": OrdinanceMapReference.objects.filter(
                ordinance_id=ordinance_id
            ).count(),
            "spatial_sources": OrdinanceSpatialSource.objects.filter(
                ordinance_id=ordinance_id
            ).count(),
            "spatial_points": OrdinanceSpatialPoint.objects.filter(
                spatial_source__ordinance_id=ordinance_id
            ).count(),
            "source_documents": SourceDocument.objects.filter(
                ordinance_id=ordinance_id
            ).count(),
            "notifications_retained": Notification.objects.filter(
                ordinance_id=ordinance_id
            ).count(),
            "audit_events_retained": AuditLog.objects.filter(
                ordinance_id=ordinance_id
            ).count(),
        }
        snapshot = {
            "ordinance_id": str(ordinance.ordinance_id),
            "ordinance_number": ordinance.ordinance_number,
            "title": ordinance.title,
            "issuing_body": ordinance.issuing_body,
            "legal_status": ordinance.legal_status,
            "lifecycle_status": ordinance.lifecycle_status,
            "created_at": ordinance.created_at.isoformat(),
            "deleted_by": str(actor.user_id),
            "reason": reason,
            "merged_into_ordinance_id": (
                str(merge_target.ordinance_id) if merge_target is not None else None
            ),
            "dependencies": dependency_counts,
        }
        try:
            AuditLog.objects.create(
                audit_log_id=uuid.uuid4(),
                actor_user=actor,
                action="ordinance_deleted",
                entity_type="ordinance",
                entity_id=ordinance.ordinance_id,
                ordinance=ordinance,
                status="Success",
                module="Ordinance System",
                target_label=f"Ordinance No. {ordinance.ordinance_number}",
                details=(
                    f"Administrative deletion of Ordinance "
                    f"{ordinance.ordinance_number}: {reason}."
                ),
                metadata=snapshot,
                created_at=timezone.now(),
            )
            if merge_target is not None:
                target_links = {
                    link.mpa_id: link
                    for link in OrdinanceMpa.objects.filter(
                        ordinance_id=merge_target.ordinance_id
                    )
                }
                for source_link in OrdinanceMpa.objects.filter(
                    ordinance_id=ordinance_id
                ):
                    if source_link.mpa_id in target_links:
                        source_link.delete()
                    else:
                        OrdinanceMpa.objects.filter(
                            ordinance_id=ordinance_id,
                            mpa_id=source_link.mpa_id,
                        ).update(ordinance_id=merge_target.ordinance_id)

                MpaSpatialComponent.objects.filter(
                    ordinance_id=ordinance_id
                ).update(ordinance_id=merge_target.ordinance_id)
                MpaSpatialComponent.objects.filter(
                    source_ordinance_id=ordinance_id
                ).update(source_ordinance_id=merge_target.ordinance_id)
                MpaComponentBoundaryVersion.objects.filter(
                    source_ordinance_id=ordinance_id
                ).update(source_ordinance_id=merge_target.ordinance_id)

                canonical_roles = {"adopted": "adoption", "approved": "approval"}
                target_dates = {}
                for row in OrdinanceDate.objects.filter(
                    ordinance_id=merge_target.ordinance_id
                ):
                    role = canonical_roles.get(row.date_role, row.date_role)
                    target_dates.setdefault(role, set()).add(row.date_value)
                for row in OrdinanceDate.objects.filter(
                    ordinance_id=ordinance_id
                ):
                    role = canonical_roles.get(row.date_role, row.date_role)
                    if row.date_value in target_dates.get(role, set()):
                        row.delete()
                    else:
                        row.ordinance = merge_target
                        row.save(update_fields=["ordinance"])

                for model in (
                    OrdinanceSection,
                    OrdinanceRule,
                    SourceDocument,
                    OrdinanceDeclaredArea,
                    OrdinanceMapReference,
                    OrdinanceSpatialSource,
                ):
                    model.objects.filter(ordinance_id=ordinance_id).update(
                        ordinance_id=merge_target.ordinance_id
                    )
            else:
                spatial_source_ids = OrdinanceSpatialSource.objects.filter(
                    ordinance_id=ordinance_id
                ).values_list("spatial_source_id", flat=True)
                OrdinanceSpatialPoint.objects.filter(
                    spatial_source_id__in=spatial_source_ids
                ).delete()
                OrdinanceSpatialSource.objects.filter(
                    ordinance_id=ordinance_id
                ).delete()
                OrdinanceRule.objects.filter(ordinance_id=ordinance_id).delete()
                OrdinanceSection.objects.filter(ordinance_id=ordinance_id).delete()
                OrdinanceDate.objects.filter(ordinance_id=ordinance_id).delete()
                OrdinanceDeclaredArea.objects.filter(ordinance_id=ordinance_id).delete()
                OrdinanceMapReference.objects.filter(ordinance_id=ordinance_id).delete()
                SourceDocument.objects.filter(ordinance_id=ordinance_id).delete()
            ordinance.delete()
        except IntegrityError as exc:
            raise OrdinanceCommandConflict(
                "The Ordinance has an unrecognized dependency and was not deleted."
            ) from exc
        invalidate_public_cache_on_commit(PUBLIC_MPA_LEGAL_CACHE_KEY)
        return snapshot
