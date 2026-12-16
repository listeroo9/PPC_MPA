import json
import re
from collections.abc import Mapping
from decimal import Decimal

from rest_framework import serializers
from rest_framework.exceptions import APIException

from apps.domain.models.enums import (
    EcosystemRecordKind,
    OrdinanceRelationshipType,
    OrdinanceRuleType,
    VerificationStatus,
)
from apps.domain.services.ecosystems import SUPPORTED_ECOSYSTEM_TYPES
from apps.core.request_limits import validate_boundary_geojson
from apps.domain.services.spatial import geometry_area_hectares_or_none


class MpaListSerializer(serializers.Serializer):
    id = serializers.UUIDField(source="mpa_id")
    name = serializers.CharField()
    short_name = serializers.CharField(allow_null=True)
    mpa_type = serializers.CharField()
    sitio = serializers.CharField(allow_null=True)
    barangay = serializers.CharField(allow_null=True)
    municipality = serializers.CharField(allow_null=True)
    province = serializers.CharField(allow_null=True)
    declared_area_ha = serializers.DecimalField(
        max_digits=14, decimal_places=4, allow_null=True
    )
    location_description = serializers.CharField(allow_null=True)
    status = serializers.CharField()
    date_established = serializers.DateField(allow_null=True)
    archived = serializers.SerializerMethodField()
    archived_at = serializers.DateTimeField(allow_null=True)
    component_count = serializers.IntegerField()
    primary_ordinance_status = serializers.SerializerMethodField()
    primary_ordinance = serializers.SerializerMethodField()
    # Server-calculated current-only extent ({area_ha, complete, boundary_version_ids}),
    # computed once per response for all MPAs on the page; null when not computed.
    calculated_extent = serializers.SerializerMethodField()

    def get_calculated_extent(self, instance):
        extent = self.context.get("calculated_extent_by_mpa", {}).get(str(instance.mpa_id))
        return extent.as_dict() if extent is not None else None

    def get_archived(self, instance):
        return instance.status == "archived" or instance.archived_at is not None

    def _primary_ordinance(self, instance):
        return self.context.get("primary_ordinance_status_by_mpa", {}).get(
            str(instance.mpa_id),
            {"status": "unknown", "ordinance": None},
        )

    def get_primary_ordinance_status(self, instance):
        return self._primary_ordinance(instance)["status"]

    def get_primary_ordinance(self, instance):
        return self._primary_ordinance(instance)["ordinance"]


class MpaDetailSerializer(MpaListSerializer):
    public_description = serializers.CharField(allow_null=True)
    public_history = serializers.CharField(allow_null=True)
    archive_reason = serializers.CharField(allow_null=True)
    created_at = serializers.DateTimeField()
    updated_at = serializers.DateTimeField()


class StrictMetadataSerializer(serializers.Serializer):
    def to_internal_value(self, data):
        if isinstance(data, Mapping):
            unknown_fields = sorted(set(data) - set(self.fields))
            if unknown_fields:
                raise serializers.ValidationError({
                    "unsupported_fields": unknown_fields,
                })
        return super().to_internal_value(data)


class EcosystemRecordListFilters(serializers.Serializer):
    mpa_id = serializers.UUIDField(required=False)


class EcosystemRecordReadSerializer(serializers.Serializer):
    ecosystem_record_id = serializers.UUIDField()
    mpa_id = serializers.UUIDField()
    mpa_name = serializers.CharField(source="mpa.name")
    ecosystem_type = serializers.CharField()
    area_value = serializers.DecimalField(
        max_digits=14, decimal_places=4, allow_null=True
    )
    area_unit = serializers.CharField()
    record_kind = serializers.CharField(allow_null=True)
    observation_date = serializers.DateField(allow_null=True)
    status = serializers.CharField(allow_null=True)
    source_reference = serializers.CharField(allow_null=True)
    source_document_id = serializers.UUIDField(allow_null=True)
    recorded_by_id = serializers.UUIDField(allow_null=True)
    notes = serializers.CharField(allow_null=True)
    verification_status = serializers.CharField()
    verified_at = serializers.DateTimeField(allow_null=True)
    verified_by_id = serializers.UUIDField(allow_null=True)
    created_at = serializers.DateTimeField()
    updated_at = serializers.DateTimeField()


class EcosystemVerificationCommandSerializer(StrictMetadataSerializer):
    """verify / unverify take no body; unknown fields are rejected."""


class EcosystemRecordCreateSerializer(StrictMetadataSerializer):
    ecosystem_type = serializers.ChoiceField(choices=tuple(
        (value, value.replace("-", " ").title())
        for value in sorted(SUPPORTED_ECOSYSTEM_TYPES)
    ))
    area_value = serializers.DecimalField(
        max_digits=14, decimal_places=4, min_value=0, required=False, allow_null=True
    )
    area_unit = serializers.CharField(max_length=32, trim_whitespace=True)
    record_kind = serializers.ChoiceField(choices=EcosystemRecordKind.choices)
    observation_date = serializers.DateField(required=False, allow_null=True)
    status = serializers.CharField(max_length=32, required=False, allow_null=True, allow_blank=True)
    source_reference = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    notes = serializers.CharField(required=False, allow_null=True, allow_blank=True)

    def validate(self, attrs):
        if attrs["record_kind"] == EcosystemRecordKind.MONITORING and not attrs.get(
            "observation_date"
        ):
            raise serializers.ValidationError({
                "observation_date": "Monitoring records require an observation date."
            })
        if not attrs["area_unit"].strip():
            raise serializers.ValidationError({"area_unit": "Area unit is required."})
        return attrs


