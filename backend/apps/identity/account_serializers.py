from rest_framework import serializers

from apps.domain.models import User

from .password_policy import password_problems
from .services import get_email_verification_details


def reject_weak_password(password):
    """A NEW password must meet the policy. Raised as `detail` (shown by the frontend) and BEFORE any Protected Authority
    code is verified, so a weak password never spends a one-time authenticator code."""
    problems = password_problems(password)
    if problems:
        raise serializers.ValidationError({"detail": " ".join(problems)})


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

    def validate(self, attrs):
        reject_weak_password(attrs["new_password"])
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


class AuthorityCredentialsMixin(serializers.Serializer):
    """Optional Protected Authority credentials for Admin-to-Admin operations (checked by the view)."""

    authority_password = serializers.CharField(
        max_length=1024, trim_whitespace=False, write_only=True, required=False, allow_blank=True,
    )
    authority_code = serializers.CharField(
        max_length=16, trim_whitespace=True, write_only=True, required=False, allow_blank=True,
    )


class ManagedUserCreateSerializer(AuthorityCredentialsMixin, StrictSerializer):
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

    def validate(self, attrs):
        attrs = super().validate(attrs)
        reject_weak_password(attrs["initial_password"])
        return attrs

    def validate_email(self, value):
        return value.strip().lower()


class ManagedUserUpdateSerializer(AuthorityCredentialsMixin, StrictSerializer):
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
    # Protected Authority (Admin targets only): verified together with current_password.
    authority_code = serializers.CharField(
        max_length=16, trim_whitespace=True, write_only=True, required=False, allow_blank=True,
    )


class AdminPasswordResetSerializer(AuthorityCredentialsMixin, StrictSerializer):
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
    # Admin targets need Protected Authority credentials (authority_password + authority_code), sent in this
    # body. The former recovery_key / current_password fields are no longer accepted on this route.

    def validate(self, attrs):
        reject_weak_password(attrs["temporary_password"])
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
    # Protected Authority: the actor's current_password (above) is verified together with this code.
    authority_code = serializers.CharField(
        max_length=16, trim_whitespace=True, write_only=True, required=False, allow_blank=True,
    )

    def validate_confirm_target(self, value):
        if not value:
            raise serializers.ValidationError(
                "Explicitly confirm the target Admin account."
            )
        return value


class AuthorityEnrollmentChallengeSerializer(StrictSerializer):
    current_password = serializers.CharField(max_length=1024, trim_whitespace=False, write_only=True)


class AuthorityEnrollmentBeginSerializer(StrictSerializer):
    current_password = serializers.CharField(max_length=1024, trim_whitespace=False, write_only=True)
    challenge_id = serializers.UUIDField()
    email_code = serializers.CharField(max_length=16, trim_whitespace=True, write_only=True)


class AuthorityEnrollmentConfirmSerializer(StrictSerializer):
    current_password = serializers.CharField(max_length=1024, trim_whitespace=False, write_only=True)
    authenticator_code = serializers.CharField(max_length=16, trim_whitespace=True, write_only=True)


class AuthorityNominationCreateSerializer(AuthorityCredentialsMixin, StrictSerializer):
    nominee_user_id = serializers.UUIDField()
    note = serializers.CharField(max_length=500, required=False, allow_blank=True, trim_whitespace=True)


class AuthorityNominationHolderActionSerializer(AuthorityCredentialsMixin, StrictSerializer):
    """cosign / cancel: the acting holder's authority credentials only."""


class AuthorityNominationNomineeActionSerializer(StrictSerializer):
    """accept / decline: the signed-in nominee's current password."""

    current_password = serializers.CharField(max_length=1024, trim_whitespace=False, write_only=True)


class AuthorityStepDownSerializer(AuthorityCredentialsMixin, StrictSerializer):
    """The holder's own voluntary step-down: authority credentials plus an explicit confirmation."""

    confirm = serializers.BooleanField()

    def validate_confirm(self, value):
        if value is not True:
            raise serializers.ValidationError("Explicitly confirm that you are relinquishing your authority.")
        return value


class AuthorityRevocationCreateSerializer(AuthorityCredentialsMixin, StrictSerializer):
    target_user_id = serializers.UUIDField()
    note = serializers.CharField(max_length=500, required=False, allow_blank=True, trim_whitespace=True)
