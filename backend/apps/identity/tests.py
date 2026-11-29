import os
import unittest
import uuid
from datetime import datetime, timedelta, timezone as datetime_timezone
from types import SimpleNamespace
from unittest.mock import patch

from django.conf import settings
from django.core.cache import cache
from django.db.models import Q
from django.test import SimpleTestCase, TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient, APIRequestFactory
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken

from apps.core.throttles import CacheFailureSafeScopedRateThrottle
from apps.domain.models import AuditLog, Mpa, Notification, ProtectedAuthorityHolder, Role, User

from .authentication import DomainUserJWTAuthentication
from .authority_authorization import (
    DELETE_SCOPE,
    OPERATION_DELETE,
    AuthorityAuthorization,
    OPERATION_CREATE,
    OPERATION_UPDATE,
    create_scope,
    update_scope,
)
from .account_services import IdentityOperationError, update_managed_user
from .models import LoginMfaChallenge, RefreshTokenSession, UserEmailVerification
from .passwords import hash_password, verify_password
from .permissions import IsAdmin, IsAdminOrStaff, IsStaff
from .services import generate_login_otp, hash_login_otp, issue_login_tokens, mask_email_address
from .views import (
    EmailVerificationResendView,
    EmailVerificationVerifyView,
    LoginMfaResendView,
    LoginView,
)

TEST_REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "apps.identity.authentication.DomainUserJWTAuthentication"
    ],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "UNAUTHENTICATED_USER": None,
    "DEFAULT_THROTTLE_RATES": {
        "auth_login": "100/min",
        "auth_refresh": "100/min",
        "auth_mfa_verify": "100/min",
        "auth_mfa_resend": "100/min",
        "auth_email_verify": "100/min",
        "auth_email_resend": "100/min",
        "admin_emergency_recovery": "3/min",
        "admin_password_reset": "100/min",
        "admin_user_delete": "100/min",
    },
}


class AdminPermissionProbe(APIView):
    permission_classes = [IsAdmin]

    def get(self, request):
        return Response(status=200)


class StaffPermissionProbe(APIView):
    permission_classes = [IsStaff]

    def get(self, request):
        return Response(status=200)


class OperationalPermissionProbe(APIView):
    permission_classes = [IsAdminOrStaff]

    def get(self, request):
        return Response(status=200)


class PasswordServiceTests(SimpleTestCase):
    def test_password_hash_is_not_plaintext_and_verifies(self):
        encoded = hash_password("example-secret")

        self.assertNotEqual(encoded, "example-secret")
        self.assertTrue(verify_password("example-secret", encoded))
        self.assertFalse(verify_password("wrong-secret", encoded))


class LoginChallengeFoundationTests(SimpleTestCase):
    def test_otp_generation_is_6_digits_and_securely_hashed(self):
        otp = generate_login_otp()

        self.assertEqual(len(otp), 6)
        self.assertTrue(otp.isdigit())

        hashed = hash_login_otp(otp)
        self.assertNotEqual(hashed, otp)
        self.assertTrue(hashed.startswith("pbkdf2_"))

    def test_email_destination_masking(self):
        self.assertEqual(mask_email_address("alice@example.com"), "a***@example.com")
        self.assertEqual(mask_email_address("a@example.com"), "a***@example.com")
        self.assertEqual(mask_email_address("not-an-email"), "***")


