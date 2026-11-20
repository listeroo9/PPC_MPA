import logging
import re
import uuid
from datetime import timedelta
from unittest.mock import patch

from django.conf import settings
from django.core import mail
from django.core.cache import cache
from django.db import connection
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import (
    AuditLog,
    Notification,
    ResearchAccessRequest,
    ResearchApiAccessLog,
    ResearchApiClaim,
    ResearchApiClient,
    User,
)
from apps.identity.services import issue_login_tokens

from .services import issue_research_client
from .test_access_requests import DATABASE_TESTS, make_user, row_json

HMAC_KEY = "research-request-api-tests-hmac-key"
FRONTEND = "https://app.example.invalid"
SUBMIT = "/api/v1/public/research-access/requests/"
REDEEM = "/api/v1/public/research-access/claims/redeem/"
ADMIN_BASE = "/api/v1/admin/research-access-requests/"
GENERIC_BODY = b'{"detail":"Invalid or expired claim.","code":"claim_invalid"}'
CLAIM_LINK = re.compile(r"#(ppcc_[0-9a-f]{12}_[A-Za-z0-9_-]{43})")


def rest_framework_settings(**rates):
    base = dict(settings.REST_FRAMEWORK)
    base["DEFAULT_THROTTLE_RATES"] = {**base["DEFAULT_THROTTLE_RATES"], **rates}
    return base


# Generous limits so ordinary tests never trip the throttles; throttle tests override.
OPEN_RATES = rest_framework_settings(research_request_submit="1000/hour", research_claim_redeem="1000/hour")


