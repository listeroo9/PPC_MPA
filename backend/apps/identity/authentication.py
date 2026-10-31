from uuid import UUID

from rest_framework.authentication import BaseAuthentication, get_authorization_header
from rest_framework.exceptions import AuthenticationFailed
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import AccessToken

from apps.domain.models import User


class DomainUserJWTAuthentication(BaseAuthentication):
    keyword = b"bearer"
    password_change_url_names = {
        "auth-me",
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

        try:
            token = AccessToken(parts[1].decode("utf-8"))
            if token.get("token_type") != "access":
                raise AuthenticationFailed("Invalid access token.")
            user_id = UUID(str(token["user_id"]))
            user = User.objects.select_related("role").get(pk=user_id)
        except (TokenError, KeyError, UnicodeDecodeError, TypeError, ValueError, User.DoesNotExist) as exc:
            raise AuthenticationFailed("Invalid access token.") from exc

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
