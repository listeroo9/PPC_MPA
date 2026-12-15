"""MEAT lifecycle under real concurrency: a lifecycle action and a workflow command on the same assessment are serialized
by the row lock, in both orders, and the SQL response guard waits for (and then sees) a concurrent lifecycle change.

Committed transactions in separate connections on the isolated test_ database. Ordering comes from PostgreSQL's own lock
information (``Worker.blocked_by``), never from delays.
"""

import threading
import uuid
from datetime import date

from django.core.cache import cache
from django.db import IntegrityError, connection, transaction
from django.test import SimpleTestCase
from django.utils import timezone

from apps.api.test_activity_icons import DATABASE_TESTS
from apps.domain.models import EffectivenessAssessment, MeatAssessmentResponse, MeatItem, Mpa, Role, User
from apps.domain.services import meat
from apps.domain.services.errors import DomainValidationError
from apps.identity.test_login_consistency import WAIT, Worker


def outcome(command):
    try:
        command()
        return "ok"
    except meat.MeatAssessmentConflict as exc:
        return exc.code
    except DomainValidationError as exc:
        return exc.result.errors[0].code
    except IntegrityError:
        return "db_rejected"


@DATABASE_TESTS
class MeatLifecycleConcurrencyTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        cache.clear()
        self._cleanup()
        self.addCleanup(self._cleanup)
        self.admin, self.staff = self.user("admin"), self.user("staff")
        self.items = list(MeatItem.objects.order_by("sequence_number"))
        now = timezone.now()
        self.mpa = Mpa.objects.create(
            mpa_id=uuid.uuid4(), name="MLC MPA", mpa_type="marine reserve", status="active", date_established=date(2010, 1, 1),
            created_by=self.admin, created_at=now, updated_at=now,
        )

    @staticmethod
    def _cleanup():
        with connection.cursor() as c:
            c.execute("SELECT user_id FROM users WHERE email LIKE 'mlc-%%@example.invalid'")
            ids = [row[0] for row in c.fetchall()]
            c.execute("SELECT mpa_id FROM mpas WHERE name = 'MLC MPA'")
            mpas = [row[0] for row in c.fetchall()]
            c.execute("DELETE FROM notifications WHERE recipient_user_id = ANY(%s) OR mpa_id = ANY(%s)", [ids, mpas])
            c.execute("DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR mpa_id = ANY(%s)", [ids, mpas])
            # Responses cascade with their assessment (the inactive guard does not block a cascade from a deleted parent).
            c.execute("DELETE FROM effectiveness_assessments WHERE mpa_id = ANY(%s)", [mpas])
            c.execute("DELETE FROM mpas WHERE mpa_id = ANY(%s)", [mpas])
            c.execute("DELETE FROM users WHERE user_id = ANY(%s)", [ids])

    def user(self, role):
        now = timezone.now()
        return User.objects.create(user_id=uuid.uuid4(), role=Role.objects.get(role_code=role), email=f"mlc-{uuid.uuid4().hex[:10]}@example.invalid",
                                   display_name=f"MLC {role}", status="active", created_at=now, updated_at=now)

    def assessment(self, status):
        now = timezone.now()
        reviewed = status == "reviewed"
        assessment = EffectivenessAssessment.objects.create(
            assessment_id=uuid.uuid4(), mpa=self.mpa, assessment_date=date(2024, 6, 1), submitted_by=self.staff, status=status,
            evaluator_name="MLC", reviewed_by=self.admin if reviewed else None, reviewed_at=now if reviewed else None,
            created_at=now, updated_at=now,
        )
        MeatAssessmentResponse.objects.bulk_create([
            MeatAssessmentResponse(response_id=uuid.uuid4(), assessment=assessment, meat_item=item, actual_points=item.max_points,
                                   created_at=now, updated_at=now)
            for item in self.items
        ])
        return assessment

    # ------------------------------------------------------------------ commands
    def deactivate(self, assessment):
        return lambda: meat.set_meat_assessment_lifecycle(assessment_id=assessment.pk, actor=self.admin, target="inactive", reason="Test record")

    def reactivate(self, assessment):
        return lambda: meat.set_meat_assessment_lifecycle(assessment_id=assessment.pk, actor=self.admin, target="active", reason="Restored")

    def review(self, assessment):
        return lambda: meat.review_meat_assessment(assessment_id=assessment.pk, actor=self.admin)

    def return_(self, assessment):
        return lambda: meat.return_meat_assessment(assessment_id=assessment.pk, actor=self.admin, reason="Revise")

    def submit(self, assessment):
        return lambda: meat.submit_meat_assessment(assessment_id=assessment.pk, actor=self.staff)

    def edit(self, assessment):
        return lambda: meat.update_meat_assessment(assessment_id=assessment.pk, actor=self.staff, notes="edited concurrently")

    def save_response(self, assessment):
        return lambda: meat.save_meat_responses(assessment_id=assessment.pk, actor=self.staff,
                                                responses=[{"item_code": self.items[0].item_code, "actual_points": 0}])

    def raw_response_write(self, assessment):
        """Bypasses the service: only the SQL trigger protects the response."""
        def run():
            with connection.cursor() as cursor:
                cursor.execute("UPDATE meat_assessment_responses SET actual_points = 0 WHERE assessment_id = %s AND meat_item_id = %s",
                               [assessment.pk, self.items[0].meat_item_id])
        return run

    def ordered(self, first, second):
        """Run `first` uncommitted, start `second`, require that it waits, then commit `first`. Returns both outcomes."""
        applied, commit = threading.Event(), threading.Event()

        def hold():
            with transaction.atomic():
                result = outcome(first)
                applied.set()
                commit.wait(WAIT)
                return result

        one = Worker(hold)
        self.assertTrue(applied.wait(WAIT), one.error)
        two = Worker(lambda: outcome(second))
        waited = two.blocked_by(one.pid)
        commit.set()
        first_result = one.finish()
        second_result = two.finish()
        self.assertTrue(waited, "the second operation must wait for the first")
        return first_result, second_result

    def state(self, assessment):
        row = EffectivenessAssessment.objects.get(pk=assessment.pk)
        return row.status, row.lifecycle_status

    def first_points(self, assessment):
        return MeatAssessmentResponse.objects.get(assessment_id=assessment.pk, meat_item=self.items[0]).actual_points

    # ------------------------------------------------------------------ lifecycle first: the workflow command sees the inactive record
    def test_deactivation_first_blocks_every_concurrent_workflow_command(self):
        cases = (
            ("submitted", self.review, ("submitted", "inactive")),
            ("submitted", self.return_, ("submitted", "inactive")),
            ("draft", self.submit, ("draft", "inactive")),
            ("draft", self.edit, ("draft", "inactive")),
            ("returned", self.save_response, ("returned", "inactive")),
        )
        for status, command, expected in cases:
            with self.subTest(command=command.__name__):
                assessment = self.assessment(status)
                self.assertEqual(self.ordered(self.deactivate(assessment), command(assessment)), ("ok", "meat_assessment_inactive"))
                self.assertEqual(self.state(assessment), expected)
                self.assertEqual(self.first_points(assessment), self.items[0].max_points)
                self.assertIsNone(EffectivenessAssessment.objects.get(pk=assessment.pk).notes)

    # ------------------------------------------------------------------ workflow first: the lifecycle action applies afterwards, status kept
    def test_workflow_command_first_then_deactivation_keeps_the_new_workflow_status(self):
        cases = (
            ("submitted", self.review, ("reviewed", "inactive")),
            ("submitted", self.return_, ("returned", "inactive")),
            ("draft", self.submit, ("submitted", "inactive")),
            ("returned", self.save_response, ("returned", "inactive")),
        )
        for status, command, expected in cases:
            with self.subTest(command=command.__name__):
                assessment = self.assessment(status)
                self.assertEqual(self.ordered(command(assessment), self.deactivate(assessment)), ("ok", "ok"))
                self.assertEqual(self.state(assessment), expected)

    def test_reactivation_and_review_are_serialized(self):
        assessment = self.assessment("submitted")
        meat.set_meat_assessment_lifecycle(assessment_id=assessment.pk, actor=self.admin, target="inactive", reason="Duplicate")
        # Review waits for the reactivation, then sees an active submitted record and succeeds.
        self.assertEqual(self.ordered(self.reactivate(assessment), self.review(assessment)), ("ok", "ok"))
        self.assertEqual(self.state(assessment), ("reviewed", "active"))

    def test_concurrent_identical_lifecycle_actions_apply_once(self):
        assessment = self.assessment("reviewed")
        self.assertEqual(self.ordered(self.deactivate(assessment), self.deactivate(assessment)), ("ok", "meat_assessment_lifecycle_stale"))
        self.assertEqual(self.state(assessment), ("reviewed", "inactive"))
        self.assertEqual(self.ordered(self.reactivate(assessment), self.reactivate(assessment)), ("ok", "meat_assessment_lifecycle_stale"))
        self.assertEqual(self.state(assessment), ("reviewed", "active"))

    # ------------------------------------------------------------------ SQL backstop under concurrency
    def test_sql_response_guard_waits_for_a_concurrent_lifecycle_change(self):
        frozen = self.assessment("draft")
        # Deactivation holds the row; a direct response write waits for it, then is rejected by the trigger.
        self.assertEqual(self.ordered(self.deactivate(frozen), self.raw_response_write(frozen)), ("ok", "db_rejected"))
        self.assertEqual(self.first_points(frozen), self.items[0].max_points)
        open_record = self.assessment("draft")
        # A direct response write holds the parent FOR SHARE; deactivation waits for it and then applies.
        self.assertEqual(self.ordered(self.raw_response_write(open_record), self.deactivate(open_record)), ("ok", "ok"))
        self.assertEqual(self.first_points(open_record), 0)
        self.assertEqual(self.state(open_record), ("draft", "inactive"))

    def test_lifecycle_action_refreshes_updated_at_but_not_review_time(self):
        """Committed transactions: updated_at moves with the lifecycle action, reviewed_at (the precedence key) does not."""
        assessment = self.assessment("reviewed")
        before = EffectivenessAssessment.objects.get(pk=assessment.pk)
        self.deactivate(assessment)()
        self.reactivate(assessment)()
        after = EffectivenessAssessment.objects.get(pk=assessment.pk)
        self.assertGreater(after.updated_at, before.updated_at)
        self.assertEqual(after.reviewed_at, before.reviewed_at)
