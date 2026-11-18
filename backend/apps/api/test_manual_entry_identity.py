"""B6 stabilization: the Admin manual-entry endpoint and Staff mpa/create proposals share one MPA identity rule."""

import os
import unittest
import uuid

from django.core.cache import cache
from django.db import connection, transaction
from django.test import TransactionTestCase
from rest_framework.test import APIClient

from apps.domain.models import Mpa, Role, User
from apps.domain.services.approvals import submit_approval_request
from apps.domain.services.approvals.errors import ApprovalRequestConflict
from apps.domain.services.approvals.test_mpa_create_operation import entry_payload


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class ManualEntryIdentityTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        cache.clear()
        self.admin_id, self.staff_id = uuid.uuid4(), uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'Identity Admin', 'active'), (%s, %s, %s, 'Identity Staff', 'active')",
                [
                    self.admin_id, Role.objects.get(role_code="admin").role_id, f"{self.admin_id}@example.invalid",
                    self.staff_id, Role.objects.get(role_code="staff").role_id, f"{self.staff_id}@example.invalid",
                ],
            )
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, barangay, municipality, province, status) "
                "VALUES (%s, 'Existing Sanctuary', 'marine sanctuary', 'Tanabag', 'Puerto Princesa City', 'Palawan', 'active')",
                [uuid.uuid4()],
            )
        self.admin = APIClient()
        self.admin.force_authenticate(User.objects.get(pk=self.admin_id))
        self.staff_user = User.objects.get(pk=self.staff_id)

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)
        cache.clear()

    def _admin(self, payload):
        response = self.admin.post("/api/v1/manual-mpa-entries/", payload, format="json")
        code = response.data["issues"][0]["code"] if response.status_code != 201 else "created"
        return response.status_code, code

    def _staff(self, payload):
        try:
            submit_approval_request(
                requester=self.staff_user, request_type="mpa", action="create", proposed_payload=payload, reason="New MPA."
            )
        except ApprovalRequestConflict as exc:
            return exc.result.errors[0].code
        return "created"

    def _scenario(self, label, payload, admin_status, outcome):
        count = Mpa.objects.count()
        with self.subTest(scenario=label):
            # Staff first: a pending proposal creates no MPA, so the Admin write below sees the same official records.
            self.assertEqual(self._staff(payload), outcome, "Staff proposals get the same identity result")
            self.assertEqual(Mpa.objects.count(), count, "a proposal creates no official MPA")
            self.assertEqual(self._admin(payload), (admin_status, outcome))
            expected_records = count + (1 if outcome == "created" else 0)
            self.assertEqual(Mpa.objects.count(), expected_records, "a refused Admin entry creates nothing")

    def test_admin_entry_and_staff_proposals_agree(self):
        same = entry_payload(name="  existing   SANCTUARY ")
        self._scenario("same name and fully matching location", same, 409, "mpa_duplicate_conflict")

        possible = entry_payload(name="Existing Sanctuary", barangay=None, sitio=None)
        self._scenario("same name, incomplete location", possible, 400, "mpa_identity_confirmation_required")

        elsewhere = entry_payload(name="Existing Sanctuary", municipality="El Nido")
        elsewhere["ordinance"]["ordinance_number"] = "346"
        self._scenario("same name, different location", elsewhere, 201, "created")

        fresh = entry_payload(name="A Brand New Sanctuary")
        fresh["ordinance"]["ordinance_number"] = "347"
        self._scenario("new name", fresh, 201, "created")

    def test_distinct_mpa_confirmation_lets_legitimately_separate_mpas_through(self):
        possible = entry_payload(name="Existing Sanctuary", barangay=None, sitio=None)
        refused = self.admin.post("/api/v1/manual-mpa-entries/", possible, format="json")
        self.assertEqual(refused.status_code, 400)
        self.assertEqual(refused.data["issues"][0]["code"], "mpa_identity_confirmation_required")
        self.assertEqual(len(refused.data["issues"][0]["context"]["mpa_ids"]), 1)
        created = self.admin.post(
            "/api/v1/manual-mpa-entries/", {**possible, "confirm_distinct_mpa": True}, format="json"
        )
        self.assertEqual(created.status_code, 201, created.content)
        self.assertEqual(Mpa.objects.filter(name="Existing Sanctuary").count(), 2)
        # The confirmation never overrides a full-identity duplicate.
        same = self.admin.post(
            "/api/v1/manual-mpa-entries/",
            {**entry_payload(name="Existing Sanctuary"), "confirm_distinct_mpa": True},
            format="json",
        )
        self.assertEqual(same.status_code, 409)
        self.assertEqual(same.data["issues"][0]["code"], "mpa_duplicate_conflict")

    def test_confirmation_flag_must_be_boolean_and_staff_cannot_use_the_endpoint(self):
        bad = self.admin.post(
            "/api/v1/manual-mpa-entries/", {**entry_payload(name="Flag Check"), "confirm_distinct_mpa": "yes"}, format="json"
        )
        self.assertEqual(bad.status_code, 400)
        staff = APIClient()
        staff.force_authenticate(self.staff_user)
        self.assertEqual(
            staff.post("/api/v1/manual-mpa-entries/", {**entry_payload(), "confirm_distinct_mpa": True}, format="json").status_code,
            403,
        )
        self.assertFalse(Mpa.objects.filter(name="Flag Check").exists())
