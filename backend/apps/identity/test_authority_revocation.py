"""Phase 3E-4D-A tests: involuntary revocation of an active Protected Authority holder (two independent approvals).

Real enrollment, JWTs and API requests on the isolated test_ database. Fixtures are committed and removed in tearDown.
All values are synthetic.
"""

import os
import threading
import unittest
import uuid
from datetime import timedelta

from cryptography.fernet import Fernet
from django.conf import settings
from django.db import IntegrityError, connection, connections, transaction
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import AuditLog, AuthorityRequest, Notification, ProtectedAuthorityHolder, Role, User

from . import authority_authorization as authz
from . import authority_enrollment as enrollment
from . import authority_revocation as revocation
from . import authority_totp as totp
from .passwords import hash_password
from .services import issue_login_tokens

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
PASSWORD = "synthetic-revocation-password"


def _rates():
    base = {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]}
    base.update({"authority_nomination": "1000/hour"})
    return {**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": base}


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
@override_settings(REST_FRAMEWORK=_rates())
class RevocationTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        self._cleanup()
        override = override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=Fernet.generate_key().decode("ascii"))
        override.enable()
        self.addCleanup(override.disable)
        self.secrets, self.holders = {}, {}
        self.alice = self.user("alice")
        self.bob = self.user("bob")
        self.carol = self.user("carol")
        self.dave = self.user("dave")
        self.ordinary = self.user("ordinary")
        self.url = reverse("authority-revocations")

    def tearDown(self):
        self._cleanup()

    @staticmethod
    def _cleanup():
        with connection.cursor() as cursor:
            cursor.execute("TRUNCATE protected_authority_holders, authority_requests")
            cursor.execute("DELETE FROM audit_logs WHERE target_label = 'Protected authority revocation'")
            cursor.execute("SELECT user_id FROM users WHERE email LIKE 'rev-%@example.invalid'")
            ids = [row[0] for row in cursor.fetchall()]
            if ids:
                cursor.execute("DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR entity_id = ANY(%s)", (ids, ids))
                cursor.execute("DELETE FROM notifications WHERE recipient_user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM identity_login_mfa_challenges WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM identity_refresh_token_sessions WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM users WHERE user_id = ANY(%s)", (ids,))

    # ------------------------------------------------------------------ helpers
    def user(self, name):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code="admin"),
            email=f"rev-{name}-{uuid.uuid4().hex[:8]}@example.invalid", display_name=name.title(),
            password_hash=hash_password(PASSWORD), status="active", created_at=now, updated_at=now,
        )

    def make_holder(self, *users):
        for user in users:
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

    def creds(self, user, **overrides):
        values = {"authority_password": PASSWORD, "authority_code": self.fresh_code(user)}
        values.update(overrides)
        return values

    def propose(self, actor, target, **overrides):
        return self.api(actor).post(self.url, {"target_user_id": str(target.user_id), **self.creds(actor), **overrides}, format="json")

    def act(self, name, actor, request_id, **overrides):
        return self.api(actor).post(
            reverse(f"authority-revocation-{name}", kwargs={"request_id": request_id}), {**self.creds(actor), **overrides}, format="json")

    def row(self, request_id):
        return AuthorityRequest.objects.get(pk=request_id)

    def assignment(self, user):
        return ProtectedAuthorityHolder.objects.get(pk=self.holders[user.user_id])

    def active_count(self):
        return ProtectedAuthorityHolder.objects.filter(status="active").count()

    def audits(self, action=None):
        queryset = AuditLog.objects.filter(target_label="Protected authority revocation")
        return queryset.filter(action=action) if action else queryset

    def snapshot(self, user):
        row = User.objects.get(pk=user.pk)
        return (row.status, row.role_id, row.email, row.password_hash, row.must_change_password)

    def old_proposal(self, proposer, target, age=timedelta(days=4)):
        when = timezone.now() - age
        return AuthorityRequest.objects.create(
            request_id=uuid.uuid4(), kind="revoke", subject_user=target, proposed_by=proposer, state="proposed",
            expires_at=when + revocation.PROPOSAL_VALIDITY, created_at=when, updated_at=when)

    def authorization(self, operation, actor, target, scope, code=None):
        return authz.authorize_protected_operation(
            actor=actor, operation=operation, target_id=target.pk, scope=scope,
            current_password=PASSWORD, code=code or self.fresh_code(actor))

    def assert_clean_audits(self, *forbidden):
        text = " ".join(f"{a.details} {a.metadata}" for a in AuditLog.objects.all())
        for item in (PASSWORD, "authority_password", *forbidden):
            self.assertNotIn(item, text)

    # ------------------------------------------------------------------ success
    def test_two_independent_non_target_holders_can_revoke_the_third(self):
        self.make_holder(self.alice, self.bob, self.carol)
        before = self.snapshot(self.carol)
        rows = ProtectedAuthorityHolder.objects.count()
        old_authorization = self.authorization(authz.OPERATION_UPDATE, self.carol, self.ordinary, ("status:suspended",))
        proposed = self.propose(self.alice, self.carol, note="Left the office")
        self.assertEqual(proposed.status_code, 201, proposed.content)
        request_id = proposed.json()["id"]
        self.assertEqual(self.assignment(self.carol).status, "active")  # a proposal alone changes nothing
        self.assertEqual(self.api(self.carol).get(self.url).json()["results"][0]["id"], request_id)  # the target can see it
        self.assertEqual(self.api(self.ordinary).get(self.url).json()["results"], [])
        approved = self.act("approve", self.bob, request_id)
        self.assertEqual(approved.status_code, 200, approved.content)
        self.assertEqual(approved.json()["state"], "completed")
        row = self.row(request_id)
        self.assertEqual((row.proposed_by_id, row.cosigned_by_id), (self.alice.user_id, self.bob.user_id))
        revoked = self.assignment(self.carol)
        self.assertEqual((revoked.status, revoked.revoked_by_id), ("revoked", self.bob.user_id))
        self.assertIn("two independent", revoked.revoke_reason)
        self.assertEqual(ProtectedAuthorityHolder.objects.count(), rows)  # history kept
        self.assertEqual(self.active_count(), 2)
        self.assertEqual(self.snapshot(self.carol), before)  # the Admin account is untouched
        for action in ("authority_revocation_proposed", "authority_revocation_completed"):
            self.assertEqual(self.audits(action).count(), 1, action)
        self.assertEqual(self.audits("authority_revocation_completed").get().metadata["approved_by"], str(self.bob.user_id))
        self.assertTrue(Notification.objects.filter(recipient_user_id=self.carol.user_id, notification_type="authority_revocation_completed").exists())
        self.assert_clean_audits()
        # Carol loses Protected Authority at once but keeps ordinary Admin permissions.
        api = self.api(self.carol)
        self.assertEqual(api.get(reverse("managed-user-list-create")).status_code, 200)
        denied = api.patch(reverse("managed-user-detail", kwargs={"user_id": self.ordinary.user_id}),
                           {"status": "suspended", "authority_password": PASSWORD, "authority_code": "123456"}, format="json")
        self.assertEqual(denied.status_code, 403)
        from .account_services import update_managed_user
        with self.assertRaises(authz.ProtectedOperationDenied):  # an authorization issued before the revocation is dead
            update_managed_user(actor=self.carol, user_id=self.ordinary.user_id, status="suspended", authorization=old_authorization)
        # A revoked assignment and a finished request are immutable history.
        for change in ({"status": "active"}, {"revoke_reason": "edited"}):
            with self.assertRaises(IntegrityError):
                with transaction.atomic():
                    ProtectedAuthorityHolder.objects.filter(pk=revoked.pk).update(**change)
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                AuthorityRequest.objects.filter(pk=request_id).update(state="proposed")

    # ------------------------------------------------------------------ not enough holders
    def test_fewer_than_two_usable_non_target_holders_refuses_ordinary_revocation(self):
        self.make_holder(self.alice, self.bob)
        refused = self.propose(self.alice, self.bob)  # only Alice would remain: one holder cannot revoke another
        self.assertEqual((refused.status_code, refused.json()["code"]), (400, "insufficient_holders"))
        self.assertEqual(AuthorityRequest.objects.count(), 0)
        self.assertIsNone(self.assignment(self.alice).totp_last_counter)  # refused before a code was spent
        self.assertEqual(self.active_count(), 2)
        solo = self.user("solo")
        self.make_holder(solo)
        self.assertEqual(self.active_count(), 3)
        User.objects.filter(pk=solo.pk).update(must_change_password=True)  # a holder who is not usable does not count
        self.assertEqual(self.propose(self.alice, self.bob).json()["code"], "insufficient_holders")

    def test_a_single_holder_cannot_revoke_anyone_and_nobody_can_revoke_the_only_holder(self):
        self.make_holder(self.alice)
        self.assertEqual(self.propose(self.alice, self.bob).json()["code"], "target_not_active_holder")
        self.assertEqual(self.propose(self.alice, self.alice).json()["code"], "self_target")
        self.assertEqual(self.active_count(), 1)

    # ------------------------------------------------------------------ independence
    def test_proposer_and_approver_must_differ_and_the_target_has_no_say(self):
        self.make_holder(self.alice, self.bob, self.carol)
        request_id = self.propose(self.alice, self.carol).json()["id"]
        same = self.act("approve", self.alice, request_id)
        self.assertEqual((same.status_code, same.json()["code"]), (400, "approver_not_independent"))
        own = self.act("approve", self.carol, request_id)
        self.assertEqual((own.status_code, own.json()["code"]), (400, "target_cannot_approve"))
        self.assertEqual(self.act("cancel", self.carol, request_id).status_code, 403)  # the target cannot cancel it
        self.assertEqual(self.act("cancel", self.bob, request_id).status_code, 403)    # nor can anyone but the proposer
        self.assertEqual(self.propose(self.carol, self.carol).json()["code"], "self_target")  # nor propose their own removal
        self.assertEqual(self.row(request_id).state, "proposed")
        self.assertEqual(self.assignment(self.carol).status, "active")
        # The same rules hold at the service boundary with genuine authorizations in hand.
        proposer_auth = self.authorization(authz.OPERATION_REVOKE_APPROVE, self.alice, self.carol, revocation.approve_scope(request_id))
        with self.assertRaises(revocation.RevocationError) as caught:
            revocation.approve_revocation(actor=self.alice, request_id=uuid.UUID(request_id), authorization=proposer_auth)
        self.assertEqual(caught.exception.reason, "approver_not_independent")
        target_auth = self.authorization(authz.OPERATION_REVOKE_APPROVE, self.carol, self.carol, revocation.approve_scope(request_id))
        with self.assertRaises(revocation.RevocationError) as caught:
            revocation.approve_revocation(actor=self.carol, request_id=uuid.UUID(request_id), authorization=target_auth)
        self.assertEqual(caught.exception.reason, "target_cannot_approve")
        self.assertEqual(self.assignment(self.carol).status, "active")

    def test_ordinary_admins_cannot_propose_or_approve(self):
        self.make_holder(self.alice, self.bob, self.carol)
        body = {"target_user_id": str(self.carol.user_id), "authority_password": PASSWORD, "authority_code": "123456"}
        self.assertEqual(self.api(self.ordinary).post(self.url, body, format="json").status_code, 403)
        request_id = self.propose(self.alice, self.carol).json()["id"]
        denied = self.api(self.ordinary).post(reverse("authority-revocation-approve", kwargs={"request_id": request_id}),
                                              {"authority_password": PASSWORD, "authority_code": "123456"}, format="json")
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(APIClient().post(self.url, body, format="json").status_code, 401)
        self.assertEqual(self.assignment(self.carol).status, "active")

    # ------------------------------------------------------------------ credentials
    def test_wrong_missing_and_replayed_credentials_are_refused(self):
        self.make_holder(self.alice, self.bob, self.carol, self.dave)
        for overrides in ({"authority_password": "wrong"}, {"authority_code": "000000"}, {"authority_code": ""}):
            self.assertEqual(self.propose(self.alice, self.carol, **overrides).status_code, 403, overrides)
        good = self.creds(self.alice)
        ok = self.api(self.alice).post(self.url, {"target_user_id": str(self.carol.user_id), **good}, format="json")
        self.assertEqual(ok.status_code, 201)
        request_id = ok.json()["id"]
        replay = self.api(self.alice).post(self.url, {"target_user_id": str(self.dave.user_id), **good}, format="json")
        self.assertEqual(replay.status_code, 403)  # the code is spent
        for overrides in ({"authority_password": "wrong"}, {"authority_code": "000000"}, {"authority_code": ""}):
            self.assertEqual(self.act("approve", self.bob, request_id, **overrides).status_code, 403, overrides)
        approve_body = self.creds(self.bob)
        url = reverse("authority-revocation-approve", kwargs={"request_id": request_id})
        self.assertEqual(self.api(self.bob).post(url, approve_body, format="json").status_code, 200)
        second = self.propose(self.alice, self.dave)  # another open request: Bob's spent code cannot approve it
        self.assertEqual(second.status_code, 201, second.content)
        second_url = reverse("authority-revocation-approve", kwargs={"request_id": second.json()["id"]})
        self.assertEqual(self.api(self.bob).post(second_url, approve_body, format="json").status_code, 403)  # replayed code
        self.assertEqual(self.assignment(self.dave).status, "active")
        self.assert_clean_audits(good["authority_code"], approve_body["authority_code"], "000000")

    def test_missing_encryption_configuration_fails_closed(self):
        self.make_holder(self.alice, self.bob, self.carol)
        creds = self.creds(self.alice)
        for value in ("", "bad-key"):
            with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=value):
                response = self.api(self.alice).post(self.url, {"target_user_id": str(self.carol.user_id), **creds}, format="json")
            self.assertEqual(response.status_code, 403)
        self.assertEqual(AuthorityRequest.objects.count(), 0)

    def test_authorizations_are_bound_to_the_request_target_actor_and_operation(self):
        self.make_holder(self.alice, self.bob, self.carol, self.dave)
        first = uuid.UUID(self.propose(self.alice, self.carol).json()["id"])
        second = uuid.UUID(self.propose(self.alice, self.dave).json()["id"])
        for_first = self.authorization(authz.OPERATION_REVOKE_APPROVE, self.bob, self.carol, revocation.approve_scope(first))
        with self.assertRaises(authz.ProtectedOperationDenied):  # another request
            revocation.approve_revocation(actor=self.bob, request_id=second, authorization=for_first)
        with self.assertRaises(authz.ProtectedOperationDenied):  # another actor
            revocation.approve_revocation(actor=self.dave, request_id=first, authorization=for_first)
        wrong_operation = self.authorization(authz.OPERATION_REVOKE_CANCEL, self.bob, self.carol, revocation.cancel_scope(first))
        with self.assertRaises(authz.ProtectedOperationDenied):  # a cancel authorization is not an approval
            revocation.approve_revocation(actor=self.bob, request_id=first, authorization=wrong_operation)
        for none in (None, "approved"):
            with self.assertRaises(authz.ProtectedOperationDenied):  # no revocation without a real authorization
                revocation.approve_revocation(actor=self.bob, request_id=first, authorization=none)
        self.assertEqual(self.active_count(), 4)
        self.assertIsNotNone(revocation.approve_revocation(actor=self.bob, request_id=first, authorization=for_first))
        self.assertEqual(self.active_count(), 3)

    # ------------------------------------------------------------------ duplicates, expiry, cancellation, staleness
    def test_duplicate_proposals_and_repeated_approvals_are_refused(self):
        self.make_holder(self.alice, self.bob, self.carol, self.dave)
        first = self.propose(self.alice, self.carol)
        self.assertEqual(first.status_code, 201)
        duplicate = self.propose(self.bob, self.carol)
        self.assertEqual((duplicate.status_code, duplicate.json()["code"]), (400, "duplicate_proposal"))
        self.assertEqual(AuthorityRequest.objects.count(), 1)
        request_id = first.json()["id"]
        self.assertEqual(self.act("approve", self.bob, request_id).status_code, 200)
        again = self.act("approve", self.dave, request_id)
        self.assertEqual((again.status_code, again.json()["code"]), (400, "not_open"))
        self.assertEqual(self.audits("authority_revocation_completed").count(), 1)
        self.assertEqual(self.active_count(), 3)

    def test_expired_cancelled_and_stale_requests_cannot_execute(self):
        self.make_holder(self.alice, self.bob, self.carol, self.dave)
        # expired
        stale = self.old_proposal(self.alice, self.carol)
        refused = self.act("approve", self.bob, str(stale.pk))
        self.assertEqual((refused.status_code, refused.json()["code"]), (400, "not_open"))  # the precheck sees it is over
        self.assertEqual(self.assignment(self.carol).status, "active")
        auth = self.authorization(authz.OPERATION_REVOKE_APPROVE, self.bob, self.carol, revocation.approve_scope(stale.pk))
        with self.assertRaises(revocation.RevocationExpired):
            revocation.approve_revocation(actor=self.bob, request_id=stale.pk, authorization=auth)
        self.assertEqual(self.row(stale.pk).state, "expired")
        self.assertEqual(self.audits("authority_revocation_expired").count(), 1)
        self.assertEqual(self.assignment(self.carol).status, "active")
        # an unobserved stale proposal does not block a new one
        another = self.old_proposal(self.alice, self.dave)
        self.assertEqual(self.propose(self.bob, self.dave).status_code, 201)
        self.assertEqual(self.row(another.pk).state, "expired")
        # cancelled by the proposer: only they can, and it can no longer be approved
        request_id = self.propose(self.alice, self.carol).json()["id"]
        self.assertEqual(self.act("cancel", self.alice, request_id).status_code, 200)
        self.assertEqual(self.row(request_id).state, "cancelled")
        self.assertEqual(self.act("approve", self.bob, request_id).json()["code"], "not_open")
        self.assertEqual(self.audits("authority_revocation_cancelled").count(), 1)
        self.assertEqual(self.assignment(self.carol).status, "active")

    def test_a_proposal_goes_stale_when_the_situation_changes(self):
        self.make_holder(self.alice, self.bob, self.carol)
        request_id = uuid.UUID(self.propose(self.alice, self.carol).json()["id"])
        auth = self.authorization(authz.OPERATION_REVOKE_APPROVE, self.bob, self.carol, revocation.approve_scope(request_id))
        User.objects.filter(pk=self.alice.pk).update(must_change_password=True)  # the proposer is no longer usable
        with self.assertRaises(revocation.RevocationError) as caught:
            revocation.approve_revocation(actor=self.bob, request_id=request_id, authorization=auth)
        self.assertIn(caught.exception.reason, {"proposer_not_usable", "insufficient_holders"})
        self.assertEqual(self.assignment(self.carol).status, "active")
        User.objects.filter(pk=self.alice.pk).update(must_change_password=False)
        # the target left on their own (voluntary step-down is separate): nothing left to revoke
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[self.carol.user_id]).update(
            status="revoked", revoked_at=timezone.now(), revoke_reason="stepped down")
        auth2 = self.authorization(authz.OPERATION_REVOKE_APPROVE, self.bob, self.carol, revocation.approve_scope(request_id))
        with self.assertRaises(revocation.RevocationError) as caught:
            revocation.approve_revocation(actor=self.bob, request_id=request_id, authorization=auth2)
        self.assertEqual(caught.exception.reason, "target_not_active_holder")
        self.assertEqual(self.audits("authority_revocation_completed").count(), 0)

    # ------------------------------------------------------------------ concurrency
    def test_concurrent_approvals_revoke_exactly_once(self):
        self.make_holder(self.alice, self.bob, self.carol, self.dave)
        request_id = uuid.UUID(self.propose(self.alice, self.dave).json()["id"])
        approvers = (self.bob, self.carol)
        authorizations = {a: self.authorization(authz.OPERATION_REVOKE_APPROVE, a, self.dave, revocation.approve_scope(request_id)) for a in approvers}
        barrier = threading.Barrier(2)
        results = {}

        def run(approver):
            try:
                barrier.wait(timeout=10)
                actor = User.objects.select_related("role").get(pk=approver.pk)
                results[approver.pk] = revocation.approve_revocation(actor=actor, request_id=request_id, authorization=authorizations[approver])
            except Exception as error:  # noqa: BLE001
                results[approver.pk] = error
            finally:
                connections.close_all()

        threads = [threading.Thread(target=run, args=(a,), daemon=True) for a in approvers]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        outcomes = list(results.values())
        self.assertEqual(sum(isinstance(r, AuthorityRequest) for r in outcomes), 1, outcomes)
        self.assertEqual([r.reason for r in outcomes if isinstance(r, revocation.RevocationError)], ["not_open"])
        self.assertEqual(self.audits("authority_revocation_completed").count(), 1)
        self.assertEqual(self.assignment(self.dave).status, "revoked")
        self.assertEqual(self.active_count(), 3)

    def test_concurrent_proposals_create_exactly_one_request(self):
        self.make_holder(self.alice, self.bob, self.carol, self.dave)
        proposers = (self.alice, self.bob, self.carol)
        authorizations = {p: self.authorization(authz.OPERATION_REVOKE_PROPOSE, p, self.dave, revocation.propose_scope()) for p in proposers}
        barrier = threading.Barrier(3)
        results = {}

        def run(proposer):
            try:
                barrier.wait(timeout=10)
                actor = User.objects.select_related("role").get(pk=proposer.pk)
                results[proposer.pk] = revocation.propose_revocation(actor=actor, target_id=self.dave.user_id, authorization=authorizations[proposer])
            except Exception as error:  # noqa: BLE001
                results[proposer.pk] = error
            finally:
                connections.close_all()

        threads = [threading.Thread(target=run, args=(p,), daemon=True) for p in proposers]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        outcomes = list(results.values())
        self.assertEqual(sum(isinstance(r, AuthorityRequest) for r in outcomes), 1, outcomes)
        self.assertEqual({r.reason for r in outcomes if isinstance(r, revocation.RevocationError)}, {"duplicate_proposal"})
        self.assertEqual(AuthorityRequest.objects.count(), 1)
        self.assertEqual(self.active_count(), 4)

    def test_revoking_never_removes_the_last_usable_holders(self):
        self.make_holder(self.alice, self.bob, self.carol)
        request_id = self.propose(self.alice, self.carol).json()["id"]
        self.assertEqual(self.act("approve", self.bob, request_id).status_code, 200)
        # Alice and Bob remain; neither can be revoked by the other (only one non-target holder would be left).
        self.assertEqual(self.propose(self.alice, self.bob).json()["code"], "insufficient_holders")
        self.assertEqual(self.propose(self.bob, self.alice).json()["code"], "insufficient_holders")
        self.assertEqual(self.active_count(), 2)