@DATABASE_TESTS
@override_settings(
    RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY,
    FRONTEND_BASE_URL=FRONTEND,
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    REST_FRAMEWORK=OPEN_RATES,
)
class ResearchAccessRequestApiTests(TestCase):
    def setUp(self):
        cache.clear()
        mail.outbox.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        self.admin = make_user("admin", "api-admin")
        self.other_admin = make_user("admin", "api-admin-b")
        self.inactive_admin = make_user("admin", "api-admin-off", status="suspended")
        self.staff = make_user("staff", "api-staff")
        self.anon = APIClient()
        self.admin_api = self._client_for(self.admin)
        self.other_admin_api = self._client_for(self.other_admin)
        self.staff_api = self._client_for(self.staff)

    # ---------- helpers ----------
    def _client_for(self, user):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(user)['access']}")
        return api

    def payload(self, **overrides):
        values = {
            "requester_name": "Dr. Maria Reef",
            "requester_email": "maria@example.invalid",
            "organization": "Palawan State University",
            "purpose": "Coral cover comparison study (CONFIDENTIAL PURPOSE TEXT)",
            "requested_scopes": ["mpas:read", "spatial:read"],
        }
        values.update(overrides)
        return values

    def submit(self, **overrides):
        response = self.anon.post(SUBMIT, self.payload(**overrides), format="json")
        self.assertEqual(response.status_code, 201, response.content)
        return ResearchAccessRequest.objects.order_by("-submitted_at").first()

    def approve(self, request, api=None, **body):
        body = {"granted_scopes": ["mpas:read", "spatial:read"], **body}
        return (api or self.admin_api).post(f"{ADMIN_BASE}{request.pk}/approve/", body, format="json")

    def latest_claim_secret(self):
        for message in reversed(mail.outbox):
            match = CLAIM_LINK.search(message.body)
            if match:
                return match.group(1)
        self.fail("no claim email was sent")

    def redeem(self, secret, **extra):
        return self.anon.post(REDEEM, {"claim": secret}, format="json", **extra)

    # ---------- public submit ----------
    def test_anonymous_submit_creates_a_pending_request_and_returns_a_bare_receipt(self):
        users_before = User.objects.count()
        response = self.anon.post(SUBMIT, self.payload(requested_scopes=["spatial:read", "mpas:read", "mpas:read"]), format="json")
        self.assertEqual(response.status_code, 201)
        # Phase 2C-D: besides the receipt, only the submitter's own reference and one-time
        # status code (never an echo of the submitted data).
        body = response.json()
        self.assertEqual(set(body), {"status", "reference", "status_code"})
        self.assertEqual(body["status"], "received")
        self.assertRegex(body["status_code"], r"^ppcs_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$")
        self.assertNotIn("example.invalid", response.content.decode())
        self.assertEqual(response["Cache-Control"], "no-store")
        request = ResearchAccessRequest.objects.get()
        self.assertEqual(body["reference"], str(request.request_id))
        self.assertNotIn(body["status_code"], (request.status_hash, request.status_prefix))
        self.assertEqual((request.status, request.requested_scopes), ("pending", ["mpas:read", "spatial:read"]))
        self.assertEqual(User.objects.count(), users_before, "no researcher account is created")
        self.assertEqual(ResearchApiClient.objects.count(), 0)
        # A bad/expired dashboard Authorization header must not turn a public call into a 401.
        junk = self.anon.post(SUBMIT, self.payload(requester_email="b@example.invalid"), format="json", HTTP_AUTHORIZATION="Bearer not-a-real-token")
        self.assertEqual(junk.status_code, 201)

    def test_submit_validation_and_method(self):
        for override in (
            {"requester_name": ""}, {"requester_name": None}, {"requester_email": "nope"}, {"purpose": "  "},
            {"requested_scopes": []}, {"requested_scopes": ["mpas:write"]}, {"requested_scopes": ["incidents:read"]},
            {"requested_scopes": "mpas:read"}, {"organization": 5}, {"requester_name": "x" * 201},
        ):
            with self.subTest(override=override):
                response = self.anon.post(SUBMIT, self.payload(**override), format="json")
                self.assertEqual(response.status_code, 400, response.content)
        for body in ({"requester_name": "x", "requester_email": "a@example.invalid", "purpose": "p", "requested_scopes": ["mpas:read"], "status": "approved"}, [], "text"):
            self.assertEqual(self.anon.post(SUBMIT, body, format="json").status_code, 400)
        self.assertEqual(ResearchAccessRequest.objects.count(), 0)
        self.assertEqual(self.anon.get(SUBMIT).status_code, 405)

    def test_organization_is_optional_and_duplicate_emails_are_accepted(self):
        self.submit(organization=None)
        self.submit(organization="")
        payload = self.payload()
        del payload["organization"]
        self.assertEqual(self.anon.post(SUBMIT, payload, format="json").status_code, 201)
        self.submit()
        self.submit()
        self.assertEqual(ResearchAccessRequest.objects.filter(requester_email="maria@example.invalid").count(), 5)
        self.assertEqual(ResearchAccessRequest.objects.filter(organization__isnull=True).count(), 3)

    # ---------- throttling ----------
    def test_submit_is_throttled_per_ip_and_throttled_calls_create_nothing(self):
        with override_settings(REST_FRAMEWORK=rest_framework_settings(research_request_submit="2/hour")):
            cache.clear()
            codes = [self.anon.post(SUBMIT, self.payload(), format="json").status_code for _ in range(4)]
        self.assertEqual(codes, [201, 201, 429, 429])
        self.assertEqual(ResearchAccessRequest.objects.count(), 2)

    def test_claim_redemption_is_throttled_per_ip(self):
        bogus = f"ppcc_{'a' * 12}_{'B' * 43}"
        with override_settings(REST_FRAMEWORK=rest_framework_settings(research_claim_redeem="2/hour")):
            cache.clear()
            codes = [self.redeem(bogus).status_code for _ in range(4)]
        self.assertEqual(codes, [400, 400, 429, 429])

    # ---------- admin authorization ----------
    def test_admin_routes_require_an_admin_staff_and_research_tokens_are_refused(self):
        request = self.submit()
        research_token = issue_research_client(
            actor=self.admin, name="x", organization="y", contact_email="z@example.invalid", purpose="p", scopes=["mpas:read"]
        ).token
        routes = [
            ("get", ADMIN_BASE, None),
            ("get", f"{ADMIN_BASE}{request.pk}/", None),
            ("post", f"{ADMIN_BASE}{request.pk}/approve/", {"granted_scopes": ["mpas:read"]}),
            ("post", f"{ADMIN_BASE}{request.pk}/reject/", {"admin_note": "no"}),
            ("post", f"{ADMIN_BASE}{request.pk}/reissue-claim/", {}),
        ]
        for credentials, expected in (
            ({"HTTP_AUTHORIZATION": f"Bearer {issue_login_tokens(self.staff)['access']}"}, 403),
            ({}, 401),
            ({"HTTP_AUTHORIZATION": f"Bearer {research_token}"}, 401),
        ):
            for method, path, body in routes:
                with self.subTest(expected=expected, path=path):
                    api = APIClient()
                    api.credentials(**credentials)
                    response = getattr(api, method)(path, body, format="json") if body is not None else getattr(api, method)(path)
                    self.assertEqual(response.status_code, expected, response.content)
        self.assertEqual(ResearchAccessRequest.objects.get(pk=request.pk).status, "pending")

    # ---------- admin list / detail ----------
    def test_admin_list_filters_search_pagination_and_detail(self):
        first = self.submit(requester_name="Alpha Researcher", requester_email="alpha@example.invalid", organization="Alpha Lab")
        second = self.submit(requester_name="Beta Researcher", requester_email="beta@example.invalid", organization=None)
        third = self.submit(requester_name="Gamma Researcher", requester_email="gamma@example.invalid")
        self.approve(first)
        self.admin_api.post(f"{ADMIN_BASE}{second.pk}/reject/", {"admin_note": "Out of scope"}, format="json")
        data = self.admin_api.get(ADMIN_BASE).json()
        self.assertEqual(data["count"], 3)
        self.assertEqual([row["requester_name"] for row in data["results"]], ["Gamma Researcher", "Beta Researcher", "Alpha Researcher"])
        for status_value, expected in (("approved", ["Alpha Researcher"]), ("rejected", ["Beta Researcher"]), ("pending", ["Gamma Researcher"])):
            rows = self.admin_api.get(f"{ADMIN_BASE}?status={status_value}").json()["results"]
            self.assertEqual([row["requester_name"] for row in rows], expected)
        self.assertEqual(self.admin_api.get(f"{ADMIN_BASE}?status=bogus").status_code, 400)
        self.assertEqual([r["requester_name"] for r in self.admin_api.get(f"{ADMIN_BASE}?search=alpha").json()["results"]], ["Alpha Researcher"])
        self.assertEqual([r["requester_name"] for r in self.admin_api.get(f"{ADMIN_BASE}?search=BETA@example").json()["results"]], ["Beta Researcher"])
        page = self.admin_api.get(f"{ADMIN_BASE}?page_size=2").json()
        self.assertEqual((page["count"], len(page["results"])), (3, 2))
        self.assertIsNotNone(page["next"])
        detail = self.admin_api.get(f"{ADMIN_BASE}{first.pk}/")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail["Cache-Control"], "no-store")
        body = detail.json()
        self.assertEqual(body["status"], "approved")
        self.assertEqual(body["requested_scopes"], ["mpas:read", "spatial:read"])
        self.assertEqual(body["reviewed_by"]["id"], str(self.admin.pk))
        self.assertEqual(body["claim"]["state"], "active")
        self.assertEqual(body["claim_email"], "sent")
        self.assertIsNone(body["credential"])
        self.assertEqual(self.admin_api.get(f"{ADMIN_BASE}{uuid.uuid4()}/").status_code, 404)
        self.assertEqual(third.status, "pending")

    # ---------- approve ----------
    def test_approve_sends_claim_email_and_never_returns_the_secret(self):
        request = self.submit()
        response = self.approve(request, claim_lifetime_days=3, token_lifetime_days=7, admin_note="Looks fine")
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.assertTrue(body["email_sent"])
        self.assertEqual(body["request"]["status"], "approved")
        self.assertEqual((body["request"]["claim_lifetime_days"], body["request"]["token_lifetime_days"]), (3, 7))
        self.assertEqual(body["request"]["claim"]["state"], "active")
        secret = self.latest_claim_secret()
        raw = response.content.decode()
        for needle in (secret, secret.split("_", 2)[2], "claim_hash", "claim_prefix", "token_hash", "ppcc_", "ppcr_"):
            self.assertNotIn(needle, raw, needle)
        # Email goes to the (unverified) requester only, with a fragment link on the React origin.
        claim_mail = [m for m in mail.outbox if m.to == ["maria@example.invalid"]]
        self.assertEqual(len(claim_mail), 1)
        self.assertIn(f"{FRONTEND}/research/claim#{secret}", claim_mail[0].body)
        self.assertNotIn("?", claim_mail[0].body.split("#ppcc_")[0].splitlines()[-1], "no secret-bearing query string")
        self.assertIn("mpas:read, spatial:read", claim_mail[0].body)
        self.assertIn("7 day(s)", claim_mail[0].body)
        for message in mail.outbox:
            self.assertNotIn("ppcr_", message.subject + message.body)

    def test_approve_defaults_and_error_mapping(self):
        request = self.submit(requested_scopes=["mpas:read"])
        for body, expected in (
            ({"granted_scopes": ["spatial:read"]}, 400), ({"granted_scopes": []}, 400), ({}, 400),
            ({"granted_scopes": ["mpas:read"], "claim_lifetime_days": 2}, 400),
            ({"granted_scopes": ["mpas:read"], "token_lifetime_days": 60}, 400),
            ({"granted_scopes": ["mpas:read"], "token_lifetime_days": True}, 400),
            ({"granted_scopes": ["mpas:read"], "token_lifetime_days": 3.0}, 400),
            ({"granted_scopes": ["mpas:read"], "unexpected": 1}, 400),
        ):
            with self.subTest(body=body):
                self.assertEqual(self.admin_api.post(f"{ADMIN_BASE}{request.pk}/approve/", body, format="json").status_code, expected)
        self.assertEqual(ResearchAccessRequest.objects.get(pk=request.pk).status, "pending")
        self.assertFalse([m for m in mail.outbox if "approved" in m.subject], "failed approvals send no claim email")
        ok = self.admin_api.post(f"{ADMIN_BASE}{request.pk}/approve/", {"granted_scopes": ["mpas:read"]}, format="json")
        self.assertEqual(ok.status_code, 200)
        stored = ResearchAccessRequest.objects.get(pk=request.pk)
        self.assertEqual((stored.claim_lifetime_days, stored.token_lifetime_days), (1, 3), "omitted lifetimes use the service defaults")
        self.assertEqual(self.admin_api.post(f"{ADMIN_BASE}{request.pk}/approve/", {"granted_scopes": ["mpas:read"]}, format="json").status_code, 409)
        self.assertEqual(self.admin_api.post(f"{ADMIN_BASE}{request.pk}/reject/", {"admin_note": "late"}, format="json").status_code, 409)
        self.assertEqual(self.admin_api.post(f"{ADMIN_BASE}{uuid.uuid4()}/approve/", {"granted_scopes": ["mpas:read"]}, format="json").status_code, 404)

    def test_a_peer_admin_may_decide_another_admins_view_of_the_request(self):
        request = self.submit()
        self.assertEqual(self.approve(request, api=self.other_admin_api).status_code, 200)
        self.assertEqual(ResearchAccessRequest.objects.get(pk=request.pk).reviewed_by_id, self.other_admin.pk)

    # ---------- reject ----------
    def test_reject_requires_a_note_and_sends_a_generic_email_without_it(self):
        request = self.submit()
        for body in ({}, {"admin_note": ""}, {"admin_note": "   "}, {"admin_note": None}, {"admin_note": 5}):
            self.assertEqual(self.admin_api.post(f"{ADMIN_BASE}{request.pk}/reject/", body, format="json").status_code, 400)
        mail.outbox.clear()
        note = "INTERNAL: applicant looks like a competitor of partner X"
        response = self.admin_api.post(f"{ADMIN_BASE}{request.pk}/reject/", {"admin_note": note}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertTrue(response.json()["email_sent"])
        stored = ResearchAccessRequest.objects.get(pk=request.pk)
        self.assertEqual((stored.status, stored.admin_note), ("rejected", note))
        self.assertEqual(ResearchApiClaim.objects.count(), 0)
        self.assertEqual(ResearchApiClient.objects.count(), 0)
        (rejection,) = mail.outbox
        self.assertEqual(rejection.to, ["maria@example.invalid"])
        self.assertIn("not approved", rejection.body)
        for leak in (note, "INTERNAL", "competitor", "ppcc_", "ppcr_", "#"):
            self.assertNotIn(leak, rejection.subject + rejection.body)

    # ---------- admin notification email ----------
    def test_new_request_notifies_every_active_admin_with_a_safe_summary(self):
        request = self.submit()
        admin_mail = [m for m in mail.outbox if m.to and m.to[0] in {self.admin.email, self.other_admin.email}]
        self.assertEqual(sorted(m.to[0] for m in admin_mail), sorted([self.admin.email, self.other_admin.email]))
        self.assertEqual(len(mail.outbox), 2, "inactive admins, staff and the requester receive nothing")
        link = f"{FRONTEND}/dashboard/research-data-requests/{request.pk}"
        for message in admin_mail:
            self.assertIn(link, message.body)
            self.assertIn("Dr. Maria Reef", message.body)
            self.assertIn("Palawan State University", message.body)
            self.assertIn("mpas:read, spatial:read", message.body)
            for hidden in ("CONFIDENTIAL PURPOSE TEXT", "maria@example.invalid", "ppcc_", "ppcr_"):
                self.assertNotIn(hidden, message.body)
        notified = Notification.objects.filter(notification_type="research_access_request_submitted")
        self.assertEqual({n.recipient_user_id for n in notified}, {self.admin.pk, self.other_admin.pk})
        self.assertNotIn("maria@example.invalid", "".join(n.message for n in notified))
        # The in-app notification exposes the request id so the UI can open the request.
        listing = self.admin_api.get("/api/v1/notifications/")
        self.assertEqual(listing.status_code, 200, listing.content)
        items = [n for n in listing.json()["results"] if n["type"] == "research_access_request_submitted"]
        self.assertEqual([n["entityId"] for n in items], [str(request.pk)])
        independent = self.submit(organization=None)
        self.assertIn("Independent researcher", mail.outbox[-1].body)
        self.assertIsNotNone(independent)

    def test_email_failures_never_break_the_workflow_and_are_audited_safely(self):
        with patch("apps.research.emails.send_mail", side_effect=OSError("smtp down: secret-host")):
            self.assertEqual(self.anon.post(SUBMIT, self.payload(), format="json").status_code, 201)
            request = ResearchAccessRequest.objects.get()
            response = self.approve(request)
            self.assertEqual(response.status_code, 200)
            self.assertFalse(response.json()["email_sent"])
            self.assertEqual(response.json()["request"]["claim_email"], "failed")
            failed = AuditLog.objects.filter(action="research_access_email_failed", entity_id=request.pk)
            self.assertEqual({e.metadata["kind"] for e in failed}, {"admin_new_request", "claim"})
            self.assertNotIn("smtp down", "".join(f"{e.details}{e.metadata}" for e in failed))
        # Re-issue retries delivery and the Admin view reflects the newest outcome.
        reissue = self.admin_api.post(f"{ADMIN_BASE}{request.pk}/reissue-claim/", {}, format="json")
        self.assertEqual(reissue.status_code, 200)
        self.assertTrue(reissue.json()["email_sent"])
        self.assertEqual(reissue.json()["request"]["claim_email"], "sent")
        self.assertEqual(reissue.json()["request"]["claim"]["claims_issued"], 2)
        # An unconfigured frontend URL degrades to "email failed", never a 500.
        other = self.submit(requester_email="other@example.invalid")
        with override_settings(FRONTEND_BASE_URL=""):
            response = self.approve(other)
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json()["email_sent"])

    # ---------- re-issue ----------
    def test_reissue_sends_a_new_link_and_the_old_link_stops_working(self):
        request = self.submit()
        self.approve(request)
        old_secret = self.latest_claim_secret()
        response = self.admin_api.post(f"{ADMIN_BASE}{request.pk}/reissue-claim/", {}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        new_secret = self.latest_claim_secret()
        self.assertNotEqual(old_secret, new_secret)
        for needle in (new_secret, "ppcc_"):
            self.assertNotIn(needle, response.content.decode())
        self.assertEqual(self.redeem(old_secret).content, GENERIC_BODY)
        self.assertEqual(self.redeem(new_secret).status_code, 200)
        # Once claimed, a claim can no longer be re-issued.
        self.assertEqual(self.admin_api.post(f"{ADMIN_BASE}{request.pk}/reissue-claim/", {}, format="json").status_code, 409)
        pending = self.submit(requester_email="p@example.invalid")
        self.assertEqual(self.admin_api.post(f"{ADMIN_BASE}{pending.pk}/reissue-claim/", {}, format="json").status_code, 409)
        self.assertEqual(self.admin_api.post(f"{ADMIN_BASE}{uuid.uuid4()}/reissue-claim/", {}, format="json").status_code, 404)

    # ---------- claim redemption ----------
    def test_claim_redemption_returns_the_token_once_and_it_is_reusable_for_its_lifetime(self):
        request = self.submit()
        self.approve(request, granted_scopes=["mpas:read"], token_lifetime_days=7)
        secret = self.latest_claim_secret()
        response = self.redeem(secret)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response["Cache-Control"], "no-store")
        data = response.json()
        token = data["credential"]
        self.assertRegex(token, r"^ppcr_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$")
        self.assertEqual(set(data["client"]), {"name", "organization", "scopes", "token_prefix", "expires_at"})
        self.assertEqual(data["client"]["scopes"], ["mpas:read"])
        # The same credential works repeatedly: it is not consumed by use.
        headers = {"HTTP_AUTHORIZATION": f"Bearer {token}"}
        for _ in range(6):
            self.assertEqual(self.anon.get("/api/v1/research/mpas/", **headers).status_code, 200)
        self.assertEqual(self.anon.get("/api/v1/research/mpas.geojson", **headers).status_code, 403, "spatial:read was not granted")
        client = ResearchApiClient.objects.get(token_prefix=data["client"]["token_prefix"])
        self.assertEqual(client.status, "active")
        self.assertIsNotNone(client.last_used_at)
        self.assertEqual(ResearchApiAccessLog.objects.filter(research_client=client, status_code=200).count(), 6)
        # The claim itself is single-use.
        self.assertEqual(self.redeem(secret).content, GENERIC_BODY)
        self.assertEqual(self.anon.get("/api/v1/research/mpas/", **headers).status_code, 200)
        detail = self.admin_api.get(f"{ADMIN_BASE}{request.pk}/").json()
        self.assertEqual(detail["claim"]["state"], "claimed")
        self.assertEqual(detail["credential"]["token_prefix"], client.token_prefix)
        self.assertEqual(detail["credential"]["effective_status"], "active")
        self.assertNotIn(token, str(detail))

    def test_token_lifetime_starts_at_redemption_not_approval(self):
        request = self.submit()
        self.approve(request, claim_lifetime_days=3, token_lifetime_days=7)
        approved_at = ResearchAccessRequest.objects.get(pk=request.pk).reviewed_at
        redeem_time = approved_at + timedelta(days=2)
        with patch("django.utils.timezone.now", return_value=redeem_time):
            response = self.redeem(self.latest_claim_secret())
        self.assertEqual(response.status_code, 200, response.content)
        client = ResearchApiClient.objects.get(token_prefix=response.json()["client"]["token_prefix"])
        self.assertEqual(client.created_at, redeem_time)
        self.assertEqual(client.expires_at, redeem_time + timedelta(days=7))
        self.assertNotEqual(client.expires_at, approved_at + timedelta(days=7))

    def test_every_unredeemable_claim_returns_a_byte_identical_generic_400(self):
        request = self.submit()
        self.approve(request, claim_lifetime_days=1)
        secret = self.latest_claim_secret()
        approved_at = ResearchAccessRequest.objects.get(pk=request.pk).reviewed_at
        tampered = secret[:-1] + ("A" if secret[-1] != "A" else "B")
        responses = {
            "unknown": self.redeem(f"ppcc_{'e' * 12}_{secret.split('_', 2)[2]}"),
            "wrong-secret": self.redeem(tampered),
            "malformed": self.redeem("ppcc_garbage"),
            "api-token-as-claim": self.redeem(f"ppcr_{'a' * 12}_{'B' * 43}"),
            "empty": self.redeem(""),
            "missing-key": self.anon.post(REDEEM, {}, format="json"),
            "non-string": self.anon.post(REDEEM, {"claim": 5}, format="json"),
            "extra-key": self.anon.post(REDEEM, {"claim": secret, "extra": 1}, format="json"),
            "list-body": self.anon.post(REDEEM, [secret], format="json"),
            "bad-json": self.anon.post(REDEEM, "{not json", content_type="application/json"),
            "wrong-content-type": self.anon.post(REDEEM, "claim=x", content_type="text/plain"),
        }
        with patch("django.utils.timezone.now", return_value=approved_at + timedelta(days=2)):
            responses["expired"] = self.redeem(secret)
        # Invalidated by re-issue, and used.
        self.admin_api.post(f"{ADMIN_BASE}{request.pk}/reissue-claim/", {}, format="json")
        responses["invalidated"] = self.redeem(secret)
        fresh = self.latest_claim_secret()
        self.assertEqual(self.redeem(fresh).status_code, 200)
        responses["used"] = self.redeem(fresh)
        rejected = self.submit(requester_email="r@example.invalid")
        self.admin_api.post(f"{ADMIN_BASE}{rejected.pk}/reject/", {"admin_note": "no"}, format="json")
        responses["rejected-request"] = self.redeem(f"ppcc_{'d' * 12}_{'C' * 43}")
        for name, response in responses.items():
            self.assertEqual(response.status_code, 400, name)
            self.assertEqual(response.content, GENERIC_BODY, name)
        self.assertEqual(len({(r.status_code, r.content) for r in responses.values()}), 1)
        self.assertEqual(self.anon.get(REDEEM).status_code, 405)

    def test_claim_secret_only_travels_in_the_request_body(self):
        request = self.submit()
        self.approve(request)
        secret = self.latest_claim_secret()
        self.assertNotIn("ppcc_", REDEEM)
        self.assertEqual(self.anon.get(f"{REDEEM}{secret}/").status_code, 404)
        self.assertEqual(self.anon.get(f"{REDEEM}?claim={secret}").status_code, 405)
        self.assertEqual(self.anon.post(f"{REDEEM}?claim={secret}", {}, format="json").content, GENERIC_BODY)
        self.assertEqual(self.redeem(secret).status_code, 200)

    # ---------- no accidental logging ----------
    def test_no_claim_secret_or_api_token_is_logged_audited_or_stored(self):
        captured = []
        original = logging.Logger.handle

        def capture(logger, record):
            captured.append(record.getMessage())
            return original(logger, record)

        with patch.object(logging.Logger, "handle", capture):
            request = self.submit()
            self.approve(request)
            secret = self.latest_claim_secret()
            self.redeem(secret[:-1] + ("A" if secret[-1] != "A" else "B"))
            token = self.redeem(secret).json()["credential"]
            self.redeem(secret)
            self.admin_api.get(f"{ADMIN_BASE}{request.pk}/")
            self.admin_api.get(ADMIN_BASE)
            with patch("apps.research.emails.send_mail", side_effect=OSError("boom")):
                self.admin_api.post(f"{ADMIN_BASE}{self.submit(requester_email='z@example.invalid').pk}/reject/", {"admin_note": "n"}, format="json")
        secret_part, token_part = secret.split("_", 2)[2], token.split("_", 2)[2]
        claim = ResearchApiClaim.objects.get(request_id=request.pk)
        client = ResearchApiClient.objects.get(pk=claim.research_client_id)
        # The credential tables legitimately hold the HASHES (never the plaintext), so they are
        # checked for plaintext only; hashes must not leak anywhere else.
        credential_rows = "".join([
            row_json("research_access_requests", "request_id", request.pk),
            row_json("research_api_claims", "claim_id", claim.pk),
            row_json("research_api_clients", "research_client_id", client.pk),
        ])
        elsewhere = "".join([
            "".join(f"{a.details}{a.target_label}{a.metadata}" for a in AuditLog.objects.all()),
            "".join(f"{n.title}{n.message}" for n in Notification.objects.all()),
            "".join(f"{log.path}{log.user_agent}" for log in ResearchApiAccessLog.objects.all()),
            "\n".join(captured),
        ])
        for needle in (secret, secret_part, token, token_part):
            self.assertNotIn(needle, credential_rows + elsewhere, needle[:14])
        for needle in (claim.claim_hash, client.token_hash):
            self.assertNotIn(needle, elsewhere, "a stored hash leaked outside the credential tables")
        self.assertRegex(credential_rows, claim.claim_hash)
        self.assertIsNone(re.search(r"ppc[cr]_[0-9a-f]{12}_[A-Za-z0-9_-]{20,}", credential_rows + elsewhere))
        self.assertNotIn("boom", "\n".join(captured), "exception text is not logged")

    # ---------- email content rules across the whole flow ----------
    def test_no_email_in_the_flow_ever_contains_an_api_token(self):
        request = self.submit()
        self.approve(request)
        token = self.redeem(self.latest_claim_secret()).json()["credential"]
        rejected = self.submit(requester_email="r2@example.invalid")
        self.admin_api.post(f"{ADMIN_BASE}{rejected.pk}/reject/", {"admin_note": "no"}, format="json")
        self.assertGreaterEqual(len(mail.outbox), 4)
        for message in mail.outbox:
            self.assertNotIn("ppcr_", message.subject + message.body)
            self.assertNotIn(token, message.body)
