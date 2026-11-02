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


class LoginMfaChallenge(models.Model):
    challenge_id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user_id = models.UUIDField(db_index=True)
    purpose = models.CharField(max_length=64, default="login_mfa")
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
            models.Index(fields=["user_id", "purpose", "consumed_at", "invalidated_at"]),
            models.Index(fields=["expires_at"]),
        ]

    def __str__(self):
        return f"Login MFA challenge for {self.user_id}"


MfaChallenge = LoginMfaChallenge
