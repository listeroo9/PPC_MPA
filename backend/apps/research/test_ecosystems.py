import json
import os
import unittest
import uuid
from datetime import date, timedelta
from urllib.parse import parse_qs, urlparse

from django.core.cache import cache
from django.db import connection
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import EcosystemRecord, Mpa, ResearchApiAccessLog, Role, User
from apps.domain.services.ecosystems import unverify_ecosystem_record, verify_ecosystem_record
from apps.identity.services import issue_login_tokens

from .ecosystem_selectors import eligible_ecosystem_records
from .services import issue_research_client, revoke_research_client

HMAC_KEY = "research-ecosystem-tests-hmac-key"
LIST_URL = "/api/v1/research/ecosystems/"

TOP_KEYS = {"id", "ecosystem_type", "record_kind", "observation_date", "area_value", "area_unit", "verified_at", "mpa"}
MPA_KEYS = {"id", "name", "mpa_type", "research_mpa_available"}

# Values written ONLY into hidden columns: none may ever appear in a response body.
HIDDEN_MARKERS = [
    "HIDDEN-NOTES-MARKER", "HIDDEN-STATUS-MARKER", "HIDDEN-SOURCE-REFERENCE", "HIDDEN-RECORDER", "HIDDEN-VERIFIER",
    "hidden/storage/key.pdf", "hidden-file-name.pdf",
]
FORBIDDEN_KEYS = [
    "recorded_by", "verified_by", "notes", "status", "source_reference", "source_document_id", "storage_key",
    "file_name", "created_at", "updated_at", "audit", "notification", "credential", "archived_at",
    "percentage", "declared_area_ha", "latest", "is_current",
]


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class ResearchEcosystemApiTests(TestCase):
    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        now = timezone.now()
        self.admin = self._user("admin", "HIDDEN-VERIFIER")
        self.staff = self._user("staff", "HIDDEN-RECORDER")
        self.api = APIClient()
        self.tokens = {}
        for label, scopes in {
            "ecosystems": ["ecosystems:read"],
            "mpas": ["mpas:read"],
            "spatial": ["spatial:read"],
            "ordinances": ["ordinances:read"],
            "effectiveness": ["effectiveness:read"],
            "all": ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read"],
        }.items():
            self.tokens[label] = issue_research_client(
                actor=self.admin, name=f"Ecosystem test {label}", organization="Test University",
                contact_email="ecosystem-test@example.invalid", purpose="Research ecosystem endpoint tests",
                scopes=scopes, expires_at=now + timedelta(days=1),
            )

    # ---------- fixtures ----------
    def _user(self, role_code, label):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code=role_code),
            email=f"{role_code}-{uuid.uuid4().hex[:8]}@example.invalid", display_name=label,
            password_hash=None, status="active", must_change_password=False, created_at=now, updated_at=now,
        )

    def mpa(self, name="Test MPA", **overrides):
        now = timezone.now()
        values = dict(
            mpa_id=uuid.uuid4(), name=name, mpa_type="marine reserve", status="active",
            declared_area_ha="70.0000", created_by=self.admin, archive_reason=None,
            legacy_mpa_id=f"legacy-{uuid.uuid4().hex[:8]}", created_at=now, updated_at=now,
        )
        values.update(overrides)
        return Mpa.objects.create(**values)

    def record(self, mpa=None, verified=True, **overrides):
        """A release-quality ecosystem record; hidden columns carry marker strings."""
        now = timezone.now()
        values = dict(
            ecosystem_record_id=uuid.uuid4(), mpa=mpa or self.default_mpa, ecosystem_type="mangrove",
            area_value="12.5000", area_unit="hectares", record_kind="baseline", observation_date=None,
            status="HIDDEN-STATUS-MARKER", source_reference="HIDDEN-SOURCE-REFERENCE", recorded_by=self.staff,
            notes="HIDDEN-NOTES-MARKER", created_at=now, updated_at=now,
        )
        values.update(overrides)
        record = EcosystemRecord.objects.create(**values)
        if verified:
            EcosystemRecord.objects.filter(pk=record.pk).update(
                verification_status="verified", verified_at=now, verified_by=self.admin
            )
            record.refresh_from_db()
        return record

    @property
    def default_mpa(self):
        if not hasattr(self, "_default_mpa"):
            self._default_mpa = self.mpa("Default MPA")
        return self._default_mpa

    def get(self, path, token="ecosystems", **extra):
        headers = {}
        if token is not None:
            plaintext = self.tokens[token].token if token in self.tokens else token
            headers["HTTP_AUTHORIZATION"] = f"Bearer {plaintext}"
        headers.update(extra)
        return self.api.get(path, **headers)

    def detail_url(self, record):
        return f"{LIST_URL}{record.ecosystem_record_id}/"

    def listed_ids(self):
        return [row["id"] for row in self.get(LIST_URL + "?page_size=100").json()["results"]]

    # ---------- authentication / scope ----------
    def test_scope_and_authentication(self):
        record = self.record()
        for path in (LIST_URL, self.detail_url(record)):
            self.assertEqual(self.get(path, "ecosystems").status_code, 200)
            self.assertEqual(self.get(path, "all").status_code, 200)
            for wrong in ("mpas", "spatial", "ordinances", "effectiveness"):
                self.assertEqual(self.get(path, wrong).status_code, 403, (path, wrong))
            self.assertEqual(self.get(path, None).status_code, 401)
            self.assertEqual(self.get(path, "ppcr_000000000000_" + "x" * 43).status_code, 401)
        for other in ("/api/v1/research/mpas/", "/api/v1/research/ordinances/", "/api/v1/research/effectiveness-assessments/"):
            self.assertEqual(self.get(other, "ecosystems").status_code, 403, other)
        self.assertEqual(self.api.head(LIST_URL, HTTP_AUTHORIZATION=f"Bearer {self.tokens['ecosystems'].token}").status_code, 200)
        self.assertEqual(self.api.options(LIST_URL, HTTP_AUTHORIZATION=f"Bearer {self.tokens['ecosystems'].token}").status_code, 200)

    def test_revoked_expired_and_invalid_tokens_share_the_generic_failure(self):
        invalid = self.get(LIST_URL, "ppcr_111111111111_" + "y" * 43)
        revoke_research_client(actor=self.admin, client_id=self.tokens["ecosystems"].client.research_client_id, reason="t")
        revoked = self.get(LIST_URL, "ecosystems")
        expired_client = self.tokens["all"].client
        type(expired_client).objects.filter(pk=expired_client.pk).update(
            created_at=timezone.now() - timedelta(minutes=5), expires_at=timezone.now() - timedelta(minutes=1)
        )
        expired = self.get(LIST_URL, "all")
        for response in (invalid, revoked, expired):
            self.assertEqual(response.status_code, 401)
        self.assertEqual(len({invalid.content, revoked.content, expired.content}), 1)

    def test_jwts_cannot_use_research_and_research_tokens_cannot_use_operational_endpoints(self):
        record = self.record()
        for user in (self.admin, self.staff):
            jwt = issue_login_tokens(user)["access"]
            for path in (LIST_URL, self.detail_url(record)):
                self.assertEqual(self.get(path, jwt).status_code, 401)
        for path in (
            "/api/v1/ecosystems/",
            f"/api/v1/ecosystems/{record.ecosystem_record_id}/",
            f"/api/v1/ecosystems/{record.ecosystem_record_id}/verify/",
            "/api/v1/admin/research-api-clients/",
        ):
            self.assertIn(self.get(path, "all").status_code, {401, 403, 405}, path)
        verify = self.api.post(
            f"/api/v1/ecosystems/{record.ecosystem_record_id}/verify/", {}, format="json",
            HTTP_AUTHORIZATION=f"Bearer {self.tokens['all'].token}",
        )
        self.assertIn(verify.status_code, {401, 403})

    def test_read_only_and_query_credentials_rejected(self):
        for method in ("post", "put", "patch", "delete"):
            response = getattr(self.api, method)(LIST_URL, HTTP_AUTHORIZATION=f"Bearer {self.tokens['ecosystems'].token}")
            self.assertEqual(response.status_code, 405, method)
        self.assertEqual(self.get(LIST_URL + "?token=abc").status_code, 400)
        self.assertEqual(self.get(LIST_URL + "?api_key=abc").status_code, 400)

    # ---------- eligibility ----------
    def test_only_verified_records_are_visible_and_unknown_detail_is_indistinguishable(self):
        verified = self.record()
        hidden = self.record(verified=False, ecosystem_type="seagrass")
        listing = self.get(LIST_URL).json()
        self.assertEqual([row["id"] for row in listing["results"]], [str(verified.ecosystem_record_id)])
        self.assertEqual(listing["count"], 1)
        unknown = self.get(f"{LIST_URL}{uuid.uuid4()}/")
        unreviewed = self.get(self.detail_url(hidden))
        self.assertEqual((unknown.status_code, unreviewed.status_code), (404, 404))
        self.assertEqual(unreviewed.content, unknown.content)
        self.assertEqual(self.get(self.detail_url(verified)).status_code, 200)

    def test_unverify_hides_the_record_and_reverify_restores_it_through_the_admin_service(self):
        record = self.record(verified=False)
        self.assertEqual(self.listed_ids(), [])
        verify_ecosystem_record(record_id=record.ecosystem_record_id, actor=self.admin)
        self.assertEqual(self.listed_ids(), [str(record.ecosystem_record_id)])
        unverify_ecosystem_record(record_id=record.ecosystem_record_id, actor=self.admin)
        self.assertEqual(self.listed_ids(), [])
        self.assertEqual(self.get(self.detail_url(record)).status_code, 404)
        verify_ecosystem_record(record_id=record.ecosystem_record_id, actor=self.admin)
        self.assertEqual(self.get(self.detail_url(record)).status_code, 200)

    def test_simulated_records_can_never_become_research_visible(self):
        demo = self.record(verified=False, status="SIMULATED", source_reference="DEMO-ECOSYSTEM-2026-01",
                           record_kind="monitoring", observation_date=date(2026, 11, 1))
        from apps.domain.services.errors import DomainValidationError

        with self.assertRaises(DomainValidationError):
            verify_ecosystem_record(record_id=demo.ecosystem_record_id, actor=self.admin)
        self.assertEqual(self.listed_ids(), [])
        self.assertEqual(self.get(self.detail_url(demo)).status_code, 404)

    def test_linked_mpa_state_does_not_hide_a_verified_record_but_deletion_does(self):
        available = self.record(self.mpa("Available"))
        archived = self.record(self.mpa("Archived", status="archived", archived_at=timezone.now(), archive_reason="closed"))
        pending = self.record(self.mpa("Pending", status="pending"))
        deleted = self.record(self.mpa("Deleted", deleted_at=timezone.now()))
        rows = {row["mpa"]["name"]: row for row in self.get(LIST_URL).json()["results"]}
        self.assertEqual(set(rows), {"Available", "Archived", "Pending"})
        self.assertIs(rows["Available"]["mpa"]["research_mpa_available"], True)
        self.assertIs(rows["Archived"]["mpa"]["research_mpa_available"], False)
        self.assertIs(rows["Pending"]["mpa"]["research_mpa_available"], False)
        for row in rows.values():
            self.assertEqual(set(row["mpa"]), MPA_KEYS)
        unknown = self.get(f"{LIST_URL}{uuid.uuid4()}/")
        gone = self.get(self.detail_url(deleted))
        self.assertEqual((gone.status_code, gone.content), (404, unknown.content))
        for record in (available, archived, pending):
            self.assertEqual(self.get(self.detail_url(record)).status_code, 200)
        # The MPA dataset itself is unchanged: only the active MPA is served there.
        self.assertEqual([m["name"] for m in self.get("/api/v1/research/mpas/", "all").json()["results"]], ["Available"])

    def test_selector_keeps_the_fail_closed_serialization_backstop(self):
        sql = str(eligible_ecosystem_records().query).lower()
        for fragment in ("verification_status", "record_kind", "area_value", "verified_at", "deleted_at"):
            self.assertIn(fragment, sql)
        for hidden in ("notes", "source_reference", "recorded_by", "source_document_id", "status", "created_at", "updated_at"):
            self.assertNotIn(f'"ecosystem_records"."{hidden}"', sql, f"{hidden} is not even loaded")

    # ---------- contract / privacy ----------
    def test_exact_key_sets_and_no_hidden_data(self):
        record = self.record(record_kind="monitoring", observation_date=date(2026, 3, 3))
        listing = self.get(LIST_URL)
        detail = self.get(self.detail_url(record))
        row = listing.json()["results"][0]
        self.assertEqual(set(row), TOP_KEYS)
        self.assertEqual(row, detail.json(), "list item and detail share one shape")
        self.assertEqual(set(row["mpa"]), MPA_KEYS)
        for response in (listing, detail):
            text = response.content.decode()
            for marker in HIDDEN_MARKERS:
                self.assertNotIn(marker, text, marker)
            for key in FORBIDDEN_KEYS:
                self.assertNotIn(f'"{key}"', text, key)
            self.assertNotIn(self.tokens["ecosystems"].token, text)
            self.assertNotIn("Bearer", text)

    # ---------- quantitative semantics ----------
    def test_area_and_unit_are_preserved_exactly_with_no_other_area_concept(self):
        mpa = self.mpa("Area MPA", declared_area_ha="70.0000")
        record = self.record(mpa, area_value="0.0001")
        precise = self.record(mpa, ecosystem_type="seagrass", area_value="9999999999.9999")
        rows = {row["id"]: row for row in self.get(LIST_URL).json()["results"]}
        first, second = rows[str(record.ecosystem_record_id)], rows[str(precise.ecosystem_record_id)]
        self.assertEqual((first["area_value"], first["area_unit"]), (0.0001, "hectares"))
        self.assertEqual(second["area_value"], 9999999999.9999)
        self.assertIsInstance(first["area_value"], float)
        text = self.get(LIST_URL).content.decode()
        self.assertNotIn("70.0", text, "the MPA declared area is never mixed in")
        for key in ("percentage", "percent", "declared_area_ha", "total", "ha"):
            self.assertNotIn(f'"{key}"', text, key)
        self.assertEqual(first["record_kind"], "baseline")

    def test_baseline_and_monitoring_stay_distinct(self):
        mpa = self.mpa("Kinds MPA")
        baseline = self.record(mpa, record_kind="baseline", area_value="10.0000")
        monitoring = self.record(mpa, record_kind="monitoring", observation_date=date(2026, 1, 1), area_value="11.0000")
        rows = {row["id"]: row for row in self.get(LIST_URL).json()["results"]}
        self.assertEqual(rows[str(baseline.ecosystem_record_id)]["record_kind"], "baseline")
        self.assertIsNone(rows[str(baseline.ecosystem_record_id)]["observation_date"], "an undated baseline is never given a date")
        self.assertEqual(rows[str(monitoring.ecosystem_record_id)]["record_kind"], "monitoring")
        self.assertEqual(rows[str(monitoring.ecosystem_record_id)]["observation_date"], "2026-01-01")

    # ---------- history / ordering ----------
    def test_all_verified_history_is_returned_with_deterministic_order(self):
        mpa_a, mpa_b = self.mpa("A"), self.mpa("B")
        baseline = self.record(mpa_a, record_kind="baseline")
        same_day_1 = self.record(mpa_a, record_kind="monitoring", observation_date=date(2026, 5, 5), area_value="1.0000")
        same_day_2 = self.record(mpa_a, record_kind="monitoring", observation_date=date(2026, 5, 5), area_value="2.0000")
        older = self.record(mpa_a, record_kind="monitoring", observation_date=date(2025, 1, 1))
        newest_b = self.record(mpa_b, record_kind="monitoring", observation_date=date(2026, 9, 9))
        undated_b = self.record(mpa_b, record_kind="baseline", ecosystem_type="seagrass")
        made = [baseline, same_day_1, same_day_2, older, newest_b, undated_b]
        expected = [
            str(r.ecosystem_record_id)
            for r in sorted(
                made,
                key=lambda r: (r.observation_date is None, -(r.observation_date.toordinal() if r.observation_date else 0), str(r.mpa_id), str(r.ecosystem_record_id)),
            )
        ]
        self.assertEqual(self.listed_ids(), expected)
        self.assertEqual(self.listed_ids(), expected, "repeatable")
        self.assertEqual(self.listed_ids()[0], str(newest_b.ecosystem_record_id))
        self.assertEqual({self.listed_ids()[-1], self.listed_ids()[-2]}, {str(baseline.ecosystem_record_id), str(undated_b.ecosystem_record_id)}, "undated baselines sort last")
        both_same_day = {str(same_day_1.ecosystem_record_id), str(same_day_2.ecosystem_record_id)}
        self.assertTrue(both_same_day <= set(self.listed_ids()), "same-date monitoring records are separate research observations")
        self.assertNotIn('"latest"', self.get(LIST_URL).content.decode())

    # ---------- pagination ----------
    def test_pagination_links_are_sanitized_and_complete(self):
        mpa = self.mpa("Paging MPA")
        for index in range(5):
            self.record(mpa, record_kind="monitoring", observation_date=date(2020 + index, 1, 1))
        first = self.get(LIST_URL + "?page_size=2&utm_source=x&session=abc").json()
        self.assertEqual((first["count"], len(first["results"]), first["previous"]), (5, 2, None))
        self.assertEqual(set(first), {"count", "next", "previous", "results"})
        parsed = urlparse(first["next"])
        self.assertEqual(parsed.path, LIST_URL)
        self.assertEqual(parse_qs(parsed.query), {"page": ["2"], "page_size": ["2"]})
        seen, page = [row["id"] for row in first["results"]], 2
        while True:
            body = self.get(f"{LIST_URL}?page={page}&page_size=2").json()
            seen.extend(row["id"] for row in body["results"])
            self.assertNotIn("ppcr_", json.dumps([body["next"], body["previous"]]))
            if not body["next"]:
                break
            page += 1
        self.assertEqual((len(seen), len(set(seen))), (5, 5))
        self.assertEqual(self.get(LIST_URL + "?page=99").status_code, 404)
        for bad in ("abc", "0", "-1"):
            self.assertEqual(self.get(LIST_URL + f"?page_size={bad}").status_code, 400)
        self.assertEqual(len(self.get(LIST_URL + "?page_size=1000").json()["results"]), 5)
        self.assertTrue(all(isinstance(row["id"], str) for row in first["results"]))

    # ---------- headers / logging ----------
    def test_cache_headers_on_success_and_errors(self):
        record = self.record()
        checks = [
            (self.get(LIST_URL), 200), (self.get(self.detail_url(record)), 200), (self.get(LIST_URL, "mpas"), 403),
            (self.get(f"{LIST_URL}{uuid.uuid4()}/"), 404), (self.get(LIST_URL, None), 401),
            (self.api.head(LIST_URL, HTTP_AUTHORIZATION=f"Bearer {self.tokens['ecosystems'].token}"), 200),
        ]
        for response, status in checks:
            self.assertEqual(response.status_code, status)
            self.assertEqual(response["Cache-Control"], "private, no-store")
            self.assertIn("Authorization", response["Vary"])

    def test_access_log_records_scope_counts_and_no_secrets(self):
        mpa = self.mpa("Log MPA")
        first = self.record(mpa, record_kind="monitoring", observation_date=date(2025, 1, 1))
        self.record(mpa, record_kind="monitoring", observation_date=date(2026, 1, 1))
        self.get(LIST_URL + "?page_size=1&utm_source=x")
        self.get(self.detail_url(first))
        self.get(LIST_URL, "mpas")
        self.get(f"{LIST_URL}{uuid.uuid4()}/")
        logs = {(row.path, row.status_code): row for row in ResearchApiAccessLog.objects.all()}
        listing = logs[(LIST_URL, 200)]
        self.assertEqual((listing.scope, listing.result_count), ("ecosystems:read", 1))
        self.assertEqual(logs[(self.detail_url(first), 200)].result_count, 1)
        self.assertEqual(logs[(LIST_URL, 403)].scope, "ecosystems:read")
        missing = next(row for (path, status), row in logs.items() if status == 404)
        self.assertIsNone(missing.result_count)
        for row in logs.values():
            self.assertNotIn("?", row.path)
            self.assertNotIn(self.tokens["ecosystems"].token, json.dumps([row.path, row.user_agent]))

    # ---------- performance ----------
    def test_query_count_does_not_grow_with_number_of_records(self):
        for index in range(2):
            self.record(self.mpa(f"Warm {index}"), record_kind="monitoring", observation_date=date(2020, 1, 1 + index))
        warm = EcosystemRecord.objects.filter(verification_status="verified").first()
        for path in (LIST_URL, self.detail_url(warm)):
            self.assertEqual(self.get(path).status_code, 200)  # warm-up: first-use credential write

        def count(path):
            with CaptureQueriesContext(connection) as queries:
                self.assertEqual(self.get(path).status_code, 200)
            return len(queries)

        small = count(LIST_URL + "?page_size=100")
        for index in range(10):
            self.record(self.mpa(f"Grow {index}"), record_kind="monitoring", observation_date=date(2021, 1, 1 + index))
        self.assertEqual(len(self.get(LIST_URL + "?page_size=100").json()["results"]), 12)
        self.assertEqual(count(LIST_URL + "?page_size=100"), small)

    # ---------- other research datasets are unchanged ----------
    def test_other_datasets_do_not_leak_ecosystem_data(self):
        self.record()
        for path in ("/api/v1/research/mpas/", "/api/v1/research/ordinances/", "/api/v1/research/effectiveness-assessments/"):
            text = self.get(path, "all").content.decode()
            for needle in ("HIDDEN", "ecosystem_type", "record_kind"):
                self.assertNotIn(needle, text, path)
