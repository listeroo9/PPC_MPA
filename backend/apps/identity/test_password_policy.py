"""Password policy for NEW passwords (create / Admin reset / self-service change). Isolated test_ database only; all values are synthetic.

The rules: 8-64 characters, at least one number, at least one special character, no common passwords, no required case mix.
Existing accounts keep working: the policy is never applied at login or to a "current password".
"""

import gzip
import os
import re
import unittest
import uuid
from pathlib import Path

import django.contrib.auth.password_validation as django_password_validation
from django.conf import settings
from django.core import mail
from django.core.cache import cache
from django.db import connection
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import Role, User
from apps.identity.models import UserEmailVerification
from apps.identity.password_policy import (
    MESSAGE_NO_NUMBER,
    MESSAGE_NO_SPECIAL,
    MESSAGE_TOO_LONG,
    MESSAGE_TOO_SHORT,
    password_problems,
)
from apps.identity.passwords import hash_password, verify_password
from apps.identity.services import issue_login_tokens

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
LOGIN_PW = "Existing-Login-Pass-1!"
GOOD = "Fresh-Start-2026!"
RATES = dict(
    REST_FRAMEWORK={
        **settings.REST_FRAMEWORK,
        "DEFAULT_THROTTLE_RATES": {
            **settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"],
            **{scope: "1000/min" for scope in ("admin_user_delete", "admin_password_reset", "admin_emergency_recovery", "auth_login", "auth_mfa_verify", "auth_refresh")},
        },
    },
)


def detail_text(response):
    """The error message. A serializer-level {"detail": "..."} is delivered by DRF as {"detail": ["..."]}."""
    detail = response.json()["detail"]
    return " ".join(detail) if isinstance(detail, list) else detail


def common_password_that_otherwise_complies():
    """A password from Django's own common list that meets every OTHER rule, so the common-password check is tested on its own."""
    path = Path(django_password_validation.__file__).parent / "common-passwords.txt.gz"
    with gzip.open(path, "rt", encoding="utf-8") as handle:
        for line in handle:
            word = line.strip()
            if 8 <= len(word) <= 64 and re.search(r"[0-9]", word) and re.search(r"[^\w\s]|_", word) and word.isascii():
                return word
    return None


