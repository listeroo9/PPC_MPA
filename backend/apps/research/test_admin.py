import os
import unittest
import uuid
from datetime import timedelta

from django.core.cache import cache
from django.db import connection
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import AuditLog, ResearchApiAccessLog, ResearchApiClient, Role, User
from apps.identity.services import issue_login_tokens

from .services import (
    ResearchClientStateError,
    authenticate_research_token,
    issue_research_client,
    rotate_research_client,
)

BASE = "/api/v1/admin/research-api-clients/"
TEST_HMAC_KEY = "research-admin-tests-hmac-key"


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=TEST_HMAC_KEY)
class ResearchClientAdminApiTests(TestCase):
    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        self.admin = self._user("admin", "admin-a")
        self.other_admin = self._user("admin", "admin-b")
        self.staff = self._user("staff", "staff")
        self.api = APIClient()
        self.payload = {
            "name": "PSU Marine Biology Research Team",
            "organization": "Palawan State University",
            "contact_email": "marinebio@example.invalid",
            "purpose": "Reef monitoring comparison",
            "scopes": ["spatial:read", "mpas:read"],
            "expires_at": (timezone.now() + timedelta(days=90)).isoformat(),
        }

    def _user(self, role_code, label):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(),
            role=Role.objects.get(role_code=role_code),
            email=f"r2-{label}-{uuid.uuid4().hex[:8]}@example.invalid",
            display_name=f"R2 {label}",
            password_hash=None,
            status="active",
            must_change_password=False,
            created_at=now,
            updated_at=now,
        )

    def _as(self, user):
        self.api.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(user)['access']}")

    def _create(self, user=None, **overrides):
        self._as(user or self.admin)
        return self.api.post(BASE, {**self.payload, **overrides}, format="json")

    def _assert_no_secret_material(self, response, *secrets):
        body = response.content.decode()
        self.assertNotIn("token_hash", body)
        for value in secrets:
            if value:
                self.assertNotIn(value, body)

    # ---- Create ----
    def test_admin_creates_and_receives_secret_once(self):
        response = self._create()
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response["Cache-Control"], "no-store")
        data = response.json()
        credential = data["credential"]
        self.assertRegex(credential, r"^ppcr_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$")
        client = data["client"]
        self.assertEqual(client["scopes"], ["mpas:read", "spatial:read"])
        self.assertEqual(client["status"], "active")
        self.assertEqual(client["effective_status"], "active")
        self.assertEqual(client["created_by"]["id"], str(self.admin.pk))
        self.assertTrue(credential.startswith(f"ppcr_{client['token_prefix']}_"))
        self.assertNotIn("token_hash", client)
        stored = ResearchApiClient.objects.get(pk=client["id"])
        self.assertNotIn(credential, str(stored.__dict__))
        # Never retrievable again.
        for path in (BASE, f"{BASE}{client['id']}/"):
            again = self.api.get(path)
            self.assertEqual(again.status_code, 200)
            self._assert_no_secret_material(again, credential, credential.split("_", 2)[2], stored.token_hash)
            self.assertNotIn("credential", again.json() if path != BASE else again.json()["results"][0])
        self.assertIsNotNone(authenticate_research_token(credential))
        audit = AuditLog.objects.get(action="research_client_issued", entity_id=client["id"])
        self.assertEqual(audit.actor_user_id, self.admin.pk)
        self.assertEqual(audit.metadata["client_name"], self.payload["name"])
        self.assertEqual(audit.metadata["token_prefix"], client["token_prefix"])
        self.assertNotIn(credential.split("_", 2)[2], str(audit.metadata) + (audit.details or ""))
        self.assertNotIn(stored.token_hash, str(audit.metadata))

    def test_create_validation_errors(self):
        cases = [
            {"scopes": ["mpas:write"]},
            {"scopes": ["incidents:read"]},
            {"scopes": []},
            {"expires_at": (timezone.now() - timedelta(minutes=5)).isoformat()},
            {"name": ""},
            {"contact_email": "not-an-email"},
            {"token_hash": "a" * 64},
        ]
        for override in cases:
            with self.subTest(override=override):
                response = self._create(**override)
                self.assertEqual(response.status_code, 400, response.content)
        missing = {key: value for key, value in self.payload.items() if key != "name"}
        self._as(self.admin)
        self.assertEqual(self.api.post(BASE, missing, format="json").status_code, 400)
        no_expiry = self._create(expires_at=None)
        self.assertEqual(no_expiry.status_code, 201)
        self.assertIsNone(no_expiry.json()["client"]["expires_at"])
        self.assertEqual(ResearchApiClient.objects.count(), 1)

    def test_staff_unauthenticated_and_research_token_cannot_manage(self):
        issued = issue_research_client(actor=self.admin, **{**self.payload, "expires_at": None})
        client_id = issued.client.pk
        routes = [
            ("get", BASE, None),
            ("post", BASE, self.payload),
            ("get", f"{BASE}{client_id}/", None),
            ("post", f"{BASE}{client_id}/revoke/", {"reason": "x"}),
            ("post", f"{BASE}{client_id}/rotate/", {}),
            ("get", f"{BASE}{client_id}/access-logs/", None),
        ]
        for credentials, expected in [
            ({"HTTP_AUTHORIZATION": f"Bearer {issue_login_tokens(self.staff)['access']}"}, 403),
            ({}, 401),
            ({"HTTP_AUTHORIZATION": f"Bearer {issued.token}"}, 401),
        ]:
            for method, path, body in routes:
                with self.subTest(method=method, path=path, expected=expected):
                    self.api.credentials(**credentials)
                    response = getattr(self.api, method)(path, body, format="json") if body is not None else getattr(self.api, method)(path)
                    self.assertEqual(response.status_code, expected, response.content)
        self.assertEqual(ResearchApiClient.objects.count(), 1)
        self.assertEqual(ResearchApiClient.objects.get(pk=client_id).status, "active")

    def test_no_put_patch_or_delete_on_credentials(self):
        created = self._create().json()["client"]
        for method in ("put", "patch", "delete"):
            response = getattr(self.api, method)(f"{BASE}{created['id']}/", {"scopes": ["ordinances:read"]}, format="json")
            self.assertEqual(response.status_code, 405, method)

    # ---- List / detail ----
    def test_list_newest_first_includes_other_admins_clients_and_effective_status(self):
        older = issue_research_client(actor=self.other_admin, **{**self.payload, "name": "Older", "expires_at": None})
        expired = issue_research_client(actor=self.other_admin, **{**self.payload, "name": "Expired", "expires_at": None})
        past = timezone.now() - timedelta(days=1)
        ResearchApiClient.objects.filter(pk=older.client.pk).update(created_at=past - timedelta(days=3))
        ResearchApiClient.objects.filter(pk=expired.client.pk).update(created_at=past - timedelta(days=2), expires_at=past)
        newest = self._create().json()["client"]
        self._as(self.admin)
        response = self.api.get(BASE)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["count"], 3)
        self.assertEqual([row["id"] for row in data["results"]], [newest["id"], str(expired.client.pk), str(older.client.pk)])
        by_id = {row["id"]: row for row in data["results"]}
        self.assertEqual(by_id[str(expired.client.pk)]["status"], "active")
        self.assertEqual(by_id[str(expired.client.pk)]["effective_status"], "expired")
        self.assertEqual(by_id[str(older.client.pk)]["created_by"]["id"], str(self.other_admin.pk))
        self._assert_no_secret_material(response, expired.token, older.token)
        detail = self.api.get(f"{BASE}{expired.client.pk}/")
        self.assertEqual(detail.json()["effective_status"], "expired")
        self.assertEqual(self.api.get(f"{BASE}{uuid.uuid4()}/").status_code, 404)

    def test_other_admin_can_revoke_and_rotate_peer_credentials(self):
        first = issue_research_client(actor=self.other_admin, **{**self.payload, "expires_at": None})
        self._as(self.admin)
        rotated = self.api.post(f"{BASE}{first.client.pk}/rotate/", {}, format="json")
        self.assertEqual(rotated.status_code, 201, rotated.content)
        new_id = rotated.json()["client"]["id"]
        revoked = self.api.post(f"{BASE}{new_id}/revoke/", {"reason": "Peer admin revocation"}, format="json")
        self.assertEqual(revoked.status_code, 200)
        self.assertEqual(revoked.json()["revoked_by"]["id"], str(self.admin.pk))

    # ---- Revoke ----
    def test_revoke_requires_reason_is_immediate_and_audited(self):
        created = self._create().json()
        client_id, credential = created["client"]["id"], created["credential"]
        self.assertIsNotNone(authenticate_research_token(credential))
        for body in ({}, {"reason": ""}, {"reason": "   "}):
            self.assertEqual(self.api.post(f"{BASE}{client_id}/revoke/", body, format="json").status_code, 400)
        response = self.api.post(f"{BASE}{client_id}/revoke/", {"reason": "Study concluded"}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        self.assertEqual((data["status"], data["effective_status"]), ("revoked", "revoked"))
        self.assertEqual(data["revocation_reason"], "Study concluded")
        self.assertEqual(data["revoked_by"]["id"], str(self.admin.pk))
        self.assertIsNone(authenticate_research_token(credential))
        again = self.api.post(f"{BASE}{client_id}/revoke/", {"reason": "Twice"}, format="json")
        self.assertEqual(again.status_code, 409)
        self.assertEqual(again.json()["code"], "research_client_state_conflict")
        audit = AuditLog.objects.get(action="research_client_revoked", entity_id=client_id)
        self.assertEqual(audit.metadata["reason"], "Study concluded")
        self.assertEqual(audit.metadata["client_name"], self.payload["name"])
        self.assertEqual(self.api.post(f"{BASE}{uuid.uuid4()}/revoke/", {"reason": "x"}, format="json").status_code, 404)
        self.assertEqual(ResearchApiClient.objects.count(), 1, "revocation must not create a credential")

    # ---- Rotate ----
    def test_rotate_replaces_secret_links_lineage_and_audits(self):
        created = self._create().json()
        old_id, old_credential = created["client"]["id"], created["credential"]
        response = self.api.post(f"{BASE}{old_id}/rotate/", {}, format="json")
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response["Cache-Control"], "no-store")
        data = response.json()
        new_credential = data["credential"]
        self.assertNotEqual(new_credential, old_credential)
        self.assertNotIn(old_credential, response.content.decode())
        self.assertEqual(data["client"]["rotated_from_client_id"], old_id)
        self.assertEqual(data["previous_client"]["id"], old_id)
        self.assertEqual(data["previous_client"]["status"], "revoked")
        self.assertEqual(data["previous_client"]["rotated_to_client_id"], data["client"]["id"])
        self.assertEqual(data["client"]["scopes"], created["client"]["scopes"])
        self.assertEqual(data["client"]["expires_at"], created["client"]["expires_at"])
        self.assertIsNone(authenticate_research_token(old_credential))
        self.assertIsNotNone(authenticate_research_token(new_credential))
        detail = self.api.get(f"{BASE}{data['client']['id']}/")
        self._assert_no_secret_material(detail, new_credential)
        audit = AuditLog.objects.get(action="research_client_rotated", entity_id=data["client"]["id"])
        self.assertEqual(audit.metadata["previous_client_id"], old_id)
        self.assertNotIn(new_credential.split("_", 2)[2], str(audit.metadata))
        conflict = self.api.post(f"{BASE}{old_id}/rotate/", {}, format="json")
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(self.api.post(f"{BASE}{old_id}/rotate/", {"expires_at": None}, format="json").status_code, 400)

    def test_expired_credential_cannot_be_rotated_into_a_non_expiring_one(self):
        # Phase 1 defect regression: rotation used to drop a past expiry to NULL.
        issued = issue_research_client(actor=self.admin, **{**self.payload, "expires_at": None})
        past = timezone.now() - timedelta(hours=1)
        ResearchApiClient.objects.filter(pk=issued.client.pk).update(
            created_at=past - timedelta(days=1), expires_at=past
        )
        with self.assertRaises(ResearchClientStateError):
            rotate_research_client(actor=self.admin, client_id=issued.client.pk)
        self._as(self.admin)
        response = self.api.post(f"{BASE}{issued.client.pk}/rotate/", {}, format="json")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(ResearchApiClient.objects.count(), 1)
        self.assertEqual(ResearchApiClient.objects.get(pk=issued.client.pk).status, "active")

    # ---- Access logs ----
    def test_access_logs_are_admin_only_newest_first_paginated_and_safe(self):
        created = self._create().json()
        client_id, credential = created["client"]["id"], created["credential"]
        base_time = timezone.now() - timedelta(hours=1)
        for index in range(30):
            ResearchApiAccessLog.objects.create(
                access_log_id=uuid.uuid4(),
                research_client_id=client_id,
                requested_at=base_time + timedelta(minutes=index),
                method="GET",
                path=f"/api/v1/research/probe/{index}/",
                status_code=200,
                scope="mpas:read",
                result_count=index,
                ip_address="10.0.0.1",
                user_agent="QGIS/3.34",
            )
        response = self.api.get(f"{BASE}{client_id}/access-logs/?page_size=10")
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        self.assertEqual(data["count"], 30)
        self.assertEqual(len(data["results"]), 10)
        self.assertIsNotNone(data["next"])
        self.assertEqual(data["results"][0]["path"], "/api/v1/research/probe/29/")
        times = [row["requested_at"] for row in data["results"]]
        self.assertEqual(times, sorted(times, reverse=True))
        self.assertEqual(
            set(data["results"][0]),
            {"id", "requested_at", "method", "path", "status_code", "scope", "result_count", "ip_address", "user_agent"},
        )
        page_three = self.api.get(f"{BASE}{client_id}/access-logs/?page_size=10&page=3").json()
        self.assertEqual(page_three["results"][-1]["path"], "/api/v1/research/probe/0/")
        self._assert_no_secret_material(response, credential, "Bearer", "Authorization")
        self.assertEqual(self.api.get(f"{BASE}{uuid.uuid4()}/access-logs/").status_code, 404)
