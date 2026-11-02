import logging

from django.conf import settings
from redis.exceptions import RedisError
from rest_framework.exceptions import APIException
from rest_framework.throttling import (
    AnonRateThrottle,
    ScopedRateThrottle,
    UserRateThrottle,
)

logger = logging.getLogger("apps")


class SharedCacheUnavailable(APIException):
    status_code = 503
    default_detail = "Request limiting is temporarily unavailable."
    default_code = "throttling_unavailable"


class CacheFailureSafeThrottleMixin:
    def get_rate(self):
        configured_rates = getattr(settings, "REST_FRAMEWORK", {}).get(
            "DEFAULT_THROTTLE_RATES",
            {},
        )
        if getattr(self, "scope", None) and self.scope in configured_rates:
            return configured_rates[self.scope]
        return super().get_rate()

    def allow_request(self, request, view):
        try:
            allowed = super().allow_request(request, view)
        except RedisError as error:
            method = getattr(request, "method", "UNKNOWN")
            path = getattr(request, "path", "") or getattr(request, "path_info", "/")
            logger.warning(
                "event=cache_unavailable status=503 method=%s path=%s component=throttling",
                method,
                path,
            )
            raise SharedCacheUnavailable from error
        if not allowed:
            method = getattr(request, "method", "UNKNOWN")
            path = getattr(request, "path", "") or getattr(request, "path_info", "/")
            scope = getattr(self, "scope", None) or getattr(view, "throttle_scope", None)
            logger.warning(
                "event=api_throttled status=429 method=%s path=%s scope=%s",
                method,
                path,
                scope or "global",
            )
        return allowed


class CacheFailureSafeAnonRateThrottle(
    CacheFailureSafeThrottleMixin,
    AnonRateThrottle,
):
    pass


class CacheFailureSafeScopedRateThrottle(
    CacheFailureSafeThrottleMixin,
    ScopedRateThrottle,
):
    pass


class AuthenticatedUserRateThrottle(CacheFailureSafeThrottleMixin, UserRateThrottle):
    def get_cache_key(self, request, view):
        if not request.user or not request.user.is_authenticated:
            return None
        return super().get_cache_key(request, view)
