"""Research API ordinance (legal) selectors (Phase R5A).

Deliberately NOT built on the public resolvers, the Admin ordinance selectors, or
resolve_legal_state: this API exposes RECORDED evidence only and makes no claim about the
current legal validity of an ordinance. Every query selects an explicit column list
(.values), so internal columns (created_by, retirement_reason, provenance, source_reference,
storage_key, checksum, raw coordinate text, ...) are never even read.

Eligibility: an ordinance is visible while its row exists (deleted_at IS NULL). Both
lifecycle statuses and all four legal statuses are returned exactly as recorded. There is no
draft/pending state for ordinances in the schema, so there is nothing else to filter on.
Nested rows with verification_status = 'rejected' are omitted; every other status is shown
(as a field) so researchers can judge confidence themselves.
"""

from django.db.models import Q

from apps.domain.models import (
    MpaSpatialComponent,
    Ordinance,
    OrdinanceDate,
    OrdinanceDeclaredArea,
    OrdinanceMpa,
    OrdinanceRelationship,
    OrdinanceRule,
    OrdinanceSection,
    SourceDocument,
)


def eligible_ordinances():
    return Ordinance.objects.filter(deleted_at__isnull=True).order_by("ordinance_number", "ordinance_id")


def get_eligible_ordinance(ordinance_id):
    return eligible_ordinances().filter(ordinance_id=ordinance_id).first()


def _not_rejected(queryset):
    return queryset.exclude(verification_status="rejected")


def _group(rows):
    grouped = {}
    for row in rows:
        grouped.setdefault(row["ordinance_id"], []).append(row)
    return grouped


