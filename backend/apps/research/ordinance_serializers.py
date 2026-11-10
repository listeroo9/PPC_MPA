"""Researcher-facing ordinance serializers (Phase R5A).

Explicit field lists only (never ModelSerializer / __all__). The selector already emits plain
dicts with exactly the safe keys; these serializers pin the public contract and types.

Not part of the contract: ordinance sections (and rules[].section_id). The backend keeps its section
data, but the researcher-facing contract does not present that legacy structure; use the ordinance's
source document for the full legal text.

Excluded on purpose: created_by, retired_by, retirement_reason, legacy_ordinance_id, is_active,
created_at/updated_at, source_reference (all tables), provenance, icon_key, source document
file_name/mime_type/storage_key/checksum/metadata/uploader, map references, spatial sources and
points, approval/audit/notification data. Decimal values are floats, as elsewhere in this API.
"""

from rest_framework import serializers


class _Source(serializers.Serializer):
    source_document_id = serializers.UUIDField(allow_null=True)
    source_page = serializers.IntegerField(allow_null=True)
    verification_status = serializers.CharField()


class OrdinanceDateSerializer(_Source):
    id = serializers.UUIDField()
    # Stored role, exactly as recorded (free text; legacy aliases are NOT merged).
    role = serializers.CharField()
    date = serializers.DateField()


class OrdinanceMpaSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    name = serializers.CharField()
    mpa_type = serializers.CharField()
    relationship_scope = serializers.CharField()
    is_primary = serializers.BooleanField()
    # true = this MPA is currently available through the separate Research MPA dataset;
    # false = the historical ordinance-to-MPA link is preserved but the MPA is not currently
    # in that dataset. Implies nothing about the ordinance's legal validity.
    research_mpa_available = serializers.BooleanField()


class OrdinanceDeclaredAreaSerializer(_Source):
    id = serializers.UUIDField()
    area_name = serializers.CharField(allow_null=True)
    # Source-declared legal value; never the calculated GIS area.
    declared_value = serializers.FloatField()
    unit = serializers.CharField()
    area_type = serializers.CharField(allow_null=True)
    scope = serializers.CharField(allow_null=True)
    # Both null unless the component's MPA is currently in the Research MPA dataset (R-cleanup).
    component_id = serializers.UUIDField(allow_null=True)
    component_name = serializers.CharField(allow_null=True)


class OrdinanceRuleSerializer(_Source):
    id = serializers.UUIDField()
    rule_type = serializers.CharField()
    label = serializers.CharField(allow_null=True)
    description = serializers.CharField()
    scope = serializers.CharField(allow_null=True)
    applies_to = serializers.ChoiceField(choices=["entire_mpa", "component"])
    component_id = serializers.UUIDField(allow_null=True)
    component_name = serializers.CharField(allow_null=True)
    penalty_amount = serializers.FloatField(allow_null=True)
    penalty_currency = serializers.CharField(allow_null=True)


class RelatedOrdinanceSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    ordinance_number = serializers.CharField()
    title = serializers.CharField()
    legal_status = serializers.CharField()
    lifecycle_status = serializers.CharField()


class OrdinanceRelationshipSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    direction = serializers.ChoiceField(choices=["outgoing", "incoming"])
    relationship_type = serializers.CharField()
    effective_date = serializers.DateField(allow_null=True)
    affected_section = serializers.CharField(allow_null=True)
    source_page = serializers.IntegerField(allow_null=True)
    verification_status = serializers.CharField()
    related = RelatedOrdinanceSerializer()


class OrdinanceSourceDocumentSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    document_type = serializers.CharField(allow_null=True)
    page_count = serializers.IntegerField(allow_null=True)
    verification_status = serializers.CharField()


class ResearchOrdinanceSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    ordinance_number = serializers.CharField()
    title = serializers.CharField()
    issuing_body = serializers.CharField()
    summary = serializers.CharField(allow_null=True)
    # Recorded values, returned as stored. legal_status is not automatically maintained and
    # no current-validity interpretation is derived from it or from the relationships.
    legal_status = serializers.CharField()
    lifecycle_status = serializers.CharField()
    retired_at = serializers.DateTimeField(allow_null=True)
    # Recorded columns; not renamed to adoption/approval. See `dates` for stored date roles.
    date_enacted = serializers.DateField(allow_null=True)
    effectivity_date = serializers.DateField(allow_null=True)
    dates = OrdinanceDateSerializer(many=True)
    mpas = OrdinanceMpaSerializer(many=True)
    declared_areas = OrdinanceDeclaredAreaSerializer(many=True)
    rules = OrdinanceRuleSerializer(many=True)
    relationships = OrdinanceRelationshipSerializer(many=True)
    source_documents = OrdinanceSourceDocumentSerializer(many=True)
