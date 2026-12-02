import os
import unittest
import uuid
from datetime import date

from django.contrib.gis.geos import GEOSGeometry
from django.core.cache import cache
from django.db import connection
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import (
    EffectivenessAssessment,
    MeatAssessmentResponse,
    MeatItem,
    Mpa,
    MpaComponentBoundaryVersion,
    Role,
    User,
)
from apps.domain.services.meat import calculate_meat_result

LIST_URL = "/api/v1/public/meat-effectiveness/"
BOUNDARY = "MULTIPOLYGON(((119 10,119 11,120 11,120 10,119 10)))"


def detail_url(mpa):
    return f"/api/v1/public/mpas/{mpa.mpa_id}/meat-effectiveness/"


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class PublicMeatEligibilityTests(TestCase):
    """Public MEAT results are disclosed only for MPAs the public MPA projection (GET /public/mpas/) discloses."""

    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        self.api = APIClient()
        now = timezone.now()
        self.admin, self.staff = (
            User.objects.create(
                user_id=uuid.uuid4(), role=Role.objects.get(role_code=role), email=f"{role}-{uuid.uuid4().hex[:8]}@example.invalid",
                display_name=role, password_hash=None, status="active", must_change_password=False, created_at=now, updated_at=now,
            )
            for role in ("admin", "staff")
        )
        self.items = list(MeatItem.objects.order_by("sequence_number"))
        self.assertEqual(len(self.items), 48, "the test database must contain the 48-item MEAT catalog")

    def mpa(self, name, *, published=True, **overrides):
        now = timezone.now()
        values = dict(
            mpa_id=uuid.uuid4(), name=name, mpa_type="marine reserve", status="active", date_established=date(2010, 1, 1),
            declared_area_ha="70.0000", created_by=self.admin, archive_reason=None,
            legacy_mpa_id=f"legacy-{uuid.uuid4().hex[:8]}", created_at=now, updated_at=now,
        )
        values.update(overrides)
        mpa = Mpa.objects.create(**values)
        if published:
            component_id = uuid.uuid4()
            with connection.cursor() as cursor:
                cursor.execute(
                    "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, name, component_type, "
                    "parent_component_id, status, display_order, retired_at, verification_status, boundary) "
                    "VALUES (%s, %s, %s, 'reserve', NULL, 'active', 0, NULL, 'unreviewed', NULL)",
                    [component_id, mpa.mpa_id, f"{name} core"],
                )
            MpaComponentBoundaryVersion.objects.create(
                boundary_version_id=uuid.uuid4(), spatial_component_id=component_id, geometry=GEOSGeometry(BOUNDARY, srid=4326),
                status="current", verification_status="verified", verified_by=self.admin, verified_at=now, source_checked=True,
                created_by=self.admin, created_at=now, updated_at=now,
            )
        return mpa

    def assessment(self, mpa, *, status="reviewed", when=date(2024, 6, 1), points=lambda item: item.max_points):
        now = timezone.now()
        assessment = EffectivenessAssessment.objects.create(
            assessment_id=uuid.uuid4(), mpa=mpa, assessment_date=when, submitted_by=self.staff, status=status,
            evaluator_name="Evaluator", reviewed_by=self.admin if status == "reviewed" else None,
            reviewed_at=now if status == "reviewed" else None, created_at=now, updated_at=now,
        )
        MeatAssessmentResponse.objects.bulk_create([
            MeatAssessmentResponse(
                response_id=uuid.uuid4(), assessment=assessment, meat_item=item, actual_points=points(item), created_at=now, updated_at=now,
            )
            for item in self.items
        ])
        return assessment

    def listed(self):
        response = self.api.get(LIST_URL)
        self.assertEqual(response.status_code, 200, response.content)
        return {row["mpa_id"]: row for row in response.json()}

    def test_eligible_mpa_returns_latest_reviewed_with_backend_result(self):
        mpa = self.mpa("Eligible")
        self.assessment(mpa, when=date(2023, 1, 1))
        half = lambda item: 0 if item.sequence_number % 2 else item.max_points  # noqa: E731
        latest = self.assessment(mpa, when=date(2024, 6, 1), points=half)
        for status in ("draft", "submitted", "returned"):
            self.assessment(mpa, status=status, when=date(2025, 1, 1))
        responses = list(MeatAssessmentResponse.objects.filter(assessment=latest))
        expected = calculate_meat_result(
            items=self.items, responses=responses, assessment_date=latest.assessment_date, establishment_date=mpa.date_established,
        )
        rows = self.listed()
        self.assertEqual(list(rows), [str(mpa.mpa_id)])
        self.assertEqual(rows[str(mpa.mpa_id)]["assessment_date"], "2024-06-01")
        self.assertEqual(rows[str(mpa.mpa_id)]["result"]["total_cumulative_score"], expected["total_cumulative_score"])
        detail = self.api.get(detail_url(mpa))
        self.assertEqual(detail.status_code, 200, detail.content)
        self.assertEqual(detail.json(), rows[str(mpa.mpa_id)])

    def test_ineligible_mpas_are_excluded_from_both_endpoints(self):
        eligible = self.mpa("Eligible")
        ineligible = [
            self.mpa("Pending", status="pending"),
            self.mpa("In review", status="review"),
            self.mpa("Archived", status="archived", archived_at=timezone.now(), archive_reason="closed"),
            self.mpa("Deleted", deleted_at=timezone.now()),
            self.mpa("No published boundary", published=False),
        ]
        for mpa in [eligible, *ineligible]:
            self.assessment(mpa)
        self.assertEqual(list(self.listed()), [str(eligible.mpa_id)])
        for mpa in ineligible:
            response = self.api.get(detail_url(mpa))
            self.assertEqual(response.status_code, 404, mpa.name)

    def test_only_reviewed_assessments_are_public(self):
        mpa = self.mpa("Unreviewed only")
        for status in ("draft", "submitted", "returned"):
            self.assessment(mpa, status=status)
        self.assertEqual(self.listed(), {})
        self.assertEqual(self.api.get(detail_url(mpa)).status_code, 404)

    def test_show_assessment_dates_setting_withholds_dates_from_both_endpoints_immediately(self):
        mpa = self.mpa("Dated")
        self.assessment(mpa, when=date(2023, 1, 1))
        latest = self.assessment(mpa, when=date(2024, 6, 1))
        admin = APIClient()
        admin.force_authenticate(user=self.admin)

        shown = self.listed()[str(mpa.mpa_id)]
        self.assertEqual(shown["assessment_date"], "2024-06-01")
        self.assertEqual(shown["result"]["age_years"], 14)

        changed = admin.patch("/api/v1/system-settings/", {"effectiveness": {"showAssessmentDates": False}}, format="json")
        self.assertEqual(changed.status_code, 200, changed.content)
        withheld = self.listed()[str(mpa.mpa_id)]
        detail = self.api.get(detail_url(mpa))
        self.assertEqual(detail.status_code, 200, detail.content)
        for row in (withheld, detail.json()):
            self.assertIsNone(row["assessment_date"])
            self.assertIsNone(row["result"]["age_years"])
            # Everything else is unchanged: the same latest assessment and backend result.
            self.assertEqual({**row["result"], "age_years": 14}, shown["result"])
        self.assertNotIn("2024-06-01", detail.content.decode())

        # Authenticated assessment records keep their dates.
        record = admin.get(f"/api/v1/meat-assessments/{latest.assessment_id}/")
        self.assertEqual(record.status_code, 200, record.content)
        self.assertEqual(record.json()["assessment_date"], "2024-06-01")

        # Re-enabling restores the dates on the next request (the public MEAT responses are not cached).
        admin.patch("/api/v1/system-settings/", {"effectiveness": {"showAssessmentDates": True}}, format="json")
        self.assertEqual(self.listed()[str(mpa.mpa_id)]["assessment_date"], "2024-06-01")
        # Ineligible MPAs stay excluded while dates are withheld.
        admin.patch("/api/v1/system-settings/", {"effectiveness": {"showAssessmentDates": False}}, format="json")
        hidden = self.mpa("Archived", status="archived", archived_at=timezone.now(), archive_reason="closed")
        self.assessment(hidden)
        self.assertEqual(list(self.listed()), [str(mpa.mpa_id)])
