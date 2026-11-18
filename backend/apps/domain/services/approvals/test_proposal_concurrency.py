"""Phase 2B: concurrent create proposals for the same identity.

Uses real, separate database connections (committed data, cleaned up in
tearDown), following ApprovalConcurrencyTests in tests.py. The preflight is
slowed down so that, without serialization, both submissions would pass the
pending-duplicate check before either inserts its request.
"""

import dataclasses
import os
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from django.db import close_old_connections, connection, transaction
from django.test import TransactionTestCase

from apps.domain.models import ApprovalRequest, AuditLog, Notification, Role, User
from apps.domain.services.approvals import proposals, submit_approval_request
from apps.domain.services.approvals.errors import ApprovalRequestConflict


def _slow(preflight):
    def slowed(**kwargs):
        time.sleep(0.6)
        if preflight is not None:
            preflight(**kwargs)

    return slowed


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class CreateProposalConcurrencyTests(TransactionTestCase):
    def setUp(self):
        # One Staff and one Admin requester: submissions by users of the same
        # role are already serialized by the requester lock (it also locks the
        # shared role row), so only a cross-role race exercises the gap.
        self.staff_ids = [uuid.uuid4(), uuid.uuid4()]
        staff_role_id = Role.objects.get(role_code="staff").role_id
        admin_role_id = Role.objects.get(role_code="admin").role_id
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'Concurrent Staff', 'active'), "
                "(%s, %s, %s, 'Concurrent Admin', 'active')",
                [
                    self.staff_ids[0], staff_role_id, f"{self.staff_ids[0]}@example.invalid",
                    self.staff_ids[1], admin_role_id, f"{self.staff_ids[1]}@example.invalid",
                ],
            )

    def tearDown(self):
        close_old_connections()
        with transaction.atomic():
            request_ids = list(
                ApprovalRequest.objects.filter(requester_id__in=self.staff_ids).values_list(
                    "approval_request_id", flat=True
                )
            )
            Notification.objects.filter(request_id__in=request_ids).delete()
            AuditLog.objects.filter(approval_request_id__in=request_ids).delete()
            ApprovalRequest.objects.filter(pk__in=request_ids).delete()
            User.objects.filter(pk__in=self.staff_ids).delete()

    def _race(self, request_type, action, payload):
        operation = proposals.get_proposal_operation(request_type, action)
        slowed = dataclasses.replace(operation, preflight=_slow(operation.preflight))
        barrier = Barrier(2)

        def submit(staff_id):
            close_old_connections()
            try:
                requester = User.objects.get(pk=staff_id)
                barrier.wait(timeout=10)
                submit_approval_request(
                    requester=requester,
                    request_type=request_type,
                    action=action,
                    proposed_payload=payload,
                    reason="Concurrent proposal.",
                )
                return "created"
            except ApprovalRequestConflict as exc:
                return exc.result.errors[0].code
            finally:
                close_old_connections()

        with proposals.overridden_proposal_operation(slowed):
            with ThreadPoolExecutor(max_workers=2) as executor:
                return sorted(executor.map(submit, self.staff_ids))

    def test_same_ordinance_instrument_cannot_be_proposed_twice_concurrently(self):
        payload = {
            "metadata": {
                "ordinance_number": "RACE-1",
                "title": "Concurrent Instrument",
                "issuing_body": "City Council",
            }
        }
        results = self._race("ordinance", "create", payload)
        self.assertEqual(results, ["created", "duplicate_pending_request"])
        self.assertEqual(
            ApprovalRequest.objects.filter(
                request_type="ordinance", action="create", requester_id__in=self.staff_ids
            ).count(),
            1,
        )

    def test_same_mpa_identity_cannot_be_proposed_twice_concurrently(self):
        from apps.domain.services.approvals.test_mpa_create_operation import entry_payload

        payload = entry_payload(name="Concurrent Race Sanctuary")
        payload["ordinance"]["ordinance_number"] = "RACE-MPA-1"
        results = self._race("mpa", "create", payload)
        self.assertEqual(results, ["created", "duplicate_pending_request"])
        self.assertEqual(
            ApprovalRequest.objects.filter(
                request_type="mpa", action="create", requester_id__in=self.staff_ids
            ).count(),
            1,
        )