class EcosystemRecordUpdateSerializer(EcosystemRecordCreateSerializer):
    ecosystem_type = serializers.ChoiceField(
        choices=tuple(
            (value, value.replace("-", " ").title())
            for value in sorted(SUPPORTED_ECOSYSTEM_TYPES)
        ),
        required=False,
    )
    area_unit = serializers.CharField(max_length=32, trim_whitespace=True, required=False)
    record_kind = serializers.ChoiceField(
        choices=EcosystemRecordKind.choices, required=False, allow_null=True
    )

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError(
                "Provide at least one ecosystem record field to update."
            )
        if "area_unit" in attrs and not attrs["area_unit"].strip():
            raise serializers.ValidationError({"area_unit": "Area unit is required."})
        return attrs


class MpaCreateSerializer(StrictMetadataSerializer):
    name = serializers.CharField(max_length=255, trim_whitespace=True)
    short_name = serializers.CharField(
        max_length=255, required=False, allow_null=True, allow_blank=True
    )
    mpa_type = serializers.CharField(max_length=64, trim_whitespace=True)
    sitio = serializers.CharField(
        max_length=255, required=False, allow_null=True, allow_blank=True
    )
    barangay = serializers.CharField(
        max_length=255, required=False, allow_null=True, allow_blank=True
    )
    municipality = serializers.CharField(
        max_length=255, required=False, allow_null=True, allow_blank=True
    )
    province = serializers.CharField(
        max_length=255, required=False, allow_null=True, allow_blank=True
    )
    declared_area_ha = serializers.DecimalField(
        max_digits=14,
        decimal_places=4,
        min_value=0,
        required=False,
        allow_null=True,
    )
    location_description = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    date_established = serializers.DateField(required=False, allow_null=True)
    public_description = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    public_history = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )


class MpaUpdateSerializer(MpaCreateSerializer):
    name = serializers.CharField(
        max_length=255, trim_whitespace=True, required=False
    )
    mpa_type = serializers.CharField(
        max_length=64, trim_whitespace=True, required=False
    )

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError(
                "Provide at least one metadata field to update."
            )
        return attrs


class OrdinanceReferenceSerializer(serializers.Serializer):
    ordinance_id = serializers.UUIDField()
    ordinance_number = serializers.CharField()
    title = serializers.CharField()


class MpaReferenceSerializer(serializers.Serializer):
    mpa_id = serializers.UUIDField()
    name = serializers.CharField()
    status = serializers.CharField()
    archived_at = serializers.DateTimeField(allow_null=True)


class ComponentSummarySerializer(serializers.Serializer):
    component_id = serializers.UUIDField(source="spatial_component_id")
    mpa_id = serializers.UUIDField()
    name = serializers.CharField()
    component_type = serializers.CharField()
    parent_component_id = serializers.UUIDField(allow_null=True)
    display_order = serializers.IntegerField()
    status = serializers.CharField()
    retired_at = serializers.DateTimeField(allow_null=True)
    retirement_reason = serializers.CharField(allow_null=True)
    establishing_ordinance = serializers.SerializerMethodField()

    def get_establishing_ordinance(self, instance):
        ordinance = instance.source_ordinance or instance.ordinance
        if ordinance is None:
            return None
        return OrdinanceReferenceSerializer(ordinance).data


class ComponentDetailSerializer(ComponentSummarySerializer):
    zone_name = serializers.CharField(allow_null=True)
    site_name = serializers.CharField(allow_null=True)
    boundary_description = serializers.CharField(allow_null=True)
    created_at = serializers.DateTimeField()
    updated_at = serializers.DateTimeField()


class SpatialComponentCreateSerializer(StrictMetadataSerializer):
    name = serializers.CharField(max_length=255, trim_whitespace=True)
    component_type = serializers.CharField(max_length=100, trim_whitespace=True)
    parent_component_id = serializers.UUIDField(required=False, allow_null=True)
    display_order = serializers.IntegerField(min_value=0, max_value=2_147_483_647)
    zone_name = serializers.CharField(
        max_length=255, required=False, allow_null=True, allow_blank=True
    )
    site_name = serializers.CharField(
        max_length=255, required=False, allow_null=True, allow_blank=True
    )
    boundary_description = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )


class SpatialComponentUpdateSerializer(SpatialComponentCreateSerializer):
    name = serializers.CharField(
        max_length=255, trim_whitespace=True, required=False
    )
    component_type = serializers.CharField(
        max_length=100, trim_whitespace=True, required=False
    )
    display_order = serializers.IntegerField(
        min_value=0, max_value=2_147_483_647, required=False
    )

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError(
                "Provide at least one component metadata field to update."
            )
        return attrs


class BoundaryHistorySerializer(serializers.Serializer):
    boundary_version_id = serializers.UUIDField()
    spatial_component_id = serializers.UUIDField()
    status = serializers.CharField()
    verification_status = serializers.CharField(allow_null=True)
    effective_date = serializers.DateField(allow_null=True)
    source_ordinance = serializers.SerializerMethodField()
    declared_area_ha = serializers.DecimalField(
        max_digits=14, decimal_places=4, allow_null=True
    )
    coordinate_source = serializers.JSONField(allow_null=True)
    reviewer_id = serializers.SerializerMethodField()
    reviewer_name = serializers.SerializerMethodField()
    reviewed_at = serializers.DateTimeField(source="verified_at", allow_null=True)
    verification_note = serializers.CharField(allow_null=True)
    source_checked = serializers.BooleanField(allow_null=True)
    # Draft owner: only this user (or an Admin) may edit or submit a draft.
    created_by_id = serializers.UUIDField(allow_null=True)
    created_at = serializers.DateTimeField()
    updated_at = serializers.DateTimeField()

    def get_source_ordinance(self, instance):
        if instance.source_ordinance is None:
            return None
        return OrdinanceReferenceSerializer(instance.source_ordinance).data

    def get_reviewer_id(self, instance):
        return instance.verified_by_id

    def get_reviewer_name(self, instance):
        if instance.verified_by is None:
            return None
        return instance.verified_by.display_name


