from rest_framework import serializers

from apps.domain.models import User

from .services import get_email_verification_details


class StrictSerializer(serializers.Serializer):
    def to_internal_value(self, data):
        if hasattr(data, "keys"):
            unknown = set(data.keys()) - set(self.fields)
            if unknown:
                raise serializers.ValidationError(
                    {field: "This field is not allowed." for field in sorted(unknown)}
                )
        return super().to_internal_value(data)


class MyProfileUpdateSerializer(StrictSerializer):
    display_name = serializers.CharField(
        max_length=200,
        allow_blank=False,
        trim_whitespace=True,
    )


class PasswordChangeSerializer(StrictSerializer):
    current_password = serializers.CharField(
        max_length=1024,
        trim_whitespace=False,
        write_only=True,
    )
    new_password = serializers.CharField(
        max_length=1024,
        trim_whitespace=False,
        write_only=True,
    )
    confirm_new_password = serializers.CharField(
        max_length=1024,
        trim_whitespace=False,
        write_only=True,
    )

    def validate_new_password(self, value):
        if len(value) < 8:
            raise serializers.ValidationError(
                "Password must be at least 8 characters long."
            )
        return value

    def validate(self, attrs):
        if attrs["new_password"] != attrs["confirm_new_password"]:
            raise serializers.ValidationError(
                {"confirm_new_password": "New password confirmation does not match."}
            )
        return attrs


class ManagedUserReadSerializer(serializers.ModelSerializer):
    userId = serializers.UUIDField(source="user_id", read_only=True)
    displayName = serializers.CharField(source="display_name", read_only=True)
    role = serializers.CharField(source="role.role_code", read_only=True)
    lastLoginAt = serializers.DateTimeField(
        source="last_login_at",
        read_only=True,
        allow_null=True,
    )
    createdAt = serializers.DateTimeField(source="created_at", read_only=True)
    updatedAt = serializers.DateTimeField(source="updated_at", read_only=True)
    emailVerified = serializers.SerializerMethodField()
    emailVerifiedAt = serializers.SerializerMethodField()

    def _email_verification_details(self, user):
        cache = getattr(self, "_email_verification_cache", None)
        if cache is None:
            cache = {}
            self._email_verification_cache = cache
        if user.pk not in cache:
            cache[user.pk] = get_email_verification_details(user)
        return cache[user.pk]

    def get_emailVerified(self, user):
        return self._email_verification_details(user)[0]

    def get_emailVerifiedAt(self, user):
        return self._email_verification_details(user)[1]

    class Meta:
        model = User
        fields = (
            "userId",
            "email",
            "emailVerified",
            "emailVerifiedAt",
            "displayName",
            "role",
            "status",
            "lastLoginAt",
            "createdAt",
            "updatedAt",
        )


class ManagedUserCreateSerializer(StrictSerializer):
    display_name = serializers.CharField(
        max_length=200,
        allow_blank=False,
        trim_whitespace=True,
    )
    email = serializers.EmailField(max_length=320, trim_whitespace=True)
    role = serializers.ChoiceField(choices=(("admin", "Admin"), ("staff", "Staff")))
    initial_password = serializers.CharField(
        max_length=1024,
        trim_whitespace=False,
        write_only=True,
    )
    status = serializers.ChoiceField(
        choices=(("active", "Active"), ("inactive", "Inactive"), ("suspended", "Suspended")),
        required=False,
        default="active",
    )

    def validate_initial_password(self, value):
        if len(value) < 8:
            raise serializers.ValidationError(
                "Password must be at least 8 characters long."
            )
        return value

    def validate_email(self, value):
        return value.strip().lower()


class ManagedUserUpdateSerializer(StrictSerializer):
    display_name = serializers.CharField(
        max_length=200,
        allow_blank=False,
        trim_whitespace=True,
        required=False,
    )
    email = serializers.EmailField(max_length=320, trim_whitespace=True, required=False)
    role = serializers.ChoiceField(
        choices=(("admin", "Admin"), ("staff", "Staff")),
        required=False,
    )
    status = serializers.ChoiceField(
        choices=(("active", "Active"), ("inactive", "Inactive"), ("suspended", "Suspended")),
        required=False,
    )

    def validate_email(self, value):
        return value.strip().lower()


class ManagedUserDeleteSerializer(StrictSerializer):
    current_password = serializers.CharField(
        max_length=1024,
        trim_whitespace=False,
        write_only=True,
    )


class AdminPasswordResetSerializer(StrictSerializer):
    temporary_password = serializers.CharField(
        max_length=1024,
        trim_whitespace=False,
        write_only=True,
    )
    confirm_temporary_password = serializers.CharField(
        max_length=1024,
        trim_whitespace=False,
        write_only=True,
    )
    current_password = serializers.CharField(
        max_length=1024,
        trim_whitespace=False,
        write_only=True,
        required=False,
        allow_blank=True,
    )
    recovery_key = serializers.CharField(
        max_length=1024,
        trim_whitespace=False,
        write_only=True,
        required=False,
        allow_blank=True,
    )

    def validate_temporary_password(self, value):
        if len(value) < 8:
            raise serializers.ValidationError(
                "Password must be at least 8 characters long."
            )
        return value

    def validate(self, attrs):
        if attrs["temporary_password"] != attrs["confirm_temporary_password"]:
            raise serializers.ValidationError(
                {"confirm_temporary_password": "Password confirmation does not match."}
            )
        return attrs


class EmergencyAdminRecoverySerializer(StrictSerializer):
    current_password = serializers.CharField(
        max_length=1024,
        trim_whitespace=False,
        write_only=True,
    )
    recovery_key = serializers.CharField(
        max_length=1024,
        trim_whitespace=False,
        write_only=True,
    )
    confirm_target = serializers.BooleanField()

    def validate_confirm_target(self, value):
        if not value:
            raise serializers.ValidationError(
                "Explicitly confirm the target Admin account."
            )
        return value
