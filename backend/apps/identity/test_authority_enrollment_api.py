"""Phase 3E-4B tests: authenticated Protected Authority enrollment API and the bootstrap deadline.

Real requests with real JWTs, a real challenge table and the locmem mail backend; isolated test_ database only.
Fixtures are committed and removed in tearDown. All passwords, keys and codes are synthetic.
"""

import os
import re
import threading
import time
import unittest
import uuid
from datetime import timedelta

from cryptography.fernet import Fernet
from django.conf import settings
from django.core import mail
from django.db import connection, connections
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import AuditLog, ProtectedAuthorityHolder, Role, User

from . import authority_authorization as authz
from . import authority_bootstrap as bootstrap
from . import authority_totp as totp
from .models import LoginMfaChallenge, RefreshTokenSession, UserEmailVerification
from .passwords import hash_password
from .services import issue_login_tokens

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
PASSWORD = "synthetic-enrollment-api-password"


def _rates(**overrides):
    base = {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]}
    base.update({"authority_enrollment_challenge": "1000/hour", "authority_enrollment": "1000/hour"})
    base.update(overrides)
    return {**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": base}


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
@override_settings(REST_FRAMEWORK=_rates(), MFA_RESEND_COOLDOWN_SECONDS=0)
class EnrollmentApiTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        self._cleanup()
        override = override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=Fernet.generate_key().decode("ascii"))
        override.enable()
        self.addCleanup(override.disable)
        self.nominee = self.user("nominee", "admin")
        self.other_admin = self.user("otheradmin", "admin")
        self.staff = self.user("staff", "staff")
        self.nominee_tokens = issue_login_tokens(self.nominee)

    def tearDown(self):
        self._cleanup()

    @staticmethod
    def _cleanup():
        with connection.cursor() as cursor:
            cursor.execute("TRUNCATE protected_authority_holders, authority_requests")
            cursor.execute("SELECT user_id FROM users WHERE email LIKE 'enr-%@example.invalid'")
            ids = [row[0] for row in cursor.fetchall()]
            if ids:
                cursor.execute("DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR entity_id = ANY(%s)", (ids, ids))
                cursor.execute("DELETE FROM identity_login_mfa_challenges WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM identity_refresh_token_sessions WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM identity_user_email_verifications WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM notifications WHERE recipient_user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM users WHERE user_id = ANY(%s)", (ids,))

    # ------------------------------------------------------------------ helpers
    def user(self, name, role, status="active"):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code=role),
            email=f"enr-{name}-{uuid.uuid4().hex[:8]}@example.invalid", display_name=name.title(),
            password_hash=hash_password(PASSWORD), status=status, created_at=now, updated_at=now,
        )

    def pending(self, user=None, age=timedelta(0), how="bootstrap"):
        when = timezone.now() - age
        return ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(), user=user or self.nominee, status="pending_enrollment", granted_how=how,
            granted_at=when, created_at=when, updated_at=when,
        )

    def api(self, tokens=None):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {(tokens or self.nominee_tokens)['access']}")
        return client

    def url(self, name):
        return reverse(f"authority-enrollment-{name}")

    def holder(self):
        return ProtectedAuthorityHolder.objects.get(user=self.nominee)

    def last_email_code(self):
        self.assertTrue(mail.outbox, "no email was sent")
        match = re.search(r"enrollment code is: (\d{6})", mail.outbox[-1].body)
        self.assertIsNotNone(match)
        return match.group(1)

    def request_challenge(self, tokens=None, password=PASSWORD):
        return self.api(tokens).post(self.url("challenge"), {"current_password": password}, format="json")

    def begin(self, challenge_id, code, tokens=None, password=PASSWORD):
        return self.api(tokens).post(
            self.url("begin"), {"current_password": password, "challenge_id": str(challenge_id), "email_code": code}, format="json"
        )

    def confirm(self, secret, tokens=None, password=PASSWORD, code=None, offset=0):
        if code is None:
            code = totp.totp_code(totp.decode_totp_secret(secret), timezone.now(), offset_steps=offset)
        return self.api(tokens).post(self.url("confirm"), {"current_password": password, "authenticator_code": code}, format="json")

    def begun(self, tokens=None):
        """challenge + begin through the API; returns (challenge_id, email_code, begin_response)."""
        issued = self.request_challenge(tokens)
        self.assertEqual(issued.status_code, 200, issued.content)
        cid, code = issued.json()["challengeId"], self.last_email_code()
        return cid, code, self.begin(cid, code, tokens)

    def audits(self, action=None):
        queryset = AuditLog.objects.filter(module="Identity")
        return queryset.filter(action=action) if action else queryset

    def wrong_totp(self, secret):
        key = totp.decode_totp_secret(secret)
        valid = {totp.totp_code(key, timezone.now(), offset_steps=o) for o in range(-2, 3)}
        return next(f"{n:06d}" for n in range(1_000_000) if f"{n:06d}" not in valid)

    def assert_sensitive_headers(self, response):
        cache = response["Cache-Control"].lower()
        for token in ("no-store", "no-cache", "private"):
            self.assertIn(token, cache)
        self.assertEqual(response["Pragma"], "no-cache")
        self.assertEqual(response["Expires"], "0")
        self.assertNotIn("Location", response)

    # ------------------------------------------------------------------ the full flow
    def test_valid_enrollment_through_the_api_activates_the_assignment(self):
        self.pending()
        status = self.api().get(self.url("status") if False else reverse("authority-enrollment-status"))
        self.assertEqual(status.json()["pending"], True)
        self.assertIsNotNone(status.json()["deadline"])
        self.assert_sensitive_headers(status)

        with self.assertLogs("apps", level="INFO") as logs:
            issued = self.request_challenge()
            self.assertEqual(issued.status_code, 200, issued.content)
            self.assert_sensitive_headers(issued)
            self.assertEqual(set(issued.json()), {"challengeId", "expiresAt", "resendAvailableAt"})
            email_code = self.last_email_code()
            begun = self.begin(issued.json()["challengeId"], email_code)
            self.assertEqual(begun.status_code, 200, begun.content)
            self.assert_sensitive_headers(begun)
            secret = begun.json()["secret"]
            self.assertTrue(begun.json()["otpauthUri"].startswith("otpauth://totp/"))
            self.assertEqual(self.holder().status, "pending_enrollment")  # provisioning alone grants nothing
            self.assertFalse(ProtectedAuthorityHolder.objects.filter(status="active").exists())
            done = self.confirm(secret)
            self.assertEqual(done.status_code, 200, done.content)
            self.assertEqual(done.json(), {"active": True})
            self.assert_sensitive_headers(done)
        self.assertEqual(self.holder().status, "active")
        self.assertEqual(self.api().get(reverse("authority-enrollment-status")).json(), {"pending": False})

        totp_code = totp.totp_code(totp.decode_totp_secret(secret), timezone.now())
        audit_text = " ".join(f"{a.details} {a.metadata}" for a in AuditLog.objects.all())
        for forbidden in (secret, email_code, totp_code, PASSWORD):
            self.assertNotIn(forbidden, audit_text)
            self.assertNotIn(forbidden, " ".join(logs.output))
        for action in ("authority_enrollment_challenge_issued", "authority_enrollment_started", "authority_enrollment_completed"):
            self.assertEqual(self.audits(action).count(), 1, action)
        token = bytes(self.holder().totp_secret_enc)
        self.assertNotIn(secret.encode("ascii"), token)  # never plaintext at rest

    # ------------------------------------------------------------------ who can enroll
    def test_only_the_signed_in_nominee_can_enroll_and_no_request_can_name_another_user(self):
        self.pending()
        before = self.holder()
        other_tokens = issue_login_tokens(self.other_admin)
        self.assertEqual(self.api(other_tokens).get(reverse("authority-enrollment-status")).json(), {"pending": False})
        self.assertEqual(self.request_challenge(other_tokens).status_code, 400)
        self.assertEqual(len(mail.outbox), 0)
        self.assertEqual(self.begin(uuid.uuid4(), "123456", other_tokens).status_code, 400)
        self.assertEqual(self.confirm(totp.generate_totp_secret(), other_tokens, code="123456").status_code, 400)
        staff_tokens = issue_login_tokens(self.staff)
        for method, name in (("get", "status"), ("post", "challenge"), ("post", "begin"), ("post", "confirm")):
            response = getattr(self.api(staff_tokens), method)(self.url(name), {}, format="json") if method == "post" else self.api(staff_tokens).get(self.url(name))
            self.assertEqual(response.status_code, 403, (name, response.content))
        self.assertEqual(APIClient().post(self.url("challenge"), {"current_password": PASSWORD}, format="json").status_code, 401)
        # No field can redirect enrollment to another account.
        for payload in ({"current_password": PASSWORD, "user_id": str(self.nominee.user_id)}, {"current_password": PASSWORD, "user": "x"}):
            self.assertEqual(self.api(other_tokens).post(self.url("challenge"), payload, format="json").status_code, 400)
        after = self.holder()
        self.assertEqual((after.status, after.failed_attempts, after.totp_secret_enc), (before.status, before.failed_attempts, None))

    # ------------------------------------------------------------------ credentials
    def test_missing_wrong_password_email_code_and_authenticator_code_are_refused(self):
        self.pending()
        self.assertEqual(self.request_challenge(password="wrong").status_code, 400)
        self.assertEqual(len(mail.outbox), 0)  # no email for a wrong password
        for body in ({}, {"current_password": PASSWORD, "challenge_id": "not-a-uuid", "email_code": "123456"}):
            self.assertEqual(self.api().post(self.url("begin"), body, format="json").status_code, 400)

        issued = self.request_challenge()
        cid, code = issued.json()["challengeId"], self.last_email_code()
        self.assertEqual(self.begin(cid, code, password="wrong").status_code, 400)
        wrong_code = "000000" if code != "000000" else "111111"
        self.assertEqual(self.begin(cid, wrong_code).status_code, 400)
        self.assertIsNone(self.holder().totp_secret_enc)  # nothing was issued
        ok = self.begin(cid, code)  # a wrong password did not burn the email code
        self.assertEqual(ok.status_code, 200, ok.content)
        secret = ok.json()["secret"]
        self.assertEqual(self.confirm(secret, password="wrong").status_code, 400)
        self.assertEqual(self.confirm(secret, code=self.wrong_totp(secret)).status_code, 400)
        for bad in ("", "abc", "12345"):
            # Refused either as a bad code (400) or, once the shared failure window is full, as locked (429).
            self.assertIn(self.confirm(secret, code=bad).status_code, (400, 429))
        holder = self.holder()
        self.assertEqual(holder.status, "pending_enrollment")  # failed confirmation never activates
        self.assertGreaterEqual(holder.failed_attempts, 4)

    def test_expired_reused_and_wrong_session_email_codes_cannot_authorize_enrollment(self):
        self.pending()
        issued = self.request_challenge()
        cid, code = issued.json()["challengeId"], self.last_email_code()
        # Another session of the SAME account cannot use it.
        second_session = issue_login_tokens(self.nominee)
        self.assertEqual(self.begin(cid, code, tokens=second_session).status_code, 400)
        # Expired.
        LoginMfaChallenge.objects.filter(pk=cid).update(expires_at=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.begin(cid, code).status_code, 400)
        self.assertIsNone(self.holder().totp_secret_enc)
        # Reused: one successful begin consumes the code.
        fresh = self.request_challenge()
        cid2, code2 = fresh.json()["challengeId"], self.last_email_code()
        self.assertEqual(self.begin(cid2, code2).status_code, 200)
        self.assertEqual(self.begin(cid2, code2).status_code, 400)
        # Requesting a new code invalidates the earlier one.
        a = self.request_challenge(); code_a = self.last_email_code()
        b = self.request_challenge(); code_b = self.last_email_code()
        self.assertEqual(self.begin(a.json()["challengeId"], code_a).status_code, 400)
        self.assertEqual(self.begin(b.json()["challengeId"], code_b).status_code, 200)

    def test_the_email_code_is_limited_to_a_few_attempts(self):
        self.pending()
        issued = self.request_challenge()
        cid, code = issued.json()["challengeId"], self.last_email_code()
        wrong = "000000" if code != "000000" else "111111"
        for _ in range(settings.MFA_MAX_ATTEMPTS):
            self.begin(cid, wrong)
        # Even the right code is now refused (the challenge is spent, and the account window is full).
        self.assertIn(self.begin(cid, code).status_code, (400, 429))
        self.assertIsNone(self.holder().totp_secret_enc)
        self.assertTrue(LoginMfaChallenge.objects.get(pk=cid).invalidated_at is not None)

    def test_login_codes_and_enrollment_codes_are_not_interchangeable(self):
        self.pending()
        issued = self.request_challenge()
        cid, enrollment_code = issued.json()["challengeId"], self.last_email_code()
        # An enrollment code cannot complete a login...
        login_attempt = APIClient().post(reverse("auth-login-verify"), {"challenge_id": cid, "otp": enrollment_code}, format="json")
        self.assertEqual(login_attempt.status_code, 401)
        self.assertNotIn("access", login_attempt.json())
        self.assertIsNone(LoginMfaChallenge.objects.get(pk=cid).consumed_at)  # and was not consumed by it
        # ...and a login code cannot start enrollment.
        login_challenge = LoginMfaChallenge.objects.create(
            user_id=self.nominee.user_id, purpose="login_mfa", otp_hash=hash_password("654321"),
            expires_at=timezone.now() + timedelta(minutes=5),
        )
        self.assertEqual(self.begin(login_challenge.challenge_id, "654321").status_code, 400)
        self.assertIsNone(LoginMfaChallenge.objects.get(pk=login_challenge.pk).consumed_at)
        self.assertIsNone(self.holder().totp_secret_enc)

    def test_existing_login_mfa_is_unaffected_by_enrollment_codes(self):
        self.pending()
        UserEmailVerification.objects.update_or_create(
            user_id=self.nominee.user_id,
            defaults={"email_verified": True, "verified_email": self.nominee.email, "email_verified_at": timezone.now()},
        )
        self.request_challenge()  # an outstanding enrollment code exists
        from unittest.mock import patch

        with patch("apps.identity.services._generate_otp_code", return_value="246810"):
            started = APIClient().post(reverse("auth-login"), {"email": self.nominee.email, "password": PASSWORD}, format="json")
        self.assertEqual(started.status_code, 200, started.content)
        self.assertEqual(started.json()["purpose"], "login_mfa")
        done = APIClient().post(reverse("auth-login-verify"), {"challenge_id": started.json()["challenge_id"], "otp": "246810"}, format="json")
        self.assertEqual(done.status_code, 200, done.content)
        self.assertIn("access", done.json())

    # ------------------------------------------------------------------ deadline
    def test_an_expired_bootstrap_cannot_start_or_finish_enrollment_and_is_not_revoked(self):
        holder = self.pending(age=bootstrap.BOOTSTRAP_PENDING_VALIDITY + timedelta(seconds=1))
        self.assertEqual(self.api().get(reverse("authority-enrollment-status")).json(), {"pending": False})
        self.assertEqual(self.request_challenge().status_code, 400)
        self.assertEqual(self.begin(uuid.uuid4(), "123456").status_code, 400)
        self.assertEqual(self.confirm(totp.generate_totp_secret(), code="123456").status_code, 400)
        self.assertEqual(len(mail.outbox), 0)
        row = ProtectedAuthorityHolder.objects.get(pk=holder.pk)
        self.assertEqual(row.status, "pending_enrollment")  # observing expiry never revokes or deletes
        self.assertEqual(ProtectedAuthorityHolder.objects.count(), 1)
        # The existing replacement rule still applies to it.
        replaced = bootstrap.bootstrap_pending_authority(user_id=self.other_admin.user_id)
        self.assertEqual(replaced.replaced_holder_id, holder.pk)
        self.assertEqual(ProtectedAuthorityHolder.objects.get(pk=holder.pk).status, "revoked")

    def test_a_bootstrap_that_expires_between_begin_and_confirm_never_activates(self):
        holder = self.pending(age=bootstrap.BOOTSTRAP_PENDING_VALIDITY - timedelta(seconds=4))
        _cid, _code, begun = self.begun()
        self.assertEqual(begun.status_code, 200, begun.content)
        secret = begun.json()["secret"]
        time.sleep(5)  # the deadline passes while the authenticator is being set up
        late = self.confirm(secret)
        self.assertEqual(late.status_code, 400)
        row = ProtectedAuthorityHolder.objects.get(pk=holder.pk)
        self.assertEqual(row.status, "pending_enrollment")
        self.assertIsNone(row.activated_at)
        self.assertFalse(ProtectedAuthorityHolder.objects.filter(status="active").exists())
        self.assertEqual(self.audits("authority_enrollment_completed").count(), 0)

    # ------------------------------------------------------------------ authority before enrollment
    def test_a_pending_holder_cannot_exercise_authority_even_with_a_valid_authenticator_code(self):
        self.pending()
        _cid, _code, begun = self.begun()
        secret = begun.json()["secret"]
        code = totp.totp_code(totp.decode_totp_secret(secret), timezone.now())
        with self.assertRaises(authz.ProtectedOperationDenied) as caught:
            authz.authorize_protected_operation(
                actor=self.nominee, operation=authz.OPERATION_UPDATE, target_id=self.other_admin.pk,
                scope=("status:suspended",), current_password=PASSWORD, code=code,
            )
        self.assertEqual(caught.exception.reason, "no_active_authority")
        response = self.api().patch(
            reverse("managed-user-detail", kwargs={"user_id": self.other_admin.user_id}),
            {"status": "suspended", "authority_password": PASSWORD, "authority_code": code}, format="json",
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(User.objects.get(pk=self.other_admin.pk).status, "active")

    # ------------------------------------------------------------------ concurrency
    def test_concurrent_confirmations_activate_exactly_once(self):
        self.pending()
        _cid, _code, begun = self.begun()
        secret = begun.json()["secret"]
        code = totp.totp_code(totp.decode_totp_secret(secret), timezone.now())
        barrier = threading.Barrier(4)
        results = [None] * 4

        def run(index):
            try:
                barrier.wait(timeout=10)
                results[index] = self.confirm(secret, code=code).status_code
            except Exception as error:  # noqa: BLE001
                results[index] = error
            finally:
                connections.close_all()

        threads = [threading.Thread(target=run, args=(i,), daemon=True) for i in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        self.assertEqual(sorted(results), [200, 400, 400, 400], results)
        self.assertEqual(ProtectedAuthorityHolder.objects.filter(status="active").count(), 1)
        self.assertEqual(self.audits("authority_enrollment_completed").count(), 1)

    # ------------------------------------------------------------------ configuration, limits, headers
    def test_missing_encryption_configuration_fails_closed(self):
        self.pending()
        for value in ("", "bad-key"):
            with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=value):
                self.assertEqual(self.request_challenge().status_code, 503)
                self.assertEqual(self.begin(uuid.uuid4(), "123456").status_code, 503)
                self.assertEqual(self.confirm(totp.generate_totp_secret(), code="123456").status_code, 503)
        self.assertEqual(len(mail.outbox), 0)
        row = self.holder()
        self.assertEqual((row.status, row.failed_attempts, row.totp_secret_enc), ("pending_enrollment", 0, None))

    @override_settings(MFA_RESEND_COOLDOWN_SECONDS=60)
    def test_the_email_code_has_a_resend_cooldown(self):
        self.pending()
        self.assertEqual(self.request_challenge().status_code, 200)
        again = self.request_challenge()
        self.assertEqual(again.status_code, 429)
        self.assertGreater(int(again["Retry-After"]), 0)
        self.assertEqual(len(mail.outbox), 1)

    def test_the_enrollment_endpoints_are_rate_limited(self):
        self.pending()
        with override_settings(REST_FRAMEWORK=_rates(authority_enrollment_challenge="2/hour", authority_enrollment="3/hour")):
            from django.core.cache import cache

            cache.clear()
            statuses = [self.request_challenge(password="wrong").status_code for _ in range(3)]
            self.assertEqual(statuses, [400, 400, 429])
            limited = self.request_challenge(password="wrong")
            self.assertEqual(limited.status_code, 429)
            self.assertIn("Retry-After", limited)
            begin_statuses = [self.begin(uuid.uuid4(), "123456").status_code for _ in range(4)]
            self.assertEqual(begin_statuses, [400, 400, 400, 429])
            cache.clear()

    def test_wrong_attempts_lock_enrollment_and_the_lockout_survives_a_restart(self):
        self.pending()
        for _ in range(totp.MAX_FAILED_ATTEMPTS):
            self.request_challenge(password="wrong")
        locked = self.request_challenge()  # correct password, still locked
        self.assertEqual(locked.status_code, 429)
        self.assertEqual(len(mail.outbox), 0)
        self.assertIsNotNone(self.holder().locked_until)


    # ------------------------------------------------------------------ session payload (/auth/me/ and login)
    def me_authority(self, tokens=None):
        response = self.api(tokens).get(reverse("auth-me"))
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()["authority"]

    def test_the_session_payload_reports_none_pending_or_active(self):
        self.assertEqual(self.me_authority(), "none")
        self.assertEqual(self.me_authority(issue_login_tokens(self.staff)), "none")
        self.pending()
        self.assertEqual(self.me_authority(), "pending")
        self.assertEqual(self.me_authority(issue_login_tokens(self.other_admin)), "none")  # only the nominee sees it
        _cid, _code, begun = self.begun()
        self.assertEqual(self.me_authority(), "pending")  # provisioning alone grants nothing
        self.assertEqual(self.confirm(begun.json()["secret"]).status_code, 200)
        self.assertEqual(self.me_authority(), "active")

    def test_an_expired_or_revoked_assignment_reports_none(self):
        self.pending(age=bootstrap.BOOTSTRAP_PENDING_VALIDITY + timedelta(seconds=1))
        self.assertEqual(self.me_authority(), "none")
        ProtectedAuthorityHolder.objects.all().update(status="revoked", revoked_at=timezone.now(), revoke_reason="test")
        self.assertEqual(self.me_authority(), "none")

    def test_the_login_response_carries_the_same_field(self):
        self.pending()
        UserEmailVerification.objects.update_or_create(
            user_id=self.nominee.user_id,
            defaults={"email_verified": True, "verified_email": self.nominee.email, "email_verified_at": timezone.now()},
        )
        from unittest.mock import patch

        with patch("apps.identity.services._generate_otp_code", return_value="246810"):
            started = APIClient().post(reverse("auth-login"), {"email": self.nominee.email, "password": PASSWORD}, format="json")
        done = APIClient().post(reverse("auth-login-verify"), {"challenge_id": started.json()["challenge_id"], "otp": "246810"}, format="json")
        self.assertEqual(done.status_code, 200, done.content)
        self.assertEqual(done.json()["user"]["authority"], "pending")

    def test_a_database_without_migration_017_never_breaks_the_session_payload(self):
        from django.db import transaction as db_transaction

        with db_transaction.atomic():
            with connection.cursor() as cursor:
                cursor.execute("ALTER TABLE protected_authority_holders RENAME TO zz_holders_hidden")
            response = self.api().get(reverse("auth-me"))
            self.assertEqual((response.status_code, response.json()["authority"]), (200, "none"))
            db_transaction.set_rollback(True)  # undo the rename