class BoundaryDetailSerializer(BoundaryHistorySerializer):
    geometry = serializers.SerializerMethodField()
    # PostGIS area (hectares) of exactly the geometry in this response; null when it cannot be measured.
    calculated_area_ha = serializers.SerializerMethodField()

    def get_calculated_area_ha(self, instance):
        return geometry_area_hectares_or_none(instance.geometry)

    def get_geometry(self, instance):
        geometry = instance.geometry
        if geometry is None:
            return None
        if geometry.srid != 4326:
            raise APIException("Boundary geometry is not stored in SRID 4326.")
        return json.loads(geometry.geojson)


class BoundaryGeometryField(serializers.JSONField):
    def to_internal_value(self, data):
        value = super().to_internal_value(data)
        try:
            validate_boundary_geojson(value)
        except ValueError as exc:
            raise serializers.ValidationError(
                str(exc)
            ) from exc
        return value


class BoundaryDraftCreateSerializer(StrictMetadataSerializer):
    geometry = BoundaryGeometryField()
    source_ordinance_id = serializers.UUIDField(
        required=False, allow_null=True
    )
    effective_date = serializers.DateField(required=False, allow_null=True)
    declared_area_ha = serializers.DecimalField(
        max_digits=14,
        decimal_places=4,
        min_value=0,
        required=False,
        allow_null=True,
    )
    coordinate_source = serializers.JSONField(required=False, allow_null=True)


class BoundaryDraftUpdateSerializer(BoundaryDraftCreateSerializer):
    geometry = BoundaryGeometryField(required=False)

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError(
                "Provide at least one boundary draft field to update."
            )
        return attrs


def _ordinance_legal_effect(serializer, instance):
    """The ordinance's derived legal effect (computed per request, never stored); see selectors.legal.ordinance_legal_effects."""
    from apps.domain.selectors import legal as legal_selectors

    key = str(instance.ordinance_id)
    effects = serializer.context.get("legal_effects")
    effect = effects.get(key) if effects is not None else None
    if effect is None:
        effect = legal_selectors.legal_effects_for_ordinances(
            [instance.ordinance_id], as_of=serializer.context.get("legal_as_of"), known={key: instance}
        ).get(key)
    return effect


class OrdinanceListSerializer(serializers.Serializer):
    ordinance_id = serializers.UUIDField()
    ordinance_number = serializers.CharField()
    title = serializers.CharField()
    issuing_body = serializers.CharField()
    # RECORDED values, returned as stored. They are not maintained from legal relationships; see ``legal_effect`` for the
    # derived effect of amendments, replacements and repeals, and ``legal_resolution`` (detail) for each MPA's standing.
    legal_status = serializers.CharField()
    lifecycle_status = serializers.CharField()
    date_enacted = serializers.DateField(allow_null=True)
    effectivity_date = serializers.DateField(allow_null=True)
    legal_effect = serializers.SerializerMethodField()

    def get_legal_effect(self, instance):
        effect = _ordinance_legal_effect(self, instance)
        if effect is None:
            return None
        return {key: effect[key] for key in (
            "state", "as_of", "ambiguity_reason", "scheduled_incoming_count", "next_transition_date",
            "recorded_status", "recorded_status_consistent", "mpa_scope", "linked_mpa_count",
        )}


class OrdinanceAggregateMetadataSerializer(StrictMetadataSerializer):
    ordinance_number = serializers.CharField(max_length=100, trim_whitespace=True)
    title = serializers.CharField(trim_whitespace=True)
    issuing_body = serializers.CharField(max_length=255, trim_whitespace=True)
    summary = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    date_enacted = serializers.DateField(required=False, allow_null=True)
    effectivity_date = serializers.DateField(required=False, allow_null=True)
    source_reference = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )


class OrdinanceAggregateDateSerializer(StrictMetadataSerializer):
    date_role = serializers.ChoiceField(
        choices=(("adoption", "Adoption"), ("approval", "Approval"))
    )
    date_value = serializers.DateField()


class OrdinanceAggregateMpaSerializer(StrictMetadataSerializer):
    mpa_id = serializers.UUIDField()
    relationship_scope = serializers.CharField(max_length=64, trim_whitespace=True)
    is_primary = serializers.BooleanField(required=False, default=False)

    def validate_relationship_scope(self, value):
        if not value:
            raise serializers.ValidationError("Association scope is required.")
        return value


class OrdinanceAggregateSectionSerializer(StrictMetadataSerializer):
    client_key = serializers.CharField(
        max_length=100, required=False, trim_whitespace=True
    )
    section_label = serializers.CharField(max_length=100, trim_whitespace=True)
    sequence_number = serializers.IntegerField(min_value=0)
    title = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    content = serializers.CharField(trim_whitespace=False)
    category = serializers.CharField(
        max_length=80, required=False, allow_null=True, allow_blank=True
    )
    source_page = serializers.IntegerField(required=False, allow_null=True, min_value=1)
    source_reference = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    provenance = serializers.JSONField(required=False, allow_null=True)

    def validate(self, attrs):
        if not attrs["section_label"].strip():
            raise serializers.ValidationError({
                "section_label": "Section label cannot be empty."
            })
        if not attrs["content"].strip():
            raise serializers.ValidationError({
                "content": "Section content cannot be empty."
            })
        if "client_key" in attrs and not attrs["client_key"]:
            raise serializers.ValidationError({
                "client_key": "Client section key cannot be empty."
            })
        return attrs


