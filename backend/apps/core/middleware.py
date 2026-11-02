import logging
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
