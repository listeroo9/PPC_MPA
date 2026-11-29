"""Phase 2D-D: browser HTTP-cache protection for the API (apps.core.middleware.ApiCachePolicyMiddleware).

Two layers:
* unit tests of the middleware on synthetic responses (no database);
* end-to-end checks through the real URL configuration, views, authentication and exception handling on the isolated `test_`
  database (RUN_DATABASE_TESTS=true): Admin, Staff, identity, login/MFA/refresh/logout, errors, Research API and public endpoints.
"""

import uuid

from django.contrib.auth.hashers import make_password
from django.core.cache import cache
from django.http import HttpResponse, JsonResponse
from django.test import RequestFactory, SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from apps.identity.services import issue_login_tokens

from .middleware import SENSITIVE_CACHE_CONTROL, ApiCachePolicyMiddleware

SENSITIVE = "private, no-store"
UUID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"


def run(method, path, response):
    request = getattr(RequestFactory(), method.lower())(path)
    return ApiCachePolicyMiddleware(lambda _request: response)(request)


class MiddlewareUnitTests(SimpleTestCase):
    def test_sensitive_api_responses_get_private_no_store_for_every_status_and_method(self):
        self.assertEqual(SENSITIVE_CACHE_CONTROL, SENSITIVE)
        for method in ("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"):
            for status in (200, 201, 204, 400, 401, 403, 404, 409, 429, 500, 503):
                with self.subTest(method=method, status=status):
                    response = run(method, "/api/v1/mpas/", HttpResponse(status=status))
                    self.assertEqual(response["Cache-Control"], SENSITIVE)
                    self.assertEqual(response["Pragma"], "no-cache")

    def test_an_existing_no_store_policy_is_kept_exactly(self):
        for value in ("no-store", "private, no-store", "no-cache, no-store, must-revalidate"):
            response = HttpResponse()
            response["Cache-Control"] = value
            self.assertEqual(run("GET", "/api/v1/research/mpas/", response)["Cache-Control"], value)

    def test_a_weaker_policy_on_a_sensitive_endpoint_is_replaced(self):
        for value in ("public, max-age=600", "max-age=60", "private", "no-cache"):
            response = HttpResponse()
            response["Cache-Control"] = value
            self.assertEqual(run("GET", "/api/v1/auth/me/", response)["Cache-Control"], SENSITIVE, value)

    def test_an_existing_pragma_is_not_rewritten(self):
        response = HttpResponse()
        response["Pragma"] = "no-cache"
        response["Cache-Control"] = "no-store"
        result = run("POST", "/api/v1/public/research-access/requests/", response)
        self.assertEqual((result["Cache-Control"], result["Pragma"]), ("no-store", "no-cache"))

    def test_intentionally_public_reads_are_left_unchanged(self):
        for path in (
            "/api/v1/health/",
            "/api/v1/system-settings/public/",
            "/api/v1/public/mpas/",
            "/api/v1/public/incidents/",
            f"/api/v1/public/mpas/{UUID}/incidents/",
            "/api/v1/public/meat-effectiveness/",
            f"/api/v1/public/mpas/{UUID}/meat-effectiveness/",
        ):
            for method in ("GET", "HEAD"):
                with self.subTest(path=path, method=method):
                    response = run(method, path, JsonResponse({}))
                    self.assertFalse(response.has_header("Cache-Control"))
                    self.assertFalse(response.has_header("Pragma"))

    def test_public_looking_but_sensitive_paths_are_protected(self):
        for method, path in (
            ("POST", "/api/v1/public/mpas/"),                         # a write is never public
            ("GET", "/api/v1/public/mpas/not-a-uuid/incidents/"),   # not an exact public route
            ("GET", "/api/v1/public/research-access/catalog/"),     # research access: its own no-store policy
            ("GET", f"/api/v1/public/mpas/{UUID}/ordinance/"),       # legal information must disappear at once when disclosure is disabled
            ("GET", "/api/v1/system-settings/"),                    # the Admin settings, not the public subset
            ("GET", "/api/v1/public/mpas/?x=1"),                     # query strings do not change the decision...
        ):
            with self.subTest(method=method, path=path):
                response = run(method, path, JsonResponse({}))
                if path.startswith("/api/v1/public/mpas/?"):
                    self.assertFalse(response.has_header("Cache-Control"), "...a public read stays public with a query string")
                else:
                    self.assertEqual(response["Cache-Control"], SENSITIVE)

    def test_non_api_paths_are_untouched(self):
        for path in ("/", "/static/app.js", "/admin/"):
            self.assertFalse(run("GET", path, HttpResponse()).has_header("Cache-Control"), path)


# ---------------------------------------------------------------------------- real views (isolated test database)
from apps.research.test_access_requests import DATABASE_TESTS, make_user  # noqa: E402


