"""Sessions of accounts that must change their password ("restricted" sessions), and Admin reset as compromise containment.

Isolated test_ database only; all values are synthetic. The OTP value is injected (MFA stays enforced) and, for Admin targets, the
Protected Authority password + authenticator step is replaced by a double (the real gate: test_authority_enforcement.py).
"""

import os
import re
import unittest
import uuid
from datetime import timedelta
from unittest.mock import patch

from django.conf import settings
from django.core.cache import cache
from django.db import connection
from django.test import TestCase, override_settings
from django.urls import URLPattern, URLResolver, get_resolver, reverse
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from apps.domain.models import AuditLog, Mpa, ProtectedAuthorityHolder, Role, User
from apps.identity.authentication import DomainUserJWTAuthentication
from apps.identity.authority_authorization import AuthorityAuthorization
from apps.identity.models import LoginMfaChallenge, RefreshTokenSession, UserEmailVerification
from apps.identity.passwords import hash_password, verify_password
from apps.identity.permissions import IsAdmin, IsAdminOrStaff, IsStaff
from apps.identity.services import issue_login_tokens

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
ORIGINAL, TEMPORARY, NEW = "Original-Pass-1!", "Temporary-Pass-2!", "Replacement-Pass-3!"
OTP = "246810"
RECOVERY_KEY = "restricted-test-only-recovery-key"
ALLOWED = {("GET", "auth-me"), ("POST", "auth-change-password"), ("POST", "auth-logout")}
METHODS = ("get", "head", "post", "put", "patch", "delete", "options", "trace")
ROLE_CLASSES = (IsAdmin, IsStaff, IsAdminOrStaff)
RATES = dict(
    REST_FRAMEWORK={
        **settings.REST_FRAMEWORK,
        "DEFAULT_THROTTLE_RATES": {scope: "100000/min" for scope in settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]},
    },
)


def api_routes(patterns=None, prefix=""):
    for item in get_resolver().url_patterns if patterns is None else patterns:
        route = prefix + str(item.pattern)
        if isinstance(item, URLResolver):
            yield from api_routes(item.url_patterns, route)
        elif isinstance(item, URLPattern) and route.startswith("api/"):
            path = re.sub(r"<uuid:[^>]+>", str(uuid.uuid4()), route)
            path = re.sub(r"<[^>]+>", "x", re.sub(r"<int:[^>]+>", "1", path))
            view = getattr(item.callback, "view_class", None) or getattr(item.callback, "cls", None)
            yield "/" + path, item.name, view


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
@override_settings(**RATES)
class RestrictedSessionBase(TestCase):
    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        cache.clear()
        self.admin = self.make_user("admin")
        self.staff = self.make_user("staff")

    def make_user(self, role, status="active"):
        now = timezone.now()
        user = User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code=role), email=f"{role}-{uuid.uuid4().hex[:8]}@example.invalid",
            display_name=f"Test {role}", password_hash=hash_password(ORIGINAL), status=status, created_at=now, updated_at=now,
        )
        UserEmailVerification.objects.create(user_id=user.pk, email_verified=True, verified_email=user.email, email_verified_at=now)
        return user

    def call(self, method, name, token=None, data=None, **kwargs):
        client = APIClient()
        if token:
            client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
        return getattr(client, method)(reverse(name, kwargs=kwargs or None), data, format="json")

    def start_login(self, user, password):
        with patch("apps.identity.services._generate_otp_code", return_value=OTP):
            return self.call("post", "auth-login", data={"email": user.email, "password": password})

    def login(self, user, password, otp=OTP):
        started = self.start_login(user, password)
        if started.status_code != 200 or started.json().get("purpose") != "login_mfa":
            return started
        return self.call("post", "auth-login-verify", data={"challenge_id": started.json()["challenge_id"], "otp": otp})

    def restricted(self, user):
        User.objects.filter(pk=user.pk).update(must_change_password=True)
        response = self.login(user, ORIGINAL)
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def refresh(self, raw):
        return self.call("post", "auth-refresh", data={"refresh": raw})

    def change(self, token, current, new, confirm=None):
        return self.call("post", "auth-change-password", token,
                         {"current_password": current, "new_password": new, "confirm_new_password": new if confirm is None else confirm})

    def live(self, user):
        return RefreshTokenSession.objects.filter(user_id=user.pk, revoked_at__isnull=True).count()

    def authority(self):
        """An active holder, with the password + authenticator step replaced by a double."""
        now = timezone.now()
        holder = ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(), user=self.admin, status="pending_enrollment", granted_how="recovery", granted_at=now, created_at=now, updated_at=now,
        )
        with connection.cursor() as cursor:
            cursor.execute("UPDATE protected_authority_holders SET status = 'active', activated_at = now(), totp_enrolled_at = now(), "
                           "totp_secret_enc = %s WHERE holder_id = %s", (b"fixture-not-a-real-secret", holder.holder_id))

        def double(*, actor, operation, target_id, scope, current_password, code, now=None):
            return AuthorityAuthorization(actor_id=actor.user_id, operation=operation, target_id=target_id, scope=tuple(scope), issued_at=timezone.now())

        patcher = patch("apps.identity.account_views.authorize_protected_operation", side_effect=double)
        patcher.start()
        self.addCleanup(patcher.stop)

    def reset(self, target, admin_token):
        return self.call("post", "managed-user-password-reset", admin_token,
                         {"temporary_password": TEMPORARY, "confirm_temporary_password": TEMPORARY, "authority_password": ORIGINAL, "authority_code": "123456"},
                         user_id=target.pk)


