from rest_framework import serializers

from apps.domain.models import Notification


class NotificationReadSerializer(serializers.ModelSerializer):
    id = serializers.UUIDField(source="notification_id", read_only=True)
    userId = serializers.UUIDField(source="recipient_user_id", read_only=True)
    type = serializers.CharField(source="notification_type", read_only=True)
    rejectionReason = serializers.CharField(source="rejection_reason", read_only=True)
    createdAt = serializers.DateTimeField(source="created_at", read_only=True)
    readAt = serializers.DateTimeField(source="read_at", read_only=True)
    requestId = serializers.UUIDField(source="request_id", read_only=True, allow_null=True)
    mpaId = serializers.UUIDField(source="mpa_id", read_only=True, allow_null=True)
    ordinanceId = serializers.UUIDField(source="ordinance_id", read_only=True, allow_null=True)
    spatialComponentId = serializers.UUIDField(
        source="spatial_component_id", read_only=True, allow_null=True
    )
    boundaryVersionId = serializers.UUIDField(
        source="boundary_version_id", read_only=True, allow_null=True
    )
    mpaName = serializers.CharField(source="mpa.name", read_only=True, allow_null=True)
    ordinanceNumber = serializers.CharField(
        source="ordinance.ordinance_number", read_only=True, allow_null=True
    )
    entityId = serializers.SerializerMethodField()
    read = serializers.BooleanField(source="is_read", read_only=True)

    class Meta:
        model = Notification
        fields = (
            "id",
            "userId",
            "type",
            "title",
            "message",
            "rejectionReason",
            "read",
            "createdAt",
            "readAt",
            "requestId",
            "mpaId",
            "mpaName",
            "ordinanceId",
            "ordinanceNumber",
            "spatialComponentId",
            "boundaryVersionId",
            "entityId",
        )

    def get_entityId(self, notification):
        key = notification.deduplication_key or ""
        if key.startswith(("meat_assessment_", "field_incident_", "research_access_request_")):
            parts = key.split(":", 2)
            if len(parts) == 3:
                return parts[1]
        return None
