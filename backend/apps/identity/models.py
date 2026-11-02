import uuid

from django.db import models


class RefreshTokenSession(models.Model):
    jti = models.CharField(max_length=255, primary_key=True)
    user_id = models.UUIDField(db_index=True)
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "identity_refresh_token_sessions"

    def __str__(self):
        return f"Refresh token session for {self.user_id}"


class UserEmailVerification(models.Model):
    user_id = models.UUIDField(primary_key=True)
    email_verified = models.BooleanField(default=False)
    verified_email = models.EmailField(max_length=320, null=True, blank=True)
    email_verified_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "identity_user_email_verifications"
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(
                        email_verified=False,
                        verified_email__isnull=True,
                        email_verified_at__isnull=True,
                    )
                    | models.Q(
                        email_verified=True,
                        verified_email__isnull=False,
                        email_verified_at__isnull=False,
                    )
                ),
                name="identity_email_verification_state_consistent",
            ),
        ]

    def __str__(self):
        return f"Email verification state for {self.user_id}"


class LoginMfaChallenge(models.Model):
    challenge_id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user_id = models.UUIDField(db_index=True)
    purpose = models.CharField(max_length=64, default="login_mfa")
    target_email = models.EmailField(max_length=320, null=True, blank=True)
    otp_hash = models.CharField(max_length=255)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    last_sent_at = models.DateTimeField(auto_now_add=True)
    consumed_at = models.DateTimeField(null=True, blank=True)
    invalidated_at = models.DateTimeField(null=True, blank=True)
    attempt_count = models.PositiveSmallIntegerField(default=0)
    max_attempts = models.PositiveSmallIntegerField(default=5)

    class Meta:
        db_table = "identity_login_mfa_challenges"
        indexes = [
            models.Index(
                fields=["user_id", "purpose", "consumed_at", "invalidated_at"],
                name="identity_mfa_user_purpose_idx",
            ),
            models.Index(
                fields=["expires_at"],
                name="identity_mfa_expires_idx",
            ),
        ]

    def __str__(self):
        return f"Login MFA challenge for {self.user_id}"


MfaChallenge = LoginMfaChallenge
