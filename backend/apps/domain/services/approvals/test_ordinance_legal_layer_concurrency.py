"""Phase 2B B8b: concurrent legal-layer proposals for one target.

Real, separate database connections with committed data that tearDown removes, following ``test_proposal_concurrency``.
The preflight is slowed so that, without the advisory locks, both submissions would pass the pending-duplicate check
before either inserts its request.
"""

import dataclasses
import os
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from django.db import close_old_connections, connection, connections, transaction
from django.test import TransactionTestCase

from apps.domain.models import ApprovalRequest, AuditLog, Notification, Ordinance, OrdinanceMpa, OrdinanceRelationship, Role, User
from apps.domain.services.approvals import approve_request, proposals, submit_approval_request
from apps.domain.services.approvals.errors import ApprovalRequestConflict, ApprovalRequestFinalized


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
class LegalLayerConcurrencyTests(TransactionTestCase):
    def setUp(self):
        # One Staff and one Admin requester: same-role submissions are already serialized by the requester lock.
        self.user_ids = [uuid.uuid4(), uuid.uuid4(), uuid.uuid4()]  # staff, admin, second admin
        self.mpa_id, self.target_id = uuid.uuid4(), uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'Race Staff', 'active'), (%s, %s, %s, 'Race Admin', 'active'), (%s, %s, %s, 'Race Admin Two', 'active')",
                [
                    self.user_ids[0], Role.objects.get(role_code="staff").role_id, f"{self.user_ids[0]}@example.invalid",
                    self.user_ids[1], Role.objects.get(role_code="admin").role_id, f"{self.user_ids[1]}@example.invalid",
                    self.user_ids[2], Role.objects.get(role_code="admin").role_id, f"{self.user_ids[2]}@example.invalid",
                ],
            )
            cursor.execute("INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, 'Race MPA', 'marine sanctuary', 'active')", [self.mpa_id])
            cursor.execute(
                "INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body) VALUES (%s, 'RACE-BASE', 'Race Base', 'City Council')",
                [self.target_id],
            )
            cursor.execute("INSERT INTO ordinance_mpas (ordinance_id, mpa_id, is_primary) VALUES (%s, %s, true)", [self.target_id, self.mpa_id])

    def tearDown(self):
        close_old_connections()
        with transaction.atomic():
            request_ids = list(ApprovalRequest.objects.filter(requester_id__in=self.user_ids).values_list("approval_request_id", flat=True))
            Notification.objects.filter(request_id__in=request_ids).delete()
            AuditLog.objects.filter(approval_request_id__in=request_ids).delete()
            # A finalized request cannot be hard-deleted; reset it to pending first (as ApprovalConcurrencyTests does).
            ApprovalRequest.objects.filter(pk__in=request_ids).update(
                status="pending", reviewer_id=None, reviewed_at=None, decision_note=None, rejection_reason=None,
                result_ordinance_id=None, approved_snapshot=None,
            )
            ApprovalRequest.objects.filter(pk__in=request_ids).delete()
            created = list(Ordinance.objects.filter(ordinance_number__startswith="RACE-NEW").values_list("ordinance_id", flat=True))
            if created:
                AuditLog.objects.filter(ordinance_id__in=created).delete()
                OrdinanceRelationship.objects.filter(source_ordinance_id__in=created).delete()
                OrdinanceMpa.objects.filter(ordinance_id__in=created).delete()
                Ordinance.objects.filter(pk__in=created).delete()
            with connection.cursor() as cursor:
                cursor.execute("DELETE FROM ordinance_mpas WHERE ordinance_id = %s", [self.target_id])
                cursor.execute("DELETE FROM ordinances WHERE ordinance_id = %s", [self.target_id])
                cursor.execute("DELETE FROM mpas WHERE mpa_id = %s", [self.mpa_id])
            User.objects.filter(pk__in=self.user_ids).delete()

    def _payload(self, number):
        return {
            "metadata": {
                "ordinance_number": number, "title": f"Race instrument {number}", "issuing_body": "City Council",
                "source_reference": "Ordinance No. 77, Series of 2024, Section 2",
            },
            "mpa_associations": [{"mpa_id": str(self.mpa_id), "relationship_scope": "applicable", "is_primary": False}],
            "effective_date": "2024-06-01",
        }

    def _race(self, submissions):
        """submissions: [(requester_id, action, number)] submitted simultaneously against the same target."""
        slowed = {
            action: dataclasses.replace(op, preflight=_slow(op.preflight))
            for action in {item[1] for item in submissions}
            for op in [proposals.get_proposal_operation("ordinance", action)]
        }
        barrier = Barrier(len(submissions))

        def submit(item):
            requester_id, action, number = item
            close_old_connections()
            try:
                requester = User.objects.get(pk=requester_id)
                barrier.wait(timeout=10)
                submit_approval_request(
                    requester=requester, request_type="ordinance", action=action,
                    proposed_payload=self._payload(number), target_ordinance_id=self.target_id, reason="Concurrent proposal.",
                )
                return "created"
            except ApprovalRequestConflict as exc:
                return exc.result.errors[0].code
            finally:
                connections.close_all()  # worker-thread connections must not outlive the test database

        from contextlib import ExitStack

        with ExitStack() as stack:
            for operation in slowed.values():
                stack.enter_context(proposals.overridden_proposal_operation(operation))
            with ThreadPoolExecutor(max_workers=len(submissions)) as executor:
                return sorted(executor.map(submit, submissions))

    def _pending(self, action=None):
        queryset = ApprovalRequest.objects.filter(request_type="ordinance", requester_id__in=self.user_ids, target_ordinance_id=self.target_id)
        return queryset.filter(action=action).count() if action else queryset.count()

    def test_the_same_operation_on_the_same_target_cannot_be_submitted_twice_concurrently(self):
        results = self._race([(self.user_ids[0], "amend", "RACE-A1"), (self.user_ids[1], "amend", "RACE-A2")])
        self.assertEqual(results, ["created", "duplicate_pending_request"])
        self.assertEqual(self._pending("amend"), 1)

    def test_a_replacement_and_a_repeal_of_the_same_target_cannot_both_be_pending(self):
        results = self._race([(self.user_ids[0], "replace", "RACE-R1"), (self.user_ids[1], "repeal", "RACE-R2")])
        self.assertEqual(results, ["created", "duplicate_pending_request"])
        self.assertEqual(self._pending(), 1)

    def test_the_same_new_instrument_cannot_be_proposed_twice_concurrently_for_different_operations(self):
        results = self._race([(self.user_ids[0], "amend", "RACE-SAME"), (self.user_ids[1], "replace", "RACE-SAME")])
        self.assertEqual(results, ["created", "duplicate_pending_request"])
        self.assertEqual(self._pending(), 1)

    def test_concurrent_approvals_of_one_proposal_create_exactly_one_instrument_and_relationship(self):
        request = submit_approval_request(
            requester=User.objects.get(pk=self.user_ids[0]), request_type="ordinance", action="replace",
            proposed_payload=self._payload("RACE-NEW-1"), target_ordinance_id=self.target_id, reason="Concurrent approval.",
        )
        barrier = Barrier(2)

        def approve(admin_id):
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                approve_request(request.pk, User.objects.get(pk=admin_id))
                return "approved"
            except (ApprovalRequestConflict, ApprovalRequestFinalized) as exc:
                return exc.result.errors[0].code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = sorted(executor.map(approve, self.user_ids[1:]))
        self.assertEqual(results[0], "approval_request_finalized")
        self.assertEqual(results[1], "approved")
        self.assertEqual(Ordinance.objects.filter(ordinance_number="RACE-NEW-1").count(), 1)
        new = Ordinance.objects.get(ordinance_number="RACE-NEW-1")
        self.assertEqual(OrdinanceRelationship.objects.filter(source_ordinance=new, target_ordinance_id=self.target_id, relationship_type="replaces").count(), 1)
        request.refresh_from_db()
        self.assertEqual((request.status, request.result_ordinance_id), ("approved", new.ordinance_id))
        self.assertEqual(Notification.objects.filter(request_id=request.pk, notification_type="approval_approved").count(), 1)
        self.assertEqual(AuditLog.objects.filter(action="approval_request_approved", approval_request_id=request.pk).count(), 1)
        self.assertEqual(AuditLog.objects.filter(action="ordinance_replaced", approval_request_id=request.pk).count(), 1)
