"""Phase 3E-4A tests for the protected-authority bootstrap service and command.

Isolated test_ database only (the runner's connection guard applies). Fixtures are committed and removed in
tearDown (TRUNCATE for the append-only authority tables). All values are synthetic.
"""

import os
import threading
import unittest
import uuid
from datetime import timedelta
from io import StringIO
from unittest.mock import patch

from cryptography.fernet import Fernet
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection, connections, transaction
from django.test import SimpleTestCase, override_settings
from django.utils import timezone

from apps.domain.models import AuditLog, ProtectedAuthorityHolder, Role, User

from . import authority_bootstrap as bootstrap
from . import authority_enrollment as enrollment
from .management.commands import bootstrap_protected_authority as command_module
from .passwords import hash_password

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
PASSWORD = "synthetic-bootstrap-password"


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
class BootstrapTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        self._cleanup()
        override = override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=Fernet.generate_key().decode("ascii"))
        override.enable()
        self.addCleanup(override.disable)
        self.admin = self.user("admin", "admin")
        self.other_admin = self.user("other", "admin")

    def tearDown(self):
        self._cleanup()

    @staticmethod
    def _cleanup():
        with connection.cursor() as cursor:
            cursor.execute("TRUNCATE protected_authority_holders, authority_requests")
            cursor.execute("SELECT user_id FROM users WHERE email LIKE 'boot-%@example.invalid'")
            ids = [row[0] for row in cursor.fetchall()]
            cursor.execute("DELETE FROM audit_logs WHERE module = 'Identity' AND target_label = 'Protected authority bootstrap'")
            if ids:
                cursor.execute("DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR entity_id = ANY(%s)", (ids, ids))
                cursor.execute("DELETE FROM notifications WHERE recipient_user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM users WHERE user_id = ANY(%s)", (ids,))

    # ------------------------------------------------------------------ helpers
    def user(self, name, role, status="active", must_change=False):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(),
            role=Role.objects.get(role_code=role),
            email=f"boot-{name}-{uuid.uuid4().hex[:8]}@example.invalid",
            display_name=name.title(),
            password_hash=hash_password(PASSWORD),
            must_change_password=must_change,
            status=status,
            created_at=now,
            updated_at=now,
        )

    def holders(self, **filters):
        return ProtectedAuthorityHolder.objects.filter(**filters)

    def old_pending(self, user, age_days, how="bootstrap"):
        when = timezone.now() - timedelta(days=age_days)
        return ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(), user=user, status="pending_enrollment", granted_how=how,
            granted_at=when, created_at=when, updated_at=when,
        )

    def make_active(self, user, how="recovery"):
        holder = self.old_pending(user, 0, how=how)
        with connection.cursor() as cursor:
            cursor.execute(
                "UPDATE protected_authority_holders SET status = 'active', activated_at = now(), "
                "totp_enrolled_at = now(), totp_secret_enc = %s WHERE holder_id = %s",
                (b"fixture-not-a-real-secret", holder.holder_id),
            )
        return holder

    def audits(self, action):
        return AuditLog.objects.filter(action=action)

    # ------------------------------------------------------------------ the service
    def test_initial_bootstrap_creates_exactly_one_pending_assignment_and_nothing_active(self):
        result = bootstrap.bootstrap_pending_authority(user_id=self.admin.user_id)
        rows = list(self.holders())
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row.pk, result.holder_id)
        self.assertEqual((row.status, row.granted_how, row.user_id), ("pending_enrollment", "bootstrap", self.admin.user_id))
        self.assertIsNone(row.granted_by_id)
        self.assertIsNone(row.activated_at)
        self.assertIsNone(row.totp_secret_enc)  # no credential is generated or stored by bootstrap
        self.assertIsNone(row.totp_enrolled_at)
        self.assertFalse(self.holders(status="active").exists())  # no authority yet
        refreshed = User.objects.get(pk=self.admin.pk)
        self.assertEqual((refreshed.status, refreshed.role_id), (self.admin.status, self.admin.role_id))
        self.assertGreater(result.expires_at, timezone.now() + timedelta(days=6))

    def test_authority_becomes_active_only_when_the_nominee_completes_enrollment(self):
        bootstrap.bootstrap_pending_authority(user_id=self.admin.user_id)
        from . import authority_totp as totp

        started = enrollment.begin_enrollment(
            user_id=self.admin.user_id, current_password=PASSWORD, challenge_check=lambda _u, _h: True
        )
        self.assertTrue(started.ok)
        self.assertFalse(self.holders(status="active").exists())  # a secret alone grants nothing
        code = totp.totp_code(totp.decode_totp_secret(started.provisioning.secret), timezone.now())
        done = enrollment.confirm_enrollment(user_id=self.admin.user_id, current_password=PASSWORD, code=code)
        self.assertTrue(done.ok)
        self.assertEqual(self.holders(status="active").count(), 1)

    def test_ineligible_and_unknown_accounts_are_refused_and_nothing_is_created(self):
        cases = {
            "staff": self.user("staff", "staff"),
            "inactive": self.user("inactive", "admin", status="inactive"),
            "suspended": self.user("suspended", "admin", status="suspended"),
            "must_change": self.user("mustchange", "admin", must_change=True),
        }
        for name, account in cases.items():
            with self.assertRaises(bootstrap.BootstrapError) as caught:
                bootstrap.bootstrap_pending_authority(user_id=account.user_id)
            self.assertEqual(caught.exception.reason, "target_ineligible", name)
        with self.assertRaises(bootstrap.BootstrapError):
            bootstrap.bootstrap_pending_authority(user_id=uuid.uuid4())
        self.assertEqual(self.holders().count(), 0)
        refusals = self.audits("authority_bootstrap_refused")
        self.assertEqual(refusals.count(), len(cases))  # an unknown id has no account to attach an audit to
        self.assertEqual({a.status for a in refusals}, {"Failure"})

    def test_a_second_bootstrap_is_refused_while_a_pending_one_is_valid(self):
        bootstrap.bootstrap_pending_authority(user_id=self.admin.user_id)
        for target in (self.admin, self.other_admin):
            with self.assertRaises(bootstrap.BootstrapError) as caught:
                bootstrap.bootstrap_pending_authority(user_id=target.user_id)
            self.assertEqual(caught.exception.reason, "pending_assignment_valid")
        self.assertEqual(self.holders().count(), 1)
        self._cleanup_holders()
        self.old_pending(self.admin, age_days=6)  # a 6-day-old pending bootstrap is still valid
        with self.assertRaises(bootstrap.BootstrapError):
            bootstrap.bootstrap_pending_authority(user_id=self.other_admin.user_id)
        self.assertEqual(self.holders().count(), 1)

    def test_bootstrap_is_refused_once_an_active_holder_exists_with_no_override(self):
        self.make_active(self.admin)
        with self.assertRaises(bootstrap.BootstrapError) as caught:
            bootstrap.bootstrap_pending_authority(user_id=self.other_admin.user_id)
        self.assertEqual(caught.exception.reason, "active_holder_exists")
        self.assertEqual(self.holders().count(), 1)
        self.assertEqual(self.audits("authority_bootstrap_refused").get().metadata["reason"], "active_holder_exists")

    def test_concurrent_bootstrap_attempts_create_exactly_one_assignment(self):
        targets = [self.admin, self.other_admin, self.user("third", "admin"), self.user("fourth", "admin")]
        for variant in ("different_accounts", "same_account"):
            self._cleanup_holders()
            barrier = threading.Barrier(4)
            results = [None] * 4

            def run(index, variant=variant):
                try:
                    barrier.wait(timeout=10)
                    target = targets[index] if variant == "different_accounts" else targets[0]
                    results[index] = bootstrap.bootstrap_pending_authority(user_id=target.user_id)
                except Exception as error:  # noqa: BLE001
                    results[index] = error
                finally:
                    connections.close_all()

            threads = [threading.Thread(target=run, args=(i,), daemon=True) for i in range(4)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(timeout=30)
            created = [r for r in results if isinstance(r, bootstrap.BootstrapResult)]
            refused = [r for r in results if isinstance(r, bootstrap.BootstrapError)]
            self.assertEqual((len(created), len(refused)), (1, 3), (variant, results))
            self.assertEqual({r.reason for r in refused} <= {"pending_assignment_valid", "concurrent_or_duplicate"}, True)
            self.assertEqual(self.holders(status="pending_enrollment").count(), 1)

    @staticmethod
    def _cleanup_holders():
        with connection.cursor() as cursor:
            cursor.execute("TRUNCATE protected_authority_holders, authority_requests")

    # ------------------------------------------------------------------ abandoned bootstrap
    def test_an_abandoned_pending_bootstrap_is_replaced_without_losing_history(self):
        old = self.old_pending(self.admin, age_days=8)
        result = bootstrap.bootstrap_pending_authority(user_id=self.other_admin.user_id)
        self.assertEqual(result.replaced_holder_id, old.pk)
        rows = {row.pk: row for row in self.holders()}
        self.assertEqual(len(rows), 2)  # nothing deleted
        replaced = rows[old.pk]
        self.assertEqual((replaced.status, replaced.user_id, replaced.granted_how), ("revoked", self.admin.user_id, "bootstrap"))
        self.assertEqual(replaced.granted_at, old.granted_at)  # original provenance untouched
        self.assertIsNotNone(replaced.revoked_at)
        self.assertIn("Abandoned", replaced.revoke_reason)
        self.assertEqual(rows[result.holder_id].status, "pending_enrollment")
        audit = self.audits("authority_bootstrap_pending_created").get()
        self.assertEqual(audit.metadata["reason"], "replaced_abandoned")
        self.assertEqual(audit.metadata["replaced_holder_id"], str(old.pk))
        # The same nominee can also be re-bootstrapped after their own abandoned attempt.
        self._cleanup_holders()
        own = self.old_pending(self.other_admin, age_days=9)
        again = bootstrap.bootstrap_pending_authority(user_id=self.other_admin.user_id)
        self.assertEqual(again.replaced_holder_id, own.pk)
        self.assertEqual(self.holders().count(), 2)
        self.assertEqual(self.holders(status="pending_enrollment", user=self.other_admin).count(), 1)

    def test_only_bootstrap_origin_pending_rows_can_be_replaced(self):
        self.old_pending(self.admin, age_days=30, how="recovery")
        with self.assertRaises(bootstrap.BootstrapError) as caught:
            bootstrap.bootstrap_pending_authority(user_id=self.other_admin.user_id)
        self.assertEqual(caught.exception.reason, "pending_assignment_valid")
        self.assertEqual(self.holders().count(), 1)

    # ------------------------------------------------------------------ audit and failure modes
    def test_audit_entries_carry_no_credentials(self):
        bootstrap.bootstrap_pending_authority(user_id=self.admin.user_id)
        with self.assertRaises(bootstrap.BootstrapError):
            bootstrap.bootstrap_pending_authority(user_id=self.other_admin.user_id)
        text = " ".join(f"{a.details} {a.metadata} {a.actor_user_id}" for a in AuditLog.objects.filter(module="Identity", target_label="Protected authority bootstrap"))
        for forbidden in (PASSWORD, "secret", "totp", self.admin.email, "password"):
            self.assertNotIn(forbidden, text.lower() if forbidden != self.admin.email else text)
        for audit in AuditLog.objects.filter(target_label="Protected authority bootstrap"):
            self.assertIsNone(audit.actor_user_id)  # an operator action, not a signed-in user
            self.assertEqual(audit.severity, "high")
            self.assertIn("operator_os_user", audit.metadata)

    def test_missing_tables_give_a_controlled_error(self):
        with transaction.atomic():
            with connection.cursor() as cursor:
                cursor.execute("ALTER TABLE protected_authority_holders RENAME TO zz_holders_hidden")
            with self.assertRaises(bootstrap.BootstrapError) as caught:
                bootstrap.bootstrap_pending_authority(user_id=self.admin.user_id)
            self.assertEqual(caught.exception.reason, "migration_missing")
            self.assertIn("017", str(caught.exception))
            transaction.set_rollback(True)  # undo the rename
        self.assertEqual(self.holders().count(), 0)

    # ------------------------------------------------------------------ the command
    def run_command(self, answers, *args, interactive=True):
        out = StringIO()
        with patch.object(command_module.Command, "stdin_is_interactive", return_value=interactive), patch(
            "builtins.input", side_effect=list(answers)
        ) as prompt:
            call_command("bootstrap_protected_authority", *args, stdout=out, stderr=StringIO())
        return out.getvalue(), prompt

    def test_command_creates_a_pending_assignment_after_explicit_confirmation(self):
        output, prompt = self.run_command([self.admin.email, "BOOTSTRAP"])
        self.assertEqual(self.holders(status="pending_enrollment", user=self.admin).count(), 1)
        self.assertIn("Pending assignment created", output)
        self.assertIn("not active yet", output)
        self.assertNotIn(self.admin.email, output)  # only a masked form is displayed
        self.assertEqual(prompt.call_count, 2)

    def test_command_requires_a_terminal_and_the_exact_confirmation_and_has_no_bypass(self):
        with self.assertRaises(CommandError):
            self.run_command([self.admin.email, "BOOTSTRAP"], interactive=False)
        for wrong in ("", "yes", "bootstrap", "BOOTSTRAP NOW"):
            with self.assertRaises(CommandError):
                self.run_command([self.admin.email, wrong])
        for flag in ("--bypass", "--yes", "--skip-confirmation", "--email=boot@example.invalid"):
            with self.assertRaises(CommandError):
                self.run_command([], flag)
        self.assertEqual(self.holders().count(), 0)

    def test_command_dry_run_writes_nothing(self):
        output, prompt = self.run_command([self.admin.email], "--dry-run")
        self.assertIn("Nothing was written", output)
        self.assertEqual(prompt.call_count, 1)  # no confirmation is requested
        self.assertEqual(self.holders().count(), 0)
        self.assertEqual(self.audits("authority_bootstrap_pending_created").count(), 0)

    def test_command_refuses_unknown_ineligible_and_blocked_cases(self):
        with self.assertRaises(CommandError):
            self.run_command(["nobody-%s@example.invalid" % uuid.uuid4().hex, "BOOTSTRAP"])
        staff = self.user("staff", "staff")
        with self.assertRaises(CommandError):
            self.run_command([staff.email, "BOOTSTRAP"])
        self.assertEqual(self.holders().count(), 0)
        self.make_active(self.admin)
        with self.assertRaises(CommandError) as caught:
            self.run_command([self.other_admin.email, "BOOTSTRAP"])
        self.assertIn("already exists", str(caught.exception))
        self.assertEqual(self.holders().count(), 1)

    def test_command_fails_closed_when_the_migration_is_missing(self):
        with patch.object(command_module, "migration_017_applied", return_value=False):
            with self.assertRaises(CommandError) as caught:
                self.run_command([self.admin.email, "BOOTSTRAP"])
        self.assertIn("017", str(caught.exception))
        self.assertEqual(self.holders().count(), 0)

    def test_command_can_replace_an_abandoned_bootstrap_and_keeps_the_old_row(self):
        old = self.old_pending(self.admin, age_days=10)
        output, _ = self.run_command([self.other_admin.email, "BOOTSTRAP"])
        self.assertIn("REVOKED", output)
        self.assertEqual(self.holders().count(), 2)
        self.assertEqual(self.holders().get(pk=old.pk).status, "revoked")
        self.assertEqual(self.holders(status="pending_enrollment", user=self.other_admin).count(), 1)
