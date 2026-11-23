"""Research access request emails (Phase R4B).

Composition and delivery only — every business rule lives in access_requests.py.
Reuses Django's configured email backend (console in development, SMTP in
production) exactly like the OTP emails.

Security rules enforced here:
- The claim secret appears ONLY in the claim email, inside a URL *fragment*
  (`/research/claim#ppcc_…`), which browsers never send to any server. It is held
  in memory, never logged, audited or returned from an API.
- No email ever contains a `ppcr_` API token (one does not exist until the claim
  is redeemed, and it is shown only on the claim page).
- Rejection emails are generic and never include the Admin's internal note.
- Failures are logged as `event=… error_type=…` only (no addresses, bodies or secrets).
"""

import logging

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.core.mail import send_mail
from django.utils import timezone

from apps.core.email_format import compose_email, format_manila_time, subject as email_subject
from apps.domain.models import User
from apps.domain.services.notifications import notify_active_admins

from .access_requests import _record_audit

logger = logging.getLogger("apps")

INDEPENDENT_LABEL = "Independent researcher"


def _base_url():
    base = (getattr(settings, "FRONTEND_BASE_URL", "") or "").rstrip("/")
    if not base:
        raise ImproperlyConfigured("FRONTEND_BASE_URL is not configured.")
    return base


def admin_request_url(request_id):
    """Link to the React Admin request detail page (not a Django-rendered page)."""
    return f"{_base_url()}/dashboard/research-data-requests/{request_id}"


def claim_url(claim_secret):
    """Claim link. The secret rides in the URL FRAGMENT so it never reaches any
    server, access log or Referer header; the React page POSTs it in a body."""
    return f"{_base_url()}/research/claim#{claim_secret}"


def _send(*, recipient, subject, message, event, html_message=None):
    """Send one email (plain text plus an HTML alternative); True on success. Never raises, never logs content."""
    try:
        sent = send_mail(
            subject=subject,
            message=message,
            from_email=getattr(settings, "DEFAULT_FROM_EMAIL", "noreply@localhost"),
            recipient_list=[recipient],
            fail_silently=False,
            html_message=html_message,
        )
    except Exception as error:  # noqa: BLE001 - delivery must not break the workflow
        logger.error("event=%s error_type=%s", event, type(error).__name__)
        return False
    if sent != 1:
        logger.error("event=%s error_type=EmailNotSent", event)
        return False
    return True


def _record_delivery(request, *, kind, sent, extra=None):
    _record_audit(
        actor=None,
        entity_type="research_access_request",
        entity_id=request.request_id,
        action="research_access_email_sent" if sent else "research_access_email_failed",
        target_label=f"Access request from {request.requester_name}",
        details=f"Research access {kind} email {'sent' if sent else 'failed'}.",
        # Request id and kind only: never an address, body or secret.
        metadata={"request_id": str(request.request_id), "kind": kind, **(extra or {})},
        now=timezone.now(),
    )


def _organization(request):
    return request.organization or INDEPENDENT_LABEL


def _format_time(value):
    """Display only (Philippine time, labelled). Stored values and calculations stay in UTC."""
    return format_manila_time(value)


def notify_admins_new_request(request):
    """In-app notification + email to every active Admin. Returns (sent, failed) counts.

    Safe summary only: no purpose text, no requester email, no secrets.
    """
    title = "New research data access request"
    summary = (
        f"{request.requester_name} ({_organization(request)}) requested "
        f"{', '.join(request.requested_scopes)}."
    )
    try:
        notify_active_admins(
            event_key="research_access_request_submitted",
            entity_id=request.request_id,
            title=title,
            message=summary,
        )
    except Exception as error:  # noqa: BLE001 - never fail the submission
        logger.error("event=research_request_notification_failed error_type=%s", type(error).__name__)

    try:
        link = admin_request_url(request.request_id)
    except ImproperlyConfigured as error:
        logger.error("event=research_request_admin_email_failed error_type=%s", type(error).__name__)
        _record_delivery(request, kind="admin_new_request", sent=False, extra={"sent": 0, "failed": 0})
        return 0, 0
    body, html = compose_email(
        heading="New research data access request",
        paragraphs=["A new research data access request was submitted."],
        details=[
            ("Requester", request.requester_name),
            ("Organization", _organization(request)),
            ("Requested access", ", ".join(request.requested_scopes)),
            ("Submitted", _format_time(request.submitted_at)),
        ],
        link_intro="Review it here (Admin sign-in required):",
        link_url=link,
        link_label="Review the request",
        closing=["The requester's email address is unverified."],
    )
    recipients = list(
        User.objects.filter(status="active", role__role_code="admin")
        .exclude(email="")
        .values_list("email", flat=True)
    )
    sent = sum(
        1
        for email in recipients
        if _send(recipient=email, subject=email_subject(title), message=body, html_message=html, event="research_request_admin_email_failed")
    )
    failed = len(recipients) - sent
    _record_delivery(
        request,
        kind="admin_new_request",
        sent=failed == 0 and sent > 0,
        extra={"sent": sent, "failed": failed},
    )
    return sent, failed


