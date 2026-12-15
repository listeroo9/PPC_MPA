import json
import os
import unittest
import uuid
from datetime import date, timedelta
from unittest import mock
from urllib.parse import parse_qs, urlparse

from django.core.cache import cache
from django.db import IntegrityError, connection, transaction
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import (
    EffectivenessAssessment,
    MeatAssessmentResponse,
    MeatItem,
    Mpa,
    ResearchApiAccessLog,
    Role,
    User,
)
from apps.domain.services.meat import calculate_meat_result, set_meat_assessment_lifecycle
from apps.identity.services import issue_login_tokens

from .services import issue_research_client

HMAC_KEY = "research-effectiveness-tests-hmac-key"
LIST_URL = "/api/v1/research/effectiveness-assessments/"

TOP_KEYS = {"id", "assessment_date", "status", "reviewed_at", "mpa", "result", "responses"}
MPA_KEYS = {"id", "name", "mpa_type", "date_established", "research_mpa_available"}
RESULT_KEYS = {
    "level_scores", "total_cumulative_score", "overall_rating", "management_level_achieved",
    "thresholds_satisfied", "age_years", "management_focus_scores",
}
FOCUS_KEYS = {"actual", "max", "percentage", "item_codes"}
RESPONSE_KEYS = {
    "item_code", "sequence", "level_number", "section_code", "title", "guide_question",
    "max_points", "is_threshold", "actual_points",
}
FOCUS_MAXIMA = {
    "management-plan": 9, "management-body": 11, "legal-instrument": 5, "community-participation": 2,
    "financing": 12, "iec": 7, "enforcement": 20, "monitoring-evaluation": 16, "site-development": 2,
}

