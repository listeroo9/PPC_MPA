"""Phase 2B B1: Staff must not reach any Admin-only direct-write endpoint.

Staff changes go through approval proposals. Every operational route that
writes official MPA, component, boundary, ecosystem or ordinance records
directly must answer 403 to an active Staff user and change nothing.
"""

import os
import unittest
import uuid

from django.db import connection, transaction
from django.test import TransactionTestCase
from rest_framework.test import APIClient

from apps.domain.models import (
    ApprovalRequest,
    AuditLog,
    Mpa,
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    Ordinance,
    Role,
    User,
)

ID = "00000000-0000-4000-8000-000000000001"
OTHER_ID = "00000000-0000-4000-8000-000000000002"

ADMIN_ONLY_WRITES = (
    ("post", "/api/v1/mpas/"),
    ("post", "/api/v1/manual-mpa-entries/"),
    ("patch", f"/api/v1/mpas/{ID}/"),
    ("post", f"/api/v1/mpas/{ID}/ecosystems/"),
    ("patch", f"/api/v1/ecosystems/{ID}/"),
    ("post", f"/api/v1/ecosystems/{ID}/verify/"),
    ("post", f"/api/v1/ecosystems/{ID}/unverify/"),
    ("post", f"/api/v1/mpas/{ID}/components/"),
    ("patch", f"/api/v1/components/{ID}/"),
    ("post", f"/api/v1/components/{ID}/boundaries/apply/"),
    ("post", f"/api/v1/boundaries/{ID}/apply/"),
    ("post", "/api/v1/ordinances/"),
    ("patch", f"/api/v1/ordinances/{ID}/"),
    ("patch", f"/api/v1/ordinances/{ID}/corrections/"),
    ("delete", f"/api/v1/ordinances/{ID}/delete/"),
    ("delete", f"/api/v1/ordinances/{ID}/force-delete/"),
    ("post", f"/api/v1/ordinances/{ID}/amendments/"),
    ("post", f"/api/v1/ordinances/{ID}/replacements/"),
    ("post", f"/api/v1/ordinances/{ID}/repeals/"),
    ("post", f"/api/v1/ordinances/{ID}/mpas/"),
    ("patch", f"/api/v1/ordinances/{ID}/mpas/{OTHER_ID}/"),
    ("post", f"/api/v1/ordinances/{ID}/sections/"),
    ("patch", f"/api/v1/ordinances/{ID}/sections/{OTHER_ID}/"),
    ("post", f"/api/v1/ordinances/{ID}/rules/"),
    ("patch", f"/api/v1/ordinances/{ID}/rules/{OTHER_ID}/"),
    ("post", f"/api/v1/ordinances/{ID}/relationships/"),
    ("patch", f"/api/v1/relationships/{ID}/"),
    ("post", f"/api/v1/ordinances/{ID}/retire/"),
    ("post", f"/api/v1/ordinances/{ID}/reactivate/"),
    ("post", f"/api/v1/approvals/{ID}/approve/"),
    ("post", f"/api/v1/approvals/{ID}/reject/"),
)


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class StaffDirectWritePermissionTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        staff_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) "
                "VALUES (%s, %s, %s, 'Direct Write Staff', 'active')",
                [
                    staff_id,
                    Role.objects.get(role_code="staff").role_id,
                    f"{staff_id}@example.invalid",
                ],
            )
        self.client = APIClient()
        self.client.force_authenticate(User.objects.get(pk=staff_id))
        admin_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) "
                "VALUES (%s, %s, %s, 'Direct Write Admin', 'active')",
                [
                    admin_id,
                    Role.objects.get(role_code="admin").role_id,
                    f"{admin_id}@example.invalid",
                ],
            )
        self.admin_client = APIClient()
        self.admin_client.force_authenticate(User.objects.get(pk=admin_id))

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    def _counts(self):
        return {
            model.__name__: model.objects.count()
            for model in (
                Mpa,
                MpaSpatialComponent,
                MpaComponentBoundaryVersion,
                Ordinance,
                ApprovalRequest,
                AuditLog,
            )
        }

    def test_staff_gets_403_on_every_admin_only_write(self):
        before = self._counts()
        for method, path in ADMIN_ONLY_WRITES:
            with self.subTest(method=method.upper(), path=path):
                response = getattr(self.client, method)(
                    path, {"reason": "Staff attempt."}, format="json"
                )
                self.assertEqual(response.status_code, 403, response.content)
        self.assertEqual(self._counts(), before)

    def test_admin_passes_the_permission_check_on_the_same_routes(self):
        # Control: the 403s above come from the role check, not the request
        # shape. Admin requests fail later (validation or missing records).
        for method, path in ADMIN_ONLY_WRITES:
            with self.subTest(method=method.upper(), path=path):
                response = getattr(self.admin_client, method)(
                    path, {"reason": "Admin control."}, format="json"
                )
                self.assertNotEqual(response.status_code, 403, response.content)