class OrdinanceAggregateRuleSerializer(StrictMetadataSerializer):
    rule_type = serializers.ChoiceField(choices=OrdinanceRuleType.choices)
    rule_label = serializers.CharField(trim_whitespace=True)
    description = serializers.CharField(trim_whitespace=True)
    scope_type = serializers.ChoiceField(
        choices=(("entire_mpa", "Entire MPA"), ("component", "Component"))
    )
    scope = serializers.CharField(
        max_length=80, required=False, allow_null=True, allow_blank=True
    )
    spatial_component_id = serializers.UUIDField(required=False, allow_null=True)
    section_key = serializers.CharField(
        max_length=100, required=False, allow_null=True, trim_whitespace=True
    )
    icon_key = serializers.CharField(
        max_length=100, required=False, allow_null=True, allow_blank=True
    )
    penalty_amount = serializers.DecimalField(
        max_digits=14,
        decimal_places=2,
        min_value=Decimal("0"),
        required=False,
        allow_null=True,
    )
    penalty_currency = serializers.CharField(
        max_length=3, required=False, allow_null=True
    )
    source_page = serializers.IntegerField(required=False, allow_null=True, min_value=1)
    provenance = serializers.JSONField(required=False, allow_null=True)

    def validate(self, attrs):
        if not attrs["rule_label"].strip():
            raise serializers.ValidationError({
                "rule_label": "Structured rules require a user-facing label."
            })
        if not attrs["description"].strip():
            raise serializers.ValidationError({
                "description": "Rule description cannot be empty."
            })
        OrdinanceRuleWriteSerializer._validate_penalty_fields(attrs)
        scope_type = attrs["scope_type"]
        component_id = attrs.get("spatial_component_id")
        if scope_type == "component" and component_id is None:
            raise serializers.ValidationError({
                "spatial_component_id": "A component ID is required for component scope."
            })
        if scope_type == "entire_mpa" and component_id is not None:
            raise serializers.ValidationError({
                "spatial_component_id": (
                    "Entire MPA rules cannot include a component ID."
                )
            })
        if "section_key" in attrs and not attrs["section_key"]:
            raise serializers.ValidationError({
                "section_key": "Section key cannot be empty."
            })
        return attrs


class ManualMpaComponentSerializer(StrictMetadataSerializer):
    client_key = serializers.CharField(max_length=100, trim_whitespace=True)
    parent_client_key = serializers.CharField(
        max_length=100, required=False, allow_null=True, allow_blank=True
    )
    name = serializers.CharField(max_length=255, trim_whitespace=True)
    component_type = serializers.CharField(max_length=100, trim_whitespace=True)
    display_order = serializers.IntegerField(min_value=0, max_value=2_147_483_647)
    declared_area_ha = serializers.DecimalField(
        max_digits=14, decimal_places=4, min_value=0, required=False, allow_null=True
    )
    geometry = BoundaryGeometryField(required=False, allow_null=True)
    coordinate_source = serializers.JSONField(required=False, allow_null=True)
    apply_immediately = serializers.BooleanField(required=False, default=False)

    def validate_coordinate_source(self, value):
        if value is not None and not isinstance(value, dict):
            raise serializers.ValidationError("Coordinate source metadata must be an object.")
        return value

    def validate(self, attrs):
        if not attrs["client_key"]:
            raise serializers.ValidationError({"client_key": "Client key is required."})
        if attrs.get("parent_client_key") == "":
            attrs["parent_client_key"] = None
        if attrs.get("parent_client_key") == attrs["client_key"]:
            raise serializers.ValidationError({
                "parent_client_key": "A component cannot be its own parent."
            })
        if attrs["apply_immediately"] and attrs.get("geometry") is None:
            raise serializers.ValidationError({
                "apply_immediately": "A valid boundary geometry is required for direct application."
            })
        return attrs


class ManualMpaEcosystemSerializer(StrictMetadataSerializer):
    ecosystem_type = serializers.ChoiceField(choices=tuple(sorted(SUPPORTED_ECOSYSTEM_TYPES)))
    area_value = serializers.DecimalField(
        max_digits=14, decimal_places=4, min_value=0, required=False, allow_null=True
    )
    # Canonical unit (verified ecosystem records must be in hectares). Existing "ha" rows are not rewritten.
    area_unit = serializers.CharField(max_length=32, default="hectares", trim_whitespace=True)


class ManualMpaOrdinanceSerializer(StrictMetadataSerializer):
    ordinance_number = serializers.CharField(max_length=100, trim_whitespace=True)
    title = serializers.CharField(trim_whitespace=True)
    issuing_body = serializers.CharField(max_length=255, trim_whitespace=True)
    summary = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    # UX-11B: the recorded enactment and effectivity dates of a NEW ordinance (optional; never inferred). For a reused ordinance a
    # supplied value must equal the stored one: it is never written onto, or filled into, an existing record.
    date_enacted = serializers.DateField(required=False, allow_null=True)
    effectivity_date = serializers.DateField(required=False, allow_null=True)
    source_reference = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    existing_ordinance_id = serializers.UUIDField(required=False, allow_null=True)
    confirm_distinct_instrument = serializers.BooleanField(
        required=False, default=False
    )


class OrdinanceDeleteSerializer(StrictMetadataSerializer):
    current_password = serializers.CharField(
        write_only=True, trim_whitespace=False, allow_blank=False
    )
    merge_into_ordinance_id = serializers.UUIDField(required=False, allow_null=True)
    reason = serializers.ChoiceField(
        choices=(
            ("erroneous", "Erroneous record"),
            ("test", "Test/development record"),
            ("duplicate", "Duplicate registration"),
        )
    )


class OrdinanceForceDeleteSerializer(StrictMetadataSerializer):
    current_password = serializers.CharField(
        write_only=True, trim_whitespace=False, allow_blank=False
    )
    reason = serializers.ChoiceField(
        choices=(
            ("erroneous", "Erroneous record"),
            ("test", "Test/development record"),
            ("duplicate", "Duplicate registration"),
        )
    )
    confirm_force_delete = serializers.BooleanField(default=False)

    def validate_confirm_force_delete(self, value):
        if not value:
            raise serializers.ValidationError("Force deletion requires explicit confirmation.")
        return value


