"""Migration 020 on populated, disposable databases: first application on existing assessments, validation with
lifecycle decisions in place, repeat runs, and equivalence of fresh and upgraded schemas.

Safety: only ``test_ppc_mpa_meat020_*`` databases are created, connected to and dropped (the runner's psycopg guard
refuses any database whose name does not start with ``test_``).
"""

import uuid
from pathlib import Path

import psycopg
from django.conf import settings
from django.db import connection
from django.test import SimpleTestCase

from apps.api.test_activity_icons import DATABASE_TESTS
from apps.core.test_runner import _SQL_SCHEMA_FILES

DATABASE_DIR = Path(settings.BASE_DIR).parent / "database"
MIGRATION, VALIDATION = "migrations/020_meat_assessment_lifecycle.sql", "migrations/020_meat_assessment_lifecycle_validation.sql"
# The schema as it stood before 020.
BASELINE = tuple(_SQL_SCHEMA_FILES[: _SQL_SCHEMA_FILES.index(MIGRATION)])
PREFIX = "test_ppc_mpa_meat020_"

# Every pre-020 column of the assessments, and every response: 020 must not change a single value.
ASSESSMENTS = """SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM (
  SELECT assessment_id, mpa_id, assessment_date, submitted_by, status, evaluator_name, evaluator_organization, evaluator_role,
         notes, admin_feedback, reviewed_by, reviewed_at, returned_by, returned_at, created_at, updated_at
  FROM effectiveness_assessments) t"""
RESPONSES = "SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM meat_assessment_responses t"
LIFECYCLE = """SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM (
  SELECT assessment_id, lifecycle_status, lifecycle_changed_at, lifecycle_changed_by, lifecycle_reason FROM effectiveness_assessments) t"""
FINGERPRINT = """
SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (
  SELECT 'con:' || conrelid::regclass || ':' || conname || ':' || pg_get_constraintdef(oid) AS x FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL SELECT 'idx:' || indexdef FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL SELECT 'trg:' || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'fn:' || pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
            AND proname IN ('effectiveness_lifecycle_guard', 'meat_responses_inactive_guard')
  UNION ALL SELECT 'col:' || table_name || '.' || column_name || ':' || data_type || ':' || coalesce(column_default, '') FROM information_schema.columns WHERE table_schema = 'public'
  UNION ALL SELECT 'enum:' || t.typname || ':' || e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
) s"""


