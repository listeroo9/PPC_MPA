"""Refresh-token replay protection (Claude Red F2). Isolated test_ database only; all values are synthetic.

A login's refresh tokens form a family (the first token's jti, then ``<family>.<random>`` for each rotation). An already-rotated token
is always refused and never issues credentials. Outside a short grace window, presenting it revokes that one login's family (its
current refresh token and, through it, its access tokens). Other logins and unrelated revocations are unaffected.
"""

import os
import re
import threading
import unittest
import uuid
from datetime import timedelta

from django.conf import settings
from django.core import mail
from django.core.cache import cache
from django.db import connection, connections
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from apps.domain.models import Role, User
from apps.identity.models import RefreshTokenSession, UserEmailVerification
from apps.identity.passwords import hash_password

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
PASSWORD = "Replay-Test-Pass-1!"
RATES = dict(
    REST_FRAMEWORK={
        **settings.REST_FRAMEWORK,
        "DEFAULT_THROTTLE_RATES": {
            **settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"],
            **{scope: "10000/min" for scope in ("auth_login", "auth_mfa_verify", "auth_refresh", "admin_password_reset", "admin_user_delete")},
        },
    },
)


def jti_of(raw):
    return RefreshToken(raw)["jti"]


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
@override_settings(**RATES)
class RefreshReplayTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        cache.clear()
        mail.outbox.clear()
        self._cleanup()
        self.user = self.make_user("main", "staff")
        self.other = self.make_user("other", "staff")
        self.admin = self.make_user("admin", "admin")

    def tearDown(self):
        self._cleanup()

    @staticmethod
    def _cleanup():
        with connection.cursor() as cursor:
            cursor.execute("SELECT user_id FROM users WHERE email LIKE 'rrp-%@example.invalid'")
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

    def make_user(self, name, role):
        now = timezone.now()
        user = User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code=role), email=f"rrp-{name}-{uuid.uuid4().hex[:8]}@example.invalid",
            display_name=name.title(), password_hash=hash_password(PASSWORD), status="active", created_at=now, updated_at=now,
        )
        UserEmailVerification.objects.create(user_id=user.user_id, email_verified=True, verified_email=user.email, email_verified_at=now)
        return user

    # ------------------------------------------------------------------ helpers (real HTTP endpoints)
    def login(self, user):
        """Password, then the emailed code: the normal login, no shortcut."""
        mail.outbox.clear()
        first = APIClient().post(reverse("auth-login"), {"email": user.email, "password": PASSWORD}, format="json")
        self.assertEqual(first.status_code, 200, first.content)
        otp = re.search(r"(\d{6})", mail.outbox[-1].body).group(1)
        verified = APIClient().post(reverse("auth-login-verify"), {"challenge_id": first.json()["challenge_id"], "otp": otp}, format="json")
        self.assertEqual(verified.status_code, 200, verified.content)
        return {"access": verified.json()["access"], "refresh": verified.json()["refresh"]}

    def refresh(self, raw):
        return APIClient().post(reverse("auth-refresh"), {"refresh": raw}, format="json")

    def rotate(self, raw):
        response = self.refresh(raw)
        self.assertEqual(response.status_code, 200, response.content)
        return {"access": response.json()["access"], "refresh": response.json()["refresh"]}

    def me(self, access):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {access}")
        return api.get(reverse("auth-me")).status_code

    def age_rotation(self, raw, seconds=60):
        """Pretend the rotation of this (already rotated) token happened `seconds` ago, i.e. outside the grace window."""
        RefreshTokenSession.objects.filter(jti=jti_of(raw)).update(revoked_at=timezone.now() - timedelta(seconds=seconds))

    def family_rows(self, raw):
        family = jti_of(raw).partition(".")[0]
        return RefreshTokenSession.objects.filter(jti__startswith=family)

    # ------------------------------------------------------------------ 1 / 2 normal behavior
    def test_login_and_normal_rotation_work_and_share_one_family(self):
        first = self.login(self.user)
        self.assertEqual(self.me(first["access"]), 200)
        root = jti_of(first["refresh"])
        self.assertNotIn(".", root, "a new login starts a new family")
        second = self.rotate(first["refresh"])
        third = self.rotate(second["refresh"])
        self.assertEqual({jti_of(t["refresh"]).partition(".")[0] for t in (first, second, third)}, {root}, "all rotations belong to the login's family")
        self.assertEqual(self.me(third["access"]), 200)
        self.assertEqual(self.me(first["access"]), 401, "the access token of a rotated session stops working (existing behavior)")
        self.assertEqual(self.family_rows(first["refresh"]).filter(revoked_at__isnull=True).count(), 1, "exactly one live token per login")

    # ------------------------------------------------------------------ 3 reuse is always refused
    def test_reuse_of_a_rotated_token_inside_the_grace_window_is_refused_and_does_not_log_the_session_out(self):
        first = self.login(self.user)
        second = self.rotate(first["refresh"])
        replay = self.refresh(first["refresh"])
        self.assertEqual(replay.status_code, 401)
        self.assertNotIn("access", replay.json(), "a rotated token never yields credentials")
        third = self.rotate(second["refresh"])          # the legitimate holder carries on, nothing was revoked
        self.assertEqual(self.me(third["access"]), 200)

    def test_a_flood_of_simultaneous_refreshes_with_one_token_issues_exactly_one_pair_and_revokes_nothing(self):
        first = self.login(self.user)
        results = []

        def go():
            try:
                results.append(self.refresh(first["refresh"]))
            finally:
                connections.close_all()

        threads = [threading.Thread(target=go) for _ in range(8)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        codes = sorted(r.status_code for r in results)
        self.assertEqual(codes.count(200), 1, codes)
        winner = next(r for r in results if r.status_code == 200).json()
        self.assertEqual(self.me(winner["access"]), 200, "legitimate concurrency does not log the winner out")
        self.assertEqual(self.refresh(winner["refresh"]).status_code, 200)

    # ------------------------------------------------------------------ 4-6 replay outside the window revokes the login
    def test_replay_after_the_grace_window_revokes_that_login_and_its_replacement(self):
        first = self.login(self.user)
        second = self.rotate(first["refresh"])
        third = self.rotate(second["refresh"])
        self.assertEqual(self.me(third["access"]), 200)
        self.age_rotation(first["refresh"])                                 # an attacker replays the stolen first token minutes later
        replay = self.refresh(first["refresh"])
        self.assertEqual(replay.status_code, 401)
        self.assertNotIn("access", replay.json(), "credentials are never issued from the replayed token")
        self.assertEqual(self.refresh(third["refresh"]).status_code, 401, "the replacement refresh token is revoked")
        self.assertEqual(self.me(third["access"]), 401, "the access token of the revoked login is rejected by protected endpoints")
        self.assertEqual(self.family_rows(first["refresh"]).filter(revoked_at__isnull=True).count(), 0)

    def test_other_logins_of_the_same_user_and_other_users_are_untouched(self):
        laptop = self.login(self.user)
        phone = self.login(self.user)                                       # a second, unrelated login of the same user
        stranger = self.login(self.other)
        stolen = laptop["refresh"]
        laptop = self.rotate(laptop["refresh"])
        self.age_rotation(stolen)
        self.assertEqual(self.refresh(stolen).status_code, 401)
        self.assertEqual(self.me(laptop["access"]), 401, "the affected login is gone")
        self.assertEqual(self.me(phone["access"]), 200, "the user's other login stays valid")
        self.assertEqual(self.refresh(phone["refresh"]).status_code, 200)
        self.assertEqual(self.me(stranger["access"]), 200, "another user is unaffected")

    # ------------------------------------------------------------------ 10 expiry and logout are not theft
    def test_an_expired_token_is_refused_without_being_treated_as_theft(self):
        first = self.login(self.user)
        second = self.rotate(first["refresh"])
        self.age_rotation(first["refresh"], seconds=3600)
        expired = RefreshToken()                                           # the SAME rotated session, but its signed lifetime has ended
        expired["jti"] = jti_of(first["refresh"])
        expired["user_id"] = str(self.user.user_id)
        expired["token_type"] = "refresh"
        expired.set_exp(from_time=timezone.now() - timedelta(days=10), lifetime=timedelta(days=7))
        self.assertEqual(self.refresh(str(expired)).status_code, 401)
        self.assertEqual(self.me(second["access"]), 200, "ordinary expiry never revokes the live login")
        self.assertEqual(self.refresh(second["refresh"]).status_code, 200)

    def test_garbage_and_unknown_tokens_are_refused_without_side_effects(self):
        live = self.login(self.user)
        for bad in ("not-a-jwt", live["access"], str(RefreshToken())):
            self.assertEqual(self.refresh(bad).status_code, 401)
        self.assertEqual(self.me(live["access"]), 200)

    def test_a_logged_out_token_is_refused_and_is_not_replay_evidence(self):
        first = self.login(self.user)
        head = self.rotate(first["refresh"])
        other_login = self.login(self.user)
        out = APIClient()
        out.credentials(HTTP_AUTHORIZATION=f"Bearer {head['access']}")
        self.assertEqual(out.post(reverse("auth-logout"), {"refresh": head["refresh"]}, format="json").status_code, 205)
        RefreshTokenSession.objects.filter(jti=jti_of(head["refresh"])).update(revoked_at=timezone.now() - timedelta(hours=1))
        before = RefreshTokenSession.objects.filter(revoked_at__isnull=True).count()
        self.assertEqual(self.refresh(head["refresh"]).status_code, 401)
        self.assertEqual(RefreshTokenSession.objects.filter(revoked_at__isnull=True).count(), before, "no extra revocation")
        self.assertEqual(self.me(other_login["access"]), 200)

    # ------------------------------------------------------------------ existing invalidations still work
    def test_password_change_deactivation_and_removal_still_end_sessions(self):
        change = self.login(self.user)
        other_session = self.login(self.user)
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {change['access']}")
        new_pw = "Brand-New-Pass-2!"
        self.assertEqual(api.post(reverse("auth-change-password"), {"current_password": PASSWORD, "new_password": new_pw, "confirm_new_password": new_pw}, format="json").status_code, 200)
        for session in (change, other_session):
            self.assertEqual(self.me(session["access"]), 401)
            self.assertEqual(self.refresh(session["refresh"]).status_code, 401)

        victim = self.make_user("victim", "staff")
        live = self.login(victim)
        admin_api = APIClient()
        admin_api.credentials(HTTP_AUTHORIZATION=f"Bearer {self.login(self.admin)['access']}")
        self.assertEqual(admin_api.patch(reverse("managed-user-detail", kwargs={"user_id": victim.user_id}), {"status": "inactive"}, format="json").status_code, 200)
        self.assertEqual(self.me(live["access"]), 401)
        self.assertEqual(self.refresh(live["refresh"]).status_code, 401)

        gone = self.make_user("gone", "staff")
        session = self.login(gone)
        self.assertEqual(admin_api.delete(reverse("managed-user-detail", kwargs={"user_id": gone.user_id}), {"current_password": PASSWORD}, format="json").status_code, 204)
        self.assertEqual(self.me(session["access"]), 401)
        self.assertEqual(self.refresh(session["refresh"]).status_code, 401)

    # ------------------------------------------------------------------ sessions that pre-date the family scheme
    def test_existing_sessions_without_a_family_still_rotate_and_are_protected_from_then_on(self):
        legacy = RefreshToken()                                            # a plain-jti token, as issued before this change
        legacy["user_id"] = str(self.user.user_id)
        legacy["token_type"] = "refresh"
        legacy_jti = legacy["jti"]
        self.assertNotIn(".", legacy_jti)
        RefreshTokenSession.objects.create(jti=legacy_jti, user_id=self.user.user_id, expires_at=timezone.now() + timedelta(days=7))
        rotated = self.rotate(str(legacy))
        self.assertTrue(jti_of(rotated["refresh"]).startswith(legacy_jti + "."), "the legacy jti becomes the family id")
        self.age_rotation(str(legacy))
        self.assertEqual(self.refresh(str(legacy)).status_code, 401)
        self.assertEqual(self.refresh(rotated["refresh"]).status_code, 401, "replay of a pre-existing session now revokes its replacement")