class ManualMpaEntryCreateSerializer(StrictMetadataSerializer):
    mpa = MpaCreateSerializer()
    ordinance = ManualMpaOrdinanceSerializer()
    adoption_date = serializers.DateField(required=False, allow_null=True)
    approval_date = serializers.DateField(required=False, allow_null=True)
    components = ManualMpaComponentSerializer(many=True, allow_empty=True)
    ecosystems = ManualMpaEcosystemSerializer(many=True, required=False)
    rules = OrdinanceAggregateRuleSerializer(many=True, required=False)

    def validate(self, attrs):
        components = attrs["components"]
        keys = [component["client_key"] for component in components]
        if len(keys) != len(set(keys)):
            raise serializers.ValidationError({
                "components": "Component client keys must be unique."
            })
        key_set = set(keys)
        parents = {}
        for index, component in enumerate(components):
            parent_key = component.get("parent_client_key")
            if parent_key is not None and parent_key not in key_set:
                raise serializers.ValidationError({
                    "components": {
                        index: {"parent_client_key": "Parent must identify a component in this entry."}
                    }
                })
            parents[component["client_key"]] = parent_key

        visiting = set()
        visited = set()

        def visit(key):
            if key in visiting:
                raise serializers.ValidationError({
                    "components": "Component hierarchy cannot contain a cycle."
                })
            if key in visited:
                return
            visiting.add(key)
            parent_key = parents[key]
            if parent_key is not None:
                visit(parent_key)
            visiting.remove(key)
            visited.add(key)

        for key in keys:
            visit(key)
        for index, ecosystem in enumerate(attrs.get("ecosystems", [])):
            if not ecosystem["area_unit"].strip():
                raise serializers.ValidationError({
                    "ecosystems": {index: {"area_unit": "Area unit is required."}}
                })
        return attrs


class OrdinanceAggregateWriteSerializer(StrictMetadataSerializer):
    metadata = OrdinanceAggregateMetadataSerializer()
    date_roles = OrdinanceAggregateDateSerializer(many=True, required=False)
    mpa_associations = OrdinanceAggregateMpaSerializer(many=True, required=False)
    sections = OrdinanceAggregateSectionSerializer(many=True, required=False)
    rules = OrdinanceAggregateRuleSerializer(many=True, required=False)

    def validate(self, attrs):
        date_roles = [item["date_role"] for item in attrs.get("date_roles", [])]
        if len(date_roles) != len(set(date_roles)):
            raise serializers.ValidationError({
                "date_roles": "Each supported legal date role may be provided only once."
            })

        mpa_ids = [item["mpa_id"] for item in attrs.get("mpa_associations", [])]
        if len(mpa_ids) != len(set(mpa_ids)):
            raise serializers.ValidationError({
                "mpa_associations": "An MPA may be associated only once."
            })
        primary_count = sum(
            item["is_primary"] for item in attrs.get("mpa_associations", [])
        )
        if primary_count > 1:
            raise serializers.ValidationError({
                "mpa_associations": "At most one association may be primary."
            })

        section_keys = [
            item["client_key"]
            for item in attrs.get("sections", [])
            if "client_key" in item
        ]
        if len(section_keys) != len(set(section_keys)):
            raise serializers.ValidationError({
                "sections": "Client section keys must be unique."
            })
        section_labels = [
            item["section_label"].casefold()
            for item in attrs.get("sections", [])
        ]
        if len(section_labels) != len(set(section_labels)):
            raise serializers.ValidationError({
                "sections": "Section labels must be unique within the instrument."
            })
        section_sequences = [
            item["sequence_number"] for item in attrs.get("sections", [])
        ]
        if len(section_sequences) != len(set(section_sequences)):
            raise serializers.ValidationError({
                "sections": "Section sequence numbers must be unique."
            })
        section_key_set = set(section_keys)
        for index, rule in enumerate(attrs.get("rules", [])):
            section_key = rule.get("section_key")
            if section_key is not None and section_key not in section_key_set:
                raise serializers.ValidationError({
                    "rules": {
                        index: {
                            "section_key": (
                                "Rule section_key must identify a section in this submission."
                            )
                        }
                    }
                })
        return attrs


class OrdinanceLegalLayerWriteSerializer(OrdinanceAggregateWriteSerializer):
    effective_date = serializers.DateField(required=False, allow_null=True)
    relationship_note = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )


class OrdinanceCorrectionMetadataSerializer(StrictMetadataSerializer):
    ordinance_number = serializers.CharField(
        max_length=100, required=False, trim_whitespace=True
    )
    title = serializers.CharField(required=False, trim_whitespace=True)
    issuing_body = serializers.CharField(
        max_length=255, required=False, trim_whitespace=True
    )
    summary = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    date_enacted = serializers.DateField(required=False, allow_null=True)
    effectivity_date = serializers.DateField(required=False, allow_null=True)
    source_reference = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError(
                "Provide at least one Ordinance metadata correction."
            )
        return attrs


