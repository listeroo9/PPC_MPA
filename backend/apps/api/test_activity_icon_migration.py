"""Migration 019 on populated, disposable databases: upgrade, repeat run, refusals and the state it leaves behind.

Safety: only ``test_ppc_mpa_icons_*`` databases are created, connected to and dropped (the runner's psycopg guard refuses the rest).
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
MIGRATION, VALIDATION = "migrations/019_activity_icons.sql", "migrations/019_activity_icons_validation.sql"
# The schema as it stood before 019: later migrations (020 onwards) are not part of the upgrade under test.
BASELINE = tuple(_SQL_SCHEMA_FILES[: _SQL_SCHEMA_FILES.index(MIGRATION)])
KEYS = ("no_fishing.png", "bundled:no_fishing.png", "legacy key", "", None, "not custom: text", "customs.png")
FINGERPRINT = """
SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (
  SELECT 'con:' || conrelid::regclass || ':' || conname || ':' || pg_get_constraintdef(oid) AS x FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL SELECT 'idx:' || indexdef FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL SELECT 'trg:' || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'fn:' || pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'activity_icons%%'
  UNION ALL SELECT 'col:' || table_name || '.' || column_name || ':' || data_type || is_generated FROM information_schema.columns WHERE table_schema = 'public'
) s"""


@DATABASE_TESTS
class ActivityIconMigrationTests(SimpleTestCase):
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
                assert name.startswith("test_ppc_mpa_icons_")
                conn.execute("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = %s AND pid <> pg_backend_pid()", (name,))
                conn.execute(f'DROP DATABASE IF EXISTS "{name}"')

    def database(self, baseline=True):
        name = f"test_ppc_mpa_icons_{uuid.uuid4().hex[:8]}"
        with psycopg.connect(dbname="postgres", autocommit=True, **self.params) as conn:
            conn.execute(f'CREATE DATABASE "{name}"')
        self.created.append(name)
        conn = self.connect(name)
        for relative in BASELINE if baseline else ():
            self.apply(conn, relative)
        return conn

    def connect(self, name):
        conn = psycopg.connect(dbname=name, autocommit=True, **self.params)
        self.open.append(conn)
        return conn

    @staticmethod
    def apply(conn, relative):
        conn.cursor().execute((DATABASE_DIR / relative).read_text(encoding="utf-8"), prepare=False)

    @staticmethod
    def one(conn, sql, params=None):
        return conn.execute(sql, params).fetchone()[0]

    def populate(self, conn, keys=KEYS):
        ordinance = self.one(conn, "INSERT INTO ordinances (ordinance_number, title, issuing_body) VALUES ('M019', 'T', 'B') RETURNING ordinance_id")
        for key in keys:
            conn.execute("INSERT INTO ordinance_rules (ordinance_id, rule_type, rule_label, description, icon_key) VALUES (%s, 'permitted', 'L', 'D', %s)", (ordinance, key))
        return ordinance

    RULES = "SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM (SELECT rule_id, ordinance_id, rule_type, rule_label, description, icon_key, created_at, updated_at FROM ordinance_rules) t"

    def test_upgrade_of_existing_data_and_repeat_runs(self):
        conn = self.database()
        ordinance = self.populate(conn)
        before = self.one(conn, self.RULES)
        self.apply(conn, MIGRATION)
        self.assertEqual(self.one(conn, self.RULES), before, "no existing value may change")
        self.assertEqual(self.one(conn, "SELECT count(*) FROM ordinance_rules WHERE custom_icon_id IS NOT NULL"), 0)
        self.assertEqual(self.one(conn, "SELECT count(*) FROM activity_icons"), 0)
        fingerprint = self.one(conn, FINGERPRINT)
        self.apply(conn, VALIDATION)
        self.assertEqual((self.one(conn, self.RULES), self.one(conn, "SELECT count(*) FROM activity_icons")), (before, 0), "validation leaves no trace")
        self.apply(conn, MIGRATION)
        self.assertEqual(self.one(conn, FINGERPRINT), fingerprint)
        # with real custom data in use, both scripts can run again and change nothing
        icon = self.one(conn, "INSERT INTO activity_icons (name, category, image, image_sha256, width, height) SELECT 'Real', 'allowed', b, encode(sha256(b), 'hex'), 1, 1 "
                              "FROM (SELECT '\\x89504e470d0a1a0a'::bytea || sha256('a') || sha256('b') AS b) t RETURNING activity_icon_id")
        conn.execute("INSERT INTO ordinance_rules (ordinance_id, rule_type, rule_label, description, icon_key) VALUES (%s, 'permitted', 'L', 'D', %s)", (ordinance, f"custom:{icon}"))
        rules, icons = self.one(conn, self.RULES), self.one(conn, "SELECT md5(string_agg(t::text, '')) FROM activity_icons t")
        for script in (MIGRATION, VALIDATION, MIGRATION):
            self.apply(conn, script)
        self.assertEqual((self.one(conn, self.RULES), self.one(conn, "SELECT md5(string_agg(t::text, '')) FROM activity_icons t")), (rules, icons))
        self.assertEqual(self.one(conn, FINGERPRINT), fingerprint)

    def test_fresh_and_upgraded_databases_have_the_same_schema(self):
        fresh, upgraded = self.database(), self.database()
        self.apply(fresh, MIGRATION)
        self.populate(upgraded)
        self.apply(upgraded, MIGRATION)
        self.assertEqual(self.one(fresh, FINGERPRINT), self.one(upgraded, FINGERPRINT))
        self.assertEqual([name for name in _SQL_SCHEMA_FILES if "/019" in name], [MIGRATION], "019 is applied once")
        later = _SQL_SCHEMA_FILES[_SQL_SCHEMA_FILES.index(MIGRATION) + 1:]
        self.assertTrue(all(name.startswith("migrations/") and name.split("/")[1][:3] > "019" for name in later), "only later migrations follow 019")

    def test_it_refuses_a_reserved_prefix_and_changes_nothing(self):
        for key in ("custom:abc", "Custom:1", "  custom:x", f"custom:{uuid.uuid4()}"):
            conn = self.database()
            self.populate(conn, (*KEYS, key))
            before, rules = self.one(conn, FINGERPRINT), self.one(conn, self.RULES)
            with self.assertRaisesRegex(psycopg.Error, "reserved"):
                self.apply(conn, MIGRATION)
            conn.execute("ROLLBACK")
            self.assertEqual((self.one(conn, FINGERPRINT), self.one(conn, self.RULES)), (before, rules), key)

    def test_it_refuses_without_the_base_schema(self):
        conn = self.database(baseline=False)
        with self.assertRaisesRegex(psycopg.Error, "base schema"):
            self.apply(conn, MIGRATION)

    def test_it_fails_instead_of_queueing_behind_a_long_transaction(self):
        conn = self.database()
        self.populate(conn)
        before = self.one(conn, FINGERPRINT)
        other = self.connect(self.created[-1])
        other.autocommit = False
        other.execute("UPDATE ordinance_rules SET description = 'held'")
        text = (DATABASE_DIR / MIGRATION).read_text(encoding="utf-8")
        self.assertIn("SET LOCAL lock_timeout = '10s'", text)
        with self.assertRaises(psycopg.errors.LockNotAvailable):
            conn.cursor().execute(text.replace("lock_timeout = '10s'", "lock_timeout = '300ms'"), prepare=False)
        conn.execute("ROLLBACK")
        other.rollback()
        self.assertEqual(self.one(conn, FINGERPRINT), before)
        self.apply(conn, MIGRATION)

    def test_the_previous_application_keeps_working_on_the_new_schema(self):
        """Rollback of the code keeps 019: the old statements neither name nor need the new column."""
        conn = self.database()
        ordinance = self.populate(conn)
        self.apply(conn, MIGRATION)
        conn.execute("INSERT INTO ordinance_rules (rule_id, ordinance_id, rule_type, rule_label, description, icon_key, verification_status) "
                     "VALUES (%s, %s, 'prohibited', 'L', 'D', 'no_anchoring.png', 'unreviewed')", (uuid.uuid4(), ordinance))
        conn.execute("UPDATE ordinance_rules SET icon_key = NULL, description = 'edited' WHERE ordinance_id = %s", (ordinance,))
        self.assertEqual(conn.execute("DELETE FROM ordinance_rules WHERE ordinance_id = %s", (ordinance,)).rowcount, len(KEYS) + 1)
