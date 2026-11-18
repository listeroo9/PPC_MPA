"""Phase 2B B6: Admin direct-edit safeguards and the read APIs the Staff UI needs.

* Admin component create/update through the operational endpoints follows the
  same public-visibility rule as approvals (acknowledge the named MPA or the
  change is refused and rolled back).
* Admin MPA metadata edits that change ``declared_area_ha`` need the same
  justification and legal source as Staff proposals; provenance is audited.
* Boundary history exposes the draft owner; ordinances expose their source
  documents (without storage details).
"""

import os
import unittest
import uuid

from django.core.cache import cache
from django.db import connection, transaction
from django.test import TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import AuditLog, Mpa, MpaSpatialComponent, Role, User

PARENT_WKT = "MULTIPOLYGON(((121 9, 122 9, 122 10, 121 10, 121 9)))"


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class AdminDirectSafeguardTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        cache.clear()
        now = timezone.now()
        self.admin_id, self.staff_id = uuid.uuid4(), uuid.uuid4()
        self.mpa_id, self.other_mpa_id = uuid.uuid4(), uuid.uuid4()
        self.parent_id, self.unbounded_child_id = uuid.uuid4(), uuid.uuid4()
        self.ordinance_id, self.unlinked_ordinance_id = uuid.uuid4(), uuid.uuid4()
        self.verified_doc, self.unreviewed_doc = uuid.uuid4(), uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'Safeguard Admin', 'active'), (%s, %s, %s, 'Safeguard Staff', 'active')",
                [
                    self.admin_id, Role.objects.get(role_code="admin").role_id, f"{self.admin_id}@example.invalid",
                    self.staff_id, Role.objects.get(role_code="staff").role_id, f"{self.staff_id}@example.invalid",
                ],
            )
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, status, declared_area_ha) VALUES "
                "(%s, 'Safeguard MPA', 'marine sanctuary', 'active', 10.2500), "
                "(%s, 'Other Safeguard MPA', 'marine reserve', 'active', NULL)",
                [self.mpa_id, self.other_mpa_id],
            )
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, parent_component_id, "
                "name, component_type, status, display_order) VALUES "
                "(%s, %s, NULL, 'Parent Reserve', 'reserve', 'active', 0), "
                "(%s, %s, %s, 'Unbounded Child', 'zone', 'active', 1)",
                [self.parent_id, self.mpa_id, self.unbounded_child_id, self.mpa_id, self.parent_id],
            )
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions (boundary_version_id, spatial_component_id, "
                "geometry, status, verification_status, verified_by, verified_at, created_by, created_at, updated_at) "
                "VALUES (%s, %s, ST_GeomFromText(%s, 4326), 'current', 'verified', %s, %s, %s, %s, %s)",
                [uuid.uuid4(), self.parent_id, PARENT_WKT, self.admin_id, now, self.staff_id, now, now],
            )
            cursor.execute(
                "INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body, legal_status) VALUES "
                "(%s, 'SG-1', 'Safeguard Ordinance', 'City Council', 'active'), "
                "(%s, 'SG-2', 'Other Ordinance', 'City Council', 'active')",
                [self.ordinance_id, self.unlinked_ordinance_id],
            )
            cursor.execute(
                "INSERT INTO ordinance_mpas (ordinance_id, mpa_id, relationship_scope, is_primary) VALUES "
                "(%s, %s, 'primary', true), (%s, %s, 'primary', true)",
                [self.ordinance_id, self.mpa_id, self.unlinked_ordinance_id, self.other_mpa_id],
            )
            cursor.execute(
                "INSERT INTO source_documents (source_document_id, ordinance_id, file_name, storage_key, "
                "verification_status) VALUES (%s, %s, 'sg-1.pdf', 'private/sg-1.pdf', 'verified'), "
                "(%s, %s, 'sg-1-draft.pdf', 'private/sg-1-draft.pdf', 'unreviewed')",
                [self.verified_doc, self.ordinance_id, self.unreviewed_doc, self.ordinance_id],
            )
        self.admin = APIClient()
        self.admin.force_authenticate(User.objects.get(pk=self.admin_id))
        self.staff = APIClient()
        self.staff.force_authenticate(User.objects.get(pk=self.staff_id))

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)
        cache.clear()

    def _public(self):
        cache.clear()
        return {item["id"] for item in APIClient().get("/api/v1/public/mpas/").json()}

    @staticmethod
    def _code(response):
        return response.data["issues"][0]["code"]

    # --- public visibility on direct component edits ----------------------------------

    def test_admin_top_level_component_create_needs_acknowledgement(self):
        self.assertIn(str(self.mpa_id), self._public())
        url = f"/api/v1/mpas/{self.mpa_id}/components/"
        body = {"name": "Outer Buffer", "component_type": "buffer", "display_order": 5}

        refused = self.admin.post(url, body, format="json")
        self.assertEqual(refused.status_code, 409, refused.content)
        self.assertEqual(self._code(refused), "unacknowledged_public_visibility_conflict")
        self.assertEqual(refused.data["issues"][0]["context"]["mpa_id"], str(self.mpa_id))
        self.assertFalse(MpaSpatialComponent.objects.filter(name="Outer Buffer").exists())
        self.assertIn(str(self.mpa_id), self._public())

        wrong = self.admin.post(
            url, {**body, "public_visibility_acknowledgement": {"mpa_id": str(self.other_mpa_id)}}, format="json"
        )
        self.assertEqual(wrong.status_code, 409)
        malformed = self.admin.post(url, {**body, "public_visibility_acknowledgement": {"x": 1}}, format="json")
        self.assertEqual(malformed.status_code, 400)

        created = self.admin.post(
            url, {**body, "public_visibility_acknowledgement": {"mpa_id": str(self.mpa_id)}}, format="json"
        )
        self.assertEqual(created.status_code, 201, created.content)
        self.assertNotIn(str(self.mpa_id), self._public())
        audit = AuditLog.objects.get(action="public_visibility_impact_acknowledged")
        self.assertEqual(audit.actor_user_id, self.admin_id)
        self.assertEqual(audit.metadata["public_visibility"]["mpa_id"], str(self.mpa_id))

    def test_unaffected_component_edits_need_no_acknowledgement_and_refuse_one(self):
        nested = {"name": "Inner Zone", "component_type": "zone", "parent_component_id": str(self.parent_id), "display_order": 2}
        url = f"/api/v1/mpas/{self.mpa_id}/components/"
        unexpected = self.admin.post(
            url, {**nested, "public_visibility_acknowledgement": {"mpa_id": str(self.mpa_id)}}, format="json"
        )
        self.assertEqual(unexpected.status_code, 400, unexpected.content)
        self.assertEqual(self._code(unexpected), "public_visibility_acknowledgement_unexpected")
        self.assertEqual(self.admin.post(url, nested, format="json").status_code, 201)
        renamed = self.admin.patch(f"/api/v1/components/{self.parent_id}/", {"name": "Parent Reserve II"}, format="json")
        self.assertEqual(renamed.status_code, 200, renamed.content)

    def test_admin_move_to_top_level_needs_acknowledgement(self):
        url = f"/api/v1/components/{self.unbounded_child_id}/"
        refused = self.admin.patch(url, {"parent_component_id": None}, format="json")
        self.assertEqual(refused.status_code, 409, refused.content)
        self.assertEqual(
            MpaSpatialComponent.objects.get(pk=self.unbounded_child_id).parent_component_id, self.parent_id
        )
        moved = self.admin.patch(
            url,
            {"parent_component_id": None, "public_visibility_acknowledgement": {"mpa_id": str(self.mpa_id)}},
            format="json",
        )
        self.assertEqual(moved.status_code, 200, moved.content)
        self.assertIsNone(MpaSpatialComponent.objects.get(pk=self.unbounded_child_id).parent_component_id)
        self.assertEqual(self.staff.patch(url, {"name": "x"}, format="json").status_code, 403)

    # --- declared legal area on direct MPA edits ---------------------------------------

    def test_admin_declared_area_change_requires_source_and_audits_provenance(self):
        url = f"/api/v1/mpas/{self.mpa_id}/"
        missing = self.admin.patch(url, {"declared_area_ha": "11.0000"}, format="json")
        self.assertEqual(missing.status_code, 400, missing.content)
        self.assertEqual(self._code(missing), "declared_area_source_required")
        unlinked = self.admin.patch(
            url,
            {"declared_area_ha": "11.0000", "declared_area_source": {"justification": "x", "source_ordinance_id": str(self.unlinked_ordinance_id)}},
            format="json",
        )
        self.assertEqual(unlinked.status_code, 400)
        self.assertEqual(self._code(unlinked), "declared_area_source_ordinance_invalid")
        self.assertEqual(str(Mpa.objects.get(pk=self.mpa_id).declared_area_ha), "10.2500")

        unchanged = self.admin.patch(url, {"declared_area_ha": "10.25", "name": "Safeguard MPA II"}, format="json")
        self.assertEqual(unchanged.status_code, 200, unchanged.content)

        saved = self.admin.patch(
            url,
            {"declared_area_ha": "11.0000", "declared_area_source": {"justification": "Survey revision", "source_reference": "Survey 2026 p.4"}},
            format="json",
        )
        self.assertEqual(saved.status_code, 200, saved.content)
        self.assertEqual(str(Mpa.objects.get(pk=self.mpa_id).declared_area_ha), "11.0000")
        audit = AuditLog.objects.filter(action="mpa_metadata_updated", mpa_id=self.mpa_id).order_by("-created_at").first()
        provenance = audit.metadata["declared_area_provenance"]
        self.assertEqual(provenance["previous_value"], "10.2500")
        self.assertEqual(provenance["source_reference_verification"], "unverified")
        linked = self.admin.patch(
            url,
            {"declared_area_ha": "12.0000", "declared_area_source": {"justification": "Section 2", "source_ordinance_id": str(self.ordinance_id)}},
            format="json",
        )
        self.assertEqual(linked.status_code, 200, linked.content)

    # --- read APIs for the Staff UI ----------------------------------------------------

    def test_boundary_history_exposes_draft_owner(self):
        response = self.staff.get(f"/api/v1/components/{self.parent_id}/boundaries/")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.data["results"][0]["created_by_id"], str(self.staff_id))

    def test_source_documents_are_listed_without_storage_details(self):
        url = f"/api/v1/ordinances/{self.ordinance_id}/source-documents/"
        for client in (self.admin, self.staff):
            response = client.get(url)
            self.assertEqual(response.status_code, 200, response.content)
            rows = response.data["results"]
            self.assertEqual({row["file_name"] for row in rows}, {"sg-1.pdf", "sg-1-draft.pdf"})
            self.assertTrue(all("storage_key" not in row for row in rows))
            self.assertEqual(
                {row["file_name"]: row["verification_status"] for row in rows}["sg-1.pdf"], "verified"
            )
        self.assertEqual(self.admin.get(f"/api/v1/ordinances/{uuid.uuid4()}/source-documents/").status_code, 404)
        self.assertEqual(APIClient().get(url).status_code, 401)
        self.assertEqual(self.staff.post(url, {}, format="json").status_code, 405)