# Values written ONLY into internal columns: none may ever appear in a response body.
INTERNAL_MARKERS = [
    "INTERNAL-EVALUATOR-NAME", "INTERNAL-EVALUATOR-ORG", "INTERNAL-EVALUATOR-ROLE", "INTERNAL-ASSESSMENT-NOTES",
    "INTERNAL-ADMIN-FEEDBACK", "INTERNAL-ITEM-REMARK", "INTERNAL-SUBMITTER", "INTERNAL-REVIEWER",
]
FORBIDDEN_KEYS = [
    "submitted_by", "reviewed_by", "returned_by", "evaluator_name", "evaluator_organization", "evaluator_role",
    "notes", "admin_feedback", "remarks", "verification_guidance", "returned_at", "created_at", "updated_at",
    "archived_at", "archive_reason", "storage_key", "audit", "notification", "credential",
]


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class ResearchEffectivenessApiTests(TestCase):
    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        now = timezone.now()
        self.admin = self._user("admin", "INTERNAL-REVIEWER")
        self.staff = self._user("staff", "INTERNAL-SUBMITTER")
        self.api = APIClient()
        self.items = list(MeatItem.objects.order_by("sequence_number"))
        self.assertEqual(len(self.items), 48, "the test database must contain the 48-item MEAT catalog")
        self.tokens = {}
        for label, scopes in {
            "effectiveness": ["effectiveness:read"],
            "mpas": ["mpas:read"],
            "ordinances": ["ordinances:read"],
            "all": ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read"],
        }.items():
            self.tokens[label] = issue_research_client(
                actor=self.admin, name=f"Effectiveness test {label}", organization="Test University",
                contact_email="effectiveness-test@example.invalid", purpose="Research effectiveness endpoint tests",
                scopes=scopes, expires_at=now + timedelta(days=1),
            )

    # ---------- fixtures ----------
    def _user(self, role_code, label):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code=role_code),
            email=f"{label.lower()}-{uuid.uuid4().hex[:8]}@example.invalid", display_name=label,
            password_hash=None, status="active", must_change_password=False, created_at=now, updated_at=now,
        )

    def mpa(self, name="Test MPA", **overrides):
        now = timezone.now()
        values = dict(
            mpa_id=uuid.uuid4(), name=name, mpa_type="marine reserve", status="active",
            date_established=date(2010, 1, 1), declared_area_ha="70.0000", created_by=self.admin,
            archive_reason=None, legacy_mpa_id=f"legacy-{uuid.uuid4().hex[:8]}", created_at=now, updated_at=now,
        )
        values.update(overrides)
        return Mpa.objects.create(**values)

    def assessment(self, mpa, status="reviewed", when=date(2024, 6, 1), points=None, responses=True, **overrides):
        """points: callable(item) -> int|None (default: every item at max_points)."""
        now = timezone.now()
        values = dict(
            assessment_id=uuid.uuid4(), mpa=mpa, assessment_date=when, submitted_by=self.staff, status=status,
            evaluator_name="INTERNAL-EVALUATOR-NAME", evaluator_organization="INTERNAL-EVALUATOR-ORG",
            evaluator_role="INTERNAL-EVALUATOR-ROLE", notes="INTERNAL-ASSESSMENT-NOTES",
            admin_feedback="INTERNAL-ADMIN-FEEDBACK", reviewed_by=self.admin if status == "reviewed" else None,
            reviewed_at=now if status == "reviewed" else None, created_at=now, updated_at=now,
        )
        values.update(overrides)
        assessment = EffectivenessAssessment.objects.create(**values)
        if responses:
            self.respond(assessment, points)
        return assessment

    def respond(self, assessment, points=None, items=None):
        points = points or (lambda item: item.max_points)
        now = timezone.now()
        MeatAssessmentResponse.objects.bulk_create(
            [
                MeatAssessmentResponse(
                    response_id=uuid.uuid4(), assessment=assessment, meat_item=item, actual_points=points(item),
                    remarks="INTERNAL-ITEM-REMARK", created_at=now, updated_at=now,
                )
                for item in (items if items is not None else self.items)
            ]
        )

    def expected_result(self, assessment, points):
        mpa = Mpa.objects.get(pk=assessment.mpa_id)
        responses = [mock.Mock(meat_item_id=item.meat_item_id, actual_points=points(item)) for item in self.items]
        return calculate_meat_result(
            items=self.items, responses=responses, assessment_date=assessment.assessment_date,
            establishment_date=mpa.date_established,
        )

    def get(self, path, token="effectiveness", **extra):
        headers = {}
        if token is not None:
            plaintext = self.tokens[token].token if token in self.tokens else token
            headers["HTTP_AUTHORIZATION"] = f"Bearer {plaintext}"
        headers.update(extra)
        return self.api.get(path, **headers)

    def detail_url(self, assessment):
        return f"{LIST_URL}{assessment.assessment_id}/"

    def listed_ids(self):
        return [row["id"] for row in self.get(LIST_URL + "?page_size=100").json()["results"]]

    # ---------- authentication / scope ----------
    def test_scope_and_authentication(self):
        assessment = self.assessment(self.mpa())
        for path in (LIST_URL, self.detail_url(assessment)):
            self.assertEqual(self.get(path, "effectiveness").status_code, 200)
            self.assertEqual(self.get(path, "all").status_code, 200)
            self.assertEqual(self.get(path, "mpas").status_code, 403)
            self.assertEqual(self.get(path, "ordinances").status_code, 403)
            self.assertEqual(self.get(path, None).status_code, 401)
            self.assertEqual(self.get(path, "ppcr_000000000000_" + "x" * 43).status_code, 401)
        self.assertEqual(self.get("/api/v1/research/mpas/", "effectiveness").status_code, 403)
        self.assertEqual(self.get("/api/v1/research/ordinances/", "effectiveness").status_code, 403)

    def test_revoked_and_expired_tokens_share_the_generic_failure(self):
        from .services import revoke_research_client

        invalid = self.get(LIST_URL, "ppcr_111111111111_" + "y" * 43)
        revoke_research_client(actor=self.admin, client_id=self.tokens["effectiveness"].client.research_client_id, reason="t")
        revoked = self.get(LIST_URL, "effectiveness")
        expired_client = self.tokens["all"].client
        type(expired_client).objects.filter(pk=expired_client.pk).update(
            created_at=timezone.now() - timedelta(minutes=5), expires_at=timezone.now() - timedelta(minutes=1)
        )
        expired = self.get(LIST_URL, "all")
        for response in (invalid, revoked, expired):
            self.assertEqual(response.status_code, 401)
        self.assertEqual(len({invalid.content, revoked.content, expired.content}), 1)

    def test_jwts_cannot_use_research_and_research_tokens_cannot_use_operational_endpoints(self):
        assessment = self.assessment(self.mpa())
        for user in (self.admin, self.staff):
            jwt = issue_login_tokens(user)["access"]
            for path in (LIST_URL, self.detail_url(assessment)):
                self.assertEqual(self.get(path, jwt).status_code, 401)
        for path in (
            "/api/v1/meat-assessments/",
            f"/api/v1/meat-assessments/{assessment.assessment_id}/",
            "/api/v1/meat-items/",
            "/api/v1/admin/research-api-clients/",
        ):
            self.assertIn(self.get(path, "all").status_code, {401, 403}, path)
        # The existing public MEAT endpoint is unchanged and needs no credential.
        self.assertEqual(self.api.get("/api/v1/public/meat-effectiveness/").status_code, 200)

    def test_read_only_and_query_credentials_rejected(self):
        for method in ("post", "put", "patch", "delete"):
            response = getattr(self.api, method)(LIST_URL, HTTP_AUTHORIZATION=f"Bearer {self.tokens['effectiveness'].token}")
            self.assertEqual(response.status_code, 405, method)
        self.assertEqual(self.get(LIST_URL + "?token=abc").status_code, 400)
        self.assertEqual(self.get(LIST_URL + "?access_token=abc").status_code, 400)

    # ---------- eligibility ----------
    def test_inactive_assessments_are_never_research_data_and_lifecycle_details_never_leak(self):
        mpa = self.mpa()
        inactive = self.assessment(mpa, when=date(2024, 6, 1))
        reactivated = self.assessment(mpa, when=date(2023, 6, 1))
        set_meat_assessment_lifecycle(assessment_id=inactive.pk, actor=self.admin, target="inactive", reason="INTERNAL-LIFECYCLE-REASON")
        set_meat_assessment_lifecycle(assessment_id=reactivated.pk, actor=self.admin, target="inactive", reason="INTERNAL-LIFECYCLE-REASON")
        set_meat_assessment_lifecycle(assessment_id=reactivated.pk, actor=self.admin, target="active", reason="INTERNAL-LIFECYCLE-REASON")
        listing = self.get(LIST_URL + "?page_size=100")
        self.assertEqual(listing.status_code, 200)
        self.assertEqual([row["id"] for row in listing.json()["results"]], [str(reactivated.assessment_id)])
        self.assertEqual(listing.json()["count"], 1, "an inactive assessment is not counted")
        missing = self.get(self.detail_url(inactive))
        unknown = self.get(f"{LIST_URL}{uuid.uuid4()}/")
        self.assertEqual(missing.status_code, 404)
        self.assertEqual(missing.json(), unknown.json(), "an inactive assessment is indistinguishable from an unknown id")
        detail = self.get(self.detail_url(reactivated))
        self.assertEqual(detail.status_code, 200)
        for body in (listing.content.decode(), detail.content.decode()):
            self.assertNotIn("INTERNAL-LIFECYCLE-REASON", body)
            self.assertNotIn("INTERNAL-REVIEWER", body, "the Admin who changed the lifecycle is never exposed")
            self.assertNotIn("lifecycle", body)

    def test_only_reviewed_assessments_are_visible(self):
        mpa = self.mpa()
        reviewed = self.assessment(mpa, "reviewed")
        hidden = {status: self.assessment(mpa, status, when=date(2023, 1, 1)) for status in ("draft", "submitted", "returned")}
        listing = self.get(LIST_URL).json()
        self.assertEqual([row["id"] for row in listing["results"]], [str(reviewed.assessment_id)])
        self.assertEqual(listing["count"], 1)
        unknown = self.get(f"{LIST_URL}{uuid.uuid4()}/")
        self.assertEqual(unknown.status_code, 404)
        for status, assessment in hidden.items():
            response = self.get(self.detail_url(assessment))
            self.assertEqual(response.status_code, 404, status)
            self.assertEqual(response.content, unknown.content, "ineligible and unknown ids are indistinguishable")
        self.assertEqual(self.get(self.detail_url(reviewed)).status_code, 200)

    def test_historical_reviewed_assessments_all_remain_visible(self):
        mpa = self.mpa()
        created = [self.assessment(mpa, when=date(year, 5, 1)) for year in (2019, 2021, 2023)]
        self.assertEqual(set(self.listed_ids()), {str(a.assessment_id) for a in created})

    def test_linked_mpa_state_does_not_hide_a_reviewed_assessment_but_deletion_does(self):
        available = self.assessment(self.mpa("Available"))
        archived = self.assessment(self.mpa("Archived", status="archived", archived_at=timezone.now(), archive_reason="closed"))
        pending = self.assessment(self.mpa("Pending", status="pending"))
        deleted = self.assessment(self.mpa("Deleted", deleted_at=timezone.now()))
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
        self.assertEqual(self.get(self.detail_url(archived)).status_code, 200)
        self.assertEqual(self.get(self.detail_url(available)).status_code, 200)
        self.assertEqual(self.get(self.detail_url(pending)).status_code, 200)

    # ---------- publication integrity (malformed `reviewed` rows) ----------
    def assert_not_published(self, assessment, sibling):
        listing = self.get(LIST_URL + "?page_size=100").json()
        self.assertEqual([row["id"] for row in listing["results"]], [str(sibling.assessment_id)])
        self.assertEqual(listing["count"], 1, "count stays consistent with the filtered list")
        unknown = self.get(f"{LIST_URL}{uuid.uuid4()}/")
        response = self.get(self.detail_url(assessment))
        self.assertEqual((response.status_code, response.content), (404, unknown.content))
        self.assertNotIn(str(assessment.assessment_id), self.get(LIST_URL).content.decode())
        self.assertEqual(self.get(self.detail_url(sibling)).status_code, 200)

    def test_reviewed_rows_with_incomplete_response_sets_are_never_published(self):
        mpa = self.mpa()
        sibling = self.assessment(mpa, when=date(2024, 1, 1))
        for count in (0, 1, 47):
            bad = self.assessment(mpa, when=date(2022, 1, 1) + timedelta(days=count), responses=False)
            if count:
                self.respond(bad, items=self.items[:count])
            self.assert_not_published(bad, sibling)
            EffectivenessAssessment.objects.filter(pk=bad.pk).delete()

    def test_reviewed_row_without_mpa_date_established_is_never_published(self):
        sibling = self.assessment(self.mpa("Complete"), when=date(2024, 1, 1))
        undated = self.assessment(self.mpa("Undated", date_established=None))  # complete 48 responses
        self.assert_not_published(undated, sibling)
        self.assertNotIn('"result": null', self.get(LIST_URL).content.decode().replace('"result":null', '"result": null'))

    def test_duplicate_or_outside_catalog_responses_are_impossible_and_wrong_catalog_size_publishes_nothing(self):
        mpa = self.mpa()
        assessment = self.assessment(mpa)
        with self.assertRaises(IntegrityError), transaction.atomic():
            self.respond(assessment, items=[self.items[0]])  # (assessment_id, meat_item_id) is UNIQUE
        with self.assertRaises(IntegrityError), transaction.atomic():
            MeatAssessmentResponse.objects.create(
                response_id=uuid.uuid4(), assessment=assessment, meat_item_id=uuid.uuid4(), actual_points=1,
                created_at=timezone.now(), updated_at=timezone.now(),
            )  # foreign key to the catalog
        self.assertEqual(self.get(self.detail_url(assessment)).status_code, 200)
        with mock.patch("apps.research.effectiveness_selectors.MEAT_ITEM_COUNT", 47):
            self.assertEqual(self.get(LIST_URL).json()["results"], [])
            self.assertEqual(self.get(self.detail_url(assessment)).status_code, 404)

    def test_integrity_guard_does_not_score_anything(self):
        mpa = self.mpa()
        self.assessment(mpa, responses=False)
        with mock.patch("apps.research.effectiveness_selectors.calculate_meat_result") as spy:
            self.assertEqual(self.get(LIST_URL).json()["results"], [])
            spy.assert_not_called()

    # ---------- contract / privacy ----------
    def test_exact_key_sets_and_no_internal_data(self):
        assessment = self.assessment(self.mpa("Contract MPA"))
        listing = self.get(LIST_URL)
        detail = self.get(self.detail_url(assessment))
        row = listing.json()["results"][0]
        self.assertEqual(set(row), TOP_KEYS)
        self.assertEqual(row, detail.json(), "list item and detail share one shape")
        self.assertEqual(set(row["mpa"]), MPA_KEYS)
        self.assertEqual(set(row["result"]), RESULT_KEYS)
        self.assertEqual(set(row["result"]["management_focus_scores"]), set(FOCUS_MAXIMA))
        for focus in row["result"]["management_focus_scores"].values():
            self.assertEqual(set(focus), FOCUS_KEYS)
        self.assertEqual(len(row["responses"]), 48)
        for response in row["responses"]:
            self.assertEqual(set(response), RESPONSE_KEYS)
        self.assertEqual(row["status"], "reviewed")
        for response in (listing, detail):
            text = response.content.decode()
            for marker in INTERNAL_MARKERS:
                self.assertNotIn(marker, text, marker)
            for key in FORBIDDEN_KEYS:
                self.assertNotIn(f'"{key}"', text, key)
            self.assertNotIn(self.tokens["effectiveness"].token, text)
            self.assertNotIn("Bearer", text)
        self.assertIsInstance(row["result"]["management_focus_scores"]["financing"]["percentage"], float)

    def test_mpa_date_established_is_the_current_value_read_at_request_time(self):
        mpa = self.mpa(date_established=date(2010, 6, 15))
        assessment = self.assessment(mpa, when=date(2017, 6, 15))
        first = self.get(self.detail_url(assessment)).json()
        self.assertEqual(first["mpa"]["date_established"], "2010-06-15")
        self.assertEqual((first["result"]["age_years"], first["result"]["management_level_achieved"]), (7, "Institutionalized"))
        Mpa.objects.filter(pk=mpa.pk).update(date_established=date(2012, 6, 15))
        second = self.get(self.detail_url(assessment)).json()
        self.assertEqual(second["mpa"]["date_established"], "2012-06-15")
        self.assertEqual(second["result"]["age_years"], 5)
        self.assertEqual(second["result"]["management_level_achieved"], "Sustained", "derived at read time, not a snapshot")

    # ---------- scoring parity (no Research-specific reinterpretation) ----------
    def check_scoring(self, points, mpa_kwargs=None, when=date(2024, 6, 1)):
        assessment = self.assessment(self.mpa(**(mpa_kwargs or {})), when=when, points=points)
        body = self.get(self.detail_url(assessment)).json()
        self.assertEqual(body["result"], self.expected_result(assessment, points))
        return body

    def test_result_matches_the_domain_calculation_for_representative_cases(self):
        full = self.check_scoring(lambda item: item.max_points)
        self.assertEqual(full["result"]["total_cumulative_score"], 84)
        self.assertEqual(full["result"]["level_scores"], {"1": 27, "2": 15, "3": 21, "4": 21})
        self.assertEqual((full["result"]["management_level_achieved"], full["result"]["overall_rating"]), ("Institutionalized", "Excellent"))
        self.assertEqual({k: v["max"] for k, v in full["result"]["management_focus_scores"].items()}, FOCUS_MAXIMA)
        self.assertTrue(all(full["result"]["thresholds_satisfied"].values()))

        zero = self.check_scoring(lambda item: 0)
        self.assertEqual((zero["result"]["total_cumulative_score"], zero["result"]["overall_rating"], zero["result"]["management_level_achieved"]), (0, "Fair", "Under Establishment"))

        level_one = self.check_scoring(lambda item: item.max_points if item.level_number == 1 else 0)
        self.assertEqual(level_one["result"]["management_level_achieved"], "Established")

        threshold = next(item for item in self.items if item.is_threshold and item.level_number == 1)
        blocked = self.check_scoring(lambda item: 0 if item.meat_item_id == threshold.meat_item_id else item.max_points)
        self.assertEqual(blocked["result"]["total_cumulative_score"], 84 - threshold.max_points)
        self.assertIs(blocked["result"]["thresholds_satisfied"]["1"], False)
        self.assertEqual(blocked["result"]["management_level_achieved"], "Under Establishment", "a failed threshold blocks every level (hierarchical)")

    def test_age_gate_and_unresolved_24_and_null_points(self):
        before = self.check_scoring(lambda item: item.max_points, {"date_established": date(2010, 6, 15)}, when=date(2017, 6, 14))
        self.assertEqual((before["result"]["age_years"], before["result"]["management_level_achieved"]), (6, "Sustained"))
        on = self.check_scoring(lambda item: item.max_points, {"date_established": date(2010, 6, 15)}, when=date(2017, 6, 15))
        self.assertEqual((on["result"]["age_years"], on["result"]["management_level_achieved"]), (7, "Institutionalized"))

        three = next(item for item in self.items if item.level_number == 1 and item.max_points == 3)
        unresolved = self.check_scoring(lambda item: 0 if item.meat_item_id == three.meat_item_id else (item.max_points if item.level_number == 1 else 0))
        self.assertEqual((unresolved["result"]["total_cumulative_score"], unresolved["result"]["overall_rating"]), (24, "Unresolved (24)"))

        first_code = self.items[0].meat_item_id
        nulled = self.check_scoring(lambda item: None if item.meat_item_id == first_code else item.max_points)
        self.assertIsNone(nulled["responses"][0]["actual_points"])
        self.assertEqual(nulled["result"]["total_cumulative_score"], 84 - self.items[0].max_points, "NULL counts as 0, exactly as the domain does")

    def test_the_domain_function_is_the_only_scoring_authority(self):
        assessment = self.assessment(self.mpa())
        sentinel = {
            "level_scores": {"1": 1, "2": 2, "3": 3, "4": 4}, "total_cumulative_score": 10, "overall_rating": "SENTINEL",
            "management_level_achieved": "SENTINEL-LEVEL", "thresholds_satisfied": {"1": True, "2": False, "3": True, "4": False},
            "age_years": 99, "management_focus_scores": {"x": {"actual": 1, "max": 2, "percentage": 50.0, "item_codes": ["1.1.1"]}},
        }
        with mock.patch("apps.research.effectiveness_selectors.calculate_meat_result", return_value=sentinel) as patched:
            body = self.get(self.detail_url(assessment)).json()
        patched.assert_called_once()
        self.assertEqual(body["result"], sentinel, "the API serves the domain output verbatim")

    # ---------- items / responses ----------
    def test_items_and_responses_keep_catalog_identity_order_and_points(self):
        points = lambda item: item.max_points if item.sequence_number % 2 else 0
        body = self.check_scoring(points)
        responses = body["responses"]
        self.assertEqual([r["sequence"] for r in responses], sorted(r["sequence"] for r in responses))
        for response, item in zip(responses, self.items):
            self.assertEqual(
                (response["item_code"], response["level_number"], response["max_points"], response["is_threshold"], response["actual_points"], response["title"], response["guide_question"]),
                (item.item_code, item.level_number, item.max_points, item.is_threshold, points(item), item.title, item.guide_question),
            )
        self.assertEqual({r["level_number"] for r in responses}, {1, 2, 3, 4})
        self.assertTrue(any(r["is_threshold"] for r in responses))

    # ---------- ordering / pagination ----------
    def test_ordering_is_newest_first_with_a_stable_tie_break(self):
        mpa_a, mpa_b = self.mpa("A"), self.mpa("B")
        made = [
            self.assessment(mpa_a, when=date(2021, 1, 1)), self.assessment(mpa_b, when=date(2023, 1, 1)),
            self.assessment(mpa_a, when=date(2023, 1, 1)), self.assessment(mpa_a, when=date(2023, 1, 1)),
            self.assessment(mpa_b, when=date(2019, 1, 1)),
        ]
        expected = [str(a.assessment_id) for a in sorted(made, key=lambda a: (-a.assessment_date.toordinal(), str(a.mpa_id), str(a.assessment_id)))]
        self.assertEqual(self.listed_ids(), expected)
        self.assertEqual(self.listed_ids(), expected, "repeatable")

    def test_pagination_links_are_sanitized_and_compatible_with_the_downloader(self):
        mpa = self.mpa()
        for index in range(5):
            self.assessment(mpa, when=date(2015 + index, 3, 1))
        first = self.get(LIST_URL + "?page_size=2&utm_source=x&session=abc").json()
        self.assertEqual((first["count"], len(first["results"]), first["previous"]), (5, 2, None))
        parsed = urlparse(first["next"])
        self.assertEqual(parsed.path, LIST_URL)
        self.assertEqual(parse_qs(parsed.query), {"page": ["2"], "page_size": ["2"]})
        self.assertEqual(set(first), {"count", "next", "previous", "results"})
        seen, page = [r["id"] for r in first["results"]], 2
        while True:
            body = self.get(f"{LIST_URL}?page={page}&page_size=2").json()
            seen.extend(r["id"] for r in body["results"])
            self.assertNotIn("ppcr_", json.dumps([body["next"], body["previous"]]))
            if not body["next"]:
                break
            page += 1
        self.assertEqual((len(seen), len(set(seen))), (5, 5))
        self.assertEqual(self.get(LIST_URL + "?page=99").status_code, 404)
        for bad in ("abc", "0", "-1"):
            self.assertEqual(self.get(LIST_URL + f"?page_size={bad}").status_code, 400)
        self.assertEqual(len(self.get(LIST_URL + "?page_size=1000").json()["results"]), 5)

    # ---------- headers / logging ----------
    def test_cache_headers_on_success_and_errors(self):
        assessment = self.assessment(self.mpa())
        checks = [
            (self.get(LIST_URL), 200), (self.get(self.detail_url(assessment)), 200), (self.get(LIST_URL, "mpas"), 403),
            (self.get(f"{LIST_URL}{uuid.uuid4()}/"), 404), (self.get(LIST_URL, None), 401),
            (self.api.head(LIST_URL, HTTP_AUTHORIZATION=f"Bearer {self.tokens['effectiveness'].token}"), 200),
        ]
        for response, status in checks:
            self.assertEqual(response.status_code, status)
            self.assertEqual(response["Cache-Control"], "private, no-store")
            self.assertIn("Authorization", response["Vary"])

    def test_access_log_records_scope_counts_and_no_secrets(self):
        mpa = self.mpa()
        first = self.assessment(mpa, when=date(2023, 1, 1))
        self.assessment(mpa, when=date(2024, 1, 1))
        self.get(LIST_URL + "?page_size=1&utm_source=x")
        self.get(self.detail_url(first))
        self.get(LIST_URL, "mpas")
        self.get(f"{LIST_URL}{uuid.uuid4()}/")
        logs = {(row.path, row.status_code): row for row in ResearchApiAccessLog.objects.all()}
        listing = logs[(LIST_URL, 200)]
        self.assertEqual((listing.scope, listing.result_count), ("effectiveness:read", 1))
        self.assertEqual(logs[(self.detail_url(first).split("?")[0], 200)].result_count, 1)
        self.assertEqual(logs[(LIST_URL, 403)].scope, "effectiveness:read")
        missing = next(row for (path, status), row in logs.items() if status == 404)
        self.assertIsNone(missing.result_count)
        for row in logs.values():
            self.assertNotIn("?", row.path)
            self.assertNotIn(self.tokens["effectiveness"].token, json.dumps([row.path, row.user_agent]))

    # ---------- performance ----------
    def test_query_count_does_not_grow_with_number_of_assessments(self):
        mpa = self.mpa()
        for year in (2020, 2021):
            self.assessment(mpa, when=date(year, 1, 1))
        for path in (LIST_URL, self.detail_url(EffectivenessAssessment.objects.first())):
            self.assertEqual(self.get(path).status_code, 200)  # warm-up: first-use credential write

        def count(path):
            with CaptureQueriesContext(connection) as queries:
                self.assertEqual(self.get(path).status_code, 200)
            return len(queries)

        small = count(LIST_URL + "?page_size=100")
        for year in range(2010, 2016):
            self.assessment(self.mpa(f"MPA {year}"), when=date(year, 1, 1))
        self.assertEqual(len(self.get(LIST_URL + "?page_size=100").json()["results"]), 8)
        self.assertEqual(count(LIST_URL + "?page_size=100"), small)

    # ---------- other research datasets are unchanged ----------
    def test_other_datasets_do_not_leak_effectiveness_data(self):
        self.assessment(self.mpa())
        for path in ("/api/v1/research/mpas/", "/api/v1/research/ordinances/"):
            text = self.get(path, "all").content.decode()
            for needle in ("INTERNAL", "management_level_achieved", "guide_question"):
                self.assertNotIn(needle, text, path)
