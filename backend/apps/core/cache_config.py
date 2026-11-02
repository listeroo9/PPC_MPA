from urllib.parse import urlsplit


KEY_PREFIX = "ppc_mpa"
KEY_VERSION = 1


def build_cache_settings(
    *,
    debug,
    cache_url,
    max_connections=5,
    socket_connect_timeout=3,
    socket_timeout=3,
):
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

    try:
        parsed_url = urlsplit(normalized_url)
        parsed_url.port
    except ValueError as exc:
        raise RuntimeError("CACHE_URL must be a valid Redis connection URL.") from exc
    if (
        parsed_url.scheme.lower() not in {"redis", "rediss"}
        or not parsed_url.hostname
        or parsed_url.netloc.endswith(":")
    ):
        raise RuntimeError(
            "CACHE_URL must be a valid redis:// or rediss:// connection URL."
        )

    return {
        "default": {
            "BACKEND": "django.core.cache.backends.redis.RedisCache",
            "LOCATION": normalized_url,
            "KEY_PREFIX": KEY_PREFIX,
            "VERSION": KEY_VERSION,
            "OPTIONS": {
                "max_connections": max_connections,
                "socket_connect_timeout": socket_connect_timeout,
                "socket_timeout": socket_timeout,
            },
        }
    }
