"""MEAT assessment lifecycle (Active / Inactive, migration 020): authorization, workflow freeze, eligibility, ordering,
SQL guards and migration re-application. Concurrency is covered in ``test_meat_lifecycle_concurrency``."""

import os
import re
import unittest
import uuid
from datetime import date, timedelta
from pathlib import Path

from django.conf import settings
from django.contrib.gis.geos import GEOSGeometry
from django.core.cache import cache
from django.db import IntegrityError, connection, transaction
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import (
    AuditLog,
    EffectivenessAssessment,
    MeatAssessmentResponse,
    MeatItem,
    Mpa,
    MpaComponentBoundaryVersion,
    Notification,
    Role,
    User,
)
from apps.identity.services import issue_login_tokens

BASE = "/api/v1/meat-assessments/"
PUBLIC_LIST = "/api/v1/public/meat-effectiveness/"
BOUNDARY = "MULTIPOLYGON(((119 10,119 11,120 11,120 10,119 10)))"
REASON_MARKER = "LIFECYCLE-REASON-MARKER"
MIGRATION_020 = Path(settings.BASE_DIR).parent / "database" / "migrations" / "020_meat_assessment_lifecycle.sql"
LIFECYCLE_KEYS = {"lifecycle_status", "lifecycle_changed_at", "lifecycle_changed_by_id", "lifecycle_changed_by_name", "lifecycle_reason"}


