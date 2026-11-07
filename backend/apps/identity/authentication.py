from uuid import UUID

from django.utils import timezone
from rest_framework.authentication import BaseAuthentication, get_authorization_header
from rest_framework.exceptions import AuthenticationFailed
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import AccessToken

from apps.domain.models import User
from .models import RefreshTokenSession


class DomainUserJWTAuthentication(BaseAuthentication):
    keyword = b"bearer"
    password_change_url_names = {
        "auth-change-password",
        "auth-logout",
    }

    def authenticate(self, request):
        parts = get_authorization_header(request).split()
        if not parts:
            return None
        if parts[0].lower() != self.keyword:
            return None
        if len(parts) != 2:
            raise AuthenticationFailed("Invalid access token.")
        if parts[1].startswith(b"ppcr_"):
            # Research API credential: never valid for operational endpoints.
            # Decline instead of raising a misleading JWT parse error; the
            # view's permission check then responds 401/403 as usual.
            return None

        try:
            token = AccessToken(parts[1].decode("utf-8"))
            if token.get("token_type") != "access":
                raise AuthenticationFailed("Invalid access token.")
            user_id = UUID(str(token["user_id"]))
            user = User.objects.select_related("role").get(pk=user_id)
        except (TokenError, KeyError, UnicodeDecodeError, TypeError, ValueError, User.DoesNotExist) as exc:
            raise AuthenticationFailed("Invalid access token.") from exc

        session_jti = token.get("session_jti")
        if not isinstance(session_jti, str) or not RefreshTokenSession.objects.filter(
            jti=session_jti,
            user_id=user.pk,
            revoked_at__isnull=True,
            expires_at__gt=timezone.now(),
        ).exists():
            raise AuthenticationFailed("Invalid access token.")

        if user.status != "active":
            raise AuthenticationFailed("Invalid access token.")
        if user.must_change_password:
            resolver_match = getattr(request, "resolver_match", None)
            if (
                resolver_match is None
                or resolver_match.url_name not in self.password_change_url_names
            ):
                raise AuthenticationFailed(
                    "Change your temporary password before continuing."
                )
        return user, token

    def authenticate_header(self, request):
        return "Bearer"
