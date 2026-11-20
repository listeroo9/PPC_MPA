"""Phase 2C-D: concurrent approval and accept/decline races (committed data, real threads).

Row locks on the request (approve / redeem / decline all lock request -> claim -> grant)
and the SQL constraints decide the winner; exactly one outcome may survive.
"""

import uuid
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from django.core.cache import cache
from django.db import close_old_connections, connection, transaction
from django.db.models import Q
from django.test import TransactionTestCase, override_settings
from django.utils import timezone

from apps.domain.models import (
    AuditLog,
    Ordinance,
    ResearchAccessGrant,
    ResearchAccessGrantItem,
    ResearchAccessGrantItemTarget,
    ResearchAccessRequest,
    ResearchAccessRequestItem,
    ResearchAccessRequestItemTarget,
    ResearchApiClaim,
    ResearchApiClient,
    User,
)

from .access_requests import (
    ClaimInvalid,
    approve_access_request,
    claim_access_request,
    create_access_request,
    decline_claim,
)
from .services import ResearchClientStateError
from .test_access_requests import DATABASE_TESTS, make_user

HMAC_KEY = "research-request-concurrency-tests-hmac-key"


@DATABASE_TESTS
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class RequestWorkflowConcurrencyTests(TransactionTestCase):
    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        self.admins = [make_user("admin", f"race-{n}-{uuid.uuid4().hex[:6]}") for n in range(2)]
        now = timezone.now()
        self.ordinance = Ordinance.objects.create(
            ordinance_id=uuid.uuid4(), ordinance_number=f"RACE-{uuid.uuid4().hex[:4]}", title="Race ordinance",
            issuing_body="Council", legal_status="active", lifecycle_status="active", is_active=True,
            created_by=self.admins[0], created_at=now, updated_at=now,
        )
        self.request_ids = []

    def tearDown(self):
        close_old_connections()
        users = [admin.pk for admin in self.admins]
        with transaction.atomic():
            ResearchApiClaim.objects.filter(request_id__in=self.request_ids).delete()
            AuditLog.objects.filter(module="Research API Access").delete()
            ResearchApiClient.objects.filter(created_by_id__in=users).delete()
            grants = ResearchAccessGrant.objects.filter(Q(request_id__in=self.request_ids) | Q(created_by_id__in=users))
            ResearchAccessGrantItemTarget.objects.filter(grant_item__grant__in=grants).delete()
            ResearchAccessGrantItem.objects.filter(grant__in=grants).delete()
            grants.delete()
            ResearchAccessRequestItemTarget.objects.filter(request_item__request_id__in=self.request_ids).delete()
            ResearchAccessRequestItem.objects.filter(request_id__in=self.request_ids).delete()
            ResearchAccessRequest.objects.filter(pk__in=self.request_ids).delete()
            Ordinance.objects.filter(pk=self.ordinance.pk).delete()
            User.objects.filter(pk__in=users).delete()

    def _request(self, items):
        request = create_access_request(
            requester_name="Race", requester_email="race@example.invalid", purpose="race", items=items,
        )
        self.request_ids.append(request.pk)
        return request

    def _race(self, *callables):
        barrier = Barrier(len(callables))

        def run(function):
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                return function()
            except Exception as error:  # noqa: BLE001 - outcomes asserted below
                return error
            finally:
                connection.close()

        with ThreadPoolExecutor(max_workers=len(callables)) as executor:
            return list(executor.map(run, callables))

    def _decisions(self, request):
        item = ResearchAccessRequestItem.objects.get(request_id=request.pk)
        return [{
            "request_item_id": str(item.request_item_id), "decision": "approved",
            "matched_target_ids": [str(self.ordinance.ordinance_id)], "resolution_note": "Matched by number",
        }]

    def test_two_admins_approving_at_once_produce_one_grant_and_one_claim(self):
        request = self._request([{"scope": "ordinances:read", "target_mode": "assisted", "description": "Ordinance RACE"}])
        items = self._decisions(request)
        results = self._race(*[
            (lambda admin=admin: approve_access_request(actor=admin, request_id=request.pk, items=items))
            for admin in self.admins
        ])
        winners = [r for r in results if not isinstance(r, Exception)]
        losers = [r for r in results if isinstance(r, Exception)]
        self.assertEqual(len(winners), 1, results)
        self.assertTrue(all(isinstance(e, ResearchClientStateError) for e in losers), losers)
        self.assertEqual(ResearchAccessGrant.objects.filter(request_id=request.pk).count(), 1)
        self.assertEqual(ResearchApiClaim.objects.filter(request_id=request.pk).count(), 1)
        self.assertEqual(ResearchAccessRequestItemTarget.objects.filter(request_item__request_id=request.pk).count(), 1)

    def test_accepting_and_declining_at_once_never_yields_both(self):
        for _ in range(3):
            request = self._request([{"scope": "ordinances:read", "target_mode": "assisted", "description": "Ordinance RACE"}])
            issued = approve_access_request(actor=self.admins[0], request_id=request.pk, items=self._decisions(request))
            results = self._race(
                lambda: claim_access_request(issued.secret, accept_matched_targets=True),
                lambda: decline_claim(issued.secret),
            )
            grant = ResearchAccessGrant.objects.get(request_id=request.pk)
            credentials = ResearchApiClient.objects.filter(grant=grant).count()
            if grant.researcher_confirmation == "declined":
                self.assertEqual(credentials, 0, results)
                self.assertIsNotNone(grant.revoked_at)
                self.assertIsInstance(results[0], ClaimInvalid)
            else:
                self.assertEqual((grant.researcher_confirmation, credentials), ("accepted", 1), results)
                self.assertIsNone(grant.revoked_at)
                self.assertIsInstance(results[1], ClaimInvalid)
