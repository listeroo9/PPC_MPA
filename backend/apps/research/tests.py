import json
import logging
import os
import re
import unittest
import uuid
from datetime import timedelta
from unittest.mock import patch

from django.core.cache import cache
from django.core.exceptions import ImproperlyConfigured
from django.db import connection
from django.test import SimpleTestCase, TestCase, override_settings
from django.urls import include, path
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.test import APIClient

from apps.domain.models import AuditLog, ResearchApiAccessLog, ResearchApiClient, Role, User
from apps.identity.services import issue_login_tokens

from .permissions import RequireResearchScope
from .principal import ResearchPrincipal
from .scopes import (
    ALLOWED_RESEARCH_SCOPES,
    MPAS_READ,
    SPATIAL_READ,
    InvalidResearchScope,
    normalize_research_scopes,
)
from .services import (
    ResearchClientPermissionError,
    ResearchClientStateError,
    ResearchClientValidationError,
    authenticate_research_token,
    issue_research_client,
    revoke_research_client,
    rotate_research_client,
)
from .throttles import ResearchClientRateThrottle
from .tokens import digest_research_token, generate_research_token, parse_research_token_prefix
from .views import ResearchAPIView

TEST_HMAC_KEY = "research-tests-hmac-key-not-for-production"
PROBE_PATH = "/api/v1/research/_test/mpas/"
SPATIAL_PROBE_PATH = "/api/v1/research/_test/spatial/"


# --- Test-only probe endpoints (no domain data; not shipped in urls.py) ---
class _MpasProbeView(ResearchAPIView):
    required_research_scope = MPAS_READ
    research_target_kind = "mpa"

    def get(self, request):
        self.research_result_count = 0
        return Response({"client_id": str(request.user.client_id), "results": []})


class _SpatialProbeView(ResearchAPIView):
    required_research_scope = SPATIAL_READ
    research_target_kind = "mpa"

    def get(self, request):
        return Response({"results": []})


urlpatterns = [
    path("api/v1/research/_test/mpas/", _MpasProbeView.as_view()),
    path("api/v1/research/_test/spatial/", _SpatialProbeView.as_view()),
    path("", include("config.urls")),
]


