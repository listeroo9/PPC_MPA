"""Phase 3E-4C-B tests: voluntary Protected Authority step-down.

Real enrollment, JWTs and API requests on the isolated test_ database. Fixtures are committed and removed in
tearDown. All values are synthetic.
"""

import os
import re
import threading
import unittest
import uuid
from datetime import timedelta

from cryptography.fernet import Fernet
from django.conf import settings
from django.core import mail
from django.db import IntegrityError, connection, connections, transaction
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import AuditLog, AuthorityRequest, ProtectedAuthorityHolder, Role, User

from . import authority_authorization as authz
from . import authority_enrollment as enrollment
from . import authority_stepdown as stepdown
from . import authority_totp as totp
from .passwords import hash_password
from .services import issue_login_tokens

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
PASSWORD = "synthetic-stepdown-password"


def _rates():
    base = {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]}
    base.update({"authority_enrollment_challenge": "1000/hour", "authority_enrollment": "1000/hour",
                 "authority_nomination": "1000/hour"})
    return {**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": base}


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
@override_settings(REST_FRAMEWORK=_rates(), MFA_RESEND_COOLDOWN_SECONDS=0)
class StepDownTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        self._cleanup()
        override = override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=Fernet.generate_key().decode("ascii"))
        override.enable()
        self.addCleanup(override.disable)
        self.secrets, self.holders = {}, {}
        self.alice = self.user("alice", "admin")
        self.bob = self.user("bob", "admin")
        self.carol = self.user("carol", "admin")
        self.ordinary = self.user("ordinary", "admin")
        self.staff = self.user("staff", "staff")
        self.url = reverse("authority-step-down")

    def tearDown(self):
        self._cleanup()

    @staticmethod
    def _cleanup():
        with connection.cursor() as cursor:
            cursor.execute("TRUNCATE protected_authority_holders, authority_requests")
            cursor.execute("DELETE FROM audit_logs WHERE target_label IN ('Protected authority step-down', 'Protected authority nomination')")
            cursor.execute("SELECT user_id FROM users WHERE email LIKE 'sd-%@example.invalid'")
            ids = [row[0] for row in cursor.fetchall()]
            if ids:
                cursor.execute("DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR entity_id = ANY(%s)", (ids, ids))
                cursor.execute("DELETE FROM identity_login_mfa_challenges WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM identity_refresh_token_sessions WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM notifications WHERE recipient_user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM users WHERE user_id = ANY(%s)", (ids,))

    # ------------------------------------------------------------------ helpers
    def user(self, name, role):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code=role),
            email=f"sd-{name}-{uuid.uuid4().hex[:8]}@example.invalid", display_name=name.title(),
            password_hash=hash_password(PASSWORD), status="active", created_at=now, updated_at=now,
        )

    def make_holder(self, user):
        now = timezone.now()
        ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(), user=user, status="pending_enrollment", granted_how="recovery",
            granted_at=now, created_at=now, updated_at=now,
        )
        started = enrollment.begin_enrollment(user_id=user.user_id, current_password=PASSWORD, challenge_check=lambda _u, _h: True)
        secret = started.provisioning.secret
        code = totp.totp_code(totp.decode_totp_secret(secret), timezone.now())
        self.assertTrue(enrollment.confirm_enrollment(user_id=user.user_id, current_password=PASSWORD, code=code).ok)
        self.secrets[user.user_id] = totp.decode_totp_secret(secret)
        self.holders[user.user_id] = ProtectedAuthorityHolder.objects.get(user=user, status="active").pk

    def fresh_code(self, user):
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[user.user_id]).update(totp_last_counter=None)
        return totp.totp_code(self.secrets[user.user_id], timezone.now())

    def api(self, user):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(user)['access']}")
        return client

    def step_down(self, user, **overrides):
        body = {"authority_password": PASSWORD, "authority_code": self.fresh_code(user), "confirm": True}
        body.update(overrides)
        return self.api(user).post(self.url, body, format="json")

    def authorization(self, user, target=None, code=None):
        return authz.authorize_protected_operation(
            actor=user, operation=authz.OPERATION_STEP_DOWN, target_id=(target or user).pk, scope=authz.STEP_DOWN_SCOPE,
            current_password=PASSWORD, code=code or self.fresh_code(user),
        )

    def assignment(self, user):
        return ProtectedAuthorityHolder.objects.get(pk=self.holders[user.user_id])

    def active_count(self):
        return ProtectedAuthorityHolder.objects.filter(status="active").count()

    def snapshot(self, user):
        row = User.objects.get(pk=user.pk)
        return (row.status, row.role_id, row.email, row.password_hash, row.must_change_password, row.display_name)

    def audits(self, action=None):
        queryset = AuditLog.objects.filter(target_label="Protected authority step-down")
        return queryset.filter(action=action) if action else queryset

    def assert_clean_audits(self, *forbidden):
        text = " ".join(f"{a.details} {a.metadata}" for a in AuditLog.objects.all())
        for item in (PASSWORD, "authority_password", *forbidden):
            self.assertNotIn(item, text)

    def enroll_through_api(self, user):
        api = self.api(user)
        issued = api.post(reverse("authority-enrollment-challenge"), {"current_password": PASSWORD}, format="json")
        self.assertEqual(issued.status_code, 200, issued.content)
        email_code = re.search(r"enrollment code is: (\d{6})", mail.outbox[-1].body).group(1)
        begun = api.post(reverse("authority-enrollment-begin"), {
            "current_password": PASSWORD, "challenge_id": issued.json()["challengeId"], "email_code": email_code}, format="json")
        secret = begun.json()["secret"]
        code = totp.totp_code(totp.decode_totp_secret(secret), timezone.now())
        done = api.post(reverse("authority-enrollment-confirm"), {"current_password": PASSWORD, "authenticator_code": code}, format="json")
        self.secrets[user.user_id] = totp.decode_totp_secret(secret)
        return done

    # ------------------------------------------------------------------ success
    def test_a_holder_steps_down_while_another_usable_holder_remains(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        before = self.snapshot(self.alice)
        rows_before = ProtectedAuthorityHolder.objects.count()
        response = self.step_down(self.alice)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json(), {"steppedDown": True})
        self.assertIn("no-store", response["Cache-Control"])
        row = self.assignment(self.alice)
        self.assertEqual((row.status, row.revoked_by_id), ("revoked", self.alice.user_id))
        self.assertIsNotNone(row.revoked_at)
        self.assertIn("Voluntary", row.revoke_reason)
        self.assertEqual(ProtectedAuthorityHolder.objects.count(), rows_before)  # history kept, nothing deleted
        self.assertEqual(self.assignment(self.bob).status, "active")
        self.assertEqual(self.active_count(), 1)
        self.assertEqual(self.snapshot(self.alice), before)  # the Admin account is untouched
        completed = self.audits("authority_step_down_completed").get()
        self.assertEqual((completed.status, completed.metadata["remaining_usable_holders"]), ("Success", 1))
        self.assert_clean_audits()

    def test_the_former_holder_keeps_normal_admin_permissions_but_loses_protected_ones(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        old_authorization = self.authorization(self.alice, target=self.carol)  # issued while still a holder
        self.assertEqual(self.step_down(self.alice).status_code, 200)
        api = self.api(self.alice)
        self.assertEqual(api.get(reverse("managed-user-list-create")).status_code, 200)
        staff_change = api.patch(reverse("managed-user-detail", kwargs={"user_id": self.staff.user_id}), {"status": "inactive"}, format="json")
        self.assertEqual(staff_change.status_code, 200)
        protected = api.patch(reverse("managed-user-detail", kwargs={"user_id": self.carol.user_id}),
                              {"status": "suspended", "authority_password": PASSWORD, "authority_code": "123456"}, format="json")
        self.assertEqual(protected.status_code, 403)
        # An authorization obtained before stepping down cannot be used any more, in any operation.
        from .account_services import update_managed_user
        with self.assertRaises(authz.ProtectedOperationDenied):
            update_managed_user(actor=self.alice, user_id=self.carol.user_id, status="suspended", authorization=old_authorization)
        with self.assertRaises(authz.ProtectedOperationDenied):
            stepdown.step_down(actor=self.alice, authorization=self.authorization_after_removal_stub())
        self.assertEqual(User.objects.get(pk=self.carol.pk).status, "active")

    def authorization_after_removal_stub(self):
        return authz.AuthorityAuthorization(
            actor_id=self.alice.user_id, operation=authz.OPERATION_STEP_DOWN, target_id=self.alice.user_id,
            scope=authz.STEP_DOWN_SCOPE, issued_at=timezone.now(),
        )

    # ------------------------------------------------------------------ refusals: successors
    def test_a_sole_holder_cannot_step_down_and_no_code_is_spent(self):
        self.make_holder(self.alice)
        response = self.step_down(self.alice)
        self.assertEqual((response.status_code, response.json()["code"]), (400, "no_successor"))
        self.assertEqual(self.assignment(self.alice).status, "active")
        self.assertIsNone(self.assignment(self.alice).totp_last_counter)  # refused before any code was consumed
        self.assertEqual(self.audits("authority_step_down_refused").get().metadata["reason"], "no_successor")

    def test_pending_revoked_and_unusable_holders_are_not_successors(self):
        self.make_holder(self.alice)
        now = timezone.now()
        ProtectedAuthorityHolder.objects.create(  # a pending nominee does not count
            holder_id=uuid.uuid4(), user=self.bob, status="pending_enrollment", granted_how="recovery",
            granted_at=now, created_at=now, updated_at=now)
        self.assertEqual(self.step_down(self.alice).json()["code"], "no_successor")
        ProtectedAuthorityHolder.objects.filter(user=self.bob).update(status="revoked", revoked_at=now, revoke_reason="test")
        self.assertEqual(self.step_down(self.alice).json()["code"], "no_successor")
        self.make_holder(self.carol)  # now an active successor exists...
        User.objects.filter(pk=self.carol.pk).update(must_change_password=True)  # ...but it is not usable
        self.assertEqual(self.step_down(self.alice).json()["code"], "no_successor")
        self.assertEqual(self.assignment(self.alice).status, "active")
        User.objects.filter(pk=self.carol.pk).update(must_change_password=False)
        self.assertEqual(self.step_down(self.alice).status_code, 200)

    def test_the_service_recounts_successors_inside_the_transaction(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        authorization = self.authorization(self.alice)
        User.objects.filter(pk=self.bob.pk).update(must_change_password=True)  # changes after authorization
        with self.assertRaises(stepdown.StepDownError) as caught:
            stepdown.step_down(actor=self.alice, authorization=authorization)
        self.assertEqual(caught.exception.reason, "no_successor")
        self.assertEqual(self.assignment(self.alice).status, "active")

    # ------------------------------------------------------------------ refusals: credentials and callers
    def test_wrong_missing_replayed_and_stale_credentials_are_refused(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        for overrides in ({"authority_password": "wrong"}, {"authority_code": "000000"}, {"authority_code": ""}):
            self.assertEqual(self.step_down(self.alice, **overrides).status_code, 403, overrides)
        self.assertEqual(self.api(self.alice).post(self.url, {"confirm": True}, format="json").status_code, 403)
        # The explicit confirmation is mandatory.
        for body in ({"confirm": False}, {}):
            payload = {"authority_password": PASSWORD, "authority_code": self.fresh_code(self.alice), **body}
            self.assertEqual(self.api(self.alice).post(self.url, payload, format="json").status_code, 400)
        self.assertEqual(self.assignment(self.alice).status, "active")
        # Replay: the code from a successful call cannot be used again.
        good = {"authority_password": PASSWORD, "authority_code": self.fresh_code(self.bob), "confirm": True}
        # (Bob steps down; Alice stays, so the count is safe.)
        self.assertEqual(self.api(self.bob).post(self.url, good, format="json").status_code, 200)
        self.assertEqual(self.api(self.bob).post(self.url, good, format="json").status_code, 403)
        # A stale authorization object is refused inside the transaction.
        stale = authz.AuthorityAuthorization(
            actor_id=self.alice.user_id, operation=authz.OPERATION_STEP_DOWN, target_id=self.alice.user_id,
            scope=authz.STEP_DOWN_SCOPE, issued_at=timezone.now() - authz.AUTHORIZATION_MAX_AGE - timedelta(seconds=1))
        with self.assertRaises(authz.ProtectedOperationDenied):
            stepdown.step_down(actor=self.alice, authorization=stale)
        self.assertEqual(self.assignment(self.alice).status, "active")
        self.assert_clean_audits(good["authority_code"], "000000")

    def test_ordinary_admins_staff_and_anonymous_callers_cannot_step_down(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        body = {"authority_password": PASSWORD, "authority_code": "123456", "confirm": True}
        self.assertEqual(self.api(self.ordinary).post(self.url, body, format="json").status_code, 403)
        self.assertEqual(self.api(self.staff).post(self.url, body, format="json").status_code, 403)
        self.assertEqual(APIClient().post(self.url, body, format="json").status_code, 401)
        self.assertEqual(self.active_count(), 2)

    def test_a_holder_cannot_step_down_another_holder(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        for key in ("user_id", "holder_id", "target"):
            response = self.api(self.alice).post(self.url, {
                "authority_password": PASSWORD, "authority_code": self.fresh_code(self.alice), "confirm": True,
                key: str(self.bob.user_id)}, format="json")
            self.assertEqual(response.status_code, 400, key)  # no field can name another holder
        # An authorization for Bob cannot be used by Alice, nor for Alice by Bob.
        for_bob = self.authorization(self.bob)
        with self.assertRaises(authz.ProtectedOperationDenied):
            stepdown.step_down(actor=self.alice, authorization=for_bob)
        self.assertEqual(self.active_count(), 2)
        self.assertEqual(self.assignment(self.bob).status, "active")
        self.assertEqual(self.assignment(self.alice).status, "active")

    def test_missing_encryption_configuration_fails_closed(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        body = {"authority_password": PASSWORD, "authority_code": self.fresh_code(self.alice), "confirm": True}
        counter = self.assignment(self.alice).totp_last_counter
        for value in ("", "bad-key"):
            with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=value):
                self.assertEqual(self.api(self.alice).post(self.url, body, format="json").status_code, 403)
        self.assertEqual(self.assignment(self.alice).status, "active")
        self.assertEqual(self.assignment(self.alice).totp_last_counter, counter)

    # ------------------------------------------------------------------ concurrency
    def _race(self, holders):
        authorizations = {h: self.authorization(h) for h in holders}
        barrier = threading.Barrier(len(holders))
        results = {}

        def run(holder):
            try:
                barrier.wait(timeout=10)
                actor = User.objects.select_related("role").get(pk=holder.pk)
                results[holder.pk] = stepdown.step_down(actor=actor, authorization=authorizations[holder])
            except Exception as error:  # noqa: BLE001
                results[holder.pk] = error
            finally:
                connections.close_all()

        threads = [threading.Thread(target=run, args=(h,), daemon=True) for h in holders]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        return list(results.values())

    def test_two_simultaneous_step_downs_cannot_remove_the_last_holder(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        outcomes = self._race([self.alice, self.bob])
        self.assertEqual(sum(isinstance(r, ProtectedAuthorityHolder) for r in outcomes), 1, outcomes)
        refused = [r for r in outcomes if isinstance(r, stepdown.StepDownError)]
        self.assertEqual([r.reason for r in refused], ["no_successor"])
        self.assertEqual(self.active_count(), 1)

    def test_three_simultaneous_step_downs_leave_exactly_one_holder(self):
        for holder in (self.alice, self.bob, self.carol):
            self.make_holder(holder)
        outcomes = self._race([self.alice, self.bob, self.carol])
        self.assertEqual(sum(isinstance(r, ProtectedAuthorityHolder) for r in outcomes), 2, outcomes)
        self.assertEqual(self.active_count(), 1)

    # ------------------------------------------------------------------ history and re-assignment
    def test_a_revoked_assignment_cannot_be_reactivated_and_return_needs_a_new_nomination(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        self.assertEqual(self.step_down(self.alice).status_code, 200)
        old = self.assignment(self.alice)
        for change in ({"status": "active"}, {"revoke_reason": "edited"}, {"revoked_at": None}):
            with self.assertRaises(IntegrityError):
                with transaction.atomic():
                    ProtectedAuthorityHolder.objects.filter(pk=old.pk).update(**change)
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                ProtectedAuthorityHolder.objects.filter(pk=old.pk).delete()
        # Authority can come back only through nomination (the sole holder may nominate alone) and enrollment.
        proposed = self.api(self.bob).post(reverse("authority-nominations"), {
            "nominee_user_id": str(self.alice.user_id), "authority_password": PASSWORD,
            "authority_code": self.fresh_code(self.bob)}, format="json")
        self.assertEqual(proposed.status_code, 201, proposed.content)
        request_id = proposed.json()["id"]
        accepted = self.api(self.alice).post(reverse("authority-nomination-accept", kwargs={"request_id": request_id}),
                                             {"current_password": PASSWORD}, format="json")
        self.assertEqual(accepted.status_code, 200, accepted.content)
        self.assertEqual(self.enroll_through_api(self.alice).status_code, 200)
        rows = ProtectedAuthorityHolder.objects.filter(user=self.alice).order_by("granted_at")
        self.assertEqual([r.status for r in rows], ["revoked", "active"])  # a NEW row; the old one is untouched
        self.assertNotEqual(rows[0].pk, rows[1].pk)
        self.assertEqual(AuthorityRequest.objects.get(pk=request_id).state, "completed")

    def test_open_nominations_by_the_holder_cannot_be_accepted_after_they_step_down(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        proposed = self.api(self.alice).post(reverse("authority-nominations"), {
            "nominee_user_id": str(self.carol.user_id), "authority_password": PASSWORD,
            "authority_code": self.fresh_code(self.alice)}, format="json")
        self.assertEqual(proposed.status_code, 201)
        request_id = proposed.json()["id"]
        cosigned = self.api(self.bob).post(reverse("authority-nomination-cosign", kwargs={"request_id": request_id}),
                                           {"authority_password": PASSWORD, "authority_code": self.fresh_code(self.bob)}, format="json")
        self.assertEqual(cosigned.status_code, 200)
        self.assertEqual(self.step_down(self.alice).status_code, 200)
        refused = self.api(self.carol).post(reverse("authority-nomination-accept", kwargs={"request_id": request_id}),
                                            {"current_password": PASSWORD}, format="json")
        self.assertEqual(refused.json()["code"], "proposer_not_active")
        self.assertFalse(ProtectedAuthorityHolder.objects.filter(user=self.carol).exists())
