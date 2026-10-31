import json
from collections.abc import Mapping

from rest_framework import serializers
from rest_framework.exceptions import APIException

from apps.domain.models.enums import (
    EcosystemRecordKind,
    OrdinanceLegalStatus,
    OrdinanceRelationshipType,
    OrdinanceRuleType,
)
from apps.domain.services.ecosystems import SUPPORTED_ECOSYSTEM_TYPES


class MpaListSerializer(serializers.Serializer):
    id = serializers.UUIDField(source="mpa_id")
    name = serializers.CharField()
    mpa_type = serializers.CharField()
    barangay = serializers.CharField(allow_null=True)
    status = serializers.CharField()
    date_established = serializers.DateField(allow_null=True)
    archived = serializers.SerializerMethodField()
    archived_at = serializers.DateTimeField(allow_null=True)
    component_count = serializers.IntegerField()

    def get_archived(self, instance):
        return instance.status == "archived" or instance.archived_at is not None


class MpaDetailSerializer(MpaListSerializer):
    location_description = serializers.CharField(allow_null=True)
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
    created_at = serializers.DateTimeField()
    updated_at = serializers.DateTimeField()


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
    mpa_type = serializers.CharField(max_length=64, trim_whitespace=True)
    barangay = serializers.CharField(
        max_length=255, required=False, allow_null=True, allow_blank=True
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
    reviewer_id = serializers.SerializerMethodField()
    reviewer_name = serializers.SerializerMethodField()
    reviewed_at = serializers.DateTimeField(source="verified_at", allow_null=True)
    verification_note = serializers.CharField(allow_null=True)
    source_checked = serializers.BooleanField(allow_null=True)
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
        if (
            not isinstance(value, Mapping)
            or set(value) != {"type", "coordinates"}
            or value.get("type") not in {"Polygon", "MultiPolygon"}
            or not isinstance(value.get("coordinates"), list)
        ):
            raise serializers.ValidationError(
                "Geometry must be a GeoJSON Polygon or MultiPolygon."
            )
        polygons = (
            [value["coordinates"]]
            if value["type"] == "Polygon"
            else value["coordinates"]
        )
        try:
            for polygon in polygons:
                if not isinstance(polygon, list) or not polygon:
                    raise ValueError
                for ring in polygon:
                    if not isinstance(ring, list) or len(ring) < 4:
                        raise ValueError
                    for position in ring:
                        if (
                            not isinstance(position, list)
                            or len(position) != 2
                            or any(
                                not isinstance(coordinate, (int, float))
                                or isinstance(coordinate, bool)
                                or not float("-inf") < coordinate < float("inf")
                                for coordinate in position
                            )
                            or not -180 <= position[0] <= 180
                            or not -90 <= position[1] <= 90
                        ):
                            raise ValueError
        except (TypeError, ValueError, IndexError) as exc:
            raise serializers.ValidationError(
                "Geometry coordinates must be finite longitude/latitude pairs in valid GeoJSON rings."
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


class BoundaryDraftUpdateSerializer(BoundaryDraftCreateSerializer):
    geometry = BoundaryGeometryField(required=False)

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError(
                "Provide at least one boundary draft field to update."
            )
        return attrs


class OrdinanceListSerializer(serializers.Serializer):
    ordinance_id = serializers.UUIDField()
    ordinance_number = serializers.CharField()
    title = serializers.CharField()
    issuing_body = serializers.CharField()
    legal_status = serializers.CharField()
    lifecycle_status = serializers.CharField()
    date_enacted = serializers.DateField(allow_null=True)
    effectivity_date = serializers.DateField(allow_null=True)


class OrdinanceWriteSerializer(StrictMetadataSerializer):
    ordinance_number = serializers.CharField(max_length=100, trim_whitespace=True)
    title = serializers.CharField(trim_whitespace=True)
    issuing_body = serializers.CharField(max_length=255, trim_whitespace=True)
    legal_status = serializers.ChoiceField(
        choices=OrdinanceLegalStatus.choices,
        required=False,
        default="active",
    )
    summary = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    date_enacted = serializers.DateField(required=False, allow_null=True)
    effectivity_date = serializers.DateField(required=False, allow_null=True)
    source_reference = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )


class OrdinanceUpdateSerializer(OrdinanceWriteSerializer):
    ordinance_number = serializers.CharField(
        max_length=100, trim_whitespace=True, required=False
    )
    title = serializers.CharField(trim_whitespace=True, required=False)
    issuing_body = serializers.CharField(
        max_length=255, trim_whitespace=True, required=False
    )
    legal_status = serializers.ChoiceField(
        choices=OrdinanceLegalStatus.choices,
        required=False,
    )

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError("Provide at least one ordinance field to update.")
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
    description = serializers.CharField(trim_whitespace=True)
    scope_type = serializers.ChoiceField(choices=(("entire_mpa", "Entire MPA"), ("component", "Component")))
    scope = serializers.CharField(max_length=80, required=False, allow_null=True, allow_blank=True)
    spatial_component_id = serializers.UUIDField(required=False, allow_null=True)
    section_id = serializers.UUIDField(required=False, allow_null=True)
    icon_key = serializers.CharField(max_length=100, required=False, allow_null=True, allow_blank=True)

    def validate(self, attrs):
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
    description = serializers.CharField(trim_whitespace=True, required=False)
    scope_type = serializers.ChoiceField(
        choices=(("entire_mpa", "Entire MPA"), ("component", "Component")),
        required=False,
    )

    def validate(self, attrs):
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
    relationship_summary = serializers.SerializerMethodField()
    legal_resolution = serializers.SerializerMethodField()

    def get_linked_mpas(self, instance):
        links = getattr(instance, "api_mpa_links", [])
        return OrdinanceMpaLinkSerializer(links, many=True).data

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
    description = serializers.CharField()
    scope_type = serializers.SerializerMethodField()
    scope = serializers.CharField(allow_null=True)
    spatial_component_id = serializers.UUIDField(allow_null=True)
    component = serializers.SerializerMethodField()
    icon_key = serializers.CharField(allow_null=True)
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
