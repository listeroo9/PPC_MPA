import logging
import os
import re
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone as dt_timezone
from threading import Barrier
from unittest.mock import patch

from django.core.cache import cache
from django.db import IntegrityError, close_old_connections, connection, transaction
from django.db.models import Q
from django.test import SimpleTestCase, TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import (
    AuditLog,
    ResearchAccessGrant,
    ResearchAccessGrantItem,
    ResearchAccessGrantItemTarget,
    ResearchAccessRequest,
    ResearchAccessRequestItem,
    ResearchAccessRequestItemTarget,
    ResearchApiClaim,
    ResearchApiClient,
    Role,
    User,
)

from .access_requests import (
    CLAIM_LIFETIME_DAYS_DEFAULT,
    CLAIM_LIFETIME_DAYS_OPTIONS,
    GENERIC_CLAIM_FAILURE,
    INDEPENDENT_RESEARCHER_ORGANIZATION,
    TOKEN_LIFETIME_DAYS_DEFAULT,
    TOKEN_LIFETIME_DAYS_OPTIONS,
    ClaimInvalid,
    approve_access_request,
    claim_access_request,
    create_access_request,
    create_claim,
    reject_access_request,
)
from .services import (
    ResearchClientPermissionError,
    ResearchClientStateError,
    ResearchClientValidationError,
    authenticate_research_token,
    issue_research_client,
    revoke_research_client,
    rotate_research_client,
)
from .tokens import (
    digest_claim_secret,
    digest_research_token,
    generate_claim_secret,
    generate_research_token,
    parse_claim_secret_prefix,
    parse_research_token_prefix,
)

HMAC_KEY = "research-access-request-tests-hmac-key"
T0 = datetime(2026, 1, 15, 12, 0, tzinfo=dt_timezone.utc)
DAY = timedelta(days=1)

DATABASE_TESTS = unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)


def make_user(role_code, label, **overrides):
    now = timezone.now()
    values = dict(
        user_id=uuid.uuid4(),
        role=Role.objects.get(role_code=role_code),
        email=f"r4a-{label}-{uuid.uuid4().hex[:8]}@example.invalid",
        display_name=f"R4A {label}",
        password_hash=None,
        status="active",
        must_change_password=False,
        created_at=now,
        updated_at=now,
    )
    values.update(overrides)
    return User.objects.create(**values)


def row_json(table, key_column, key_value):
    with connection.cursor() as cursor:
        cursor.execute(f"SELECT row_to_json(t)::text FROM {table} t WHERE {key_column} = %s", [key_value])
        return cursor.fetchone()[0]


@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class ClaimSecretPrimitiveTests(SimpleTestCase):
    def test_claim_secret_format_prefix_and_entropy(self):
        secrets_ = [generate_claim_secret() for _ in range(64)]
        for generated in secrets_:
            self.assertRegex(generated.plaintext, r"^ppcc_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$")
            self.assertEqual(parse_claim_secret_prefix(generated.plaintext), generated.prefix)
            self.assertRegex(generated.digest, r"^[0-9a-f]{64}$")
            self.assertEqual(digest_claim_secret(generated.plaintext), generated.digest)
            self.assertNotIn(generated.plaintext, repr(generated))
        self.assertEqual(len({g.plaintext for g in secrets_}), 64)
        self.assertEqual(len({g.prefix for g in secrets_}), 64)

    def test_claim_secrets_and_api_tokens_are_domain_separated(self):
        claim, token = generate_claim_secret(), generate_research_token()
        self.assertIsNone(parse_research_token_prefix(claim.plaintext))
        self.assertIsNone(parse_claim_secret_prefix(token.plaintext))
        # Same bytes digest differently under the two labels.
        self.assertNotEqual(digest_claim_secret(token.plaintext), digest_research_token(token.plaintext))
        self.assertNotEqual(digest_claim_secret(claim.plaintext), digest_research_token(claim.plaintext))
        # A claim secret's digest can never be mistaken for an API-token digest.
        self.assertNotEqual(claim.digest, digest_research_token(claim.plaintext))
        with override_settings(RESEARCH_API_TOKEN_HMAC_KEY="a-different-server-key"):
            self.assertNotEqual(digest_claim_secret(claim.plaintext), claim.digest)

    def test_presets_match_the_short_lived_researcher_access_model(self):
        self.assertEqual(CLAIM_LIFETIME_DAYS_OPTIONS, (1, 3, 7))
        self.assertEqual(CLAIM_LIFETIME_DAYS_DEFAULT, 1)
        self.assertEqual(TOKEN_LIFETIME_DAYS_OPTIONS, (1, 3, 7, 14, 30))
        self.assertEqual(TOKEN_LIFETIME_DAYS_DEFAULT, 3)
        self.assertIn(CLAIM_LIFETIME_DAYS_DEFAULT, CLAIM_LIFETIME_DAYS_OPTIONS)
        self.assertIn(TOKEN_LIFETIME_DAYS_DEFAULT, TOKEN_LIFETIME_DAYS_OPTIONS)


