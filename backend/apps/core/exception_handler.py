import logging

from apps.core.public_cache import PublicCacheRefreshInProgress, PublicCacheUnavailable
from apps.core.throttles import SharedCacheUnavailable
from rest_framework.exceptions import APIException
from rest_framework.views import exception_handler as drf_exception_handler

logger = logging.getLogger("apps")

_SAFE_SERVICE_UNAVAILABLE_EXCEPTIONS = (
    PublicCacheRefreshInProgress,
    PublicCacheUnavailable,
    SharedCacheUnavailable,
)


def custom_exception_handler(exc, context):
    response = drf_exception_handler(exc, context)
    if response is None:
        return response

    request = context.get("request")
    method = getattr(request, "method", "UNKNOWN") if request else "UNKNOWN"
    path = getattr(request, "path", "") or getattr(request, "path_info", "/")

    if (
        response.status_code == 503
        and isinstance(exc, _SAFE_SERVICE_UNAVAILABLE_EXCEPTIONS)
    ):
        if isinstance(exc, (PublicCacheRefreshInProgress, PublicCacheUnavailable)):
            component = "public_cache"
        else:
            component = "throttling"
        logger.warning(
            "event=cache_unavailable status=503 method=%s path=%s component=%s",
            method,
            path,
            component,
        )
        response.data = {"detail": str(exc.default_detail)}
    elif response.status_code >= 500:
        logger.exception(
            "event=unexpected_server_error status=%s method=%s path=%s",
            response.status_code,
            method,
            path,
        )
        response.data = {"detail": "A server error occurred."}

    return response
