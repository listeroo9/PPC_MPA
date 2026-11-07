"""Base class for future researcher-facing data endpoints.

Phase 1 ships NO data endpoints. Every later research view must subclass
ResearchAPIView and declare ``required_research_scope``.
"""

from django.core.exceptions import ImproperlyConfigured
from rest_framework.exceptions import ParseError
from rest_framework.views import APIView

from .access_log import record_research_access
from .authentication import ResearchAPIAuthentication
from .permissions import HasResearchScope, IsResearchClient
from .principal import ResearchPrincipal
from .scopes import ALLOWED_RESEARCH_SCOPES
from .throttles import ResearchClientRateThrottle, ResearchCredentialAttemptRateThrottle

READ_ONLY_METHODS = frozenset({"get", "head", "options"})
# Credentials must only arrive in the Authorization header.
_QUERY_CREDENTIAL_PARAMETERS = frozenset(
    {"api_key", "apikey", "key", "token", "access_token", "auth", "authorization", "bearer"}
)


class ResearchAPIView(APIView):
    # Only the research authenticator: dashboard JWTs never authenticate here,
    # and research tokens never reach the operational JWT stack.
    authentication_classes = [ResearchAPIAuthentication]
    permission_classes = [IsResearchClient, HasResearchScope]
    throttle_classes = [ResearchClientRateThrottle]
    http_method_names = ["get", "head", "options"]
    required_research_scope: str | None = None

    def __init_subclass__(cls, **kwargs):
        super().__init_subclass__(**kwargs)
        scope = cls.__dict__.get("required_research_scope")
        if scope is not None and scope not in ALLOWED_RESEARCH_SCOPES:
            raise ImproperlyConfigured(f"{cls.__name__} declares unsupported research scope {scope!r}.")
        extra_methods = set(cls.http_method_names) - READ_ONLY_METHODS
        if extra_methods:
            raise ImproperlyConfigured(
                f"{cls.__name__} is a Research API view and must be read-only; "
                f"remove {sorted(extra_methods)}."
            )

    def initial(self, request, *args, **kwargs):
        if any(name.lower() in _QUERY_CREDENTIAL_PARAMETERS for name in request.query_params):
            raise ParseError(
                "Research API credentials must be sent only in the Authorization header."
            )
        attempt_throttle = ResearchCredentialAttemptRateThrottle()
        if not attempt_throttle.allow_request(request, self):
            self.throttled(request, attempt_throttle.wait())
        super().initial(request, *args, **kwargs)

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        # Read the cached principal only; never trigger authentication here.
        principal = vars(request).get("_user")
        if isinstance(principal, ResearchPrincipal):
            record_research_access(
                principal=principal,
                request=request,
                status_code=response.status_code,
                scope=self.required_research_scope,
                result_count=getattr(self, "research_result_count", None),
            )
        return response