def public_detail(mpa):
    return f"/api/v1/public/mpas/{mpa.mpa_id}/meat-effectiveness/"


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class MeatLifecycleTests(TestCase):
    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        self.api = APIClient()
        self.admin = self.user("admin", "Lifecycle Admin")
        self.other_admin = self.user("admin", "Second Admin")
        self.staff = self.user("staff", "Lifecycle Staff")
        self.items = list(MeatItem.objects.order_by("sequence_number"))
        self.assertEqual(len(self.items), 48, "the test database must contain the 48-item MEAT catalog")

    # ------------------------------------------------------------------ fixtures
    def user(self, role, name):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code=role), email=f"mlt-{uuid.uuid4().hex[:10]}@example.invalid",
            display_name=name, password_hash=None, status="active", must_change_password=False, created_at=now, updated_at=now,
        )

    def mpa(self, name="Lifecycle MPA", *, published=True):
        now = timezone.now()
        mpa = Mpa.objects.create(
            mpa_id=uuid.uuid4(), name=name, mpa_type="marine reserve", status="active", date_established=date(2010, 1, 1),
            declared_area_ha="70.0000", created_by=self.admin, archive_reason=None, legacy_mpa_id=f"legacy-{uuid.uuid4().hex[:8]}",
            created_at=now, updated_at=now,
        )
        if published:
            component_id = uuid.uuid4()
            with connection.cursor() as cursor:
                cursor.execute(
                    "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, name, component_type, parent_component_id, status, "
                    "display_order, retired_at, verification_status, boundary) VALUES (%s, %s, %s, 'reserve', NULL, 'active', 0, NULL, 'unreviewed', NULL)",
                    [component_id, mpa.mpa_id, f"{name} core"],
                )
            MpaComponentBoundaryVersion.objects.create(
                boundary_version_id=uuid.uuid4(), spatial_component_id=component_id, geometry=GEOSGeometry(BOUNDARY, srid=4326),
                status="current", verification_status="verified", verified_by=self.admin, verified_at=now, source_checked=True,
                created_by=self.admin, created_at=now, updated_at=now,
            )
        return mpa

    def assessment(self, mpa, *, status="reviewed", when=date(2024, 6, 1), reviewed_at=None, responses=True, assessment_id=None):
        now = timezone.now()
        reviewed = status == "reviewed"
        assessment = EffectivenessAssessment.objects.create(
            assessment_id=assessment_id or uuid.uuid4(), mpa=mpa, assessment_date=when, submitted_by=self.staff, status=status,
            evaluator_name="Evaluator", reviewed_by=self.admin if reviewed else None,
            reviewed_at=(reviewed_at or now) if reviewed else None, created_at=now, updated_at=now,
        )
        if responses:
            MeatAssessmentResponse.objects.bulk_create([
                MeatAssessmentResponse(response_id=uuid.uuid4(), assessment=assessment, meat_item=item, actual_points=item.max_points,
                                       created_at=now, updated_at=now)
                for item in self.items
            ])
        return assessment

    def login(self, user):
        if user is None:
            self.api.credentials()
        else:
            self.api.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(user)['access']}")

    def act(self, assessment, action, reason="Created for system testing", user=None):
        self.login(user or self.admin)
        body = {} if reason is None else {"reason": reason}
        return self.api.post(f"{BASE}{assessment.assessment_id}/{action}/", body, format="json")

    def refreshed(self, assessment):
        return EffectivenessAssessment.objects.get(pk=assessment.pk)

    def public_rows(self):
        self.login(None)
        response = self.api.get(PUBLIC_LIST)
        self.assertEqual(response.status_code, 200, response.content)
        return {row["mpa_id"]: row for row in response.json()}

    # ------------------------------------------------------------------ actions and authorization
    def test_admin_deactivates_and_reactivates_in_every_workflow_status_without_changing_it(self):
        mpa = self.mpa()
        for status in ("draft", "submitted", "returned", "reviewed"):
            with self.subTest(status=status):
                assessment = self.assessment(mpa, status=status)
                before = self.refreshed(assessment)
                response = self.act(assessment, "deactivate", f"Duplicate {status} record")
                self.assertEqual(response.status_code, 200, response.content)
                body = response.json()
                self.assertEqual((body["status"], body["lifecycle_status"]), (status, "inactive"))
                self.assertEqual(body["lifecycle_changed_by_id"], str(self.admin.user_id))
                self.assertEqual(body["lifecycle_changed_by_name"], "Lifecycle Admin")
                self.assertEqual(body["lifecycle_reason"], f"Duplicate {status} record")
                self.assertIsNotNone(body["lifecycle_changed_at"])

                response = self.act(assessment, "reactivate", "  Deactivated in error  ", user=self.other_admin)
                self.assertEqual(response.status_code, 200, response.content)
                after = self.refreshed(assessment)
                self.assertEqual((after.status, after.lifecycle_status), (status, "active"))
                self.assertEqual(after.lifecycle_reason, "Deactivated in error", "the reactivation reason is kept, trimmed")
                self.assertEqual(after.lifecycle_changed_by_id, self.other_admin.user_id)
                for field in ("assessment_date", "evaluator_name", "notes", "admin_feedback", "reviewed_by_id", "reviewed_at",
                              "returned_by_id", "returned_at", "submitted_by_id", "mpa_id"):
                    self.assertEqual(getattr(after, field), getattr(before, field), field)
                self.assertEqual(MeatAssessmentResponse.objects.filter(assessment=assessment).count(), 48)

                audits = list(AuditLog.objects.filter(entity_id=assessment.assessment_id).order_by("created_at"))
                self.assertEqual([a.action for a in audits], ["meat_assessment_deactivated", "meat_assessment_reactivated"])
                self.assertEqual(audits[0].actor_user_id, self.admin.user_id)
                self.assertEqual(audits[0].metadata["reason"], f"Duplicate {status} record")
                self.assertEqual(audits[0].metadata["previous_lifecycle_status"], "active")
                self.assertEqual(audits[0].metadata["new_lifecycle_status"], "inactive")
                self.assertEqual(audits[0].metadata["workflow_status"], status)
                self.assertEqual(audits[1].actor_user_id, self.other_admin.user_id)
                self.assertEqual(audits[1].metadata["reason"], "Deactivated in error")

                notes = list(Notification.objects.filter(recipient_user_id=self.staff.user_id, mpa_id=mpa.mpa_id,
                                                         deduplication_key__contains=str(assessment.assessment_id)).order_by("created_at"))
                self.assertEqual([n.notification_type for n in notes], ["meat_assessment_deactivated", "meat_assessment_reactivated"])
                self.assertIn(f"Duplicate {status} record", notes[0].message)

    def test_reason_is_required_trimmed_and_bounded_for_both_actions(self):
        assessment = self.assessment(self.mpa())
        for body_reason in (None, "", "   "):
            self.assertEqual(self.act(assessment, "deactivate", body_reason).status_code, 400, repr(body_reason))
        self.assertEqual(self.act(assessment, "deactivate", "x" * 4001).status_code, 400)
        self.login(self.admin)
        extra = self.api.post(f"{BASE}{assessment.assessment_id}/deactivate/", {"reason": "R", "status": "draft"}, format="json")
        self.assertEqual(extra.status_code, 400, "unknown fields are refused")
        self.assertEqual(self.refreshed(assessment).lifecycle_status, "active")
        self.assertEqual(self.act(assessment, "deactivate", "Test record").status_code, 200)
        for body_reason in (None, "", "   "):
            self.assertEqual(self.act(assessment, "reactivate", body_reason).status_code, 400, repr(body_reason))
        self.assertEqual(self.refreshed(assessment).lifecycle_status, "inactive")
        self.assertFalse(AuditLog.objects.filter(entity_id=assessment.assessment_id, action="meat_assessment_reactivated").exists())

    def test_only_admins_may_change_the_lifecycle(self):
        assessment = self.assessment(self.mpa(), status="draft")
        for action in ("deactivate", "reactivate"):
            self.assertEqual(self.act(assessment, action, user=self.staff).status_code, 403, action)
            self.login(None)
            self.assertEqual(self.api.post(f"{BASE}{assessment.assessment_id}/{action}/", {"reason": "R"}, format="json").status_code, 401)
        self.assertEqual(self.refreshed(assessment).lifecycle_status, "active")
        self.assertFalse(AuditLog.objects.filter(entity_id=assessment.assessment_id).exists())

    def test_repeated_actions_conflict_and_unknown_ids_are_not_found(self):
        assessment = self.assessment(self.mpa())
        stale = self.act(assessment, "reactivate")
        self.assertEqual((stale.status_code, stale.json()["code"]), (409, "meat_assessment_lifecycle_stale"))
        self.assertEqual(self.act(assessment, "deactivate").status_code, 200)
        stale = self.act(assessment, "deactivate")
        self.assertEqual((stale.status_code, stale.json()["code"]), (409, "meat_assessment_lifecycle_stale"))
        self.login(self.admin)
        self.assertEqual(self.api.post(f"{BASE}{uuid.uuid4()}/deactivate/", {"reason": "R"}, format="json").status_code, 404)

    # ------------------------------------------------------------------ inactive records are frozen
    def test_inactive_assessments_cannot_be_edited_submitted_reviewed_or_returned(self):
        mpa = self.mpa()
        draft = self.assessment(mpa, status="draft")
        submitted = self.assessment(mpa, status="submitted")
        for assessment in (draft, submitted):
            self.assertEqual(self.act(assessment, "deactivate").status_code, 200)
        self.login(self.staff)
        attempts = [
            self.api.patch(f"{BASE}{draft.assessment_id}/", {"notes": "changed"}, format="json"),
            self.api.put(f"{BASE}{draft.assessment_id}/responses/", {"responses": [{"item_code": self.items[0].item_code, "actual_points": 0}]}, format="json"),
            self.api.post(f"{BASE}{draft.assessment_id}/submit/", {}, format="json"),
        ]
        self.login(self.admin)
        attempts += [
            self.api.post(f"{BASE}{submitted.assessment_id}/review/", {}, format="json"),
            self.api.post(f"{BASE}{submitted.assessment_id}/return/", {"reason": "Fix it"}, format="json"),
        ]
        for response in attempts:
            self.assertEqual((response.status_code, response.json()["code"]), (409, "meat_assessment_inactive"), response.content)
        self.assertEqual(self.refreshed(draft).status, "draft")
        self.assertIsNone(self.refreshed(draft).notes)
        self.assertEqual(self.refreshed(submitted).status, "submitted")
        self.assertEqual(MeatAssessmentResponse.objects.get(assessment=draft, meat_item=self.items[0]).actual_points, self.items[0].max_points)

        # Reactivation restores the record exactly: the submitted assessment is back in the review queue, not reviewed.
        self.assertEqual(self.act(submitted, "reactivate", "Restored").status_code, 200)
        self.assertEqual(self.refreshed(submitted).status, "submitted")
        self.login(self.admin)
        self.assertEqual(self.api.post(f"{BASE}{submitted.assessment_id}/review/", {}, format="json").status_code, 200)

    def test_list_filters_and_historical_read_access(self):
        mpa = self.mpa()
        active = self.assessment(mpa, status="reviewed")
        inactive = self.assessment(mpa, status="draft")
        self.assertEqual(self.act(inactive, "deactivate", "Test draft").status_code, 200)
        for user in (self.admin, self.staff):
            self.login(user)
            ids = lambda query="": {row["assessment_id"] for row in self.api.get(f"{BASE}{query}").json()["results"]}  # noqa: E731
            self.assertEqual(ids(), {str(active.assessment_id), str(inactive.assessment_id)}, "no filter: every record (history kept)")
            self.assertEqual(ids("?lifecycle=active"), {str(active.assessment_id)})
            self.assertEqual(ids("?lifecycle=inactive"), {str(inactive.assessment_id)})
            self.assertEqual(ids("?status=reviewed&lifecycle=active"), {str(active.assessment_id)})
            self.assertEqual(ids("?status=draft&lifecycle=active"), set())
            for bad in ("?lifecycle=deleted", "?lifecycle=ACTIVE", "?status=archived"):
                self.assertEqual(self.api.get(f"{BASE}{bad}").status_code, 400, bad)
            self.assertEqual(ids("?lifecycle="), ids(), "an empty filter is no filter (DRF treats a blank optional query value as absent)")
            detail = self.api.get(f"{BASE}{inactive.assessment_id}/")
            self.assertEqual(detail.status_code, 200)
            self.assertEqual((detail.json()["lifecycle_status"], detail.json()["lifecycle_reason"]), ("inactive", "Test draft"))
        self.login(self.user("staff", "Other Staff"))
        self.assertEqual(self.api.get(f"{BASE}{inactive.assessment_id}/").status_code, 404, "Staff still see only their own records")

    # ------------------------------------------------------------------ recognized results
    def test_public_result_falls_back_to_the_next_active_reviewed_assessment(self):
        mpa = self.mpa()
        older = self.assessment(mpa, when=date(2023, 1, 1))
        latest = self.assessment(mpa, when=date(2024, 6, 1))
        self.assessment(mpa, status="submitted", when=date(2025, 1, 1))
        key = str(mpa.mpa_id)
        self.assertEqual(self.public_rows()[key]["assessment_date"], "2024-06-01")

        self.assertEqual(self.act(latest, "deactivate", REASON_MARKER).status_code, 200)
        self.assertEqual(self.public_rows()[key]["assessment_date"], "2023-01-01", "the next active reviewed assessment is recognized")
        self.login(None)
        self.assertEqual(self.api.get(public_detail(mpa)).json()["assessment_date"], "2023-01-01")

        self.assertEqual(self.act(older, "deactivate").status_code, 200)
        self.assertNotIn(key, self.public_rows(), "no eligible assessment: no result, never a zero score")
        self.login(None)
        missing = self.api.get(public_detail(mpa))
        self.assertEqual((missing.status_code, missing.json()["code"]), (404, "reviewed_meat_assessment_not_found"))

        self.assertEqual(self.act(latest, "reactivate", REASON_MARKER).status_code, 200)
        self.assertEqual(self.public_rows()[key]["assessment_date"], "2024-06-01")
        self.login(None)
        for body in (self.api.get(PUBLIC_LIST).content, self.api.get(public_detail(mpa)).content):
            text = body.decode()
            self.assertNotIn(REASON_MARKER, text)
            self.assertNotIn("Lifecycle Admin", text)
            self.assertNotIn("lifecycle", text)

    def test_same_date_precedence_uses_review_time_and_survives_lifecycle_actions(self):
        mpa = self.mpa()
        base = timezone.now() - timedelta(days=2)
        # Ids chosen so that the old final tie-break (-assessment_id) would pick the EARLIER-reviewed one.
        earlier = self.assessment(mpa, reviewed_at=base, assessment_id=uuid.UUID("ffffffff-ffff-4fff-bfff-ffffffffffff"))
        later = self.assessment(mpa, reviewed_at=base + timedelta(hours=1), assessment_id=uuid.UUID("00000000-0000-4000-8000-000000000001"))
        key = str(mpa.mpa_id)
        # The recognized result is identified by its result; give the two different scores to tell them apart.
        MeatAssessmentResponse.objects.filter(assessment=earlier, meat_item=self.items[0]).update(actual_points=0)
        score = lambda: self.public_rows()[key]["result"]["total_cumulative_score"]  # noqa: E731
        later_score = score()
        self.assertEqual(self.act(earlier, "deactivate").status_code, 200)
        self.assertEqual(self.act(earlier, "reactivate", "Restored").status_code, 200)
        self.assertEqual(score(), later_score, "a deactivate + reactivate must not make the earlier-reviewed assessment win the tie")
        self.assertEqual(self.act(later, "deactivate").status_code, 200)
        self.assertNotEqual(score(), later_score, "with the later one inactive, the earlier one is recognized")

    def test_missing_review_time_sorts_after_a_recorded_one(self):
        mpa = self.mpa()
        recorded = self.assessment(mpa)
        unrecorded = self.assessment(mpa)
        EffectivenessAssessment.objects.filter(pk=unrecorded.pk).update(reviewed_at=None)
        MeatAssessmentResponse.objects.filter(assessment=unrecorded, meat_item=self.items[0]).update(actual_points=0)
        from apps.domain.selectors.meat import latest_reviewed_meat_assessments
        self.assertEqual(latest_reviewed_meat_assessments(mpa_id=mpa.mpa_id).first().pk, recorded.pk)
        self.assertEqual(latest_reviewed_meat_assessments().filter(mpa_id=mpa.mpa_id).first().pk, recorded.pk)

    def test_operational_serializer_is_the_only_one_with_lifecycle_fields(self):
        assessment = self.assessment(self.mpa())
        self.login(self.admin)
        self.assertTrue(LIFECYCLE_KEYS <= set(self.api.get(f"{BASE}{assessment.assessment_id}/").json()))
        self.login(None)
        self.assertFalse(LIFECYCLE_KEYS & set(self.api.get(public_detail(assessment.mpa)).json()))

    # ------------------------------------------------------------------ SQL backstop
    def assert_rejected(self, sql, params):
        with self.assertRaises(IntegrityError, msg=sql):
            with transaction.atomic(), connection.cursor() as cursor:
                cursor.execute(sql, params)

    def test_sql_guards_reject_combined_or_frozen_changes(self):
        assessment = self.assessment(self.mpa())
        pk = [assessment.pk]
        self.assert_rejected(
            "UPDATE effectiveness_assessments SET lifecycle_status = 'inactive', lifecycle_changed_at = clock_timestamp(), "
            "lifecycle_changed_by = %s, lifecycle_reason = 'R', status = 'submitted' WHERE assessment_id = %s", [self.admin.pk, assessment.pk])
        self.assertEqual(self.act(assessment, "deactivate").status_code, 200)
        for sql in (
            "UPDATE effectiveness_assessments SET status = 'returned' WHERE assessment_id = %s",
            "UPDATE effectiveness_assessments SET notes = 'x' WHERE assessment_id = %s",
            "UPDATE effectiveness_assessments SET lifecycle_reason = 'rewritten' WHERE assessment_id = %s",
            "UPDATE meat_assessment_responses SET actual_points = 0 WHERE assessment_id = %s",
            "DELETE FROM meat_assessment_responses WHERE assessment_id = %s",
            # Reactivation combined with a content change.
            "UPDATE effectiveness_assessments SET lifecycle_status = 'active', lifecycle_changed_at = clock_timestamp(), "
            "assessment_date = assessment_date + 1 WHERE assessment_id = %s",
            "UPDATE effectiveness_assessments SET lifecycle_status = 'active', lifecycle_changed_at = clock_timestamp(), "
            "evaluator_name = 'other' WHERE assessment_id = %s",
        ):
            self.assert_rejected(sql, pk)
        self.assertEqual(self.refreshed(assessment).status, "reviewed")
        self.assertEqual(MeatAssessmentResponse.objects.filter(assessment=assessment).count(), 48)

    def test_migration_020_reapplication_keeps_lifecycle_decisions(self):
        """Re-running 020 on a populated database (one inactive, one reactivated row) changes nothing."""
        mpa = self.mpa()
        inactive = self.assessment(mpa)
        reactivated = self.assessment(mpa, status="draft")
        self.assertEqual(self.act(inactive, "deactivate", "Keep me inactive").status_code, 200)
        self.assertEqual(self.act(reactivated, "deactivate").status_code, 200)
        self.assertEqual(self.act(reactivated, "reactivate", "Keep my reason").status_code, 200)
        snapshot = lambda: list(EffectivenessAssessment.objects.filter(mpa=mpa).order_by("pk").values(  # noqa: E731
            "pk", "status", "lifecycle_status", "lifecycle_changed_at", "lifecycle_changed_by_id", "lifecycle_reason"))
        before = snapshot()
        sql = MIGRATION_020.read_text(encoding="utf-8")
        body = re.sub(r"^\s*(BEGIN|COMMIT);\s*$", "", sql, flags=re.MULTILINE)  # run inside this test's transaction
        with connection.cursor() as cursor:
            cursor.execute(body)
            cursor.execute(
                "SELECT count(*) FROM pg_constraint WHERE conrelid = 'effectiveness_assessments'::regclass AND contype = 'f' "
                "AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'effectiveness_assessments'::regclass "
                "AND attname = 'lifecycle_changed_by')]::smallint[]"
            )
            self.assertEqual(cursor.fetchone()[0], 1, "re-application must not add a second foreign key")
        self.assertEqual(snapshot(), before)
        self.assertEqual(self.refreshed(inactive).lifecycle_status, "inactive")
