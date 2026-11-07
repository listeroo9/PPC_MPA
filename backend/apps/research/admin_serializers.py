"""Admin credential-management serializers.

Read serializers list every field explicitly: token_hash is never serialized,
and the plaintext credential only appears in the one-time issue/rotate payload.
"""

from django.utils import timezone
from rest_framework import serializers

from apps.api.serializers import StrictMetadataSerializer

from .scopes import ALLOWED_RESEARCH_SCOPES


def effective_research_client_status(client, *, now=None):
    """Display state without mutating the database: revoked > expired > active."""
    if client.status == "revoked":
        return "revoked"
    now = now or timezone.now()
    if client.expires_at is not None and client.expires_at <= now:
        return "expired"
    return "active"


class _UserReferenceSerializer(serializers.Serializer):
    id = serializers.UUIDField(source="user_id")
    display_name = serializers.CharField()


class ResearchClientReadSerializer(serializers.Serializer):
    id = serializers.UUIDField(source="research_client_id")
    name = serializers.CharField()
    organization = serializers.CharField()
    contact_email = serializers.CharField()
    purpose = serializers.CharField()
    status = serializers.CharField()
    effective_status = serializers.SerializerMethodField()
    token_prefix = serializers.CharField()
    scopes = serializers.ListField(child=serializers.CharField())
    created_at = serializers.DateTimeField()
    created_by = _UserReferenceSerializer()
    expires_at = serializers.DateTimeField(allow_null=True)
    last_used_at = serializers.DateTimeField(allow_null=True)
    revoked_at = serializers.DateTimeField(allow_null=True)
    revoked_by = _UserReferenceSerializer(allow_null=True)
    revocation_reason = serializers.CharField(allow_null=True)
    rotated_from_client_id = serializers.UUIDField(allow_null=True)
    rotated_to_client_id = serializers.SerializerMethodField()

    def get_effective_status(self, client):
        return effective_research_client_status(client, now=self.context.get("now"))

    def get_rotated_to_client_id(self, client):
        successors = getattr(client, "prefetched_successor_ids", None)
        if successors is None:
            successors = list(client.rotated_successors.values_list("research_client_id", flat=True)[:1])
        return str(successors[0]) if successors else None


class ResearchClientCreateSerializer(StrictMetadataSerializer):
    name = serializers.CharField(max_length=200, trim_whitespace=True)
    organization = serializers.CharField(max_length=255, trim_whitespace=True)
    contact_email = serializers.EmailField(max_length=320)
    purpose = serializers.CharField(max_length=4000, trim_whitespace=True)
    scopes = serializers.ListField(
        child=serializers.ChoiceField(choices=sorted(ALLOWED_RESEARCH_SCOPES)),
        allow_empty=False,
        max_length=len(ALLOWED_RESEARCH_SCOPES),
    )
    expires_at = serializers.DateTimeField(required=False, allow_null=True)

    def validate_expires_at(self, value):
        if value is not None and value <= timezone.now():
            raise serializers.ValidationError("Expiration must be in the future.")
        return value


class ResearchClientRevokeSerializer(StrictMetadataSerializer):
    reason = serializers.CharField(max_length=1000, trim_whitespace=True)


class ResearchClientRotateSerializer(StrictMetadataSerializer):
    """Rotation takes no input: metadata, scopes and expiry carry over."""


class ResearchAccessLogReadSerializer(serializers.Serializer):
    id = serializers.UUIDField(source="access_log_id")
    requested_at = serializers.DateTimeField()
    method = serializers.CharField()
    path = serializers.CharField()
    status_code = serializers.IntegerField()
    scope = serializers.CharField(allow_null=True)
    result_count = serializers.IntegerField(allow_null=True)
    ip_address = serializers.CharField(allow_null=True)
    user_agent = serializers.CharField(allow_null=True)
