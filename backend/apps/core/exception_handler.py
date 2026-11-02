import logging

from rest_framework.exceptions import APIException
from rest_framework.views import exception_handler as drf_exception_handler

logger = logging.getLogger("apps")


def custom_exception_handler(exc, context):
    response = drf_exception_handler(exc, context)
    if response is None:
        return response

    request = context.get("request")
    method = getattr(request, "method", "UNKNOWN") if request else "UNKNOWN"
    path = getattr(request, "path", "") or getattr(request, "path_info", "/")

    if response.status_code == 503:
        exception_name = type(exc).__name__.lower()
        if "cache" in exception_name and "public" in exception_name:
            component = "public_cache"
        elif "throttle" in exception_name or "cache" in exception_name and "shared" in exception_name:
            component = "throttling"
        else:
            component = "api"
        logger.warning(
            "event=cache_unavailable status=503 method=%s path=%s component=%s",
            method,
            path,
            component,
        )
    elif response.status_code >= 500:
        logger.exception(
            "event=unexpected_server_error status=%s method=%s path=%s",
            response.status_code,
            method,
            path,
        )

    return response