def notify_admins_matches_declined(request):
    """In-app notice to every active Admin that a researcher declined the records matched
    to their assisted description. Best effort; no description text, no secrets."""
    try:
        notify_active_admins(
            event_key="research_access_matches_declined",
            entity_id=request.request_id,
            title="Researcher declined matched records",
            message=(
                f"{request.requester_name} ({_organization(request)}) declined the records matched to their "
                "description. The grant was revoked; no credential was issued."
            ),
        )
    except Exception as error:  # noqa: BLE001 - never fail the researcher's decision
        logger.error("event=research_decline_notification_failed error_type=%s", type(error).__name__)


def _needs_confirmation(request):
    from apps.domain.models import ResearchAccessGrant

    return ResearchAccessGrant.objects.filter(request_id=request.request_id, researcher_confirmation="pending").exists()


def send_claim_email(request, claim, claim_secret):
    """Approval email to the researcher with the one-time claim link. True on success."""
    try:
        link = claim_url(claim_secret)
    except ImproperlyConfigured as error:
        logger.error("event=research_claim_email_failed error_type=%s", type(error).__name__)
        _record_delivery(request, kind="claim", sent=False)
        return False
    granted = ", ".join(request.granted_scopes or [])
    confirmation = (
        "Some records were matched by our staff to the description you gave. Before your token is "
        "created, the claim page will show every approved record and ask you to accept the matched "
        "ones (or decline them).\n\n"
        if _needs_confirmation(request)
        else ""
    )
    body, html = compose_email(
        heading="Your research data access request was approved",
        paragraphs=[
            f"Hello {request.requester_name},",
            "Your research data access request was approved.",
            confirmation.strip(),
        ],
        details=[("Approved access", granted)],
        link_intro=(
            "Use this one-time link to claim your access. It can be used once and expires on "
            f"{_format_time(claim.expires_at)}:"
        ),
        link_url=link,
        link_label="Claim your access",
        notices=[
            "Do not share this link. Nobody from the program will ask you for it or for your API token.",
        ],
        closing=[
            "Your API token is generated only when you complete the claim, is shown only on that page, "
            f"and is then valid for {request.token_lifetime_days} day(s) from that moment. "
            "Copy it when it appears and store it somewhere secure; it cannot be shown again.",
        ],
    )
    sent = _send(
        recipient=request.requester_email,
        subject=email_subject("Your research data access request was approved"),
        message=body,
        html_message=html,
        event="research_claim_email_failed",
    )
    _record_delivery(request, kind="claim", sent=sent)
    return sent


def send_rejection_email(request):
    """Generic rejection email. Deliberately omits the Admin's internal note. True on success."""
    body, html = compose_email(
        heading="Update on your research data access request",
        paragraphs=[
            f"Hello {request.requester_name},",
            "Thank you for your interest in research data access. After review, your request was not approved at this time.",
        ],
        closing=["If you believe this is a mistake or would like to discuss it, please contact the program office."],
    )
    sent = _send(
        recipient=request.requester_email,
        subject=email_subject("Update on your research data access request"),
        message=body,
        html_message=html,
        event="research_rejection_email_failed",
    )
    _record_delivery(request, kind="rejection", sent=sent)
    return sent
