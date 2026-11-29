"""Login completion and account-security changes are serialized: no session outlives the change that should end it.

Real committed transactions in separate connections, on the isolated test_ database only. Ordering is controlled, never guessed: a step
continues only when PostgreSQL itself reports that the other connection is blocked by this one (``pg_blocking_pids``) or has finished.
"""

import os
import threading
import time
import unittest
import uuid
from datetime import timedelta
from unittest.mock import patch

from django.conf import settings
from django.core.cache import cache
from django.db import connection, connections, transaction
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import AuditLog, Role, User
from apps.identity import account_services, services
from apps.identity.models import LoginMfaChallenge, RefreshTokenSession, UserEmailVerification
from apps.identity.passwords import hash_password

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
ORIGINAL, TEMPORARY, NEW = "Original-Pass-1!", "Temporary-Pass-2!", "Replacement-Pass-3!"
OTP, WRONG = "246810", "135790"
RECOVERY_KEY = "consistency-test-only-recovery-key"
WAIT = 20  # upper bound for a step that is expected to happen; reaching it fails the test
RATES = dict(
    REST_FRAMEWORK={
        **settings.REST_FRAMEWORK,
        "DEFAULT_THROTTLE_RATES": {scope: "100000/min" for scope in settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]},
    },
    EMERGENCY_RECOVERY_KEY_HASH=hash_password(RECOVERY_KEY),
)


def backend_pid():
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_backend_pid()")
        return cursor.fetchone()[0]