@DATABASE_TESTS
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY="cache-policy-tests-hmac-key")
class ApiCachePolicyIntegrationTests(TestCase):
    def setUp(self):
        cache.clear()
        self.admin = make_user("admin", f"cache-admin-{uuid.uuid4().hex[:6]}")
        self.staff = make_user("staff", f"cache-staff-{uuid.uuid4().hex[:6]}")
        self.anon = APIClient()

    def client_for(self, user):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(user)['access']}")
        return api

    def assertSensitive(self, response, label):
        self.assertEqual(response["Cache-Control"], SENSITIVE, f"{label} ({response.status_code})")
        self.assertEqual(response["Pragma"], "no-cache", label)

    def test_admin_and_staff_responses_success_and_denial(self):
        admin, staff = self.client_for(self.admin), self.client_for(self.staff)
        for path in ("/api/v1/auth/me/", "/api/v1/mpas/", "/api/v1/notifications/", "/api/v1/approvals/", "/api/v1/auth/users/", "/api/v1/system-settings/"):
            response = admin.get(path)
            self.assertEqual(response.status_code, 200, path)
            self.assertSensitive(response, f"Admin {path}")
        for path in ("/api/v1/auth/me/", "/api/v1/mpas/", "/api/v1/notifications/"):
            response = staff.get(path)
            self.assertEqual(response.status_code, 200, path)
            self.assertSensitive(response, f"Staff {path}")
        denied = staff.get("/api/v1/auth/users/")
        self.assertEqual(denied.status_code, 403, "authorization unchanged: Staff cannot manage users")
        self.assertSensitive(denied, "Staff -> Admin route 403")

    def test_unauthenticated_and_invalid_credentials_and_unknown_routes(self):
        self.assertEqual(self.anon.get("/api/v1/auth/me/").status_code, 401)
        self.assertSensitive(self.anon.get("/api/v1/auth/me/"), "anonymous /auth/me/")
        bad = APIClient()
        bad.credentials(HTTP_AUTHORIZATION="Bearer not-a-token")
        self.assertEqual(bad.get("/api/v1/mpas/").status_code, 401)
        self.assertSensitive(bad.get("/api/v1/mpas/"), "invalid token")
        unknown = self.anon.get("/api/v1/does-not-exist/")
        self.assertEqual(unknown.status_code, 404)
        self.assertSensitive(unknown, "unknown API route")

    def test_login_mfa_refresh_and_logout(self):
        password = "Cache-Policy-Test-Pass-1!"
        user = make_user("admin", f"cache-login-{uuid.uuid4().hex[:6]}", password_hash=make_password(password))
        wrong = self.anon.post("/api/v1/auth/login/", {"email": user.email, "password": "wrong"}, format="json")
        self.assertIn(wrong.status_code, (400, 401))
        self.assertSensitive(wrong, "login failure")
        challenge = self.anon.post("/api/v1/auth/login/", {"email": user.email, "password": password}, format="json")
        self.assertEqual(challenge.status_code, 200, challenge.content)
        self.assertSensitive(challenge, "login challenge")
        verify = self.anon.post("/api/v1/auth/login/verify/", {"challenge_id": challenge.json()["challenge_id"], "otp": "000000"}, format="json")
        self.assertIn(verify.status_code, (400, 401))
        self.assertSensitive(verify, "MFA verify failure")
        tokens = issue_login_tokens(user)
        refreshed = self.anon.post("/api/v1/auth/refresh/", {"refresh": tokens["refresh"]}, format="json")
        self.assertEqual(refreshed.status_code, 200)
        self.assertIn("access", refreshed.json())
        self.assertSensitive(refreshed, "refresh issues tokens")
        self.assertSensitive(self.anon.post("/api/v1/auth/refresh/", {"refresh": "garbage"}, format="json"), "refresh failure")
        session = APIClient()
        session.credentials(HTTP_AUTHORIZATION=f"Bearer {refreshed.json()['access']}")
        logout = session.post("/api/v1/auth/logout/", {"refresh": refreshed.json()["refresh"]}, format="json")
        self.assertEqual(logout.status_code, 205, "existing logout contract (Reset Content) unchanged")
        self.assertSensitive(logout, "logout")

    def test_research_api_policies_are_preserved(self):
        research = self.anon.get("/api/v1/research/mpas/", HTTP_AUTHORIZATION="Bearer ppcr_000000000000_" + "x" * 43)
        self.assertEqual(research.status_code, 401)
        self.assertEqual(research["Cache-Control"], "private, no-store")
        self.assertIn("Authorization", research["Vary"], "the research Vary header is kept")
        catalog = self.anon.get("/api/v1/public/research-access/catalog/")
        self.assertEqual(catalog["Cache-Control"], "no-store", "existing research-access policy kept exactly")
        status = self.anon.post("/api/v1/public/research-access/requests/status/", {"reference": str(uuid.uuid4()), "status_code": "x"}, format="json")
        self.assertEqual((status.status_code, status["Cache-Control"]), (404, "no-store"))
        clients = self.client_for(self.admin).get("/api/v1/admin/research-api-clients/")
        self.assertEqual((clients.status_code, clients["Cache-Control"]), (200, "no-store"))
        self.assertEqual(self.client_for(self.staff).get("/api/v1/admin/research-api-clients/").status_code, 403)

    def test_public_endpoints_keep_their_existing_behaviour(self):
        for path in ("/api/v1/health/", "/api/v1/system-settings/public/", "/api/v1/public/mpas/", "/api/v1/public/incidents/", "/api/v1/public/meat-effectiveness/"):
            with self.subTest(path=path):
                response = self.anon.get(path)
                self.assertEqual(response.status_code, 200, path)
                self.assertFalse(response.has_header("Cache-Control"), f"{path}: no cache header added")
                # The same public content for a signed-in user (it is user-independent).
                self.assertEqual(self.client_for(self.staff).get(path).content, response.content, path)
