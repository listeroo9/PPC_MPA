"""Phase 2C-C: legacy research SQL validations stay runnable on the post-016 schema.

The test runner executes every *_validation.sql at bootstrap, when the fresh test
database has NO users, so the behavioural blocks of 011/012/014 always skipped
there. On any database WITH users (e.g. a scratch restore of the development
database) those blocks insert throwaway credentials without a grant, which
migration 016 forbids. They now carry a schema-aware fixture (a throwaway direct
grant used as the column default inside their own rolled-back transaction).

This test commits a user so the behavioural blocks really run, executes each file
exactly as the runner does (raw cursor, file text as-is), and proves the original
failure by stripping the fixture back out.
"""

import re
import secrets
import uuid
from pathlib import Path

from django.conf import settings
from django.db import IntegrityError, connection, transaction
from django.test import TestCase, TransactionTestCase

from apps.domain.models import User

from .test_access_requests import DATABASE_TESTS, make_user

MIGRATIONS = Path(settings.BASE_DIR).parent / "database" / "migrations"
LEGACY = (
    "011_research_api_credentials_validation.sql",
    "012_research_access_requests_validation.sql",
    "014_incident_stats_scope_validation.sql",
)
FIXTURE = re.compile(r"\n  -- Schema-aware fixture \(added in Phase 2C-C\).*?\n  END IF;\n", re.S)


@DATABASE_TESTS
class LegacyValidationCompatibilityTests(TransactionTestCase):
    def setUp(self):
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        self.user = make_user("admin", f"legacy-validation-{uuid.uuid4().hex[:6]}")  # committed
        self.notices = []
        connection.ensure_connection()
        connection.connection.add_notice_handler(self._notice)

    def tearDown(self):
        connection.connection.remove_notice_handler(self._notice)
        User.objects.filter(pk=self.user.pk).delete()

    def _notice(self, diagnostic):
        self.notices.append(diagnostic.message_primary or "")

    def _run(self, sql):
        with connection.connection.cursor() as cursor:
            cursor.execute(sql, prepare=False)

    def test_legacy_behavioural_checks_run_and_pass_after_016(self):
        for name in LEGACY + ("016_research_access_targets_validation.sql",):
            with self.subTest(file=name):
                self.notices.clear()
                self._run((MIGRATIONS / name).read_text(encoding="utf-8"))
                self.assertFalse([n for n in self.notices if "skipping behavioural" in n], self.notices)
        # Everything was rolled back: no probe grant or credential persists.
        with connection.cursor() as cursor:
            cursor.execute("SELECT count(*) FROM research_access_grants")
            self.assertEqual(cursor.fetchone()[0], 0)
            cursor.execute("SELECT column_default FROM information_schema.columns "
                           "WHERE table_name = 'research_api_clients' AND column_name = 'grant_id'")
            self.assertIsNone(cursor.fetchone()[0])

    def test_without_the_fixture_the_old_blocks_fail_on_the_grant_requirement(self):
        for name in LEGACY:
            with self.subTest(file=name):
                original = FIXTURE.sub("\n", (MIGRATIONS / name).read_text(encoding="utf-8").replace("\r\n", "\n"))
                self.assertNotIn("Schema-aware fixture", original)
                with self.assertRaises(Exception) as caught:
                    self._run(original)
                self.assertIn("grant", str(caught.exception))
                connection.connection.rollback()


@DATABASE_TESTS
class ScopeAllowlistConstraintTests(TestCase):
    """After 016 the client guard trigger fires before 011's CHECK, so the legacy validation's
    bad-scope inserts are now rejected by the trigger. This proves the original CHECK itself
    still rejects them (guard disabled only inside this rolled-back test)."""

    def test_011_scope_allowlist_check_still_rejects_bad_scopes_on_its_own(self):
        admin = make_user("admin", f"allowlist-{uuid.uuid4().hex[:6]}")
        with connection.cursor() as cursor:
            cursor.execute("INSERT INTO research_access_grants (created_by) VALUES (%s) RETURNING grant_id", [admin.pk])
            grant_id = cursor.fetchone()[0]
            cursor.execute(
                "INSERT INTO research_access_grant_items (grant_id, scope, target_kind, target_mode) VALUES (%s, 'mpas:read', 'mpa', 'all')",
                [grant_id],
            )
            cursor.execute("ALTER TABLE research_api_clients DISABLE TRIGGER trg_research_client_grant_guard")
        for bad_scope in ("mpas:write", "incidents:read", "*"):
            with self.subTest(scope=bad_scope):
                with self.assertRaises(IntegrityError) as caught:
                    with transaction.atomic(), connection.cursor() as cursor:
                        cursor.execute(
                            "INSERT INTO research_api_clients (name, organization, contact_email, purpose, token_prefix, "
                            "token_hash, scopes, created_by, grant_id) VALUES ('P', 'O', 'p@example.invalid', 'p', "
                            "'abcdefabcdef', %s, %s, %s, %s)",
                            [secrets.token_hex(32), [bad_scope], admin.pk, grant_id],
                        )
                self.assertIn("ck_research_api_clients_scopes_allowed", str(caught.exception))
