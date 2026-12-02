import json

from rest_framework import serializers
from rest_framework.exceptions import APIException

from apps.domain.models.enums import ApprovalAction, ApprovalRequestType
from apps.domain.services.spatial import calculate_geometry_area_hectares


class ApprovalSubmissionSerializer(serializers.Serializer):
    request_type = serializers.ChoiceField(choices=ApprovalRequestType.choices)
    action = serializers.ChoiceField(choices=ApprovalAction.choices)
    target_mpa_id = serializers.UUIDField(required=False)
    target_spatial_component_id = serializers.UUIDField(required=False)
    target_boundary_version_id = serializers.UUIDField(required=False)
    target_ordinance_id = serializers.UUIDField(required=False)
    proposed_payload = serializers.JSONField(required=False, default=dict)
    reason = serializers.CharField(required=False, allow_blank=True, max_length=4000)

    def to_internal_value(self, data):
        if hasattr(data, "keys"):
            unknown = set(data.keys()) - set(self.fields)
            if unknown:
                raise serializers.ValidationError(
                    {"unknown_fields": sorted(unknown)}
                )
        return super().to_internal_value(data)


class PublicVisibilityAcknowledgementSerializer(serializers.Serializer):
    """Names the MPA the Admin accepts will leave the public map."""

    mpa_id = serializers.UUIDField()

    def to_internal_value(self, data):
        if hasattr(data, "keys"):
            unknown = set(data.keys()) - set(self.fields)
            if unknown:
                raise serializers.ValidationError(
                    {"unknown_fields": sorted(unknown)}
                )
        return super().to_internal_value(data)


class ApprovalDecisionSerializer(serializers.Serializer):
    decision_note = serializers.CharField(
        required=False, allow_blank=True, max_length=4000
    )
    verification_note = serializers.CharField(
        required=False, allow_blank=True, max_length=4000
    )
    source_checked = serializers.BooleanField(required=False)
    public_visibility_acknowledgement = PublicVisibilityAcknowledgementSerializer(
        required=False
    )
    # UX-11B: the reviewer's own confirmation of the CURRENT legal-standing impact of an ordinance correction (the Staff
    # acknowledgement stored with the proposal never stands in for it).
    legal_impact_confirmation = serializers.CharField(
        required=False, max_length=64, trim_whitespace=True
    )

    def to_internal_value(self, data):
        if hasattr(data, "keys"):
            unknown = set(data.keys()) - set(self.fields)
            if unknown:
                raise serializers.ValidationError(
                    {"unknown_fields": sorted(unknown)}
                )
        return super().to_internal_value(data)