@DATABASE_TESTS
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class AccessRequestFlowTests(TestCase):
    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        self.admin = make_user("admin", "admin")
        self.other_admin = make_user("admin", "admin-b")
        self.staff = make_user("staff", "staff")
        self.api = APIClient()

    # ---------- helpers ----------
    def submit(self, **overrides):
        values = dict(
            requester_name="Dr. Maria Reef",
            requester_email="maria@example.invalid",
            organization="Palawan State University",
            purpose="Coral cover comparison study",
            requested_scopes=["mpas:read", "spatial:read"],
        )
        values.update(overrides)
        return create_access_request(**values)

    def approve(self, request=None, **overrides):
        request = request or self.submit()
        values = dict(actor=self.admin, request_id=request.pk, granted_scopes=["mpas:read", "spatial:read"])
        values.update(overrides)
        return approve_access_request(**values)

    def live_claims(self, request):
        return ResearchApiClaim.objects.filter(request_id=request.pk, claimed_at__isnull=True, invalidated_at__isnull=True)

    def assert_generic_failure(self, secret, **kwargs):
        with self.assertRaises(ClaimInvalid) as raised:
            claim_access_request(secret, **kwargs)
        self.assertEqual(str(raised.exception), GENERIC_CLAIM_FAILURE)
        return raised.exception

    # ---------- lifecycle ----------
    def test_request_approval_claim_lifecycle_creates_no_account(self):
        users_before, roles_before = User.objects.count(), set(Role.objects.values_list("role_code", flat=True))
        request = self.submit(requested_scopes=["spatial:read", "mpas:read", "mpas:read"])
        self.assertEqual(request.status, "pending")
        self.assertEqual(request.requested_scopes, ["mpas:read", "spatial:read"])
        self.assertIsNone(request.reviewed_by_id)
        self.assertEqual(ResearchApiClient.objects.count(), 0)
        self.assertEqual(ResearchApiClaim.objects.count(), 0)

        issued = self.approve(request, granted_scopes=["mpas:read"], admin_note="Approved for read-only metadata")
        request = ResearchAccessRequest.objects.get(pk=request.pk)
        self.assertEqual((request.status, request.granted_scopes), ("approved", ["mpas:read"]))
        self.assertEqual(request.reviewed_by_id, self.admin.pk)
        self.assertEqual((request.claim_lifetime_days, request.token_lifetime_days), (1, 3))
        self.assertRegex(issued.secret, r"^ppcc_[0-9a-f]{12}_")
        self.assertEqual(ResearchApiClient.objects.count(), 0, "no credential exists until the claim is redeemed")

        credential = claim_access_request(issued.secret)
        self.assertRegex(credential.token, r"^ppcr_[0-9a-f]{12}_")
        client = ResearchApiClient.objects.get(pk=credential.client.pk)
        self.assertEqual((client.status, client.scopes), ("active", ["mpas:read"]))
        self.assertEqual((client.name, client.organization, client.contact_email), ("Dr. Maria Reef", "Palawan State University", "maria@example.invalid"))
        self.assertEqual(client.created_by_id, self.admin.pk)
        claim = ResearchApiClaim.objects.get(pk=issued.claim.pk)
        self.assertEqual(claim.research_client_id, client.pk)
        self.assertIsNotNone(claim.claimed_at)
        # Researchers never become users or gain a role.
        self.assertEqual(User.objects.count(), users_before)
        self.assertEqual(set(Role.objects.values_list("role_code", flat=True)), roles_before)

    def test_reject_path_creates_no_claim_or_credential(self):
        request = self.submit()
        rejected = reject_access_request(actor=self.admin, request_id=request.pk, admin_note="Out of scope for this program")
        self.assertEqual((rejected.status, rejected.admin_note), ("rejected", "Out of scope for this program"))
        self.assertEqual((rejected.reviewed_by_id, rejected.granted_scopes), (self.admin.pk, None))
        self.assertEqual(ResearchApiClaim.objects.count(), 0)
        self.assertEqual(ResearchApiClient.objects.count(), 0)
        with self.assertRaises(ResearchClientStateError):
            create_claim(actor=self.admin, request_id=request.pk)
        self.assertIsNone(approve_access_request(actor=self.admin, request_id=uuid.uuid4(), granted_scopes=["mpas:read"]))
        self.assertIsNone(reject_access_request(actor=self.admin, request_id=uuid.uuid4(), admin_note="x"))

    # ---------- requester fields ----------
    def test_organization_is_optional_and_independent_researchers_can_claim(self):
        for organization in (None, "", "   "):
            request = self.submit(organization=organization)
            self.assertIsNone(ResearchAccessRequest.objects.get(pk=request.pk).organization)
        request = self.submit(organization=None)
        credential = claim_access_request(self.approve(request).secret)
        self.assertEqual(credential.client.organization, INDEPENDENT_RESEARCHER_ORGANIZATION)

    def test_name_email_purpose_and_scopes_are_required(self):
        for override in (
            {"requester_name": ""}, {"requester_name": None}, {"requester_name": "   "},
            {"requester_email": ""}, {"requester_email": "not-an-email"}, {"requester_email": None},
            {"purpose": ""}, {"purpose": None}, {"requested_scopes": []}, {"requested_scopes": None},
            {"requester_name": "x" * 201}, {"organization": "x" * 256}, {"organization": 5},
        ):
            with self.subTest(override=override), self.assertRaises(ResearchClientValidationError):
                self.submit(**override)
        self.assertEqual(ResearchAccessRequest.objects.count(), 0)

    def test_duplicate_requester_email_is_allowed(self):
        first, second = self.submit(), self.submit(requester_email="MARIA@example.invalid")
        self.assertNotEqual(first.pk, second.pk)
        self.assertEqual(ResearchAccessRequest.objects.filter(status="pending").count(), 2)

    # ---------- presets ----------
    def test_lifetime_presets_are_enforced(self):
        for claim_days in CLAIM_LIFETIME_DAYS_OPTIONS:
            for token_days in TOKEN_LIFETIME_DAYS_OPTIONS:
                issued = self.approve(claim_lifetime_days=claim_days, token_lifetime_days=token_days)
                self.assertEqual(issued.claim.expires_at - issued.claim.created_at, claim_days * DAY)
                stored = ResearchAccessRequest.objects.get(pk=issued.request.pk)
                self.assertEqual((stored.claim_lifetime_days, stored.token_lifetime_days), (claim_days, token_days))
        for bad_claim in (2, 5, 14, 0, -1, None, True, "1", 1.0):
            request = self.submit()
            with self.subTest(claim=bad_claim), self.assertRaises(ResearchClientValidationError):
                self.approve(request, claim_lifetime_days=bad_claim)
            self.assertEqual(ResearchAccessRequest.objects.get(pk=request.pk).status, "pending")
        for bad_token in (2, 5, 60, 365, 0, None, False, "3", 3.0):
            request = self.submit()
            with self.subTest(token=bad_token), self.assertRaises(ResearchClientValidationError):
                self.approve(request, token_lifetime_days=bad_token)
        issued = self.approve()
        stored = ResearchAccessRequest.objects.get(pk=issued.request.pk)
        self.assertEqual((stored.claim_lifetime_days, stored.token_lifetime_days), (1, 3), "service defaults")

    # ---------- scopes ----------
    def test_requested_and_granted_scope_rules(self):
        for bad in (["mpas:write"], [], ["incidents:read"], "mpas:read", None, [None], ["users:read"]):
            with self.subTest(requested=bad), self.assertRaises(ResearchClientValidationError):
                self.submit(requested_scopes=bad)
        request = self.submit(requested_scopes=["mpas:read"])
        for bad in (["spatial:read"], ["mpas:read", "spatial:read"], [], ["mpas:write"], None, "mpas:read"):
            with self.subTest(granted=bad), self.assertRaises(ResearchClientValidationError):
                self.approve(request, granted_scopes=bad)
        self.assertEqual(ResearchAccessRequest.objects.get(pk=request.pk).status, "pending", "failed approval rolled back")
        self.assertEqual(ResearchApiClaim.objects.count(), 0)
        wide = self.submit(requested_scopes=["mpas:read", "spatial:read", "ecosystems:read"])
        narrowed = self.approve(wide, granted_scopes=["ecosystems:read", "mpas:read"])
        self.assertEqual(ResearchAccessRequest.objects.get(pk=narrowed.request.pk).granted_scopes, ["ecosystems:read", "mpas:read"])

    # ---------- approval / rejection rules ----------
    def test_only_an_active_admin_may_approve_reject_or_reissue(self):
        request = self.submit()
        inactive = make_user("admin", "suspended", status="suspended")
        must_change = make_user("admin", "must-change", must_change_password=True)
        for label, actor in (("staff", self.staff), ("inactive admin", inactive), ("must-change admin", must_change), ("anonymous", None)):
            with self.subTest(actor=label):
                with self.assertRaises(ResearchClientPermissionError):
                    approve_access_request(actor=actor, request_id=request.pk, granted_scopes=["mpas:read"])
                with self.assertRaises(ResearchClientPermissionError):
                    reject_access_request(actor=actor, request_id=request.pk, admin_note="no")
                with self.assertRaises(ResearchClientPermissionError):
                    create_claim(actor=actor, request_id=request.pk)
        self.assertEqual(ResearchAccessRequest.objects.get(pk=request.pk).status, "pending")
        # Any active Admin may act on any request (peers).
        self.assertEqual(self.approve(request, actor=self.other_admin).request.reviewed_by_id, self.other_admin.pk)

    def test_requests_are_decided_once(self):
        approved = self.approve()
        with self.assertRaises(ResearchClientStateError):
            self.approve(approved.request)
        with self.assertRaises(ResearchClientStateError):
            reject_access_request(actor=self.admin, request_id=approved.request.pk, admin_note="too late")
        rejected = self.submit()
        reject_access_request(actor=self.admin, request_id=rejected.pk, admin_note="No")
        with self.assertRaises(ResearchClientStateError):
            self.approve(rejected)
        with self.assertRaises(ResearchClientStateError):
            reject_access_request(actor=self.admin, request_id=rejected.pk, admin_note="again")

    def test_rejection_requires_a_note(self):
        request = self.submit()
        for note in (None, "", "   ", 5):
            with self.subTest(note=note), self.assertRaises(ResearchClientValidationError):
                reject_access_request(actor=self.admin, request_id=request.pk, admin_note=note)
        self.assertEqual(ResearchAccessRequest.objects.get(pk=request.pk).status, "pending")

    # ---------- database backstops ----------
    def assert_db_rejects(self, sql, params=None):
        with self.assertRaises(IntegrityError), transaction.atomic(), connection.cursor() as cursor:
            cursor.execute(sql, params or [])

    def test_database_constraints_back_the_state_machine(self):
        pending = self.submit()
        self.assert_db_rejects("UPDATE research_access_requests SET status = 'approved' WHERE request_id = %s", [pending.pk])
        self.assert_db_rejects("UPDATE research_access_requests SET organization = '   ' WHERE request_id = %s", [pending.pk])
        self.assert_db_rejects("UPDATE research_access_requests SET requested_scopes = ARRAY['mpas:write'] WHERE request_id = %s", [pending.pk])
        issued = self.approve()
        self.assert_db_rejects("UPDATE research_access_requests SET granted_scopes = ARRAY['ordinances:read'] WHERE request_id = %s", [issued.request.pk])
        # Two live claims for one request.
        with self.assertRaises(IntegrityError), transaction.atomic():
            ResearchApiClaim.objects.create(
                claim_id=uuid.uuid4(), request=issued.request, claim_prefix="f" * 12, claim_hash="f" * 64,
                created_at=T0, expires_at=T0 + DAY,
            )
        self.assert_db_rejects("UPDATE research_api_claims SET invalidated_at = created_at - interval '1 hour' WHERE claim_id = %s", [issued.claim.pk])
        # expires_at must stay strictly after created_at.
        self.assert_db_rejects("UPDATE research_api_claims SET expires_at = created_at WHERE claim_id = %s", [issued.claim.pk])
        credential = claim_access_request(issued.secret)
        # Claimed claims are never invalidated; a second redeemed claim per request is impossible.
        self.assert_db_rejects("UPDATE research_api_claims SET invalidated_at = now() WHERE claim_id = %s", [issued.claim.pk])
        other_client = issue_research_client(actor=self.admin, name="x", organization="y", contact_email="z@example.invalid", purpose="p", scopes=["mpas:read"]).client
        with self.assertRaises(IntegrityError), transaction.atomic():
            ResearchApiClaim.objects.create(
                claim_id=uuid.uuid4(), request=issued.request, claim_prefix="e" * 12, claim_hash="e" * 64,
                created_at=T0, expires_at=T0 + DAY, claimed_at=T0, research_client=other_client,
            )
        self.assertEqual(ResearchApiClaim.objects.filter(research_client=credential.client).count(), 1)

    # ---------- one-time claim ----------
    def test_a_claim_secret_works_exactly_once(self):
        issued = self.approve()
        first = claim_access_request(issued.secret)
        self.assertIsNotNone(authenticate_research_token(first.token))
        error = self.assert_generic_failure(issued.secret)
        self.assertEqual(ResearchApiClient.objects.filter(created_by=self.admin).count(), 1)
        self.assertEqual(ResearchApiClaim.objects.get(pk=issued.claim.pk).research_client_id, first.client.pk)
        self.assertEqual(ResearchAccessRequest.objects.get(pk=issued.request.pk).status, "approved")
        self.assertEqual(str(error), GENERIC_CLAIM_FAILURE)

    def test_every_unredeemable_claim_fails_with_the_same_generic_error(self):
        issued = self.approve()
        real_prefix = issued.secret.split("_", 2)[1]
        tampered = issued.secret[:-1] + ("A" if issued.secret[-1] != "A" else "B")
        api_token = generate_research_token().plaintext
        messages = set()
        for candidate in (
            tampered, f"ppcc_{'f' * 12}_{issued.secret.split('_', 2)[2]}", f"ppcc_{real_prefix}_{'A' * 43}",
            "ppcc_garbage", "garbage", "", None, 12345, api_token, issued.secret.replace("ppcc_", "ppcr_", 1),
            issued.secret.upper(),
        ):
            with self.subTest(candidate=str(candidate)[:20]):
                messages.add(str(self.assert_generic_failure(candidate)))
        self.assertEqual(messages, {GENERIC_CLAIM_FAILURE})
        self.assertEqual(ResearchApiClient.objects.count(), 0, "failed attempts create nothing")
        self.assertIsNone(ResearchApiClaim.objects.get(pk=issued.claim.pk).claimed_at)
        # The real secret still works after the failures.
        self.assertIsNotNone(claim_access_request(issued.secret))

    # ---------- expiry ----------
    def test_claim_expiry_boundary_is_strict(self):
        for offset, should_work in ((DAY - timedelta(seconds=1), True), (DAY, False), (DAY + timedelta(seconds=1), False), (3 * DAY, False)):
            with self.subTest(offset=str(offset)):
                issued = self.approve(self.submit(), now=T0, claim_lifetime_days=1)
                self.assertEqual(issued.claim.expires_at, T0 + DAY)
                if should_work:
                    self.assertIsNotNone(claim_access_request(issued.secret, now=T0 + offset))
                else:
                    self.assert_generic_failure(issued.secret, now=T0 + offset)
                    self.assertEqual(ResearchApiClient.objects.filter(created_at=T0 + offset).count(), 0)
        # A longer window really is longer.
        wide = self.approve(self.submit(), now=T0, claim_lifetime_days=7)
        self.assertIsNotNone(claim_access_request(wide.secret, now=T0 + 6 * DAY))

    # ---------- re-issue / invalidation ----------
    def test_reissue_invalidates_the_old_claim_immediately_without_touching_expiry(self):
        first = self.approve(now=T0)
        original_expiry = first.claim.expires_at
        second = create_claim(actor=self.admin, request_id=first.request.pk, now=T0 + timedelta(minutes=5))
        old = ResearchApiClaim.objects.get(pk=first.claim.pk)
        self.assertEqual(old.invalidated_at, T0 + timedelta(minutes=5))
        self.assertEqual(old.expires_at, original_expiry, "expires_at is never modified")
        self.assert_generic_failure(first.secret, now=T0 + timedelta(minutes=6))
        self.assertEqual(self.live_claims(first.request).count(), 1)
        self.assertIsNotNone(claim_access_request(second.secret, now=T0 + timedelta(minutes=6)))
        audit = AuditLog.objects.get(action="research_claim_issued", entity_id=first.request.pk)
        self.assertEqual(audit.metadata["invalidated_claim_ids"], [str(first.claim.pk)])

    def test_immediate_reissue_with_the_same_now_is_valid(self):
        first = self.approve(now=T0)
        second = create_claim(actor=self.admin, request_id=first.request.pk, now=T0)  # same instant
        old = ResearchApiClaim.objects.get(pk=first.claim.pk)
        self.assertEqual(old.invalidated_at, old.created_at)
        self.assertLess(second.claim.created_at, second.claim.expires_at)
        self.assert_generic_failure(first.secret, now=T0)
        self.assertIsNotNone(claim_access_request(second.secret, now=T0))

    def test_reissue_after_the_old_claim_time_expired_leaves_one_live_claim(self):
        first = self.approve(now=T0)  # 1-day window
        second = create_claim(actor=self.admin, request_id=first.request.pk, now=T0 + 2 * DAY)
        self.assertEqual(ResearchApiClaim.objects.get(pk=first.claim.pk).invalidated_at, T0 + 2 * DAY)
        self.assertEqual(self.live_claims(first.request).count(), 1)
        self.assertEqual(second.claim.expires_at, T0 + 3 * DAY)
        self.assertIsNotNone(claim_access_request(second.secret, now=T0 + 2 * DAY + timedelta(hours=1)))

    def test_repeated_reissue_invalidates_each_predecessor(self):
        first = self.approve(now=T0)
        secrets_ = [first.secret]
        for step in range(1, 4):
            secrets_.append(create_claim(actor=self.admin, request_id=first.request.pk, now=T0 + timedelta(minutes=step)).secret)
        self.assertEqual(ResearchApiClaim.objects.filter(request_id=first.request.pk).count(), 4)
        self.assertEqual(ResearchApiClaim.objects.filter(request_id=first.request.pk, invalidated_at__isnull=False).count(), 3)
        self.assertEqual(self.live_claims(first.request).count(), 1)
        for old in secrets_[:-1]:
            self.assert_generic_failure(old, now=T0 + timedelta(minutes=10))
        self.assertIsNotNone(claim_access_request(secrets_[-1], now=T0 + timedelta(minutes=10)))

    def test_reissue_tolerates_clock_skew_without_breaking_the_constraint(self):
        first = self.approve(now=T0)
        create_claim(actor=self.admin, request_id=first.request.pk, now=T0 - timedelta(hours=1))  # earlier than created_at
        old = ResearchApiClaim.objects.get(pk=first.claim.pk)
        self.assertEqual(old.invalidated_at, old.created_at)
        self.assert_generic_failure(first.secret, now=T0)

    def test_reissue_is_refused_once_claimed_or_when_not_approved(self):
        issued = self.approve()
        claim_access_request(issued.secret)
        with self.assertRaises(ResearchClientStateError):
            create_claim(actor=self.admin, request_id=issued.request.pk)
        self.assertIsNone(ResearchApiClaim.objects.get(pk=issued.claim.pk).invalidated_at, "a claimed claim is never invalidated")
        with self.assertRaises(ResearchClientStateError):
            create_claim(actor=self.admin, request_id=self.submit().pk)
        self.assertIsNone(create_claim(actor=self.admin, request_id=uuid.uuid4()))

    # ---------- token lifetime starts at the claim ----------
    def test_token_lifetime_starts_at_claim_not_approval(self):
        issued = self.approve(now=T0, claim_lifetime_days=3, token_lifetime_days=7)
        self.assertEqual(ResearchApiClient.objects.count(), 0)
        claim_time = T0 + 2 * DAY
        credential = claim_access_request(issued.secret, now=claim_time)
        client = ResearchApiClient.objects.get(pk=credential.client.pk)
        self.assertEqual(client.created_at, claim_time)
        self.assertEqual(client.expires_at, claim_time + 7 * DAY)
        self.assertNotEqual(client.expires_at, T0 + 7 * DAY)
        self.assertEqual(ResearchApiAccessLogCount.value(), 0)
        self.assertEqual(client.created_by_id, self.admin.pk)
        for token_days in TOKEN_LIFETIME_DAYS_OPTIONS:
            request = self.approve(self.submit(), now=T0, token_lifetime_days=token_days)
            claimed = claim_access_request(request.secret, now=T0 + timedelta(hours=5))
            self.assertEqual(claimed.client.expires_at, T0 + timedelta(hours=5) + token_days * DAY)

    # ---------- existing Research API behaviour is unchanged ----------
    def test_claimed_token_works_with_existing_research_auth_scopes_and_endpoints(self):
        issued = self.approve(granted_scopes=["mpas:read"])
        credential = claim_access_request(issued.secret)
        principal = authenticate_research_token(credential.token)
        self.assertIsNotNone(principal)
        self.assertEqual(principal.scopes, frozenset({"mpas:read"}))
        headers = {"HTTP_AUTHORIZATION": f"Bearer {credential.token}"}
        self.assertEqual(self.api.get("/api/v1/research/mpas/", **headers).status_code, 200)
        self.assertEqual(self.api.get("/api/v1/research/mpas.geojson", **headers).status_code, 403, "spatial:read was not granted")
        # The claim secret is not an API credential.
        self.assertEqual(self.api.get("/api/v1/research/mpas/", HTTP_AUTHORIZATION=f"Bearer {issued.secret}").status_code, 401)

    def test_admin_revoke_and_rotate_still_work_on_claimed_clients(self):
        credential = claim_access_request(self.approve().secret)
        rotated = rotate_research_client(actor=self.admin, client_id=credential.client.pk)
        self.assertIsNone(authenticate_research_token(credential.token))
        self.assertIsNotNone(authenticate_research_token(rotated.token))
        self.assertEqual(rotated.client.expires_at, credential.client.expires_at)
        revoke_research_client(actor=self.other_admin, client_id=rotated.client.pk, reason="Study finished")
        self.assertIsNone(authenticate_research_token(rotated.token))
        # Direct Admin issuance (Phase 1/2) is untouched by the request flow.
        direct = issue_research_client(actor=self.admin, name="Direct", organization="Org", contact_email="d@example.invalid", purpose="p", scopes=["mpas:read"])
        self.assertIsNotNone(authenticate_research_token(direct.token))

    # ---------- no plaintext / separation ----------
    def test_no_plaintext_secret_is_stored_logged_or_audited(self):
        captured = []
        original = logging.Logger.handle

        def capture(logger, record):
            captured.append(record.getMessage())
            return original(logger, record)

        with patch.object(logging.Logger, "handle", capture):
            request = self.submit()
            issued = self.approve(request)
            self.assert_generic_failure(issued.secret[:-1] + ("A" if issued.secret[-1] != "A" else "B"))
            credential = claim_access_request(issued.secret)
            self.assert_generic_failure(issued.secret)
        claim_secret_part = issued.secret.split("_", 2)[2]
        token_secret_part = credential.token.split("_", 2)[2]
        claim = ResearchApiClaim.objects.get(pk=issued.claim.pk)
        client = ResearchApiClient.objects.get(pk=credential.client.pk)
        self.assertRegex(claim.claim_hash, r"^[0-9a-f]{64}$")
        self.assertEqual(claim.claim_hash, digest_claim_secret(issued.secret))
        self.assertNotEqual(claim.claim_hash, client.token_hash)
        rows = "".join([
            row_json("research_access_requests", "request_id", request.pk),
            row_json("research_api_claims", "claim_id", claim.pk),
            row_json("research_api_clients", "research_client_id", client.pk),
        ])
        audits = "".join(f"{a.details}{a.target_label}{a.metadata}" for a in AuditLog.objects.filter(module="Research API Access"))
        everything = rows + audits + "\n".join(captured)
        for needle in (issued.secret, claim_secret_part, credential.token, token_secret_part, claim.claim_hash, client.token_hash, "maria@example.invalid"):
            if needle in (claim.claim_hash, client.token_hash):
                self.assertNotIn(needle, audits + "\n".join(captured), needle)
            elif needle == "maria@example.invalid":
                self.assertNotIn(needle, audits + "\n".join(captured), "requester email must not reach audit/logs")
            else:
                self.assertNotIn(needle, everything, needle)
        self.assertIsNone(re.search(r"ppc[cr]_[0-9a-f]{12}_[A-Za-z0-9_-]{20,}", everything))

    def test_audit_events_have_correct_actors_and_safe_metadata(self):
        request = self.submit()
        approved = self.approve(request)
        credential = claim_access_request(approved.secret)
        rejected_request = self.submit(requester_email="other@example.invalid")
        reject_access_request(actor=self.admin, request_id=rejected_request.pk, admin_note="No")
        create_claim_request = self.submit(requester_email="third@example.invalid")
        reissued = self.approve(create_claim_request)
        create_claim(actor=self.other_admin, request_id=create_claim_request.pk)
        expected = {
            "research_access_request_submitted": None,
            "research_access_request_approved": self.admin.pk,
            "research_access_request_rejected": self.admin.pk,
            "research_claim_issued": self.other_admin.pk,
            "research_access_claimed": None,
        }
        for action, actor_id in expected.items():
            events = AuditLog.objects.filter(action=action)
            self.assertTrue(events.exists(), action)
            for event in events:
                self.assertEqual(event.actor_user_id, actor_id, action)
                self.assertEqual(event.module, "Research API Access")
                self.assertEqual(event.status, "Success")
        claimed = AuditLog.objects.get(action="research_access_claimed")
        self.assertEqual(claimed.metadata["client_id"], str(credential.client.pk))
        self.assertEqual(claimed.metadata["token_prefix"], credential.client.token_prefix)
        self.assertEqual(claimed.metadata["scopes"], ["mpas:read", "spatial:read"])
        approved_event = AuditLog.objects.get(action="research_access_request_approved", entity_id=request.pk)
        self.assertEqual(approved_event.metadata["granted_scopes"], ["mpas:read", "spatial:read"])
        self.assertEqual((approved_event.metadata["claim_lifetime_days"], approved_event.metadata["token_lifetime_days"]), (1, 3))
        self.assertNotIn("claim_hash", str(approved_event.metadata))
        self.assertIsNotNone(reissued)


