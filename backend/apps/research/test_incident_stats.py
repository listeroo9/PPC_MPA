import json
import os
import unittest
import uuid
from datetime import datetime, timedelta, timezone as dt_timezone
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo

from django.contrib.gis.geos import Point
from django.core.cache import cache
from django.db import connection
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import FieldIncident, FieldIncidentAnalysis, Mpa, ResearchApiAccessLog, Role, User
from apps.identity.services import issue_login_tokens

from .incident_stats_selectors import build_incident_statistics
from .scopes import ALLOWED_RESEARCH_SCOPES, InvalidResearchScope, normalize_research_scopes
from .services import issue_research_client, revoke_research_client

HMAC_KEY = "research-incident-stats-tests-hmac-key"
LIST_URL = "/api/v1/research/incident-statistics/"
MANILA = ZoneInfo("Asia/Manila")

ROW_KEYS = {"id", "mpa", "year", "total_incidents", "breakdowns_suppressed", "by_severity", "by_resolution"}
MPA_KEYS = {"id", "name", "mpa_type", "research_mpa_available"}
SEVERITY_KEYS = ["low", "medium", "high", "critical", "unspecified"]

# Written ONLY into hidden columns: none may ever appear in a response body.
HIDDEN_MARKERS = [
    "HIDDEN-VIOLATION-TYPE", "HIDDEN-SUSPECTS", "HIDDEN-EVIDENCE", "HIDDEN-LOCATION-TEXT", "HIDDEN-RAW-LOCATION",
    "HIDDEN-NOTES", "HIDDEN-SOURCE-DESC", "HIDDEN-NARRATIVE", "HIDDEN-IMMEDIATE-ACTION", "HIDDEN-REVIEW-FEEDBACK",
    "HIDDEN-REPORTER", "HIDDEN-REVIEWER", "HIDDEN-ANALYSIS-SUMMARY", "HIDDEN-RECOMMENDED", "HIDDEN-RISK-FACTOR",
    "patrol_report", "POINT", "124.5", "9.7",
]
FORBIDDEN_KEYS = [
    "incident_id", "violation_type", "by_category", "by_cause", "category", "cause", "priority", "report_source",
    "location", "latitude", "longitude", "coordinates", "geometry", "narrative", "notes", "suspects", "reported_by",
    "reviewed_by", "analysis", "detected_risk_factors", "summary", "attachments", "storage_key", "file_name",
    "location_certainty", "occurred_at", "reported_at", "created_at", "updated_at", "review_status", "status",
    "effectiveness", "score", "compliance", "ordinance",
]


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class ResearchIncidentStatisticsApiTests(TestCase):
    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        now = timezone.now()
        self.admin = self._user("admin", "HIDDEN-REVIEWER")
        self.staff = self._user("staff", "HIDDEN-REPORTER")
        self.api = APIClient()
        self.tokens = {}
        for label, scopes in {
            "stats": ["incident-stats:read"],
            "mpas": ["mpas:read"],
            "spatial": ["spatial:read"],
            "ordinances": ["ordinances:read"],
            "effectiveness": ["effectiveness:read"],
            "ecosystems": ["ecosystems:read"],
            "all": ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read", "incident-stats:read"],
        }.items():
            self.tokens[label] = issue_research_client(
                actor=self.admin, name=f"Incident stats test {label}", organization="Test University",
                contact_email="incident-stats-test@example.invalid", purpose="Research incident statistics tests",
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

    @property
    def default_mpa(self):
        if not hasattr(self, "_default_mpa"):
            self._default_mpa = self.mpa("Default MPA")
        return self._default_mpa

    def incident(self, mpa=None, severity="Medium", status="Open", review_status="approved",
                 reported_at=None, with_analysis=False, **overrides):
        """An incident whose every hidden column carries a marker string."""
        now = timezone.now()
        values = dict(
            incident_id=uuid.uuid4(), mpa=mpa if mpa is not None else self.default_mpa, reported_by=self.staff,
            violation_type="HIDDEN-VIOLATION-TYPE", severity=severity, priority="HIGH", status=status,
            suspects="HIDDEN-SUSPECTS", evidence_description="HIDDEN-EVIDENCE",
            location_description="HIDDEN-LOCATION-TEXT", raw_location_text="HIDDEN-RAW-LOCATION",
            location=Point(124.5, 9.7, srid=4326), notes="HIDDEN-NOTES", occurred_at=now - timedelta(days=1),
            report_source="patrol_report", source_description="HIDDEN-SOURCE-DESC", location_certainty="exact",
            incident_narrative="HIDDEN-NARRATIVE", immediate_action="HIDDEN-IMMEDIATE-ACTION",
            review_status=review_status, reviewed_by=self.admin if review_status == "approved" else None,
            reviewed_at=now if review_status == "approved" else None, review_feedback="HIDDEN-REVIEW-FEEDBACK",
            reported_at=reported_at or datetime(2026, 6, 15, 10, 0, tzinfo=MANILA), created_at=now, updated_at=now,
        )
        values.update(overrides)
        record = FieldIncident.objects.create(**values)
        if with_analysis:
            FieldIncidentAnalysis.objects.create(
                analysis_id=uuid.uuid4(), incident=record, summary="HIDDEN-ANALYSIS-SUMMARY",
                recommended_action="HIDDEN-RECOMMENDED", suggested_severity="High", priority_level="HIGH",
                detected_risk_factors=["HIDDEN-RISK-FACTOR"], created_at=now,
            )
        return record

    def many(self, count, mpa=None, **kwargs):
        return [self.incident(mpa, **kwargs) for _ in range(count)]

    def get(self, path=LIST_URL, token="stats", **extra):
        headers = {}
        if token is not None:
            plaintext = self.tokens[token].token if token in self.tokens else token
            headers["HTTP_AUTHORIZATION"] = f"Bearer {plaintext}"
        headers.update(extra)
        return self.api.get(path, **headers)

    def rows(self, **kwargs):
        response = self.get(LIST_URL + "?page_size=100", **kwargs)
        self.assertEqual(response.status_code, 200)
        return response.json()["results"]

    def only_row(self):
        rows = self.rows()
        self.assertEqual(len(rows), 1)
        return rows[0]

    # ---------- scope / authentication ----------
    def test_scope_allowlist_has_the_new_read_only_scope_and_still_no_raw_incident_scope(self):
        self.assertIn("incident-stats:read", ALLOWED_RESEARCH_SCOPES)
        self.assertEqual(normalize_research_scopes(["incident-stats:read"]), ["incident-stats:read"])
        for bad in (["incidents:read"], ["incident-stats:write"], ["incident-stats"]):
            with self.assertRaises(InvalidResearchScope):
                normalize_research_scopes(bad)

    def test_scope_and_authentication(self):
        self.incident()
        self.assertEqual(self.get(LIST_URL, "stats").status_code, 200)
        self.assertEqual(self.get(LIST_URL, "all").status_code, 200)
        for wrong in ("mpas", "spatial", "ordinances", "effectiveness", "ecosystems"):
            self.assertEqual(self.get(LIST_URL, wrong).status_code, 403, wrong)
        self.assertEqual(self.get(LIST_URL, None).status_code, 401)
        self.assertEqual(self.get(LIST_URL, "ppcr_000000000000_" + "x" * 43).status_code, 401)
        for other in (
            "/api/v1/research/mpas/", "/api/v1/research/ordinances/",
            "/api/v1/research/effectiveness-assessments/", "/api/v1/research/ecosystems/",
        ):
            self.assertEqual(self.get(other, "stats").status_code, 403, other)
        token = self.tokens["stats"].token
        self.assertEqual(self.api.head(LIST_URL, HTTP_AUTHORIZATION=f"Bearer {token}").status_code, 200)
        self.assertEqual(self.api.options(LIST_URL, HTTP_AUTHORIZATION=f"Bearer {token}").status_code, 200)

    def test_revoked_expired_and_invalid_tokens_share_the_generic_failure(self):
        invalid = self.get(LIST_URL, "ppcr_111111111111_" + "y" * 43)
        revoke_research_client(actor=self.admin, client_id=self.tokens["stats"].client.research_client_id, reason="t")
        revoked = self.get(LIST_URL, "stats")
        expired_client = self.tokens["all"].client
        type(expired_client).objects.filter(pk=expired_client.pk).update(
            created_at=timezone.now() - timedelta(minutes=5), expires_at=timezone.now() - timedelta(minutes=1)
        )
        expired = self.get(LIST_URL, "all")
        for response in (invalid, revoked, expired):
            self.assertEqual(response.status_code, 401)
        self.assertEqual(len({invalid.content, revoked.content, expired.content}), 1)

    def test_jwts_cannot_use_research_and_research_tokens_cannot_use_operational_endpoints(self):
        incident = self.incident()
        for user in (self.admin, self.staff):
            self.assertEqual(self.get(LIST_URL, issue_login_tokens(user)["access"]).status_code, 401)
        for path in (
            "/api/v1/incidents/", f"/api/v1/incidents/{incident.incident_id}/", "/api/v1/admin/research-api-clients/",
        ):
            self.assertIn(self.get(path, "all").status_code, {401, 403, 405}, path)
        # Raw incident routes under /research/ do not exist.
        for path in ("/api/v1/research/incidents/", f"/api/v1/research/incident-statistics/{incident.incident_id}/"):
            self.assertEqual(self.get(path, "all").status_code, 404, path)

    def test_read_only_and_query_credentials_rejected(self):
        for method in ("post", "put", "patch", "delete"):
            response = getattr(self.api, method)(LIST_URL, HTTP_AUTHORIZATION=f"Bearer {self.tokens['stats'].token}")
            self.assertEqual(response.status_code, 405, method)
        self.assertEqual(self.get(LIST_URL + "?token=abc").status_code, 400)
        self.assertEqual(self.get(LIST_URL + "?api_key=abc").status_code, 400)

    # ---------- inclusion ----------
    def test_only_approved_incidents_are_counted(self):
        self.incident(review_status="approved")
        for review_status in ("draft", "pending_review", "returned"):
            self.incident(review_status=review_status)
        self.assertEqual(self.only_row()["total_incidents"], 1)

    def test_every_operational_status_counts_including_archived_and_archived_is_not_resolved(self):
        mpa = self.mpa("Statuses")
        for status in ("Open", "Investigating", "Resolved", "Archived"):
            self.incident(mpa, status=status)
        # A non-approved report never counts, whatever its operational status says.
        self.incident(mpa, status="Archived", review_status="draft")
        row = self.only_row()
        self.assertEqual(row["total_incidents"], 4)
        # 4 < 5: suppressed. Check the resolution split through the builder with a higher visible threshold.
        with override_settings(RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT=1):
            row = self.only_row()
        self.assertEqual(row["by_resolution"], {"resolved": 1, "unresolved": 2, "archived": 1})

    def test_archiving_an_approved_incident_never_shrinks_historical_totals(self):
        mpa = self.mpa("Archiving")
        items = self.many(5, mpa)
        before = self.only_row()["total_incidents"]
        FieldIncident.objects.filter(pk=items[0].pk).update(status="Archived")
        after = self.only_row()
        self.assertEqual((before, after["total_incidents"]), (5, 5))
        self.assertEqual(after["by_resolution"], {"resolved": 0, "unresolved": 4, "archived": 1})

    def test_unassigned_incidents_are_omitted_and_deleted_mpas_excluded(self):
        FieldIncident.objects.filter(pk=self.incident().pk).update(mpa=None)
        self.incident(self.mpa("Deleted", deleted_at=timezone.now()))
        self.assertEqual(self.rows(), [])

    def test_archived_inactive_and_pending_mpas_stay_with_availability_flag(self):
        self.incident(self.mpa("Available"))
        self.incident(self.mpa("Archived", status="archived", archived_at=timezone.now(), archive_reason="closed"))
        self.incident(self.mpa("Pending", status="pending"))
        rows = {row["mpa"]["name"]: row for row in self.rows()}
        self.assertEqual(set(rows), {"Available", "Archived", "Pending"})
        self.assertIs(rows["Available"]["mpa"]["research_mpa_available"], True)
        self.assertIs(rows["Archived"]["mpa"]["research_mpa_available"], False)
        self.assertIs(rows["Pending"]["mpa"]["research_mpa_available"], False)
        for row in rows.values():
            self.assertEqual(set(row["mpa"]), MPA_KEYS)

    # ---------- aggregation ----------
    @override_settings(RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT=1)
    def test_severity_breakdown_counts_unspecified_and_sums_to_total(self):
        mpa = self.mpa("Severity")
        for severity in ("Low", "Medium", "Medium", "High", "Critical", None, "weird-value"):
            self.incident(mpa, severity=severity)
        row = self.only_row()
        counts = {item["severity"]: item["count"] for item in row["by_severity"]}
        self.assertEqual([item["severity"] for item in row["by_severity"]], SEVERITY_KEYS)
        self.assertEqual(counts, {"low": 1, "medium": 2, "high": 1, "critical": 1, "unspecified": 2})
        self.assertEqual(sum(counts.values()), row["total_incidents"])
        self.assertEqual(row["total_incidents"], 7)
        self.assertEqual(sum(row["by_resolution"].values()), row["total_incidents"])

    @override_settings(RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT=1)
    def test_zero_filled_breakdowns_have_a_fixed_shape(self):
        self.incident(self.mpa("Single"), severity="High", status="Resolved")
        row = self.only_row()
        self.assertEqual(
            row["by_severity"],
            [{"severity": key, "count": 1 if key == "high" else 0} for key in SEVERITY_KEYS],
        )
        self.assertEqual(row["by_resolution"], {"resolved": 1, "unresolved": 0, "archived": 0})

    def test_one_row_per_mpa_and_year_aggregates_each_incident_once(self):
        a, b = self.mpa("Alpha"), self.mpa("Bravo")
        self.many(3, a, reported_at=datetime(2025, 3, 1, 9, 0, tzinfo=MANILA))
        self.many(2, a, reported_at=datetime(2026, 3, 1, 9, 0, tzinfo=MANILA))
        self.many(4, b, reported_at=datetime(2026, 7, 1, 9, 0, tzinfo=MANILA))
        rows = self.rows()
        got = [(row["mpa"]["name"], row["year"], row["total_incidents"]) for row in rows]
        self.assertEqual(got, [("Alpha", 2026, 2), ("Bravo", 2026, 4), ("Alpha", 2025, 3)])
        for row in rows:
            self.assertEqual(row["id"], f"{row['mpa']['id']}-{row['year']}")
        self.assertEqual(len({row["id"] for row in rows}), 3)

    def test_reporting_year_uses_the_asia_manila_calendar_and_occurred_at_is_not_used(self):
        mpa = self.mpa("Year edge")
        # 2026-12-31 23:30 +08:00 is still 2026 in Manila (and 15:30 UTC); 2027-01-01 00:30 +08:00 is 2027
        # (and 2026-12-31 16:30 UTC, which would be 2026 if the year were taken in UTC).
        self.incident(mpa, reported_at=datetime(2026, 12, 31, 23, 30, tzinfo=MANILA), occurred_at=None)
        self.incident(mpa, reported_at=datetime(2027, 1, 1, 0, 30, tzinfo=MANILA), occurred_at=None)
        # Late UTC evening of 31 Dec is already 1 Jan in Manila.
        self.incident(mpa, reported_at=datetime(2026, 12, 31, 17, 0, tzinfo=dt_timezone.utc))
        # occurred_at in a different year must not move the incident.
        self.incident(mpa, reported_at=datetime(2026, 5, 1, 9, 0, tzinfo=MANILA), occurred_at=datetime(2020, 1, 1, tzinfo=dt_timezone.utc))
        years = {row["year"]: row["total_incidents"] for row in self.rows()}
        self.assertEqual(years, {2026: 2, 2027: 2})

    # ---------- suppression ----------
    def test_default_minimum_bucket_size_is_five(self):
        from django.conf import settings

        self.assertEqual(settings.RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT, 5)

    def test_below_the_minimum_both_breakdowns_are_withheld_but_the_total_is_shown(self):
        self.many(4, self.mpa("Small"))
        row = self.only_row()
        self.assertEqual(
            (row["total_incidents"], row["breakdowns_suppressed"], row["by_severity"], row["by_resolution"]),
            (4, True, None, None),
        )

    def test_at_the_minimum_both_breakdowns_are_shown_in_full(self):
        mpa = self.mpa("Enough")
        for severity, status in (("Low", "Open"), ("Medium", "Investigating"), ("High", "Resolved"), ("Critical", "Archived"), ("High", "Open")):
            self.incident(mpa, severity=severity, status=status)
        row = self.only_row()
        self.assertEqual((row["total_incidents"], row["breakdowns_suppressed"]), (5, False))
        self.assertEqual(sum(item["count"] for item in row["by_severity"]), 5)
        self.assertEqual(row["by_resolution"], {"resolved": 1, "unresolved": 3, "archived": 1})

    def test_suppression_is_per_row_and_all_or_nothing(self):
        self.many(5, self.mpa("Big"))
        self.many(2, self.mpa("Tiny"))
        rows = {row["mpa"]["name"]: row for row in self.rows()}
        self.assertFalse(rows["Big"]["breakdowns_suppressed"])
        self.assertTrue(rows["Tiny"]["breakdowns_suppressed"])
        self.assertIsNone(rows["Tiny"]["by_severity"])
        self.assertIsNone(rows["Tiny"]["by_resolution"])
        self.assertIsNotNone(rows["Big"]["by_severity"])
        self.assertIsNotNone(rows["Big"]["by_resolution"])
        for row in rows.values():
            self.assertEqual(row["breakdowns_suppressed"], row["by_severity"] is None)
            self.assertEqual(row["breakdowns_suppressed"], row["by_resolution"] is None)

    def test_the_minimum_bucket_size_setting_is_respected(self):
        self.many(3, self.mpa("Setting"))
        with override_settings(RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT=3):
            self.assertFalse(self.only_row()["breakdowns_suppressed"])
        with override_settings(RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT=4):
            self.assertTrue(self.only_row()["breakdowns_suppressed"])
        with override_settings(RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT=10):
            row = self.only_row()
            self.assertEqual((row["total_incidents"], row["by_severity"]), (3, None))

    def test_builder_never_emits_partial_breakdowns(self):
        base = {"mpa_id": uuid.uuid4(), "year": 2026, "mpa__name": "M", "mpa__mpa_type": "t", "mpa__status": "active",
                "mpa__archived_at": None, "sev_low": 0, "sev_medium": 0, "sev_high": 0, "sev_critical": 0,
                "res_resolved": 0, "res_archived": 0}
        for total in (1, 2, 3, 4):
            (record,) = build_incident_statistics([{**base, "total": total}])
            self.assertTrue(record["breakdowns_suppressed"])
            self.assertIsNone(record["by_severity"])
            self.assertIsNone(record["by_resolution"])

    # ---------- privacy ----------
    @override_settings(RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT=1)
    def test_exact_key_sets_and_no_hidden_data(self):
        mpa = self.mpa("Privacy")
        for _ in range(3):
            self.incident(mpa, with_analysis=True)
        response = self.get(LIST_URL + "?page_size=100")
        text = response.content.decode()
        for marker in HIDDEN_MARKERS:
            self.assertNotIn(marker, text, marker)
        row = response.json()["results"][0]
        self.assertEqual(set(row), ROW_KEYS)
        self.assertEqual(set(row["mpa"]), MPA_KEYS)
        self.assertEqual({tuple(sorted(item)) for item in row["by_severity"]}, {("count", "severity")})
        self.assertEqual(set(row["by_resolution"]), {"resolved", "unresolved", "archived"})
        def keys(value):
            if isinstance(value, dict):
                for key, child in value.items():
                    yield key
                    yield from keys(child)
            elif isinstance(value, list):
                for child in value:
                    yield from keys(child)
        emitted = set(keys(response.json()))
        for forbidden in FORBIDDEN_KEYS:
            self.assertNotIn(forbidden, emitted, forbidden)
        # No incident id (nor any UUID other than the MPA's) is exposed.
        incident_ids = {str(pk) for pk in FieldIncident.objects.values_list("incident_id", flat=True)}
        self.assertFalse(any(i in text for i in incident_ids))

    # ---------- pagination / order ----------
    def test_all_years_are_returned_in_a_deterministic_order(self):
        same_a, same_b = self.mpa("Same name"), self.mpa("Same name")
        for year in (2023, 2024, 2025):
            self.incident(same_a, reported_at=datetime(year, 2, 2, 9, 0, tzinfo=MANILA))
        self.incident(same_b, reported_at=datetime(2025, 2, 2, 9, 0, tzinfo=MANILA))
        first = [(row["year"], row["mpa"]["id"]) for row in self.rows()]
        second = [(row["year"], row["mpa"]["id"]) for row in self.rows()]
        self.assertEqual(first, second)
        self.assertEqual([year for year, _ in first], [2025, 2025, 2024, 2023])
        tie = [mpa_id for year, mpa_id in first if year == 2025]
        self.assertEqual(tie, sorted(tie))

    def test_pagination_links_are_sanitized_and_complete(self):
        mpa = self.mpa("Paging MPA")
        for index in range(5):
            self.incident(mpa, reported_at=datetime(2020 + index, 5, 5, 9, 0, tzinfo=MANILA))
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
        self.assertTrue(all(isinstance(row["id"], str) for row in first["results"]))

    def test_filters_are_not_supported_and_not_echoed(self):
        self.incident(self.mpa("A"))
        self.incident(self.mpa("B"))
        response = self.get(LIST_URL + "?year=1999&severity=High&page_size=100")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["results"]), 2)
        # Phase 2C-C: ?mpa= is now the one supported (target) filter; a malformed value is a 400
        # and is never echoed back.
        malformed = self.get(LIST_URL + "?mpa=nope")
        self.assertEqual(malformed.status_code, 400)
        self.assertNotIn("nope", malformed.content.decode())

    # ---------- headers / logging / performance ----------
    def test_cache_headers_on_success_and_errors(self):
        self.incident()
        checks = [
            (self.get(LIST_URL), 200), (self.get(LIST_URL, "mpas"), 403), (self.get(LIST_URL, None), 401),
            (self.get(LIST_URL + "?page=99"), 404),
            (self.api.head(LIST_URL, HTTP_AUTHORIZATION=f"Bearer {self.tokens['stats'].token}"), 200),
        ]
        for response, status in checks:
            self.assertEqual(response.status_code, status)
            self.assertEqual(response["Cache-Control"], "private, no-store")
            self.assertIn("Authorization", response["Vary"])

    def test_access_log_records_scope_counts_and_no_secrets(self):
        mpa = self.mpa("Log MPA")
        self.incident(mpa, reported_at=datetime(2025, 1, 1, 9, 0, tzinfo=MANILA))
        self.incident(mpa, reported_at=datetime(2026, 1, 1, 9, 0, tzinfo=MANILA))
        self.get(LIST_URL + "?page_size=1&utm_source=x")
        self.get(LIST_URL, "mpas")
        logs = {(row.path, row.status_code): row for row in ResearchApiAccessLog.objects.all()}
        listing = logs[(LIST_URL, 200)]
        self.assertEqual((listing.scope, listing.result_count), ("incident-stats:read", 1))
        self.assertEqual(logs[(LIST_URL, 403)].scope, "incident-stats:read")
        for row in logs.values():
            self.assertNotIn("?", row.path)
            self.assertNotIn(self.tokens["stats"].token, json.dumps([row.path, row.user_agent]))

    def test_query_count_does_not_grow_with_number_of_incidents(self):
        self.many(3, self.mpa("Warm"))
        self.assertEqual(self.get(LIST_URL).status_code, 200)  # warm-up: first-use credential write

        def count():
            with CaptureQueriesContext(connection) as queries:
                self.assertEqual(self.get(LIST_URL + "?page_size=100").status_code, 200)
            return len(queries)

        small = count()
        for index in range(8):
            mpa = self.mpa(f"Grow {index}")
            for year in (2024, 2025, 2026):
                self.many(5, mpa, reported_at=datetime(year, 4, 4, 9, 0, tzinfo=MANILA))
        self.assertEqual(len(self.rows()), 25)
        self.assertEqual(count(), small)

    # ---------- other datasets are unchanged ----------
    def test_other_datasets_do_not_leak_incident_data(self):
        self.incident(with_analysis=True)
        for path in ("/api/v1/research/mpas/", "/api/v1/research/ordinances/", "/api/v1/research/ecosystems/"):
            text = self.get(path, "all").content.decode()
            for needle in ("HIDDEN", "total_incidents", "by_severity"):
                self.assertNotIn(needle, text, path)

    def test_the_statistics_never_modify_incident_data(self):
        self.many(3, self.mpa("Readonly"), with_analysis=True)
        before = list(FieldIncident.objects.order_by("incident_id").values_list("incident_id", "status", "severity", "review_status", "updated_at"))
        analysis_before = FieldIncidentAnalysis.objects.count()
        for _ in range(2):
            self.get(LIST_URL)
        self.assertEqual(before, list(FieldIncident.objects.order_by("incident_id").values_list("incident_id", "status", "severity", "review_status", "updated_at")))
        self.assertEqual(analysis_before, FieldIncidentAnalysis.objects.count())

