import time

from django.core.cache import cache
from django.db import transaction
from redis.exceptions import RedisError
from rest_framework.exceptions import APIException


# v2: components carry `calculated_area_ha`; v3: the MPA and each component carry `declared_area_ha`.
# An older payload (without these fields) is never served by this code.
PUBLIC_MPA_CACHE_KEY = "public:mpas:v3"
PUBLIC_MPA_LEGAL_CACHE_KEY = "public:mpa-legal:v1"
PUBLIC_SYSTEM_SETTINGS_CACHE_KEY = "public:system-settings:v1"
_CACHE_LOCK_SECONDS = 60
_CACHE_WAIT_SECONDS = 2
_CACHE_POLL_SECONDS = 0.05
_MISSING = object()
# Payloads built from another public payload. They are invalidated after it,
# so a rebuild always reads the new source.
_DEPENDENT_NAMESPACES = {PUBLIC_MPA_CACHE_KEY: (PUBLIC_MPA_LEGAL_CACHE_KEY,)}


class PublicCacheUnavailable(APIException):
    status_code = 503
    default_detail = "Public data is temporarily unavailable."
    default_code = "public_cache_unavailable"


class PublicCacheRefreshInProgress(APIException):
    status_code = 503
    default_detail = "Public data is being refreshed. Retry shortly."
    default_code = "public_cache_refresh_in_progress"


def _revision_key(namespace):
    return f"{namespace}:revision"


def _versioned_cache_key(namespace, revision):
    return f"{namespace}:r{revision}"


def get_or_build_public_payload(namespace, builder, *, timeout):
    try:
        revision_key = _revision_key(namespace)
        cache.add(revision_key, 0, timeout=None)
        revision = cache.get(revision_key, 0)
        payload_key = _versioned_cache_key(namespace, revision)
        payload = cache.get(payload_key, _MISSING)
        if payload is not _MISSING:
            return payload

        lock_key = f"{payload_key}:lock"
        if not cache.add(lock_key, True, timeout=_CACHE_LOCK_SECONDS):
            deadline = time.monotonic() + _CACHE_WAIT_SECONDS
            while time.monotonic() < deadline:
                time.sleep(_CACHE_POLL_SECONDS)
                payload = cache.get(payload_key, _MISSING)
                if payload is not _MISSING:
                    return payload
            raise PublicCacheRefreshInProgress

        payload = cache.get(payload_key, _MISSING)
        if payload is not _MISSING:
            return payload

        try:
            payload = builder()
        except Exception:
            # A failed build must not make every later request wait out the lock.
            cache.delete(lock_key)
            raise
        cache.set(payload_key, payload, timeout=timeout)
        return payload
    except RedisError as error:
        raise PublicCacheUnavailable from error


def invalidate_public_cache(namespace):
    try:
        revision_key = _revision_key(namespace)
        cache.add(revision_key, 0, timeout=None)
        old_revision = cache.get(revision_key, 0)
        cache.incr(revision_key)
        cache.delete(_versioned_cache_key(namespace, old_revision))
        cache.delete(f"{_versioned_cache_key(namespace, old_revision)}:lock")
        for dependent in _DEPENDENT_NAMESPACES.get(namespace, ()):
            invalidate_public_cache(dependent)
    except RedisError as error:
        raise PublicCacheUnavailable from error


def invalidate_public_cache_on_commit(namespace):
    transaction.on_commit(lambda: invalidate_public_cache(namespace))
