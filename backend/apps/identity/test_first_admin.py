"""Tests for the first-Admin provisioning service and the ``create_first_admin`` command.

Isolated test_ database only (the runner's connection guard applies). Fixtures are committed (threads need real
commits) and removed in tearDown. All values are synthetic; no email is sent.
"""

import json
import os
import threading
import unittest
import uuid
from io import StringIO
from unittest.mock import patch

from django.contrib.auth.hashers import check_password, identify_hasher
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import DatabaseError, connection, connections
from django.test import SimpleTestCase, override_settings
from django.utils import timezone

from apps.domain.models import AuditLog, ProtectedAuthorityHolder, Role, User

from . import authority_bootstrap as bootstrap
from . import first_admin
from .management.commands import bootstrap_protected_authority as bootstrap_command
from .management.commands import create_first_admin as command_module
from .models import UserEmailVerification
from .passwords import hash_password
from .services import email_verification_required

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
PASSWORD = "Zq7!first-admin-test"
EMAIL_PREFIX = "first-"
EMAIL_DOMAIN = "@example.invalid"


def email(name):
    return f"{EMAIL_PREFIX}{name}{EMAIL_DOMAIN}"


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
class FirstAdminTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        self._cleanup()
        # The command and service are only meaningful on an empty system.
        self.assertFalse(
            User.objects.filter(role__role_code="admin").exists(),
            "The test database must contain no Admin before these tests run.",
        )
        self.addCleanup(self._cleanup)

    @staticmethod
    def _cleanup():
        with connection.cursor() as cursor:
            cursor.execute("TRUNCATE protected_authority_holders, authority_requests")
            cursor.execute("SELECT user_id FROM users WHERE email LIKE %s", [f"{EMAIL_PREFIX}%{EMAIL_DOMAIN}"])
            ids = [row[0] for row in cursor.fetchall()]
            cursor.execute("DELETE FROM audit_logs WHERE target_label = 'First Admin provisioning'")
            if ids:
                cursor.execute("DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR entity_id = ANY(%s)", (ids, ids))
                cursor.execute("DELETE FROM identity_user_email_verifications WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM notifications WHERE recipient_user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM users WHERE user_id = ANY(%s)", (ids,))

    # ------------------------------------------------------------------ helpers
    def other_user(self, name, role="staff", status="active"):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(),
            role=Role.objects.get(role_code=role),
            email=email(name),
            display_name=name.title(),
            password_hash=hash_password(PASSWORD),
            must_change_password=False,
            status=status,
            created_at=now,
            updated_at=now,
        )

    def create(self, name="owner", **overrides):
        values = {"display_name": "Owner Name", "email": email(name), "password": PASSWORD}
        values.update(overrides)
        return first_admin.create_first_admin(**values)

    def admins(self):
        return User.objects.filter(role__role_code="admin")

    def audits(self):
        return AuditLog.objects.filter(action="first_admin_created")

    def assert_nothing_created(self):
        self.assertEqual(self.admins().count(), 0)
        self.assertEqual(self.audits().count(), 0)
        self.assertFalse(User.objects.filter(email__startswith=EMAIL_PREFIX, role__role_code="admin").exists())

    # ------------------------------------------------------------------ success
    def test_creates_exactly_one_active_admin_with_the_existing_hash_and_unverified_email(self):
        user = self.create("Owner")  # mixed case is normalized
        self.assertEqual(self.admins().count(), 1)
        stored = User.objects.select_related("role").get(pk=user.pk)
        self.assertEqual((stored.role.role_code, stored.status, stored.must_change_password), ("admin", "active", False))
        self.assertEqual(stored.email, email("owner"))
        self.assertEqual(stored.display_name, "Owner Name")
        self.assertNotEqual(stored.password_hash, PASSWORD)
        self.assertNotIn(PASSWORD, stored.password_hash)
        self.assertTrue(check_password(PASSWORD, stored.password_hash))
        self.assertTrue(identify_hasher(stored.password_hash))  # a Django-encoded hash, not plaintext
        verification = UserEmailVerification.objects.get(user_id=user.user_id)
        self.assertIsNone(verification.verified_email)
        self.assertIsNone(verification.email_verified_at)
        with override_settings(DEBUG=False):  # production: ownership must be verified by an emailed code at first sign-in
            self.assertTrue(email_verification_required(stored))

    def test_audit_entry_is_complete_and_holds_no_sensitive_value(self):
        user = self.create()
        audit = self.audits().get()
        self.assertIsNone(audit.actor_user_id)
        self.assertEqual((audit.entity_type, audit.entity_id, audit.status, audit.module, audit.severity),
                         ("user", user.user_id, "Success", "Identity", "high"))
        blob = json.dumps({"details": audit.details, "metadata": audit.metadata, "label": audit.target_label})
        for secret in (PASSWORD, user.password_hash, user.email, "owner"):
            self.assertNotIn(secret, blob)
        self.assertEqual(audit.metadata["role"], "admin")

    def test_no_protected_authority_is_created_or_assigned(self):
        self.create()
        self.assertEqual(ProtectedAuthorityHolder.objects.count(), 0)

    # ------------------------------------------------------------------ refusals
    def test_existing_password_policy_is_enforced(self):
        for bad in ("Short1!", "NoNumberOrSpecialChars", "NoSpecialChar12345", "x" * 65 + "1!", "password", ""):
            with self.subTest(password=bad[:8]):
                with self.assertRaises(first_admin.FirstAdminError) as caught:
                    self.create(password=bad)
                self.assertEqual(caught.exception.reason, "invalid_password")
                if bad and bad != "password":  # (the word itself appears in the generic message text)
                    self.assertNotIn(bad, str(caught.exception))
                if bad == "password":
                    self.assertIn("too common", str(caught.exception))
        self.assert_nothing_created()

    def test_invalid_email_and_name_are_rejected(self):
        for bad_email in ("", "not-an-email", "a@b", "@example.invalid", "a b@example.invalid", "x" * 320 + "@example.invalid"):
            with self.subTest(email=bad_email[:12]):
                with self.assertRaises(first_admin.FirstAdminError) as caught:
                    self.create(email=bad_email)
                self.assertEqual(caught.exception.reason, "invalid_email")
        for bad_name, reason in (("   ", "invalid_name"), ("n" * 201, "invalid_name")):
            with self.assertRaises(first_admin.FirstAdminError) as caught:
                self.create(display_name=bad_name)
            self.assertEqual(caught.exception.reason, reason)
        self.assert_nothing_created()

    def test_an_email_already_held_by_any_account_is_refused_and_nothing_is_written(self):
        self.other_user("owner", role="staff")
        with self.assertRaises(first_admin.FirstAdminError) as caught:
            self.create("OWNER")  # case-insensitive
        self.assertEqual(caught.exception.reason, "email_unavailable")
        self.assert_nothing_created()
        self.assertEqual(UserEmailVerification.objects.filter(user_id__in=User.objects.values("user_id")).count(), 0)

    def test_repeat_provisioning_is_refused(self):
        self.create("first")
        with self.assertRaises(first_admin.FirstAdminError) as caught:
            self.create("second")
        self.assertEqual(caught.exception.reason, "admin_exists")
        self.assertEqual(self.admins().count(), 1)
        self.assertEqual(self.audits().count(), 1)

    def test_any_existing_admin_row_blocks_provisioning_even_if_not_active(self):
        self.other_user("dormant", role="admin", status="inactive")
        with self.assertRaises(first_admin.FirstAdminError) as caught:
            self.create()
        self.assertEqual(caught.exception.reason, "admin_exists")
        self.assertEqual(self.audits().count(), 0)

    # ------------------------------------------------------------------ atomicity
    def test_a_failure_part_way_rolls_back_every_write(self):
        with patch("apps.identity.first_admin.AuditLog.objects.create", side_effect=DatabaseError("boom")):
            with self.assertRaises(first_admin.FirstAdminError) as caught:
                self.create()
        self.assertEqual(caught.exception.reason, "database")
        self.assert_nothing_created()
        self.assertFalse(User.objects.filter(email=email("owner")).exists())
        with connection.cursor() as cursor:
            cursor.execute("SELECT count(*) FROM identity_user_email_verifications v LEFT JOIN users u ON u.user_id = v.user_id WHERE u.user_id IS NULL")
            self.assertEqual(cursor.fetchone()[0], 0)  # no orphaned verification row
        self.create()  # and the system is still provisionable afterwards
        self.assertEqual(self.admins().count(), 1)

    def test_concurrent_attempts_create_exactly_one_admin(self):
        for round_number in range(3):
            barrier = threading.Barrier(5)
            results = [None] * 5

            def run(index):
                try:
                    barrier.wait(timeout=10)
                    results[index] = first_admin.create_first_admin(
                        display_name=f"Owner {index}", email=email(f"race{round_number}-{index}"), password=PASSWORD
                    )
                except Exception as error:  # noqa: BLE001
                    results[index] = error
                finally:
                    connections.close_all()

            threads = [threading.Thread(target=run, args=(i,), daemon=True) for i in range(5)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(timeout=60)
            created = [r for r in results if isinstance(r, User)]
            refused = [r for r in results if isinstance(r, first_admin.FirstAdminError)]
            self.assertEqual((len(created), len(refused)), (1, 4), results)
            self.assertEqual({r.reason for r in refused}, {"admin_exists"})
            self.assertEqual(self.admins().count(), 1)
            self.assertEqual(self.audits().count(), 1)
            self._cleanup()

    # ------------------------------------------------------------------ command
    def run_command(self, *, inputs=(), passwords=(PASSWORD, PASSWORD), interactive=True):
        out = StringIO()
        with patch.object(command_module.Command, "stdin_is_interactive", return_value=interactive), patch(
            "builtins.input", side_effect=list(inputs)
        ), patch("getpass.getpass", side_effect=list(passwords)):
            call_command("create_first_admin", stdout=out)
        return out.getvalue()

    def good_inputs(self, name="cmd", confirm="CREATE"):
        return ["Owner Name", email(name), confirm]

    def test_command_requires_an_interactive_terminal(self):
        with self.assertRaises(CommandError) as caught:
            self.run_command(inputs=self.good_inputs(), interactive=False)
        self.assertIn("interactive terminal", str(caught.exception))
        self.assert_nothing_created()

    def test_command_takes_no_arguments_so_nothing_secret_can_be_passed(self):
        with patch.object(command_module.Command, "stdin_is_interactive", return_value=True):
            with self.assertRaises(CommandError):
                call_command("create_first_admin", "--password", PASSWORD)
        self.assert_nothing_created()

    def test_command_creates_the_admin_after_explicit_confirmation_and_never_echoes_the_password(self):
        output = self.run_command(inputs=self.good_inputs())
        self.assertEqual(self.admins().count(), 1)
        self.assertNotIn(PASSWORD, output)
        self.assertNotIn(email("cmd"), output)  # only a masked address is shown
        self.assertIn("First Admin created", output)
        self.assertEqual(ProtectedAuthorityHolder.objects.count(), 0)

    def test_command_requires_the_exact_confirmation_word_and_matching_passwords(self):
        for confirm in ("create", "yes", ""):
            with self.assertRaises(CommandError):
                self.run_command(inputs=self.good_inputs(confirm=confirm))
        with self.assertRaises(CommandError) as caught:
            self.run_command(inputs=["Owner Name", email("cmd")], passwords=(PASSWORD, PASSWORD + "x"))
        self.assertIn("do not match", str(caught.exception))
        self.assert_nothing_created()

    def test_command_rejects_a_weak_password_and_bad_email_before_confirmation(self):
        with self.assertRaises(CommandError):
            self.run_command(inputs=["Owner Name", email("cmd")], passwords=("weak", "weak"))
        with self.assertRaises(CommandError):
            self.run_command(inputs=["Owner Name", "not-an-email"], passwords=(PASSWORD, PASSWORD))
        self.assert_nothing_created()

    def test_command_refuses_to_run_twice_and_asks_for_nothing_when_an_admin_exists(self):
        self.run_command(inputs=self.good_inputs("one"))
        with self.assertRaises(CommandError) as caught:
            self.run_command(inputs=[])  # must refuse before it prompts: no input available
        self.assertIn("already initialized", str(caught.exception))
        self.assertEqual(self.admins().count(), 1)

    # ------------------------------------------------------------------ compatibility with the authority bootstrap
    def test_the_new_admin_is_a_valid_bootstrap_target_and_bootstrap_stays_a_separate_step(self):
        user = self.create("boot")
        self.assertEqual(bootstrap.assess_bootstrap(user)[0], "ok")
        self.assertEqual(ProtectedAuthorityHolder.objects.count(), 0)
        out = StringIO()
        with patch.object(bootstrap_command.Command, "stdin_is_interactive", return_value=True), patch(
            "builtins.input", side_effect=[email("boot"), "BOOTSTRAP"]
        ):
            call_command("bootstrap_protected_authority", stdout=out)
        holder = ProtectedAuthorityHolder.objects.get()
        self.assertEqual((holder.user_id, holder.status, holder.granted_how), (user.user_id, "pending_enrollment", "bootstrap"))
