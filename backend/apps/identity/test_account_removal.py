"""Permanent account removal = soft deletion (migration 018). Focused tests on the isolated test_ database only.

A removed account keeps its row, id, email, role and every historical reference; it just stops being a user. Fixtures are
committed (the Protected Authority gate must run outside an atomic block) and removed in tearDown. All values are synthetic.
"""

import os
import re
import unittest
import uuid

from cryptography.fernet import Fernet
from django.conf import settings
from django.core import mail
from django.core.cache import cache
from django.db import DatabaseError, connection, transaction
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import AuditLog, Mpa, Notification, ProtectedAuthorityHolder, Role, User
from apps.domain.services.notifications import notify_active_admins

from . import authority_enrollment as enrollment
from . import authority_totp as totp
from .account_services import update_managed_user
from .models import LoginMfaChallenge, RefreshTokenSession, UserEmailVerification
from .passwords import hash_password
from .services import issue_login_tokens

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
PASSWORD = "synthetic-removal-password"
RATES = dict(
    REST_FRAMEWORK={
        **settings.REST_FRAMEWORK,
        "DEFAULT_THROTTLE_RATES": {
            **settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"],
            **{scope: "1000/min" for scope in ("admin_user_delete", "admin_password_reset", "admin_emergency_recovery", "auth_login", "auth_mfa_verify", "auth_refresh")},
        },
    },
)


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true (isolated test database).")
@override_settings(**RATES)
class AccountRemovalTests(SimpleTestCase):
    databases = {"default"}

    # ------------------------------------------------------------------ fixtures
    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        cache.clear()
        self._cleanup()
        override = override_settings(AUTHORITY_TOTP_ENCRYPTION_KEY=Fernet.generate_key().decode("ascii"))
        override.enable()
        self.addCleanup(override.disable)
        self.secrets, self.holders = {}, {}
        self.ordinary = self.user("ordinary", "admin")
        self.holder = self.user("holder", "admin")
        self.target_admin = self.user("targetadmin", "admin")
        self.target_staff = self.user("targetstaff", "staff")
        self.other_staff = self.user("otherstaff", "staff")
        self.make_holder(self.holder)

    def tearDown(self):
        self._cleanup()

    @staticmethod
    def _cleanup():
        with connection.cursor() as cursor:
            cursor.execute("TRUNCATE protected_authority_holders, authority_requests")
            cursor.execute("SELECT user_id FROM users WHERE email LIKE 'rem-%@example.invalid'")
            ids = [row[0] for row in cursor.fetchall()]
            if not ids:
                return
            for sql in (
                "DELETE FROM effectiveness_assessments WHERE submitted_by = ANY(%s)",
                "DELETE FROM field_incidents WHERE reported_by = ANY(%s)",
                "DELETE FROM approval_requests WHERE requester_id = ANY(%s)",
                "DELETE FROM mpas WHERE created_by = ANY(%s)",
                "DELETE FROM notifications WHERE recipient_user_id = ANY(%s)",
                "DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR entity_id = ANY(%s)",
                "DELETE FROM identity_refresh_token_sessions WHERE user_id = ANY(%s)",
                "DELETE FROM identity_login_mfa_challenges WHERE user_id = ANY(%s)",
                "DELETE FROM identity_user_email_verifications WHERE user_id = ANY(%s)",
                "DELETE FROM users WHERE user_id = ANY(%s)",
            ):
                cursor.execute(sql, (ids, ids) if sql.count("%s") == 2 else (ids,))

    def user(self, name, role, status="active", verified=True):
        now = timezone.now()
        user = User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code=role),
            email=f"rem-{name}-{uuid.uuid4().hex[:8]}@example.invalid", display_name=name.title(),
            password_hash=hash_password(PASSWORD), status=status, created_at=now, updated_at=now,
        )
        # verified email, so the real login flow issues an ordinary login (email OTP) challenge
        UserEmailVerification.objects.create(
            user_id=user.user_id, email_verified=verified, verified_email=user.email if verified else None,
            email_verified_at=now if verified else None,
        )
        return user

    def make_holder(self, user):
        now = timezone.now()
        holder = ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(), user=user, status="pending_enrollment", granted_how="recovery",
            granted_at=now, created_at=now, updated_at=now,
        )
        started = enrollment.begin_enrollment(user_id=user.user_id, current_password=PASSWORD, challenge_check=lambda _u, _h: True)
        secret = totp.decode_totp_secret(started.provisioning.secret)
        confirmed = enrollment.confirm_enrollment(user_id=user.user_id, current_password=PASSWORD, code=totp.totp_code(secret, timezone.now()))
        self.assertTrue(confirmed.ok)
        self.secrets[user.user_id], self.holders[user.user_id] = secret, holder.pk

    def fresh_code(self, user):
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[user.user_id]).update(totp_last_counter=None)
        return totp.totp_code(self.secrets[user.user_id], timezone.now())

    def api_for(self, user):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(user)['access']}")
        return api

    def start_login(self, user):
        """The real login flow up to the emailed code: returns (challenge_id, otp)."""
        mail.outbox.clear()
        response = APIClient().post(reverse("auth-login"), {"email": user.email, "password": PASSWORD}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()["challenge_id"], re.search(r"(\d{6})", mail.outbox[-1].body).group(1)

    def detail(self, target):
        return reverse("managed-user-detail", kwargs={"user_id": target.user_id})

    def remove(self, target, actor=None, api=None, **extra):
        actor = actor or self.ordinary
        body = {"current_password": PASSWORD, **extra}
        return (api or self.api_for(actor)).delete(self.detail(target), body, format="json")

    def remove_admin(self, target):
        return self.remove(target, actor=self.holder, authority_code=self.fresh_code(self.holder))

    def row(self, target):
        return User.objects.get(pk=target.pk)

    def assert_removed(self, target):
        row = self.row(target)
        self.assertIsNotNone(row.deleted_at)
        self.assertEqual(row.status, "inactive")
        self.assertIsNone(row.password_hash)

    def history_for(self, user):
        """Realistic activity: an MPA, an assessment, a field incident, an approval request, audit and notification rows."""
        now = timezone.now()
        mpa = Mpa.objects.create(mpa_id=uuid.uuid4(), name=f"Removal MPA {uuid.uuid4().hex[:6]}", mpa_type="marine sanctuary",
                                 status="active", created_by=user, created_at=now, updated_at=now)
        with connection.cursor() as cursor:
            cursor.execute("INSERT INTO effectiveness_assessments (mpa_id, assessment_date, submitted_by, evaluator_name) VALUES (%s, current_date, %s, 'Eval') RETURNING assessment_id", (mpa.pk, user.pk))
            assessment = cursor.fetchone()[0]
            cursor.execute("INSERT INTO field_incidents (mpa_id, reported_by, violation_type) VALUES (%s, %s, 'Illegal fishing') RETURNING incident_id", (mpa.pk, user.pk))
            incident = cursor.fetchone()[0]
            cursor.execute("INSERT INTO approval_requests (request_type, action, requester_id, proposed_payload) VALUES ('mpa', 'create', %s, '{}') RETURNING approval_request_id", (user.pk,))
            approval = cursor.fetchone()[0]
        audit = AuditLog.objects.create(audit_log_id=uuid.uuid4(), actor_user=user, action="mpa_updated", entity_type="mpa",
                                        entity_id=mpa.pk, status="Success", module="MPA", created_at=now)
        note = Notification.objects.create(notification_id=uuid.uuid4(), recipient_user=user, notification_type="approval_decided",
                                           title="Decision", message="Your request was reviewed.", is_read=False, created_at=now)
        return {"mpa": mpa.pk, "assessment": assessment, "incident": incident, "approval": approval, "audit": audit.pk, "note": note.pk}

    def references(self, ids):
        """The foreign-key column of every history row, read straight from the database."""
        with connection.cursor() as cursor:
            out = {}
            for name, sql, key in (
                ("mpa", "SELECT created_by FROM mpas WHERE mpa_id = %s", ids["mpa"]),
                ("assessment", "SELECT submitted_by FROM effectiveness_assessments WHERE assessment_id = %s", ids["assessment"]),
                ("incident", "SELECT reported_by FROM field_incidents WHERE incident_id = %s", ids["incident"]),
                ("approval", "SELECT requester_id FROM approval_requests WHERE approval_request_id = %s", ids["approval"]),
                ("audit", "SELECT actor_user_id FROM audit_logs WHERE audit_log_id = %s", ids["audit"]),
                ("note", "SELECT recipient_user_id FROM notifications WHERE notification_id = %s", ids["note"]),
            ):
                cursor.execute(sql, (key,))
                out[name] = cursor.fetchone()[0]
            return out

    # ------------------------------------------------------------------ 1, 3, 7: Staff with history; attribution kept
    def test_staff_with_incidents_assessments_and_audit_history_is_removed_and_history_is_unchanged(self):
        ids = self.history_for(self.target_staff)
        before = self.references(ids)
        self.assertEqual(set(before.values()), {self.target_staff.pk})
        with connection.cursor() as cursor:
            cursor.execute("SELECT count(*) FROM audit_logs WHERE actor_user_id = %s", (self.target_staff.pk,))
            audits_before = cursor.fetchone()[0]

        response = self.remove(self.target_staff)  # an ordinary Admin may remove Staff: no extra authority

        self.assertEqual(response.status_code, 204, getattr(response, "content", b""))
        self.assert_removed(self.target_staff)
        row = self.row(self.target_staff)
        self.assertEqual((row.user_id, row.email, row.role_code), (self.target_staff.user_id, self.target_staff.email, "staff"))
        self.assertEqual(self.references(ids), before, "every foreign-key reference is unchanged")
        with connection.cursor() as cursor:
            cursor.execute("SELECT count(*) FROM audit_logs WHERE actor_user_id = %s", (self.target_staff.pk,))
            self.assertEqual(cursor.fetchone()[0], audits_before, "no audit row of the removed user was deleted")
        # the removal itself is audited, naming the actor
        removal = AuditLog.objects.get(action="user_permanently_deleted", entity_id=self.target_staff.pk)
        self.assertEqual(removal.actor_user_id, self.ordinary.user_id)
        self.assertTrue(removal.metadata["soft_removed"])
        # the Audit Logs view still attributes the old activity to the removed user
        listing = self.api_for(self.ordinary).get(reverse("audit-log-list"), {"search": "mpa_updated"})
        self.assertEqual(listing.status_code, 200, listing.content)
        entry = next(item for item in listing.json()["results"] if item["user"] == self.target_staff.email)
        self.assertEqual(entry["role"], "staff")

    # ------------------------------------------------------------------ 2: Admin needs Protected Authority
    def test_admin_with_history_is_removed_only_through_protected_authority(self):
        ids = self.history_for(self.target_admin)
        before = self.references(ids)
        denied = self.remove(self.target_admin)  # ordinary Admin, no code
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(denied.json()["code"], "protected_authority_required")
        wrong = self.remove(self.target_admin, actor=self.holder, authority_code="000000")
        self.assertEqual(wrong.status_code, 403)
        self.assertIsNone(self.row(self.target_admin).deleted_at)

        ok = self.remove_admin(self.target_admin)

        self.assertEqual(ok.status_code, 204, getattr(ok, "content", b""))
        self.assert_removed(self.target_admin)
        self.assertEqual(self.row(self.target_admin).role_code, "admin")
        self.assertEqual(self.references(ids), before)
        self.assertEqual(AuditLog.objects.filter(action="protected_admin_operation_authorized").count(), 1)

    # ------------------------------------------------------------------ 4: no authentication path works
    def test_removed_account_cannot_log_in_refresh_or_use_existing_tokens(self):
        tokens = issue_login_tokens(self.target_staff)
        pending_id, pending_otp = self.start_login(self.target_staff)  # a real, still-unused login challenge
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
        self.assertEqual(client.get(reverse("auth-me")).status_code, 200)

        self.assertEqual(self.remove(self.target_staff).status_code, 204)

        self.assertEqual(client.get(reverse("auth-me")).status_code, 401, "existing access token")
        anon = APIClient()
        self.assertEqual(anon.post(reverse("auth-refresh"), {"refresh": tokens["refresh"]}, format="json").status_code, 401, "refresh token")
        self.assertFalse(RefreshTokenSession.objects.filter(user_id=self.target_staff.user_id, revoked_at__isnull=True).exists())
        for _ in range(2):  # repeated attempts stay refused
            login = anon.post(reverse("auth-login"), {"email": self.target_staff.email, "password": PASSWORD}, format="json")
            self.assertEqual(login.status_code, 401, "password login")
        verify = anon.post(reverse("auth-login-verify"), {"challenge_id": pending_id, "otp": pending_otp}, format="json")
        self.assertIn(verify.status_code, (400, 401), "a pending OTP challenge with the correct code")
        self.assertNotIn("access", verify.json())
        self.assertIsNotNone(LoginMfaChallenge.objects.get(challenge_id=pending_id).invalidated_at)
        # a control: the same flow still works for a non-removed user
        control_id, control_otp = self.start_login(self.other_staff)
        ok = anon.post(reverse("auth-login-verify"), {"challenge_id": control_id, "otp": control_otp}, format="json")
        self.assertEqual(ok.status_code, 200, ok.content)

    # ------------------------------------------------------------------ 5: nothing can bring it back
    def test_removed_account_cannot_be_edited_reactivated_promoted_reset_or_removed_again(self):
        self.assertEqual(self.remove(self.target_staff).status_code, 204)
        snapshot = (self.row(self.target_staff).status, self.row(self.target_staff).deleted_at, self.row(self.target_staff).role_id)
        api = self.api_for(self.holder)

        def creds():
            return {"authority_password": PASSWORD, "authority_code": self.fresh_code(self.holder)}

        for body in ({"status": "active"}, {"role": "admin", **{}}, {"display_name": "Back"}, {"email": "rem-new@example.invalid"}):
            payload = {**body, **creds()} if "role" in body else body
            response = api.patch(self.detail(self.target_staff), payload, format="json")
            self.assertEqual(response.status_code, 404, (body, response.content))
        reset = api.post(reverse("managed-user-password-reset", kwargs={"user_id": self.target_staff.user_id}),
                         {"temporary_password": "new-temp-pass-1", "confirm_temporary_password": "new-temp-pass-1"}, format="json")
        self.assertEqual(reset.status_code, 404)
        again = self.remove(self.target_staff, actor=self.holder, api=api)
        self.assertEqual(again.status_code, 404, "repeated removal is controlled")
        self.assertEqual(api.get(self.detail(self.target_staff)).status_code, 404)
        with self.assertRaises(User.DoesNotExist):
            update_managed_user(actor=self.holder, user_id=self.target_staff.user_id, status="active")
        row = self.row(self.target_staff)
        self.assertEqual((row.status, row.deleted_at, row.role_id), snapshot)
        # the database itself refuses, even for code that bypasses the services
        for sql in ("UPDATE users SET status = 'active' WHERE user_id = %s", "UPDATE users SET deleted_at = NULL WHERE user_id = %s",
                    "UPDATE users SET role_id = (SELECT role_id FROM roles WHERE role_code = 'admin') WHERE user_id = %s"):
            with self.assertRaises(DatabaseError), transaction.atomic(), connection.cursor() as cursor:
                cursor.execute(sql, (self.target_staff.pk,))

    # ------------------------------------------------------------------ 6: lists and operational selection
    def test_removed_accounts_disappear_from_operational_lists_and_fan_out(self):
        self.assertEqual(self.remove(self.target_staff).status_code, 204)
        self.assertEqual(self.remove_admin(self.target_admin).status_code, 204)
        api = self.api_for(self.ordinary)
        listing = api.get(reverse("managed-user-list-create"), {"page_size": 100}).json()
        emails = {item["email"] for item in listing["results"]}
        self.assertNotIn(self.target_staff.email, emails)
        self.assertNotIn(self.target_admin.email, emails)
        self.assertIn(self.other_staff.email, emails)
        self.assertIn(self.holder.email, emails)
        searched = api.get(reverse("managed-user-list-create"), {"search": "targetstaff"}).json()
        self.assertEqual(searched["count"], 0)
        notify_active_admins(event_key="removal_test", entity_id=uuid.uuid4(), title="t", message="m")
        recipients = set(Notification.objects.filter(notification_type="removal_test").values_list("recipient_user_id", flat=True))
        self.assertNotIn(self.target_admin.user_id, recipients)
        self.assertEqual(recipients, {self.ordinary.user_id, self.holder.user_id})

    # ------------------------------------------------------------------ 8: holder safeguards
    def test_authority_holders_keep_their_safeguards_and_a_revoked_former_holder_can_be_removed(self):
        second = self.user("secondholder", "admin")
        self.make_holder(second)
        pending = self.user("pendingholder", "admin")
        now = timezone.now()
        ProtectedAuthorityHolder.objects.create(holder_id=uuid.uuid4(), user=pending, status="pending_enrollment", granted_how="recovery",
                                                granted_at=now, created_at=now, updated_at=now)
        for target in (self.holder, pending):
            response = self.remove(target, actor=second, authority_code=self.fresh_code(second))
            self.assertEqual(response.status_code, 400, response.content)
            self.assertIn("Protected Authority holder", response.content.decode())
            self.assertIsNone(self.row(target).deleted_at)
        ProtectedAuthorityHolder.objects.filter(pk=self.holders[self.holder.user_id]).update(status="revoked", revoked_at=timezone.now(), revoke_reason="test")
        rows_before = ProtectedAuthorityHolder.objects.filter(user_id=self.holder.user_id).count()
        response = self.remove(self.holder, actor=second, authority_code=self.fresh_code(second))
        self.assertEqual(response.status_code, 204, response.content)
        self.assert_removed(self.holder)
        self.assertEqual(ProtectedAuthorityHolder.objects.filter(user_id=self.holder.user_id).count(), rows_before, "authority history kept")

    # ------------------------------------------------------------------ 9: last-active-Admin protection
    def test_the_acting_admin_and_last_active_admin_protections_remain(self):
        own = self.remove(self.holder, actor=self.holder, authority_code=self.fresh_code(self.holder))
        self.assertEqual(own.status_code, 400)
        self.assertIn("own account", own.content.decode())
        self.assertIsNone(self.row(self.holder).deleted_at)
        self.assertEqual(self.remove_admin(self.target_admin).status_code, 204)
        self.assertTrue(User.objects.filter(pk=self.holder.pk, status="active", deleted_at__isnull=True).exists(), "the acting Admin stays active")

    # ------------------------------------------------------------------ 10: nothing else changed; email stays reserved
    def test_ordinary_workflows_still_work_and_a_removed_email_is_never_reused(self):
        api = self.api_for(self.ordinary)
        created = api.post(reverse("managed-user-list-create"), {"display_name": "New Staff", "email": "rem-new-staff@example.invalid", "role": "staff", "initial_password": "initial-pass-1"}, format="json")
        self.assertEqual(created.status_code, 201, created.content)
        edited = api.patch(self.detail(self.other_staff), {"display_name": "Renamed", "status": "suspended"}, format="json")
        self.assertEqual(edited.status_code, 200, edited.content)
        reset = api.post(reverse("managed-user-password-reset", kwargs={"user_id": self.other_staff.user_id}),
                         {"temporary_password": "temp-pass-123", "confirm_temporary_password": "temp-pass-123"}, format="json")
        self.assertEqual(reset.status_code, 200, reset.content)
        self.assertEqual(self.api_for(self.target_staff).get(reverse("auth-me")).status_code, 200)

        self.assertEqual(self.remove(self.target_staff).status_code, 204)
        reuse = api.post(reverse("managed-user-list-create"), {"display_name": "Same Address", "email": self.target_staff.email.upper(), "role": "staff", "initial_password": "initial-pass-1"}, format="json")
        self.assertEqual(reuse.status_code, 400)
        self.assertIn("permanently removed", reuse.content.decode())
        self.assertEqual(User.objects.filter(email__iexact=self.target_staff.email).count(), 1)
        clash = api.patch(self.detail(self.other_staff), {"email": self.target_staff.email}, format="json")
        self.assertEqual(clash.status_code, 400)
        self.assertIn("permanently removed", clash.content.decode())

    # ------------------------------------------------------------------ email OTP / resend / verification paths
    def test_removed_account_cannot_use_resend_or_email_verification_paths(self):
        verified_target = self.target_staff
        unverified_target = self.user("unverifiedtarget", "staff", verified=False)
        unverified_control = self.user("unverifiedcontrol", "staff", verified=False)
        anon = APIClient()

        login_id, _ = self.start_login(verified_target)  # a live login challenge
        mail.outbox.clear()
        response = anon.post(reverse("auth-login"), {"email": unverified_target.email, "password": PASSWORD}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        verify_id = response.json()["challenge_id"]
        verify_otp = re.search(r"(\d{6})", mail.outbox[-1].body).group(1)
        control_response = anon.post(reverse("auth-login"), {"email": unverified_control.email, "password": PASSWORD}, format="json")
        control_id = control_response.json()["challenge_id"]
        control_otp = re.search(r"(\d{6})", mail.outbox[-1].body).group(1)

        self.assertEqual(self.remove(verified_target).status_code, 204)
        self.assertEqual(self.remove(unverified_target).status_code, 204)

        mail.outbox.clear()
        resend = anon.post(reverse("auth-login-resend"), {"challenge_id": login_id}, format="json")
        self.assertIn(resend.status_code, (400, 401), resend.content)
        verify = anon.post(reverse("auth-email-verification-verify"), {"challenge_id": verify_id, "otp": verify_otp}, format="json")
        self.assertEqual(verify.status_code, 401, verify.content)
        again = anon.post(reverse("auth-email-verification-resend"), {"challenge_id": verify_id}, format="json")
        self.assertIn(again.status_code, (400, 401), again.content)
        self.assertEqual(len(mail.outbox), 0, "no code is ever sent to a removed account")
        state = UserEmailVerification.objects.get(user_id=unverified_target.user_id)
        self.assertFalse(state.email_verified, "a removed account cannot complete email verification")
        # the same email-verification flow still works for a non-removed unverified user
        ok = anon.post(reverse("auth-email-verification-verify"), {"challenge_id": control_id, "otp": control_otp}, format="json")
        self.assertEqual(ok.status_code, 200, ok.content)
        self.assertTrue(UserEmailVerification.objects.get(user_id=unverified_control.user_id).email_verified)