class ResearchApiAccessLogCount:
    """Small helper: claiming must not itself write Research API access-log rows."""

    @staticmethod
    def value():
        from apps.domain.models import ResearchApiAccessLog

        return ResearchApiAccessLog.objects.count()


@DATABASE_TESTS
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class AccessRequestConcurrencyTests(TransactionTestCase):
    """Committed data + real threads: row locks and the unique indexes decide the winner."""

    def setUp(self):
        cache.clear()
        self.created_users = []
        self.extra_request_ids = []
        self.admin = self._user("admin", "conc-admin")
        request = create_access_request(
            requester_name="Concurrent Researcher", requester_email="conc@example.invalid",
            purpose="Concurrency test", requested_scopes=["mpas:read"],
        )
        self.request_id = request.pk
        self.issued = approve_access_request(
            actor=self.admin, request_id=request.pk, granted_scopes=["mpas:read"],
            claim_lifetime_days=7, token_lifetime_days=30,
        )

    def _user(self, role_code, label):
        user = make_user(role_code, label)
        self.created_users.append(user.pk)
        return user

    def tearDown(self):
        close_old_connections()
        request_ids = [self.request_id, *self.extra_request_ids]
        with transaction.atomic():
            ResearchApiClaim.objects.filter(request_id__in=request_ids).delete()
            AuditLog.objects.filter(module="Research API Access").delete()
            ResearchApiClient.objects.filter(created_by_id__in=self.created_users).delete()
            # Migration 016 rows (all ON DELETE RESTRICT): grant side, then request side.
            grants = ResearchAccessGrant.objects.filter(
                Q(request_id__in=request_ids) | Q(created_by_id__in=self.created_users)
            )
            ResearchAccessGrantItemTarget.objects.filter(grant_item__grant__in=grants).delete()
            ResearchAccessGrantItem.objects.filter(grant__in=grants).delete()
            grants.delete()
            ResearchAccessRequestItemTarget.objects.filter(request_item__request_id__in=request_ids).delete()
            ResearchAccessRequestItem.objects.filter(request_id__in=request_ids).delete()
            ResearchAccessRequest.objects.filter(pk__in=request_ids).delete()
            User.objects.filter(pk__in=self.created_users).delete()

    def _race(self, *callables):
        barrier = Barrier(len(callables))

        def run(function):
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                return function()
            except Exception as error:  # noqa: BLE001 - outcomes are asserted below
                return error
            finally:
                # Close this worker thread's own connection so the test database can be dropped.
                connection.close()

        with ThreadPoolExecutor(max_workers=len(callables)) as executor:
            return list(executor.map(run, callables))

    def test_two_simultaneous_redemptions_produce_exactly_one_credential(self):
        results = self._race(*[lambda: claim_access_request(self.issued.secret)] * 4)
        winners = [r for r in results if not isinstance(r, Exception)]
        losers = [r for r in results if isinstance(r, Exception)]
        self.assertEqual(len(winners), 1, results)
        self.assertTrue(all(isinstance(e, ClaimInvalid) and str(e) == GENERIC_CLAIM_FAILURE for e in losers), losers)
        self.assertEqual(ResearchApiClient.objects.filter(created_by=self.admin).count(), 1)
        claim = ResearchApiClaim.objects.get(pk=self.issued.claim.pk)
        self.assertEqual(claim.research_client_id, winners[0].client.pk)
        self.assertIsNone(claim.invalidated_at)

    def _fresh_approved_request(self):
        request = create_access_request(
            requester_name="Race Researcher", requester_email="race@example.invalid",
            purpose="Race test", requested_scopes=["mpas:read"],
        )
        self.extra_request_ids.append(request.pk)
        return approve_access_request(
            actor=self.admin, request_id=request.pk, granted_scopes=["mpas:read"],
            claim_lifetime_days=7, token_lifetime_days=30,
        )

    def test_reissue_racing_a_redemption_has_exactly_one_outcome(self):
        # Repeated rounds: lock-ordering bugs (e.g. deadlocks) are timing dependent.
        outcomes = {"claimed": 0, "reissued": 0}
        for _ in range(12):
            issued = self._fresh_approved_request()
            request_id = issued.request.pk
            results = self._race(
                lambda: claim_access_request(issued.secret),
                lambda: create_claim(actor=self.admin, request_id=request_id),
            )
            claim_result, reissue_result = results
            claimed = not isinstance(claim_result, Exception)
            reissued = not isinstance(reissue_result, Exception)
            self.assertNotEqual(claimed, reissued, results)  # exactly one wins, nothing deadlocks
            live = ResearchApiClaim.objects.filter(request_id=request_id, claimed_at__isnull=True, invalidated_at__isnull=True)
            if claimed:
                outcomes["claimed"] += 1
                self.assertIsInstance(reissue_result, ResearchClientStateError)
                self.assertEqual(ResearchApiClaim.objects.filter(request_id=request_id, claimed_at__isnull=False).count(), 1)
                self.assertEqual(live.count(), 0)
            else:
                outcomes["reissued"] += 1
                self.assertIsInstance(claim_result, ClaimInvalid)
                self.assertEqual(live.count(), 1)
                self.assertIsNotNone(claim_access_request(reissue_result.secret))
        self.assertEqual(sum(outcomes.values()), 12, outcomes)