class RestrictedRouteAccessTests(RestrictedSessionBase):
    def test_the_allow_list_is_exactly_three_operations(self):
        self.assertEqual(set(DomainUserJWTAuthentication.password_change_operations), ALLOWED)

    def test_every_registered_api_route_and_method_is_refused_except_the_allow_list(self):
        """Walks the URL configuration, so an endpoint added later is covered (and must be refused) without editing this test."""
        for role in (self.admin, self.staff):
            token = self.restricted(role)["access"]
            checked, reached, no_login_check = 0, set(), set()
            for path, name, view in api_routes():
                self.assertIsNotNone(view, path)
                uses_login = DomainUserJWTAuthentication in view.authentication_classes
                for method in METHODS:
                    cache.clear()
                    client = APIClient(raise_request_exception=False)
                    client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
                    if method == "trace":
                        response = client.generic("TRACE", path)
                    else:
                        response = getattr(client, method)(path, **({} if method in ("get", "head") else {"data": {}, "format": "json"}))
                    checked += 1
                    if not uses_login:
                        no_login_check.add(name)  # public or researcher endpoint: a dashboard token is not looked at
                    elif response.status_code != 401:
                        reached.add((method.upper(), name))
            self.assertEqual(reached, ALLOWED, role.role_code)
            self.assertGreater(checked, 900)
            self.assertNotIn("auth-me", no_login_check)

    def test_role_permissions_refuse_restricted_accounts_independently_of_the_allow_list(self):
        """Second barrier: with the authentication restriction disabled, every role-protected endpoint still answers 403."""

        class Anything:
            def __contains__(self, _item):
                return True

        with patch.object(DomainUserJWTAuthentication, "password_change_operations", Anything()):
            for role in (self.admin, self.staff):
                token = self.restricted(role)["access"]
                checked = 0
                for path, name, view in api_routes():
                    if not any(cls in ROLE_CLASSES for cls in view.permission_classes):
                        continue
                    for method in ("get", "post", "patch", "put", "delete"):
                        if not hasattr(view, method):
                            continue
                        cache.clear()
                        client = APIClient(raise_request_exception=False)
                        client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
                        response = getattr(client, method)(path, **({} if method == "get" else {"data": {}, "format": "json"}))
                        self.assertEqual(response.status_code, 403, f"{method} {name}")
                        checked += 1
                self.assertGreater(checked, 90)

    def test_account_read_returns_only_the_fields_login_already_returned_and_nothing_can_be_written(self):
        session = self.restricted(self.staff)
        account = self.call("get", "auth-me", session["access"])
        self.assertEqual(account.status_code, 200)
        self.assertEqual(account.json(), session["user"])
        self.assertEqual(set(account.json()), {"id", "email", "name", "role", "status", "mustChangePassword", "authority"})
        for method in ("patch", "put", "post", "delete"):
            self.assertEqual(self.call(method, "auth-me", session["access"], {"display_name": "Changed"}).status_code, 401)
        self.staff.refresh_from_db()
        self.assertEqual(self.staff.display_name, "Test staff")

    def test_existing_records_are_refused_not_only_missing_ones(self):
        mpa_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute("INSERT INTO mpas (mpa_id, name, mpa_type, barangay, status) VALUES (%s, 'Restricted fixture', 'marine sanctuary', 'Fixture', 'active')", [mpa_id])
        token = self.restricted(self.admin)["access"]
        for method, data in (("get", None), ("patch", {"name": "Changed"})):
            self.assertEqual(self.call(method, "operational-mpa-detail", token, data, mpa_id=mpa_id).status_code, 401)
        self.assertEqual(Mpa.objects.get(pk=mpa_id).name, "Restricted fixture")
        self.assertEqual(self.call("patch", "managed-user-detail", token, {"status": "suspended"}, user_id=self.staff.pk).status_code, 401)
        self.staff.refresh_from_db()
        self.assertEqual(self.staff.status, "active")


