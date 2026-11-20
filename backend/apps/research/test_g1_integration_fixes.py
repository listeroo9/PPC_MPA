"""Phase 2C-G1 integration fixes: Admin credential lists show revoked datasets, Admin grant detail
shows record availability, the researcher status page reports effective access, and browsers may
read Retry-After. Isolated `test_` DB only (builds on the Phase 2C-D workflow fixtures)."""

from datetime import timedelta

from django.conf import settings
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.domain.models import Mpa, ResearchAccessGrant, ResearchApiClient

from .test_request_workflow import CLIENTS, WorkflowFixtures


class AdminRevokedScopesTests(WorkflowFixtures):
    def issue(self, items):
        response = self.admin_api.post(CLIENTS, {
            "name": "Lab", "organization": "Uni", "contact_email": "lab@example.invalid", "purpose": "study", "items": items,
        }, format="json")
        self.assertEqual(response.status_code, 201, response.content)
        return response.json()

    def revoke_item(self, issued, scope):
        grant = issued["client"]["grant"]
        item = next(entry for entry in grant["items"] if entry["scope"] == scope)
        response = self.admin_api.post(f"/api/v1/admin/research-grants/{grant['id']}/items/{item['id']}/revoke/", {"reason": "Ended"}, format="json")
        self.assertEqual(response.status_code, 200, response.content)

    def test_list_and_detail_report_revoked_scopes_with_one_extra_query(self):
        issued = self.issue([{"scope": "mpas:read", "target_mode": "all"}, {"scope": "spatial:read", "target_mode": "all"}])
        self.assertEqual(issued["client"]["revoked_scopes"], [])
        self.revoke_item(issued, "spatial:read")
        row = next(entry for entry in self.admin_api.get(CLIENTS).json()["results"] if entry["id"] == issued["client"]["id"])
        self.assertEqual(row["revoked_scopes"], ["spatial:read"])
        self.assertEqual(sorted(row["scopes"]), ["mpas:read", "spatial:read"], "the issued scope history is kept")
        self.assertEqual(self.admin_api.get(f"{CLIENTS}{issued['client']['id']}/").json()["revoked_scopes"], ["spatial:read"])

        # A whole-grant revocation marks every issued dataset revoked.
        other = self.issue([{"scope": "ecosystems:read", "target_mode": "all"}])
        ResearchAccessGrant.objects.filter(pk=other["client"]["grant"]["id"]).update(revoked_at=timezone.now(), revoked_by=self.admin, revocation_reason="x")
        rows = {entry["id"]: entry for entry in self.admin_api.get(CLIENTS).json()["results"]}
        self.assertEqual(rows[other["client"]["id"]]["revoked_scopes"], ["ecosystems:read"])

        # Bulk: the list cost does not grow with the number of credentials on the page.
        def queries():
            with CaptureQueriesContext(connection) as captured:
                self.assertEqual(self.admin_api.get(CLIENTS).status_code, 200)
            return len(captured)

        before = queries()
        for _ in range(3):
            self.issue([{"scope": "mpas:read", "target_mode": "all"}])
        self.assertEqual(queries(), before)

    def test_revoked_scopes_are_admin_only(self):
        self.assertEqual(self.staff_api.get(CLIENTS).status_code, 403)
        self.assertIn(self.anon.get(CLIENTS).status_code, (401, 403))


class AdminGrantAvailabilityTests(WorkflowFixtures):
    issue = AdminRevokedScopesTests.issue

    def test_admin_detail_marks_unavailable_granted_records_without_changing_access(self):
        issued = self.issue([{"scope": "mpas:read", "target_mode": "selected", "target_ids": [self.mid("A"), self.mid("B")]}])
        Mpa.objects.filter(pk=self.mpas["B"].pk).update(status="archived", archived_at=timezone.now(), archived_by=self.admin, archive_reason="Merged")   # B no longer research-eligible for MPA records
        detail = self.admin_api.get(f"{CLIENTS}{issued['client']['id']}/").json()
        targets = {target["id"]: target for target in detail["grant"]["items"][0]["targets"]}
        self.assertEqual(targets[self.mid("A")]["currently_available"], True)
        self.assertEqual(targets[self.mid("B")]["currently_available"], False)
        self.assertEqual(set(targets[self.mid("B")]), {"id", "label", "origin", "currently_available"}, "no reason is given")
        # The grant row is unchanged and the data API still applies its own eligibility.
        self.assertEqual(self.mpa_ids_in("mpas:read", self.get("/api/v1/research/mpas/", issued["credential"])), {self.mid("A")})


