"""Phase 2B B6: the real Staff-to-Admin flow over HTTP, using the payloads the Staff UI builds.

The proposal payloads come from ``src/app/test-fixtures/phase2bProposalPayloads.json``, which the frontend
contract test (``src/app/lib/proposalContract.test.ts``) generates with the real UI payload builders. Staff
submit every proposal type through ``POST /approvals/``, track them, and are refused direct writes; an Admin
approves or rejects them through the decision endpoints, and the official records change only then.
"""

import json
import os
import unittest
import uuid
from pathlib import Path

from django.conf import settings
from django.core.cache import cache
from django.db import connection, transaction
from django.test import TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import (
    AuditLog,
    EcosystemRecord,
    Mpa,
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    Ordinance,
    OrdinanceMpa,
    OrdinanceRule,
    Role,
    User,
)

FIXTURE = Path(settings.BASE_DIR).parent / "src" / "app" / "test-fixtures" / "phase2bProposalPayloads.json"


def _substitute(value, replacements):
    if isinstance(value, str):
        for key, replacement in replacements.items():
            value = value.replace(key, replacement)
        return value
    if isinstance(value, list):
        return [_substitute(item, replacements) for item in value]
    if isinstance(value, dict):
        return {key: _substitute(item, replacements) for key, item in value.items()}
    return value


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class StaffToAdminProposalFlowTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        cache.clear()
        now = timezone.now()
        self.admin_id, self.staff_id, self.other_staff_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        self.mpa_id, self.second_mpa_id = uuid.uuid4(), uuid.uuid4()
        self.parent_id = uuid.uuid4()
        self.ordinance_id, self.doc_id = uuid.uuid4(), uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'Flow Admin', 'active'), (%s, %s, %s, 'Flow Staff', 'active'), "
                "(%s, %s, %s, 'Flow Other Staff', 'active')",
                [
                    self.admin_id, Role.objects.get(role_code="admin").role_id, f"{self.admin_id}@example.invalid",
                    self.staff_id, Role.objects.get(role_code="staff").role_id, f"{self.staff_id}@example.invalid",
                    self.other_staff_id, Role.objects.get(role_code="staff").role_id, f"{self.other_staff_id}@example.invalid",
                ],
            )
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, status, declared_area_ha, location_description) VALUES "
                "(%s, 'B6 Flow MPA', 'marine sanctuary', 'active', 10.2500, 'Old cove'), "
                "(%s, 'B6 Second MPA', 'marine reserve', 'active', NULL, NULL)",
                [self.mpa_id, self.second_mpa_id],
            )
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, name, component_type, status, display_order) "
                "VALUES (%s, %s, 'B6 Parent Reserve', 'reserve', 'active', 0)",
                [self.parent_id, self.mpa_id],
            )
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions (boundary_version_id, spatial_component_id, geometry, status, "
                "verification_status, verified_by, verified_at, created_at, updated_at) VALUES "
                "(%s, %s, ST_GeomFromText('MULTIPOLYGON(((121 9, 122 9, 122 10, 121 10, 121 9)))', 4326), 'current', 'verified', %s, %s, %s, %s)",
                [uuid.uuid4(), self.parent_id, self.admin_id, now, now, now],
            )
            cursor.execute(
                "INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body, legal_status) "
                "VALUES (%s, 'B6-100', 'B6 Flow Ordinance', 'City Council', 'active')",
                [self.ordinance_id],
            )
            cursor.execute(
                "INSERT INTO ordinance_mpas (ordinance_id, mpa_id, relationship_scope, is_primary) VALUES (%s, %s, 'primary', true)",
                [self.ordinance_id, self.mpa_id],
            )
            cursor.execute(
                "INSERT INTO ordinance_rules (rule_id, ordinance_id, rule_type, rule_label, description, verification_status, created_at, updated_at) "
                "VALUES (%s, %s, 'permitted', 'Snorkeling', 'Allowed in daylight.', 'unreviewed', %s, %s)",
                [uuid.uuid4(), self.ordinance_id, now, now],
            )
            cursor.execute(
                "INSERT INTO source_documents (source_document_id, ordinance_id, file_name, storage_key, verification_status) "
                "VALUES (%s, %s, 'b6-100.pdf', 'private/b6-100.pdf', 'verified')",
                [self.doc_id, self.ordinance_id],
            )
        self.rule_id = OrdinanceRule.objects.get(ordinance_id=self.ordinance_id).rule_id
        self.staff = APIClient()
        self.staff.force_authenticate(User.objects.get(pk=self.staff_id))
        self.other_staff = APIClient()
        self.other_staff.force_authenticate(User.objects.get(pk=self.other_staff_id))
        self.admin = APIClient()
        self.admin.force_authenticate(User.objects.get(pk=self.admin_id))
        self.payloads = _substitute(
            json.loads(FIXTURE.read_text(encoding="utf-8")),
            {
                "{{PARENT_ID}}": str(self.parent_id),
                "{{SECOND_MPA_ID}}": str(self.second_mpa_id),
                "{{DOC_ID}}": str(self.doc_id),
                "{{RULE_ID}}": str(self.rule_id),
            },
        )

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)
        cache.clear()

    def _submit(self, request_type, action, payload, **targets):
        response = self.staff.post(
            "/api/v1/approvals/",
            {"request_type": request_type, "action": action, "proposed_payload": payload, "reason": "Field update.", **targets},
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.data["status"], "pending")
        return response.data["approval_request_id"]

    def _approve(self, request_id):
        response = self.admin.post(f"/api/v1/approvals/{request_id}/approve/", {}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        return response.data

    def test_every_ui_built_proposal_round_trips_from_staff_to_admin(self):
        ordinances_before = Ordinance.objects.count()
        mpas_before = Mpa.objects.count()
        requests = {
            "mpa_create": self._submit("mpa", "create", self.payloads["mpaCreate"]),
            "mpa_update": self._submit("mpa", "update", self.payloads["mpaUpdate"], target_mpa_id=str(self.mpa_id)),
            "component_create": self._submit("mpa_component", "create", self.payloads["componentCreate"], target_mpa_id=str(self.mpa_id)),
            "component_update": self._submit(
                "mpa_component", "update", self.payloads["componentUpdate"],
                target_spatial_component_id=str(self.parent_id), target_mpa_id=str(self.mpa_id),
            ),
            "ordinance_create": self._submit("ordinance", "create", self.payloads["ordinanceCreate"]),
            "ordinance_update": self._submit("ordinance", "update", self.payloads["ordinanceCorrection"], target_ordinance_id=str(self.ordinance_id)),
        }
        # Pending proposals change nothing official.
        self.assertEqual(Ordinance.objects.count(), ordinances_before)
        self.assertEqual(Mpa.objects.count(), mpas_before)
        self.assertEqual(str(Mpa.objects.get(pk=self.mpa_id).declared_area_ha), "10.2500")

        # Staff track only their own requests, with meaningful labels.
        tracked = self.staff.get("/api/v1/approvals/?status=pending").data["results"]
        self.assertEqual({row["approval_request_id"] for row in tracked}, set(requests.values()))
        labels = {row["approval_request_id"]: row["proposal_label"] for row in tracked}
        self.assertEqual(labels[requests["mpa_create"]], "B6 Flow New Sanctuary (new MPA)")
        self.assertEqual(labels[requests["ordinance_create"]], "Ordinance B6-200 (new)")
        self.assertEqual(self.other_staff.get("/api/v1/approvals/").data["count"], 0)

        # Staff can neither decide nor write the official records directly.
        self.assertEqual(self.staff.post(f"/api/v1/approvals/{requests['mpa_update']}/approve/", {}, format="json").status_code, 403)
        for method, url, body in (
            ("post", "/api/v1/manual-mpa-entries/", self.payloads["mpaCreate"]),
            ("patch", f"/api/v1/mpas/{self.mpa_id}/", {"location_description": "x"}),
            ("post", f"/api/v1/mpas/{self.mpa_id}/components/", self.payloads["componentCreate"]),
            ("patch", f"/api/v1/components/{self.parent_id}/", self.payloads["componentUpdate"]),
            ("post", "/api/v1/ordinances/", self.payloads["ordinanceCreate"]),
            ("patch", f"/api/v1/ordinances/{self.ordinance_id}/corrections/", self.payloads["ordinanceCorrection"]),
        ):
            with self.subTest(url=url):
                self.assertEqual(getattr(self.staff, method)(url, body, format="json").status_code, 403)

        # The Admin rejects one and approves the rest.
        rejected = self.admin.post(
            f"/api/v1/approvals/{requests['ordinance_create']}/reject/", {"reason": "Not yet enacted."}, format="json"
        )
        self.assertEqual(rejected.status_code, 200, rejected.content)
        results = {key: self._approve(request_id) for key, request_id in requests.items() if key != "ordinance_create"}

        new_mpa = Mpa.objects.get(pk=results["mpa_create"]["result_mpa_id"])
        self.assertEqual(new_mpa.name, "B6 Flow New Sanctuary")
        self.assertEqual(
            set(MpaComponentBoundaryVersion.objects.filter(spatial_component__mpa=new_mpa).values_list("status", flat=True)),
            {"draft"},
        )
        self.assertEqual(
            set(MpaComponentBoundaryVersion.objects.filter(spatial_component__mpa=new_mpa).values_list("created_by_id", flat=True)),
            {self.staff_id},
        )
        self.assertEqual(EcosystemRecord.objects.get(mpa=new_mpa).verification_status, "unreviewed")
        flow_mpa = Mpa.objects.get(pk=self.mpa_id)
        self.assertEqual(str(flow_mpa.declared_area_ha), "12.5000")
        self.assertEqual(flow_mpa.location_description, "North cove")
        self.assertTrue(MpaSpatialComponent.objects.filter(
            pk=results["component_create"]["result_spatial_component_id"], parent_component_id=self.parent_id
        ).exists())
        self.assertEqual(MpaSpatialComponent.objects.get(pk=self.parent_id).name, "B6 Parent Reserve (Revised)")
        self.assertEqual(Ordinance.objects.get(pk=self.ordinance_id).title, "B6 Flow Ordinance (Corrected)")
        self.assertEqual(OrdinanceRule.objects.get(pk=self.rule_id).description, "Allowed from 6am to 6pm.")
        self.assertFalse(Ordinance.objects.filter(ordinance_number="B6-200").exists())
        self.assertFalse(OrdinanceMpa.objects.filter(mpa_id=self.second_mpa_id).exists())

        # Outcomes are visible to the requester, including the rejection reason.
        mine = {row["approval_request_id"]: row for row in self.staff.get("/api/v1/approvals/").data["results"]}
        self.assertEqual(mine[requests["ordinance_create"]]["status"], "rejected")
        self.assertEqual(mine[requests["ordinance_create"]]["rejection_reason"], "Not yet enacted.")
        self.assertEqual({mine[request_id]["status"] for key, request_id in requests.items() if key != "ordinance_create"}, {"approved"})
        # Audit attribution: domain changes record the Admin actor and the Staff requester.
        corrected = AuditLog.objects.get(action="ordinance_corrected", ordinance_id=self.ordinance_id)
        self.assertEqual(corrected.actor_user_id, self.admin_id)
        self.assertEqual(corrected.metadata["approval_requester_id"], str(self.staff_id))

    def test_boundary_draft_ownership_and_submission_flow(self):
        geometry = {"type": "MultiPolygon", "coordinates": [[[[121.1, 9.1], [121.4, 9.1], [121.4, 9.4], [121.1, 9.4], [121.1, 9.1]]]]}
        created = self.staff.post(f"/api/v1/components/{self.parent_id}/boundaries/", {"geometry": geometry}, format="json")
        self.assertEqual(created.status_code, 201, created.content)
        draft_id = created.data["boundary_version_id"]
        self.assertEqual(created.data["created_by_id"], str(self.staff_id))
        self.assertEqual(self.other_staff.patch(f"/api/v1/boundaries/{draft_id}/", {"declared_area_ha": "1.0000"}, format="json").status_code, 403)
        self.assertEqual(self.other_staff.post(f"/api/v1/boundaries/{draft_id}/submit/", {}, format="json").status_code, 403)
        self.assertEqual(self.staff.post(f"/api/v1/boundaries/{draft_id}/apply/", {}, format="json").status_code, 403)
        submitted = self.staff.post(f"/api/v1/boundaries/{draft_id}/submit/", {}, format="json")
        self.assertEqual(submitted.status_code, 201, submitted.content)
        self.admin.post(f"/api/v1/approvals/{submitted.data['approval_request_id']}/approve/", {"source_checked": True}, format="json")
        version = MpaComponentBoundaryVersion.objects.get(pk=draft_id)
        self.assertEqual((version.status, version.verification_status), ("current", "verified"))

    def test_validation_duplicate_and_stale_errors_reach_the_staff_client(self):
        invalid = self.staff.post(
            "/api/v1/approvals/",
            {"request_type": "mpa", "action": "update", "target_mpa_id": str(self.mpa_id), "proposed_payload": {"declared_area_ha": "13.0000"}},
            format="json",
        )
        self.assertEqual(invalid.status_code, 400)
        self.assertEqual(invalid.data["issues"][0]["code"], "declared_area_source_required")
        self._submit("ordinance", "update", self.payloads["ordinanceCorrection"], target_ordinance_id=str(self.ordinance_id))
        duplicate = self.staff.post(
            "/api/v1/approvals/",
            {"request_type": "ordinance", "action": "update", "target_ordinance_id": str(self.ordinance_id), "proposed_payload": self.payloads["ordinanceCorrection"]},
            format="json",
        )
        # Existing approval-view mapping: duplicates are 400 (only *_conflict, finalized and stale_* codes are 409).
        self.assertEqual(duplicate.status_code, 400)
        self.assertEqual(duplicate.data["issues"][0]["code"], "duplicate_pending_request")
        stale_id = self._submit("mpa_component", "update", self.payloads["componentUpdate"], target_spatial_component_id=str(self.parent_id))
        self.assertEqual(self.admin.patch(f"/api/v1/components/{self.parent_id}/", {"site_name": "Direct"}, format="json").status_code, 200)
        stale = self.admin.post(f"/api/v1/approvals/{stale_id}/approve/", {}, format="json")
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.data["issues"][0]["code"], "stale_proposal")

    def test_short_name_municipality_and_province_proposals_are_compared_approved_rejected_and_tracked(self):
        url = f"/api/v1/mpas/{self.mpa_id}/"
        before = Mpa.objects.get(pk=self.mpa_id)
        self.assertEqual((before.short_name, before.municipality, before.province), (None, None, None))
        payload = {"short_name": "B6 Flow", "municipality": "Puerto Princesa City", "province": "Palawan"}

        approved_id = self._submit("mpa", "update", payload, target_mpa_id=str(self.mpa_id))
        detail = self.admin.get(f"/api/v1/approvals/{approved_id}/").data
        # Admin comparison data: the proposal plus the stored base record it is compared with.
        self.assertEqual(detail["proposed_payload"], payload)
        for field in payload:
            self.assertIsNone(detail["previous_snapshot"][field])
        self.assertEqual(Mpa.objects.get(pk=self.mpa_id).short_name, None, "pending changes nothing")
        self._approve(approved_id)
        after = Mpa.objects.get(pk=self.mpa_id)
        self.assertEqual((after.short_name, after.municipality, after.province), ("B6 Flow", "Puerto Princesa City", "Palawan"))

        rejected_id = self._submit(
            "mpa", "update", {"short_name": "Rejected Name", "province": None}, target_mpa_id=str(self.mpa_id)
        )
        rejection = self.admin.post(
            f"/api/v1/approvals/{rejected_id}/reject/", {"reason": "Not the official short name."}, format="json"
        )
        self.assertEqual(rejection.status_code, 200, rejection.content)
        unchanged = Mpa.objects.get(pk=self.mpa_id)
        self.assertEqual((unchanged.short_name, unchanged.province), ("B6 Flow", "Palawan"))

        mine = {row["approval_request_id"]: row for row in self.staff.get("/api/v1/approvals/").data["results"]}
        self.assertEqual(mine[approved_id]["status"], "approved")
        self.assertEqual(mine[rejected_id]["status"], "rejected")
        self.assertEqual(mine[rejected_id]["rejection_reason"], "Not the official short name.")
        # Staff still cannot write these fields directly.
        self.assertEqual(self.staff.patch(url, payload, format="json").status_code, 403)
