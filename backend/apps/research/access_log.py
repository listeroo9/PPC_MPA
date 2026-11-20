import ipaddress
import logging
import uuid

from django.db import DatabaseError, transaction
from django.utils import timezone

from apps.domain.models import ResearchApiAccessLog

from .principal import ResearchPrincipal
from .scopes import ALLOWED_RESEARCH_SCOPES

logger = logging.getLogger("apps")

_MAX_PATH = 2048
_MAX_USER_AGENT = 512


def _client_ip(request):
    # NUM_PROXIES = 0 in this project: REMOTE_ADDR is the trusted peer address.
    value = request.META.get("REMOTE_ADDR")
    try:
        return str(ipaddress.ip_address(value)) if value else None
    except ValueError:
        return None


def record_research_access(
    *, principal, request, status_code, scope=None, result_count=None, grant_item_id=None, target_filter_id=None
):
    """Record one Research API request.

    Stores path only (never the query string), and never the Authorization
    header, token, secret, or token digest. Phase 2C-C adds the grant item that
    authorized the dataset and the validated target filter (an id, never free text). A logging failure is reported
    without request data and does not change the API response.
    """
    if not isinstance(principal, ResearchPrincipal):
        return None
    path = (getattr(request, "path", "") or "/").split("?", 1)[0][:_MAX_PATH]
    user_agent = (request.META.get("HTTP_USER_AGENT") or "")[:_MAX_USER_AGENT] or None
    try:
        with transaction.atomic():
            return ResearchApiAccessLog.objects.create(
                access_log_id=uuid.uuid4(),
                research_client_id=principal.client_id,
                requested_at=timezone.now(),
                method=str(getattr(request, "method", "GET")).upper()[:10],
                path=path,
                status_code=int(status_code),
                scope=scope if scope in ALLOWED_RESEARCH_SCOPES else None,
                result_count=result_count if isinstance(result_count, int) and result_count >= 0 else None,
                ip_address=_client_ip(request),
                user_agent=user_agent,
                grant_item_id=grant_item_id,
                target_filter_id=target_filter_id,
            )
    except DatabaseError:
        logger.warning(
            "event=research_access_log_failed client=%s status=%s",
            principal.client_id,
            status_code,
        )
        return None
