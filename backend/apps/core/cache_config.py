from urllib.parse import urlsplit


KEY_PREFIX = "ppc_mpa"
KEY_VERSION = 1


def build_cache_settings(*, debug, cache_url):
    normalized_url = (cache_url or "").strip()
    if not normalized_url:
        if not debug:
            raise RuntimeError(
                "CACHE_URL must be configured when DJANGO_DEBUG is false."
            )
        return {
            "default": {
                "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
                "LOCATION": "ppc-mpa-local",
                "KEY_PREFIX": KEY_PREFIX,
                "VERSION": KEY_VERSION,
            }
        }

    scheme = urlsplit(normalized_url).scheme.lower()
    if scheme not in {"redis", "rediss"}:
        raise RuntimeError("CACHE_URL must use the redis:// or rediss:// scheme.")

    return {
        "default": {
            "BACKEND": "django.core.cache.backends.redis.RedisCache",
            "LOCATION": normalized_url,
            "KEY_PREFIX": KEY_PREFIX,
            "VERSION": KEY_VERSION,
        }
    }