def build_ordinance_records(ordinances):
    """Project a page of Ordinance rows into plain research dicts with a fixed number of queries."""
    ordinances = list(ordinances)
    if not ordinances:
        return []
    ids = [ordinance.ordinance_id for ordinance in ordinances]

    dates = _group(
        _not_rejected(OrdinanceDate.objects.filter(ordinance_id__in=ids))
        .order_by("date_value", "date_role", "ordinance_date_id")
        .values(
            "ordinance_id", "ordinance_date_id", "date_role", "date_value",
            "source_document_id", "source_page", "verification_status",
        )
    )
    sections = _group(
        _not_rejected(OrdinanceSection.objects.filter(ordinance_id__in=ids))
        .order_by("sequence_number", "section_label", "section_id")
        .values(
            "ordinance_id", "section_id", "section_label", "sequence_number", "title", "content",
            "category", "source_document_id", "source_page", "verification_status",
        )
    )
    rules = _group(
        _not_rejected(OrdinanceRule.objects.filter(ordinance_id__in=ids))
        .order_by("created_at", "rule_id")
        .values(
            "ordinance_id", "rule_id", "rule_type", "rule_label", "description", "scope",
            "spatial_component_id", "section_id", "penalty_amount", "penalty_currency",
            "source_document_id", "source_page", "verification_status",
        )
    )
    areas = _group(
        _not_rejected(OrdinanceDeclaredArea.objects.filter(ordinance_id__in=ids))
        .order_by("area_name", "declared_area_id")
        .values(
            "ordinance_id", "declared_area_id", "area_name", "declared_value", "unit", "area_type",
            "scope", "spatial_component_id", "source_document_id", "source_page", "verification_status",
        )
    )
    relationship_rows = list(
        _not_rejected(
            OrdinanceRelationship.objects.filter(
                Q(source_ordinance_id__in=ids) | Q(target_ordinance_id__in=ids),
                source_ordinance__deleted_at__isnull=True,
                target_ordinance__deleted_at__isnull=True,
            )
        )
        .order_by("relationship_type", "effective_date", "relationship_id")
        .values(
            "relationship_id", "source_ordinance_id", "target_ordinance_id", "relationship_type",
            "effective_date", "affected_section", "source_document_id", "source_page",
            "verification_status",
            "source_ordinance__ordinance_number", "source_ordinance__title",
            "source_ordinance__legal_status", "source_ordinance__lifecycle_status",
            "target_ordinance__ordinance_number", "target_ordinance__title",
            "target_ordinance__legal_status", "target_ordinance__lifecycle_status",
        )
    )
    # Linked MPAs are NOT filtered by Research MPA eligibility: the ordinance-to-MPA link is
    # historical legal data. Only genuinely deleted MPA rows drop out.
    link_rows = list(
        OrdinanceMpa.objects.filter(ordinance_id__in=ids, mpa__deleted_at__isnull=True)
        .order_by("-is_primary", "mpa__name", "mpa_id")
        .values(
            "ordinance_id", "mpa_id", "relationship_scope", "is_primary",
            "mpa__name", "mpa__mpa_type", "mpa__status", "mpa__archived_at",
        )
    )

    component_ids = {
        row["spatial_component_id"]
        for grouped in (rules, areas)
        for rows in grouped.values()
        for row in rows
        if row["spatial_component_id"] is not None
    }
    # A component id is only exposed when its MPA is currently available through the Research
    # MPA dataset, so no ineligible/internal component id leaks.
    visible_components = set()
    if component_ids:
        visible_components = set(
            MpaSpatialComponent.objects.filter(
                spatial_component_id__in=component_ids,
                mpa__status="active",
                mpa__archived_at__isnull=True,
                mpa__deleted_at__isnull=True,
            ).values_list("spatial_component_id", flat=True)
        )

    referenced = set()
    for grouped in (dates, sections, rules, areas):
        for rows in grouped.values():
            referenced.update(row["source_document_id"] for row in rows if row["source_document_id"])
    for row in relationship_rows:
        if row["source_document_id"]:
            referenced.add(row["source_document_id"])
    documents = {}
    if referenced:
        documents = _group(
            SourceDocument.objects.filter(source_document_id__in=referenced, ordinance_id__in=ids)
            .order_by("document_type", "source_document_id")
            .values("ordinance_id", "source_document_id", "document_type", "page_count", "verification_status")
        )

    def component_for(row):
        component_id = row["spatial_component_id"]
        return component_id if component_id in visible_components else None

    records = []
    for ordinance in ordinances:
        oid = ordinance.ordinance_id
        relationships = []
        for row in relationship_rows:
            for direction, applies, side, related_id in (
                ("outgoing", row["source_ordinance_id"] == oid, "target_ordinance", row["target_ordinance_id"]),
                ("incoming", row["target_ordinance_id"] == oid, "source_ordinance", row["source_ordinance_id"]),
            ):
                if not applies:
                    continue
                relationships.append(
                    {
                        "id": row["relationship_id"],
                        "direction": direction,
                        "relationship_type": row["relationship_type"],
                        "effective_date": row["effective_date"],  # as stored; null stays null
                        "affected_section": row["affected_section"],
                        "source_page": row["source_page"],
                        "verification_status": row["verification_status"],
                        "related": {
                            "id": related_id,
                            "ordinance_number": row[f"{side}__ordinance_number"],
                            "title": row[f"{side}__title"],
                            "legal_status": row[f"{side}__legal_status"],
                            "lifecycle_status": row[f"{side}__lifecycle_status"],
                        },
                    }
                )
        records.append(
            {
                "id": oid,
                "ordinance_number": ordinance.ordinance_number,
                "title": ordinance.title,
                "issuing_body": ordinance.issuing_body,
                "summary": ordinance.summary,
                "legal_status": ordinance.legal_status,
                "lifecycle_status": ordinance.lifecycle_status,
                "retired_at": ordinance.retired_at,
                "date_enacted": ordinance.date_enacted,
                "effectivity_date": ordinance.effectivity_date,
                "dates": [
                    {
                        "id": row["ordinance_date_id"], "role": row["date_role"], "date": row["date_value"],
                        "source_document_id": row["source_document_id"], "source_page": row["source_page"],
                        "verification_status": row["verification_status"],
                    }
                    for row in dates.get(oid, [])
                ],
                "mpas": [
                    {
                        "id": row["mpa_id"], "name": row["mpa__name"], "mpa_type": row["mpa__mpa_type"],
                        "relationship_scope": row["relationship_scope"], "is_primary": row["is_primary"],
                        # True ONLY means this MPA is currently in the separate Research MPA dataset.
                        # It says nothing about the ordinance's legal validity or the historical link.
                        "research_mpa_available": row["mpa__status"] == "active" and row["mpa__archived_at"] is None,
                    }
                    for row in link_rows
                    if row["ordinance_id"] == oid
                ],
                "declared_areas": [
                    {
                        "id": row["declared_area_id"], "area_name": row["area_name"],
                        "declared_value": row["declared_value"], "unit": row["unit"],
                        "area_type": row["area_type"], "scope": row["scope"],
                        "component_id": component_for(row),
                        "source_document_id": row["source_document_id"], "source_page": row["source_page"],
                        "verification_status": row["verification_status"],
                    }
                    for row in areas.get(oid, [])
                ],
                "sections": [
                    {
                        "id": row["section_id"], "label": row["section_label"], "sequence": row["sequence_number"],
                        "title": row["title"], "content": row["content"], "category": row["category"],
                        "source_document_id": row["source_document_id"], "source_page": row["source_page"],
                        "verification_status": row["verification_status"],
                    }
                    for row in sections.get(oid, [])
                ],
                "rules": [
                    {
                        "id": row["rule_id"], "rule_type": row["rule_type"], "label": row["rule_label"],
                        "description": row["description"], "scope": row["scope"],
                        "applies_to": "component" if row["spatial_component_id"] else "entire_mpa",
                        "component_id": component_for(row), "section_id": row["section_id"],
                        "penalty_amount": row["penalty_amount"], "penalty_currency": row["penalty_currency"],
                        "source_document_id": row["source_document_id"], "source_page": row["source_page"],
                        "verification_status": row["verification_status"],
                    }
                    for row in rules.get(oid, [])
                ],
                "relationships": relationships,
                "source_documents": [
                    {
                        "id": row["source_document_id"], "document_type": row["document_type"],
                        "page_count": row["page_count"], "verification_status": row["verification_status"],
                    }
                    for row in documents.get(oid, [])
                ],
            }
        )
    return records
