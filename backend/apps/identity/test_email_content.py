"""Content tests for the emailed one-time codes (login, email ownership, Protected Authority enrollment).

Isolated test_ database, Django's in-memory (locmem) mail backend: nothing is ever sent. All values are synthetic.
These cover only what is PRESENTED; generation, hashing, attempts, cooldowns and expiry rules are covered by the existing suites.
"""

import os
import re
import unittest
import uuid
from datetime import timedelta
from unittest.mock import patch

from django.conf import settings
from django.core import mail
from django.db import connection
from django.test import SimpleTestCase, override_settings
from django.utils import timezone

from apps.core.email_format import format_manila_time
from apps.domain.models import Role, User

from . import authority_enrollment_challenge as enrollment_challenge
from . import services
from .models import LoginMfaChallenge, UserEmailVerification
from .passwords import hash_password

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
PASSWORD = "Zq7!email-content-test"
PREFIX = "p3mail-"


def _html(message):
    self_alternatives = [content for content, mimetype in message.alternatives if mimetype == "text/html"]
    return self_alternatives[0] if self_alternatives else None


@override_settings(
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    DEFAULT_FROM_EMAIL="PPC MPA <noreply@example.invalid>",
    DEBUG=False,  # production behaviour: no development-address bypass of email verification
    MFA_OTP_TTL_SECONDS=180,
    EMAIL_VERIFICATION_OTP_TTL_SECONDS=600,
    MFA_CHALLENGE_MAX_LIFETIME_SECONDS=900,
)
@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
class OtpEmailContentTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        self._cleanup()
        self.addCleanup(self._cleanup)
        mail.outbox.clear()
        now = timezone.now()
        self.user = User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code="staff"), email=f"{PREFIX}{uuid.uuid4().hex[:8]}@example.invalid",
            display_name="Content Tester", password_hash=hash_password(PASSWORD), status="active", created_at=now, updated_at=now,
        )
        UserEmailVerification.objects.create(user_id=self.user.user_id)

    @staticmethod
    def _cleanup():
        with connection.cursor() as cursor:
            cursor.execute("SELECT user_id FROM users WHERE email LIKE %s", [f"{PREFIX}%"])
            ids = [row[0] for row in cursor.fetchall()]
            if ids:
                cursor.execute("DELETE FROM identity_login_mfa_challenges WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM identity_refresh_token_sessions WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM identity_user_email_verifications WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR entity_id = ANY(%s)", (ids, ids))
                cursor.execute("DELETE FROM users WHERE user_id = ANY(%s)", (ids,))

    def mark_verified(self):
        UserEmailVerification.objects.filter(user_id=self.user.user_id).update(
            email_verified=True, verified_email=self.user.email, email_verified_at=timezone.now()
        )

    def assert_common_shape(self, message, *, code):
        self.assertTrue(message.subject.startswith("PPC MPA: "), message.subject)
        self.assertEqual(message.from_email, settings.DEFAULT_FROM_EMAIL)
        self.assertEqual(message.to, [self.user.email])
        html = _html(message)
        self.assertIsNotNone(html, "no HTML alternative")
        self.assertEqual(re.findall(r"\d{6}", message.body), [code], "plain text must contain exactly the one code")
        self.assertIn(code, html)
        for text in ("Do not share this code with anyone.", "you can ignore this email"):
            self.assertIn(text, message.body)
            self.assertIn(text, html)
        # Minimal disclosure: no password, hash, account role or name, and no application URL in a code email.
        for hidden in (PASSWORD, self.user.password_hash, "Content Tester", "staff", "http"):
            self.assertNotIn(hidden, message.body)
            self.assertNotIn(hidden, re.sub(r"<[^>]+>", " ", html))
        return html

    def code_from(self, message):
        return re.search(r"(\d{6})", message.body).group(1)

    def test_email_verification_email_states_purpose_code_and_the_configured_ten_minutes(self):
        challenge = services.create_login_mfa_challenge(self.user.email, PASSWORD)
        self.assertEqual(challenge.purpose, services.EMAIL_VERIFICATION_PURPOSE)
        message = mail.outbox[-1]
        html = self.assert_common_shape(message, code=self.code_from(message))
        self.assertEqual(message.subject, "PPC MPA: Verify your email address")
        self.assertIn("verifies ownership", message.body)
        self.assertIn("Your email verification code is: ", message.body)
        self.assertIn("This code expires in 10 minutes, at ", message.body)
        self.assertIn("Philippine Time (UTC+8)", message.body)
        self.assertNotIn("5 minutes", message.body)  # the configured period, never a hardcoded one
        self.assertIn("This code expires in 10 minutes", html)

    def test_login_email_states_purpose_code_and_the_configured_three_minutes(self):
        self.mark_verified()
        challenge = services.create_login_mfa_challenge(self.user.email, PASSWORD)
        self.assertEqual(challenge.purpose, services.LOGIN_MFA_PURPOSE)
        message = mail.outbox[-1]
        self.assert_common_shape(message, code=self.code_from(message))
        self.assertEqual(message.subject, "PPC MPA: Your sign-in verification code")
        self.assertIn("finish signing in", message.body)
        self.assertIn("Your login verification code is: ", message.body)
        self.assertIn("This code expires in 3 minutes, at ", message.body)
        expected_clock = format_manila_time(challenge.expires_at)
        self.assertIn(expected_clock, message.body)
        self.assertIn(expected_clock, _html(message))

    def test_a_different_configured_period_changes_the_wording(self):
        self.mark_verified()
        with override_settings(MFA_OTP_TTL_SECONDS=90):
            services.create_login_mfa_challenge(self.user.email, PASSWORD)
        message = mail.outbox[-1]
        self.assertIn("This code expires in 1 minute 30 seconds, at ", message.body)  # exact: never rounded up to "2 minutes"
        self.assertNotIn("2 minutes", message.body)
        self.assertIn("This code expires in 1 minute 30 seconds, at ", re.sub(r"<[^>]+>", " ", _html(message)))
        with override_settings(MFA_OTP_TTL_SECONDS=30):
            services.create_login_mfa_challenge(self.user.email, PASSWORD)
        self.assertIn("This code expires in 30 seconds, at ", mail.outbox[-1].body)

    def test_expiry_wording_uses_the_real_expiry_not_the_nominal_period(self):
        issued = timezone.now()
        for seconds, expected in ((30, "30 seconds"), (90, "1 minute 30 seconds"), (180, "3 minutes"), (600, "10 minutes"), (7, "7 seconds")):
            with self.subTest(seconds=seconds):
                notice = services.otp_expiry_notice(issued + timedelta(seconds=seconds), 300, issued)
                self.assertTrue(notice.startswith(f"This code expires in {expected}, at "), notice)
                self.assertTrue(notice.endswith("Philippine Time (UTC+8)."), notice)
        self.assertEqual(services.otp_expiry_notice(None, 300), "This code expires in 5 minutes.")

    def test_a_near_expiry_challenge_reports_the_time_actually_left(self):
        # No issue time given: the period is measured from now, and a few seconds left is never described as a minute.
        notice = services.otp_expiry_notice(timezone.now() + timedelta(seconds=12), 300)
        self.assertRegex(notice, r"^This code expires in (11|12) seconds, at ")
        self.assertNotIn("minute", notice)

    def test_resend_uses_the_same_presentation_and_the_capped_expiry(self):
        self.mark_verified()
        challenge = services.create_login_mfa_challenge(self.user.email, PASSWORD)
        LoginMfaChallenge.objects.filter(pk=challenge.pk).update(last_sent_at=timezone.now() - timedelta(minutes=5))
        mail.outbox.clear()
        resent = services.resend_login_mfa_challenge(challenge.challenge_id)
        message = mail.outbox[-1]
        self.assert_common_shape(message, code=self.code_from(message))
        self.assertIn(format_manila_time(resent.expires_at), message.body)

    def test_a_resend_capped_by_the_maximum_lifetime_states_the_capped_time_in_both_bodies(self):
        self.mark_verified()
        with override_settings(MFA_CHALLENGE_MAX_LIFETIME_SECONDS=100):
            challenge = services.create_login_mfa_challenge(self.user.email, PASSWORD)
            self.assertIn("This code expires in 1 minute 40 seconds, at ", mail.outbox[-1].body)  # 180s TTL capped to 100s
            LoginMfaChallenge.objects.filter(pk=challenge.pk).update(
                created_at=timezone.now() - timedelta(seconds=70), last_sent_at=timezone.now() - timedelta(minutes=5)
            )
            mail.outbox.clear()
            resent = services.resend_login_mfa_challenge(challenge.challenge_id)
        message = mail.outbox[-1]
        remaining = int((resent.expires_at - timezone.now()).total_seconds())
        self.assertLessEqual(remaining, 30)
        notice = re.search(r"This code expires in ([^,]+), at ([^\n]+)", message.body)
        # min(180s TTL, ~30s left of the 100s lifetime): the seconds actually left (a few ms elapse), never "3 minutes"
        self.assertIn(notice.group(1), ("29 seconds", "30 seconds"))
        self.assertEqual(notice.group(2), format_manila_time(resent.expires_at) + ".")
        self.assertIn(notice.group(0), re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", _html(message))))  # text and HTML agree

    def test_protected_authority_enrollment_email(self):
        self.mark_verified()
        issued = enrollment_challenge.issue_enrollment_challenge(user=self.user, session_jti="p3-session")
        message = mail.outbox[-1]
        html = self.assert_common_shape(message, code=self.code_from(message))
        self.assertEqual(message.subject, "PPC MPA: Protected Authority enrollment code")
        self.assertRegex(message.body, r"Your Protected Authority enrollment code is: \d{6}")
        self.assertIn("It works once.", message.body)
        self.assertIn("tell an administrator", message.body)
        self.assertIn("This code expires in 3 minutes, at ", message.body)
        self.assertIn(format_manila_time(issued.expires_at), html)

    def test_delivery_failure_behaviour_is_unchanged(self):
        with patch("apps.identity.services.send_mail", side_effect=RuntimeError("smtp down: secret-host")):
            with self.assertRaises(services.MfaEmailDeliveryFailed):
                services.create_login_mfa_challenge(self.user.email, PASSWORD)
        self.assertEqual(mail.outbox, [])

    def test_send_receives_the_plain_text_and_the_html_alternative_together(self):
        self.mark_verified()
        with patch("apps.identity.services.send_mail", return_value=1) as sent:
            services.create_login_mfa_challenge(self.user.email, PASSWORD)
        kwargs = sent.call_args.kwargs
        self.assertIn("Your login verification code is: ", kwargs["message"])
        self.assertIn("<html", kwargs["html_message"])
        self.assertIs(kwargs["fail_silently"], False)