@DATABASE_TESTS
class MeatLifecycleMigrationTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        base = connection.settings_dict
        self.assertTrue(str(base["NAME"]).startswith("test_"))
        self.params = {k: v for k, v in {"host": base.get("HOST") or None, "port": base.get("PORT") or None, "user": base.get("USER"), "password": base.get("PASSWORD")}.items() if v}
        self.created, self.open = [], []
        self.addCleanup(self.drop_all)

    def drop_all(self):
        for conn in self.open:
            conn.close()
        with psycopg.connect(dbname="postgres", autocommit=True, **self.params) as conn:
            for name in self.created:
                assert name.startswith(PREFIX)
                conn.execute("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = %s AND pid <> pg_backend_pid()", (name,))
                conn.execute(f'DROP DATABASE IF EXISTS "{name}"')

    def database(self, files=BASELINE):
        name = f"{PREFIX}{uuid.uuid4().hex[:8]}"
        with psycopg.connect(dbname="postgres", autocommit=True, **self.params) as conn:
            conn.execute(f'CREATE DATABASE "{name}"')
        self.created.append(name)
        conn = psycopg.connect(dbname=name, autocommit=True, **self.params)
        self.open.append(conn)
        for relative in files:
            self.apply(conn, relative)
        return conn

    @staticmethod
    def apply(conn, relative):
        conn.cursor().execute((DATABASE_DIR / relative).read_text(encoding="utf-8"), prepare=False)

    @staticmethod
    def one(conn, sql, params=None):
        return conn.execute(sql, params).fetchone()[0]

    def populate(self, conn):
        """Assessments as they exist before 020: one Reviewed with responses, one Draft with a response."""
        role = lambda code: self.one(conn, "SELECT role_id FROM roles WHERE role_code = %s", (code,))  # noqa: E731
        admin, staff, mpa = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        conn.execute(
            "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
            "(%s, %s, %s, 'M020 Admin', 'active'), (%s, %s, %s, 'M020 Staff', 'active')",
            (admin, role("admin"), f"{admin}@example.invalid", staff, role("staff"), f"{staff}@example.invalid"),
        )
        conn.execute("INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, 'M020 MPA', 'marine sanctuary', 'active')", (mpa,))
        reviewed = self.one(
            conn,
            "INSERT INTO effectiveness_assessments (mpa_id, assessment_date, submitted_by, status, evaluator_name, reviewed_by, reviewed_at) "
            "VALUES (%s, '2025-06-01', %s, 'reviewed', 'Evaluator', %s, now() - interval '1 day') RETURNING assessment_id",
            (mpa, staff, admin),
        )
        draft = self.one(
            conn,
            "INSERT INTO effectiveness_assessments (mpa_id, assessment_date, submitted_by, status, evaluator_name) "
            "VALUES (%s, '2026-06-01', %s, 'draft', 'Evaluator') RETURNING assessment_id",
            (mpa, staff),
        )
        conn.execute(
            "INSERT INTO meat_assessment_responses (assessment_id, meat_item_id, actual_points) "
            "SELECT %s, meat_item_id, max_points FROM meat_items",
            (reviewed,),
        )
        conn.execute(
            "INSERT INTO meat_assessment_responses (assessment_id, meat_item_id, actual_points) "
            "SELECT %s, meat_item_id, 0 FROM meat_items ORDER BY sequence_number LIMIT 1",
            (draft,),
        )
        return admin, reviewed, draft

    def test_first_application_keeps_existing_assessments_and_starts_them_active(self):
        conn = self.database()
        admin, reviewed, draft = self.populate(conn)
        assessments, responses = self.one(conn, ASSESSMENTS), self.one(conn, RESPONSES)
        self.apply(conn, MIGRATION)
        self.assertEqual(self.one(conn, ASSESSMENTS), assessments, "no existing assessment value may change")
        self.assertEqual(self.one(conn, RESPONSES), responses, "no response may change")
        self.assertEqual(self.one(conn, "SELECT count(*) FROM meat_assessment_responses"), 49)
        self.assertEqual(
            conn.execute(
                "SELECT lifecycle_status::text, lifecycle_changed_at, lifecycle_changed_by, lifecycle_reason "
                "FROM effectiveness_assessments ORDER BY assessment_date"
            ).fetchall(),
            [("active", None, None, None), ("active", None, None, None)],
            "every existing assessment starts Active without attribution; none is deactivated",
        )

    def test_validation_and_repeat_runs_keep_lifecycle_decisions(self):
        conn = self.database()
        admin, reviewed, draft = self.populate(conn)
        self.apply(conn, MIGRATION)
        fingerprint = self.one(conn, FINGERPRINT)
        # a lifecycle decision made in operation, written exactly as the service writes it
        conn.execute(
            "UPDATE effectiveness_assessments SET lifecycle_status = 'inactive', lifecycle_changed_at = now(), "
            "lifecycle_changed_by = %s, lifecycle_reason = 'Duplicate entry' WHERE assessment_id = %s",
            (admin, reviewed),
        )
        lifecycle, assessments, responses = self.one(conn, LIFECYCLE), self.one(conn, ASSESSMENTS), self.one(conn, RESPONSES)
        for script in (VALIDATION, MIGRATION, VALIDATION, MIGRATION):
            self.apply(conn, script)
            self.assertEqual(
                (self.one(conn, LIFECYCLE), self.one(conn, ASSESSMENTS), self.one(conn, RESPONSES)),
                (lifecycle, assessments, responses),
                f"{script} must neither reset a lifecycle decision nor change data",
            )
        self.assertEqual(self.one(conn, "SELECT lifecycle_status::text FROM effectiveness_assessments WHERE assessment_id = %s", (reviewed,)), "inactive")
        self.assertEqual(self.one(conn, FINGERPRINT), fingerprint, "repeat runs leave the schema unchanged")

    def test_fresh_and_upgraded_databases_have_the_same_schema(self):
        fresh = self.database(BASELINE + (MIGRATION,))
        upgraded = self.database()
        self.populate(upgraded)
        self.apply(upgraded, MIGRATION)
        self.assertEqual(self.one(fresh, FINGERPRINT), self.one(upgraded, FINGERPRINT))

    def test_it_refuses_without_the_base_schema(self):
        conn = self.database(files=())
        with self.assertRaises(psycopg.Error):
            self.apply(conn, MIGRATION)
