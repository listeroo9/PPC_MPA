from redis.exceptions import RedisError
from rest_framework.exceptions import APIException
from rest_framework.throttling import (
    AnonRateThrottle,
    ScopedRateThrottle,
    UserRateThrottle,
)


class SharedCacheUnavailable(APIException):
    status_code = 503
    default_detail = "Request limiting is temporarily unavailable."
    default_code = "throttling_unavailable"


class CacheFailureSafeThrottleMixin:
    def allow_request(self, request, view):
        try:
            return super().allow_request(request, view)
        except RedisError as error:
            raise SharedCacheUnavailable from error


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