class OrdinanceRuleCorrectionSerializer(StrictMetadataSerializer):
    rule_id = serializers.UUIDField()
    rule_label = serializers.CharField(
        required=False, allow_null=True, allow_blank=True, trim_whitespace=True
    )
    description = serializers.CharField(required=False, trim_whitespace=True)
    scope_type = serializers.ChoiceField(
        choices=(("entire_mpa", "Entire MPA"), ("component", "Component")),
        required=False,
    )
    scope = serializers.CharField(
        max_length=80, required=False, allow_null=True, allow_blank=True
    )
    spatial_component_id = serializers.UUIDField(required=False, allow_null=True)
    icon_key = serializers.CharField(
        max_length=100, required=False, allow_null=True, allow_blank=True
    )
    penalty_amount = serializers.DecimalField(
        max_digits=14,
        decimal_places=2,
        min_value=Decimal("0"),
        required=False,
        allow_null=True,
    )
    penalty_currency = serializers.CharField(
        max_length=3, required=False, allow_null=True
    )

    def validate(self, attrs):
        if len(attrs) == 1:
            raise serializers.ValidationError(
                "Provide at least one rule field to correct."
            )
        if "scope_type" in attrs and "spatial_component_id" not in attrs:
            raise serializers.ValidationError({
                "spatial_component_id": (
                    "Provide the component ID (or null for entire-MPA scope) "
                    "when changing scope_type."
                )
            })
        if attrs.get("scope_type") == "component" and not attrs.get(
            "spatial_component_id"
        ):
            raise serializers.ValidationError({
                "spatial_component_id": "Component scope requires a component ID."
            })
        if attrs.get("scope_type") == "entire_mpa" and attrs.get(
            "spatial_component_id"
        ) is not None:
            raise serializers.ValidationError({
                "spatial_component_id": (
                    "Entire-MPA scope cannot include a component ID."
                )
            })
        currency = attrs.get("penalty_currency")
        if currency is not None and re.fullmatch(r"[A-Z]{3}", currency) is None:
            raise serializers.ValidationError({
                "penalty_currency": "Use an uppercase three-letter currency code."
            })
        return attrs


class OrdinanceSectionCorrectionSerializer(StrictMetadataSerializer):
    section_id = serializers.UUIDField()
    title = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    content = serializers.CharField(required=False, trim_whitespace=False)
    category = serializers.CharField(
        max_length=80, required=False, allow_null=True, allow_blank=True
    )
    source_document_id = serializers.UUIDField(required=False, allow_null=True)
    source_page = serializers.IntegerField(required=False, allow_null=True, min_value=1)
    source_reference = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    verification_status = serializers.ChoiceField(
        required=False, choices=VerificationStatus.choices
    )
    provenance = serializers.JSONField(required=False, allow_null=True)

    def validate(self, attrs):
        if len(attrs) == 1:
            raise serializers.ValidationError(
                "Provide at least one section field to correct."
            )
        return attrs


class OrdinanceAssociationCorrectionSerializer(StrictMetadataSerializer):
    action = serializers.ChoiceField(
        choices=(("add", "Add"), ("remove", "Remove"), ("update", "Update"), ("replace", "Replace"))
    )
    mpa_id = serializers.UUIDField()
    replacement_mpa_id = serializers.UUIDField(required=False)
    relationship_scope = serializers.CharField(
        max_length=64, required=False, trim_whitespace=True
    )
    is_primary = serializers.BooleanField(required=False)

    def validate(self, attrs):
        action = attrs["action"]
        if action in {"add", "replace"} and "relationship_scope" not in attrs:
            raise serializers.ValidationError({
                "relationship_scope": "Association scope is required."
            })
        if action == "replace" and "replacement_mpa_id" not in attrs:
            raise serializers.ValidationError({
                "replacement_mpa_id": "Choose the replacement MPA."
            })
        if action != "replace" and "replacement_mpa_id" in attrs:
            raise serializers.ValidationError({
                "replacement_mpa_id": "Only replace accepts replacement_mpa_id."
            })
        if action == "update" and not {
            "relationship_scope",
            "is_primary",
        }.intersection(attrs):
            raise serializers.ValidationError(
                "Provide association fields to correct."
            )
        if action == "remove" and {
            "relationship_scope",
            "is_primary",
        }.intersection(attrs):
            raise serializers.ValidationError(
                "Remove does not accept association field values."
            )
        return attrs


class OrdinanceCorrectionSerializer(StrictMetadataSerializer):
    correction_reason = serializers.CharField(
        max_length=2000, trim_whitespace=True
    )
    source_document_id = serializers.UUIDField(required=False)
    source_reference = serializers.CharField(
        required=False, allow_blank=True, trim_whitespace=True
    )
    metadata = OrdinanceCorrectionMetadataSerializer(required=False)
    rules = OrdinanceRuleCorrectionSerializer(many=True, required=False)
    sections = OrdinanceSectionCorrectionSerializer(many=True, required=False)
    mpa_associations = OrdinanceAssociationCorrectionSerializer(
        many=True, required=False
    )
    # UX-11B: the fingerprint the server returned with ``legal_impact_confirmation_required``, sent back to confirm exactly that
    # assessed change in legal standing. It never overrides an invalid correction; a different assessment needs a new one.
    legal_impact_confirmation = serializers.CharField(
        required=False, max_length=64, trim_whitespace=True
    )

    def validate(self, attrs):
        if not attrs["correction_reason"].strip():
            raise serializers.ValidationError({
                "correction_reason": "A non-empty correction reason is required."
            })
        source_reference = attrs.get("source_reference")
        source_document_id = attrs.get("source_document_id")
        if not source_document_id and not (
            isinstance(source_reference, str) and source_reference.strip()
        ):
            raise serializers.ValidationError({
                "source_reference": (
                    "Provide a verified source document or source reference."
                )
            })
        if not any(
            attrs.get(key)
            for key in ("metadata", "rules", "sections", "mpa_associations")
        ):
            raise serializers.ValidationError(
                "Provide at least one correction to apply."
            )
        return attrs


class OrdinanceAssociationWriteSerializer(StrictMetadataSerializer):
    mpa_id = serializers.UUIDField()
    relationship_scope = serializers.CharField(max_length=64, trim_whitespace=True)
    is_primary = serializers.BooleanField(required=False, default=False)