class Worker:
    """Runs a function in a thread with its own database connection."""

    def __init__(self, fn):
        self.fn, self.pid, self.result, self.error = fn, None, None, None
        self.ready, self.done = threading.Event(), threading.Event()
        threading.Thread(target=self._run, daemon=True).start()
        if not self.ready.wait(WAIT):
            raise AssertionError("worker did not start")

    def _run(self):
        try:
            self.pid = backend_pid()
            self.ready.set()
            self.result = self.fn()
        except Exception as error:  # reported by finish()
            self.error = error
        finally:
            self.ready.set()
            connections.close_all()
            self.done.set()

    def finish(self):
        if not self.done.wait(WAIT):
            raise AssertionError("worker did not finish")
        if self.error is not None:
            raise self.error
        return self.result

    def blocked_by(self, pid):
        """True once this worker waits for a lock held by ``pid``; False if it finished without ever waiting for it."""
        deadline = time.monotonic() + WAIT
        while time.monotonic() < deadline:
            with connection.cursor() as cursor:
                cursor.execute("SELECT %s = ANY(pg_blocking_pids(%s))", [pid, self.pid])
                if cursor.fetchone()[0]:
                    return True
            if self.done.wait(0.02):
                return False
        raise AssertionError("worker neither waited nor finished")


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
@override_settings(**RATES)
class LoginConsistencyTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        cache.clear()
        self._cleanup()
        self.addCleanup(self._cleanup)
        self.admin, self.staff = self.make_user("admin"), self.make_user("staff")
        gate = patch("apps.identity.account_services.require_authorization")  # the gate itself: test_authority_enforcement.py
        gate.start()
        self.addCleanup(gate.stop)
        code = patch("apps.identity.services._generate_otp_code", return_value=OTP)
        code.start()
        self.addCleanup(code.stop)

    @staticmethod
    def _cleanup():
        with connection.cursor() as cursor:
            cursor.execute("SELECT user_id FROM users WHERE email LIKE 'lct-%@example.invalid'")
            ids = [row[0] for row in cursor.fetchall()]
            for sql in (
                "DELETE FROM notifications WHERE recipient_user_id = ANY(%s)",
                "DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR entity_id = ANY(%s)",
                "DELETE FROM identity_refresh_token_sessions WHERE user_id = ANY(%s)",
                "DELETE FROM identity_login_mfa_challenges WHERE user_id = ANY(%s)",
                "DELETE FROM identity_user_email_verifications WHERE user_id = ANY(%s)",
                "DELETE FROM users WHERE user_id = ANY(%s)",
            ):
                cursor.execute(sql, [ids] * sql.count("%s"))

    def make_user(self, role):
        now = timezone.now()
        user = User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code=role), email=f"lct-{uuid.uuid4().hex[:12]}@example.invalid",
            display_name=f"Test {role}", password_hash=hash_password(ORIGINAL), status="active", created_at=now, updated_at=now,
        )
        UserEmailVerification.objects.create(user_id=user.pk, email_verified=True, verified_email=user.email, email_verified_at=now)
        return user

    # ------------------------------------------------------------------ real HTTP endpoints
    def call(self, method, name, token=None, data=None):
        client = APIClient(raise_request_exception=False)
        if token:
            client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
        return getattr(client, method)(reverse(name), data, format="json")

    def challenge(self, user, password=ORIGINAL):
        response = self.call("post", "auth-login", data={"email": user.email, "password": password})
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["purpose"], "login_mfa")
        return response.json()["challenge_id"]

    def verify(self, challenge_id, otp=OTP):
        return self.call("post", "auth-login-verify", data={"challenge_id": challenge_id, "otp": otp})

    def login(self, user, password=ORIGINAL):
        response = self.verify(self.challenge(user, password))
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def refresh(self, raw):
        return self.call("post", "auth-refresh", data={"refresh": raw})

    def live(self, user):
        return RefreshTokenSession.objects.filter(user_id=user.pk, revoked_at__isnull=True).count()

    def assert_dead(self, user, tokens):
        self.assertEqual(self.live(user), 0)
        for name in ("auth-me", "operational-mpa-list"):
            self.assertEqual(self.call("get", name, tokens["access"]).status_code, 401)
        self.assertEqual(self.refresh(tokens["refresh"]).status_code, 401)
        self.assertEqual(self.live(user), 0)

    # ------------------------------------------------------------------ the security changes
    def reset(self, user):
        account_services.reset_managed_user_password(actor=self.admin, user_id=user.pk, temporary_password=TEMPORARY, confirm_temporary_password=TEMPORARY)

    def change(self, user, current, new):
        account_services.change_my_password(user_id=user.pk, current_password=current, new_password=new, confirm_new_password=new)

    def update(self, user, **values):
        account_services.update_managed_user(actor=self.admin, user_id=user.pk, **values)

    def recover(self, user):
        account_services.emergency_recover_admin(actor_id=self.admin.pk, target_id=user.pk, current_password=ORIGINAL, recovery_key=RECOVERY_KEY, confirm_target=True)

    def reset_then_owner_change(self, user):
        self.reset(user)
        self.change(user, TEMPORARY, NEW)

    def changes(self):
        """name -> (role of the affected account, the change)."""
        return {
            "administrative reset": ("staff", self.reset),
            "administrative reset of an Admin": ("admin", self.reset),
            "reset and the owner's password change": ("staff", self.reset_then_owner_change),
            "self-service password change": ("staff", lambda u: self.change(u, ORIGINAL, NEW)),
            "suspension": ("staff", lambda u: self.update(u, status="suspended")),
            "deactivation": ("staff", lambda u: self.update(u, status="inactive")),
            "role change": ("staff", lambda u: self.update(u, role_code="admin")),
            "email change": ("staff", lambda u: self.update(u, email=f"lct-new-{uuid.uuid4().hex[:8]}@example.invalid")),
            "emergency recovery": ("admin", self.recover),
        }

    def issue_with(self, action):
        """Patch token creation: start `action` in another connection at that exact point and continue once it waits or has finished."""
        real, state = services._create_token_pair, {}

        def create(*args, **kwargs):
            if "worker" not in state:
                state["worker"] = Worker(action)
                state["waited"] = state["worker"].blocked_by(backend_pid())
            return real(*args, **kwargs)

        return patch.object(services, "_create_token_pair", create), state

    # ------------------------------------------------------------------ ordering 1: login first
    def test_login_first_then_the_change_waits_and_ends_the_new_session(self):
        for name, (role, action) in self.changes().items():
            with self.subTest(name):
                user = self.make_user(role)
                challenge = self.challenge(user)
                hook, state = self.issue_with(lambda: action(user))
                with hook:
                    response = self.verify(challenge)
                state["worker"].finish()
                self.assertEqual(response.status_code, 200, response.content)
                self.assertTrue(state["waited"], "the change must wait for the login to commit")
                self.assert_dead(user, response.json())

    def test_login_first_then_suspension_and_reactivation_do_not_bring_the_session_back(self):
        for status in ("suspended", "inactive"):
            user = self.make_user("staff")
            challenge = self.challenge(user)
            hook, state = self.issue_with(lambda: self.update(user, status=status))
            with hook:
                tokens = self.verify(challenge).json()
            state["worker"].finish()
            self.assert_dead(user, tokens)
            self.update(user, status="active")
            self.assert_dead(user, tokens)
            self.assertEqual(self.call("get", "operational-mpa-list", self.login(user)["access"]).status_code, 200, "a new login works")

    # ------------------------------------------------------------------ ordering 2: security change first
    def test_change_first_then_the_login_waits_and_is_refused(self):
        for name, (role, action) in self.changes().items():
            with self.subTest(name):
                user = self.make_user(role)
                challenge = self.challenge(user)
                applied, commit = threading.Event(), threading.Event()

                def hold():
                    with transaction.atomic():
                        action(user)
                        applied.set()
                        commit.wait(WAIT)

                change = Worker(hold)
                self.assertTrue(applied.wait(WAIT))
                login = Worker(lambda: self.verify(challenge))
                waited = login.blocked_by(change.pid)
                commit.set()
                change.finish()
                response = login.finish()
                self.assertTrue(waited, "the login must wait for the change to commit")
                self.assertEqual(response.status_code, 401, response.content)
                self.assertEqual(self.live(user), 0)
                self.assertIsNone(LoginMfaChallenge.objects.get(pk=challenge).consumed_at)

    def test_a_change_that_rolls_back_leaves_the_waiting_login_valid(self):
        challenge = self.challenge(self.staff)
        applied, proceed = threading.Event(), threading.Event()

        def hold():
            with transaction.atomic():
                self.reset(self.staff)
                applied.set()
                proceed.wait(WAIT)
                transaction.set_rollback(True)

        change = Worker(hold)
        self.assertTrue(applied.wait(WAIT))
        login = Worker(lambda: self.verify(challenge))
        self.assertTrue(login.blocked_by(change.pid))
        proceed.set()
        change.finish()
        response = login.finish()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.call("get", "operational-mpa-list", response.json()["access"]).status_code, 200)

    # ------------------------------------------------------------------ an intruder's own password change cannot undo a reset
    def test_a_password_change_in_progress_never_overrides_a_reset(self):
        for reset_first in (True, False):
            user = self.make_user("staff")
            tokens = self.login(user)
            body = {"current_password": ORIGINAL, "new_password": NEW, "confirm_new_password": NEW}

            def reset():
                self.reset(user)

            def intruder():
                return self.call("post", "auth-change-password", tokens["access"], body).status_code

            applied, commit = threading.Event(), threading.Event()

            def hold():
                with transaction.atomic():
                    reset() if reset_first else self.change(user, ORIGINAL, NEW)
                    applied.set()
                    commit.wait(WAIT)

            first = Worker(hold)
            self.assertTrue(applied.wait(WAIT))
            second = Worker(intruder if reset_first else reset)
            self.assertTrue(second.blocked_by(first.pid))
            commit.set()
            first.finish()
            result = second.finish()
            if reset_first:
                self.assertEqual(result, 400, "the previous password is no longer the current one")
            user.refresh_from_db()
            self.assertTrue(user.must_change_password)
            self.assert_dead(user, tokens)
            for password in (ORIGINAL, NEW):
                self.assertEqual(self.call("post", "auth-login", data={"email": user.email, "password": password}).status_code, 401)
            self.assertTrue(self.login(user, TEMPORARY)["user"]["mustChangePassword"])

    # ------------------------------------------------------------------ rotation keeps the same guarantee
    def test_rotation_and_reset_are_serialized_in_both_orders(self):
        first = self.login(self.staff)
        hook, state = self.issue_with(lambda: self.reset(self.staff))
        with hook:
            rotated = self.refresh(first["refresh"])
        state["worker"].finish()
        self.assertEqual(rotated.status_code, 200)
        self.assertTrue(state["waited"])
        self.assert_dead(self.staff, rotated.json())

        other = self.make_user("staff")
        tokens = self.login(other)
        applied, commit = threading.Event(), threading.Event()

        def hold():
            with transaction.atomic():
                self.reset(other)
                applied.set()
                commit.wait(WAIT)

        change = Worker(hold)
        self.assertTrue(applied.wait(WAIT))
        rotation = Worker(lambda: self.refresh(tokens["refresh"]))
        self.assertTrue(rotation.blocked_by(change.pid))
        commit.set()
        change.finish()
        self.assertEqual(rotation.finish().status_code, 401)
        self.assert_dead(other, tokens)

    # ------------------------------------------------------------------ concurrent verification
    def test_concurrent_correct_codes_issue_exactly_one_session(self):
        challenge = self.challenge(self.staff)
        start = threading.Barrier(6)

        def attempt():
            start.wait(WAIT)
            return self.verify(challenge).status_code

        workers = [Worker(attempt) for _ in range(6)]
        self.assertEqual(sorted(w.finish() for w in workers), [200] + [401] * 5)
        self.assertEqual(RefreshTokenSession.objects.filter(user_id=self.staff.pk).count(), 1)

    def test_a_second_verification_waits_and_is_refused(self):
        challenge = self.challenge(self.staff)
        hook, state = self.issue_with(lambda: self.verify(challenge).status_code)
        with hook:
            first = self.verify(challenge)
        self.assertTrue(state["waited"])
        self.assertEqual((first.status_code, state["worker"].finish()), (200, 401))
        self.assertEqual(RefreshTokenSession.objects.filter(user_id=self.staff.pk).count(), 1)

    def test_concurrent_wrong_codes_are_all_counted_and_exhaust_the_limit_exactly(self):
        challenge = self.challenge(self.staff)
        limit = LoginMfaChallenge.objects.get(pk=challenge).max_attempts
        start = threading.Barrier(limit + 3)

        def attempt():
            start.wait(WAIT)
            return self.verify(challenge, WRONG).status_code

        workers = [Worker(attempt) for _ in range(limit + 3)]
        self.assertEqual({w.finish() for w in workers}, {401})
        row = LoginMfaChallenge.objects.get(pk=challenge)
        self.assertEqual(row.attempt_count, limit)
        self.assertIsNotNone(row.invalidated_at)
        self.assertEqual(self.verify(challenge).status_code, 401, "the correct code is refused after the limit")
        self.assertEqual(self.live(self.staff), 0)

    def test_wrong_and_expired_codes_are_refused_and_recorded(self):
        challenge = self.challenge(self.staff)
        self.assertEqual(self.verify(challenge, WRONG).status_code, 401)
        self.assertEqual(LoginMfaChallenge.objects.get(pk=challenge).attempt_count, 1)
        LoginMfaChallenge.objects.filter(pk=challenge).update(expires_at=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.verify(challenge).status_code, 401)
        self.assertIsNotNone(LoginMfaChallenge.objects.get(pk=challenge).invalidated_at)
        self.assertEqual(RefreshTokenSession.objects.filter(user_id=self.staff.pk).count(), 0)

    # ------------------------------------------------------------------ rollback
    def test_a_failure_while_issuing_rolls_everything_back_and_the_code_still_works_once(self):
        real = services._create_token_pair

        def create_then_fail(*args, **kwargs):
            real(*args, **kwargs)
            raise RuntimeError("simulated failure")

        def fail(*_args, **_kwargs):
            raise RuntimeError("simulated failure")

        challenge = self.challenge(self.staff)
        for target, replacement in (("_create_token_pair", create_then_fail), ("record_successful_login", fail)):
            with patch.object(services, target, replacement):
                self.assertEqual(self.verify(challenge).status_code, 500)
            row = LoginMfaChallenge.objects.get(pk=challenge)
            self.assertEqual((row.consumed_at, row.invalidated_at, row.attempt_count), (None, None, 0))
            self.assertEqual(RefreshTokenSession.objects.filter(user_id=self.staff.pk).count(), 0)
        self.assertEqual([self.verify(challenge).status_code for _ in range(2)], [200, 401])
        self.assertEqual(self.live(self.staff), 1)

    # ------------------------------------------------------------------ ordinary behaviour and audit
    def test_ordinary_login_and_containment_then_recovery(self):
        for user in (self.admin, self.staff):
            tokens = self.login(user)
            self.assertEqual(self.call("get", "operational-mpa-list", tokens["access"]).status_code, 200)
            user.refresh_from_db()
            self.assertIsNotNone(user.last_login_at)
            self.assertEqual(tokens["user"]["id"], str(user.pk))
        intruder = self.login(self.staff)
        self.reset(self.staff)
        self.assert_dead(self.staff, intruder)
        owner = self.login(self.staff, TEMPORARY)
        self.assertTrue(owner["user"]["mustChangePassword"])
        self.assertEqual(self.call("get", "auth-me", owner["access"]).status_code, 200)
        self.assertEqual(self.call("get", "operational-mpa-list", owner["access"]).status_code, 401)
        self.change(self.staff, TEMPORARY, NEW)
        self.assert_dead(self.staff, owner)
        self.assertEqual(self.call("get", "operational-mpa-list", self.login(self.staff, NEW)["access"]).status_code, 200)
        actions = list(AuditLog.objects.filter(entity_id=self.staff.pk).order_by("created_at").values_list("action", "actor_user_id"))
        self.assertEqual(actions, [("password_reset_by_admin", self.admin.pk), ("password_changed", self.staff.pk)])

    def test_unsynchronized_login_and_change_never_leave_a_session_or_deadlock(self):
        for action in (self.reset, lambda user: self.update(user, status="suspended"), lambda user: self.change(user, ORIGINAL, NEW)):
            for _ in range(6):
                user = self.make_user("staff")
                challenge = self.challenge(user)
                start = threading.Barrier(2)

                def login():
                    start.wait(WAIT)
                    return self.verify(challenge).status_code

                def change():
                    start.wait(WAIT)
                    action(user)

                workers = [Worker(login), Worker(change)]
                codes = [worker.finish() for worker in workers]
                self.assertIn(codes[0], (200, 401))
                self.assertEqual(self.live(user), 0)
