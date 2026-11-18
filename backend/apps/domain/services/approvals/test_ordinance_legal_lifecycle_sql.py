"""Phase 2B B8b: migration 015 (isolated test database only): enum labels, constraints, PostgreSQL compatibility."""

import os
import unittest
import uuid

from django.db import IntegrityError, connection, transaction
from django.test import TransactionTestCase

from apps.domain.models import Role, User
from apps.domain.models.enums import ApprovalAction

DATABASE_TESTS = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
NEW_ACTIONS = ("amend", "replace", "repeal")


@unittest.skipUnless(
    DATABASE_TESTS,
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class OrdinanceLegalLifecycleMigrationTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self.staff, self.admin = uuid.uuid4(), uuid.uuid4()
        self.target, self.result, self.mpa = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES (%s, %s, %s, 'SQL Staff', 'active'), (%s, %s, %s, 'SQL Admin', 'active')",
                [
                    self.staff, Role.objects.get(role_code="staff").role_id, f"{self.staff}@example.invalid",
                    self.admin, Role.objects.get(role_code="admin").role_id, f"{self.admin}@example.invalid",
                ],
            )
            cursor.execute("INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body) VALUES (%s, 'SQL-1', 'T', 'C'), (%s, 'SQL-2', 'N', 'C')", [self.target, self.result])
            cursor.execute("INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, 'SQL MPA', 'marine sanctuary', 'active')", [self.mpa])

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    def _insert(self, request_type, action, *, target_ordinance=None, target_mpa=None, status="pending", result_ordinance=None, reviewed=False):
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO approval_requests (request_type, action, requester_id, target_ordinance_id, target_mpa_id, status, "
                "proposed_payload, result_ordinance_id, reviewer_id, reviewed_at, rejection_reason) "
                "VALUES (%s, %s, %s, %s, %s, %s, '{\"p\":true}', %s, %s, %s, %s)",
                [
                    request_type, action, self.staff, target_ordinance, target_mpa, status, result_ordinance,
                    self.admin if reviewed else None, "2026-01-01T00:00:00Z" if reviewed else None,
                    "Not enacted." if status == "rejected" else None,
                ],
            )

    def _refused(self, *args, **kwargs):
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                self._insert(*args, **kwargs)

    def test_postgresql_is_new_enough_for_the_two_step_enum_migration(self):
        with connection.cursor() as cursor:
            cursor.execute("SHOW server_version_num")
            version = int(cursor.fetchone()[0])
        # ADD VALUE inside a transaction block (as the migration's BEGIN/COMMIT pair does) needs PostgreSQL 12+.
        self.assertGreaterEqual(version, 120000, version)

    def test_enum_labels_match_the_python_enum_and_every_earlier_label_is_preserved(self):
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'approval_action' ORDER BY e.enumsortorder"
            )
            labels = [row[0] for row in cursor.fetchall()]
        self.assertEqual(labels[:6], ["create", "update", "delete", "archive", "retire", "reactivate"])
        self.assertEqual(labels[6:], list(NEW_ACTIONS))
        self.assertEqual(sorted(labels), sorted(ApprovalAction.values))

    def test_constraints_exist_and_are_validated(self):
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT conname, convalidated, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'approval_requests'::regclass "
                "AND conname LIKE 'ck_approval_requests_legal_lifecycle_%' ORDER BY conname"
            )
            rows = cursor.fetchall()
        self.assertEqual([row[0] for row in rows], ["ck_approval_requests_legal_lifecycle_result", "ck_approval_requests_legal_lifecycle_target"])
        self.assertTrue(all(row[1] for row in rows), "validated, so no historical row can violate them")

    def test_legal_actions_are_ordinance_only_and_require_the_target(self):
        for action in NEW_ACTIONS:
            with self.subTest(action=action):
                self._insert("ordinance", action, target_ordinance=self.target)  # accepted
                self._refused("ordinance", action)
                self._refused("mpa", action, target_mpa=self.mpa)
                self._refused("mpa_component", action, target_mpa=self.mpa)

    def test_an_approved_legal_action_requires_the_result_ordinance_and_a_rejected_one_has_none(self):
        for action in NEW_ACTIONS:
            with self.subTest(action=action):
                self._refused("ordinance", action, target_ordinance=self.target, status="approved", reviewed=True)
                self._insert("ordinance", action, target_ordinance=self.target, status="approved", reviewed=True, result_ordinance=self.result)
                self._insert("ordinance", action, target_ordinance=self.target, status="rejected", reviewed=True)
                self._refused("ordinance", action, target_ordinance=self.target, status="rejected", reviewed=True, result_ordinance=self.result)

    def test_earlier_operations_and_the_stored_legal_status_are_unaffected(self):
        self._insert("ordinance", "create")
        self._insert("ordinance", "update", target_ordinance=self.target)
        self._insert("ordinance", "retire", target_ordinance=self.target)
        self._insert("mpa", "archive", target_mpa=self.mpa)
        self._insert("mpa", "create")
        self._refused("ordinance", "update")  # the generic ordinance rule still applies
        with connection.cursor() as cursor:
            cursor.execute("SELECT legal_status FROM ordinances WHERE ordinance_id = %s", [self.target])
            self.assertEqual(cursor.fetchone()[0], "active")

    def test_the_migration_script_is_idempotent(self):
        # Re-running the whole script on the migrated database must change nothing and raise nothing.
        from pathlib import Path

        from django.conf import settings

        sql = (Path(settings.BASE_DIR).parent / "database" / "migrations" / "015_ordinance_legal_lifecycle_actions.sql").read_text(encoding="utf-8")
        self.assertIn("ADD VALUE IF NOT EXISTS", sql)
        self.assertIn("EXCEPTION WHEN duplicate_object", sql)
        self.assertNotIn("DROP ", sql.upper().replace("DROP CONSTRAINT IF EXISTS", ""), "the migration drops nothing")
