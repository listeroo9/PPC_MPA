from apps.core.throttles import CacheFailureSafeScopedRateThrottle


class PublicGisRateThrottle(CacheFailureSafeScopedRateThrottle):
    def get_cache_key(self, request, view):
        if not self.scope:
            return None
        return self.cache_format % {
            "scope": self.scope,
            "ident": self.get_ident(request),
        }
