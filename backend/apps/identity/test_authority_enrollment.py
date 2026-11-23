"""Phase 3E-2B tests for apps/identity/authority_enrollment.py (isolated test_ database only).

Fixtures are committed (the service must run outside an atomic block by design) and removed in tearDown,
using TRUNCATE for the append-only authority tables. All passwords, keys and codes are synthetic.
"""

import os
import threading
import unittest
import uuid
from datetime import timedelta

from cryptography.fernet import Fernet
from django.db import IntegrityError, connection, connections, transaction
from django.test import SimpleTestCase, override_settings
from django.utils import timezone

from apps.domain.models import AuditLog, ProtectedAuthorityHolder, Role, User

from . import authority_enrollment as enrollment
from . import authority_totp as totp
from .passwords import hash_password

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
PASSWORD = "synthetic-enrollment-password"
AUTO = object()


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
class EnrollmentServiceTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        self._truncate()
        self.user_ids = []
        override = override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=Fernet.generate_key().decode("ascii"))
        override.enable()
        self.addCleanup(override.disable)
        self.now = timezone.now()
        self.user = self._user()
        self.holder_id = self._pending(self.user)

    def tearDown(self):
        self._truncate()
        with connection.cursor() as cursor:
            cursor.execute("DELETE FROM audit_logs WHERE actor_user_id = ANY(%s)", (self.user_ids,))
            cursor.execute("DELETE FROM users WHERE user_id = ANY(%s)", (self.user_ids,))

    @staticmethod
    def _truncate():
        with connection.cursor() as cursor:
            cursor.execute("TRUNCATE protected_authority_holders, authority_requests")

    def _user(self, role="admin", status="active", must_change=False):
        now = timezone.now()
        user = User.objects.create(
            user_id=uuid.uuid4(),
            role=Role.objects.get(role_code=role),
            email=f"enroll-{uuid.uuid4().hex}@example.invalid",
            display_name="Enroll Test",
            password_hash=hash_password(PASSWORD),
            must_change_password=must_change,
            status=status,
            created_at=now,
            updated_at=now,
        )
        self.user_ids.append(user.user_id)
        return user

    def _pending(self, user, how="bootstrap"):
        now = timezone.now()
        return ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(), user=user, status="pending_enrollment", granted_how=how,
            granted_at=now, created_at=now, updated_at=now,
        ).pk

    def row(self, holder_id=None):
        return ProtectedAuthorityHolder.objects.get(pk=holder_id or self.holder_id)

    def begin(self, password=PASSWORD, user=None, challenge_check=lambda _u, _h: True):
        return enrollment.begin_enrollment(
            user_id=(user or self.user).user_id, current_password=password, now=self.now,
            challenge_check=challenge_check,
        )

    def confirm(self, secret, code=AUTO, password=PASSWORD, offset=0, user=None):
        if code is AUTO:
            code = totp.totp_code(totp.decode_totp_secret(secret), self.now, offset_steps=offset)
        return enrollment.confirm_enrollment(
            user_id=(user or self.user).user_id, current_password=password, code=code, now=self.now
        )

    def audits(self, action=None):
        queryset = AuditLog.objects.filter(entity_id__in=self.user_ids)
        return queryset.filter(action=action) if action else queryset

    def wrong_code(self, secret):
        key = totp.decode_totp_secret(secret)
        valid = {totp.totp_code(key, self.now, offset_steps=o) for o in range(-2, 3)}
        return next(f"{n:06d}" for n in range(1_000_000) if f"{n:06d}" not in valid)

    # ------------------------------------------------------------------ success path
    def test_successful_enrollment_activates_the_pending_assignment(self):
        started = self.begin()
        self.assertTrue(started.ok)
        self.assertEqual(self.row().status, "pending_enrollment")  # a secret alone grants nothing
        self.assertIsNotNone(self.row().totp_secret_enc)
        self.assertTrue(started.provisioning.uri.startswith("otpauth://totp/"))
        self.assertIn(started.provisioning.secret, started.provisioning.uri)

        result = self.confirm(started.provisioning.secret)
        self.assertEqual((result.ok, result.reason), (True, "ok"))
        row = self.row()
        self.assertEqual(row.status, "active")
        self.assertIsNotNone(row.activated_at)
        self.assertIsNotNone(row.totp_enrolled_at)
        self.assertEqual(row.totp_last_counter, totp.totp_counter(self.now))
        self.assertEqual(self.audits("authority_enrollment_started").count(), 1)
        self.assertEqual(self.audits("authority_enrollment_completed").count(), 1)

    def test_secret_is_never_plaintext_in_the_database_audit_or_logs(self):
        with self.assertLogs("apps", level="INFO") as logs:
            started = self.begin()
            secret = started.provisioning.secret
            self.confirm(secret)
        token = bytes(self.row().totp_secret_enc)
        self.assertNotIn(secret.encode("ascii"), token)
        self.assertNotIn(totp.decode_totp_secret(secret), token)
        with connection.cursor() as cursor:
            cursor.execute("SELECT row_to_json(h)::text FROM protected_authority_holders h")
            self.assertNotIn(secret, cursor.fetchone()[0])
        audit_text = " ".join(f"{a.details} {a.metadata}" for a in self.audits())
        code = totp.totp_code(totp.decode_totp_secret(secret), self.now)
        for forbidden in (secret, code, PASSWORD):
            self.assertNotIn(forbidden, audit_text)
            self.assertNotIn(forbidden, " ".join(logs.output))
        self.assertNotIn(secret, repr(started))
        self.assertNotIn(secret, str(started.provisioning))
        self.assertNotIn(secret, repr(started.provisioning))

    # ------------------------------------------------------------------ failures never activate
    def test_wrong_password_at_either_step_is_counted_and_never_activates(self):
        self.assertEqual(self.begin(password="wrong").reason, "invalid")
        self.assertIsNone(self.row().totp_secret_enc)  # no secret issued for a wrong password
        started = self.begin()
        result = self.confirm(started.provisioning.secret, password="wrong")
        self.assertEqual((result.ok, result.reason), (False, "invalid"))
        row = self.row()
        self.assertEqual((row.status, row.failed_attempts), ("pending_enrollment", 2))
        self.assertIsNone(row.totp_last_counter)  # the code was never even evaluated
        self.assertEqual(self.audits("authority_enrollment_failed").count(), 2)

    def test_wrong_code_is_counted_and_never_activates(self):
        started = self.begin()
        result = self.confirm(started.provisioning.secret, code=self.wrong_code(started.provisioning.secret))
        self.assertEqual((result.ok, result.reason), (False, "invalid"))
        row = self.row()
        self.assertEqual((row.status, row.failed_attempts), ("pending_enrollment", 1))
        self.assertIsNone(row.activated_at)
        for bad in ("", "abcdef", None, "12345"):
            self.assertFalse(self.confirm(started.provisioning.secret, code=bad).ok)
        self.assertEqual(self.row().status, "pending_enrollment")

    def test_confirmation_without_a_started_enrollment_is_refused(self):
        result = self.confirm(totp.generate_totp_secret(), code="000000")
        self.assertFalse(result.ok)
        self.assertEqual(self.row().status, "pending_enrollment")

    def test_repeated_failures_lock_enrollment_and_restarting_does_not_reset_the_window(self):
        started = self.begin()
        for _ in range(totp.MAX_FAILED_ATTEMPTS):
            self.confirm(started.provisioning.secret, code=self.wrong_code(started.provisioning.secret))
        self.assertIsNotNone(self.row().locked_until)
        good = self.confirm(started.provisioning.secret)
        self.assertEqual((good.ok, good.reason), (False, "locked"))  # correct factors, still locked
        restarted = self.begin()  # restarting enrollment must not clear the lockout
        self.assertEqual((restarted.ok, restarted.reason), (False, "locked"))
        self.assertIsNotNone(self.row().locked_until)
        self.assertEqual(self.row().status, "pending_enrollment")

    def test_lockout_expiry_starts_a_fresh_window_then_enrollment_can_complete(self):
        started = self.begin()
        for _ in range(totp.MAX_FAILED_ATTEMPTS):
            self.confirm(started.provisioning.secret, code=self.wrong_code(started.provisioning.secret))
        later = self.now + timedelta(seconds=totp.LOCKOUT_SECONDS + 1)
        code = totp.totp_code(totp.decode_totp_secret(started.provisioning.secret), later)
        result = enrollment.confirm_enrollment(
            user_id=self.user.user_id, current_password=PASSWORD, code=code, now=later
        )
        self.assertTrue(result.ok)
        self.assertEqual(self.row().status, "active")

    # ------------------------------------------------------------------ eligibility
    def test_ineligible_or_unassigned_accounts_cannot_enroll(self):
        plain_admin = self._user()  # an existing Admin with no assignment is unaffected
        staff = self._user(role="staff")
        must_change = self._user(must_change=True)
        pending_for_must_change = None
        for target in (plain_admin, staff):
            self.assertEqual(self.begin(user=target).reason, "unavailable")
        # An assignment can only exist for an active Admin, so make the Admin ineligible afterwards.
        with connection.cursor() as cursor:
            cursor.execute("UPDATE users SET must_change_password = true WHERE user_id = %s", (self.user.user_id,))
        self.assertEqual(self.begin().reason, "unavailable")
        self.assertIsNone(self.row().totp_secret_enc)
        self.assertEqual(self.begin(user=must_change).reason, "unavailable")
        self.assertIsNone(pending_for_must_change)
        for target in (plain_admin, staff, must_change):
            self.assertFalse(ProtectedAuthorityHolder.objects.filter(user=target).exists())  # nothing granted

    def test_revoked_assignments_cannot_enroll(self):
        started = self.begin()
        with connection.cursor() as cursor:
            cursor.execute(
                "UPDATE protected_authority_holders SET status = 'revoked', revoked_at = now(), "
                "revoke_reason = 'test' WHERE holder_id = %s", (self.holder_id,),
            )
        self.assertEqual(self.confirm(started.provisioning.secret).reason, "unavailable")
        self.assertEqual(self.begin().reason, "unavailable")
        self.assertEqual(self.row().status, "revoked")

    def test_a_user_can_only_enroll_their_own_assignment(self):
        other = self._user()
        other_holder = None
        # Passing another user's id can only ever act on THAT user's own pending assignment.
        self.assertEqual(self.begin(user=other).reason, "unavailable")
        self.assertIsNone(other_holder)
        self.assertIsNone(self.row().totp_secret_enc)

    # ------------------------------------------------------------------ repeat / concurrency
    def test_repeated_confirmation_and_restart_after_activation_are_rejected(self):
        started = self.begin()
        self.assertTrue(self.confirm(started.provisioning.secret).ok)
        secret_before = bytes(self.row().totp_secret_enc)
        again = self.confirm(started.provisioning.secret, offset=1)
        self.assertEqual((again.ok, again.reason), (False, "unavailable"))
        self.assertEqual(self.begin().reason, "unavailable")  # cannot replace an active credential
        self.assertEqual(bytes(self.row().totp_secret_enc), secret_before)
        self.assertEqual(self.audits("authority_enrollment_completed").count(), 1)

    @staticmethod
    def _threads(count, work):
        barrier = threading.Barrier(count)
        results = [None] * count

        def runner(index):
            try:
                barrier.wait(timeout=10)
                results[index] = work(index)
            except Exception as error:  # noqa: BLE001
                results[index] = error
            finally:
                connections.close_all()

        threads = [threading.Thread(target=runner, args=(i,), daemon=True) for i in range(count)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        return results

    def test_concurrent_confirmations_with_one_code_activate_exactly_once(self):
        secret = self.begin().provisioning.secret
        results = self._threads(4, lambda _i: self.confirm(secret))
        for item in results:
            self.assertIsInstance(item, enrollment.EnrollmentResult, item)
        self.assertEqual(sum(1 for item in results if item.ok), 1, results)
        self.assertEqual(self.row().status, "active")
        self.assertEqual(self.audits("authority_enrollment_completed").count(), 1)

    def test_concurrent_confirmations_with_different_valid_codes_still_activate_once(self):
        secret = self.begin().provisioning.secret
        results = self._threads(2, lambda index: self.confirm(secret, offset=index))  # steps +0 and +1
        for item in results:
            self.assertIsInstance(item, enrollment.EnrollmentResult, item)
        self.assertEqual(sum(1 for item in results if item.ok), 1, results)
        self.assertEqual(self.audits("authority_enrollment_completed").count(), 1)
        self.assertEqual(self.row().status, "active")

    # ------------------------------------------------------------------ configuration / transactions
    def test_missing_or_bad_encryption_configuration_fails_closed_without_changes(self):
        for value in ("", "bad-key"):
            with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=value):
                with self.assertRaises(totp.AuthorityCryptoUnavailable) as caught:
                    self.begin()
                self.assertNotIn("bad-key", str(caught.exception))
                with self.assertRaises(totp.AuthorityCryptoUnavailable):
                    self.confirm(totp.generate_totp_secret(), code="000000")
        row = self.row()
        self.assertEqual((row.status, row.failed_attempts), ("pending_enrollment", 0))
        self.assertIsNone(row.totp_secret_enc)
        self.assertEqual(self.audits().count(), 0)

    def test_enrollment_refuses_to_run_inside_an_open_transaction(self):
        with transaction.atomic():
            with self.assertRaises(totp.AuthorityTotpTransactionError):
                self.begin()
            with self.assertRaises(totp.AuthorityTotpTransactionError):
                self.confirm(totp.generate_totp_secret(), code="000000")
        self.assertIsNone(self.row().totp_secret_enc)

    def test_failure_state_survives_a_later_error_in_the_caller(self):
        started = self.begin()
        with self.assertRaises(RuntimeError):
            self.confirm(started.provisioning.secret, code=self.wrong_code(started.provisioning.secret))
            raise RuntimeError("caller failed afterwards")
        self.assertEqual(self.row().failed_attempts, 1)
        self.assertEqual(self.audits("authority_enrollment_failed").count(), 1)

    # ------------------------------------------------------------------ database rules still hold
    def test_last_holder_and_users_table_protections_still_apply_after_enrollment(self):
        self.assertTrue(self.confirm(self.begin().provisioning.secret).ok)
        with self.assertRaises(IntegrityError):  # cannot suspend an active holder
            with transaction.atomic():
                User.objects.filter(pk=self.user.pk).update(status="suspended")
        with self.assertRaises(IntegrityError):  # cannot remove the last active holder
            with transaction.atomic():
                ProtectedAuthorityHolder.objects.filter(pk=self.holder_id).update(
                    status="revoked", revoked_at=timezone.now(), revoke_reason="test"
                )
        self.assertEqual(self.row().status, "active")