class PasswordPolicyRuleTests(SimpleTestCase):
    def test_length_boundaries(self):
        self.assertEqual(password_problems("abcde1!"), [MESSAGE_TOO_SHORT])
        self.assertEqual(password_problems("abcdef1!"), [])
        self.assertEqual(password_problems("a1!" + "x" * 61), [])          # 64 characters
        self.assertEqual(password_problems("a1!" + "x" * 62), [MESSAGE_TOO_LONG])  # 65 characters

    def test_a_number_and_a_special_character_are_required_but_not_a_case_mix(self):
        self.assertEqual(password_problems("abcdefg!"), [MESSAGE_NO_NUMBER])
        self.assertEqual(password_problems("qzxwvkj1"), [MESSAGE_NO_SPECIAL])
        self.assertEqual(password_problems("Zzzzzz9?"), [])
        self.assertEqual(password_problems("alllowercase1!"), [])
        self.assertEqual(password_problems("ALLUPPERCASE1!"), [])
        self.assertEqual(password_problems("my pass phrase 7"), [MESSAGE_NO_SPECIAL], "a space is not a special character")
        self.assertEqual(password_problems("my pass phrase 7!"), [])

    def test_common_passwords_are_rejected_by_django_even_when_every_other_rule_passes(self):
        word = common_password_that_otherwise_complies()
        self.assertIsNotNone(word, "Django's common-password list contains an entry that meets the other rules")
        problems = password_problems(word)
        self.assertEqual(len(problems), 1, problems)
        self.assertIn("too common", problems[0])
        self.assertEqual(password_problems("12345678"), [MESSAGE_NO_SPECIAL, "This password is too common."])

    def test_the_policy_is_registered_as_django_validators(self):
        names = [validator["NAME"] for validator in settings.AUTH_PASSWORD_VALIDATORS]
        self.assertEqual(names, ["apps.identity.password_policy.PasswordPolicyValidator", "django.contrib.auth.password_validation.CommonPasswordValidator"])


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
@override_settings(**RATES)
class PasswordPolicyApiTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        cache.clear()
        mail.outbox.clear()
        self._cleanup()
        self.admin = self.user("admin", "admin", LOGIN_PW)
        self.staff = self.user("staff", "staff", LOGIN_PW)
        self.api = self.api_for(self.admin)

    def tearDown(self):
        self._cleanup()

    @staticmethod
    def _cleanup():
        with connection.cursor() as cursor:
            cursor.execute("SELECT user_id FROM users WHERE email LIKE 'pwp-%@example.invalid'")
            ids = [row[0] for row in cursor.fetchall()]
            if not ids:
                return
            for sql in (
                "DELETE FROM notifications WHERE recipient_user_id = ANY(%s)",
                "DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR entity_id = ANY(%s)",
                "DELETE FROM identity_refresh_token_sessions WHERE user_id = ANY(%s)",
                "DELETE FROM identity_login_mfa_challenges WHERE user_id = ANY(%s)",
                "DELETE FROM identity_user_email_verifications WHERE user_id = ANY(%s)",
                "DELETE FROM users WHERE user_id = ANY(%s)",
            ):
                cursor.execute(sql, (ids, ids) if sql.count("%s") == 2 else (ids,))

    def user(self, name, role, password):
        now = timezone.now()
        user = User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code=role), email=f"pwp-{name}-{uuid.uuid4().hex[:8]}@example.invalid",
            display_name=name.title(), password_hash=hash_password(password), status="active", created_at=now, updated_at=now,
        )
        UserEmailVerification.objects.create(user_id=user.user_id, email_verified=True, verified_email=user.email, email_verified_at=now)
        return user

    def api_for(self, user):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(user)['access']}")
        return api

    def create(self, password, role="staff", name=None, api=None):
        email = f"pwp-new-{uuid.uuid4().hex[:8]}@example.invalid"
        response = (api or self.api).post(
            reverse("managed-user-list-create"),
            {"display_name": name or "New Person", "email": email, "role": role, "initial_password": password}, format="json",
        )
        return response, email

    def reset(self, target, password, confirm=None):
        return self.api.post(
            reverse("managed-user-password-reset", kwargs={"user_id": target.user_id}),
            {"temporary_password": password, "confirm_temporary_password": confirm or password}, format="json",
        )

    def hash_of(self, user):
        return User.objects.get(pk=user.pk).password_hash

    # ------------------------------------------------------------------ account creation
    def test_creating_an_account_enforces_every_rule_and_names_the_problem(self):
        cases = {
            "abcde1!": MESSAGE_TOO_SHORT,
            "a1!" + "x" * 62: MESSAGE_TOO_LONG,
            "abcdefg!": MESSAGE_NO_NUMBER,
            "abcdefg1": MESSAGE_NO_SPECIAL,
            "12345678": "too common",
            "password": "too common",
        }
        for password, expected in cases.items():
            with self.subTest(password=password[:12]):
                response, email = self.create(password)
                self.assertEqual(response.status_code, 400, response.content)
                self.assertIn(expected, detail_text(response))
                self.assertFalse(User.objects.filter(email=email).exists(), "nothing was created")
        word = common_password_that_otherwise_complies()
        response, email = self.create(word)
        self.assertEqual(response.status_code, 400)
        self.assertIn("too common", detail_text(response))

    def test_valid_passwords_are_accepted_including_both_length_boundaries(self):
        for password in (GOOD, "abcdef1!", "a1!" + "x" * 61, "my pass phrase 7!"):
            with self.subTest(length=len(password)):
                response, email = self.create(password)
                self.assertEqual(response.status_code, 201, response.content)
                self.assertTrue(verify_password(password, User.objects.get(email=email).password_hash))

    def test_the_policy_is_checked_before_any_protected_authority_check(self):
        # An ordinary Admin cannot create an Admin (403 for a valid request), but a WEAK password is rejected first (400),
        # so a holder's one-time authenticator code could never be spent on a request that was going to fail anyway.
        weak, _ = self.create("12345678", role="admin")
        self.assertEqual(weak.status_code, 400, weak.content)
        valid, _ = self.create(GOOD, role="admin")
        self.assertEqual(valid.status_code, 403, valid.content)

    # ------------------------------------------------------------------ Admin password reset
    def test_admin_reset_enforces_the_policy_and_leaves_the_old_password_on_failure(self):
        before = self.hash_of(self.staff)
        for weak, expected in (("abcde1!", MESSAGE_TOO_SHORT), ("abcdefg!", MESSAGE_NO_NUMBER), ("abcdefg1", MESSAGE_NO_SPECIAL), ("12345678", "too common")):
            with self.subTest(password=weak):
                response = self.reset(self.staff, weak)
                self.assertEqual(response.status_code, 400, response.content)
                self.assertIn(expected, detail_text(response))
        self.assertEqual(self.hash_of(self.staff), before, "a rejected reset changed nothing")
        ok = self.reset(self.staff, GOOD)
        self.assertEqual(ok.status_code, 200, ok.content)
        self.assertTrue(verify_password(GOOD, self.hash_of(self.staff)))

    def test_reset_still_rejects_a_confirmation_mismatch(self):
        response = self.reset(self.staff, GOOD, confirm=GOOD + "x")
        self.assertEqual(response.status_code, 400)
        self.assertTrue(verify_password(LOGIN_PW, self.hash_of(self.staff)))

    # ------------------------------------------------------------------ self-service change
    def change(self, api, current, new, confirm=None):
        return api.post(reverse("auth-change-password"), {"current_password": current, "new_password": new, "confirm_new_password": confirm or new}, format="json")

    def test_changing_your_own_password_enforces_the_policy(self):
        api = self.api_for(self.staff)
        before = self.hash_of(self.staff)
        for weak, expected in (("abcde1!", MESSAGE_TOO_SHORT), ("abcdefg!", MESSAGE_NO_NUMBER), ("abcdefg1", MESSAGE_NO_SPECIAL), ("12345678", "too common"), ("a1!" + "x" * 62, MESSAGE_TOO_LONG)):
            with self.subTest(password=weak[:12]):
                response = self.change(api, LOGIN_PW, weak)
                self.assertEqual(response.status_code, 400, response.content)
                self.assertIn(expected, detail_text(response))
        self.assertEqual(self.hash_of(self.staff), before)
        self.assertEqual(api.get(reverse("auth-me")).status_code, 200, "a rejected change does not log the user out")
        ok = self.change(api, LOGIN_PW, GOOD)
        self.assertEqual(ok.status_code, 200, ok.content)
        self.assertTrue(verify_password(GOOD, self.hash_of(self.staff)))

    def test_the_current_password_is_never_judged_by_the_policy(self):
        # An existing account whose current password would fail today's rules can still change it (to a compliant one).
        weak_user = self.user("legacy", "staff", "abc")
        api = self.api_for(weak_user)
        self.assertEqual(self.change(api, "wrong-guess", GOOD).status_code, 400, "a wrong current password is still refused")
        ok = self.change(api, "abc", GOOD)
        self.assertEqual(ok.status_code, 200, ok.content)
        self.assertTrue(verify_password(GOOD, self.hash_of(weak_user)))

    # ------------------------------------------------------------------ existing accounts and login
    def test_existing_weak_passwords_still_log_in_and_their_hashes_are_untouched(self):
        for name, password in (("short", "abc"), ("allnumbers", "12345678"), ("common", "password"), ("nospecial", "Abcdefgh1"), ("toolong", "Aa1!" + "z" * 80)):
            with self.subTest(password=name):
                legacy = self.user(name, "staff", password)
                before = self.hash_of(legacy)
                mail.outbox.clear()
                login = APIClient().post(reverse("auth-login"), {"email": legacy.email, "password": password}, format="json")
                self.assertEqual(login.status_code, 200, login.content)
                self.assertEqual(login.json()["purpose"], "login_mfa", "the normal OTP step is still required")
                otp = re.search(r"(\d{6})", mail.outbox[-1].body).group(1)
                verified = APIClient().post(reverse("auth-login-verify"), {"challenge_id": login.json()["challenge_id"], "otp": otp}, format="json")
                self.assertEqual(verified.status_code, 200, verified.content)
                self.assertIn("access", verified.json())
                self.assertEqual(self.hash_of(legacy), before, "login never rewrites or re-validates the stored password")

    def test_a_wrong_password_is_still_refused_at_login(self):
        response = APIClient().post(reverse("auth-login"), {"email": self.staff.email, "password": GOOD}, format="json")
        self.assertEqual(response.status_code, 401)
