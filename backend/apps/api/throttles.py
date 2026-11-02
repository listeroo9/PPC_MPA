from rest_framework.throttling import ScopedRateThrottle


class PublicGisRateThrottle(ScopedRateThrottle):
    def get_cache_key(self, request, view):
        if not self.scope:
            return None
        return self.cache_format % {
            "scope": self.scope,
            "ident": self.get_ident(request),
        }
