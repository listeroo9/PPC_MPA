"""Phase 3E-2A tests for apps/identity/authority_totp.py.

Pure tests need no database. Database tests use the supported runner, which provisions the disposable
``test_`` database and installs the connection guard (apps/core/test_database_guard.py). They commit
their fixtures (verification must run outside an atomic block by design) and remove them in tearDown;
``TRUNCATE`` is used for the append-only authority table. All keys, secrets and codes are synthetic.
"""

import hashlib
import os
import threading
import unittest
import uuid
from datetime import datetime, timedelta, timezone as dt_timezone

from cryptography.fernet import Fernet
from django.db import connection, connections, transaction
from django.test import SimpleTestCase, override_settings
from django.utils import timezone

from apps.domain.models import ProtectedAuthorityHolder, Role, User

from . import authority_totp as totp

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
T0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=dt_timezone.utc)


def new_key():
    return Fernet.generate_key().decode("ascii")


class Rfc6238VectorTests(SimpleTestCase):
    """RFC 6238 Appendix B reference values (8 digits)."""

    SHA1 = b"12345678901234567890"
    SHA256 = b"12345678901234567890123456789012"
    SHA512 = b"1234567890123456789012345678901234567890123456789012345678901234"
    VECTORS = (
        (59, "94287082", "46119246", "90693936"),
        (1111111109, "07081804", "68084774", "25091201"),
        (1111111111, "14050471", "67062674", "99943326"),
        (1234567890, "89005924", "91819424", "93441116"),
        (2000000000, "69279037", "90698825", "38618901"),
        (20000000000, "65353130", "77737706", "47863826"),
    )

    def test_reference_vectors_for_all_three_hashes(self):
        for seconds, sha1, sha256, sha512 in self.VECTORS:
            moment = datetime.fromtimestamp(seconds, tz=dt_timezone.utc)
            self.assertEqual(totp.totp_code(self.SHA1, moment, digits=8), sha1)
            self.assertEqual(totp.totp_code(self.SHA256, moment, digits=8, digestmod=hashlib.sha256), sha256)
            self.assertEqual(totp.totp_code(self.SHA512, moment, digits=8, digestmod=hashlib.sha512), sha512)

    def test_six_digit_codes_are_the_truncation_of_the_reference_values(self):
        moment = datetime.fromtimestamp(59, tz=dt_timezone.utc)
        self.assertEqual(totp.totp_code(self.SHA1, moment), "287082")


class TotpMatchingTests(SimpleTestCase):
    def setUp(self):
        self.secret = totp.decode_totp_secret(totp.generate_totp_secret())

    def code(self, offset=0, now=T0):
        return totp.totp_code(self.secret, now, offset_steps=offset)

    def test_current_and_drifted_codes_are_accepted_within_one_step(self):
        current = totp.totp_counter(T0)
        self.assertEqual(totp.match_totp(self.code(0), self.secret, T0), current)
        self.assertEqual(totp.match_totp(self.code(-1), self.secret, T0), current - 1)
        self.assertEqual(totp.match_totp(self.code(1), self.secret, T0), current + 1)

    def test_codes_outside_the_drift_limit_and_expired_codes_are_rejected(self):
        self.assertIsNone(totp.match_totp(self.code(-2), self.secret, T0))
        self.assertIsNone(totp.match_totp(self.code(2), self.secret, T0))
        stale = self.code(0)
        self.assertIsNone(totp.match_totp(stale, self.secret, T0 + timedelta(seconds=150)))

    def test_wrong_and_malformed_codes_never_match(self):
        valid = {self.code(offset) for offset in (-1, 0, 1)}
        wrong = next(f"{n:06d}" for n in range(1_000_000) if f"{n:06d}" not in valid)
        for bad in (wrong, "", "12345", "1234567", "12345a", " ", "１２３４５６", None, 123456, b"123456"):
            self.assertIsNone(totp.match_totp(bad, self.secret, T0), repr(bad))

    def test_surrounding_whitespace_is_tolerated_but_not_inner_content(self):
        self.assertIsNotNone(totp.match_totp(f" {self.code()} ", self.secret, T0))
        self.assertIsNone(totp.match_totp(self.code()[:3] + " " + self.code()[3:], self.secret, T0))

    def test_input_validation_is_bounded(self):
        with self.assertRaises(totp.AuthorityTotpError):
            totp.match_totp("000000", self.secret, T0, window=3)
        with self.assertRaises(totp.AuthorityTotpError):
            totp.match_totp("000000", self.secret, T0, window=-1)
        with self.assertRaises(totp.AuthorityTotpError):
            totp.totp_counter(datetime(2026, 1, 1))  # naive
        for bad_counter in (-1, 2**64, 1.5, "1"):
            with self.assertRaises(totp.AuthorityTotpError):
                totp.hotp(self.secret, bad_counter)
        for bad_secret in (b"", "text", None, b"x" * 15, b"x" * 65):
            with self.assertRaises(totp.AuthorityTotpError):
                totp.encrypt_totp_secret(uuid.uuid4(), bad_secret)
        for bad_b32 in ("", "short", "!" * 32, None, "A" * 200):
            with self.assertRaises(totp.AuthorityTotpError):
                totp.decode_totp_secret(bad_b32)

    def test_generated_secrets_are_random_160_bit_values(self):
        values = {totp.generate_totp_secret() for _ in range(50)}
        self.assertEqual(len(values), 50)
        for value in values:
            self.assertEqual(len(totp.decode_totp_secret(value)), 20)

    def test_provisioning_uri_has_standard_parameters(self):
        value = totp.generate_totp_secret()
        uri = totp.build_otpauth_uri(value, "holder@example.invalid", "PPC MPA")
        self.assertTrue(uri.startswith("otpauth://totp/PPC%20MPA:holder%40example.invalid?"))
        for part in (f"secret={value}", "algorithm=SHA1", "digits=6", "period=30"):
            self.assertIn(part, uri)


