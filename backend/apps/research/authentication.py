from rest_framework.authentication import BaseAuthentication, get_authorization_header
from rest_framework.exceptions import AuthenticationFailed

from .services import authenticate_research_token

# One message for every failure (malformed, unknown prefix, wrong secret,
# revoked, expired) so responses do not aid credential enumeration.
GENERIC_RESEARCH_AUTH_FAILURE = "Invalid or inactive research API credential."


class ResearchAPIAuthentication(BaseAuthentication):
    """Authorization: Bearer ppcr_<prefix>_<secret>

    Used ONLY by Research API views. Credentials are never read from query
    parameters, cookies, or the request body.
    """

    keyword = b"bearer"

    def authenticate(self, request):
        header = get_authorization_header(request)
        if not header:
            return None
        parts = header.split()
        if len(parts) != 2 or parts[0].lower() != self.keyword:
            raise AuthenticationFailed(GENERIC_RESEARCH_AUTH_FAILURE)
        try:
            raw_token = parts[1].decode("ascii")
        except UnicodeDecodeError as exc:
            raise AuthenticationFailed(GENERIC_RESEARCH_AUTH_FAILURE) from exc
        principal = authenticate_research_token(raw_token)
        if principal is None:
            raise AuthenticationFailed(GENERIC_RESEARCH_AUTH_FAILURE)
        # request.auth is the principal itself, never the raw token.
        return principal, principal

    def authenticate_header(self, request):
        return 'Bearer realm="research"'