@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=TEST_HMAC_KEY)
class ResearchTokenPrimitiveTests(SimpleTestCase):
    def test_token_format_prefix_and_entropy(self):
        tokens = [generate_research_token() for _ in range(64)]
        for generated in tokens:
            self.assertRegex(generated.plaintext, r"^ppcr_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$")
            self.assertEqual(parse_research_token_prefix(generated.plaintext), generated.prefix)
            secret = generated.plaintext.split("_", 2)[2]
            self.assertEqual(len(secret), 43)  # 32 random bytes = 256 bits
            self.assertRegex(generated.digest, r"^[0-9a-f]{64}$")
            self.assertNotIn(secret, generated.digest)
            self.assertNotIn(generated.plaintext, repr(generated))
        self.assertEqual(len({t.plaintext for t in tokens}), len(tokens))
        self.assertEqual(len({t.prefix for t in tokens}), len(tokens))

    def test_digest_is_keyed_and_deterministic(self):
        generated = generate_research_token()
        self.assertEqual(digest_research_token(generated.plaintext), generated.digest)
        with override_settings(RESEARCH_API_TOKEN_HMAC_KEY="a-different-server-key"):
            self.assertNotEqual(digest_research_token(generated.plaintext), generated.digest)

    def test_malformed_tokens_have_no_prefix(self):
        for raw in ["", "ppcr_", "ppcr_ABCDEF012345_" + "a" * 43, "ppcr_0123456789ab_short",
                    "Bearer ppcr_0123456789ab_" + "a" * 43, "eyJhbGciOiJIUzI1NiJ9.x.y", None]:
            self.assertIsNone(parse_research_token_prefix(raw))

    def test_scope_validation_rejects_write_and_unknown_scopes(self):
        self.assertEqual(
            normalize_research_scopes(["spatial:read", "mpas:read", "mpas:read"]),
            ["mpas:read", "spatial:read"],
        )
        for bad in [[], ["mpas:write"], ["incidents:read"], "mpas:read", [None], None]:
            with self.assertRaises(InvalidResearchScope):
                normalize_research_scopes(bad)
        self.assertEqual(
            ALLOWED_RESEARCH_SCOPES,
            {"mpas:read", "spatial:read", "ordinances:read", "ecosystems:read", "effectiveness:read", "incident-stats:read"},
        )
        self.assertFalse(any(not scope.endswith(":read") for scope in ALLOWED_RESEARCH_SCOPES))

    def test_scope_permission_factory_and_read_only_view_guards(self):
        self.assertEqual(RequireResearchScope("mpas:read").fixed_scope, "mpas:read")
        with self.assertRaises(ValueError):
            RequireResearchScope("mpas:write")
        with self.assertRaises(ImproperlyConfigured):
            type("BadScopeView", (ResearchAPIView,), {"required_research_scope": "users:read"})
        with self.assertRaises(ImproperlyConfigured):
            type("WritableView", (ResearchAPIView,), {"http_method_names": ["get", "post"]})

    def test_principal_is_not_a_dashboard_user_and_carries_no_token(self):
        principal = ResearchPrincipal(
            client_id=uuid.uuid4(), client_name="Lab", organization="Uni",
            token_prefix="0123456789ab", scopes=frozenset({"mpas:read"}),
        )
        self.assertTrue(principal.is_authenticated)
        self.assertIsNone(principal.role_code)
        self.assertNotEqual(principal.status, "active")
        self.assertTrue(principal.has_scope("mpas:read"))
        self.assertFalse(principal.has_scope("spatial:read"))
        self.assertNotIsInstance(principal, User)

    def test_client_throttle_is_keyed_per_research_client(self):
        principal = ResearchPrincipal(
            client_id=uuid.uuid4(), client_name="Lab", organization="Uni",
            token_prefix="0123456789ab", scopes=frozenset({"mpas:read"}),
        )
        request = type("Req", (), {"user": principal})()
        key = ResearchClientRateThrottle().get_cache_key(request, None)
        self.assertIn(str(principal.client_id), key)
        self.assertIn("research_api", key)
        request.user = None
        self.assertIsNone(ResearchClientRateThrottle().get_cache_key(request, None))


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(ROOT_URLCONF="apps.research.tests", RESEARCH_API_TOKEN_HMAC_KEY=TEST_HMAC_KEY)
class ResearchCredentialIntegrationTests(TestCase):
    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        now = timezone.now()
        self.admin = self._user("admin", "research-admin")
        self.staff = self._user("staff", "research-staff")
        self.client = APIClient()
        issued = issue_research_client(
            actor=self.admin,
            name="Reef Ecology Lab",
            organization="Palawan State University",
            contact_email="lab@example.invalid",
            purpose="Coral reef monitoring study",
            scopes=["mpas:read"],
            expires_at=now + timedelta(days=30),
        )
        self.research_client = issued.client
        self.token = issued.token
        self.secret = self.token.split("_", 2)[2]

    def _user(self, role_code, label):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(),
            role=Role.objects.get(role_code=role_code),
            email=f"{label}-{uuid.uuid4().hex[:8]}@example.invalid",
            display_name=label,
            password_hash=None,
            status="active",
            must_change_password=False,
            created_at=now,
            updated_at=now,
        )

    def _get(self, path=PROBE_PATH, token=None, **extra):
        headers = {"HTTP_AUTHORIZATION": f"Bearer {token or self.token}"}
        headers.update(extra)
        return self.client.get(path, **headers)

    def _row_json(self, table, key_column, key_value):
        with connection.cursor() as cursor:
            cursor.execute(
                f"SELECT row_to_json(t)::text FROM {table} t WHERE {key_column} = %s",
                [key_value],
            )
            return cursor.fetchone()[0]

    # ---- Generation / storage ----
    def test_plaintext_is_returned_once_and_never_persisted(self):
        self.assertTrue(self.token.startswith(f"ppcr_{self.research_client.token_prefix}_"))
        stored = ResearchApiClient.objects.get(pk=self.research_client.pk)
        self.assertEqual(stored.token_hash, digest_research_token(self.token))
        self.assertRegex(stored.token_hash, r"^[0-9a-f]{64}$")
        self.assertEqual(stored.scopes, ["mpas:read"])
        self.assertEqual(stored.created_by_id, self.admin.pk)
        row = self._row_json("research_api_clients", "research_client_id", stored.pk)
        self.assertNotIn(self.token, row)
        self.assertNotIn(self.secret, row)
        audit = AuditLog.objects.get(entity_id=stored.pk, action="research_client_issued")
        audit_text = json.dumps(audit.metadata) + (audit.details or "")
        self.assertNotIn(self.secret, audit_text)
        self.assertNotIn(stored.token_hash, audit_text)
        self.assertEqual(audit.metadata["token_prefix"], stored.token_prefix)

    def test_only_active_admin_may_issue_or_revoke(self):
        with self.assertRaises(ResearchClientPermissionError):
            issue_research_client(
                actor=self.staff, name="x", organization="y", contact_email="z@example.invalid",
                purpose="p", scopes=["mpas:read"],
            )
        with self.assertRaises(ResearchClientPermissionError):
            revoke_research_client(actor=self.staff, client_id=self.research_client.pk)
        with self.assertRaises(ResearchClientValidationError):
            issue_research_client(
                actor=self.admin, name="x", organization="y", contact_email="z@example.invalid",
                purpose="p", scopes=["mpas:write"],
            )
        with self.assertRaises(ResearchClientValidationError):
            issue_research_client(
                actor=self.admin, name="x", organization="y", contact_email="z@example.invalid",
                purpose="p", scopes=["mpas:read"], expires_at=timezone.now() - timedelta(minutes=1),
            )

    def test_no_researcher_dashboard_role_exists(self):
        self.assertEqual(set(Role.objects.values_list("role_code", flat=True)), {"admin", "staff"})

    # ---- Authentication ----
    def test_valid_token_authenticates_and_scope_allows(self):
        response = self._get()
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["client_id"], str(self.research_client.pk))

    def test_missing_credential_is_401_with_bearer_challenge(self):
        response = self.client.get(PROBE_PATH)
        self.assertEqual(response.status_code, 401)
        self.assertIn("Bearer", response["WWW-Authenticate"])

    def test_bad_secret_unknown_prefix_and_malformed_are_identical_generic_401(self):
        tampered = self.token[:-1] + ("A" if self.token[-1] != "A" else "B")
        unknown = f"ppcr_{'f' * 12}_{self.secret}"
        bodies = set()
        for token in [tampered, unknown, "ppcr_garbage", "not-a-token"]:
            response = self._get(token=token)
            self.assertEqual(response.status_code, 401, token)
            bodies.add(response.content)
        self.assertEqual(len(bodies), 1)
        self.assertIn(b"Invalid or inactive research API credential", bodies.pop())

    def test_revoked_token_fails_immediately(self):
        self.assertEqual(self._get().status_code, 200)
        revoke_research_client(actor=self.admin, client_id=self.research_client.pk, reason="Study ended")
        response = self._get()
        self.assertEqual(response.status_code, 401)
        self.assertIn(b"Invalid or inactive research API credential", response.content)
        with self.assertRaises(ResearchClientStateError):
            revoke_research_client(actor=self.admin, client_id=self.research_client.pk)

    def test_expired_token_fails_and_null_expiry_never_expires(self):
        past = timezone.now() - timedelta(days=1)
        ResearchApiClient.objects.filter(pk=self.research_client.pk).update(
            created_at=past - timedelta(days=1), expires_at=past
        )
        self.assertEqual(self._get().status_code, 401)
        ResearchApiClient.objects.filter(pk=self.research_client.pk).update(expires_at=None)
        self.assertEqual(self._get().status_code, 200)

    def test_valid_client_missing_scope_is_403_not_401(self):
        response = self._get(path=SPATIAL_PROBE_PATH)
        self.assertEqual(response.status_code, 403, response.content)
        self.assertIn(b"scope", response.content)

    def test_research_views_are_read_only(self):
        response = self.client.post(PROBE_PATH, {}, format="json", HTTP_AUTHORIZATION=f"Bearer {self.token}")
        self.assertEqual(response.status_code, 405)
        self.assertEqual(self.client.head(PROBE_PATH, HTTP_AUTHORIZATION=f"Bearer {self.token}").status_code, 200)

    def test_credentials_in_query_string_are_refused_and_not_logged(self):
        response = self.client.get(f"{PROBE_PATH}?api_key={self.token}")
        self.assertEqual(response.status_code, 400)
        self.assertNotIn(self.token.encode(), response.content)
        self.assertEqual(ResearchApiAccessLog.objects.count(), 0)

    # ---- Separation from dashboard JWT ----
    def test_research_token_cannot_use_operational_endpoints(self):
        for path in ["/api/v1/mpas/", "/api/v1/auth/me/", "/api/v1/audit-logs/", "/api/v1/auth/users/"]:
            response = self._get(path=path)
            self.assertIn(response.status_code, {401, 403}, path)
            self.assertNotIn(self.token.encode(), response.content)

    def test_dashboard_jwt_cannot_use_research_endpoints_and_jwt_still_works(self):
        for user in (self.admin, self.staff):
            access = issue_login_tokens(user)["access"]
            self.assertEqual(
                self.client.get("/api/v1/mpas/", HTTP_AUTHORIZATION=f"Bearer {access}").status_code,
                200,
            )
            self.assertEqual(
                self.client.get(PROBE_PATH, HTTP_AUTHORIZATION=f"Bearer {access}").status_code,
                401,
            )

    def test_staff_jwt_still_cannot_reach_admin_endpoint(self):
        access = issue_login_tokens(self.staff)["access"]
        self.assertEqual(
            self.client.get("/api/v1/audit-logs/", HTTP_AUTHORIZATION=f"Bearer {access}").status_code,
            403,
        )

    # ---- last_used_at ----
    def test_last_used_at_is_set_and_coalesced(self):
        self.assertIsNone(ResearchApiClient.objects.get(pk=self.research_client.pk).last_used_at)
        self._get()
        first = ResearchApiClient.objects.get(pk=self.research_client.pk).last_used_at
        self.assertIsNotNone(first)
        self._get()
        self.assertEqual(ResearchApiClient.objects.get(pk=self.research_client.pk).last_used_at, first)
        stale = timezone.now() - timedelta(minutes=5)
        ResearchApiClient.objects.filter(pk=self.research_client.pk).update(last_used_at=stale)
        self._get()
        self.assertGreater(ResearchApiClient.objects.get(pk=self.research_client.pk).last_used_at, stale)

    def test_failed_authentication_does_not_touch_last_used_at(self):
        self._get(token=self.token[:-1] + "A" if self.token[-1] != "A" else self.token[:-1] + "B")
        self.assertIsNone(ResearchApiClient.objects.get(pk=self.research_client.pk).last_used_at)

    # ---- Access log ----
    def test_access_log_records_metadata_without_credentials(self):
        self._get(HTTP_USER_AGENT="QGIS/3.34", REMOTE_ADDR="10.1.2.3")
        self._get(path=SPATIAL_PROBE_PATH)
        logs = list(ResearchApiAccessLog.objects.order_by("requested_at"))
        self.assertEqual([log.status_code for log in logs], [200, 403])
        ok = logs[0]
        self.assertEqual(ok.research_client_id, self.research_client.pk)
        self.assertEqual((ok.method, ok.path, ok.scope, ok.result_count), ("GET", PROBE_PATH, "mpas:read", 0))
        self.assertEqual((ok.ip_address, ok.user_agent), ("10.1.2.3", "QGIS/3.34"))
        self.assertEqual(logs[1].scope, "spatial:read")
        for log in logs:
            row = self._row_json("research_api_access_logs", "access_log_id", log.pk)
            for secret_material in (self.token, self.secret, self.research_client.token_hash, "Bearer"):
                self.assertNotIn(secret_material, row)

    def test_unauthenticated_requests_are_not_attributed_in_access_log(self):
        self._get(token="ppcr_" + "0" * 12 + "_" + "a" * 43)
        self.client.get(PROBE_PATH)
        self.assertEqual(ResearchApiAccessLog.objects.count(), 0)

    # ---- Log / error leakage ----
    def test_token_never_appears_in_logs_or_error_responses(self):
        captured = []
        original_handle = logging.Logger.handle

        def capture(logger, record):
            captured.append(record.getMessage())
            return original_handle(logger, record)

        tampered = self.token[:-1] + ("A" if self.token[-1] != "A" else "B")
        with patch.object(logging.Logger, "handle", capture):
            responses = [
                self._get(),
                self._get(token=tampered),
                self._get(path=SPATIAL_PROBE_PATH),
                self._get(path="/api/v1/mpas/"),
                self.client.get(f"{PROBE_PATH}?token={self.token}"),
            ]
        for response in responses:
            self.assertNotIn(self.secret.encode(), response.content)
        joined = "\n".join(captured)
        self.assertNotIn(self.secret, joined)
        self.assertNotIn(tampered.split("_", 2)[2], joined)
        self.assertIsNone(re.search(r"ppcr_[0-9a-f]{12}_[A-Za-z0-9_-]{20,}", joined))

    # ---- Rotation ----
    def test_rotation_issues_new_secret_and_revokes_old(self):
        rotated = rotate_research_client(actor=self.admin, client_id=self.research_client.pk)
        self.assertNotEqual(rotated.token, self.token)
        self.assertEqual(rotated.client.rotated_from_client_id, self.research_client.pk)
        self.assertEqual(rotated.client.scopes, ["mpas:read"])
        self.assertEqual(rotated.client.expires_at, self.research_client.expires_at)
        old = ResearchApiClient.objects.get(pk=self.research_client.pk)
        self.assertEqual(old.status, "revoked")
        self.assertIsNotNone(old.revoked_at)
        self.assertEqual(self._get().status_code, 401)
        self.assertEqual(self._get(token=rotated.token).status_code, 200)
        self.assertIsNone(authenticate_research_token(self.token))
        with self.assertRaises(ResearchClientStateError):
            rotate_research_client(actor=self.admin, client_id=self.research_client.pk)