class RestrictedSessionBehaviourTests(RestrictedSessionBase):
    def test_email_code_is_still_required(self):
        User.objects.filter(pk=self.staff.pk).update(must_change_password=True)
        started = self.start_login(self.staff, ORIGINAL).json()
        self.assertNotIn("access", started)
        wrong = self.call("post", "auth-login-verify", data={"challenge_id": started["challenge_id"], "otp": "135790"})
        self.assertEqual(wrong.status_code, 401)
        self.assertEqual(self.live(self.staff), 0)

    def test_email_ownership_is_still_required(self):
        User.objects.filter(pk=self.staff.pk).update(must_change_password=True)
        UserEmailVerification.objects.filter(user_id=self.staff.pk).update(email_verified=False, verified_email=None, email_verified_at=None)
        started = self.start_login(self.staff, ORIGINAL)
        self.assertEqual(started.json()["purpose"], "email_verification")
        verified = self.call("post", "auth-email-verification-verify", data={"challenge_id": started.json()["challenge_id"], "otp": OTP})
        self.assertEqual(verified.json(), {"verified": True})
        self.assertEqual(self.live(self.staff), 0)

    def test_rejected_password_changes_keep_the_account_restricted_and_signed_in(self):
        token = self.restricted(self.staff)["access"]
        for current, new, confirm in (
            ("Wrong-Pass-9!", NEW, NEW), (ORIGINAL, "Aa1!", "Aa1!"), (ORIGINAL, "NoNumberHere!", "NoNumberHere!"),
            (ORIGINAL, "NoSpecial123", "NoSpecial123"), (ORIGINAL, NEW, NEW + "x"), (ORIGINAL, ORIGINAL, ORIGINAL),
        ):
            self.assertEqual(self.change(token, current, new, confirm).status_code, 400, (current, new, confirm))
        self.staff.refresh_from_db()
        self.assertTrue(self.staff.must_change_password)
        self.assertTrue(verify_password(ORIGINAL, self.staff.password_hash))
        self.assertEqual(self.call("get", "auth-me", token).status_code, 200)
        self.assertFalse(AuditLog.objects.filter(entity_id=self.staff.pk, action="password_changed").exists())

    def test_refresh_keeps_the_restriction_and_replay_still_ends_the_login(self):
        session = self.restricted(self.staff)
        rotated = self.refresh(session["refresh"])
        self.assertEqual(rotated.status_code, 200)
        access = rotated.json()["access"]
        self.assertEqual(self.call("get", "auth-me", access).status_code, 200)
        self.assertEqual(self.call("get", "operational-mpa-list", access).status_code, 401)
        # inside the grace window: refused, the login survives (a second tab looks the same)
        self.assertEqual(self.refresh(session["refresh"]).status_code, 401)
        self.assertEqual(self.call("get", "auth-me", access).status_code, 200)
        # after it: replay, the whole login ends
        RefreshTokenSession.objects.filter(jti=RefreshToken(session["refresh"])["jti"]).update(
            revoked_at=timezone.now() - timedelta(seconds=settings.REFRESH_REPLAY_GRACE_SECONDS + 5))
        self.assertEqual(self.refresh(session["refresh"]).status_code, 401)
        self.assertEqual(self.call("get", "auth-me", access).status_code, 401)
        self.assertEqual(self.refresh(rotated.json()["refresh"]).status_code, 401)

    def test_logout_ends_this_login_only(self):
        first, second = self.restricted(self.staff), self.restricted(self.staff)
        rotated = self.refresh(first["refresh"]).json()  # another tab of the same login refreshed
        self.assertEqual(self.call("post", "auth-logout", rotated["access"], {"refresh": rotated["refresh"]}).status_code, 205)
        for token in (first["access"], rotated["access"]):
            self.assertEqual(self.call("get", "auth-me", token).status_code, 401)
        self.assertEqual(self.refresh(rotated["refresh"]).status_code, 401)
        self.assertEqual(self.call("get", "auth-me", second["access"]).status_code, 200)

    def test_suspended_and_inactive_accounts_lose_the_restricted_session(self):
        for status in ("suspended", "inactive"):
            user = self.make_user("staff")
            session = self.restricted(user)
            User.objects.filter(pk=user.pk).update(status=status)
            self.assertEqual(self.call("get", "auth-me", session["access"]).status_code, 401)
            self.assertEqual(self.change(session["access"], ORIGINAL, NEW).status_code, 401)
            self.assertEqual(self.refresh(session["refresh"]).status_code, 401)
            self.assertEqual(self.login(user, ORIGINAL).status_code, 401)

    def test_ordinary_accounts_are_unaffected(self):
        for user in (self.admin, self.staff):
            session = self.login(user, ORIGINAL).json()
            self.assertFalse(self.call("get", "auth-me", session["access"]).json()["mustChangePassword"])
            self.assertEqual(self.call("get", "operational-mpa-list", session["access"]).status_code, 200)
            self.assertEqual(self.call("patch", "auth-me", session["access"], {"display_name": "Renamed"}).status_code, 200)

    def test_shared_cache_failure_still_fails_closed(self):
        from redis.exceptions import ConnectionError as RedisConnectionError

        token = self.restricted(self.staff)["access"]
        with patch("rest_framework.throttling.SimpleRateThrottle.cache") as broken:
            broken.get.side_effect = RedisConnectionError("down")
            self.assertEqual(self.call("get", "auth-me", token).status_code, 503)
            self.assertEqual(self.call("post", "auth-refresh", data={"refresh": "x"}).status_code, 503)

    def test_login_throttle_still_applies_to_restricted_accounts(self):
        User.objects.filter(pk=self.staff.pk).update(must_change_password=True)
        rates = {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"], "auth_login": "2/min"}
        with override_settings(REST_FRAMEWORK={**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": rates}):
            cache.clear()
            self.assertEqual([self.start_login(self.staff, ORIGINAL).status_code for _ in range(3)], [200, 200, 429])


@override_settings(EMERGENCY_RECOVERY_KEY_HASH=hash_password(RECOVERY_KEY))
class CompromiseContainmentTests(RestrictedSessionBase):
    """Admin password reset is a containment control: it must cut off whoever is signed in, and still let the owner back in."""

    def assert_contained(self, target, sessions):
        self.assertEqual(self.live(target), 0)
        for session in sessions:
            for name in ("auth-me", "operational-mpa-list"):
                self.assertEqual(self.call("get", name, session["access"]).status_code, 401)
            self.assertEqual(self.change(session["access"], ORIGINAL, NEW).status_code, 401)
            self.assertEqual(self.refresh(session["refresh"]).status_code, 401)
        self.assertEqual(self.live(target), 0, "a refused refresh creates no session")
        self.assertEqual(self.login(target, ORIGINAL).status_code, 401)

    def assert_recovers(self, target, temporary):
        first, second = (self.login(target, temporary).json() for _ in range(2))
        self.assertTrue(first["user"]["mustChangePassword"])
        self.assertEqual(self.call("get", "auth-me", first["access"]).status_code, 200)
        self.assertEqual(self.call("get", "operational-mpa-list", first["access"]).status_code, 401)
        self.assertEqual(self.change(first["access"], temporary, NEW).status_code, 200)
        self.assertEqual(self.live(target), 0)
        for session in (first, second):
            self.assertEqual(self.call("get", "auth-me", session["access"]).status_code, 401)
            self.assertEqual(self.refresh(session["refresh"]).status_code, 401)
        for old in (ORIGINAL, temporary):
            self.assertEqual(self.login(target, old).status_code, 401)
        back = self.login(target, NEW).json()
        self.assertFalse(back["user"]["mustChangePassword"])
        self.assertEqual(self.call("get", "operational-mpa-list", back["access"]).status_code, 200)
        audit = AuditLog.objects.get(entity_id=target.pk, action="password_changed")
        self.assertEqual(audit.actor_user_id, target.pk)

    def intruders(self, target):
        """Three live logins (devices), one of which has already rotated its token."""
        sessions = [self.login(target, ORIGINAL).json() for _ in range(3)]
        sessions.append(self.refresh(sessions[0]["refresh"]).json())
        self.assertEqual(self.live(target), 3)
        return sessions

    def test_staff_reset_contains_and_recovers(self):
        sessions, bystander = self.intruders(self.staff), self.make_user("staff")
        other = self.login(bystander, ORIGINAL).json()
        admin = self.login(self.admin, ORIGINAL).json()
        self.assertEqual(self.reset(self.staff, admin["access"]).status_code, 200)
        self.assert_contained(self.staff, sessions)
        self.assertEqual(self.call("get", "operational-mpa-list", other["access"]).status_code, 200, "other accounts keep their sessions")
        self.assert_recovers(self.staff, TEMPORARY)
        audit = AuditLog.objects.get(entity_id=self.staff.pk, action="password_reset_by_admin")
        self.assertEqual(audit.actor_user_id, self.admin.pk)
        self.assertNotIn(TEMPORARY, str(audit.metadata))

    def test_admin_reset_contains_and_recovers(self):
        self.authority()
        target = self.make_user("admin")
        sessions = self.intruders(target)
        admin = self.login(self.admin, ORIGINAL).json()
        self.assertEqual(self.reset(target, admin["access"]).status_code, 200)
        self.assert_contained(target, sessions)
        self.assert_recovers(target, TEMPORARY)
        self.assertTrue(AuditLog.objects.filter(entity_id=target.pk, action="admin_password_reset").exists())

    def test_emergency_recovery_contains_then_recovers_only_after_the_deadline_and_reactivation(self):
        self.authority()
        target = self.make_user("admin")
        sessions = self.intruders(target)
        admin = self.login(self.admin, ORIGINAL).json()
        recovered = self.call("post", "managed-user-emergency-recovery", admin["access"],
                              {"current_password": ORIGINAL, "recovery_key": RECOVERY_KEY, "confirm_target": True, "authority_code": "123456"}, user_id=target.pk)
        self.assertEqual(recovered.status_code, 200, recovered.content)
        temporary = recovered.json()["temporary_password"]
        self.assert_contained(target, sessions)
        self.assertEqual(self.login(target, temporary).status_code, 401, "still suspended")
        activate = {"status": "active", "authority_password": ORIGINAL, "authority_code": "123456"}
        self.assertEqual(self.call("patch", "managed-user-detail", admin["access"], activate, user_id=target.pk).status_code, 400, "the safety deadline has not passed")
        later = timezone.now() + settings.SIMPLE_JWT["ACCESS_TOKEN_LIFETIME"] + timedelta(seconds=5)
        with patch("apps.identity.account_services.timezone.now", return_value=later):  # the clock moves past the safety deadline
            reactivated = self.call("patch", "managed-user-detail", issue_login_tokens(self.admin)["access"], activate, user_id=target.pk)
        self.assertEqual(reactivated.status_code, 200, reactivated.content)
        self.assert_recovers(target, temporary)

    def test_reset_cancels_a_login_that_was_waiting_for_its_code(self):
        pending = self.start_login(self.staff, ORIGINAL).json()
        admin = self.login(self.admin, ORIGINAL).json()
        self.reset(self.staff, admin["access"])
        self.assertIsNotNone(LoginMfaChallenge.objects.get(pk=pending["challenge_id"]).invalidated_at)
        late = self.call("post", "auth-login-verify", data={"challenge_id": pending["challenge_id"], "otp": OTP})
        self.assertEqual(late.status_code, 401)
        self.assertEqual(self.live(self.staff), 0)

    def test_any_session_created_after_the_reset_is_restricted_and_cannot_set_a_password(self):
        """Whatever issues a session once the account must change its password, that session stays restricted."""
        admin = self.login(self.admin, ORIGINAL).json()
        self.reset(self.staff, admin["access"])
        late = issue_login_tokens(self.staff)
        self.assertEqual(self.call("get", "operational-mpa-list", late["access"]).status_code, 401)
        self.assertEqual(self.change(late["access"], ORIGINAL, NEW).status_code, 400, "the previous password is not accepted as the current one")
        self.assert_recovers(self.staff, TEMPORARY)
        self.assertEqual(self.call("get", "auth-me", late["access"]).status_code, 401, "the owner's password change ends it")
