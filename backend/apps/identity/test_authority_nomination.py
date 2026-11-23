"""Phase 3E-4C-A tests: nominating and adding a Protected Authority holder.

Real flow throughout: holders are enrolled through the enrollment service (real encrypted TOTP secrets), HTTP
requests carry real JWTs, nominees enroll through the enrollment API with the locmem mail backend. Isolated
test_ database only; fixtures are committed and removed in tearDown. All values are synthetic.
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
from django.db import connection, connections
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import AuditLog, AuthorityRequest, ProtectedAuthorityHolder, Role, User

from . import authority_authorization as authz
from . import authority_enrollment as enrollment
from . import authority_nomination as nomination
from . import authority_totp as totp
from .passwords import hash_password
from .services import issue_login_tokens

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
PASSWORD = "synthetic-nomination-password"


def _rates():
    base = {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]}
    base.update({"authority_enrollment_challenge": "1000/hour", "authority_enrollment": "1000/hour",
                 "authority_nomination": "1000/hour"})
    return {**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": base}


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
@override_settings(REST_FRAMEWORK=_rates(), MFA_RESEND_COOLDOWN_SECONDS=0)
class NominationTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        self._cleanup()
        override = override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=Fernet.generate_key().decode("ascii"))
        override.enable()
        self.addCleanup(override.disable)
        self.secrets, self.holders = {}, {}
        self.alice = self.user("alice", "admin")  # the first holder
        self.bob = self.user("bob", "admin")      # a nominee
        self.carol = self.user("carol", "admin")  # another candidate
        self.ordinary = self.user("ordinary", "admin")
        self.staff = self.user("staff", "staff")

    def tearDown(self):
        self._cleanup()

    @staticmethod
    def _cleanup():
        with connection.cursor() as cursor:
            cursor.execute("TRUNCATE protected_authority_holders, authority_requests")
            cursor.execute("DELETE FROM audit_logs WHERE target_label = 'Protected authority nomination'")
            cursor.execute("SELECT user_id FROM users WHERE email LIKE 'nom-%@example.invalid'")
            ids = [row[0] for row in cursor.fetchall()]
            if ids:
                cursor.execute("DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR entity_id = ANY(%s)", (ids, ids))
                cursor.execute("DELETE FROM identity_login_mfa_challenges WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM identity_refresh_token_sessions WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM notifications WHERE recipient_user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM users WHERE user_id = ANY(%s)", (ids,))

    # ------------------------------------------------------------------ helpers
    def user(self, name, role, status="active", must_change=False):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code=role),
            email=f"nom-{name}-{uuid.uuid4().hex[:8]}@example.invalid", display_name=name.title(),
            password_hash=hash_password(PASSWORD), status=status, must_change_password=must_change,
            created_at=now, updated_at=now,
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

    def creds(self, user, **overrides):
        values = {"authority_password": PASSWORD, "authority_code": self.fresh_code(user)}
        values.update(overrides)
        return values

    def propose(self, actor, nominee, **overrides):
        body = {"nominee_user_id": str(nominee.user_id), **self.creds(actor), **overrides}
        return self.api(actor).post(reverse("authority-nominations"), body, format="json")

    def action(self, name, actor, request_id, **overrides):
        return self.api(actor).post(
            reverse(f"authority-nomination-{name}", kwargs={"request_id": request_id}), {**self.creds(actor), **overrides}, format="json"
        )

    def nominee_action(self, name, nominee, request_id, password=PASSWORD):
        return self.api(nominee).post(
            reverse(f"authority-nomination-{name}", kwargs={"request_id": request_id}), {"current_password": password}, format="json"
        )

    def old_proposal(self, proposer, nominee, age=timedelta(days=8)):
        """A proposal created `age` ago (created_at is immutable, so it is inserted that way)."""
        when = timezone.now() - age
        return AuthorityRequest.objects.create(
            request_id=uuid.uuid4(), kind="add", subject_user=nominee, proposed_by=proposer, state="proposed",
            expires_at=when + nomination.PROPOSAL_VALIDITY, created_at=when, updated_at=when)

    def row(self, request_id):
        return AuthorityRequest.objects.get(pk=request_id)

    def assignment(self, user, **filters):
        return ProtectedAuthorityHolder.objects.filter(user=user, **filters).first()

    def audits(self, action=None):
        queryset = AuditLog.objects.filter(target_label="Protected authority nomination")
        return queryset.filter(action=action) if action else queryset

    def enroll_through_api(self, nominee):
        api = self.api(nominee)
        issued = api.post(reverse("authority-enrollment-challenge"), {"current_password": PASSWORD}, format="json")
        self.assertEqual(issued.status_code, 200, issued.content)
        email_code = re.search(r"enrollment code is: (\d{6})", mail.outbox[-1].body).group(1)
        begun = api.post(reverse("authority-enrollment-begin"), {
            "current_password": PASSWORD, "challenge_id": issued.json()["challengeId"], "email_code": email_code}, format="json")
        self.assertEqual(begun.status_code, 200, begun.content)
        secret = begun.json()["secret"]
        code = totp.totp_code(totp.decode_totp_secret(secret), timezone.now())
        done = api.post(reverse("authority-enrollment-confirm"), {"current_password": PASSWORD, "authenticator_code": code}, format="json")
        self.secrets[nominee.user_id] = totp.decode_totp_secret(secret)
        return done

    def assert_clean_audits(self, *forbidden):
        text = " ".join(f"{a.details} {a.metadata}" for a in AuditLog.objects.all())
        for item in (PASSWORD, "authority_password", *forbidden):
            self.assertNotIn(item, text)

    # ------------------------------------------------------------------ first holder nominates the second
    def test_the_first_holder_nominates_the_second_who_must_accept_and_enroll(self):
        self.make_holder(self.alice)
        proposed = self.propose(self.alice, self.bob, note="Institutional custodian")
        self.assertEqual(proposed.status_code, 201, proposed.content)
        request_id = proposed.json()["id"]
        self.assertEqual(proposed.json()["state"], "proposed")
        self.assertFalse(proposed.json()["cosigned"])
        self.assertIsNone(self.assignment(self.bob))  # nothing exists for the nominee yet
        # The nominee sees it; an unrelated Admin does not.
        seen = self.api(self.bob).get(reverse("authority-nominations")).json()["results"]
        self.assertEqual([item["id"] for item in seen], [request_id])
        self.assertEqual(self.api(self.carol).get(reverse("authority-nominations")).json()["results"], [])

        accepted = self.nominee_action("accept", self.bob, request_id)
        self.assertEqual(accepted.status_code, 200, accepted.content)
        self.assertEqual(accepted.json()["state"], "accepted")
        pending = self.assignment(self.bob)
        self.assertEqual((pending.status, pending.granted_how, pending.granted_by_id), ("pending_enrollment", "transfer", self.alice.user_id))
        self.assertIsNone(pending.activated_at)
        self.assertIsNone(pending.totp_secret_enc)
        # Accepted but not enrolled: no authority.
        with self.assertRaises(authz.ProtectedOperationDenied):
            authz.authorize_protected_operation(
                actor=self.bob, operation=authz.OPERATION_UPDATE, target_id=self.carol.pk, scope=("status:suspended",),
                current_password=PASSWORD, code="123456",
            )
        self.assertEqual(ProtectedAuthorityHolder.objects.filter(status="active").count(), 1)

        done = self.enroll_through_api(self.bob)
        self.assertEqual(done.status_code, 200, done.content)
        self.assertEqual(self.assignment(self.bob).status, "active")
        self.assertEqual(self.row(request_id).state, "completed")
        self.assertEqual(ProtectedAuthorityHolder.objects.filter(status="active").count(), 2)
        for action in ("authority_nomination_proposed", "authority_nomination_accepted"):
            self.assertEqual(self.audits(action).count(), 1, action)
        self.assert_clean_audits()

    # ------------------------------------------------------------------ cosign
    def test_with_two_holders_another_holder_must_cosign_before_acceptance(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        proposed = self.propose(self.alice, self.carol)
        self.assertEqual(proposed.status_code, 201, proposed.content)
        request_id = proposed.json()["id"]
        refused = self.nominee_action("accept", self.carol, request_id)
        self.assertEqual((refused.status_code, refused.json()["code"]), (400, "cosign_required"))
        self.assertIsNone(self.assignment(self.carol))
        self.assertEqual(self.row(request_id).state, "proposed")
        # The proposer cannot cosign their own proposal, and the nominee (not a holder) cannot cosign at all.
        self.assertEqual(self.action("cosign", self.alice, request_id).status_code, 400)
        self.assertEqual(self.api(self.carol).post(
            reverse("authority-nomination-cosign", kwargs={"request_id": request_id}),
            {"authority_password": PASSWORD, "authority_code": "123456"}, format="json").status_code, 403)
        cosigned = self.action("cosign", self.bob, request_id)
        self.assertEqual(cosigned.status_code, 200, cosigned.content)
        self.assertTrue(cosigned.json()["cosigned"])
        self.assertEqual(self.action("cosign", self.bob, request_id).status_code, 400)  # only once
        self.assertEqual(self.nominee_action("accept", self.carol, request_id).status_code, 200)
        self.assertEqual(self.assignment(self.carol).status, "pending_enrollment")
        self.assertEqual(self.audits("authority_nomination_cosigned").count(), 1)

    def test_a_holder_added_after_the_proposal_makes_a_cosign_necessary(self):
        self.make_holder(self.alice)
        request_id = self.propose(self.alice, self.carol).json()["id"]
        self.make_holder(self.bob)  # a second holder appears before the nominee accepts
        self.assertEqual(self.nominee_action("accept", self.carol, request_id).json()["code"], "cosign_required")

    def test_a_proposer_who_lost_authority_cannot_have_the_nomination_accepted(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        request_id = self.propose(self.alice, self.carol).json()["id"]
        self.assertEqual(self.action("cosign", self.bob, request_id).status_code, 200)
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[self.alice.user_id]).update(
            status="revoked", revoked_at=timezone.now(), revoke_reason="test")
        refused = self.nominee_action("accept", self.carol, request_id)
        self.assertEqual(refused.json()["code"], "proposer_not_active")
        self.assertIsNone(self.assignment(self.carol))

    # ------------------------------------------------------------------ authorization
    def test_ordinary_admins_and_bad_credentials_cannot_nominate(self):
        self.make_holder(self.alice)
        denied = self.api(self.ordinary).post(reverse("authority-nominations"), {
            "nominee_user_id": str(self.bob.user_id), "authority_password": PASSWORD, "authority_code": "123456"}, format="json")
        self.assertEqual(denied.status_code, 403)
        for overrides in ({"authority_password": "wrong"}, {"authority_code": "000000"}, {"authority_code": ""}):
            response = self.propose(self.alice, self.bob, **overrides)
            self.assertEqual(response.status_code, 403, overrides)
        good = self.creds(self.alice)
        ok = self.api(self.alice).post(reverse("authority-nominations"), {"nominee_user_id": str(self.bob.user_id), **good}, format="json")
        self.assertEqual(ok.status_code, 201)
        replay = self.api(self.alice).post(reverse("authority-nominations"), {"nominee_user_id": str(self.carol.user_id), **good}, format="json")
        self.assertEqual(replay.status_code, 403)  # the code is spent
        self.assertEqual(AuthorityRequest.objects.count(), 1)
        self.assertGreaterEqual(AuditLog.objects.filter(action="protected_admin_operation_denied").count(), 5)
        self.assert_clean_audits(good["authority_code"], "000000")

    def test_missing_encryption_configuration_fails_closed(self):
        self.make_holder(self.alice)
        creds = self.creds(self.alice)
        counter = ProtectedAuthorityHolder.objects.get(pk=self.holders[self.alice.user_id]).totp_last_counter
        for value in ("", "bad-key"):
            with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=value):
                response = self.api(self.alice).post(reverse("authority-nominations"), {"nominee_user_id": str(self.bob.user_id), **creds}, format="json")
            self.assertEqual(response.status_code, 403)
        self.assertEqual(AuthorityRequest.objects.count(), 0)
        self.assertEqual(ProtectedAuthorityHolder.objects.get(pk=self.holders[self.alice.user_id]).totp_last_counter, counter)

    def test_generic_payloads_cannot_create_a_nomination_or_authority(self):
        self.make_holder(self.alice)
        for payload in ({"user_id": str(self.bob.user_id)}, {"nominee_user_id": str(self.bob.user_id), "state": "accepted"},
                        {"nominee_user_id": str(self.bob.user_id), "granted_how": "bootstrap"}):
            response = self.api(self.alice).post(reverse("authority-nominations"), {**payload, **self.creds(self.alice)}, format="json")
            self.assertEqual(response.status_code, 400, payload)
        patch = self.api(self.alice).patch(
            reverse("managed-user-detail", kwargs={"user_id": self.bob.user_id}), {"protected_authority": True}, format="json")
        self.assertEqual(patch.status_code, 400)
        self.assertEqual(AuthorityRequest.objects.count(), 0)
        self.assertIsNone(self.assignment(self.bob))

    # ------------------------------------------------------------------ eligibility and duplicates
    def test_self_nomination_ineligible_nominees_and_duplicates_are_refused_without_spending_a_code(self):
        self.make_holder(self.alice)
        ineligible = {
            "self": self.alice, "staff": self.staff,
            "inactive": self.user("inactive", "admin", status="inactive"),
            "must_change": self.user("mustchange", "admin", must_change=True),
        }
        for name, nominee in ineligible.items():
            code = self.fresh_code(self.alice)
            counter = ProtectedAuthorityHolder.objects.get(pk=self.holders[self.alice.user_id]).totp_last_counter
            response = self.api(self.alice).post(reverse("authority-nominations"), {
                "nominee_user_id": str(nominee.user_id), "authority_password": PASSWORD, "authority_code": code}, format="json")
            self.assertEqual(response.status_code, 400, (name, response.content))
            self.assertEqual(ProtectedAuthorityHolder.objects.get(pk=self.holders[self.alice.user_id]).totp_last_counter, counter, name)
        self.assertEqual(AuthorityRequest.objects.count(), 0)
        first = self.propose(self.alice, self.bob)
        self.assertEqual(first.status_code, 201)
        duplicate = self.propose(self.alice, self.bob)
        self.assertEqual((duplicate.status_code, duplicate.json()["code"]), (400, "duplicate_proposal"))
        self.make_holder(self.carol)
        already = self.propose(self.alice, self.carol)  # an existing holder is not a candidate
        self.assertEqual((already.status_code, already.json()["code"]), (400, "already_assigned"))
        self.assertEqual(AuthorityRequest.objects.count(), 1)
        self.assertGreaterEqual(self.audits("authority_nomination_refused").count(), 6)

    def test_concurrent_proposals_for_one_nominee_create_exactly_one_request(self):
        self.make_holder(self.alice)
        authorizations = [
            authz.authorize_protected_operation(
                actor=self.alice, operation=authz.OPERATION_NOMINATE, target_id=self.bob.pk, scope=nomination.nominate_scope(),
                current_password=PASSWORD, code=self.fresh_code(self.alice))
            for _ in range(4)
        ]
        barrier = threading.Barrier(4)
        results = [None] * 4

        def run(index):
            try:
                barrier.wait(timeout=10)
                actor = User.objects.select_related("role").get(pk=self.alice.pk)
                results[index] = nomination.propose_nomination(actor=actor, nominee_id=self.bob.user_id, authorization=authorizations[index])
            except Exception as error:  # noqa: BLE001
                results[index] = error
            finally:
                connections.close_all()

        threads = [threading.Thread(target=run, args=(i,), daemon=True) for i in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        created = [r for r in results if isinstance(r, AuthorityRequest)]
        refused = [r for r in results if isinstance(r, nomination.NominationError)]
        self.assertEqual((len(created), len(refused)), (1, 3), results)
        self.assertEqual({r.reason for r in refused}, {"duplicate_proposal"})
        self.assertEqual(AuthorityRequest.objects.count(), 1)

    def test_concurrent_cosigns_succeed_once(self):
        self.make_holder(self.alice)
        self.make_holder(self.bob)
        self.make_holder(self.carol)
        dave = self.user("dave", "admin")
        request_id = self.propose(self.alice, dave).json()["id"]
        authorizations = {
            holder: authz.authorize_protected_operation(
                actor=holder, operation=authz.OPERATION_COSIGN, target_id=dave.pk, scope=nomination.cosign_scope(request_id),
                current_password=PASSWORD, code=self.fresh_code(holder))
            for holder in (self.bob, self.carol)
        }
        barrier = threading.Barrier(2)
        results = {}

        def run(holder):
            try:
                barrier.wait(timeout=10)
                actor = User.objects.select_related("role").get(pk=holder.pk)
                results[holder.pk] = nomination.cosign_nomination(actor=actor, request_id=uuid.UUID(request_id), authorization=authorizations[holder])
            except Exception as error:  # noqa: BLE001
                results[holder.pk] = error
            finally:
                connections.close_all()

        threads = [threading.Thread(target=run, args=(h,), daemon=True) for h in (self.bob, self.carol)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        outcomes = list(results.values())
        self.assertEqual(sum(isinstance(r, AuthorityRequest) for r in outcomes), 1, outcomes)
        self.assertEqual([r.reason for r in outcomes if isinstance(r, nomination.NominationError)], ["already_cosigned"])
        self.assertIsNotNone(self.row(request_id).cosigned_by_id)

    def test_concurrent_acceptance_creates_exactly_one_pending_assignment(self):
        self.make_holder(self.alice)
        request_id = uuid.UUID(self.propose(self.alice, self.bob).json()["id"])
        barrier = threading.Barrier(3)
        results = [None] * 3

        def run(index):
            try:
                barrier.wait(timeout=10)
                nominee = User.objects.select_related("role").get(pk=self.bob.pk)
                results[index] = nomination.accept_nomination(nominee=nominee, request_id=request_id, current_password=PASSWORD)
            except Exception as error:  # noqa: BLE001
                results[index] = error
            finally:
                connections.close_all()

        threads = [threading.Thread(target=run, args=(i,), daemon=True) for i in range(3)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        self.assertEqual(sum(isinstance(r, ProtectedAuthorityHolder) for r in results), 1, results)
        self.assertEqual(ProtectedAuthorityHolder.objects.filter(user=self.bob).count(), 1)

    # ------------------------------------------------------------------ acceptance, decline, cancel, expiry
    def test_only_the_nominee_can_accept_or_decline_and_the_password_is_required(self):
        self.make_holder(self.alice)
        request_id = self.propose(self.alice, self.bob).json()["id"]
        for other in (self.carol, self.alice, self.ordinary):
            self.assertEqual(self.nominee_action("accept", other, request_id).status_code, 404)
            self.assertEqual(self.nominee_action("decline", other, request_id).status_code, 404)
        self.assertEqual(self.api(self.staff).post(reverse("authority-nomination-accept", kwargs={"request_id": request_id}),
                                                   {"current_password": PASSWORD}, format="json").status_code, 403)
        wrong = self.nominee_action("accept", self.bob, request_id, password="wrong")
        self.assertEqual((wrong.status_code, wrong.json()["code"]), (400, "credentials_invalid"))
        self.assertIsNone(self.assignment(self.bob))
        self.assertEqual(self.row(request_id).state, "proposed")

    def test_decline_and_holder_cancellation_close_the_nomination_and_revoke_a_pending_assignment(self):
        self.make_holder(self.alice)
        first = self.propose(self.alice, self.bob).json()["id"]
        self.assertEqual(self.nominee_action("decline", self.bob, first).status_code, 200)
        self.assertEqual(self.row(first).state, "cancelled")
        self.assertEqual(self.nominee_action("accept", self.bob, first).json()["code"], "not_open")
        self.assertIsNone(self.assignment(self.bob))
        # A holder can cancel a proposal, and an accepted one (revoking the still-pending assignment).
        second = self.propose(self.alice, self.bob).json()["id"]
        self.assertEqual(self.action("cancel", self.alice, second).status_code, 200)
        self.assertEqual(self.row(second).state, "cancelled")
        third = self.propose(self.alice, self.bob).json()["id"]
        self.assertEqual(self.nominee_action("accept", self.bob, third).status_code, 200)
        pending = self.assignment(self.bob, status="pending_enrollment")
        self.assertEqual(self.action("cancel", self.alice, third).status_code, 200)
        pending.refresh_from_db()
        self.assertEqual(pending.status, "revoked")  # kept in history
        self.assertEqual(ProtectedAuthorityHolder.objects.filter(user=self.bob).count(), 1)
        # A cancelled nomination cannot be enrolled: there is nothing pending any more.
        challenge = self.api(self.bob).post(reverse("authority-enrollment-challenge"), {"current_password": PASSWORD}, format="json")
        self.assertEqual(challenge.status_code, 400)
        self.assertFalse(ProtectedAuthorityHolder.objects.filter(user=self.bob, status="active").exists())
        self.assertEqual(ProtectedAuthorityHolder.objects.filter(status="active").count(), 1)
        # Only a holder cancels; an ordinary Admin is refused.
        fourth = self.propose(self.alice, self.bob).json()["id"]
        denied = self.api(self.ordinary).post(reverse("authority-nomination-cancel", kwargs={"request_id": fourth}),
                                              {"authority_password": PASSWORD, "authority_code": "123456"}, format="json")
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(self.row(fourth).state, "proposed")

    def test_an_expired_proposal_cannot_be_accepted_and_is_marked_expired(self):
        self.make_holder(self.alice)
        request_id = str(self.old_proposal(self.alice, self.bob).pk)
        refused = self.nominee_action("accept", self.bob, request_id)
        self.assertEqual((refused.status_code, refused.json()["code"]), (400, "expired"))
        self.assertEqual(self.row(request_id).state, "expired")
        self.assertIsNone(self.assignment(self.bob))
        again = self.propose(self.alice, self.bob)  # the slot is free again
        self.assertEqual(again.status_code, 201, again.content)

    def test_a_stale_unobserved_proposal_does_not_block_a_new_one(self):
        self.make_holder(self.alice)
        old = str(self.old_proposal(self.alice, self.bob).pk)
        self.assertEqual(self.propose(self.alice, self.bob).status_code, 201)
        self.assertEqual(self.row(old).state, "expired")

    def test_an_accepted_nominee_who_does_not_enroll_in_time_cannot_activate_and_can_be_renominated(self):
        self.make_holder(self.alice)
        when = timezone.now() - enrollment.TRANSFER_ENROLLMENT_VALIDITY - timedelta(minutes=1)
        stale_request = AuthorityRequest.objects.create(
            request_id=uuid.uuid4(), kind="add", subject_user=self.bob, proposed_by=self.alice, state="proposed",
            expires_at=timezone.now() + timedelta(days=1), created_at=when, updated_at=when)
        AuthorityRequest.objects.filter(pk=stale_request.pk).update(state="accepted")
        stale = ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(), user=self.bob, status="pending_enrollment", granted_how="transfer", granted_by=self.alice,
            granted_at=when, created_at=when, updated_at=when)
        self.assertEqual(self.api(self.bob).get(reverse("authority-enrollment-status")).json(), {"pending": False})
        self.assertEqual(self.api(self.bob).post(reverse("authority-enrollment-challenge"), {"current_password": PASSWORD}, format="json").status_code, 400)
        self.assertEqual(enrollment.begin_enrollment(user_id=self.bob.user_id, current_password=PASSWORD,
                                                     challenge_check=lambda _u, _h: True).reason, "unavailable")
        self.assertEqual(ProtectedAuthorityHolder.objects.get(pk=stale.pk).status, "pending_enrollment")  # observed, not revoked
        # Re-nominating replaces the stale pending assignment (revoked, never deleted).
        again = self.propose(self.alice, self.bob)
        self.assertEqual(again.status_code, 201, again.content)
        self.assertEqual(self.row(stale_request.pk).state, "expired")
        self.assertEqual(self.nominee_action("accept", self.bob, again.json()["id"]).status_code, 200)
        self.assertEqual(ProtectedAuthorityHolder.objects.get(pk=stale.pk).status, "revoked")
        self.assertEqual(ProtectedAuthorityHolder.objects.filter(user=self.bob).count(), 2)
        self.assertEqual(self.enroll_through_api(self.bob).status_code, 200)

    def test_a_transfer_assignment_without_an_open_accepted_request_cannot_activate(self):
        self.make_holder(self.alice)
        ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(), user=self.bob, status="pending_enrollment", granted_how="transfer", granted_by=self.alice,
            granted_at=timezone.now(), created_at=timezone.now(), updated_at=timezone.now())
        done = self.enroll_through_api(self.bob)
        self.assertEqual(done.status_code, 400)
        self.assertFalse(ProtectedAuthorityHolder.objects.filter(user=self.bob, status="active").exists())

    def test_existing_bootstrap_and_enrollment_rules_are_unchanged(self):
        from . import authority_bootstrap as bootstrap

        # With an active holder, bootstrap is still refused; bootstrap-origin deadlines are untouched.
        self.make_holder(self.alice)
        with self.assertRaises(bootstrap.BootstrapError):
            bootstrap.bootstrap_pending_authority(user_id=self.bob.user_id)
        old = timezone.now() - bootstrap.BOOTSTRAP_PENDING_VALIDITY - timedelta(seconds=1)
        holder = ProtectedAuthorityHolder(holder_id=uuid.uuid4(), granted_how="bootstrap", granted_at=old)
        self.assertEqual(enrollment.enrollment_deadline(holder), old + bootstrap.BOOTSTRAP_PENDING_VALIDITY)
        self.assertIsNone(enrollment.enrollment_deadline(ProtectedAuthorityHolder(granted_how="recovery", granted_at=old)))
