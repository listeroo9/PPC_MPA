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
