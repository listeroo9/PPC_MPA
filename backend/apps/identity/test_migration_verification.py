"""Migration 017 + 018 verification on a POPULATED, disposable database. Verification only, no application behavior.

Builds a throw-away ``test_ppc_mpa_upgrade_*`` database that starts in the state before migration 017 (base schema + 016),
fills it with synthetic Admin/Staff accounts and history (MPAs, assessments, incidents, approvals, notifications, audit rows),
then applies 017, creates authority rows, applies 018, re-applies both, and checks that existing data is untouched, foreign keys
stay valid, re-application changes nothing, and the removal protections work on populated data.

Safety: only databases whose name starts with ``test_`` are ever created, connected to or dropped (the guarded runner's
psycopg guard also refuses anything else). The configured development database is never opened.
"""

import os
import unittest
import uuid
from pathlib import Path

import psycopg
from django.conf import settings
from django.db import connection
from django.test import SimpleTestCase

from apps.core.test_runner import _SQL_SCHEMA_FILES

# The state before 017: the base schema plus migrations 001-016, exactly as the runner applies them.
BASELINE_FILES = tuple(name for name in _SQL_SCHEMA_FILES if not name.startswith(("migrations/017", "migrations/018", "migrations/019", "migrations/020")))
ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
DATABASE_DIR = Path(settings.BASE_DIR).parent / "database"
USER_COLUMNS = "user_id, role_id, email, display_name, password_hash, must_change_password, status, last_login_at, created_at, updated_at"
DATA_TABLES = {
    "users": f"SELECT {USER_COLUMNS} FROM users",
    "roles": "SELECT * FROM roles",
    "mpas": "SELECT * FROM mpas",
    "effectiveness_assessments": "SELECT * FROM effectiveness_assessments",
    "field_incidents": "SELECT * FROM field_incidents",
    "approval_requests": "SELECT * FROM approval_requests",
    "notifications": "SELECT * FROM notifications",
    "audit_logs": "SELECT * FROM audit_logs",
}
FINGERPRINT = """
SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (
  SELECT 'con:' || conrelid::regclass || ':' || conname || ':' || pg_get_constraintdef(oid) AS x
    FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL SELECT 'idx:' || indexdef FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL SELECT 'trg:' || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'fn:' || pg_get_functiondef(p.oid) FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'authority%%' OR p.proname IN ('users_removal_guard', 'set_updated_at'))
  UNION ALL SELECT 'col:' || table_name || '.' || column_name || ':' || data_type FROM information_schema.columns WHERE table_schema = 'public'
) s
"""


