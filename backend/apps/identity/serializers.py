from datetime import timedelta

from django.conf import settings
from rest_framework import serializers


class LoginSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=320, trim_whitespace=True)
    password = serializers.CharField(
        max_length=1024,
        trim_whitespace=False,
        write_only=True,
        style={"input_type": "password"},
    )


class RefreshSerializer(serializers.Serializer):
    refresh = serializers.CharField(max_length=4096, write_only=True)


class CurrentUserSerializer(serializers.Serializer):
    id = serializers.UUIDField(source="pk", read_only=True)
    email = serializers.CharField(read_only=True)
    name = serializers.CharField(source="display_name", read_only=True)
    role = serializers.CharField(source="role_label", read_only=True)
    status = serializers.CharField(read_only=True)
    mustChangePassword = serializers.BooleanField(
        source="must_change_password", read_only=True
    )


class LoginMfaChallengeSerializer(serializers.Serializer):
    challenge_id = serializers.UUIDField(read_only=True)
    purpose = serializers.CharField(read_only=True)
    expires_at = serializers.DateTimeField(read_only=True)
    resend_available_at = serializers.SerializerMethodField()
    message = serializers.CharField(read_only=True, default="MFA challenge sent.")

    def get_resend_available_at(self, challenge):
        return challenge.last_sent_at + timedelta(
            seconds=settings.MFA_RESEND_COOLDOWN_SECONDS
        )


class LoginMfaVerifySerializer(serializers.Serializer):
    challenge_id = serializers.UUIDField()
    otp = serializers.CharField(max_length=6, min_length=6)


class LoginMfaResendSerializer(serializers.Serializer):
    challenge_id = serializers.UUIDField()