class StatusEffectiveAccessTests(WorkflowFixtures):
    def lookup(self, body):
        return self.public_post("requests/status/", {"reference": body["reference"], "status_code": body["status_code"]}).json()

    def test_status_reports_effective_access_through_the_lifecycle(self):
        request, body = self.submitted([{"scope": "mpas:read", "target_mode": "all"}, {"scope": "spatial:read", "target_mode": "all"}])
        self.assertEqual(self.lookup(body)["access"], "none")
        ids = self.item_ids(request)
        self.approve(request, [{"request_item_id": ids["mpas:read"], "decision": "approved"},
                               {"request_item_id": ids["spatial:read"], "decision": "approved"}])
        self.assertEqual(self.lookup(body)["access"], "ready_to_claim")
        redeemed = self.public_post("claims/redeem/", {"claim": self.claim_secret()})
        self.assertEqual(redeemed.status_code, 200, redeemed.content)
        self.assertEqual(self.lookup(body)["access"], "active")

        # One dataset revoked: still active. Both revoked: ended, though the request stays "approved".
        grant = ResearchAccessGrant.objects.get(request=request)
        items = {item.scope: item for item in grant.items.all()}
        url = f"/api/v1/admin/research-grants/{grant.pk}/items/{{}}/revoke/"
        self.admin_api.post(url.format(items["spatial:read"].pk), {"reason": "x"}, format="json")
        self.assertEqual(self.lookup(body)["access"], "active")
        self.admin_api.post(url.format(items["mpas:read"].pk), {"reason": "x"}, format="json")
        ended = self.lookup(body)
        self.assertEqual((ended["status"], ended["access"]), ("approved", "ended"))
        self.assertIn("no longer available", ended["next_step"])

    def test_expired_or_revoked_credentials_end_access_and_matches_wait_for_confirmation(self):
        request, body = self.submitted([{"scope": "mpas:read", "target_mode": "all"}])
        self.approve(request, [{"request_item_id": self.item_ids(request)["mpas:read"], "decision": "approved"}])
        self.public_post("claims/redeem/", {"claim": self.claim_secret()})
        ResearchApiClient.objects.filter(grant__request=request).update(created_at=timezone.now() - timedelta(days=2), expires_at=timezone.now() - timedelta(days=1))
        self.assertEqual(self.lookup(body)["access"], "ended")
        ResearchApiClient.objects.filter(grant__request=request).update(expires_at=timezone.now() + timedelta(days=1), status="revoked",
                                                                         revoked_at=timezone.now(), revoked_by=self.admin, revocation_reason="x")
        self.assertEqual(self.lookup(body)["access"], "ended")

        matched, matched_body = self.submitted([{"scope": "ordinances:read", "target_mode": "assisted", "description": "Reserve B ordinance"}])
        self.approve(matched, [{"request_item_id": self.item_ids(matched)["ordinances:read"], "decision": "approved",
                                "matched_target_ids": [self.oid("Y")], "resolution_note": "Linked to B"}])
        self.assertEqual(self.lookup(matched_body)["access"], "awaiting_confirmation")
        self.public_post("claims/decline/", {"claim": self.claim_secret()})
        self.assertEqual(self.lookup(matched_body)["access"], "ended")


class RetryAfterExposureTests(WorkflowFixtures):
    def test_cors_exposes_retry_after_only_and_origins_are_unchanged(self):
        self.assertEqual(list(settings.CORS_EXPOSE_HEADERS), ["Retry-After"])
        self.assertFalse(settings.CORS_ALLOW_ALL_ORIGINS)
        self.assertFalse(settings.CORS_ALLOW_CREDENTIALS)
        origin = settings.CORS_ALLOWED_ORIGINS[0]
        response = self.anon.post("/api/v1/public/research-access/requests/status/", {}, format="json", HTTP_ORIGIN=origin)
        self.assertEqual(response["Access-Control-Allow-Origin"], origin)
        self.assertEqual(response["Access-Control-Expose-Headers"], "Retry-After")
        stranger = self.anon.post("/api/v1/public/research-access/requests/status/", {}, format="json", HTTP_ORIGIN="https://evil.example")
        self.assertNotIn("Access-Control-Allow-Origin", stranger)
