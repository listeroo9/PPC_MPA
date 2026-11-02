from collections.abc import Mapping
import math

from rest_framework import serializers

from apps.domain.models import FieldIncident, Mpa
from apps.domain.models.enums import (
    IncidentLocationCertainty,
    IncidentOperationalStatus,
    IncidentPriority,
    IncidentReportSource,
    IncidentReviewStatus,
    IncidentSeverity,
)


class StrictIncidentSerializer(serializers.Serializer):
    def to_internal_value(self, data):
        if isinstance(data, Mapping):
            unknown_fields = sorted(set(data) - set(self.fields))
            if unknown_fields:
                raise serializers.ValidationError(
                    {"unsupported_fields": unknown_fields}
                )
        return super().to_internal_value(data)


class IncidentWriteFields(StrictIncidentSerializer):
    mpa_id = serializers.UUIDField(required=False, allow_null=True)
    violation_type = serializers.CharField(
        required=False, allow_null=True, allow_blank=True, max_length=150
    )
    severity = serializers.ChoiceField(
        required=False, allow_null=True, choices=IncidentSeverity.choices
    )
    priority = serializers.ChoiceField(
        required=False, allow_null=True, choices=IncidentPriority.choices
    )
    suspects = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    evidence_description = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    location_description = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    raw_location_text = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    latitude = serializers.FloatField(required=False, allow_null=True)
    longitude = serializers.FloatField(required=False, allow_null=True)
    notes = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    occurred_at = serializers.DateTimeField(required=False, allow_null=True)
    report_source = serializers.ChoiceField(
        required=False, allow_null=True, choices=IncidentReportSource.choices
    )
    source_description = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    location_certainty = serializers.ChoiceField(
        required=False,
        allow_null=True,
        choices=IncidentLocationCertainty.choices,
    )
    incident_narrative = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    immediate_action = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    immediate_response_required = serializers.BooleanField(required=False)

    def validate_mpa_id(self, value):
        if value is not None and not Mpa.objects.filter(
            mpa_id=value,
            deleted_at__isnull=True,
            status="active",
        ).exists():
            raise serializers.ValidationError("Select an active MPA.")
        return value

    def validate(self, attrs):
        has_latitude = "latitude" in attrs
        has_longitude = "longitude" in attrs
        if has_latitude != has_longitude:
            raise serializers.ValidationError(
                {"location": "Provide both latitude and longitude, or neither."}
            )
        latitude = attrs.get("latitude")
        longitude = attrs.get("longitude")
        if (
            latitude is not None
            and longitude is not None
            and (not math.isfinite(latitude) or not math.isfinite(longitude))
        ):
            raise serializers.ValidationError(
                {"location": "Coordinates must be finite numbers."}
            )
        if has_latitude and (
            (latitude is None) != (longitude is None)
        ):
            raise serializers.ValidationError(
                {"location": "Provide both latitude and longitude, or neither."}
            )
        if latitude is not None and not -90 <= latitude <= 90:
            raise serializers.ValidationError(
                {"latitude": "Latitude must be between -90 and 90."}
            )
        if longitude is not None and not -180 <= longitude <= 180:
            raise serializers.ValidationError(
                {"longitude": "Longitude must be between -180 and 180."}
            )
        return attrs


class IncidentCreateSerializer(IncidentWriteFields):
    pass


class IncidentUpdateSerializer(IncidentWriteFields):
    def validate(self, attrs):
        attrs = super().validate(attrs)
        if not attrs:
            raise serializers.ValidationError("Provide at least one incident field.")
        return attrs


class EmptyIncidentCommandSerializer(StrictIncidentSerializer):
    pass


class IncidentReturnSerializer(StrictIncidentSerializer):
    feedback = serializers.CharField(
        trim_whitespace=True, allow_blank=False, max_length=4000
    )


class IncidentStatusSerializer(StrictIncidentSerializer):
    status = serializers.ChoiceField(choices=IncidentOperationalStatus.choices)


class IncidentAnalysisReadSerializer(serializers.Serializer):
    summary = serializers.CharField(allow_null=True)
    recommended_action = serializers.CharField(allow_null=True)
    suggested_severity = serializers.CharField(allow_null=True)
    priority_level = serializers.CharField(allow_null=True)
    detected_risk_factors = serializers.JSONField(allow_null=True)


class IncidentReadSerializer(serializers.ModelSerializer):
    mpa_id = serializers.UUIDField(allow_null=True)
    mpa_name = serializers.CharField(source="mpa.name", allow_null=True)
    reported_by_id = serializers.UUIDField(source="reported_by.user_id")
    reported_by_name = serializers.CharField(source="reported_by.display_name")
    reviewed_by_id = serializers.UUIDField(
        source="reviewed_by.user_id", allow_null=True
    )
    reviewed_by_name = serializers.CharField(
        source="reviewed_by.display_name", allow_null=True
    )
    latitude = serializers.SerializerMethodField()
    longitude = serializers.SerializerMethodField()
    analysis = IncidentAnalysisReadSerializer(read_only=True, allow_null=True)

    class Meta:
        model = FieldIncident
        fields = (
            "incident_id",
            "mpa_id",
            "mpa_name",
            "reported_by_id",
            "reported_by_name",
            "violation_type",
            "severity",
            "priority",
            "status",
            "review_status",
            "reviewed_by_id",
            "reviewed_by_name",
            "reviewed_at",
            "review_feedback",
            "suspects",
            "evidence_description",
            "location_description",
            "raw_location_text",
            "latitude",
            "longitude",
            "notes",
            "occurred_at",
            "report_source",
            "source_description",
            "location_certainty",
            "incident_narrative",
            "immediate_action",
            "immediate_response_required",
            "reported_at",
            "created_at",
            "updated_at",
            "analysis",
        )

    def get_latitude(self, instance):
        return instance.location.y if instance.location else None

    def get_longitude(self, instance):
        return instance.location.x if instance.location else None


class PublicIncidentReadSerializer(serializers.ModelSerializer):
    mpa_id = serializers.UUIDField()
    mpa_name = serializers.CharField(source="mpa.name")
    occurred_on = serializers.SerializerMethodField()
    reported_on = serializers.SerializerMethodField()
    general_location = serializers.SerializerMethodField()

    class Meta:
        model = FieldIncident
        fields = (
            "incident_id",
            "mpa_id",
            "mpa_name",
            "violation_type",
            "severity",
            "status",
            "occurred_on",
            "reported_on",
            "general_location",
        )

    def get_occurred_on(self, instance):
        return instance.occurred_at.date() if instance.occurred_at else None

    def get_reported_on(self, instance):
        return instance.reported_at.date()

    def get_general_location(self, instance):
        return f"General area within {instance.mpa.name}"
