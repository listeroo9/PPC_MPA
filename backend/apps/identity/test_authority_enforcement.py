"""Phase 3E-3A: Protected Authority enforcement on Admin-to-Admin account operations.

Real flow, no doubles: holders are created through the enrollment service (real encrypted TOTP secrets) and
requests go through the real API with real JWTs. Fixtures are committed (the gate must run outside an atomic
block by design) and removed in tearDown. Isolated test_ database only; all values are synthetic.
"""

import os
import threading
import unittest
import uuid
from datetime import timedelta

from cryptography.fernet import Fernet
from django.conf import settings
from django.db import connection, connections
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import AuditLog, Notification, ProtectedAuthorityHolder, Role, User

from . import authority_authorization as authz
from . import authority_enrollment as enrollment
from . import authority_totp as totp
from .account_services import IdentityOperationError, reset_managed_user_password, update_managed_user
from .models import LoginMfaChallenge, RefreshTokenSession, UserEmailVerification
from .passwords import hash_password, verify_password
from .services import issue_login_tokens

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
PASSWORD = "synthetic-authority-password"


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
class ProtectedAdminOperationTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        self._cleanup()
        override = override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=Fernet.generate_key().decode("ascii"))
        override.enable()
        self.addCleanup(override.disable)
        self.secrets = {}
        self.holders = {}
        self.admin_role = Role.objects.get(role_code="admin")
        self.staff_role = Role.objects.get(role_code="staff")
        self.ordinary = self.user("ordinary", "admin")
        self.holder_user = self.user("holder", "admin")
        self.target_admin = self.user("targetadmin", "admin")
        self.target_staff = self.user("targetstaff", "staff")

    def tearDown(self):
        self._cleanup()

    @staticmethod
    def _cleanup():
        with connection.cursor() as cursor:
            cursor.execute("TRUNCATE protected_authority_holders, authority_requests")
            cursor.execute("SELECT user_id FROM users WHERE email LIKE 'enf-%@example.invalid'")
            ids = [row[0] for row in cursor.fetchall()]
            if ids:
                cursor.execute("DELETE FROM notifications WHERE recipient_user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR entity_id = ANY(%s)", (ids, ids))
                cursor.execute("DELETE FROM identity_refresh_token_sessions WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM identity_login_mfa_challenges WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM identity_user_email_verifications WHERE user_id = ANY(%s)", (ids,))
                cursor.execute("DELETE FROM users WHERE user_id = ANY(%s)", (ids,))

    # ------------------------------------------------------------------ fixtures
    def user(self, name, role, status="active"):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(),
            role=Role.objects.get(role_code=role),
            email=f"enf-{name}-{uuid.uuid4().hex[:8]}@example.invalid",
            display_name=name.title(),
            password_hash=hash_password(PASSWORD),
            status=status,
            created_at=now,
            updated_at=now,
        )

    def pending(self, user, how="recovery"):
        now = timezone.now()
        return ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(), user=user, status="pending_enrollment", granted_how=how,
            granted_at=now, created_at=now, updated_at=now,
        ).pk

    def make_holder(self, user, how="recovery"):
        holder_id = self.pending(user, how)
        started = enrollment.begin_enrollment(
            user_id=user.user_id, current_password=PASSWORD, challenge_check=lambda _u, _h: True
        )
        secret = started.provisioning.secret
        code = totp.totp_code(totp.decode_totp_secret(secret), timezone.now())
        confirmed = enrollment.confirm_enrollment(user_id=user.user_id, current_password=PASSWORD, code=code)
        self.assertTrue(confirmed.ok)
        self.secrets[user.user_id] = totp.decode_totp_secret(secret)
        self.holders[user.user_id] = holder_id
        return holder_id

    def code(self, user, offset=0):
        return totp.totp_code(self.secrets[user.user_id], timezone.now(), offset_steps=offset)

    def fresh_code(self, user):
        """A currently valid code. Clears the stored replay counter first (test shortcut) so a test can
        perform several successful operations; replay tests do not use it."""
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[user.user_id]).update(totp_last_counter=None)
        return self.code(user)

    def api_for(self, user):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(user)['access']}")
        return api

    def creds(self, user, **overrides):
        values = {"authority_password": PASSWORD, "authority_code": self.fresh_code(user)}
        values.update(overrides)
        return values

    def detail(self, target):
        return reverse("managed-user-detail", kwargs={"user_id": target.user_id})

    def snapshot(self, target):
        row = User.objects.get(pk=target.pk)
        return (row.status, row.role_id, row.display_name, row.email, row.updated_at)

    def audit_rows(self, action=None):
        queryset = AuditLog.objects.filter(module="Identity")
        return queryset.filter(action=action) if action else queryset

    def assert_no_credentials_in_audits(self, *extra):
        text = " ".join(f"{a.details} {a.metadata}" for a in AuditLog.objects.all())
        for forbidden in (PASSWORD, "authority_password", *extra):
            self.assertNotIn(forbidden, text)

    # ------------------------------------------------------------------ ordinary Admins are denied
    def test_ordinary_admin_cannot_change_status_role_or_create_or_promote_admins(self):
        api = self.api_for(self.ordinary)
        before_admin, before_staff = self.snapshot(self.target_admin), self.snapshot(self.target_staff)
        attempts = (
            ("patch", self.detail(self.target_admin), {"status": "suspended"}),
            ("patch", self.detail(self.target_admin), {"status": "inactive"}),
            ("patch", self.detail(self.target_admin), {"role": "staff"}),
            ("patch", self.detail(self.target_staff), {"role": "admin"}),
            ("post", reverse("managed-user-list-create"), {
                "display_name": "New Admin", "email": "enf-newadmin@example.invalid", "role": "admin",
                "initial_password": "synthetic-initial-password",
            }),
        )
        for method, url, payload in attempts:
            for extra in ({}, {"authority_password": PASSWORD, "authority_code": "123456"}):
                response = getattr(api, method)(url, {**payload, **extra}, format="json")
                self.assertEqual(response.status_code, 403, (url, payload, response.content))
                self.assertIn(response.json()["code"], {"protected_authority_required", "protected_authority_verification_failed"})
        self.assertEqual(self.snapshot(self.target_admin), before_admin)
        self.assertEqual(self.snapshot(self.target_staff), before_staff)
        self.assertFalse(User.objects.filter(email="enf-newadmin@example.invalid").exists())
        denied = self.audit_rows("protected_admin_operation_denied")
        self.assertEqual(denied.count(), len(attempts) * 2)
        self.assertEqual({a.status for a in denied}, {"Failure"})
        self.assertEqual({a.metadata["reason"] for a in denied}, {"no_active_authority"})
        self.assert_no_credentials_in_audits("123456")

    def test_ordinary_admin_keeps_staff_management_and_non_sensitive_edits(self):
        api = self.api_for(self.ordinary)
        created = api.post(reverse("managed-user-list-create"), {
            "display_name": "New Staff", "email": "enf-newstaff@example.invalid", "role": "staff",
            "initial_password": "synthetic-initial-password",
        }, format="json")
        self.assertEqual(created.status_code, 201, created.content)
        for status in ("suspended", "active", "inactive"):
            self.assertEqual(api.patch(self.detail(self.target_staff), {"status": status}, format="json").status_code, 200)
        renamed = api.patch(self.detail(self.target_admin), {"display_name": "Renamed Admin"}, format="json")
        self.assertEqual(renamed.status_code, 200)  # not a protected change
        self.assertEqual(self.audit_rows("protected_admin_operation_denied").count(), 0)

    def test_zero_holder_state_fails_closed_for_everyone(self):
        self.assertFalse(ProtectedAuthorityHolder.objects.exists())
        response = self.api_for(self.holder_user).patch(self.detail(self.target_admin), {"status": "suspended"}, format="json")
        self.assertEqual(response.status_code, 403)
        self.assertEqual(User.objects.get(pk=self.target_admin.pk).status, "active")

    # ------------------------------------------------------------------ the holder path
    def test_active_holder_with_password_and_fresh_code_can_perform_each_protected_operation(self):
        self.make_holder(self.holder_user)
        api = self.api_for(self.holder_user)

        suspended = api.patch(self.detail(self.target_admin), {"status": "suspended", **self.creds(self.holder_user)}, format="json")
        self.assertEqual(suspended.status_code, 200, suspended.content)
        self.assertEqual(User.objects.get(pk=self.target_admin.pk).status, "suspended")
        reactivated = api.patch(self.detail(self.target_admin), {"status": "active", **self.creds(self.holder_user)}, format="json")
        self.assertEqual(reactivated.status_code, 200, reactivated.content)
        promoted = api.patch(self.detail(self.target_staff), {"role": "admin", **self.creds(self.holder_user)}, format="json")
        self.assertEqual(promoted.status_code, 200, promoted.content)
        self.assertEqual(User.objects.get(pk=self.target_staff.pk).role.role_code, "admin")
        demoted = api.patch(self.detail(self.target_staff), {"role": "staff", **self.creds(self.holder_user)}, format="json")
        self.assertEqual(demoted.status_code, 200, demoted.content)
        created = api.post(reverse("managed-user-list-create"), {
            "display_name": "Brand New Admin", "email": "enf-brandnew@example.invalid", "role": "admin",
            "initial_password": "synthetic-initial-password", **self.creds(self.holder_user),
        }, format="json")
        self.assertEqual(created.status_code, 201, created.content)
        self.assertEqual(created.json()["role"], "admin")

        self.assertEqual(self.audit_rows("protected_admin_operation_authorized").count(), 5)
        for action in ("user_suspended", "user_activated", "user_role_changed", "user_created"):
            self.assertGreaterEqual(self.audit_rows(action).count(), 1, action)
        self.assert_no_credentials_in_audits()
        body = created.content.decode() + suspended.content.decode()
        self.assertNotIn("authority_password", body)

    def test_wrong_password_wrong_code_missing_and_replayed_credentials_are_refused(self):
        self.make_holder(self.holder_user)
        api = self.api_for(self.holder_user)
        url = self.detail(self.target_admin)
        before = self.snapshot(self.target_admin)

        for payload, reason in (
            ({"authority_password": "wrong-password", "authority_code": self.fresh_code(self.holder_user)}, "invalid_credentials"),
            ({"authority_password": PASSWORD, "authority_code": "000000"}, "invalid_credentials"),
            ({"authority_password": PASSWORD}, "credentials_missing"),
            ({"authority_code": self.fresh_code(self.holder_user)}, "credentials_missing"),
            ({}, "credentials_missing"),
        ):
            response = api.patch(url, {"status": "suspended", **payload}, format="json")
            self.assertEqual(response.status_code, 403, payload)
            self.assertEqual(response.json()["code"], "protected_authority_verification_failed")
        self.assertEqual(self.snapshot(self.target_admin), before)

        good = self.creds(self.holder_user)
        self.assertEqual(api.patch(url, {"status": "suspended", **good}, format="json").status_code, 200)
        replay = api.patch(self.detail(self.target_staff), {"role": "admin", **good}, format="json")  # same code
        self.assertEqual(replay.status_code, 403)
        self.assertEqual(User.objects.get(pk=self.target_staff.pk).role.role_code, "staff")
        reasons = [a.metadata["reason"] for a in self.audit_rows("protected_admin_operation_denied")]
        self.assertEqual(reasons.count("invalid_credentials"), 3)  # wrong password, wrong code, replay
        self.assertEqual(reasons.count("credentials_missing"), 3)
        self.assert_no_credentials_in_audits("000000", good["authority_code"])

    def test_lockout_applies_to_authority_verification(self):
        self.make_holder(self.holder_user)
        api = self.api_for(self.holder_user)
        for _ in range(totp.MAX_FAILED_ATTEMPTS):
            api.patch(self.detail(self.target_admin), {"status": "suspended", "authority_password": "wrong", "authority_code": "000000"}, format="json")
        correct = api.patch(self.detail(self.target_admin), {"status": "suspended", **self.creds(self.holder_user)}, format="json")
        self.assertEqual(correct.status_code, 403)
        self.assertEqual(User.objects.get(pk=self.target_admin.pk).status, "active")
        self.assertIn("locked", {a.metadata["reason"] for a in self.audit_rows("protected_admin_operation_denied")})

    # ------------------------------------------------------------------ ineligible holders
    def test_pending_revoked_and_unenrolled_assignments_are_refused(self):
        pending_user = self.user("pendingholder", "admin")
        self.pending(pending_user)  # assignment exists but enrollment is incomplete
        api = self.api_for(pending_user)
        response = api.patch(self.detail(self.target_admin), {"status": "suspended", "authority_password": PASSWORD, "authority_code": "123456"}, format="json")
        self.assertEqual(response.status_code, 403)

        self.make_holder(self.holder_user)
        revoked_creds = self.creds(self.holder_user)
        self.make_holder(self.target_admin)  # a second active holder so the first can be revoked
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[self.holder_user.user_id]).update(
            status="revoked", revoked_at=timezone.now(), revoke_reason="test"
        )
        denied = self.api_for(self.holder_user).patch(
            self.detail(self.ordinary), {"status": "suspended", **revoked_creds}, format="json"
        )
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(User.objects.get(pk=self.ordinary.pk).status, "active")
        reasons = {a.metadata["reason"] for a in self.audit_rows("protected_admin_operation_denied")}
        self.assertEqual(reasons, {"no_active_authority"})

    def test_ineligible_actor_accounts_are_refused_by_the_gate(self):
        self.make_holder(self.holder_user)
        code = self.fresh_code(self.holder_user)

        def gate(user):
            fresh = User.objects.select_related("role").get(pk=user.pk)
            with self.assertRaises(authz.ProtectedOperationDenied) as caught:
                authz.authorize_protected_operation(
                    actor=fresh, operation=authz.OPERATION_UPDATE, target_id=self.target_admin.pk,
                    scope=("status:suspended",), current_password=PASSWORD, code=code,
                )
            return caught.exception.reason

        # A holder who must change their password is not a usable Admin.
        User.objects.filter(pk=self.holder_user.pk).update(must_change_password=True)
        self.assertEqual(gate(self.holder_user), "actor_ineligible")
        User.objects.filter(pk=self.holder_user.pk).update(must_change_password=False)
        # An inactive Admin is ineligible. (A holder cannot become inactive: the database refuses it.)
        User.objects.filter(pk=self.ordinary.pk).update(status="inactive")
        self.assertEqual(gate(self.ordinary), "actor_ineligible")
        # A Staff account is not an Admin at all.
        self.assertEqual(gate(self.target_staff), "actor_ineligible")
        self.assertEqual(User.objects.get(pk=self.target_admin.pk).status, "active")

    def test_missing_or_bad_encryption_configuration_is_never_a_bypass(self):
        self.make_holder(self.holder_user)
        api = self.api_for(self.holder_user)
        creds = self.creds(self.holder_user)
        before_row = ProtectedAuthorityHolder.objects.get(pk=self.holders[self.holder_user.user_id])
        for value in ("", "not-a-key"):
            with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=value):
                response = api.patch(self.detail(self.target_admin), {"status": "suspended", **creds}, format="json")
            self.assertEqual(response.status_code, 403)
        self.assertEqual(User.objects.get(pk=self.target_admin.pk).status, "active")
        after_row = ProtectedAuthorityHolder.objects.get(pk=before_row.pk)
        self.assertEqual((after_row.failed_attempts, after_row.totp_last_counter), (before_row.failed_attempts, before_row.totp_last_counter))
        self.assertEqual({a.metadata["reason"] for a in self.audit_rows("protected_admin_operation_denied")}, {"authority_unavailable"})
        # And the same credentials still work once the key is valid again (nothing was consumed).
        ok = api.patch(self.detail(self.target_admin), {"status": "suspended", **creds}, format="json")
        self.assertEqual(ok.status_code, 200, ok.content)

    # ------------------------------------------------------------------ binding of the authorization
    def _authorize(self, actor, target, scope, operation=authz.OPERATION_UPDATE, code=None):
        return authz.authorize_protected_operation(
            actor=actor, operation=operation, target_id=target.pk if target else None, scope=scope,
            current_password=PASSWORD, code=code or self.fresh_code(actor),
        )

    def test_authorization_is_bound_to_actor_operation_target_scope_and_time(self):
        self.make_holder(self.holder_user)
        other_holder = self.user("otherholder", "admin")
        self.make_holder(other_holder)
        issued = self._authorize(self.holder_user, self.target_admin, ("status:suspended",))

        def attempt(authorization, target=self.target_admin, actor=self.holder_user, **change):
            with self.assertRaises(authz.ProtectedOperationDenied):
                update_managed_user(actor=actor, user_id=target.user_id, authorization=authorization, **change)

        attempt(issued, target=self.ordinary, status="suspended")                    # another target
        attempt(issued, status="inactive")                                          # another change
        attempt(issued, role_code="staff")                                          # another change
        attempt(issued, actor=other_holder, status="suspended")                     # another actor
        attempt(None, status="suspended")                                           # no authorization
        attempt("authorized", status="suspended")                                   # not an authorization
        stale = authz.AuthorityAuthorization(
            actor_id=issued.actor_id, operation=issued.operation, target_id=issued.target_id,
            scope=issued.scope, issued_at=timezone.now() - authz.AUTHORIZATION_MAX_AGE - timedelta(seconds=1),
        )
        attempt(stale, status="suspended")                                          # expired
        wrong_operation = authz.AuthorityAuthorization(
            actor_id=issued.actor_id, operation=authz.OPERATION_CREATE, target_id=issued.target_id,
            scope=issued.scope, issued_at=issued.issued_at,
        )
        attempt(wrong_operation, status="suspended")
        self.assertEqual(User.objects.get(pk=self.target_admin.pk).status, "active")

        # Revoked between verification and use: refused inside the account transaction.
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[self.holder_user.user_id]).update(
            status="revoked", revoked_at=timezone.now(), revoke_reason="test"
        )
        attempt(issued, status="suspended")
        self.assertEqual(User.objects.get(pk=self.target_admin.pk).status, "active")

    def test_service_level_gate_cannot_be_skipped_by_omitting_authorization(self):
        self.make_holder(self.holder_user)
        with self.assertRaises(authz.ProtectedOperationDenied):
            update_managed_user(actor=self.ordinary, user_id=self.target_admin.user_id, status="suspended")
        with self.assertRaises(authz.ProtectedOperationDenied):
            update_managed_user(actor=self.holder_user, user_id=self.target_staff.user_id, role_code="admin")
        # Unprotected changes still work without one.
        self.assertEqual(update_managed_user(actor=self.ordinary, user_id=self.target_staff.user_id, status="suspended").status, "suspended")

    def test_concurrent_requests_with_one_code_authorize_exactly_once(self):
        self.make_holder(self.holder_user)
        code = self.fresh_code(self.holder_user)
        barrier = threading.Barrier(4)
        results = [None] * 4

        def run(index):
            try:
                barrier.wait(timeout=10)
                actor = User.objects.select_related("role").get(pk=self.holder_user.pk)
                results[index] = authz.authorize_protected_operation(
                    actor=actor, operation=authz.OPERATION_UPDATE, target_id=self.target_admin.pk,
                    scope=("status:suspended",), current_password=PASSWORD, code=code,
                )
            except Exception as error:  # noqa: BLE001
                results[index] = error
            finally:
                connections.close_all()

        threads = [threading.Thread(target=run, args=(i,), daemon=True) for i in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        granted = [r for r in results if isinstance(r, authz.AuthorityAuthorization)]
        self.assertEqual(len(granted), 1, results)
        for item in results:
            if not isinstance(item, authz.AuthorityAuthorization):
                self.assertIsInstance(item, authz.ProtectedOperationDenied)

    # ------------------------------------------------------------------ payloads and protections
    def test_generic_payloads_cannot_grant_or_change_authority(self):
        self.make_holder(self.holder_user)
        api = self.api_for(self.holder_user)
        for payload in (
            {"protected_authority": True}, {"authority": "holder"}, {"is_protected_authority": True},
            {"holder": True}, {"role": "protected_admin"},
        ):
            response = api.patch(self.detail(self.ordinary), {**payload, **self.creds(self.holder_user)}, format="json")
            self.assertEqual(response.status_code, 400, payload)
        created = api.post(reverse("managed-user-list-create"), {
            "display_name": "X", "email": "enf-x@example.invalid", "role": "staff",
            "initial_password": "synthetic-initial-password", "protected_authority": True,
        }, format="json")
        self.assertEqual(created.status_code, 400)
        self.assertEqual(ProtectedAuthorityHolder.objects.count(), 1)  # only the fixture holder exists

    def test_own_account_changes_are_refused_without_spending_a_code(self):
        self.make_holder(self.holder_user)
        api = self.api_for(self.holder_user)
        creds = self.creds(self.holder_user)
        counter_before = ProtectedAuthorityHolder.objects.get(pk=self.holders[self.holder_user.user_id]).totp_last_counter
        response = api.patch(self.detail(self.holder_user), {"status": "suspended", **creds}, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            ProtectedAuthorityHolder.objects.get(pk=self.holders[self.holder_user.user_id]).totp_last_counter, counter_before
        )

    def test_a_holder_cannot_be_suspended_or_demoted_even_by_another_holder(self):
        self.make_holder(self.holder_user)
        second = self.user("secondholder", "admin")
        self.make_holder(second)
        api = self.api_for(second)
        for change in ({"status": "suspended"}, {"role": "staff"}):
            response = api.patch(self.detail(self.holder_user), {**change, **self.creds(second)}, format="json")
            self.assertEqual(response.status_code, 400, response.content)
            self.assertIn("revoke", response.json()["detail"][0] if isinstance(response.json()["detail"], list) else response.json()["detail"])
        row = User.objects.get(pk=self.holder_user.pk)
        self.assertEqual((row.status, row.role.role_code), ("active", "admin"))

    def test_existing_admins_without_authority_are_unaffected_for_everything_else(self):
        # Staff-management, display-name edits and own-profile operations never touch the authority tables.
        api = self.api_for(self.ordinary)
        self.assertEqual(api.get(reverse("managed-user-list-create")).status_code, 200)
        self.assertEqual(api.get(self.detail(self.target_admin)).status_code, 200)
        self.assertFalse(ProtectedAuthorityHolder.objects.exists())

    # ------------------------------------------------------------------ Phase 3E-3B: email and password
    NEW_PASSWORD = "synthetic-temporary-password"

    def reset_url(self, target):
        return reverse("managed-user-password-reset", kwargs={"user_id": target.user_id})

    def reset_payload(self, **extra):
        return {
            "temporary_password": self.NEW_PASSWORD,
            "confirm_temporary_password": self.NEW_PASSWORD,
            **extra,
        }

    def state(self, target):
        row = User.objects.get(pk=target.pk)
        return (row.email, row.password_hash, row.must_change_password, row.status)

    def test_ordinary_admin_cannot_change_another_admins_email_or_reset_their_password(self):
        api = self.api_for(self.ordinary)
        before = self.state(self.target_admin)
        for extra in ({}, {"authority_password": PASSWORD, "authority_code": "123456"}):
            email = api.patch(self.detail(self.target_admin), {"email": "enf-taken@example.invalid", **extra}, format="json")
            both = api.patch(self.detail(self.target_admin), {"email": "enf-taken@example.invalid", "display_name": "X", **extra}, format="json")
            reset = api.post(self.reset_url(self.target_admin), self.reset_payload(**extra), format="json")
            for response in (email, both, reset):
                self.assertEqual(response.status_code, 403, response.content)
        self.assertEqual(self.state(self.target_admin), before)
        self.assertEqual(self.audit_rows("protected_admin_operation_denied").count(), 6)
        self.assert_no_credentials_in_audits("123456", self.NEW_PASSWORD)
        # Service level: omitting the authorization can never skip the gate.
        with self.assertRaises(authz.ProtectedOperationDenied):
            update_managed_user(actor=self.ordinary, user_id=self.target_admin.user_id, email="enf-taken@example.invalid")
        with self.assertRaises(authz.ProtectedOperationDenied):
            reset_managed_user_password(
                actor=self.ordinary, user_id=self.target_admin.user_id,
                temporary_password=self.NEW_PASSWORD, confirm_temporary_password=self.NEW_PASSWORD,
            )
        self.assertEqual(self.state(self.target_admin), before)

    def test_staff_management_and_self_service_email_are_unaffected(self):
        api = self.api_for(self.ordinary)
        reset = api.post(self.reset_url(self.target_staff), self.reset_payload(), format="json")
        self.assertEqual(reset.status_code, 200, reset.content)
        self.assertTrue(User.objects.get(pk=self.target_staff.pk).must_change_password)
        email = api.patch(self.detail(self.target_staff), {"email": "enf-staffnew@example.invalid"}, format="json")
        self.assertEqual(email.status_code, 200)
        own = api.patch(self.detail(self.ordinary), {"email": "enf-ownnew@example.invalid"}, format="json")
        self.assertEqual(own.status_code, 200, own.content)  # an Admin's own email stays self-service
        self.assertEqual(self.audit_rows("protected_admin_operation_denied").count(), 0)

    def test_holder_can_change_an_admins_email_and_the_invalidations_still_happen(self):
        self.make_holder(self.holder_user)
        sessions = issue_login_tokens(self.target_admin)
        UserEmailVerification.objects.update_or_create(
            user_id=self.target_admin.user_id,
            defaults={"email_verified": True, "verified_email": self.target_admin.email, "email_verified_at": timezone.now()},
        )
        challenge = LoginMfaChallenge.objects.create(
            user_id=self.target_admin.user_id, purpose="login_mfa", otp_hash="not-a-real-hash",
            expires_at=timezone.now() + timedelta(minutes=5),
        )
        response = self.api_for(self.holder_user).patch(
            self.detail(self.target_admin),
            {"email": "enf-changed@example.invalid", **self.creds(self.holder_user)}, format="json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["email"], "enf-changed@example.invalid")
        self.assertFalse(response.json()["emailVerified"])
        self.assertFalse(UserEmailVerification.objects.get(user_id=self.target_admin.user_id).email_verified)
        challenge.refresh_from_db()
        self.assertIsNotNone(challenge.invalidated_at)
        self.assertFalse(RefreshTokenSession.objects.filter(user_id=self.target_admin.user_id, revoked_at__isnull=True).exists())
        self.assertEqual(self.audit_rows("user_email_changed").count(), 1)
        self.assertEqual(self.audit_rows("protected_admin_operation_authorized").count(), 1)
        self.assert_no_credentials_in_audits(sessions["access"], sessions["refresh"])

    def test_holder_can_reset_an_admins_password_without_any_recovery_key(self):
        self.make_holder(self.holder_user)
        old_hash = User.objects.get(pk=self.target_admin.pk).password_hash
        sessions = issue_login_tokens(self.target_admin)
        challenge = LoginMfaChallenge.objects.create(
            user_id=self.target_admin.user_id, purpose="login_mfa", otp_hash="not-a-real-hash",
            expires_at=timezone.now() + timedelta(minutes=5),
        )
        with override_settings(EMERGENCY_RECOVERY_KEY_HASH=""):  # no recovery key configured at all
            response = self.api_for(self.holder_user).post(
                self.reset_url(self.target_admin), self.reset_payload(**self.creds(self.holder_user)), format="json"
            )
        self.assertEqual(response.status_code, 200, response.content)
        row = User.objects.get(pk=self.target_admin.pk)
        self.assertTrue(row.must_change_password)
        self.assertNotEqual(row.password_hash, old_hash)
        self.assertTrue(verify_password(self.NEW_PASSWORD, row.password_hash))
        challenge.refresh_from_db()
        self.assertIsNotNone(challenge.invalidated_at)
        self.assertFalse(RefreshTokenSession.objects.filter(user_id=self.target_admin.user_id, revoked_at__isnull=True).exists())
        self.assertTrue(Notification.objects.filter(recipient_user_id=self.target_admin.user_id, notification_type="password_reset_by_admin").exists())
        audit = self.audit_rows("admin_password_reset").get()
        self.assertEqual(audit.metadata, {"target_role": "Admin", "authority_authorized": True, "temporary_password_required": True})
        self.assertNotIn(self.NEW_PASSWORD, response.content.decode())
        self.assert_no_credentials_in_audits(self.NEW_PASSWORD, sessions["access"], sessions["refresh"], row.password_hash)

    def test_recovery_key_and_current_password_fields_are_no_longer_accepted(self):
        self.make_holder(self.holder_user)
        api = self.api_for(self.holder_user)
        before = self.state(self.target_admin)
        for retired in ({"recovery_key": "anything"}, {"current_password": PASSWORD}):
            response = api.post(self.reset_url(self.target_admin), self.reset_payload(**self.creds(self.holder_user), **retired), format="json")
            self.assertEqual(response.status_code, 400)
        self.assertEqual(self.state(self.target_admin), before)

    @override_settings(REST_FRAMEWORK={
        **settings.REST_FRAMEWORK,
        "DEFAULT_THROTTLE_RATES": {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"], "admin_password_reset": "100/min"},
    })
    def test_wrong_missing_and_replayed_credentials_are_refused_for_both_operations(self):
        # (the reset route's own 3/min throttle is raised here so the credential checks can be exercised)
        self.make_holder(self.holder_user)
        api = self.api_for(self.holder_user)
        before = self.state(self.target_admin)
        for extra in (
            {"authority_password": "wrong", "authority_code": self.fresh_code(self.holder_user)},
            {"authority_password": PASSWORD, "authority_code": "000000"},
            {"authority_password": PASSWORD}, {"authority_code": "123456"}, {},
        ):
            reset = api.post(self.reset_url(self.target_admin), self.reset_payload(**extra), format="json")
            email = api.patch(self.detail(self.target_admin), {"email": "enf-x2@example.invalid", **extra}, format="json")
            self.assertEqual((reset.status_code, email.status_code), (403, 403), extra)
        self.assertEqual(self.state(self.target_admin), before)
        good = self.creds(self.holder_user)
        self.assertEqual(api.post(self.reset_url(self.target_admin), self.reset_payload(**good), format="json").status_code, 200)
        replay = api.patch(self.detail(self.target_staff), {"role": "admin", **good}, format="json")
        replay_email = api.patch(self.detail(self.ordinary), {"email": "enf-x3@example.invalid", **good}, format="json")
        self.assertEqual((replay.status_code, replay_email.status_code), (403, 403))  # the code is spent
        self.assertEqual(User.objects.get(pk=self.ordinary.pk).email, self.ordinary.email)

    def test_authorization_cannot_be_moved_between_operations_targets_or_actors(self):
        self.make_holder(self.holder_user)
        other = self.user("otherholder", "admin")
        self.make_holder(other)
        for_reset = authz.authorize_protected_operation(
            actor=self.holder_user, operation=authz.OPERATION_PASSWORD_RESET, target_id=self.target_admin.pk,
            scope=authz.PASSWORD_RESET_SCOPE, current_password=PASSWORD, code=self.fresh_code(self.holder_user),
        )
        second_target = self.user("secondtarget", "admin")
        reset_kwargs = dict(temporary_password=self.NEW_PASSWORD, confirm_temporary_password=self.NEW_PASSWORD)
        with self.assertRaises(authz.ProtectedOperationDenied):  # another target
            reset_managed_user_password(actor=self.holder_user, user_id=second_target.user_id, authorization=for_reset, **reset_kwargs)
        with self.assertRaises(authz.ProtectedOperationDenied):  # another actor
            reset_managed_user_password(actor=other, user_id=self.target_admin.user_id, authorization=for_reset, **reset_kwargs)
        with self.assertRaises(authz.ProtectedOperationDenied):  # a reset authorization is not an update
            update_managed_user(actor=self.holder_user, user_id=self.target_admin.user_id, email="enf-moved@example.invalid", authorization=for_reset)
        for_email = authz.authorize_protected_operation(
            actor=self.holder_user, operation=authz.OPERATION_UPDATE, target_id=self.target_admin.pk,
            scope=("email",), current_password=PASSWORD, code=self.fresh_code(self.holder_user),
        )
        with self.assertRaises(authz.ProtectedOperationDenied):  # an email authorization is not a reset
            reset_managed_user_password(actor=self.holder_user, user_id=self.target_admin.user_id, authorization=for_email, **reset_kwargs)
        with self.assertRaises(authz.ProtectedOperationDenied):  # nor a status change
            update_managed_user(actor=self.holder_user, user_id=self.target_admin.user_id, status="suspended", authorization=for_email)
        with self.assertRaises(authz.ProtectedOperationDenied):  # nor a role change
            update_managed_user(actor=self.holder_user, user_id=self.target_admin.user_id, role_code="staff", authorization=for_email)
        row = User.objects.get(pk=self.target_admin.pk)
        self.assertEqual((row.status, row.email, row.role.role_code), ("active", self.target_admin.email, "admin"))

    def test_pending_and_revoked_holders_cannot_reset_or_change_email(self):
        pending_user = self.user("pendingholder", "admin")
        self.pending(pending_user)
        before = self.state(self.target_admin)
        api = self.api_for(pending_user)
        creds = {"authority_password": PASSWORD, "authority_code": "123456"}
        self.assertEqual(api.post(self.reset_url(self.target_admin), self.reset_payload(**creds), format="json").status_code, 403)
        self.assertEqual(api.patch(self.detail(self.target_admin), {"email": "enf-p@example.invalid", **creds}, format="json").status_code, 403)
        self.assertEqual(self.state(self.target_admin), before)

        self.make_holder(self.holder_user)
        good = self.creds(self.holder_user)
        self.make_holder(self.target_admin)  # keep one active holder so the first can be revoked
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[self.holder_user.user_id]).update(
            status="revoked", revoked_at=timezone.now(), revoke_reason="test"
        )
        revoked = self.api_for(self.holder_user)
        self.assertEqual(revoked.post(self.reset_url(self.ordinary), self.reset_payload(**good), format="json").status_code, 403)
        self.assertFalse(User.objects.get(pk=self.ordinary.pk).must_change_password)

    def test_an_active_holder_cannot_be_taken_over_by_email_change_or_password_reset(self):
        self.make_holder(self.holder_user)
        second = self.user("secondholder", "admin")
        self.make_holder(second)
        api = self.api_for(second)
        before = self.state(self.holder_user)
        email = api.patch(self.detail(self.holder_user), {"email": "enf-takeover@example.invalid", **self.creds(second)}, format="json")
        reset = api.post(self.reset_url(self.holder_user), self.reset_payload(**self.creds(second)), format="json")
        for response in (email, reset):
            self.assertEqual(response.status_code, 400, response.content)
            self.assertIn("revoke", response.content.decode())
        self.assertEqual(self.state(self.holder_user), before)
        # A pending (not yet active) assignment is protected the same way.
        pending_user = self.user("pendingholder2", "admin")
        self.pending(pending_user)
        before_pending = self.state(pending_user)
        blocked = api.post(self.reset_url(pending_user), self.reset_payload(**self.creds(second)), format="json")
        self.assertEqual(blocked.status_code, 400)
        self.assertEqual(self.state(pending_user), before_pending)
        # A holder may still change their OWN email (self-service) and cannot reset their own password here.
        own = self.api_for(self.holder_user).patch(self.detail(self.holder_user), {"email": "enf-holderown@example.invalid"}, format="json")
        self.assertEqual(own.status_code, 200, own.content)
        own_reset = self.api_for(self.holder_user).post(self.reset_url(self.holder_user), self.reset_payload(**self.creds(self.holder_user)), format="json")
        self.assertEqual(own_reset.status_code, 400)

    def test_zero_holder_state_and_missing_key_fail_closed_for_reset_and_email(self):
        before = self.state(self.target_admin)
        api = self.api_for(self.holder_user)
        creds = {"authority_password": PASSWORD, "authority_code": "123456"}
        self.assertEqual(api.post(self.reset_url(self.target_admin), self.reset_payload(**creds), format="json").status_code, 403)
        self.make_holder(self.holder_user)
        good = self.creds(self.holder_user)
        with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=""):
            self.assertEqual(api.post(self.reset_url(self.target_admin), self.reset_payload(**good), format="json").status_code, 403)
            self.assertEqual(api.patch(self.detail(self.target_admin), {"email": "enf-k@example.invalid", **good}, format="json").status_code, 403)
        self.assertEqual(self.state(self.target_admin), before)

    # ------------------------------------------------------------------ Phase 3E-3C: emergency recovery
    RECOVERY_KEY = "synthetic-recovery-key"
    EMERGENCY = dict(
        EMERGENCY_RECOVERY_KEY_HASH=hash_password("synthetic-recovery-key"),
        REST_FRAMEWORK={
            **settings.REST_FRAMEWORK,
            "DEFAULT_THROTTLE_RATES": {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"], "admin_emergency_recovery": "100/min"},
        },
    )

    def recover_url(self, target):
        return reverse("managed-user-emergency-recovery", kwargs={"user_id": target.user_id})

    def recover_payload(self, actor=None, **overrides):
        values = {"current_password": PASSWORD, "recovery_key": self.RECOVERY_KEY, "confirm_target": True}
        if actor is not None:
            values["authority_code"] = self.fresh_code(actor)
        values.update(overrides)
        return values

    def full_state(self, target):
        row = User.objects.get(pk=target.pk)
        live_sessions = RefreshTokenSession.objects.filter(user_id=target.pk, revoked_at__isnull=True).count()
        return (row.status, row.password_hash, row.must_change_password, live_sessions)

    @override_settings(**EMERGENCY)
    def test_emergency_recovery_by_an_ordinary_admin_is_denied_and_changes_nothing(self):
        issue_login_tokens(self.target_admin)
        before = self.full_state(self.target_admin)
        api = self.api_for(self.ordinary)
        for extra in ({}, {"authority_code": "123456"}):
            response = api.post(self.recover_url(self.target_admin), self.recover_payload(**extra), format="json")
            self.assertEqual(response.status_code, 403, response.content)
            self.assertEqual(response.json()["code"], "protected_authority_required")
        self.assertEqual(self.full_state(self.target_admin), before)
        denied = self.audit_rows("protected_admin_operation_denied")
        self.assertEqual(denied.count(), 2)
        self.assertEqual({a.metadata["operation"] for a in denied}, {authz.OPERATION_EMERGENCY_RECOVERY})
        self.assert_no_credentials_in_audits(self.RECOVERY_KEY, "123456")

    @override_settings(**EMERGENCY)
    def test_holder_emergency_recovery_succeeds_and_keeps_session_and_challenge_invalidation(self):
        self.make_holder(self.holder_user)
        sessions = issue_login_tokens(self.target_admin)
        challenge = LoginMfaChallenge.objects.create(
            user_id=self.target_admin.user_id, purpose="login_mfa", otp_hash="not-a-real-hash",
            expires_at=timezone.now() + timedelta(minutes=5),
        )
        payload = self.recover_payload(self.holder_user)
        with self.assertLogs("apps", level="INFO") as logs:
            response = self.api_for(self.holder_user).post(self.recover_url(self.target_admin), payload, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.assertEqual(body["target"]["status"], "suspended")
        temporary = body["temporary_password"]
        row = User.objects.get(pk=self.target_admin.pk)
        self.assertEqual((row.status, row.must_change_password), ("suspended", True))
        self.assertTrue(verify_password(temporary, row.password_hash))
        self.assertFalse(RefreshTokenSession.objects.filter(user_id=row.pk, revoked_at__isnull=True).exists())
        challenge.refresh_from_db()
        self.assertIsNotNone(challenge.invalidated_at)
        self.assertTrue(Notification.objects.filter(recipient_user_id=row.pk, notification_type="admin_emergency_recovery").exists())
        self.assertEqual(self.audit_rows("admin_emergency_recovery").filter(status="Success").count(), 1)
        self.assertEqual(self.audit_rows("protected_admin_operation_authorized").count(), 1)
        # The generated temporary password is returned once by design; nothing else sensitive is.
        text = response.content.decode() + " ".join(logs.output)
        for forbidden in (PASSWORD, self.RECOVERY_KEY, payload["authority_code"], sessions["access"], sessions["refresh"]):
            self.assertNotIn(forbidden, text)
        self.assert_no_credentials_in_audits(self.RECOVERY_KEY, payload["authority_code"], temporary, row.password_hash)

    @override_settings(**EMERGENCY)
    def test_wrong_missing_and_replayed_authority_credentials_are_refused_for_emergency_recovery(self):
        self.make_holder(self.holder_user)
        issue_login_tokens(self.target_admin)
        api = self.api_for(self.holder_user)
        before = self.full_state(self.target_admin)
        for overrides in (
            {"current_password": "wrong", "authority_code": self.fresh_code(self.holder_user)},
            {"authority_code": "000000"},
            {"authority_code": ""},
        ):
            response = api.post(self.recover_url(self.target_admin), self.recover_payload(**overrides), format="json")
            self.assertEqual(response.status_code, 403, overrides)
        no_code = self.recover_payload()
        self.assertEqual(api.post(self.recover_url(self.target_admin), no_code, format="json").status_code, 403)
        self.assertEqual(self.full_state(self.target_admin), before)

        spent = self.fresh_code(self.holder_user)
        wrong_key = api.post(self.recover_url(self.target_admin), self.recover_payload(recovery_key="wrong", authority_code=spent), format="json")
        self.assertEqual(wrong_key.status_code, 400)  # valid authority, wrong recovery key: refused...
        self.assertEqual(self.full_state(self.target_admin), before)
        replay = api.post(self.recover_url(self.target_admin), self.recover_payload(authority_code=spent), format="json")
        self.assertEqual(replay.status_code, 403)  # ...and that code is spent
        self.assertEqual(self.full_state(self.target_admin), before)

    @override_settings(**EMERGENCY)
    def test_missing_or_malformed_recovery_key_configuration_fails_closed_without_spending_a_code(self):
        self.make_holder(self.holder_user)
        api = self.api_for(self.holder_user)
        before = self.full_state(self.target_admin)
        code = self.fresh_code(self.holder_user)
        counter = ProtectedAuthorityHolder.objects.get(pk=self.holders[self.holder_user.user_id]).totp_last_counter
        for value in ("", "malformed-encoded-recovery-hash"):
            with override_settings(EMERGENCY_RECOVERY_KEY_HASH=value):
                response = api.post(self.recover_url(self.target_admin), self.recover_payload(authority_code=code), format="json")
            self.assertEqual(response.status_code, 400)
            self.assertEqual(response.json(), {"detail": "Emergency recovery is unavailable."})
        self.assertEqual(self.full_state(self.target_admin), before)
        self.assertEqual(ProtectedAuthorityHolder.objects.get(pk=self.holders[self.holder_user.user_id]).totp_last_counter, counter)
        ok = api.post(self.recover_url(self.target_admin), self.recover_payload(authority_code=code), format="json")
        self.assertEqual(ok.status_code, 200, ok.content)  # the same code still works once configured

    @override_settings(**EMERGENCY)
    def test_authority_holders_can_never_be_recovery_targets(self):
        self.make_holder(self.holder_user)
        second = self.user("secondholder", "admin")
        self.make_holder(second)
        pending_user = self.user("pendingtarget", "admin")
        self.pending(pending_user)
        api = self.api_for(second)
        for target in (self.holder_user, pending_user):
            before = self.full_state(target)
            payload = self.recover_payload(second)  # (clears the stored counter, then returns a valid code)
            counter_before = ProtectedAuthorityHolder.objects.get(pk=self.holders[second.user_id]).totp_last_counter
            response = api.post(self.recover_url(target), payload, format="json")
            self.assertEqual(response.status_code, 400, response.content)  # controlled, never a 500
            self.assertIn("Protected Authority holder", response.content.decode())
            self.assertEqual(self.full_state(target), before)
            self.assertEqual(  # no code was spent on a target that could never proceed
                ProtectedAuthorityHolder.objects.get(pk=self.holders[second.user_id]).totp_last_counter, counter_before
            )
        reasons = {a.metadata["reason"] for a in self.audit_rows("admin_emergency_recovery").filter(status="Failure")}
        self.assertEqual(reasons, {"target_is_authority_holder"})
        # A revoked assignment no longer protects its account.
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[self.holder_user.user_id]).update(
            status="revoked", revoked_at=timezone.now(), revoke_reason="test"
        )
        again = api.post(self.recover_url(self.holder_user), self.recover_payload(second), format="json")
        self.assertEqual(again.status_code, 200, again.content)

    @override_settings(**EMERGENCY)
    def test_the_service_refuses_holder_targets_even_if_the_view_check_were_skipped(self):
        from .account_services import EmergencyRecoveryError, emergency_recover_admin

        self.make_holder(self.holder_user)
        second = self.user("secondholder", "admin")
        self.make_holder(second)
        authorization = authz.authorize_protected_operation(
            actor=second, operation=authz.OPERATION_EMERGENCY_RECOVERY, target_id=self.holder_user.pk,
            scope=authz.EMERGENCY_RECOVERY_SCOPE, current_password=PASSWORD, code=self.fresh_code(second),
        )
        with self.assertRaises(EmergencyRecoveryError) as caught:
            emergency_recover_admin(
                actor_id=second.user_id, target_id=self.holder_user.user_id, current_password=PASSWORD,
                recovery_key=self.RECOVERY_KEY, confirm_target=True, authorization=authorization,
            )
        self.assertEqual(caught.exception.reason, "target_is_authority_holder")
        self.assertEqual(User.objects.get(pk=self.holder_user.pk).status, "active")

    @override_settings(**EMERGENCY)
    def test_pending_revoked_and_absent_holders_cannot_invoke_emergency_recovery(self):
        pending_user = self.user("pendingactor", "admin")
        self.pending(pending_user)
        before = self.full_state(self.target_admin)
        creds = {"authority_code": "123456"}
        self.assertEqual(self.api_for(pending_user).post(self.recover_url(self.target_admin), self.recover_payload(**creds), format="json").status_code, 403)
        self.assertEqual(self.api_for(self.holder_user).post(self.recover_url(self.target_admin), self.recover_payload(**creds), format="json").status_code, 403)  # no holders at all
        self.make_holder(self.holder_user)
        code = self.fresh_code(self.holder_user)
        self.make_holder(self.ordinary)  # keep one active holder so the first can be revoked
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[self.holder_user.user_id]).update(
            status="revoked", revoked_at=timezone.now(), revoke_reason="test"
        )
        revoked = self.api_for(self.holder_user).post(self.recover_url(self.target_admin), self.recover_payload(authority_code=code), format="json")
        self.assertEqual(revoked.status_code, 403)
        self.assertEqual(self.full_state(self.target_admin), before)

    @override_settings(**EMERGENCY)
    def test_an_authorization_cannot_be_reused_for_another_target_actor_or_operation(self):
        from .account_services import EmergencyRecoveryError, emergency_recover_admin

        self.make_holder(self.holder_user)
        other = self.user("otherholder", "admin")
        self.make_holder(other)
        second_target = self.user("secondtarget", "admin")
        issued = authz.authorize_protected_operation(
            actor=self.holder_user, operation=authz.OPERATION_EMERGENCY_RECOVERY, target_id=self.target_admin.pk,
            scope=authz.EMERGENCY_RECOVERY_SCOPE, current_password=PASSWORD, code=self.fresh_code(self.holder_user),
        )
        reset_issued = authz.authorize_protected_operation(
            actor=self.holder_user, operation=authz.OPERATION_PASSWORD_RESET, target_id=self.target_admin.pk,
            scope=authz.PASSWORD_RESET_SCOPE, current_password=PASSWORD, code=self.fresh_code(self.holder_user),
        )

        def recover(actor, target, authorization):
            return emergency_recover_admin(
                actor_id=actor.user_id, target_id=target.user_id, current_password=PASSWORD,
                recovery_key=self.RECOVERY_KEY, confirm_target=True, authorization=authorization,
            )

        for actor, target, authorization in (
            (self.holder_user, second_target, issued),   # another target
            (other, self.target_admin, issued),          # another actor
            (self.holder_user, self.target_admin, reset_issued),  # another operation (password reset)
            (self.holder_user, self.target_admin, None),  # none at all
        ):
            with self.assertRaises(EmergencyRecoveryError) as caught:
                recover(actor, target, authorization)
            self.assertEqual(caught.exception.reason, "authority_required")
        for target in (self.target_admin, second_target):
            self.assertEqual(User.objects.get(pk=target.pk).status, "active")
        # ...and the matching authorization still works for exactly its own target.
        target_row, _ = recover(self.holder_user, self.target_admin, issued)
        self.assertEqual(target_row.status, "suspended")

    @override_settings(EMERGENCY_RECOVERY_KEY_HASH=hash_password("synthetic-recovery-key"))
    def test_emergency_recovery_throttle_is_unchanged(self):
        api = self.api_for(self.ordinary)
        statuses = [api.post(self.recover_url(self.target_admin), self.recover_payload(), format="json").status_code for _ in range(4)]
        self.assertEqual(statuses[:3], [403, 403, 403])
        self.assertEqual(statuses[3], 429)

    # ------------------------------------------------------------------ Phase 3E-3D: permanent deletion
    DELETE_RATES = dict(
        REST_FRAMEWORK={
            **settings.REST_FRAMEWORK,
            "DEFAULT_THROTTLE_RATES": {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"], "admin_user_delete": "100/min"},
        },
    )

    def delete_account(self, api, target, actor=None, **overrides):
        body = {"current_password": PASSWORD}
        if actor is not None:
            body["authority_code"] = self.fresh_code(actor)
        body.update(overrides)
        return api.delete(self.detail(target), body, format="json")

    def exists(self, target):
        """Still an operational account (a permanently removed account keeps its row for attribution, but is gone)."""
        return User.objects.filter(pk=target.pk, deleted_at__isnull=True).exists()

    def counter(self, user):
        return ProtectedAuthorityHolder.objects.get(pk=self.holders[user.user_id]).totp_last_counter

    @override_settings(**DELETE_RATES)
    def test_ordinary_admin_cannot_delete_another_admin_and_the_denial_does_not_pin_the_target(self):
        api = self.api_for(self.ordinary)
        for extra in ({}, {"authority_code": "123456"}):
            response = self.delete_account(api, self.target_admin, **extra)
            self.assertEqual(response.status_code, 403, response.content)
            self.assertEqual(response.json()["code"], "protected_authority_required")
        self.assertTrue(self.exists(self.target_admin))
        denied = self.audit_rows("protected_admin_operation_denied")
        self.assertEqual(denied.count(), 2)
        self.assertEqual({a.metadata["operation"] for a in denied}, {authz.OPERATION_DELETE})
        # The denial rows hang off the actor, so they are not "history" of the target.
        self.assertEqual({a.entity_id for a in denied}, {self.ordinary.user_id})
        self.assert_no_credentials_in_audits("123456")
        # Generic payloads cannot sidestep the rule.
        bypass = api.delete(self.detail(self.target_admin), {"current_password": PASSWORD, "force": True}, format="json")
        self.assertEqual(bypass.status_code, 400)
        self.assertTrue(self.exists(self.target_admin))

    @override_settings(**DELETE_RATES)
    def test_active_holder_can_delete_an_otherwise_eligible_admin(self):
        self.make_holder(self.holder_user)
        sessions = issue_login_tokens(self.target_admin)
        response = self.delete_account(self.api_for(self.holder_user), self.target_admin, actor=self.holder_user)
        self.assertEqual(response.status_code, 204, getattr(response, "content", b""))
        self.assertFalse(self.exists(self.target_admin))
        self.assertFalse(RefreshTokenSession.objects.filter(user_id=self.target_admin.user_id, revoked_at__isnull=True).exists())
        self.assertEqual(self.audit_rows("user_permanently_deleted").count(), 1)
        authorized = self.audit_rows("protected_admin_operation_authorized")
        self.assertEqual(authorized.count(), 1)
        self.assertEqual(authorized.get().metadata["operation"], authz.OPERATION_DELETE)
        self.assert_no_credentials_in_audits(sessions["access"], sessions["refresh"])

    @override_settings(**DELETE_RATES)
    def test_a_prior_denial_does_not_block_a_later_authorized_deletion(self):
        self.assertEqual(self.delete_account(self.api_for(self.ordinary), self.target_admin).status_code, 403)
        self.make_holder(self.holder_user)
        self.assertEqual(self.delete_account(self.api_for(self.holder_user), self.target_admin, actor=self.holder_user).status_code, 204)

    @override_settings(**DELETE_RATES)
    def test_holders_cannot_be_deleted_and_former_holders_keep_their_history(self):
        self.make_holder(self.holder_user)
        second = self.user("secondholder", "admin")
        self.make_holder(second)
        pending_user = self.user("pendingtarget", "admin")
        self.pending(pending_user)
        api = self.api_for(second)
        for target in (self.holder_user, pending_user):
            body = {"current_password": PASSWORD, "authority_code": self.fresh_code(second)}
            counter_before = self.counter(second)
            response = api.delete(self.detail(target), body, format="json")
            self.assertEqual(response.status_code, 400, response.content)
            self.assertIn("Protected Authority holder", response.content.decode())
            self.assertTrue(self.exists(target))
            self.assertEqual(self.counter(second), counter_before)  # no code was spent
        # Once revoked, the former holder is an ordinary Admin: removable, and the authority history is kept.
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[self.holder_user.user_id]).update(
            status="revoked", revoked_at=timezone.now(), revoke_reason="test"
        )
        again = self.delete_account(api, self.holder_user, actor=second)
        self.assertEqual(again.status_code, 204, again.content)
        self.assertFalse(self.exists(self.holder_user))
        self.assertTrue(ProtectedAuthorityHolder.objects.filter(pk=self.holders[self.holder_user.user_id]).exists())

    @override_settings(**DELETE_RATES)
    def test_history_no_longer_blocks_an_authorized_removal_and_stays_attributed(self):
        self.make_holder(self.holder_user)
        audit = AuditLog.objects.create(
            audit_log_id=uuid.uuid4(), actor_user=self.target_admin, action="mpa_updated", entity_type="mpa",
            status="Success", module="MPA", created_at=timezone.now(),
        )
        api = self.api_for(self.holder_user)
        response = self.delete_account(api, self.target_admin, actor=self.holder_user)
        self.assertEqual(response.status_code, 204, getattr(response, "content", b""))
        self.assertFalse(self.exists(self.target_admin))
        self.assertTrue(User.objects.filter(pk=self.target_admin.pk, deleted_at__isnull=False, status="inactive").exists())
        self.assertTrue(AuditLog.objects.filter(pk=audit.pk, actor_user_id=self.target_admin.pk).exists())

    @override_settings(**DELETE_RATES)
    def test_wrong_missing_and_replayed_credentials_are_refused_for_deletion(self):
        self.make_holder(self.holder_user)
        api = self.api_for(self.holder_user)
        for overrides in (
            {"current_password": "wrong", "authority_code": self.fresh_code(self.holder_user)},
            {"authority_code": "000000"},
            {"authority_code": ""},
        ):
            response = api.delete(self.detail(self.target_admin), {"current_password": PASSWORD, **overrides}, format="json")
            self.assertEqual(response.status_code, 403, overrides)
        self.assertEqual(api.delete(self.detail(self.target_admin), {"current_password": PASSWORD}, format="json").status_code, 403)
        self.assertTrue(self.exists(self.target_admin))
        spent = self.fresh_code(self.holder_user)
        ok = api.delete(self.detail(self.target_admin), {"current_password": PASSWORD, "authority_code": spent}, format="json")
        self.assertEqual(ok.status_code, 204)
        other = self.user("othertarget", "admin")
        replay = api.delete(self.detail(other), {"current_password": PASSWORD, "authority_code": spent}, format="json")
        self.assertEqual(replay.status_code, 403)
        self.assertTrue(self.exists(other))

    @override_settings(**DELETE_RATES)
    def test_pending_revoked_and_absent_authority_and_missing_key_deny_deletion(self):
        pending_user = self.user("pendingactor", "admin")
        self.pending(pending_user)
        for actor in (pending_user, self.holder_user):  # a pending assignment, and no holder at all
            response = self.delete_account(self.api_for(actor), self.target_admin, authority_code="123456")
            self.assertEqual(response.status_code, 403)
        self.make_holder(self.holder_user)
        code = self.fresh_code(self.holder_user)
        counter_before = self.counter(self.holder_user)
        for value in ("", "bad-key"):
            with override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=value):
                response = self.api_for(self.holder_user).delete(
                    self.detail(self.target_admin), {"current_password": PASSWORD, "authority_code": code}, format="json"
                )
            self.assertEqual(response.status_code, 403)
        self.assertTrue(self.exists(self.target_admin))
        self.assertEqual(self.counter(self.holder_user), counter_before)  # nothing consumed by a config failure
        self.make_holder(self.ordinary)  # keep one active holder so the first can be revoked
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[self.holder_user.user_id]).update(
            status="revoked", revoked_at=timezone.now(), revoke_reason="test"
        )
        revoked = self.api_for(self.holder_user).delete(
            self.detail(self.target_admin), {"current_password": PASSWORD, "authority_code": code}, format="json"
        )
        self.assertEqual(revoked.status_code, 403)
        self.assertTrue(self.exists(self.target_admin))
        self.assert_no_credentials_in_audits(code)

    @override_settings(**DELETE_RATES)
    def test_a_deletion_authorization_cannot_be_reused_for_another_target_or_operation(self):
        from .account_services import permanently_delete_managed_user

        self.make_holder(self.holder_user)
        other_holder = self.user("otherholder", "admin")
        self.make_holder(other_holder)
        second = self.user("secondtarget", "admin")
        issued = authz.authorize_protected_operation(
            actor=self.holder_user, operation=authz.OPERATION_DELETE, target_id=self.target_admin.pk,
            scope=authz.DELETE_SCOPE, current_password=PASSWORD, code=self.fresh_code(self.holder_user),
        )
        reset = authz.authorize_protected_operation(
            actor=self.holder_user, operation=authz.OPERATION_PASSWORD_RESET, target_id=second.pk,
            scope=authz.PASSWORD_RESET_SCOPE, current_password=PASSWORD, code=self.fresh_code(self.holder_user),
        )

        def delete(actor, target, authorization):
            return permanently_delete_managed_user(
                actor_id=actor.user_id, user_id=target.user_id, current_password=PASSWORD, authorization=authorization
            )

        for actor, target, authorization in (
            (self.holder_user, second, issued),         # another target
            (other_holder, self.target_admin, issued),  # another actor
            (self.holder_user, second, reset),          # another operation
            (self.holder_user, self.target_admin, None),
        ):
            with self.assertRaises(authz.ProtectedOperationDenied):
                delete(actor, target, authorization)
        for target in (self.target_admin, second):
            self.assertTrue(self.exists(target))
        # A deletion authorization is not a password reset or an update either.
        with self.assertRaises(authz.ProtectedOperationDenied):
            reset_managed_user_password(
                actor=self.holder_user, user_id=self.target_admin.user_id, authorization=issued,
                temporary_password=self.NEW_PASSWORD, confirm_temporary_password=self.NEW_PASSWORD,
            )
        delete(self.holder_user, self.target_admin, issued)  # ...and still works for its own target
        self.assertFalse(self.exists(self.target_admin))

    @override_settings(**DELETE_RATES)
    def test_staff_deletion_self_deletion_and_existing_messages_are_unchanged(self):
        api = self.api_for(self.ordinary)
        wrong = api.delete(self.detail(self.target_staff), {"current_password": "wrong"}, format="json")
        self.assertEqual(wrong.status_code, 400)
        self.assertIn("current Admin password is incorrect", wrong.content.decode())
        self.assertTrue(self.exists(self.target_staff))
        ok = api.delete(self.detail(self.target_staff), {"current_password": PASSWORD}, format="json")
        self.assertEqual(ok.status_code, 204)
        self.assertFalse(self.exists(self.target_staff))
        self.assertEqual(self.audit_rows("protected_admin_operation_denied").count(), 0)
        # Own account: refused by the existing rule, with no authority involvement or code spent.
        self.make_holder(self.holder_user)
        own = self.api_for(self.holder_user).delete(
            self.detail(self.holder_user), {"current_password": PASSWORD, "authority_code": self.fresh_code(self.holder_user)}, format="json"
        )
        self.assertEqual(own.status_code, 400)
        self.assertIn("own account", own.content.decode())
        self.assertTrue(self.exists(self.holder_user))
        self.assertIsNone(self.counter(self.holder_user))  # fresh_code cleared it; nothing was consumed
        missing = api.delete(self.detail(self.target_admin), {}, format="json")
        self.assertEqual(missing.status_code, 400)  # current_password is still required