class OrdinanceAssociationUpdateSerializer(StrictMetadataSerializer):
    relationship_scope = serializers.CharField(
        max_length=64, trim_whitespace=True, required=False
    )
    is_primary = serializers.BooleanField(required=False)

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError("Provide an association field to update.")
        return attrs


class OrdinanceSectionWriteSerializer(StrictMetadataSerializer):
    section_label = serializers.CharField(max_length=100, trim_whitespace=True)
    sequence_number = serializers.IntegerField(min_value=0)
    title = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    content = serializers.CharField()
    category = serializers.CharField(max_length=80, required=False, allow_null=True, allow_blank=True)


class OrdinanceSectionUpdateSerializer(OrdinanceSectionWriteSerializer):
    section_label = serializers.CharField(
        max_length=100, trim_whitespace=True, required=False
    )
    sequence_number = serializers.IntegerField(min_value=0, required=False)
    content = serializers.CharField(required=False)

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError("Provide at least one section field to update.")
        return attrs


class OrdinanceSectionReadSerializer(serializers.Serializer):
    section_id = serializers.UUIDField()
    ordinance_id = serializers.UUIDField()
    section_label = serializers.CharField()
    sequence_number = serializers.IntegerField()
    title = serializers.CharField(allow_null=True)
    content = serializers.CharField()
    category = serializers.CharField(allow_null=True)
    created_at = serializers.DateTimeField()
    updated_at = serializers.DateTimeField()


class OrdinanceRuleWriteSerializer(StrictMetadataSerializer):
    rule_type = serializers.ChoiceField(choices=OrdinanceRuleType.choices)
    rule_label = serializers.CharField(
        required=False, allow_null=True, allow_blank=True, trim_whitespace=True
    )
    description = serializers.CharField(trim_whitespace=True)
    scope_type = serializers.ChoiceField(choices=(("entire_mpa", "Entire MPA"), ("component", "Component")))
    scope = serializers.CharField(max_length=80, required=False, allow_null=True, allow_blank=True)
    spatial_component_id = serializers.UUIDField(required=False, allow_null=True)
    section_id = serializers.UUIDField(required=False, allow_null=True)
    icon_key = serializers.CharField(max_length=100, required=False, allow_null=True, allow_blank=True)
    penalty_amount = serializers.DecimalField(
        max_digits=14,
        decimal_places=2,
        min_value=Decimal("0"),
        required=False,
        allow_null=True,
    )
    penalty_currency = serializers.CharField(
        max_length=3, required=False, allow_null=True
    )

    @staticmethod
    def _validate_penalty_fields(attrs):
        rule_type = attrs.get("rule_type")
        amount = attrs.get("penalty_amount")
        currency = attrs.get("penalty_currency")
        if currency is not None and amount is None:
            raise serializers.ValidationError({
                "penalty_currency": "Penalty currency requires a penalty amount."
            })
        if rule_type is not None and rule_type != "penalty" and (
            amount is not None or currency is not None
        ):
            raise serializers.ValidationError({
                "penalty_amount": "Penalty fields are only valid for penalty rules."
            })
        if currency is not None and re.fullmatch(r"[A-Z]{3}", currency) is None:
            raise serializers.ValidationError({
                "penalty_currency": "Use an uppercase three-letter currency code."
            })

    def validate(self, attrs):
        self._validate_penalty_fields(attrs)
        scope_type = attrs["scope_type"]
        component_id = attrs.get("spatial_component_id")
        if scope_type == "component" and component_id is None:
            raise serializers.ValidationError({
                "spatial_component_id": "A component ID is required for component scope."
            })
        if scope_type == "entire_mpa" and component_id is not None:
            raise serializers.ValidationError({
                "spatial_component_id": "Entire MPA rules cannot include a component ID."
            })
        return attrs


class OrdinanceRuleUpdateSerializer(OrdinanceRuleWriteSerializer):
    rule_type = serializers.ChoiceField(choices=OrdinanceRuleType.choices, required=False)
    rule_label = serializers.CharField(
        required=False, allow_null=True, allow_blank=True, trim_whitespace=True
    )
    description = serializers.CharField(trim_whitespace=True, required=False)
    scope_type = serializers.ChoiceField(
        choices=(("entire_mpa", "Entire MPA"), ("component", "Component")),
        required=False,
    )

    def validate(self, attrs):
        self._validate_penalty_fields(attrs)
        if not attrs:
            raise serializers.ValidationError("Provide at least one rule field to update.")
        if attrs.get("scope_type") == "component" and attrs.get("spatial_component_id") is None:
            raise serializers.ValidationError({
                "spatial_component_id": "A component ID is required for component scope."
            })
        if attrs.get("scope_type") == "entire_mpa" and attrs.get("spatial_component_id") is not None:
            raise serializers.ValidationError({
                "spatial_component_id": "Entire MPA rules cannot include a component ID."
            })
        if "spatial_component_id" in attrs and "scope_type" not in attrs:
            raise serializers.ValidationError({
                "scope_type": "Provide scope_type when changing the component scope."
            })
        return attrs


class OrdinanceRelationshipWriteSerializer(StrictMetadataSerializer):
    target_ordinance_id = serializers.UUIDField()
    relationship_type = serializers.ChoiceField(choices=OrdinanceRelationshipType.choices)
    effective_date = serializers.DateField(required=False, allow_null=True)
    note = serializers.CharField(required=False, allow_null=True, allow_blank=True)


class OrdinanceRelationshipUpdateSerializer(OrdinanceRelationshipWriteSerializer):
    target_ordinance_id = serializers.UUIDField(required=False)
    relationship_type = serializers.ChoiceField(
        choices=OrdinanceRelationshipType.choices, required=False
    )

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError("Provide at least one relationship field to update.")
        return attrs


class OrdinanceRetirementSerializer(StrictMetadataSerializer):
    reason = serializers.CharField(max_length=4000, trim_whitespace=True)


