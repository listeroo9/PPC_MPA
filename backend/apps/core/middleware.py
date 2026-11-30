import logging
import re
import time

from django.conf import settings
from django.http import JsonResponse

logger = logging.getLogger("apps")


class SlowRequestMonitorMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        start = time.perf_counter()
        response = self.get_response(request)
        duration_ms = round((time.perf_counter() - start) * 1000)
        threshold_ms = getattr(settings, "SLOW_REQUEST_THRESHOLD_MS", 2000)
        if duration_ms > threshold_ms:
            logger.warning(
                "event=slow_request method=%s path=%s status=%s duration_ms=%s",
                request.method,
                request.path,
                getattr(response, "status_code", "unknown"),
                duration_ms,
            )
        return response


class RequestSizeLimitMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if request.path_info.startswith("/api/"):
            content_length = request.META.get("CONTENT_LENGTH")
            if content_length:
                try:
                    size = int(content_length)
                except (TypeError, ValueError):
                    return JsonResponse(
                        {"detail": "Invalid request body length."},
                        status=400,
                    )
                if size < 0:
                    return JsonResponse(
                        {"detail": "Invalid request body length."},
                        status=400,
                    )
                if size > settings.API_MAX_REQUEST_BYTES:
                    return JsonResponse(
                        {"detail": "Request body exceeds the allowed size."},
                        status=413,
                    )
        return self.get_response(request)


# Phase 2D-D: browser HTTP-cache protection for the API.
#
# Every /api/ response is treated as sensitive and marked `Cache-Control: private, no-store` (+ `Pragma: no-cache` for old HTTP/1.0
# caches), so a browser or any intermediary never keeps a copy of authenticated, user-specific or credential-bearing data: dashboards,
# identity, login/MFA/refresh tokens, approvals, notifications, user management, research data, and the error responses of all of
# them. Authentication is by Bearer token (no cookies), so this is what stops a shared computer's disk cache from holding private
# data after logout, token expiry or revocation. (The PWA service worker's Cache Storage is separate and never stores API responses.)
#
# The only exceptions are the intentionally public, user-independent read endpoints below, whose existing behaviour is preserved
# (no cache headers are added). A response that already carries `no-store` (the Research API views) is left exactly as it is, so an
# existing equal-or-stronger policy is never weakened or rewritten. Static frontend assets are not served by Django and are unaffected.
_UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
PUBLIC_CACHEABLE_API_PATHS = tuple(
    re.compile(pattern)
    for pattern in (
        r"^/api/v1/health/$",
        r"^/api/v1/system-settings/public/$",
        r"^/api/v1/public/mpas/$",
        r"^/api/v1/public/incidents/$",
        rf"^/api/v1/public/mpas/{_UUID}/incidents/$",
        r"^/api/v1/public/meat-effectiveness/$",
        rf"^/api/v1/public/mpas/{_UUID}/meat-effectiveness/$",
        # Immutable icon image bytes; the view sets its own one-day policy and no-store on every error.
        rf"^/api/v1/public/activity-icons/{_UUID}/image/$",
    )
)
SENSITIVE_CACHE_CONTROL = "private, no-store"


def is_public_cacheable_api_request(request):
    """True only for a GET/HEAD of one of the intentionally public, user-independent endpoints."""
    return request.method in ("GET", "HEAD") and any(pattern.match(request.path_info) for pattern in PUBLIC_CACHEABLE_API_PATHS)


class ApiCachePolicyMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        if not request.path_info.startswith("/api/") or is_public_cacheable_api_request(request):
            return response
        existing = response.get("Cache-Control", "")
        if "no-store" not in existing.lower():
            response["Cache-Control"] = SENSITIVE_CACHE_CONTROL
        if not response.has_header("Pragma"):
            response["Pragma"] = "no-cache"
        return response
