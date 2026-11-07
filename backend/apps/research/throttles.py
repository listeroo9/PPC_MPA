"""Research API rate limits, reusing the project's Redis-backed throttle base.

CacheFailureSafeThrottleMixin keeps the existing fail-safe semantics: if the
shared cache is unavailable the request gets 503, never an unthrottled bypass.
"""

from rest_framework.throttling import SimpleRateThrottle

from apps.core.throttles import CacheFailureSafeThrottleMixin

from .principal import ResearchPrincipal


class ResearchClientRateThrottle(CacheFailureSafeThrottleMixin, SimpleRateThrottle):
    """Per research client (not per IP, not per dashboard user)."""

    scope = "research_api"

    def get_cache_key(self, request, view):
        principal = request.user
        if not isinstance(principal, ResearchPrincipal):
            return None
        return self.cache_format % {"scope": self.scope, "ident": str(principal.client_id)}


class ResearchCredentialAttemptRateThrottle(CacheFailureSafeThrottleMixin, SimpleRateThrottle):
    """Per-IP limit applied BEFORE authentication, so invalid-credential
    attempts are also rate limited (DRF otherwise throttles after auth)."""

    scope = "research_api_auth"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}