class LifecycleReasonRequiredSerializer(StrictMetadataSerializer):
    """Direct Admin archive / retire (Phase 2E-H): a non-blank reason is required."""

    reason = serializers.CharField(max_length=4000, trim_whitespace=True)


class LifecycleReasonOptionalSerializer(StrictMetadataSerializer):
    """Direct Admin reactivation: the reason is optional."""

    reason = serializers.CharField(
        max_length=4000, trim_whitespace=True, required=False, allow_blank=True, allow_null=True
    )


class OrdinanceMpaLinkSerializer(serializers.Serializer):
    mpa = MpaReferenceSerializer()
    relationship_scope = serializers.CharField()
    is_primary = serializers.BooleanField()


class OrdinanceDetailSerializer(OrdinanceListSerializer):
    summary = serializers.CharField(allow_null=True)
    source_reference = serializers.CharField(allow_null=True)
    retired_at = serializers.DateTimeField(allow_null=True)
    retirement_reason = serializers.CharField(allow_null=True)
    created_at = serializers.DateTimeField()
    updated_at = serializers.DateTimeField()
    linked_mpas = serializers.SerializerMethodField()
    date_roles = serializers.SerializerMethodField()
    relationship_summary = serializers.SerializerMethodField()
    legal_resolution = serializers.SerializerMethodField()
    mpa_legal_standing = serializers.SerializerMethodField()

    def get_legal_effect(self, instance):
        # Detail adds the individual relationships behind the effect.
        return _ordinance_legal_effect(self, instance)

    def get_mpa_legal_standing(self, instance):
        """Each linked MPA's standing (from the existing resolver output) with the context needed to read it."""
        from apps.domain.models import Ordinance

        resolution = self.context.get("legal_resolution") or {}
        links = getattr(instance, "api_mpa_links", [])
        current_ids = {
            str(item["current_ordinance_id"])
            for item in resolution.values()
            if item.get("current_ordinance_id") is not None
            and str(item["current_ordinance_id"]) != str(instance.ordinance_id)
        }
        current = {
            str(row.ordinance_id): {
                "ordinance_id": str(row.ordinance_id),
                "ordinance_number": row.ordinance_number,
                "title": row.title,
            }
            for row in Ordinance.objects.filter(pk__in=current_ids)
        } if current_ids else {}
        rows = []
        for link in links:
            item = resolution.get(str(link.mpa_id))
            if item is None:
                continue
            current_id = item.get("current_ordinance_id")
            rows.append({
                "mpa_id": str(link.mpa_id),
                "mpa_name": link.mpa.name,
                "relationship_scope": link.relationship_scope,
                "is_primary": link.is_primary,
                "state": item["state"],
                "is_current_ordinance": current_id is not None and str(current_id) == str(instance.ordinance_id),
                "current_ordinance": (
                    {
                        "ordinance_id": str(instance.ordinance_id),
                        "ordinance_number": instance.ordinance_number,
                        "title": instance.title,
                    }
                    if current_id is not None and str(current_id) == str(instance.ordinance_id)
                    else current.get(str(current_id)) if current_id is not None else None
                ),
                "ambiguity_reason": item.get("ambiguity_reason"),
                "scheduled_count": len(item.get("scheduled_relationships") or []),
            })
        return rows

    def get_linked_mpas(self, instance):
        links = getattr(instance, "api_mpa_links", [])
        return OrdinanceMpaLinkSerializer(links, many=True).data

    def get_date_roles(self, instance):
        dates = getattr(instance, "api_date_roles", None)
        if dates is None:
            dates = instance.dates.all().order_by("date_role", "date_value")
        return [
            {"date_role": item.date_role, "date_value": item.date_value}
            for item in dates
        ]

    def get_relationship_summary(self, instance):
        return {
            "incoming": getattr(instance, "incoming_relationship_count", 0),
            "outgoing": getattr(instance, "outgoing_relationship_count", 0),
        }

    def get_legal_resolution(self, instance):
        return self.context.get("legal_resolution", {})


class OrdinanceRelationshipSerializer(serializers.Serializer):
    relationship_id = serializers.UUIDField()
    direction = serializers.SerializerMethodField()
    relationship_type = serializers.CharField()
    source_ordinance = OrdinanceReferenceSerializer()
    target_ordinance = OrdinanceReferenceSerializer()
    effective_date = serializers.DateField(allow_null=True)
    note = serializers.CharField(allow_null=True)

    def get_direction(self, instance):
        if str(instance.source_ordinance_id) == str(self.context["ordinance_id"]):
            return "outgoing"
        return "incoming"


class OrdinanceRuleSerializer(serializers.Serializer):
    rule_id = serializers.UUIDField()
    rule_type = serializers.CharField()
    rule_label = serializers.CharField(allow_null=True)
    description = serializers.CharField()
    scope_type = serializers.SerializerMethodField()
    scope = serializers.CharField(allow_null=True)
    spatial_component_id = serializers.UUIDField(allow_null=True)
    component = serializers.SerializerMethodField()
    icon_key = serializers.CharField(allow_null=True)
    penalty_amount = serializers.DecimalField(
        max_digits=14, decimal_places=2, allow_null=True
    )
    penalty_currency = serializers.CharField(allow_null=True)
    section_reference = serializers.SerializerMethodField()

    def get_scope_type(self, instance):
        return "entire_mpa" if instance.spatial_component_id is None else "component"

    def get_component(self, instance):
        component = instance.spatial_component
        if component is None:
            return None
        return {
            "component_id": component.spatial_component_id,
            "name": component.name,
            "status": component.status,
        }

    def get_section_reference(self, instance):
        if instance.section is None:
            return None
        return {
            "section_id": instance.section.section_id,
            "section_label": instance.section.section_label,
        }