class MfaConfigurationTests(SimpleTestCase):
    def test_production_email_backend_rejected_when_using_console_backend(self):
        from apps.core.runtime_config import build_email_settings

        with self.assertRaisesRegex(RuntimeError, "console backend in production"):
            build_email_settings(
                {
                    "EMAIL_BACKEND": "django.core.mail.backends.console.EmailBackend",
                },
                debug=False,
            )


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class MfaSecurityIntegrationTests(TestCase):
    password = "Mfa-Security-Password-123"

    def setUp(self):
        from django.core import mail

        cache.clear()
        self.settings_override = override_settings(
            DEBUG=True,
            EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend"
        )
        self.settings_override.enable()
        self.addCleanup(self.settings_override.disable)
        self.client = APIClient()
        self.staff_role = Role.objects.get(role_code="staff")
        self.user = User.objects.create(
            user_id=uuid.uuid4(),
            role=self.staff_role,
            email=f"mfa-{uuid.uuid4().hex[:8]}@example.invalid",
            display_name="MFA User",
            password_hash=hash_password(self.password),
            status="active",
            must_change_password=False,
            created_at=timezone.now(),
            updated_at=timezone.now(),
        )
        self.mailbox = mail.outbox
        self.mailbox.clear()

    def _login_challenge(self):
        response = self.client.post(
            reverse("auth-login"),
            {"email": self.user.email, "password": self.password},
            format="json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.assertIn("challenge_id", body)
        self.assertEqual(body["purpose"], "login_mfa")
        self.assertNotIn("access", body)
        self.assertNotIn("refresh", body)
        self.assertEqual(RefreshTokenSession.objects.count(), 0)
        return body

    def test_login_email_uses_configured_sender_and_expected_content(self):
        self._login_challenge()

        message = self.mailbox[-1]
        self.assertEqual(message.subject, "PPC MPA: Your sign-in verification code")
        self.assertEqual(message.from_email, settings.DEFAULT_FROM_EMAIL)
        self.assertEqual(message.to, [self.user.email])
        has_six_digit_code = bool(
            __import__("re").search(
                r"Your login verification code is: \d{6}",
                message.body,
            )
        )
        self.assertTrue(has_six_digit_code, "Login email omitted its six-digit code.")
        from apps.core.email_format import format_duration

        self.assertIn(
            f"This code expires in {format_duration(settings.MFA_OTP_TTL_SECONDS)}",
            message.body,
            "Login email omitted its configured expiry notice.",
        )
        self.assertEqual(message.alternatives[0][1], "text/html", "Login email has no HTML alternative.")

    def _extract_otp(self):
        from django.core import mail

        self.assertTrue(mail.outbox)
        match = __import__("re").search(r"(\d{6})", mail.outbox[-1].body)
        self.assertIsNotNone(match)
        return match.group(1)

    def _verify(self, challenge_id, otp):
        return self.client.post(
            reverse("auth-login-verify"),
            {"challenge_id": str(challenge_id), "otp": otp},
            format="json",
        )

    def _resend(self, challenge_id):
        return self.client.post(
            reverse("auth-login-resend"),
            {"challenge_id": str(challenge_id)},
            format="json",
        )

    def _verify_email(self, challenge_id, otp):
        return self.client.post(
            reverse("auth-email-verification-verify"),
            {"challenge_id": str(challenge_id), "otp": otp},
            format="json",
        )

    def _complete_mfa_login(self):
        challenge = self._login_challenge()
        response = self._verify(
            challenge["challenge_id"],
            self._extract_otp(),
        )
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def _resend_email(self, challenge_id):
        return self.client.post(
            reverse("auth-email-verification-resend"),
            {"challenge_id": str(challenge_id)},
            format="json",
        )

    def _backdate_last_sent(self, challenge):
        challenge.last_sent_at = timezone.now() - timedelta(
            seconds=settings.MFA_RESEND_COOLDOWN_SECONDS + 2
        )
        challenge.save(update_fields=["last_sent_at"])

    def test_no_session_before_mfa(self):
        body = self._login_challenge()
        self.assertNotIn("access", body)
        self.assertNotIn("refresh", body)
        self.assertEqual(RefreshTokenSession.objects.count(), 0)

    def test_previous_challenge_is_invalidated_when_new_one_is_created(self):
        first = self._login_challenge()
        first_challenge = first["challenge_id"]
        second = self.client.post(
            reverse("auth-login"),
            {"email": self.user.email, "password": self.password},
            format="json",
        )
        self.assertEqual(second.status_code, 200)
        second_body = second.json()
        self.assertNotEqual(str(first_challenge), str(second_body["challenge_id"]))

        first_row = __import__("apps.identity.models", fromlist=["LoginMfaChallenge"]).LoginMfaChallenge.objects.get(
            challenge_id=first_challenge
        )
        self.assertIsNotNone(first_row.invalidated_at)

        otp = self._extract_otp()
        response = self._verify(second_body["challenge_id"], otp)
        self.assertEqual(response.status_code, 200)
        self.assertIn("access", response.json())

    def test_wrong_otp_is_rejected_and_counts_attempts_without_session(self):
        challenge = self._login_challenge()["challenge_id"]
        response = self._verify(challenge, "000000")
        self.assertEqual(response.status_code, 401)
        updated = __import__("apps.identity.models", fromlist=["LoginMfaChallenge"]).LoginMfaChallenge.objects.get(
            challenge_id=challenge
        )
        self.assertEqual(updated.attempt_count, 1)
        self.assertEqual(RefreshTokenSession.objects.count(), 0)
        self.assertNotIn("access", response.json())

    def test_max_attempts_lock_outs_the_challenge_even_for_the_real_otp(self):
        challenge_id = self._login_challenge()["challenge_id"]
        challenge = __import__("apps.identity.models", fromlist=["LoginMfaChallenge"]).LoginMfaChallenge.objects.get(
            challenge_id=challenge_id
        )
        for _ in range(challenge.max_attempts):
            response = self._verify(challenge_id, "000000")
            self.assertEqual(response.status_code, 401)
        challenge.refresh_from_db()
        self.assertIsNotNone(challenge.invalidated_at)
        otp = self._extract_otp()
        response = self._verify(challenge_id, otp)
        self.assertEqual(response.status_code, 401)

    def test_expired_challenge_is_rejected_and_does_not_issue_tokens(self):
        challenge_id = self._login_challenge()["challenge_id"]
        challenge = __import__("apps.identity.models", fromlist=["LoginMfaChallenge"]).LoginMfaChallenge.objects.get(
            challenge_id=challenge_id
        )
        challenge.expires_at = timezone.now() - timedelta(seconds=1)
        challenge.save(update_fields=["expires_at"])
        otp = self._extract_otp()
        response = self._verify(challenge_id, otp)
        self.assertEqual(response.status_code, 401)
        self.assertEqual(RefreshTokenSession.objects.count(), 0)

    def test_single_use_challenge_rejects_repeat_verification(self):
        challenge_id = self._login_challenge()["challenge_id"]
        otp = self._extract_otp()
        first = self._verify(challenge_id, otp)
        self.assertEqual(first.status_code, 200)
        self.assertIn("access", first.json())

        second = self._verify(challenge_id, otp)
        self.assertEqual(second.status_code, 401)

    def test_access_token_is_bound_to_refresh_session(self):
        from rest_framework_simplejwt.tokens import AccessToken, RefreshToken

        tokens = self._complete_mfa_login()
        access = AccessToken(tokens["access"])
        refresh = RefreshToken(tokens["refresh"])

        self.assertEqual(access["session_jti"], refresh["jti"])
        self.assertTrue(
            RefreshTokenSession.objects.filter(
                jti=access["session_jti"],
                user_id=self.user.pk,
                revoked_at__isnull=True,
            ).exists()
        )

        unbound_access = AccessToken()
        unbound_access["user_id"] = str(self.user.pk)
        unbound_access["token_type"] = "access"
        self.client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {str(unbound_access)}",
        )
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)

    def test_access_token_requires_matching_active_unexpired_session(self):
        tokens = self._complete_mfa_login()
        access_header = f"Bearer {tokens['access']}"
        session_jti = AccessToken(tokens["access"])["session_jti"]
        session = RefreshTokenSession.objects.get(jti=session_jti)

        self.client.credentials(HTTP_AUTHORIZATION=access_header)
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 200)

        original_user_id = session.user_id
        session.user_id = uuid.uuid4()
        session.save(update_fields=["user_id"])
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)
        session.user_id = original_user_id
        session.save(update_fields=["user_id"])

        mismatched_token = AccessToken(tokens["access"])
        mismatched_token["session_jti"] = uuid.uuid4().hex
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {mismatched_token}")
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)
        self.client.credentials(HTTP_AUTHORIZATION=access_header)

        session.revoked_at = timezone.now()
        session.save(update_fields=["revoked_at"])
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)

        session.revoked_at = None
        session.expires_at = timezone.now() - timedelta(seconds=1)
        session.save(update_fields=["revoked_at", "expires_at"])
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)

        session.delete()
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)
        RefreshTokenSession.objects.create(
            jti=session_jti,
            user_id=self.user.pk,
            expires_at=timezone.now() + timedelta(minutes=5),
        )
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 200)

    def test_refresh_rotation_keeps_access_tokens_of_the_same_login_valid(self):
        # Access tokens are bound to the LOGIN (refresh family): a rotation in one browser tab must not cut off the others.
        tokens = self._complete_mfa_login()
        rotated = self.client.post(
            reverse("auth-refresh"),
            {"refresh": tokens["refresh"]},
            format="json",
        )
        self.assertEqual(rotated.status_code, 200, rotated.content)
        rejected_old_refresh = self.client.post(
            reverse("auth-refresh"),
            {"refresh": tokens["refresh"]},
            format="json",
        )
        self.assertEqual(rejected_old_refresh.status_code, 401, "a rotated refresh token is still refused")

        self.client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {tokens['access']}",
        )
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 200)

        self.client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {rotated.json()['access']}",
        )
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 200)
        accepted_new_refresh = self.client.post(
            reverse("auth-refresh"),
            {"refresh": rotated.json()["refresh"]},
            format="json",
        )
        self.assertEqual(accepted_new_refresh.status_code, 200)

    def test_login_family_binding_is_restricted_to_the_same_user_and_a_well_formed_family(self):
        tokens = self._complete_mfa_login()
        family = AccessToken(tokens["access"])["session_jti"].partition(".")[0]
        other_user_id = uuid.uuid4()
        # a live session of the SAME family id but recorded for another user never authenticates this user
        RefreshTokenSession.objects.filter(jti=family).update(user_id=other_user_id)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)
        RefreshTokenSession.objects.filter(jti=family).update(user_id=self.user.pk)
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 200)

        for malformed in ("", ".", f".{family}", "%", f"{family[:4]}%.x", f"{family}%", None, 123):
            forged = AccessToken(tokens["access"])
            forged["session_jti"] = malformed
            self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {forged}")
            self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401, repr(malformed))

        # an unrelated family of this user (another login) does not keep a revoked login alive
        self.client.credentials()
        other_login = issue_login_tokens(self.user)
        RefreshTokenSession.objects.filter(Q(jti=family) | Q(jti__startswith=f"{family}.")).update(revoked_at=timezone.now())
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {other_login['access']}")
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 200)

    def test_logout_revokes_the_whole_login_even_with_an_already_rotated_refresh_token(self):
        tokens = self._complete_mfa_login()
        rotated = self.client.post(reverse("auth-refresh"), {"refresh": tokens["refresh"]}, format="json").json()
        other_login = issue_login_tokens(self.user)

        # a tab that still holds the pre-rotation refresh token logs out: the CURRENT token of the login is revoked too
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
        logged_out = self.client.post(reverse("auth-logout"), {"refresh": tokens["refresh"]}, format="json")
        self.assertEqual(logged_out.status_code, 205, logged_out.content)

        family = AccessToken(tokens["access"])["session_jti"].partition(".")[0]
        self.assertFalse(
            RefreshTokenSession.objects.filter(Q(jti=family) | Q(jti__startswith=f"{family}."), revoked_at__isnull=True).exists()
        )
        for access in (tokens["access"], rotated["access"]):
            self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {access}")
            self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)
        self.client.credentials()
        self.assertEqual(self.client.post(reverse("auth-refresh"), {"refresh": rotated["refresh"]}, format="json").status_code, 401)
        # the user's other login is untouched
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {other_login['access']}")
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 200)

    def test_logout_refuses_a_refresh_token_of_another_login(self):
        first = self._complete_mfa_login()
        second = issue_login_tokens(self.user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {first['access']}")
        refused = self.client.post(reverse("auth-logout"), {"refresh": second["refresh"]}, format="json")
        self.assertEqual(refused.status_code, 400)
        for login in (first, second):
            self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {login['access']}")
            self.assertEqual(self.client.get(reverse("auth-me")).status_code, 200)

    def test_logout_invalidates_the_current_access_token(self):
        tokens = self._complete_mfa_login()
        refresh = __import__(
            "rest_framework_simplejwt.tokens",
            fromlist=["RefreshToken"],
        ).RefreshToken(tokens["refresh"])
        session = RefreshTokenSession.objects.get(jti=refresh["jti"])
        self.client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {tokens['access']}",
        )

        logged_out = self.client.post(
            reverse("auth-logout"),
            {"refresh": tokens["refresh"]},
            format="json",
        )

        self.assertEqual(logged_out.status_code, 205, logged_out.content)
        session.refresh_from_db()
        self.assertIsNotNone(session.revoked_at)
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)
        self.assertEqual(
            self.client.post(
                reverse("auth-refresh"),
                {"refresh": tokens["refresh"]},
                format="json",
            ).status_code,
            401,
        )

    def test_password_change_invalidates_the_current_access_token(self):
        tokens = self._complete_mfa_login()
        self.client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {tokens['access']}",
        )

        changed = self.client.post(
            reverse("auth-change-password"),
            {
                "current_password": self.password,
                "new_password": "New-Password-456",
                "confirm_new_password": "New-Password-456",
            },
            format="json",
        )

        self.assertEqual(changed.status_code, 200, changed.content)
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)
        self.assertEqual(
            self.client.post(
                reverse("auth-refresh"),
                {"refresh": tokens["refresh"]},
                format="json",
            ).status_code,
            401,
        )

    def test_bulk_session_revocation_invalidates_the_current_access_token(self):
        from apps.identity.account_services import revoke_all_refresh_sessions

        tokens = self._complete_mfa_login()
        self.client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {tokens['access']}",
        )

        self.assertEqual(revoke_all_refresh_sessions(self.user.pk), 1)
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)

    def test_suspending_user_denies_an_active_session_access_token(self):
        tokens = self._complete_mfa_login()
        self.client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {tokens['access']}",
        )
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 200)

        self.user.status = "inactive"
        self.user.save(update_fields=["status"])
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)

    def test_inactive_or_suspended_account_cannot_complete_mfa(self):
        challenge_id = self._login_challenge()["challenge_id"]
        self.user.status = "inactive"
        self.user.save(update_fields=["status"])
        otp = self._extract_otp()
        response = self._verify(challenge_id, otp)
        self.assertEqual(response.status_code, 401)
        challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)
        self.assertIsNotNone(challenge.invalidated_at)

    def test_password_change_invalidates_any_active_mfa_challenge(self):
        challenge_id = self._login_challenge()["challenge_id"]
        from apps.identity.account_services import change_my_password

        change_my_password(
            user_id=self.user.user_id,
            current_password=self.password,
            new_password="New-Password-456",
            confirm_new_password="New-Password-456",
        )
        challenge = __import__("apps.identity.models", fromlist=["LoginMfaChallenge"]).LoginMfaChallenge.objects.get(
            challenge_id=challenge_id
        )
        self.assertIsNotNone(challenge.invalidated_at)

    def test_mfa_verify_throttle_uses_scope_based_429(self):
        challenge_id = self._login_challenge()["challenge_id"]
        with override_settings(
            REST_FRAMEWORK={
                **settings.REST_FRAMEWORK,
                "DEFAULT_THROTTLE_RATES": {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"], "auth_mfa_verify": "2/min"},
            }
        ):
            first = self._verify(challenge_id, "000000")
            second = self._verify(challenge_id, "111111")
            third = self._verify(challenge_id, "222222")
        self.assertEqual(first.status_code, 401)
        self.assertEqual(second.status_code, 401)
        self.assertEqual(third.status_code, 429)

    def test_login_throttle_setting_remains_at_five_per_minute(self):
        self.assertEqual(settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]["auth_login"], "5/min")
        self.assertEqual(LoginView.throttle_scope, "auth_login")

    def test_must_change_password_account_remains_restricted_after_mfa_success(self):
        self.user.must_change_password = True
        self.user.save(update_fields=["must_change_password"])
        challenge = self._login_challenge()
        otp = self._extract_otp()
        response = self._verify(challenge["challenge_id"], otp)
        self.assertEqual(response.status_code, 200)
        tokens = response.json()
        self.assertIn("access", tokens)
        token_value = next(iter(tokens.values()))
        self.client.credentials(HTTP_AUTHORIZATION="Bearer " + token_value)
        # The account may be read (the client needs it to open the password-change screen) but nothing else is available.
        account = self.client.get(reverse("auth-me"))
        self.assertEqual(account.status_code, 200)
        self.assertTrue(account.json()["mustChangePassword"])
        self.assertEqual(self.client.patch(reverse("auth-me"), {"display_name": "X"}, format="json").status_code, 401)
        self.assertEqual(self.client.get(reverse("operational-mpa-list")).status_code, 401)

    def test_challenge_consumption_uses_transactional_locking(self):
        source = __import__("inspect").getsource(__import__("apps.identity.services", fromlist=["verify_login_mfa_challenge"]).verify_login_mfa_challenge)
        lock_source = __import__("inspect").getsource(__import__("apps.identity.services", fromlist=["_lock_mfa_challenge_and_user"])._lock_mfa_challenge_and_user)
        self.assertIn("with transaction.atomic()", source)
        self.assertIn("select_for_update", lock_source)

    def test_initial_send_cooldown_is_enforced_with_retry_after(self):
        challenge_id = self._login_challenge()["challenge_id"]
        challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)
        original_hash = challenge.otp_hash
        original_last_sent_at = challenge.last_sent_at

        response = self._resend(challenge_id)

        self.assertEqual(response.status_code, 429)
        self.assertGreaterEqual(int(response["Retry-After"]), 1)
        challenge.refresh_from_db()
        self.assertEqual(challenge.otp_hash, original_hash)
        self.assertEqual(challenge.last_sent_at, original_last_sent_at)

    def test_resend_replaces_otp_preserves_attempts_and_returns_safe_metadata(self):
        challenge_id = self._login_challenge()["challenge_id"]
        challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)
        old_otp = self._extract_otp()
        wrong_otp = "000000" if old_otp != "000000" else "000001"
        self.assertEqual(self._verify(challenge_id, wrong_otp).status_code, 401)
        challenge.refresh_from_db()
        original_expiry = challenge.expires_at
        self._backdate_last_sent(challenge)

        response = self._resend(challenge_id)

        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.assertEqual(str(body["challenge_id"]), str(challenge_id))
        self.assertIn("expires_at", body)
        self.assertIn("resend_available_at", body)
        self.assertNotIn("otp", body)
        self.assertNotIn("otp_hash", body)
        challenge.refresh_from_db()
        self.assertEqual(challenge.attempt_count, 1)
        self.assertNotEqual(challenge.otp_hash, old_otp)
        self.assertGreater(challenge.expires_at, original_expiry)
        self.assertGreater(challenge.last_sent_at, challenge.created_at)

        new_otp = self._extract_otp()
        self.assertNotEqual(old_otp, new_otp)
        self.assertEqual(self._verify(challenge_id, old_otp).status_code, 401)
        challenge.refresh_from_db()
        self.assertEqual(challenge.attempt_count, 2)
        success = self._verify(challenge_id, new_otp)
        self.assertEqual(success.status_code, 200, success.content)
        self.assertIn("access", success.json())

    def test_resend_email_failure_preserves_the_existing_otp(self):
        challenge_id = self._login_challenge()["challenge_id"]
        challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)
        old_otp = self._extract_otp()
        self._backdate_last_sent(challenge)
        challenge.refresh_from_db()
        old_hash = challenge.otp_hash
        old_expiry = challenge.expires_at
        old_last_sent_at = challenge.last_sent_at

        with patch(
            "apps.identity.services.send_mail",
            side_effect=RuntimeError("simulated delivery failure"),
        ):
            response = self._resend(challenge_id)

        self.assertEqual(response.status_code, 503)
        self.assertEqual(
            response.json()["detail"],
            "We couldn't send a new code right now. Please try again.",
        )
        challenge.refresh_from_db()
        self.assertEqual(challenge.otp_hash, old_hash)
        self.assertEqual(challenge.expires_at, old_expiry)
        self.assertEqual(challenge.last_sent_at, old_last_sent_at)
        self.assertEqual(self._verify(challenge_id, old_otp).status_code, 200)

    def test_expired_max_attempts_consumed_and_invalidated_challenges_cannot_resend(self):
        for state in ("expired", "locked", "consumed", "invalidated"):
            with self.subTest(state=state):
                challenge_id = self._login_challenge()["challenge_id"]
                challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)
                self._backdate_last_sent(challenge)
                if state == "expired":
                    challenge.expires_at = timezone.now() - timedelta(seconds=1)
                    challenge.save(update_fields=["expires_at"])
                elif state == "locked":
                    challenge.attempt_count = challenge.max_attempts
                    challenge.save(update_fields=["attempt_count"])
                elif state == "consumed":
                    challenge.consumed_at = timezone.now()
                    challenge.save(update_fields=["consumed_at"])
                else:
                    challenge.invalidated_at = timezone.now()
                    challenge.save(update_fields=["invalidated_at"])

                response = self._resend(challenge_id)

                self.assertEqual(response.status_code, 401)

    def test_absolute_challenge_lifetime_prevents_resend_and_verification(self):
        challenge_id = self._login_challenge()["challenge_id"]
        challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)
        self._backdate_last_sent(challenge)
        challenge.created_at = timezone.now() - timedelta(
            seconds=settings.MFA_CHALLENGE_MAX_LIFETIME_SECONDS + 1
        )
        challenge.expires_at = timezone.now() + timedelta(seconds=60)
        challenge.save(update_fields=["created_at", "expires_at"])
        otp = self._extract_otp()

        self.assertEqual(self._resend(challenge_id).status_code, 401)
        self.assertEqual(self._verify(challenge_id, otp).status_code, 401)

    def test_inactive_and_suspended_users_cannot_resend(self):
        for status_value in ("inactive", "suspended"):
            with self.subTest(status=status_value):
                challenge_id = self._login_challenge()["challenge_id"]
                challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)
                self._backdate_last_sent(challenge)
                User.objects.filter(pk=self.user.pk).update(status=status_value)

                response = self._resend(challenge_id)

                self.assertEqual(response.status_code, 401)
                challenge.refresh_from_db()
                self.assertIsNotNone(challenge.invalidated_at)
                User.objects.filter(pk=self.user.pk).update(status="active")

    def test_resend_has_a_dedicated_scoped_throttle(self):
        challenge_id = self._login_challenge()["challenge_id"]
        challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)
        self._backdate_last_sent(challenge)
        rates = {
            **settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"],
            "auth_mfa_resend": "1/min",
        }
        cache.clear()

        with override_settings(
            REST_FRAMEWORK={**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": rates}
        ):
            first = self._resend(challenge_id)
            second = self._resend(challenge_id)

        self.assertEqual(first.status_code, 200, first.content)
        self.assertEqual(second.status_code, 429)
        self.assertIn("throttled", second.json()["detail"].lower())
        self.assertEqual(LoginMfaResendView.throttle_scope, "auth_mfa_resend")

    def test_resend_uses_transactional_user_and_challenge_locks(self):
        source = __import__(
            "inspect",
        ).getsource(
            __import__("apps.identity.services", fromlist=["resend_login_mfa_challenge"])
            .resend_login_mfa_challenge
        )
        lock_source = __import__(
            "inspect",
        ).getsource(
            __import__("apps.identity.services", fromlist=["_lock_mfa_challenge_and_user"])
            ._lock_mfa_challenge_and_user
        )
        self.assertIn("transaction.atomic", source)
        self.assertIn("select_for_update", lock_source)

    def test_production_login_verifies_email_before_separate_login_mfa(self):
        from django.core import mail
        from apps.identity.models import UserEmailVerification
        from apps.identity.services import is_email_mfa_ready

        self.user.email = "Owner@puertoprincesampa.gov"
        self.user.save(update_fields=["email"])

        with override_settings(DEBUG=False):
            verification = self.client.post(
                reverse("auth-login"),
                {"email": self.user.email, "password": self.password},
                format="json",
            )
            self.assertEqual(verification.status_code, 200, verification.content)
            verification_body = verification.json()
            self.assertEqual(verification_body["purpose"], "email_verification")
            self.assertEqual(verification_body["masked_email"], "o***@puertoprincesampa.gov")
            self.assertNotIn(self.user.email, verification.content.decode())
            self.assertNotIn("access", verification_body)
            self.assertNotIn("refresh", verification_body)
            self.assertEqual(RefreshTokenSession.objects.count(), 0)
            self.assertEqual(mail.outbox[-1].subject, "PPC MPA: Verify your email address")
            self.assertEqual(mail.outbox[-1].from_email, settings.DEFAULT_FROM_EMAIL)
            self.assertIn("verifies ownership", mail.outbox[-1].body)

            challenge = LoginMfaChallenge.objects.get(
                challenge_id=verification_body["challenge_id"]
            )
            verification_otp = self._extract_otp()
            self.assertEqual(challenge.purpose, "email_verification")
            self.assertEqual(challenge.target_email, "owner@puertoprincesampa.gov")
            self.assertNotEqual(challenge.otp_hash, verification_otp)
            self.assertNotIn(verification_otp, verification.content.decode())

            verified = self._verify_email(
                verification_body["challenge_id"],
                verification_otp,
            )
            self.assertEqual(verified.status_code, 200, verified.content)
            self.assertEqual(verified.json(), {"verified": True})
            self.assertEqual(RefreshTokenSession.objects.count(), 0)
            state = UserEmailVerification.objects.get(user_id=self.user.pk)
            self.assertTrue(state.email_verified)
            self.assertEqual(state.verified_email, "owner@puertoprincesampa.gov")
            self.assertIsNotNone(state.email_verified_at)
            self.assertTrue(is_email_mfa_ready(self.user))

            login_mfa = self.client.post(
                reverse("auth-login"),
                {"email": self.user.email, "password": self.password},
                format="json",
            )
            self.assertEqual(login_mfa.status_code, 200)
            self.assertEqual(login_mfa.json()["purpose"], "login_mfa")
            self.assertNotIn("access", login_mfa.json())
            self.assertEqual(RefreshTokenSession.objects.count(), 0)

            login_otp = self._extract_otp()
            authenticated = self._verify(
                login_mfa.json()["challenge_id"],
                login_otp,
            )
            self.assertEqual(authenticated.status_code, 200, authenticated.content)
            self.assertIn("access", authenticated.json())
            self.assertIn("refresh", authenticated.json())
            self.assertEqual(RefreshTokenSession.objects.count(), 1)

    def test_email_verification_challenge_is_target_bound_and_email_change_invalidates_it(self):
        from apps.identity.models import UserEmailVerification
        from apps.identity.services import is_email_mfa_ready

        self.user.email = "owner@puertoprincesampa.gov"
        self.user.save(update_fields=["email"])
        with override_settings(DEBUG=False):
            started = self.client.post(
                reverse("auth-login"),
                {"email": self.user.email, "password": self.password},
                format="json",
            )
            self.assertEqual(started.status_code, 200)
            challenge_id = started.json()["challenge_id"]
            otp = self._extract_otp()

            update_managed_user(
                actor=self.user,
                user_id=self.user.pk,
                email="new-owner@puertoprincesampa.gov",
            )

            challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)
            self.assertEqual(challenge.target_email, "owner@puertoprincesampa.gov")
            self.assertIsNotNone(challenge.invalidated_at)
            state = UserEmailVerification.objects.get(user_id=self.user.pk)
            self.assertFalse(state.email_verified)
            self.assertIsNone(state.verified_email)
            self.assertIsNone(state.email_verified_at)
            self.assertFalse(is_email_mfa_ready(self.user))
            self.assertEqual(self._verify_email(challenge_id, otp).status_code, 401)

    def test_email_verification_wrong_code_expiry_attempts_and_single_use(self):
        self.user.email = "owner@puertoprincesampa.gov"
        self.user.save(update_fields=["email"])
        with override_settings(DEBUG=False):
            started = self.client.post(
                reverse("auth-login"),
                {"email": self.user.email, "password": self.password},
                format="json",
            )
            challenge_id = started.json()["challenge_id"]
            challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)
            otp = self._extract_otp()

            wrong = self._verify_email(challenge_id, "000000")
            self.assertEqual(wrong.status_code, 401)
            challenge.refresh_from_db()
            self.assertEqual(challenge.attempt_count, 1)

            challenge.expires_at = timezone.now() - timedelta(seconds=1)
            challenge.save(update_fields=["expires_at"])
            self.assertEqual(self._verify_email(challenge_id, otp).status_code, 401)
            challenge.refresh_from_db()
            self.assertIsNotNone(challenge.invalidated_at)

            second = self.client.post(
                reverse("auth-login"),
                {"email": self.user.email, "password": self.password},
                format="json",
            )
            second_id = second.json()["challenge_id"]
            second_otp = self._extract_otp()
            second_challenge = LoginMfaChallenge.objects.get(challenge_id=second_id)
            for _attempt in range(second_challenge.max_attempts):
                self.assertEqual(
                    self._verify_email(second_id, "000000").status_code,
                    401,
                )
            second_challenge.refresh_from_db()
            self.assertEqual(
                second_challenge.attempt_count,
                settings.EMAIL_VERIFICATION_MAX_ATTEMPTS,
            )
            self.assertIsNotNone(second_challenge.invalidated_at)
            self.assertEqual(
                self._verify_email(second_id, second_otp).status_code,
                401,
            )

    def test_email_verification_resend_cooldown_and_replaces_code_without_resetting_attempts(self):
        self.user.email = "owner@puertoprincesampa.gov"
        self.user.save(update_fields=["email"])
        with override_settings(DEBUG=False):
            started = self.client.post(
                reverse("auth-login"),
                {"email": self.user.email, "password": self.password},
                format="json",
            )
            challenge_id = started.json()["challenge_id"]
            old_otp = self._extract_otp()
            challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)
            self.assertEqual(self._verify_email(challenge_id, "000000").status_code, 401)
            challenge.refresh_from_db()
            self.assertEqual(challenge.attempt_count, 1)

            early = self._resend_email(challenge_id)
            self.assertEqual(early.status_code, 429)
            self.assertGreaterEqual(int(early["Retry-After"]), 1)
            challenge.last_sent_at = timezone.now() - timedelta(
                seconds=settings.EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS + 2
            )
            challenge.save(update_fields=["last_sent_at"])
            resent = self._resend_email(challenge_id)
            self.assertEqual(resent.status_code, 200, resent.content)
            new_otp = self._extract_otp()
            challenge.refresh_from_db()
            self.assertEqual(challenge.attempt_count, 1)
            self.assertNotEqual(old_otp, new_otp)
            self.assertNotIn("otp", resent.json())
            self.assertNotIn("otp_hash", resent.json())
            self.assertEqual(self._verify_email(challenge_id, old_otp).status_code, 401)
            success = self._verify_email(challenge_id, new_otp)
            self.assertEqual(success.status_code, 200, success.content)
            self.assertEqual(self._verify_email(challenge_id, new_otp).status_code, 401)

    def test_suspended_account_cannot_verify_email_ownership(self):
        self.user.email = "owner@puertoprincesampa.gov"
        self.user.save(update_fields=["email"])
        with override_settings(DEBUG=False):
            started = self.client.post(
                reverse("auth-login"),
                {"email": self.user.email, "password": self.password},
                format="json",
            )
            challenge_id = started.json()["challenge_id"]
            otp = self._extract_otp()
            self.user.status = "suspended"
            self.user.save(update_fields=["status"])
            response = self._verify_email(challenge_id, otp)
            self.assertEqual(response.status_code, 401)
            challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)
            self.assertIsNotNone(challenge.invalidated_at)

    def test_email_verification_uses_dedicated_verify_and_resend_throttles(self):
        self.user.email = "owner@puertoprincesampa.gov"
        self.user.save(update_fields=["email"])
        with override_settings(DEBUG=False):
            started = self.client.post(
                reverse("auth-login"),
                {"email": self.user.email, "password": self.password},
                format="json",
            )
            challenge_id = started.json()["challenge_id"]
            challenge = LoginMfaChallenge.objects.get(challenge_id=challenge_id)

            rates = {
                **settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"],
                "auth_email_verify": "1/min",
                "auth_email_resend": "1/min",
            }
            cache.clear()
            with override_settings(
                REST_FRAMEWORK={
                    **settings.REST_FRAMEWORK,
                    "DEFAULT_THROTTLE_RATES": rates,
                }
            ):
                first_verify = self._verify_email(challenge_id, "000000")
                second_verify = self._verify_email(challenge_id, "111111")
            self.assertEqual(first_verify.status_code, 401)
            self.assertEqual(second_verify.status_code, 429)

            cache.clear()
            challenge.last_sent_at = timezone.now() - timedelta(
                seconds=settings.EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS + 2
            )
            challenge.save(update_fields=["last_sent_at"])
            with override_settings(
                REST_FRAMEWORK={
                    **settings.REST_FRAMEWORK,
                    "DEFAULT_THROTTLE_RATES": rates,
                }
            ):
                first_resend = self._resend_email(challenge_id)
                second_resend = self._resend_email(challenge_id)
            self.assertEqual(first_resend.status_code, 200, first_resend.content)
            self.assertEqual(second_resend.status_code, 429)
            self.assertEqual(EmailVerificationVerifyView.throttle_scope, "auth_email_verify")
            self.assertEqual(EmailVerificationResendView.throttle_scope, "auth_email_resend")


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class AuthenticationIntegrationTests(unittest.TestCase):
    password = "integration-test-only-password"
    recovery_key = "integration-test-only-recovery-key"

    def setUp(self):
        from django.db import transaction

        cache.clear()
        self.settings_override = override_settings(
            REST_FRAMEWORK=TEST_REST_FRAMEWORK
        )
        self.settings_override.enable()
        self.transaction = transaction.atomic()
        self.transaction.__enter__()
        self.admin_role = Role.objects.get(role_code="admin")
        self.staff_role = Role.objects.get(role_code="staff")
        self.admin = self._create_user(self.admin_role, "admin")
        self.staff = self._create_user(self.staff_role, "staff")
        self.inactive = self._create_user(
            self.staff_role,
            "inactive",
            status="inactive",
        )
        self.client = APIClient()

    def tearDown(self):
        from django.db import transaction

        transaction.set_rollback(True)
        self.transaction.__exit__(None, None, None)
        self.settings_override.disable()

    def _create_user(self, role, name, status="active"):
        from django.utils import timezone

        user = User.objects.create(
            user_id=uuid.uuid4(),
            role=role,
            email=f"{name}-{uuid.uuid4().hex[:8]}@example.invalid",
            display_name=name.title(),
            password_hash=hash_password(self.password),
            status=status,
            created_at=timezone.now(),
            updated_at=timezone.now(),
        )
        # Production requires verified email ownership before a login-MFA challenge is sent.
        UserEmailVerification.objects.update_or_create(
            user_id=user.user_id,
            defaults={
                "email_verified": True,
                "verified_email": user.email,
                "email_verified_at": timezone.now(),
            },
        )
        return user

    # Synthetic, test-only OTP injected through the service's OTP generator hook; MFA stays enforced.
    test_otp = "246810"

    # --- Protected Authority fixtures -------------------------------------------------------------
    # These tests exercise account-management BEHAVIOUR (sessions, notifications, last-admin rules, ...)
    # for Admin-to-Admin operations that now need Protected Authority. The real gate (password + TOTP,
    # holder states, fail-closed rules) is tested in test_authority_enforcement.py. Here an ACTIVE holder
    # row is created (database rules still apply) and only the TOTP/password step is replaced by a double.
    def _grant_authority(self, user):
        from django.utils import timezone as tz

        now = tz.now()
        holder = ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(), user=user, status="pending_enrollment", granted_how="recovery",
            granted_at=now, created_at=now, updated_at=now,
        )
        from django.db import connection as db_connection

        with db_connection.cursor() as cursor:
            cursor.execute(
                "UPDATE protected_authority_holders SET status = 'active', activated_at = now(), "
                "totp_enrolled_at = now(), totp_secret_enc = %s WHERE holder_id = %s",
                (b"fixture-not-a-real-secret", holder.holder_id),
            )
        return holder

    def _enable_authority_gate(self, actor):
        self._grant_authority(actor)

        def fake(*, actor, operation, target_id, scope, current_password, code, now=None):
            return AuthorityAuthorization(
                actor_id=actor.user_id, operation=operation, target_id=target_id,
                scope=tuple(scope), issued_at=timezone.now(),
            )

        patcher = patch("apps.identity.account_views.authorize_protected_operation", side_effect=fake)
        patcher.start()
        self.addCleanup(patcher.stop)

    def _authorize_update(self, actor, target, role_code=None, status=None):
        return AuthorityAuthorization(
            actor_id=actor.user_id, operation=OPERATION_UPDATE, target_id=target.user_id,
            scope=update_scope(target, role_code, status), issued_at=timezone.now(),
        )

    def _login(self, user, password=None):
        return self._login_email(
            user.email,
            self.password if password is None else password,
        )

    def _login_challenge_only(self, user):
        """Start a login and leave its MFA challenge pending (no verification)."""
        with patch(
            "apps.identity.services._generate_otp_code",
            return_value=self.test_otp,
        ):
            return self.client.post(
                reverse("auth-login"),
                {"email": user.email, "password": self.password},
                format="json",
            )

    def _login_email(self, email, password):
        """Follow the real two-step flow: /auth/login/ then /auth/login/verify/.

        Returns the verify response (tokens and user) when a login-MFA challenge was issued, and
        otherwise the login response itself (for example 401 for bad credentials).
        """
        with patch(
            "apps.identity.services._generate_otp_code",
            return_value=self.test_otp,
        ):
            response = self.client.post(
                reverse("auth-login"),
                {"email": email, "password": password},
                format="json",
            )
        if response.status_code != 200:
            return response
        body = response.json()
        if body.get("purpose") != "login_mfa" or "challenge_id" not in body:
            return response
        return self.client.post(
            reverse("auth-login-verify"),
            {"challenge_id": body["challenge_id"], "otp": self.test_otp},
            format="json",
        )

    def _authenticate_client(self, access_token):
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {access_token}")

    @override_settings(
        SIMPLE_JWT={
            **settings.SIMPLE_JWT,
            "ACCESS_TOKEN_LIFETIME": timedelta(minutes=10),
            "REFRESH_TOKEN_LIFETIME": timedelta(days=7),
        }
    )
    def test_login_issues_ten_minute_access_and_seven_day_refresh_session(self):
        started_at = timezone.now()
        response = self._login(self.staff)
        finished_at = timezone.now()
        self.assertEqual(response.status_code, 200)

        body = response.json()
        access = AccessToken(body["access"])
        refresh = RefreshToken(body["refresh"])
        access_expires_at = datetime.fromtimestamp(
            access["exp"],
            tz=datetime_timezone.utc,
        )
        refresh_expires_at = datetime.fromtimestamp(
            refresh["exp"],
            tz=datetime_timezone.utc,
        )
        session = RefreshTokenSession.objects.get(jti=refresh["jti"])
        tolerance = timedelta(seconds=5)

        self.assertGreaterEqual(
            access_expires_at,
            started_at + timedelta(minutes=10) - tolerance,
        )
        self.assertLessEqual(
            access_expires_at,
            finished_at + timedelta(minutes=10) + tolerance,
        )
        self.assertGreaterEqual(
            session.expires_at,
            started_at + timedelta(days=7) - tolerance,
        )
        self.assertLessEqual(
            session.expires_at,
            finished_at + timedelta(days=7) + tolerance,
        )
        self.assertEqual(session.expires_at, refresh_expires_at)

    @override_settings(
        SIMPLE_JWT={
            **settings.SIMPLE_JWT,
            "ACCESS_TOKEN_LIFETIME": timedelta(minutes=10),
            "REFRESH_TOKEN_LIFETIME": timedelta(days=1),
        }
    )
    def test_refresh_lifetime_change_preserves_existing_expiry_and_rotates_sliding_window(self):
        login = self._login(self.staff)
        original_refresh = login.json()["refresh"]
        original_token = RefreshToken(original_refresh)
        original_session = RefreshTokenSession.objects.get(
            jti=original_token["jti"]
        )
        original_expiry = original_session.expires_at

        with override_settings(
            SIMPLE_JWT={
                **settings.SIMPLE_JWT,
                "ACCESS_TOKEN_LIFETIME": timedelta(minutes=10),
                "REFRESH_TOKEN_LIFETIME": timedelta(days=7),
            }
        ):
            rotated_at = timezone.now()
            response = self.client.post(
                reverse("auth-refresh"),
                {"refresh": original_refresh},
                format="json",
            )
            finished_at = timezone.now()

        self.assertEqual(response.status_code, 200)
        original_session.refresh_from_db()
        self.assertEqual(original_session.expires_at, original_expiry)
        self.assertIsNotNone(original_session.revoked_at)

        replacement = RefreshToken(response.json()["refresh"])
        replacement_session = RefreshTokenSession.objects.get(
            jti=replacement["jti"]
        )
        tolerance = timedelta(seconds=5)
        self.assertGreaterEqual(
            replacement_session.expires_at,
            rotated_at + timedelta(days=7) - tolerance,
        )
        self.assertLessEqual(
            replacement_session.expires_at,
            finished_at + timedelta(days=7) + tolerance,
        )
        self.assertEqual(
            replacement_session.expires_at,
            datetime.fromtimestamp(replacement["exp"], tz=datetime_timezone.utc),
        )

    def _emergency_recover(self, target, current_password=None, recovery_key=None):
        return self.client.post(
            reverse(
                "managed-user-emergency-recovery",
                kwargs={"user_id": target.user_id},
            ),
            {
                "current_password": (
                    self.password if current_password is None else current_password
                ),
                "recovery_key": (
                    self.recovery_key if recovery_key is None else recovery_key
                ),
                "confirm_target": True,
                "authority_code": "123456",
            },
            format="json",
        )

    def test_admin_and_staff_login_issue_safe_tokens_and_update_last_login(self):
        for user, expected_role in (
            (self.admin, "Admin"),
            (self.staff, "Staff"),
        ):
            response = self._login_email(user.email.upper(), self.password)
            self.assertEqual(response.status_code, 200)
            body = response.json()
            self.assertEqual(body["user"]["role"], expected_role)
            self.assertEqual(body["user"]["id"], str(user.pk))
            self.assertIn("access", body)
            self.assertIn("refresh", body)
            self.assertNotIn("password_hash", body)
            self.assertNotIn(self.password, response.content.decode())
            access_token = AccessToken(body["access"])
            self.assertEqual(access_token["user_id"], str(user.pk))
            self.assertNotIn("email", access_token)
            self.assertNotIn("role", access_token)
            self.assertNotIn("password_hash", access_token)

            user.refresh_from_db()
            self.assertIsNotNone(user.last_login_at)
            self.assertNotEqual(user.password_hash, self.password)
            self.assertTrue(verify_password(self.password, user.password_hash))

    def test_wrong_unknown_and_inactive_accounts_are_denied_generically(self):
        wrong_password = self._login(self.staff, password="wrong-password")
        unknown = self.client.post(
            reverse("auth-login"),
            {"email": "unknown@example.invalid", "password": "wrong-password"},
            format="json",
        )
        inactive = self._login(self.inactive)
        self.assertEqual(wrong_password.status_code, 401)
        self.assertEqual(unknown.status_code, 401)
        self.assertEqual(inactive.status_code, 401)
        self.assertEqual(wrong_password.json(), unknown.json())
        self.assertEqual(wrong_password.json(), inactive.json())
        case_insensitive_login = self._login_email(
            self.staff.email.upper(), self.password
        )
        self.assertEqual(case_insensitive_login.status_code, 200)
        self.assertEqual(
            case_insensitive_login.json()["user"]["id"],
            str(self.staff.user_id),
        )

    def test_last_login_is_set_only_by_completed_mfa_login(self):
        def last_login():
            return User.objects.get(pk=self.staff.pk).last_login_at

        self.assertIsNone(last_login())
        # Wrong password: no challenge, no timestamp.
        self.assertEqual(self._login(self.staff, password="wrong-password").status_code, 401)
        self.assertIsNone(last_login())
        # Challenge issued but not verified: no timestamp.
        started = self._login_challenge_only(self.staff)
        self.assertEqual(started.status_code, 200)
        self.assertIsNone(last_login())
        # Wrong OTP: no timestamp.
        wrong = self.client.post(
            reverse("auth-login-verify"),
            {"challenge_id": started.json()["challenge_id"], "otp": "000000"},
            format="json",
        )
        self.assertEqual(wrong.status_code, 401)
        self.assertIsNone(last_login())
        # Expired challenge: no timestamp.
        LoginMfaChallenge.objects.filter(
            challenge_id=started.json()["challenge_id"]
        ).update(expires_at=timezone.now() - timedelta(seconds=1))
        expired = self.client.post(
            reverse("auth-login-verify"),
            {"challenge_id": started.json()["challenge_id"], "otp": self.test_otp},
            format="json",
        )
        self.assertEqual(expired.status_code, 401)
        self.assertIsNone(last_login())
        # Successful MFA login sets it; refresh does not move it.
        completed = self._login(self.staff)
        self.assertEqual(completed.status_code, 200)
        stamped = last_login()
        self.assertIsNotNone(stamped)
        refreshed = self.client.post(
            reverse("auth-refresh"),
            {"refresh": completed.json()["refresh"]},
            format="json",
        )
        self.assertEqual(refreshed.status_code, 200)
        self.assertEqual(last_login(), stamped)

    def test_me_requires_authentication_and_returns_only_safe_current_identity(self):
        anonymous = self.client.get(reverse("auth-me"))
        self.assertEqual(anonymous.status_code, 401)

        for user, expected_role in ((self.admin, "Admin"), (self.staff, "Staff")):
            login = self._login(user)
            self._authenticate_client(login.json()["access"])
            response = self.client.get(reverse("auth-me"))
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["role"], expected_role)
            self.assertEqual(response.json()["status"], "active")
            self.assertNotIn("password_hash", response.json())
            self.assertNotIn(self.password, response.content.decode())

    def test_role_permissions_have_exact_admin_staff_and_operational_semantics(self):
        factory = APIRequestFactory()

        def request(view, user=None):
            current = factory.get("/test-only-permission-probe/")
            if user is not None:
                from rest_framework.test import force_authenticate

                force_authenticate(current, user=user)
            return view.as_view()(current)

        self.assertEqual(request(AdminPermissionProbe, self.admin).status_code, 200)
        self.assertEqual(request(AdminPermissionProbe, self.staff).status_code, 403)
        self.assertEqual(request(AdminPermissionProbe).status_code, 401)
        self.assertEqual(request(StaffPermissionProbe, self.staff).status_code, 200)
        self.assertEqual(request(StaffPermissionProbe, self.admin).status_code, 403)
        self.assertEqual(request(StaffPermissionProbe).status_code, 401)
        self.assertEqual(request(OperationalPermissionProbe, self.admin).status_code, 200)
        self.assertEqual(request(OperationalPermissionProbe, self.staff).status_code, 200)
        self.assertEqual(request(OperationalPermissionProbe).status_code, 401)

    def test_login_is_throttled(self):
        self.assertEqual(LoginView.throttle_scope, "auth_login")
        self.assertIn(
            CacheFailureSafeScopedRateThrottle,
            LoginView.throttle_classes,
        )
        cache.clear()
        with override_settings(
            REST_FRAMEWORK={
                **TEST_REST_FRAMEWORK,
                "DEFAULT_THROTTLE_RATES": {
                    **TEST_REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"],
                    "auth_login": "2/min",
                    "auth_refresh": "20/min",
                },
            }
        ):
            first = self.client.post(
                reverse("auth-login"),
                {"email": "missing-one@example.invalid", "password": "nope"},
                format="json",
            )
            second = self.client.post(
                reverse("auth-login"),
                {"email": "missing-two@example.invalid", "password": "nope"},
                format="json",
            )
            third = self.client.post(
                reverse("auth-login"),
                {"email": "missing-three@example.invalid", "password": "nope"},
                format="json",
            )
        self.assertEqual(first.status_code, 401)
        self.assertEqual(second.status_code, 401)
        self.assertEqual(third.status_code, 429)
        self.assertIn("Retry-After", third)

    def test_existing_access_token_observes_account_disable_and_role_change(self):
        login = self._login(self.staff)
        access = login.json()["access"]
        self._authenticate_client(access)

        self.staff.status = "inactive"
        self.staff.save(update_fields=["status"])
        disabled = self.client.get(reverse("auth-me"))
        self.assertEqual(disabled.status_code, 401)

        self.staff.status = "active"
        self.staff.role = self.admin_role
        self.staff.save(update_fields=["status", "role"])
        changed_role = self.client.get(reverse("auth-me"))
        self.assertEqual(changed_role.status_code, 200)
        self.assertEqual(changed_role.json()["role"], "Admin")

        request = APIRequestFactory().get(
            "/protected/",
            HTTP_AUTHORIZATION=f"Bearer {access}",
        )
        user, _token = DomainUserJWTAuthentication().authenticate(request)
        self.assertTrue(IsAdmin().has_permission(SimpleNamespace(user=user), None))
        self.assertFalse(IsStaff().has_permission(SimpleNamespace(user=user), None))

    def test_expired_access_token_is_rejected(self):
        token = AccessToken()
        token["user_id"] = str(self.staff.pk)
        token["token_type"] = "access"
        token["exp"] = int((timezone.now() - timedelta(seconds=1)).timestamp())
        self._authenticate_client(str(token))

        response = self.client.get(reverse("auth-me"))
        self.assertEqual(response.status_code, 401)

    def test_refresh_rotates_once_and_logout_revokes_the_refresh_token(self):
        login = self._login(self.staff)
        original_refresh = login.json()["refresh"]
        original_session = RefreshTokenSession.objects.get(
            jti=RefreshToken(original_refresh)["jti"]
        )

        refreshed = self.client.post(
            reverse("auth-refresh"),
            {"refresh": original_refresh},
            format="json",
        )
        self.assertEqual(refreshed.status_code, 200)
        self.assertNotEqual(refreshed.json()["refresh"], original_refresh)
        original_session.refresh_from_db()
        self.assertIsNotNone(original_session.revoked_at)

        reused = self.client.post(
            reverse("auth-refresh"),
            {"refresh": original_refresh},
            format="json",
        )
        self.assertEqual(reused.status_code, 401)

        new_refresh = refreshed.json()["refresh"]
        replacement_session = RefreshTokenSession.objects.get(
            jti=RefreshToken(new_refresh)["jti"]
        )
        self.assertIsNone(replacement_session.revoked_at)
        self._authenticate_client(refreshed.json()["access"])
        logged_out = self.client.post(
            reverse("auth-logout"),
            {"refresh": new_refresh},
            format="json",
        )
        self.assertEqual(logged_out.status_code, 205)
        replacement_session.refresh_from_db()
        self.assertIsNotNone(replacement_session.revoked_at)

        revoked = self.client.post(
            reverse("auth-refresh"),
            {"refresh": new_refresh},
            format="json",
        )
        self.assertEqual(revoked.status_code, 401)
        self.assertGreaterEqual(
            RefreshTokenSession.objects.filter(revoked_at__isnull=False).count(),
            2,
        )

    def test_refresh_rejects_malformed_and_disabled_user_tokens(self):
        malformed = self.client.post(
            reverse("auth-refresh"),
            {"refresh": "not-a-token"},
            format="json",
        )
        self.assertEqual(malformed.status_code, 401)

        login = self._login(self.staff)
        self.staff.status = "suspended"
        self.staff.save(update_fields=["status"])
        response = self.client.post(
            reverse("auth-refresh"),
            {"refresh": login.json()["refresh"]},
            format="json",
        )
        self.assertEqual(response.status_code, 401)

    def test_profile_is_authenticated_and_only_display_name_is_editable(self):
        anonymous = self.client.get(reverse("auth-me"))
        self.assertEqual(anonymous.status_code, 401)

        login = self._login(self.staff)
        self._authenticate_client(login.json()["access"])
        profile = self.client.get(reverse("auth-me"))
        self.assertEqual(profile.status_code, 200)
        self.assertEqual(profile.json()["mustChangePassword"], False)
        self.assertNotIn("password_hash", profile.json())

        updated = self.client.patch(
            reverse("auth-me"),
            {"display_name": "  Updated Staff  "},
            format="json",
        )
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json()["name"], "Updated Staff")
        for forbidden_field in ("email", "role", "status", "user_id"):
            response = self.client.patch(
                reverse("auth-me"),
                {"display_name": "Another Name", forbidden_field: "modified"},
                format="json",
            )
            self.assertEqual(response.status_code, 400)
        self.staff.refresh_from_db()
        self.assertEqual(self.staff.display_name, "Updated Staff")
        self.assertEqual(
            AuditLog.objects.filter(
                entity_id=self.staff.user_id,
                action="user_profile_updated",
            ).count(),
            1,
        )

    def test_admin_user_listing_creation_and_case_insensitive_email_uniqueness(self):
        self._enable_authority_gate(self.admin)
        anonymous = self.client.get(reverse("managed-user-list-create"))
        self.assertEqual(anonymous.status_code, 401)
        staff_login = self._login(self.staff)
        self._authenticate_client(staff_login.json()["access"])
        self.assertEqual(self.client.get(reverse("managed-user-list-create")).status_code, 403)

        admin_login = self._login(self.admin)
        self._authenticate_client(admin_login.json()["access"])
        listed = self.client.get(reverse("managed-user-list-create"))
        self.assertEqual(listed.status_code, 200)
        self.assertGreaterEqual(len(listed.json()["results"]), 2)
        self.assertNotIn("password_hash", listed.content.decode())

        for role in ("staff", "admin"):
            response = self.client.post(
                reverse("managed-user-list-create"),
                {
                    "display_name": f"New {role.title()}",
                    "email": f"New-{role}@Example.invalid",
                    "role": role,
                    "initial_password": "Temporary-Password-1!",
                },
                format="json",
            )
            self.assertEqual(response.status_code, 201)
            self.assertEqual(response.json()["role"], role)
            self.assertEqual(response.json()["status"], "active")
            self.assertFalse(response.json()["emailVerified"])
            self.assertIsNone(response.json()["emailVerifiedAt"])
            self.assertNotIn("password_hash", response.content.decode())
            created = User.objects.get(pk=response.json()["userId"])
            self.assertEqual(created.email, f"new-{role}@example.invalid")
            self.assertTrue(verify_password("Temporary-Password-1!", created.password_hash))
            verification_state = __import__(
                "apps.identity.models",
                fromlist=["UserEmailVerification"],
            ).UserEmailVerification.objects.get(user_id=created.user_id)
            self.assertFalse(verification_state.email_verified)

        duplicate = self.client.post(
            reverse("managed-user-list-create"),
            {
                "display_name": "Duplicate",
                "email": "NEW-STAFF@EXAMPLE.INVALID",
                "role": "staff",
                "initial_password": "Temporary-Password-1!",
            },
            format="json",
        )
        invalid_role = self.client.post(
            reverse("managed-user-list-create"),
            {
                "display_name": "Invalid Role",
                "email": "invalid-role@example.invalid",
                "role": "auditor",
                "initial_password": "Temporary-Password-1!",
            },
            format="json",
        )
        invalid_status = self.client.post(
            reverse("managed-user-list-create"),
            {
                "display_name": "Invalid Status",
                "email": "invalid-status@example.invalid",
                "role": "staff",
                "status": "deleted",
                "initial_password": "Temporary-Password-1!",
            },
            format="json",
        )
        self.assertEqual(duplicate.status_code, 400)
        self.assertEqual(invalid_role.status_code, 400)
        self.assertEqual(invalid_status.status_code, 400)

    def test_admin_account_updates_revoke_sessions_and_send_role_notification(self):
        self._enable_authority_gate(self.admin)
        target = self._create_user(self.staff_role, "managed-target")
        target_login = self._login(target)
        admin_login = self._login(self.admin)
        self._authenticate_client(admin_login.json()["access"])
        detail_url = reverse("managed-user-detail", kwargs={"user_id": target.user_id})

        self.assertEqual(self.client.get(detail_url).status_code, 200)
        updated = self.client.patch(
            detail_url,
            {"display_name": "Managed Target", "role": "admin"},
            format="json",
        )
        self.assertEqual(updated.status_code, 200)
        target.refresh_from_db()
        self.assertEqual(target.display_name, "Managed Target")
        self.assertEqual(target.role_code, "admin")
        session = RefreshTokenSession.objects.filter(user_id=target.user_id).first()
        self.assertIsNotNone(session.revoked_at)
        notification = Notification.objects.get(
            recipient_user_id=target.user_id,
            notification_type="account_role_changed",
        )
        self.assertIn("role", notification.message.lower())
        audit = AuditLog.objects.get(
            entity_id=target.user_id,
            action="user_role_changed",
        )
        self.assertEqual(audit.metadata, {"previous_role": "staff", "new_role": "admin"})

        pending_login = self._login_challenge_only(target)
        self.assertEqual(pending_login.status_code, 200, pending_login.content)
        pending_challenge = LoginMfaChallenge.objects.get(
            challenge_id=pending_login.json()["challenge_id"]
        )
        changed_email = self.client.patch(
            detail_url,
            {"email": "new-managed-target@example.invalid"},
            format="json",
        )
        self.assertEqual(changed_email.status_code, 200, changed_email.content)
        self.assertEqual(changed_email.json()["email"], "new-managed-target@example.invalid")
        self.assertFalse(changed_email.json()["emailVerified"])
        pending_challenge.refresh_from_db()
        self.assertIsNotNone(pending_challenge.invalidated_at)

        # The email change reset verification; mark the new address verified so login reaches MFA.
        target.refresh_from_db()
        UserEmailVerification.objects.filter(user_id=target.user_id).update(
            email_verified=True,
            verified_email=target.email,
            email_verified_at=timezone.now(),
        )
        active_login = self._login(target)
        self.assertEqual(active_login.status_code, 200)
        self.assertIn("access", active_login.json())
        status_session = RefreshTokenSession.objects.filter(
            user_id=target.user_id,
            revoked_at__isnull=True,
        ).first()
        self.assertIsNotNone(status_session)
        suspended = self.client.patch(
            detail_url,
            {"status": "suspended"},
            format="json",
        )
        self.assertEqual(suspended.status_code, 200)
        self.assertEqual(suspended.json()["status"], "suspended")
        status_session.refresh_from_db()
        self.assertIsNotNone(status_session.revoked_at)
        reactivated = self.client.patch(
            detail_url,
            {"status": "active"},
            format="json",
        )
        self.assertEqual(reactivated.status_code, 200)
        self.assertEqual(reactivated.json()["status"], "active")
        self.assertTrue(
            AuditLog.objects.filter(
                entity_id=target.user_id,
                action="user_suspended",
            ).exists()
        )
        self.assertTrue(
            AuditLog.objects.filter(
                entity_id=target.user_id,
                action="user_activated",
            ).exists()
        )
        deactivated = self.client.patch(
            detail_url,
            {"status": "inactive"},
            format="json",
        )
        self.assertEqual(deactivated.status_code, 200)
        self.assertTrue(
            AuditLog.objects.filter(
                entity_id=target.user_id,
                action="user_deactivated",
            ).exists()
        )

    def test_last_active_admin_and_self_administration_safeguards(self):
        self._enable_authority_gate(self.admin)
        holder_admin = self._create_user(self.admin_role, "authority-holder")
        self._grant_authority(holder_admin)
        with patch(
            "apps.identity.account_services._lock_active_admin_ids",
            return_value=[self.admin.user_id],
        ):
            with self.assertRaises(IdentityOperationError):
                update_managed_user(
                    actor=holder_admin,
                    user_id=self.admin.user_id,
                    role_code="staff",
                    authorization=self._authorize_update(holder_admin, self.admin, role_code="staff"),
                )
            for status in ("inactive", "suspended"):
                with self.assertRaises(IdentityOperationError):
                    update_managed_user(
                        actor=holder_admin,
                        user_id=self.admin.user_id,
                        status=status,
                        authorization=self._authorize_update(holder_admin, self.admin, status=status),
                    )

        other_admin = self._create_user(self.admin_role, "second-admin")
        demoted = update_managed_user(
            actor=self.admin,
            user_id=other_admin.user_id,
            role_code="staff",
            authorization=self._authorize_update(self.admin, other_admin, role_code="staff"),
        )
        self.assertEqual(demoted.role_code, "staff")
        self.assertGreaterEqual(
            User.objects.filter(status="active", role__role_code="admin").count(),
            1,
        )
        other_admin_for_status = self._create_user(self.admin_role, "third-admin")
        suspended_admin = update_managed_user(
            actor=self.admin,
            user_id=other_admin_for_status.user_id,
            status="suspended",
            authorization=self._authorize_update(self.admin, other_admin_for_status, status="suspended"),
        )
        self.assertEqual(suspended_admin.status, "suspended")

        admin_login = self._login(self.admin)
        self._authenticate_client(admin_login.json()["access"])
        url = reverse("managed-user-detail", kwargs={"user_id": self.admin.user_id})
        self.assertEqual(
            self.client.patch(url, {"role": "staff"}, format="json").status_code,
            400,
        )
        self.assertEqual(
            self.client.patch(url, {"status": "inactive"}, format="json").status_code,
            400,
        )
        self.assertEqual(
            self.client.post(
                reverse(
                    "managed-user-password-reset",
                    kwargs={"user_id": self.admin.user_id},
                ),
                {
                    "temporary_password": "Reset-Password-1!",
                    "confirm_temporary_password": "Reset-Password-1!",
                },
                format="json",
            ).status_code,
            400,
        )

    def test_self_password_change_hashes_password_revokes_sessions_and_audits_safely(self):
        login = self._login(self.staff)
        self._authenticate_client(login.json()["access"])
        wrong_password = self.client.post(
            reverse("auth-change-password"),
            {
                "current_password": "wrong-password",
                "new_password": "New-Password-Value-1!",
                "confirm_new_password": "New-Password-Value-1!",
            },
            format="json",
        )
        mismatch = self.client.post(
            reverse("auth-change-password"),
            {
                "current_password": self.password,
                "new_password": "New-Password-Value-1!",
                "confirm_new_password": "other-password-value",
            },
            format="json",
        )
        self.assertEqual(wrong_password.status_code, 400)
        self.assertEqual(mismatch.status_code, 400)

        changed = self.client.post(
            reverse("auth-change-password"),
            {
                "current_password": self.password,
                "new_password": "New-Password-Value-1!",
                "confirm_new_password": "New-Password-Value-1!",
            },
            format="json",
        )
        self.assertEqual(changed.status_code, 200)
        self.assertFalse(changed.json()["mustChangePassword"])
        self.staff.refresh_from_db()
        self.assertTrue(verify_password("New-Password-Value-1!", self.staff.password_hash))
        self.assertFalse(verify_password(self.password, self.staff.password_hash))
        self.assertFalse(
            RefreshTokenSession.objects.filter(
                user_id=self.staff.user_id,
                revoked_at__isnull=True,
            ).exists()
        )
        audit = AuditLog.objects.get(
            entity_id=self.staff.user_id,
            action="password_changed",
        )
        self.assertNotIn("New-Password-Value-1!", str(audit.metadata))
        self.assertNotIn(self.password, str(audit.metadata))
        self.assertEqual(self._login(self.staff, password="New-Password-Value-1!").status_code, 200)

    def test_admin_password_reset_forces_change_revokes_sessions_and_notifies_target(self):
        self._login(self.staff)
        self._login(self.staff)
        admin_login = self._login(self.admin)
        self._authenticate_client(admin_login.json()["access"])
        reset_url = reverse(
            "managed-user-password-reset",
            kwargs={"user_id": self.staff.user_id},
        )
        temporary_password = "Temporary-New-Password-1!"
        response = self.client.post(
            reset_url,
            {
                "temporary_password": temporary_password,
                "confirm_temporary_password": temporary_password,
            },
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertNotIn(temporary_password, response.content.decode())
        self.staff.refresh_from_db()
        self.assertTrue(self.staff.must_change_password)
        self.assertTrue(verify_password(temporary_password, self.staff.password_hash))
        self.assertFalse(
            RefreshTokenSession.objects.filter(
                user_id=self.staff.user_id,
                revoked_at__isnull=True,
            ).exists()
        )
        notification = Notification.objects.get(
            recipient_user_id=self.staff.user_id,
            notification_type="password_reset_by_admin",
        )
        self.assertIn("must change", notification.message.lower())
        self.assertNotIn(temporary_password, notification.message)
        audit = AuditLog.objects.get(
            entity_id=self.staff.user_id,
            action="password_reset_by_admin",
        )
        self.assertEqual(audit.metadata, {"temporary_password_required": True})
        self.assertNotIn(temporary_password, str(audit.metadata))

        staff_login = self._login(self.staff, password=temporary_password)
        self.assertTrue(staff_login.json()["user"]["mustChangePassword"])
        self._authenticate_client(staff_login.json()["access"])
        self.assertEqual(self.client.get(reverse("operational-mpa-list")).status_code, 401)
        # A must-change session may only read its own account, change the password and log out (authentication.py allow-list).
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 200)
        forced_change = self.client.post(
            reverse("auth-change-password"),
            {
                "current_password": temporary_password,
                "new_password": "Permanent-New-Password-1!",
                "confirm_new_password": "Permanent-New-Password-1!",
            },
            format="json",
        )
        self.assertEqual(forced_change.status_code, 200)
        self.assertFalse(forced_change.json()["mustChangePassword"])
        self.assertFalse(
            RefreshTokenSession.objects.filter(
                user_id=self.staff.user_id,
                revoked_at__isnull=True,
            ).exists()
        )
        self.assertEqual(
            self._login(self.staff, password="Permanent-New-Password-1!").status_code,
            200,
        )

    @override_settings(
        EMERGENCY_RECOVERY_KEY_HASH=hash_password("integration-test-only-recovery-key")
    )
    def test_admin_to_admin_reset_no_longer_accepts_the_recovery_key_and_needs_authority(self):
        target = self._create_user(self.admin_role, "recovery-admin")
        original_hash = target.password_hash
        self._authenticate_client(self._login(self.admin).json()["access"])
        reset_url = reverse("managed-user-password-reset", kwargs={"user_id": target.user_id})
        base_payload = {
            "temporary_password": "Recovery-Password-1!",
            "confirm_temporary_password": "Recovery-Password-1!",
        }
        # The retired credentials are rejected outright, so a configured recovery key can never substitute.
        for retired in ({"recovery_key": self.recovery_key}, {"current_password": self.password}):
            response = self.client.post(reset_url, {**base_payload, **retired}, format="json")
            self.assertEqual(response.status_code, 400)
        # (Denial of an Admin without authority runs the real gate, which refuses to run inside this
        # class's wrapping transaction; it is tested in test_authority_enforcement.py.)
        target.refresh_from_db()
        self.assertEqual(target.password_hash, original_hash)
        self.assertFalse(target.must_change_password)

    @override_settings(EMERGENCY_RECOVERY_KEY_HASH="")
    def test_admin_reset_does_not_depend_on_the_recovery_key_configuration(self):
        target = self._create_user(self.admin_role, "missing-key-target")
        original_hash = target.password_hash
        self._authenticate_client(self._login(self.admin).json()["access"])
        reset_url = reverse("managed-user-password-reset", kwargs={"user_id": target.user_id})
        payload = {
            "temporary_password": "Recovery-Password-1!",
            "confirm_temporary_password": "Recovery-Password-1!",
            "authority_password": self.password,
            "authority_code": "123456",
        }
        # With authority (double for the TOTP step; the real gate is tested in test_authority_enforcement)
        # the reset works although no recovery key is configured, or the configured value is malformed.
        self._enable_authority_gate(self.admin)
        with override_settings(EMERGENCY_RECOVERY_KEY_HASH="malformed-encoded-recovery-hash"):
            response = self.client.post(reset_url, payload, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        target.refresh_from_db()
        self.assertTrue(target.must_change_password)
        self.assertNotEqual(target.password_hash, original_hash)

    @override_settings(
        EMERGENCY_RECOVERY_KEY_HASH=hash_password("integration-test-only-recovery-key")
    )
    def test_admin_to_admin_reset_allows_active_sessions_and_revokes_all_refresh_sessions(self):
        self._enable_authority_gate(self.admin)
        target = self._create_user(self.admin_role, "recovery-admin")
        first_login = self._login(target)
        second_login = self._login(target)
        self.assertEqual(first_login.status_code, 200)
        self.assertEqual(second_login.status_code, 200)
        self.assertEqual(
            RefreshTokenSession.objects.filter(
                user_id=target.user_id,
                revoked_at__isnull=True,
                expires_at__gt=timezone.now(),
            ).count(),
            2,
        )
        self._authenticate_client(self._login(self.admin).json()["access"])
        temporary_password = "Recovery-Password-1!"
        response = self.client.post(
            reverse(
                "managed-user-password-reset",
                kwargs={"user_id": target.user_id},
            ),
            {
                "temporary_password": temporary_password,
                "confirm_temporary_password": temporary_password,
                "authority_password": self.password,
                "authority_code": "123456",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertNotIn(temporary_password, response.content.decode())
        target.refresh_from_db()
        self.assertTrue(target.must_change_password)
        self.assertTrue(verify_password(temporary_password, target.password_hash))
        self.assertFalse(
            RefreshTokenSession.objects.filter(
                user_id=target.user_id,
                revoked_at__isnull=True,
            ).exists()
        )

        # Access tokens are bound to their refresh session, which the reset revoked (identity README).
        self._authenticate_client(first_login.json()["access"])
        profile = self.client.get(reverse("auth-me"))
        self.assertEqual(profile.status_code, 401)
        self.assertEqual(
            self.client.get(reverse("operational-mpa-list")).status_code,
            401,
        )
        self.client.credentials()
        self.assertEqual(
            self.client.post(
                reverse("auth-refresh"),
                {"refresh": second_login.json()["refresh"]},
                format="json",
            ).status_code,
            401,
        )

        audit = AuditLog.objects.get(
            entity_id=target.user_id,
            action="admin_password_reset",
        )
        self.assertEqual(audit.actor_user_id, self.admin.user_id)
        self.assertEqual(
            audit.metadata,
            {
                "target_role": "Admin",
                "authority_authorized": True,
                "temporary_password_required": True,
            },
        )
        notice = Notification.objects.get(
            recipient_user_id=target.user_id,
            notification_type="password_reset_by_admin",
        )
        for secret in (
            self.password,
            self.recovery_key,
            temporary_password,
            first_login.json()["access"],
            second_login.json()["refresh"],
        ):
            self.assertNotIn(secret, str(audit.metadata))
            self.assertNotIn(secret, notice.message)

    def test_admin_password_reset_throttle_only_applies_to_admin_targets(self):
        self._enable_authority_gate(self.admin)
        target_admin = self._create_user(self.admin_role, "throttled-admin")
        target_staff = self._create_user(self.staff_role, "unthrottled-staff")
        self._authenticate_client(self._login(self.admin).json()["access"])
        cache.clear()
        rates = {
            **TEST_REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"],
            "admin_password_reset": "2/min",
        }
        with override_settings(
            REST_FRAMEWORK={**TEST_REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": rates}
        ):
            payload = {
                "temporary_password": "Temporary-Reset-Password-1!",
                "confirm_temporary_password": "Temporary-Reset-Password-1!",
                "authority_password": "wrong-current-password",
                "authority_code": "000000",
            }
            admin_url = reverse(
                "managed-user-password-reset",
                kwargs={"user_id": target_admin.user_id},
            )
            first = self.client.post(admin_url, payload, format="json")
            second = self.client.post(admin_url, payload, format="json")
            limited = self.client.post(admin_url, payload, format="json")
            self.assertEqual(first.status_code, 200)
            self.assertEqual(second.status_code, 200)
            self.assertEqual(limited.status_code, 429)
            self.assertIn("Retry-After", limited)

            staff_url = reverse(
                "managed-user-password-reset",
                kwargs={"user_id": target_staff.user_id},
            )
            staff_reset = self.client.post(
                staff_url,
                {
                    "temporary_password": "Temporary-Reset-Password-1!",
                    "confirm_temporary_password": "Temporary-Reset-Password-1!",
                },
                format="json",
            )
            self.assertEqual(staff_reset.status_code, 200)

    @override_settings(
        EMERGENCY_RECOVERY_KEY_HASH=hash_password("integration-test-only-recovery-key")
    )
    def test_admin_password_reset_rejects_self_staff_actor_and_anonymous_actor(self):
        payload = {
            "temporary_password": "Temporary-Reset-Password-1!",
            "confirm_temporary_password": "Temporary-Reset-Password-1!",
            "authority_password": self.password,
            "authority_code": "123456",
        }
        self_target_url = reverse(
            "managed-user-password-reset",
            kwargs={"user_id": self.admin.user_id},
        )
        self._authenticate_client(self._login(self.admin).json()["access"])
        self_reset = self.client.post(self_target_url, payload, format="json")
        self.assertEqual(self_reset.status_code, 400)
        self.assertIn("You cannot reset your own password", self_reset.content.decode())

        staff_target = self._create_user(self.staff_role, "reset-auth-staff-target")
        staff_target_url = reverse(
            "managed-user-password-reset",
            kwargs={"user_id": staff_target.user_id},
        )
        self.client.credentials()
        anonymous = self.client.post(
            staff_target_url,
            {
                "temporary_password": "Temporary-Reset-Password-1!",
                "confirm_temporary_password": "Temporary-Reset-Password-1!",
            },
            format="json",
        )
        self.assertEqual(anonymous.status_code, 401)

        self._authenticate_client(self._login(self.staff).json()["access"])
        staff_actor = self.client.post(
            staff_target_url,
            {
                "temporary_password": "Temporary-Reset-Password-1!",
                "confirm_temporary_password": "Temporary-Reset-Password-1!",
            },
            format="json",
        )
        self.assertEqual(staff_actor.status_code, 403)

    @override_settings(
        EMERGENCY_RECOVERY_KEY_HASH=hash_password("integration-test-only-recovery-key"),
        SIMPLE_JWT={
            **settings.SIMPLE_JWT,
            "ACCESS_TOKEN_LIFETIME": timedelta(minutes=10),
            "REFRESH_TOKEN_LIFETIME": timedelta(days=7),
        },
    )
    def test_emergency_recovery_suspends_target_revokes_sessions_and_forces_password_change(self):
        self._enable_authority_gate(self.admin)
        target = self._create_user(self.admin_role, "emergency-target")
        observer_admin = self._create_user(self.admin_role, "emergency-observer")
        target_first_login = self._login(target)
        target_second_login = self._login(target)
        self.assertEqual(target_first_login.status_code, 200)
        self.assertEqual(target_second_login.status_code, 200)

        self._authenticate_client(self._login(self.admin).json()["access"])
        recovery_started_at = timezone.now()
        response = self._emergency_recover(target)
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        temporary_password = body["temporary_password"]
        self.assertEqual(body["target"]["status"], "suspended")
        self.assertIn("temporary_password", body)
        self.assertNotIn(self.password, response.content.decode())
        self.assertNotIn(self.recovery_key, response.content.decode())
        self.assertNotIn("recovery_key_hash", response.content.decode())
        self.assertNotIn(target_first_login.json()["access"], response.content.decode())
        self.assertNotIn(target_second_login.json()["access"], response.content.decode())
        self.assertNotIn(target_second_login.json()["refresh"], response.content.decode())
        target.refresh_from_db()
        self.assertEqual(target.status, "suspended")
        self.assertTrue(target.must_change_password)
        self.assertTrue(verify_password(temporary_password, target.password_hash))
        self.assertNotEqual(target.password_hash, temporary_password)
        self.assertFalse(
            RefreshTokenSession.objects.filter(
                user_id=target.user_id,
                revoked_at__isnull=True,
            ).exists()
        )
        self.assertGreaterEqual(
            User.objects.filter(status="active", role__role_code="admin").count(),
            1,
        )

        self._authenticate_client(target_first_login.json()["access"])
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)
        self.assertEqual(
            self.client.post(
                reverse("auth-refresh"),
                {"refresh": target_second_login.json()["refresh"]},
                format="json",
            ).status_code,
            401,
        )
        self.assertEqual(self._login(target, temporary_password).status_code, 401)

        audit = AuditLog.objects.get(
            entity_id=target.user_id,
            action="admin_emergency_recovery",
            status="Success",
        )
        self.assertEqual(audit.actor_user_id, self.admin.user_id)
        self.assertEqual(audit.severity, "high")
        self.assertEqual(str(audit.ip_address), "127.0.0.1")
        self.assertEqual(
            set(audit.metadata),
            {"result", "reason", "reactivation_not_before"},
        )
        self.assertEqual(audit.metadata["result"], "success")
        self.assertEqual(audit.metadata["reason"], "recovery_completed")
        self.assertIsInstance(audit.metadata["reactivation_not_before"], str)
        reactivation_not_before = datetime.fromisoformat(
            audit.metadata["reactivation_not_before"]
        )
        recovery_safety_window = (
            reactivation_not_before - recovery_started_at
        ).total_seconds()
        self.assertAlmostEqual(
            recovery_safety_window,
            settings.SIMPLE_JWT["ACCESS_TOKEN_LIFETIME"].total_seconds(),
            delta=2,
        )
        self.assertLess(
            recovery_safety_window,
            settings.SIMPLE_JWT["REFRESH_TOKEN_LIFETIME"].total_seconds(),
        )
        target_notice = Notification.objects.get(
            recipient_user_id=target.user_id,
            notification_type="admin_emergency_recovery",
        )
        self.assertIn("remains suspended", target_notice.message)
        self.assertNotIn(temporary_password, target_notice.message)
        observer_notice = Notification.objects.get(
            recipient_user_id=observer_admin.user_id,
            notification_type="admin_emergency_recovery",
        )
        self.assertNotIn(temporary_password, observer_notice.message)
        self.assertFalse(
            Notification.objects.filter(
                recipient_user_id=self.admin.user_id,
                notification_type="admin_emergency_recovery",
            ).exists()
        )
        for secret in (
            self.password,
            self.recovery_key,
            temporary_password,
            target_first_login.json()["access"],
            target_second_login.json()["refresh"],
        ):
            self.assertNotIn(secret, str(audit.metadata))
            self.assertNotIn(secret, target_notice.message)
            self.assertNotIn(secret, observer_notice.message)

        self._authenticate_client(self._login(self.admin).json()["access"])
        target_url = reverse("managed-user-detail", kwargs={"user_id": target.user_id})
        early_reactivation = self.client.patch(
            target_url,
            {"status": "active"},
            format="json",
        )
        self.assertEqual(early_reactivation.status_code, 400)
        made_inactive = self.client.patch(
            target_url,
            {"status": "inactive"},
            format="json",
        )
        self.assertEqual(made_inactive.status_code, 200)
        with override_settings(
            SIMPLE_JWT={
                **settings.SIMPLE_JWT,
                "ACCESS_TOKEN_LIFETIME": timedelta(seconds=1),
            }
        ):
            early_reactivation_after_config_change = self.client.patch(
                target_url,
                {"status": "active"},
                format="json",
            )
        self.assertEqual(early_reactivation_after_config_change.status_code, 400)
        audit.metadata["reactivation_not_before"] = (
            timezone.now() - timedelta(seconds=1)
        ).isoformat()
        audit.save(update_fields=["metadata"])
        reactivated = self.client.patch(
            target_url,
            {"status": "active"},
            format="json",
        )
        self.assertEqual(reactivated.status_code, 200)
        self.assertEqual(reactivated.json()["status"], "active")
        cache.clear()
        expired_access = AccessToken(target_first_login.json()["access"])
        expired_access.set_exp(lifetime=-timedelta(seconds=1))
        self._authenticate_client(str(expired_access))
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 401)
        target_login = self._login(target, temporary_password)
        self.assertEqual(target_login.status_code, 200)
        self.assertTrue(target_login.json()["user"]["mustChangePassword"])
        self._authenticate_client(target_login.json()["access"])
        self.assertEqual(self.client.get(reverse("auth-me")).status_code, 200)
        self.assertEqual(
            self.client.get(reverse("operational-mpa-list")).status_code,
            401,
        )
        changed = self.client.post(
            reverse("auth-change-password"),
            {
                "current_password": temporary_password,
                "new_password": "Emergency-New-Password-1!",
                "confirm_new_password": "Emergency-New-Password-1!",
            },
            format="json",
        )
        self.assertEqual(changed.status_code, 200)
        self.assertFalse(changed.json()["mustChangePassword"])

    @override_settings(
        EMERGENCY_RECOVERY_KEY_HASH=hash_password("integration-test-only-recovery-key")
    )
    def test_emergency_recovery_authorization_targets_and_confirmation(self):
        target = self._create_user(self.admin_role, "emergency-auth-target")
        staff_login = self._login(self.staff)
        self._authenticate_client(staff_login.json()["access"])
        self.assertEqual(self._emergency_recover(target).status_code, 403)

        self.client.credentials()
        self.assertEqual(self._emergency_recover(target).status_code, 401)

        cache.clear()
        self._authenticate_client(self._login(self.admin).json()["access"])
        self.assertEqual(self._emergency_recover(self.admin).status_code, 400)
        self.assertEqual(self._emergency_recover(self.staff).status_code, 400)
        missing_confirmation = self.client.post(
            reverse(
                "managed-user-emergency-recovery",
                kwargs={"user_id": target.user_id},
            ),
            {
                "current_password": self.password,
                "recovery_key": self.recovery_key,
                "confirm_target": False,
            },
            format="json",
        )
        self.assertEqual(missing_confirmation.status_code, 400)
        cache.clear()
        unknown_field = self.client.post(
            reverse(
                "managed-user-emergency-recovery",
                kwargs={"user_id": target.user_id},
            ),
            {
                "current_password": self.password,
                "recovery_key": self.recovery_key,
                "confirm_target": True,
                "recovery_key_hash": "must-not-be-accepted",
            },
            format="json",
        )
        self.assertEqual(unknown_field.status_code, 400)

    @override_settings(
        EMERGENCY_RECOVERY_KEY_HASH=hash_password("integration-test-only-recovery-key")
    )
    def test_emergency_recovery_uses_generic_credential_errors_and_audits_without_secrets(self):
        self._enable_authority_gate(self.admin)
        target = self._create_user(self.admin_role, "emergency-credential-target")
        self._authenticate_client(self._login(self.admin).json()["access"])
        wrong_password = self._emergency_recover(target, current_password="wrong-password")
        wrong_key = self._emergency_recover(target, recovery_key="wrong-recovery-key")
        self.assertEqual(wrong_password.status_code, 400)
        self.assertEqual(wrong_key.status_code, 400)
        self.assertEqual(wrong_password.json(), wrong_key.json())
        for response in (wrong_password, wrong_key):
            self.assertNotIn("wrong-password", response.content.decode())
            self.assertNotIn("wrong-recovery-key", response.content.decode())
            self.assertNotIn(self.password, response.content.decode())
            self.assertNotIn(self.recovery_key, response.content.decode())

        failures = AuditLog.objects.filter(
            entity_id=target.user_id,
            action="admin_emergency_recovery",
            status="Failure",
        )
        self.assertEqual(failures.count(), 2)
        for event in failures:
            self.assertEqual(event.metadata, {
                "result": "failure",
                "reason": "credentials_invalid",
            })
            self.assertNotIn(self.password, str(event.metadata))
            self.assertNotIn(self.recovery_key, str(event.metadata))

    def test_emergency_recovery_fails_closed_for_missing_or_malformed_key_hash(self):
        target = self._create_user(self.admin_role, "emergency-config-target")
        self._authenticate_client(self._login(self.admin).json()["access"])
        for encoded_hash in (
            "",
            "not-a-django-password-hash",
            "pbkdf2_sha256$broken",
        ):
            with self.subTest(encoded_hash=bool(encoded_hash)):
                with override_settings(EMERGENCY_RECOVERY_KEY_HASH=encoded_hash):
                    response = self._emergency_recover(target)
                self.assertEqual(response.status_code, 400)
                self.assertEqual(
                    response.json(),
                    {"detail": "Emergency recovery is unavailable."},
                )
                self.assertNotIn(self.recovery_key, response.content.decode())
        target.refresh_from_db()
        self.assertEqual(target.status, "active")
        self.assertEqual(
            AuditLog.objects.filter(
                entity_id=target.user_id,
                action="admin_emergency_recovery",
                status="Failure",
            ).count(),
            3,
        )

    def test_emergency_recovery_rechecks_actor_status_and_forced_password_state(self):
        target = self._create_user(self.admin_role, "emergency-actor-target")
        admin_login = self._login(self.admin)
        access_token = admin_login.json()["access"]
        self._authenticate_client(access_token)
        self.admin.status = "inactive"
        self.admin.save(update_fields=["status"])
        self.assertEqual(self._emergency_recover(target).status_code, 401)

        self.admin.status = "active"
        self.admin.save(update_fields=["status"])
        self.admin.status = "suspended"
        self.admin.save(update_fields=["status"])
        self.assertEqual(self._emergency_recover(target).status_code, 401)

        self.admin.status = "active"
        self.admin.must_change_password = True
        self.admin.save(update_fields=["status", "must_change_password"])
        self._authenticate_client(access_token)
        self.assertEqual(self._emergency_recover(target).status_code, 401)

    @override_settings(
        EMERGENCY_RECOVERY_KEY_HASH=hash_password("integration-test-only-recovery-key")
    )
    def test_emergency_recovery_replay_is_rejected_and_throttle_is_scoped(self):
        self._enable_authority_gate(self.admin)
        target = self._create_user(self.admin_role, "emergency-replay-target")
        self._authenticate_client(self._login(self.admin).json()["access"])
        first = self._emergency_recover(target)
        second = self._emergency_recover(target)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 400)
        self.assertNotIn("temporary_password", second.json())
        self.assertEqual(
            AuditLog.objects.filter(
                entity_id=target.user_id,
                action="admin_emergency_recovery",
                status="Success",
            ).count(),
            1,
        )

        throttle_target = self._create_user(self.admin_role, "emergency-throttle-target")
        cache.clear()
        attempts = [
            self._emergency_recover(throttle_target, recovery_key="invalid")
            for _ in range(4)
        ]
        self.assertEqual([response.status_code for response in attempts], [400, 400, 400, 429])


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class PermanentUserDeletionIntegrationTests(TestCase):
    password = "permanent-delete-admin-password"

    def setUp(self):
        cache.clear()
        self.settings_override = override_settings(REST_FRAMEWORK=TEST_REST_FRAMEWORK)
        self.settings_override.enable()
        self.addCleanup(self.settings_override.disable)
        self.admin_role = Role.objects.get(role_code="admin")
        self.staff_role = Role.objects.get(role_code="staff")
        self.admin = self._create_user(self.admin_role, "deleting-admin")
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)

    def _create_user(
        self,
        role,
        name,
        email=None,
        status="active",
        must_change=False,
        password=None,
    ):
        return User.objects.create(
            user_id=uuid.uuid4(),
            role=role,
            email=email or f"{name}-{uuid.uuid4().hex[:8]}@example.invalid",
            display_name=name,
            password_hash=hash_password(password or self.password),
            status=status,
            must_change_password=must_change,
            created_at=timezone.now(),
            updated_at=timezone.now(),
        )

    # Deleting an Admin now needs Protected Authority. The real gate (password + TOTP, holder states,
    # fail-closed rules) is tested in test_authority_enforcement.py; here an ACTIVE holder row exists (database
    # rules still apply) and only the TOTP/password step is replaced by a double.
    def _enable_authority_gate(self, actor):
        now = timezone.now()
        holder = ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(), user=actor, status="pending_enrollment", granted_how="recovery",
            granted_at=now, created_at=now, updated_at=now,
        )
        from django.db import connection as db_connection

        with db_connection.cursor() as cursor:
            cursor.execute(
                "UPDATE protected_authority_holders SET status = 'active', activated_at = now(), "
                "totp_enrolled_at = now(), totp_secret_enc = %s WHERE holder_id = %s",
                (b"fixture-not-a-real-secret", holder.holder_id),
            )

        def fake(*, actor, operation, target_id, scope, current_password, code, now=None):
            return AuthorityAuthorization(
                actor_id=actor.user_id, operation=operation, target_id=target_id,
                scope=tuple(scope), issued_at=timezone.now(),
            )

        patcher = patch("apps.identity.account_views.authorize_protected_operation", side_effect=fake)
        patcher.start()
        self.addCleanup(patcher.stop)

    def _delete(self, target, password=None):
        return self.client.delete(
            reverse("managed-user-detail", kwargs={"user_id": target.user_id}),
            {
                "current_password": self.password if password is None else password,
            },
            format="json",
        )

    def test_wrong_acting_admin_password_is_rejected(self):
        target = self._create_user(self.staff_role, "delete-target")

        wrong_password = self._delete(target, password="not-the-admin-password")
        self.assertEqual(wrong_password.status_code, 400)
        self.assertTrue(User.objects.filter(pk=target.pk).exists())

    def test_delete_requires_current_password(self):
        target = self._create_user(self.staff_role, "delete-body-target")
        url = reverse("managed-user-detail", kwargs={"user_id": target.user_id})

        missing_password = self.client.delete(url, {}, format="json")

        self.assertEqual(missing_password.status_code, 400)
        self.assertTrue(User.objects.filter(pk=target.pk).exists())

    def test_correct_admin_password_deletes_without_email_confirmation(self):
        target = self._create_user(
            self.staff_role,
            "delete-without-email-confirmation",
        )

        response = self._delete(target)

        self.assertEqual(response.status_code, 204)
        self.assertIsNotNone(User.objects.get(pk=target.pk).deleted_at)  # soft removal: the row stays for attribution

    def test_staff_and_restricted_admin_cannot_delete_accounts(self):
        target = self._create_user(self.staff_role, "delete-target")
        restricted_actors = (
            self._create_user(self.staff_role, "staff-delete-actor"),
            self._create_user(
                self.admin_role,
                "restricted-delete-actor",
                must_change=True,
            ),
            self._create_user(
                self.admin_role,
                "inactive-delete-actor",
                status="inactive",
            ),
            self._create_user(
                self.admin_role,
                "suspended-delete-actor",
                status="suspended",
            ),
        )
        for actor in restricted_actors:
            with self.subTest(role=actor.role_code, status=actor.status):
                self.client.force_authenticate(user=actor)
                self.assertEqual(self._delete(target).status_code, 403)
        self.assertTrue(User.objects.filter(pk=target.pk).exists())

    def test_admin_cannot_delete_self(self):
        response = self._delete(self.admin)

        self.assertEqual(response.status_code, 400)
        self.assertTrue(User.objects.filter(pk=self.admin.pk).exists())

    def test_deleting_another_admin_preserves_the_acting_admin(self):
        self._enable_authority_gate(self.admin)
        target = self._create_user(self.admin_role, "another-admin")

        response = self._delete(target)

        self.assertEqual(response.status_code, 204)
        self.assertTrue(
            User.objects.filter(
                pk=self.admin.pk,
                status="active",
                must_change_password=False,
                role__role_code="admin",
            ).exists()
        )

    def test_last_active_admin_guard_blocks_deletion(self):
        from .account_services import permanently_delete_managed_user

        self._enable_authority_gate(self.admin)
        target = self._create_user(self.admin_role, "last-admin-target")
        authorization = AuthorityAuthorization(
            actor_id=self.admin.user_id, operation=OPERATION_DELETE, target_id=target.user_id,
            scope=DELETE_SCOPE, issued_at=timezone.now(),
        )
        with patch("apps.identity.account_services.User.objects.filter") as filter_users:
            filter_users.return_value.exclude.return_value.exists.return_value = False
            with self.assertRaisesMessage(IdentityOperationError, "last active usable Admin"):
                permanently_delete_managed_user(
                    actor_id=self.admin.user_id, user_id=target.user_id,
                    current_password=self.password, authorization=authorization,
                )
        self.assertTrue(User.objects.filter(pk=target.pk).exists())

    def test_domain_history_does_not_block_removal_and_is_preserved(self):
        target = self._create_user(self.staff_role, "domain-history-target")
        mpa = Mpa.objects.create(
            mpa_id=uuid.uuid4(),
            name="Deletion safety MPA",
            mpa_type="marine sanctuary",
            status="active",
            created_by=target,
            created_at=timezone.now(),
            updated_at=timezone.now(),
        )

        response = self._delete(target)

        self.assertEqual(response.status_code, 204)
        self.assertIsNotNone(User.objects.get(pk=target.pk).deleted_at)
        self.assertTrue(Mpa.objects.filter(pk=mpa.pk, created_by=target).exists())

    def test_audit_history_does_not_block_removal_and_is_preserved(self):
        target = self._create_user(
            self.staff_role,
            "real-history-target",
            email="staff.member@example.com",
        )
        audit = AuditLog.objects.create(
            audit_log_id=uuid.uuid4(),
            actor_user=target,
            action="mpa_created",
            entity_type="mpa",
            entity_id=uuid.uuid4(),
            status="Success",
            created_at=timezone.now(),
        )

        response = self._delete(target)

        self.assertEqual(response.status_code, 204)
        self.assertIsNotNone(User.objects.get(pk=target.pk).deleted_at)
        self.assertTrue(AuditLog.objects.filter(pk=audit.pk, actor_user=target).exists())

    def test_removal_revokes_sessions_and_challenges_but_keeps_notifications_and_audit(self):
        target = self._create_user(
            self.staff_role,
            "mfa-delete-target",
            password="distinct-target-password",
        )
        session_id = f"delete-session-{uuid.uuid4().hex}"
        RefreshTokenSession.objects.create(
            jti=session_id,
            user_id=target.user_id,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        challenge = LoginMfaChallenge.objects.create(
            challenge_id=uuid.uuid4(),
            user_id=target.user_id,
            purpose="login_mfa",
            otp_hash="not-a-usable-otp",
            expires_at=timezone.now() + timedelta(minutes=5),
        )
        UserEmailVerification.objects.create(user_id=target.user_id)
        notification = Notification.objects.create(
            notification_id=uuid.uuid4(),
            recipient_user=target,
            notification_type="account_role_changed",
            title="Test notification",
            message="Test-only account notification.",
            is_read=False,
            created_at=timezone.now(),
        )
        audit = AuditLog.objects.create(
            audit_log_id=uuid.uuid4(),
            actor_user=self.admin,
            action="user_deactivated",
            entity_type="user",
            entity_id=target.user_id,
            status="Success",
            created_at=timezone.now(),
        )
        access = AccessToken()
        access["user_id"] = str(target.user_id)
        access["session_jti"] = session_id

        response = self._delete(target)

        self.assertEqual(response.status_code, 204)
        removed = User.objects.get(pk=target.pk)
        self.assertIsNotNone(removed.deleted_at)
        self.assertIsNone(removed.password_hash)
        self.assertFalse(RefreshTokenSession.objects.filter(user_id=target.user_id, revoked_at__isnull=True).exists())
        challenge.refresh_from_db()
        self.assertIsNotNone(challenge.invalidated_at)
        self.assertTrue(Notification.objects.filter(pk=notification.pk).exists())
        self.assertTrue(AuditLog.objects.filter(pk=audit.pk).exists())
        deletion_audit = AuditLog.objects.get(
            action="user_permanently_deleted",
            entity_type="user",
            entity_id=target.user_id,
        )
        self.assertEqual(deletion_audit.actor_user_id, self.admin.user_id)

        access_client = APIClient()
        access_client.credentials(HTTP_AUTHORIZATION=f"Bearer {access}")
        self.assertEqual(access_client.get(reverse("auth-me")).status_code, 401)