def sql_file(relative):
    return (DATABASE_DIR / relative).read_text(encoding="utf-8")


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
class MigrationUpgradeVerification(SimpleTestCase):
    databases = {"default"}

    # ------------------------------------------------------------------ disposable databases
    def setUp(self):
        base = connection.settings_dict
        self.assertTrue(str(base["NAME"]).startswith("test_"))
        self.params = {k: v for k, v in {"host": base.get("HOST") or None, "port": base.get("PORT") or None,
                                         "user": base.get("USER"), "password": base.get("PASSWORD")}.items() if v}
        self.created = []
        self.addCleanup(self.drop_all)

    def admin(self):
        return psycopg.connect(dbname="postgres", autocommit=True, **self.params)

    def create_database(self, label):
        name = f"test_ppc_mpa_upgrade_{label}_{uuid.uuid4().hex[:6]}"
        self.assertTrue(name.startswith("test_"))
        with self.admin() as conn:
            conn.execute(f'CREATE DATABASE "{name}"')
        self.created.append(name)
        return psycopg.connect(dbname=name, autocommit=True, **self.params)

    def drop_all(self):
        with self.admin() as conn:
            for name in self.created:
                assert name.startswith("test_ppc_mpa_upgrade_")
                conn.execute("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = %s AND pid <> pg_backend_pid()", (name,))
                conn.execute(f'DROP DATABASE IF EXISTS "{name}"')

    # ------------------------------------------------------------------ helpers
    @staticmethod
    def one(conn, sql, params=None):
        return conn.execute(sql, params).fetchone()[0]

    def hashes(self, conn):
        return {
            name: self.one(conn, f"SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) FROM ({query}) t")
            for name, query in DATA_TABLES.items()
        }

    def counts(self, conn):
        return {name: self.one(conn, f"SELECT count(*) FROM ({query}) t") for name, query in DATA_TABLES.items()}

    def fingerprint(self, conn):
        return self.one(conn, FINGERPRINT)

    def apply(self, conn, relative):
        conn.execute(sql_file(relative), prepare=False)

    def apply_baseline(self, conn):
        for relative in BASELINE_FILES:
            self.apply(conn, relative)

    @staticmethod
    def unvalidated_foreign_keys(conn):
        # migration 004 deliberately leaves a few approval_requests foreign keys NOT VALID (legacy rows); that baseline must not change
        return conn.execute("SELECT conrelid::regclass::text, conname FROM pg_constraint WHERE contype = 'f' AND NOT convalidated ORDER BY 1, 2").fetchall()

    def assert_foreign_keys_valid(self, conn):
        self.assertEqual(self.unvalidated_foreign_keys(conn), self.baseline_unvalidated)
        refs = conn.execute(
            "SELECT c.conrelid::regclass::text, a.attname FROM pg_constraint c "
            "JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey) "
            "WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass"
        ).fetchall()
        self.assertGreaterEqual(len(refs), 20)
        for table, column in refs:
            orphans = self.one(conn, f'SELECT count(*) FROM {table} WHERE "{column}" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.user_id = {table}."{column}")')
            self.assertEqual(orphans, 0, f"{table}.{column} has orphaned references")
        return len(refs)

    def populate(self, conn):
        """Synthetic accounts with realistic history. Returns the ids the checks need."""
        role = {code: conn.execute("SELECT role_id FROM roles WHERE role_code = %s", (code,)).fetchone()[0] for code in ("admin", "staff")}
        ids = {}

        def user(key, role_code, status="active", must_change=False):
            ids[key] = self.one(conn, "INSERT INTO users (role_id, email, display_name, password_hash, must_change_password, status, last_login_at) "
                                      "VALUES (%s, %s, %s, 'pbkdf2_sha256$synthetic$hash', %s, %s::user_status, now() - interval '2 days') RETURNING user_id",
                                (role[role_code], f"mig-{key}-{uuid.uuid4().hex[:6]}@example.invalid", key.upper(), must_change, status))

        for key, role_code, status, must_change in (
            ("admin1", "admin", "active", False), ("admin2", "admin", "active", False), ("admin3", "admin", "inactive", False),
            ("staff1", "staff", "active", False), ("staff2", "staff", "active", False), ("staff3", "staff", "suspended", False),
            ("staff4", "staff", "active", True),
        ):
            user(key, role_code, status, must_change)
        for key, author in (("mpa1", "staff1"), ("mpa2", "admin1")):
            ids[key] = self.one(conn, "INSERT INTO mpas (name, mpa_type, created_by) VALUES (%s, 'marine sanctuary', %s) RETURNING mpa_id", (f"Verification {key}", ids[author]))
        for author, reviewer in (("staff1", "admin1"), ("staff2", "admin2")):
            conn.execute("INSERT INTO effectiveness_assessments (mpa_id, assessment_date, submitted_by, evaluator_name, reviewed_by, status) "
                         "VALUES (%s, current_date, %s, 'Evaluator', %s, 'reviewed')", (ids["mpa1"], ids[author], ids[reviewer]))
        for author in ("staff1", "staff1", "staff2"):
            conn.execute("INSERT INTO field_incidents (mpa_id, reported_by, violation_type, reviewed_by) VALUES (%s, %s, 'Illegal fishing', %s)",
                         (ids["mpa1"], ids[author], ids["admin1"]))
        conn.execute("INSERT INTO approval_requests (request_type, action, requester_id, proposed_payload, status) "
                     "VALUES ('mpa', 'create', %s, '{}', 'pending')", (ids["staff1"],))
        conn.execute("INSERT INTO approval_requests (request_type, action, requester_id, reviewer_id, proposed_payload, status, reviewed_at, rejection_reason) "
                     "VALUES ('mpa', 'create', %s, %s, '{}', 'rejected', now(), 'Synthetic rejection')", (ids["staff2"], ids["admin1"]))
        for recipient in ("staff1", "admin1", "admin2"):
            conn.execute("INSERT INTO notifications (recipient_user_id, notification_type, title, message) VALUES (%s, 'approval_decided', 'Decision', 'Reviewed')", (ids[recipient],))
        for actor in ("staff1", "staff1", "admin1", "admin2"):
            conn.execute("INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, status, module) VALUES (%s, 'mpa_updated', 'mpa', %s, 'Success', 'MPA')",
                         (ids[actor], ids["mpa1"]))
        conn.execute("INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, status, module) VALUES (%s, 'user_created', 'user', %s, 'Success', 'Identity')",
                     (ids["admin1"], ids["staff1"]))
        return ids

    def make_active_holder(self, conn, user_id):
        holder = self.one(conn, "INSERT INTO protected_authority_holders (user_id, granted_how) VALUES (%s, 'bootstrap') RETURNING holder_id", (user_id,))
        conn.execute("UPDATE protected_authority_holders SET status = 'active', activated_at = now(), totp_enrolled_at = now(), totp_secret_enc = '\\x01' WHERE holder_id = %s", (holder,))
        return holder

    # ------------------------------------------------------------------ the verification
    def test_017_then_018_on_a_populated_database_and_reapplication(self):
        conn = self.create_database("a")
        self.apply_baseline(conn)
        self.assertIsNone(conn.execute("SELECT to_regclass('protected_authority_holders')").fetchone()[0])
        self.assertEqual(self.one(conn, "SELECT count(*) FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'deleted_at'"), 0)

        ids = self.populate(conn)
        base_hashes, base_counts = self.hashes(conn), self.counts(conn)
        self.assertEqual(base_counts["users"], 7)
        self.baseline_unvalidated = self.unvalidated_foreign_keys(conn)
        self.assertEqual(len(self.baseline_unvalidated), 3)
        refs_before = self.assert_foreign_keys_valid(conn)

        # ---- 017 on a populated database
        self.apply(conn, "migrations/017_protected_authority.sql")
        self.apply(conn, "migrations/017_protected_authority_validation.sql")  # ends in ROLLBACK; raises on any failed rule
        self.assertEqual(self.hashes(conn), base_hashes, "017 must not change existing rows")
        self.assertEqual(self.one(conn, "SELECT count(*) FROM protected_authority_holders"), 0, "017 grants authority to nobody")
        self.assert_foreign_keys_valid(conn)
        fingerprint_017 = self.fingerprint(conn)

        # authority rows: an active holder (Admin 1) and a pending enrollment (Admin 2)
        holder1 = self.make_active_holder(conn, ids["admin1"])
        conn.execute("INSERT INTO protected_authority_holders (user_id, granted_how) VALUES (%s, 'recovery')", (ids["admin2"],))
        authority_snapshot = self.one(conn, "SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM (SELECT * FROM protected_authority_holders) t")

        # ---- re-applying 017 on the now-populated authority tables changes nothing
        self.apply(conn, "migrations/017_protected_authority.sql")
        self.assertEqual(self.fingerprint(conn), fingerprint_017, "re-applying 017 changed the schema")
        self.assertEqual(self.one(conn, "SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM (SELECT * FROM protected_authority_holders) t"), authority_snapshot)
        self.assertEqual(self.hashes(conn), base_hashes)

        # ---- 018 on top of 017
        self.apply(conn, "migrations/018_user_soft_removal.sql")
        self.assertEqual(self.hashes(conn), base_hashes, "018 must not change any existing row (including users' original columns)")
        self.assertEqual(self.counts(conn), base_counts)
        self.assertEqual(self.one(conn, "SELECT count(*) FROM users WHERE deleted_at IS NOT NULL"), 0)
        self.assertGreaterEqual(self.assert_foreign_keys_valid(conn), refs_before, "017 only adds foreign keys to users")
        self.apply(conn, "migrations/018_user_soft_removal_validation.sql")
        self.assertEqual(self.hashes(conn), base_hashes, "the validation script must leave no trace")
        fingerprint_018 = self.fingerprint(conn)
        self.assertNotEqual(fingerprint_018, fingerprint_017)

        # ---- re-applying both, in order, is a no-op
        self.apply(conn, "migrations/017_protected_authority.sql")
        self.apply(conn, "migrations/018_user_soft_removal.sql")
        self.apply(conn, "migrations/018_user_soft_removal.sql")
        self.assertEqual(self.fingerprint(conn), fingerprint_018, "re-applying 017/018 changed the schema")
        self.assertEqual(self.hashes(conn), base_hashes)
        self.assertEqual(self.one(conn, "SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM (SELECT * FROM protected_authority_holders) t"), authority_snapshot)

        # ---- Protected Authority rules still work next to 018
        for sql, label in (
            ("UPDATE users SET status = 'inactive' WHERE user_id = %s", "an active holder cannot be deactivated"),
            ("UPDATE protected_authority_holders SET status = 'revoked', revoked_at = now(), revoke_reason = 'x' WHERE holder_id = %s", "the last active holder cannot be revoked"),
        ):
            with self.assertRaises(psycopg.Error, msg=label):
                conn.execute(sql, (ids["admin1"] if "users" in sql else holder1,))
        self.assertEqual(self.one(conn, "SELECT status FROM users WHERE user_id = %s", (ids["admin1"],)), "active")

        # ---- soft removal of populated accounts (the SQL contract the service relies on)
        before_history = {k: v for k, v in self.hashes(conn).items() if k != "users"}
        for key in ("staff1", "admin3"):  # Staff with history; an inactive Admin
            conn.execute("UPDATE users SET status = 'inactive', deleted_at = now(), password_hash = NULL WHERE user_id = %s", (ids[key],))
        self.assertEqual({k: v for k, v in self.hashes(conn).items() if k != "users"}, before_history, "removal must not touch any history table")
        self.assertEqual(self.counts(conn)["users"], 7, "no user row was deleted")
        removed = conn.execute("SELECT email, role_id, deleted_at IS NOT NULL, password_hash IS NULL FROM users WHERE user_id = %s", (ids["staff1"],)).fetchone()
        self.assertTrue(removed[2] and removed[3])
        self.assert_foreign_keys_valid(conn)
        for sql in (
            "UPDATE users SET status = 'active' WHERE user_id = %s",
            "UPDATE users SET deleted_at = NULL WHERE user_id = %s",
            "UPDATE users SET email = 'changed@example.invalid' WHERE user_id = %s",
            "UPDATE users SET password_hash = 'pbkdf2_sha256$x$y' WHERE user_id = %s",
            "DELETE FROM users WHERE user_id = %s",  # still impossible while history references it (RESTRICT)
        ):
            with self.assertRaises(psycopg.Error, msg=sql):
                conn.execute(sql, (ids["staff1"],))
        # accounts that were not removed still change normally
        conn.execute("UPDATE users SET display_name = 'Renamed Staff Two', status = 'suspended' WHERE user_id = %s", (ids["staff2"],))
        self.assertEqual(self.one(conn, "SELECT status FROM users WHERE user_id = %s", (ids["staff2"],)), "suspended")
        # a pending-enrollment holder cannot be deactivated or removed either (017 rule applies to the removal update)
        with self.assertRaises(psycopg.Error):
            conn.execute("UPDATE users SET status = 'inactive', deleted_at = now(), password_hash = NULL WHERE user_id = %s", (ids["admin2"],))
        self.assertIsNone(self.one(conn, "SELECT deleted_at FROM users WHERE user_id = %s", (ids["admin2"],)))

    def test_deployment_order_and_missing_dependencies(self):
        # 018 does not depend on 017 (the two are independent); both orders give the same schema.
        ordered = self.create_database("ordered")
        self.apply_baseline(ordered)
        self.apply(ordered, "migrations/017_protected_authority.sql")
        self.apply(ordered, "migrations/018_user_soft_removal.sql")
        reverse = self.create_database("reverse")
        self.apply_baseline(reverse)
        self.apply(reverse, "migrations/018_user_soft_removal.sql")
        self.apply(reverse, "migrations/017_protected_authority.sql")
        self.assertEqual(self.fingerprint(ordered), self.fingerprint(reverse))
        # without the base schema, 018 refuses instead of half-applying
        empty = self.create_database("empty")
        with self.assertRaises(psycopg.Error):
            self.apply(empty, "migrations/018_user_soft_removal.sql")
        empty.execute("ROLLBACK")  # the script's own BEGIN was left open by the error: nothing may have been kept
        self.assertEqual(empty.execute("SELECT count(*) FROM pg_proc WHERE proname = 'users_removal_guard'").fetchone()[0], 0)
        # code that reads users.deleted_at needs 018: on a pre-018 database it fails loudly (the documented rollout order)
        pre = self.create_database("pre")
        self.apply_baseline(pre)
        with self.assertRaises(psycopg.errors.UndefinedColumn):
            pre.execute("SELECT deleted_at FROM users")
