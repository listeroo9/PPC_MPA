"""Content tests for the three Researcher API emails: admin notification, approval/claim link, generic rejection.

Locmem mail backend, isolated test_ database, synthetic values; nothing is ever sent. Delivery, throttling, claim redemption and
secret-handling rules are covered by test_request_api.py; this file covers what the emails PRESENT (plain text, HTML alternative,
link construction, Philippine-time display).
"""

import re
from html import unescape

from django.core import mail
from django.core.cache import cache
from django.db import connection
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.email_format import FOOTER_LINES, format_manila_time
from apps.domain.models import ResearchApiClaim, ResearchAccessRequest
from apps.identity.services import issue_login_tokens

from .test_access_requests import DATABASE_TESTS, make_user
from .test_request_api import ADMIN_BASE, CLAIM_LINK, FRONTEND, HMAC_KEY, OPEN_RATES, SUBMIT


def html_of(message):
    found = [content for content, mimetype in message.alternatives if mimetype == "text/html"]
    return found[0] if found else None


def visible_text(html):
    return unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html)))


@DATABASE_TESTS
@override_settings(
    RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY,
    FRONTEND_BASE_URL=FRONTEND,
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    REST_FRAMEWORK=OPEN_RATES,
)
class ResearchEmailContentTests(TestCase):
    def setUp(self):
        cache.clear()
        mail.outbox.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        self.admin = make_user("admin", "content-admin")
        self.anon = APIClient()
        self.admin_api = APIClient()
        self.admin_api.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(self.admin)['access']}")

    def submit(self):
        response = self.anon.post(
            SUBMIT,
            {
                "requester_name": "Dr. Maria Reef <b>",
                "requester_email": "maria@example.invalid",
                "organization": "Palawan State University",
                "purpose": "Coral cover comparison study (CONFIDENTIAL PURPOSE TEXT)",
                "requested_scopes": ["mpas:read", "spatial:read"],
            },
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        return ResearchAccessRequest.objects.order_by("-submitted_at").first()

    def approve(self, request, **body):
        body = {"granted_scopes": ["mpas:read", "spatial:read"], "claim_lifetime_days": 3, "token_lifetime_days": 7, **body}
        return self.admin_api.post(f"{ADMIN_BASE}{request.pk}/approve/", body, format="json")

    def test_admin_notification_email(self):
        request = self.submit()
        (message,) = mail.outbox
        link = f"{FRONTEND}/dashboard/research-data-requests/{request.pk}"
        self.assertEqual(message.subject, "PPC MPA: New research data access request")
        html = html_of(message)
        self.assertIsNotNone(html)
        for body in (message.body, visible_text(html)):
            self.assertIn(link, body)
            self.assertIn("Palawan State University", body)
            self.assertIn("mpas:read, spatial:read", body)
            self.assertIn("Admin sign-in required", body)
            self.assertIn("unverified", body)
            self.assertNotIn("maria@example.invalid", body)
            self.assertNotIn("CONFIDENTIAL PURPOSE TEXT", body)
        self.assertIn(f'href="{link}"', html)
        self.assertNotIn("<b>", html)  # the requester's markup is escaped, never interpreted
        self.assertIn("&lt;b&gt;", html)
        submitted = format_manila_time(request.submitted_at)
        self.assertIn(f"Submitted: {submitted}", message.body)
        self.assertIn("Philippine Time (UTC+8)", message.body)
        self.assertNotIn(" UTC\n", message.body)  # the old UTC display is gone

    def test_claim_email_link_fragment_expiry_and_instructions(self):
        request = self.submit()
        mail.outbox.clear()
        self.assertEqual(self.approve(request).status_code, 200)
        (message,) = [m for m in mail.outbox if m.to == ["maria@example.invalid"]]
        html = html_of(message)
        self.assertEqual(message.subject, "PPC MPA: Your research data access request was approved")
        secret = CLAIM_LINK.search(message.body).group(1)
        link = f"{FRONTEND}/research/claim#{secret}"
        # The secret travels only in the URL fragment: exact link, own line, no query string, same in text and HTML.
        self.assertIn(f"\n{link}\n", message.body)
        self.assertEqual(re.findall(r"https?://\S*claim\S*", message.body), [link])
        self.assertEqual(re.findall(r'href="([^"]+)"', html), [link])
        self.assertNotIn("?", link)
        self.assertEqual(html.count(secret), 2, "once in the button href, once in the copy-this-address fallback")
        self.assertNotIn("ppcr_", message.body + html)
        # Display time: Philippine time, taken from the stored UTC claim expiry.
        claim = ResearchApiClaim.objects.get(request_id=request.pk)
        expiry = format_manila_time(claim.expires_at)
        self.assertIn(f"expires on {expiry}:", message.body)
        self.assertIn(expiry, visible_text(html))
        # Instructions are accurate and identical in both bodies.
        for body in (message.body, visible_text(html)):
            for phrase in ("can be used once", "7 day(s) from that moment", "shown only on that page", "store it somewhere secure",
                           "cannot be shown again", "Do not share this link", "mpas:read, spatial:read", "Hello Dr. Maria Reef <b>,"):
                self.assertIn(phrase, body, phrase)

    def test_claim_link_uses_the_configured_frontend_base_url_only(self):
        request = self.submit()
        mail.outbox.clear()
        with override_settings(FRONTEND_BASE_URL="https://configured.example.invalid/"):  # trailing slash is normalized away
            self.assertEqual(self.approve(request).status_code, 200)
        body = [m for m in mail.outbox if m.to == ["maria@example.invalid"]][0].body
        self.assertIn("https://configured.example.invalid/research/claim#ppcc_", body)
        for development in ("localhost", "127.0.0.1", "onrender.com"):
            self.assertNotIn(development, body)

    def test_a_missing_frontend_base_url_sends_no_claim_email_and_leaks_nothing(self):
        request = self.submit()
        mail.outbox.clear()
        with override_settings(FRONTEND_BASE_URL=""):
            response = self.approve(request)
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json()["email_sent"])
        self.assertEqual([m for m in mail.outbox if m.to == ["maria@example.invalid"]], [])

    def test_rejection_email_is_generic_in_both_forms(self):
        request = self.submit()
        mail.outbox.clear()
        note = "INTERNAL: reviewer-only reasoning"
        self.assertEqual(self.admin_api.post(f"{ADMIN_BASE}{request.pk}/reject/", {"admin_note": note}, format="json").status_code, 200)
        (message,) = mail.outbox
        html = html_of(message)
        self.assertEqual(message.subject, "PPC MPA: Update on your research data access request")
        for body in (message.body, visible_text(html)):
            self.assertIn("not approved at this time", body)
            self.assertIn("please contact the program office", body)
            for leak in (note, "INTERNAL", "ppcc_", "ppcr_"):
                self.assertNotIn(leak, body)
        self.assertNotIn("#", message.subject + message.body)
        self.assertNotIn("href=", html)  # no link at all
        self.assertTrue(message.body.rstrip().endswith(FOOTER_LINES[-1]))