class ApprovalRejectionSerializer(serializers.Serializer):
    reason = serializers.CharField(allow_blank=False, max_length=4000)

    def validate_reason(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("A rejection reason is required.")
        return value

    def to_internal_value(self, data):
        if hasattr(data, "keys"):
            unknown = set(data.keys()) - set(self.fields)
            if unknown:
                raise serializers.ValidationError(
                    {"unknown_fields": sorted(unknown)}
                )
        return super().to_internal_value(data)


# What a requester (Staff) may see of a stored snapshot. Source-document rows keep only descriptive fields: the storage key, checksum and
# uploader are internal and are never returned to a Staff member, whatever the snapshot recorded.
STAFF_SOURCE_DOCUMENT_FIELDS = frozenset({
    "source_document_id", "ordinance_id", "file_name", "document_type", "page_count", "verification_status",
})
INTERNAL_SNAPSHOT_KEYS = frozenset({"storage_key", "checksum", "uploaded_by", "uploaded_by_id"})


def redact_snapshot_for_requester(value):
    """Return a copy of a stored snapshot without internal storage details (used for non-Admin viewers)."""
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            if key in INTERNAL_SNAPSHOT_KEYS:
                continue
            if key == "source_documents" and isinstance(item, list):
                result[key] = [
                    {k: v for k, v in row.items() if k in STAFF_SOURCE_DOCUMENT_FIELDS}
                    if isinstance(row, dict) else row
                    for row in item
                ]
            else:
                result[key] = redact_snapshot_for_requester(item)
        return result
    if isinstance(value, list):
        return [redact_snapshot_for_requester(item) for item in value]
    return value


class ApprovalRequestSerializer(serializers.Serializer):
    approval_request_id = serializers.UUIDField()
    request_type = serializers.CharField()
    action = serializers.CharField()
    status = serializers.CharField()
    requester_id = serializers.UUIDField()
    requester_name = serializers.CharField(source="requester.display_name")
    reviewer_id = serializers.UUIDField(allow_null=True)
    reviewer_name = serializers.SerializerMethodField()
    target_mpa_id = serializers.UUIDField(allow_null=True)
    target_mpa_name = serializers.SerializerMethodField()
    target_spatial_component_id = serializers.UUIDField(allow_null=True)
    target_component_name = serializers.SerializerMethodField()
    target_boundary_version_id = serializers.UUIDField(allow_null=True)
    target_boundary = serializers.SerializerMethodField()
    target_ordinance_id = serializers.UUIDField(allow_null=True)
    target_ordinance_number = serializers.SerializerMethodField()
    proposal_label = serializers.SerializerMethodField()
    result_mpa_id = serializers.UUIDField(allow_null=True)
    result_spatial_component_id = serializers.UUIDField(allow_null=True)
    result_boundary_version_id = serializers.UUIDField(allow_null=True)
    result_ordinance_id = serializers.UUIDField(allow_null=True)
    reason = serializers.CharField(allow_null=True)
    rejection_reason = serializers.CharField(allow_null=True)
    decision_note = serializers.CharField(allow_null=True)
    submitted_at = serializers.DateTimeField()
    reviewed_at = serializers.DateTimeField(allow_null=True)
    proposed_payload = serializers.JSONField(read_only=True)
    previous_snapshot = serializers.JSONField(read_only=True, allow_null=True)
    approved_snapshot = serializers.JSONField(read_only=True, allow_null=True)

    def get_reviewer_name(self, instance):
        return instance.reviewer.display_name if instance.reviewer else None

    def get_target_ordinance_number(self, instance):
        ordinance = getattr(instance, "target_ordinance", None)
        return ordinance.ordinance_number if ordinance else None

    def get_proposal_label(self, instance):
        # Create proposals have no target to name; their operations label them
        # from the stored payload (no extra queries).
        from apps.domain.services.approvals.proposals import get_proposal_operation

        operation = get_proposal_operation(
            getattr(instance, "request_type", None), getattr(instance, "action", None)
        )
        if operation is None or operation.describe is None:
            return None
        return operation.describe(instance)

    def get_target_mpa_name(self, instance):
        if instance.target_mpa:
            return instance.target_mpa.name
        if instance.target_spatial_component:
            return instance.target_spatial_component.mpa.name
        if instance.target_boundary_version:
            return instance.target_boundary_version.spatial_component.mpa.name
        return None

    def get_target_component_name(self, instance):
        if instance.target_spatial_component:
            return instance.target_spatial_component.name
        if instance.target_boundary_version:
            return instance.target_boundary_version.spatial_component.name
        return None

    def get_target_boundary(self, instance):
        boundary = instance.target_boundary_version
        if boundary is None:
            return None
        result = {
            "status": boundary.status,
            "verification_status": boundary.verification_status,
            "effective_date": (
                boundary.effective_date.isoformat()
                if boundary.effective_date
                else None
            ),
            "declared_area_ha": (
                str(boundary.declared_area_ha)
                if boundary.declared_area_ha is not None
                else None
            ),
        }
        if self.context.get("include_geometry") and boundary.geometry:
            if boundary.geometry.srid != 4326:
                raise APIException(
                    "Boundary geometry is not stored in SRID 4326."
                )
            result["geometry"] = json.loads(boundary.geometry.geojson)
        if self.context.get("include_geometry"):
            result["coordinate_source"] = boundary.coordinate_source
            result["calculated_area_ha"] = (
                calculate_geometry_area_hectares(boundary.geometry)
                if boundary.geometry is not None and boundary.geometry.valid
                else None
            )
        return result

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if self.context.get("redact_internal"):
            for key in ("previous_snapshot", "approved_snapshot"):
                if key in data:
                    data[key] = redact_snapshot_for_requester(data[key])
        return data

    def get_fields(self):
        fields = super().get_fields()
        if not self.context.get("include_geometry"):
            fields.pop("proposed_payload", None)
            fields.pop("previous_snapshot", None)
            fields.pop("approved_snapshot", None)
        return fields
