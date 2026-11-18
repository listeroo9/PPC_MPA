"""Fish Sanctuary component with a source-only (metes-and-bounds) boundary, through Staff proposal and Admin approval."""

import os
import unittest
import uuid

from django.core.cache import cache
from django.db import connection, transaction
from django.test import TransactionTestCase
from rest_framework.test import APIClient

from apps.domain.models import (
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    Role,
    User,
)
from apps.domain.services.approvals import approve_request, submit_approval_request

DATABASE_TESTS = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}

METES_AND_BOUNDS = (
    "Beginning at BLLM No. 1, CAD-800-D; thence N 45 deg 30' E, 250.00 meters; "
    "thence S 10 deg 15' E, 180.50 meters; thence S 80 deg 00' W, 260.00 meters "
    "to the point of beginning."
)
SOURCE = {
    "coordinateSourceType": "textual-boundary",
    "rawCoordinateText": METES_AND_BOUNDS,
    "crsVerification": "unresolved",
    "verification": "unresolved",
    "points": [],
}


def payload(component_type):
    return {
        "mpa": {
            "name": "Sabang Reef Fish Sanctuary",
            "short_name": "Sabang Reef",
            "mpa_type": "marine sanctuary",
            "barangay": "Sabang",
            "municipality": "Puerto Princesa City",
            "province": "Palawan",
        },
        "ordinance": {
            "ordinance_number": "FS-1",
            "title": "Sabang Reef Fish Sanctuary Ordinance",
            "issuing_body": "Puerto Princesa City Council",
            "source_reference": "Ordinance FS-1",
        },
        "components": [
            {
                "client_key": "sabang",
                "name": "Sabang Reef",
                "component_type": component_type,
                "display_order": 0,
                "geometry": None,
                "coordinate_source": SOURCE,
            }
        ],
        "ecosystems": [],
        "rules": [],
    }


@unittest.skipUnless(
    DATABASE_TESTS,
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class FishSanctuarySourceOnlyTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        cache.clear()
        admin_role = Role.objects.get(role_code="admin")
        staff_role = Role.objects.get(role_code="staff")
        self.admin_id, self.staff_id = uuid.uuid4(), uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'FS Admin', 'active'), (%s, %s, %s, 'FS Staff', 'active')",
                [
                    self.admin_id, admin_role.role_id, f"{self.admin_id}@example.invalid",
                    self.staff_id, staff_role.role_id, f"{self.staff_id}@example.invalid",
                ],
            )
        self.admin = User.objects.get(pk=self.admin_id)
        self.staff = User.objects.get(pk=self.staff_id)

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)
        cache.clear()

    def _approve(self, component_type):
        request = submit_approval_request(
            requester=self.staff,
            request_type="mpa",
            action="create",
            proposed_payload=payload(component_type),
            reason="Ordinance gives bearings and distances only.",
        )
        # The classification is carried unchanged in the pending proposal.
        self.assertEqual(
            request.proposed_payload["components"][0]["component_type"], component_type
        )
        approved = approve_request(request.pk, self.admin, decision_note="Matches the ordinance.")
        component = MpaSpatialComponent.objects.get(mpa_id=approved.result_mpa_id)
        return approved, component

    def test_fish_sanctuary_source_only_proposal_is_approved_unpublished_and_unresolved(self):
        approved, component = self._approve("fish-sanctuary")

        self.assertEqual(component.component_type, "fish-sanctuary")
        versions = list(MpaComponentBoundaryVersion.objects.filter(spatial_component=component))
        self.assertEqual(len(versions), 1)
        version = versions[0]
        # No polygon, never current or verified, still owned by the Staff author.
        self.assertIsNone(version.geometry)
        self.assertEqual(version.status, "draft")
        self.assertNotEqual(version.verification_status, "verified")
        self.assertIsNone(version.verified_by_id)
        self.assertEqual(version.created_by_id, self.staff_id)
        # The raw metes-and-bounds text and its unresolved state are preserved.
        self.assertEqual(version.coordinate_source["rawCoordinateText"], METES_AND_BOUNDS)
        self.assertEqual(version.coordinate_source["coordinateSourceType"], "textual-boundary")
        self.assertEqual(version.coordinate_source["verification"], "unresolved")
        self.assertEqual(version.coordinate_source["crsVerification"], "unresolved")
        self.assertEqual(
            self._pending_free_boundary_status(approved.result_mpa_id), "draft",
        )

        # Normal record interface (Admin, operational API) returns the canonical value.
        client = APIClient()
        client.force_authenticate(self.admin)
        detail = client.get(f"/api/v1/components/{component.spatial_component_id}/")
        self.assertEqual(detail.status_code, 200, detail.content)
        self.assertEqual(detail.json()["component_type"], "fish-sanctuary")
        listing = client.get(f"/api/v1/mpas/{approved.result_mpa_id}/components/")
        self.assertEqual(listing.status_code, 200, listing.content)
        body = listing.json()
        rows = body["results"] if isinstance(body, dict) and "results" in body else body
        self.assertEqual([row["component_type"] for row in rows], ["fish-sanctuary"])

        # The history endpoint the record screens read returns the preserved source verbatim (it is only the display that used to omit it).
        history = client.get(f"/api/v1/components/{component.spatial_component_id}/boundaries/")
        self.assertEqual(history.status_code, 200, history.content)
        body = history.json()
        versions = body["results"] if isinstance(body, dict) and "results" in body else body
        self.assertEqual(len(versions), 1)
        self.assertEqual(versions[0]["status"], "draft")
        self.assertEqual(versions[0]["coordinate_source"]["rawCoordinateText"], METES_AND_BOUNDS)
        self.assertEqual(versions[0]["coordinate_source"]["verification"], "unresolved")

        # Nothing is published: no current boundary, and the MPA is absent from the public list.
        current = client.get(f"/api/v1/components/{component.spatial_component_id}/current-boundary/")
        self.assertIn(current.status_code, (200, 404), current.content)
        if current.status_code == 200:
            self.assertFalse(current.json().get("geometry"))
        cache.clear()
        public = APIClient().get("/api/v1/public/mpas/")
        self.assertEqual(public.status_code, 200, public.content)
        self.assertNotIn("Sabang Reef Fish Sanctuary", [item["name"] for item in public.json()])

    def test_marine_sanctuary_source_only_proposal_keeps_its_own_value(self):
        _, component = self._approve("sanctuary")
        self.assertEqual(component.component_type, "sanctuary")
        self.assertNotEqual(component.component_type, "fish-sanctuary")

    def _pending_free_boundary_status(self, mpa_id):
        return (
            MpaComponentBoundaryVersion.objects.filter(spatial_component__mpa_id=mpa_id)
            .values_list("status", flat=True)
            .get()
        )