class EncryptionTests(SimpleTestCase):
    def setUp(self):
        self.key = new_key()
        override = override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=self.key)
        override.enable()
        self.addCleanup(override.disable)
        self.holder = uuid.uuid4()
        self.secret = totp.decode_totp_secret(totp.generate_totp_secret())

    def test_round_trip_and_the_token_hides_the_secret(self):
        token = totp.encrypt_totp_secret(self.holder, self.secret)
        self.assertNotIn(self.secret, token)
        self.assertNotEqual(token, totp.encrypt_totp_secret(self.holder, self.secret))  # random IV
        self.assertEqual(totp.decrypt_totp_secret(self.holder, token), self.secret)
        self.assertEqual(totp.decrypt_totp_secret(str(self.holder), bytes(token)), self.secret)

    def test_missing_or_malformed_keys_fail_closed_without_echoing_the_value(self):
        for value in ("", "   ", ",", "not-a-fernet-key", f"{new_key()},broken", "é" * 44):
            with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=value):
                self.assertFalse(totp.encryption_is_configured(), value)
                with self.assertRaises(totp.AuthorityCryptoUnavailable) as caught:
                    totp.encrypt_totp_secret(self.holder, self.secret)
                self.assertNotIn("broken", str(caught.exception))
                self.assertNotIn("not-a-fernet-key", str(caught.exception))
                with self.assertRaises(totp.AuthorityCryptoUnavailable):
                    totp.decrypt_totp_secret(self.holder, b"anything")
        with override_settings():
            from django.conf import settings
            del settings.AUTHORITY_TOTP_ENCRYPTION_KEY
            self.assertFalse(totp.encryption_is_configured())

    def test_tampered_foreign_and_wrong_key_tokens_are_rejected(self):
        token = totp.encrypt_totp_secret(self.holder, self.secret)
        tampered = token[:-4] + (b"AAAA" if token[-4:] != b"AAAA" else b"BBBB")
        for bad in (tampered, b"", b"garbage", token[:20]):
            with self.assertRaises(totp.AuthoritySecretError):
                totp.decrypt_totp_secret(self.holder, bad)
        with self.assertRaises(totp.AuthoritySecretError):  # bound to the holder
            totp.decrypt_totp_secret(uuid.uuid4(), token)
        with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=new_key()):  # different key
            with self.assertRaises(totp.AuthoritySecretError):
                totp.decrypt_totp_secret(self.holder, token)

    def test_key_rotation_new_key_first_old_key_still_decrypts(self):
        token = totp.encrypt_totp_secret(self.holder, self.secret)
        rotated = f"{new_key()},{self.key}"
        with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=rotated):
            self.assertEqual(totp.decrypt_totp_secret(self.holder, token), self.secret)
            newer = totp.encrypt_totp_secret(self.holder, self.secret)
        with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=self.key):
            with self.assertRaises(totp.AuthoritySecretError):
                totp.decrypt_totp_secret(self.holder, newer)  # encrypted under the new key only


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
class HolderVerificationTests(SimpleTestCase):
    # Declares the database so the runner provisions test_<name> (see apps/core/test_runner.py).
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        self._truncate()
        override = override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=new_key())
        override.enable()
        self.addCleanup(override.disable)
        now = timezone.now()
        self.user = User.objects.create(
            user_id=uuid.uuid4(),
            role=Role.objects.get(role_code="admin"),
            email=f"totp-{uuid.uuid4().hex}@example.invalid",
            display_name="TOTP Test",
            status="active",
            created_at=now,
            updated_at=now,
        )
        holder = ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(),
            user=self.user,
            status="pending_enrollment",
            granted_how="bootstrap",
            granted_at=now,
            created_at=now,
            updated_at=now,
        )
        self.holder_id = holder.pk
        self.secret_b32 = totp.generate_totp_secret()
        self.secret = totp.decode_totp_secret(self.secret_b32)
        totp.store_totp_secret(self.holder_id, self.secret_b32)
        with connection.cursor() as cursor:  # activation flow is a later phase; do it directly
            cursor.execute(
                "UPDATE protected_authority_holders SET status = 'active', activated_at = now(), "
                "totp_enrolled_at = now() WHERE holder_id = %s",
                (self.holder_id,),
            )

    def tearDown(self):
        self._truncate()
        with connection.cursor() as cursor:
            cursor.execute("DELETE FROM users WHERE user_id = %s", (self.user.user_id,))

    @staticmethod
    def _truncate():
        with connection.cursor() as cursor:
            cursor.execute("TRUNCATE protected_authority_holders, authority_requests")

    def row(self):
        return ProtectedAuthorityHolder.objects.get(pk=self.holder_id)

    def code(self, offset=0, now=T0):
        return totp.totp_code(self.secret, now, offset_steps=offset)

    def wrong_code(self, now=T0):
        valid = {self.code(offset, now) for offset in (-2, -1, 0, 1, 2)}
        return next(f"{n:06d}" for n in range(1_000_000) if f"{n:06d}" not in valid)

    # -------------------------------------------------------------------- storage
    def test_secret_is_stored_only_as_a_fernet_token(self):
        row = self.row()
        token = bytes(row.totp_secret_enc)
        self.assertNotIn(self.secret, token)
        self.assertNotIn(self.secret_b32.encode("ascii"), token)
        self.assertEqual(totp.decrypt_totp_secret(self.holder_id, token), self.secret)
        with connection.cursor() as cursor:
            cursor.execute("SELECT row_to_json(h)::text FROM protected_authority_holders h")
            dump = cursor.fetchone()[0]
        self.assertNotIn(self.secret_b32, dump)
        self.assertNotIn(self.secret.hex(), dump)

    def test_register_failed_attempt_counts_in_the_same_window(self):
        for _ in range(totp.MAX_FAILED_ATTEMPTS):
            totp.register_failed_attempt(self.holder_id, now=T0)
        self.assertEqual(self.row().failed_attempts, totp.MAX_FAILED_ATTEMPTS)
        self.assertEqual(totp.register_failed_attempt(self.holder_id, now=T0).reason, "locked")
        self.assertEqual(self.row().failed_attempts, totp.MAX_FAILED_ATTEMPTS)
        later = T0 + timedelta(seconds=totp.LOCKOUT_SECONDS + 1)
        self.assertEqual(totp.register_failed_attempt(self.holder_id, now=later).reason, "invalid")
        self.assertEqual(self.row().failed_attempts, 1)

    def test_a_secret_cannot_be_replaced_on_an_active_assignment(self):
        with self.assertRaises(totp.AuthorityTotpError):
            totp.store_totp_secret(self.holder_id, totp.generate_totp_secret())

    # -------------------------------------------------------------------- verification
    def test_valid_code_succeeds_and_advances_the_counter(self):
        result = totp.verify_holder_totp(self.holder_id, self.code(), now=T0)
        self.assertTrue(result.ok)
        self.assertEqual(self.row().totp_last_counter, totp.totp_counter(T0))
        self.assertEqual(self.row().failed_attempts, 0)

    def test_invalid_codes_fail_and_are_counted(self):
        result = totp.verify_holder_totp(self.holder_id, self.wrong_code(), now=T0)
        self.assertEqual((result.ok, result.reason), (False, "invalid"))
        self.assertEqual(self.row().failed_attempts, 1)
        self.assertIsNone(self.row().totp_last_counter)

    def test_drift_is_accepted_to_one_step_and_refused_beyond(self):
        self.assertTrue(totp.verify_holder_totp(self.holder_id, self.code(-1), now=T0).ok)
        self.assertFalse(totp.verify_holder_totp(self.holder_id, self.code(2), now=T0).ok)

    def test_replay_of_a_used_code_and_of_older_steps_is_rejected(self):
        code = self.code()
        self.assertTrue(totp.verify_holder_totp(self.holder_id, code, now=T0).ok)
        replay = totp.verify_holder_totp(self.holder_id, code, now=T0)
        self.assertEqual((replay.ok, replay.reason), (False, "replayed"))
        self.assertFalse(totp.verify_holder_totp(self.holder_id, self.code(-1), now=T0).ok)  # older step
        self.assertTrue(totp.verify_holder_totp(self.holder_id, self.code(1), now=T0).ok)  # newer step
        self.assertGreaterEqual(self.row().failed_attempts, 0)

    def test_lockout_after_repeated_failures_blocks_even_the_correct_code_until_expiry(self):
        for _ in range(totp.MAX_FAILED_ATTEMPTS):
            totp.verify_holder_totp(self.holder_id, self.wrong_code(), now=T0)
        row = self.row()
        self.assertEqual(row.failed_attempts, totp.MAX_FAILED_ATTEMPTS)
        self.assertEqual(row.locked_until, T0 + timedelta(seconds=totp.LOCKOUT_SECONDS))
        locked = totp.verify_holder_totp(self.holder_id, self.code(), now=T0 + timedelta(seconds=60))
        self.assertEqual((locked.ok, locked.reason), (False, "locked"))
        self.assertEqual(self.row().failed_attempts, totp.MAX_FAILED_ATTEMPTS)  # locked checks do not count
        self.assertIsNone(self.row().totp_last_counter)

        later = T0 + timedelta(seconds=totp.LOCKOUT_SECONDS + 1)
        recovered = totp.verify_holder_totp(self.holder_id, self.code(now=later), now=later)
        self.assertTrue(recovered.ok)
        self.assertEqual(self.row().failed_attempts, 0)
        self.assertIsNone(self.row().locked_until)

    def test_a_failure_after_a_lockout_expires_starts_a_fresh_window(self):
        self.assertTrue(totp.verify_holder_totp(self.holder_id, self.code(), now=T0).ok)  # sets the counter
        counter = self.row().totp_last_counter
        for _ in range(totp.MAX_FAILED_ATTEMPTS):
            totp.verify_holder_totp(self.holder_id, self.wrong_code(), now=T0)
        later = T0 + timedelta(seconds=totp.LOCKOUT_SECONDS + 1)
        first = totp.verify_holder_totp(self.holder_id, self.wrong_code(later), now=later)
        self.assertEqual((first.ok, first.reason), (False, "invalid"))  # not "locked"
        row = self.row()
        self.assertEqual(row.failed_attempts, 1)  # a new window, counted from one
        self.assertIsNone(row.locked_until)
        self.assertEqual(row.totp_last_counter, counter)  # replay state is independent of the lockout
        for _ in range(totp.MAX_FAILED_ATTEMPTS - 2):
            self.assertIsNone(totp.verify_holder_totp(self.holder_id, self.wrong_code(later), now=later).locked_until)
        fifth = totp.verify_holder_totp(self.holder_id, self.wrong_code(later), now=later)
        self.assertEqual(fifth.locked_until, later + timedelta(seconds=totp.LOCKOUT_SECONDS))  # locks again at 5

    def test_unavailable_assignments_return_a_generic_result(self):
        self.assertEqual(totp.verify_holder_totp(uuid.uuid4(), "000000", now=T0).reason, "unavailable")
        self.assertEqual(
            totp.verify_holder_totp(self.holder_id, self.code(), now=T0, statuses=("pending_enrollment",)).reason,
            "unavailable",
        )

    # -------------------------------------------------------------------- failure safety
    def test_missing_or_bad_configuration_fails_closed_and_changes_nothing(self):
        before = self.row().failed_attempts
        for value in ("", "bad-key", new_key()):  # unset, malformed, and a key that cannot decrypt
            with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=value):
                with self.assertRaises(totp.AuthorityTotpError) as caught:
                    totp.verify_holder_totp(self.holder_id, self.code(), now=T0)
                self.assertNotIn(self.secret_b32, str(caught.exception))
                self.assertNotIn(self.code(), str(caught.exception))
        self.assertEqual(self.row().failed_attempts, before)
        self.assertIsNone(self.row().totp_last_counter)

    def test_verification_refuses_to_run_inside_an_open_transaction(self):
        with transaction.atomic():
            with self.assertRaises(totp.AuthorityTotpTransactionError):
                totp.verify_holder_totp(self.holder_id, self.code(), now=T0)
        self.assertIsNone(self.row().totp_last_counter)
        self.assertEqual(self.row().failed_attempts, 0)

    def test_failed_attempts_survive_a_later_error_in_the_caller(self):
        """Rollback behaviour: verification commits its own state, so a caller that raises afterwards
        cannot undo a recorded failure or a consumed code."""
        with self.assertRaises(RuntimeError):
            totp.verify_holder_totp(self.holder_id, self.wrong_code(), now=T0)
            raise RuntimeError("the privileged operation failed")
        self.assertEqual(self.row().failed_attempts, 1)
        with self.assertRaises(RuntimeError):
            self.assertTrue(totp.verify_holder_totp(self.holder_id, self.code(), now=T0).ok)
            raise RuntimeError("the privileged operation failed")
        self.assertEqual(self.row().totp_last_counter, totp.totp_counter(T0))  # still consumed
        self.assertFalse(totp.verify_holder_totp(self.holder_id, self.code(), now=T0).ok)

    def test_results_and_logs_never_contain_the_secret_or_code(self):
        code = self.code()
        with self.assertLogs("apps", level="INFO") as logs:
            result = totp.verify_holder_totp(self.holder_id, code, now=T0)
            totp.verify_holder_totp(self.holder_id, code, now=T0)
        combined = " ".join(logs.output) + repr(result)
        for forbidden in (code, self.secret_b32, self.secret.hex()):
            self.assertNotIn(forbidden, combined)

    # -------------------------------------------------------------------- concurrency
    @staticmethod
    def _run_in_threads(count, work):
        barrier = threading.Barrier(count)
        results = [None] * count

        def runner(index):
            try:
                barrier.wait(timeout=10)
                results[index] = work(index)
            except Exception as error:  # noqa: BLE001 - surfaced to the assertions
                results[index] = error
            finally:
                connections.close_all()  # each thread has its own connection

        threads = [threading.Thread(target=runner, args=(index,), daemon=True) for index in range(count)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        return results

    def test_the_same_code_used_simultaneously_succeeds_exactly_once(self):
        for round_number in range(5):
            moment = T0 + timedelta(seconds=300 * (round_number + 1))
            code = self.code(now=moment)
            results = self._run_in_threads(
                4, lambda _i: totp.verify_holder_totp(self.holder_id, code, now=moment)
            )
            for item in results:
                self.assertIsInstance(item, totp.TotpResult, item)
            self.assertEqual(sum(1 for item in results if item.ok), 1, results)
            self.assertEqual({item.reason for item in results if not item.ok}, {"replayed"})
            ProtectedAuthorityHolder.objects.filter(pk=self.holder_id).update(failed_attempts=0, locked_until=None)

    def test_parallel_wrong_guesses_are_all_counted_and_trigger_the_lockout(self):
        wrong = self.wrong_code()
        results = self._run_in_threads(
            totp.MAX_FAILED_ATTEMPTS,
            lambda _i: totp.verify_holder_totp(self.holder_id, wrong, now=T0),
        )
        for item in results:
            self.assertIsInstance(item, totp.TotpResult, item)
        self.assertEqual(self.row().failed_attempts, totp.MAX_FAILED_ATTEMPTS)  # no lost updates
        self.assertIsNotNone(self.row().locked_until)
        self.assertEqual(totp.verify_holder_totp(self.holder_id, self.code(), now=T0).reason, "locked")
