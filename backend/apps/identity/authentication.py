from uuid import UUID

from django.db.models import Q
from django.utils import timezone
from rest_framework.authentication import BaseAuthentication, get_authorization_header
from rest_framework.exceptions import AuthenticationFailed
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import AccessToken

from apps.domain.models import User
from .models import RefreshTokenSession


def session_family(session_jti):
    """The login (refresh-token family) an access token belongs to: the first token's jti; rotations are ``<family>.<random>``.
    None for anything that is not a non-empty family id, so a malformed claim can never match a broader set of sessions."""
    if not isinstance(session_jti, str):
        return None
    family = session_jti.partition(".")[0]
    return family if family and family.isalnum() else None


class DomainUserJWTAuthentication(BaseAuthentication):
    keyword = b"bearer"
    # The ONLY operations of an account that must change its password, as exact (method, route) pairs; anything else is refused.
    # Reading the account is needed to reach the password-change screen (after login, reload and in a new tab); updating it is not.
    password_change_operations = frozenset({
        ("GET", "auth-me"),
        ("POST", "auth-change-password"),
        ("POST", "auth-logout"),
    })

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

        # An access token is bound to its LOGIN (refresh-token family), not to one refresh token: it stays valid while that login
        # of THIS user still has a live (unrevoked, unexpired) refresh session. Rotation keeps exactly one live row per family, so
        # this equals "the login is still signed in"; logout, password change, Admin reset, role/status change, emergency recovery,
        # account removal and replay detection revoke the family (or all of the user's sessions) and end every tab of the login.
        session_jti = token.get("session_jti")
        family = session_family(session_jti)
        if family is None or not RefreshTokenSession.objects.filter(
            Q(jti=family) | Q(jti__startswith=f"{family}."),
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
                or (request.method, resolver_match.url_name) not in self.password_change_operations
            ):
                raise AuthenticationFailed(
                    "Change your temporary password before continuing."
                )
        return user, token

    def authenticate_header(self, request):
        return "Bearer"
