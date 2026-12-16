"""Phase 2B B1: proposal framework and boundary draft ownership.

The framework ships without any production proposal operation. These tests
register a test-only ``mpa/update`` operation (metadata change applied through
the existing ``update_mpa`` command) to exercise submission, revalidation,
staleness, approval, rejection, rollback and audit attribution.
"""

import dataclasses
import os
import unittest
import uuid

from django.db import connection, transaction
from django.test import SimpleTestCase, TransactionTestCase
from django.utils import timezone
from rest_framework import serializers
from rest_framework.test import APIClient

from apps.api.serializers import StrictMetadataSerializer
from apps.core.public_cache import PUBLIC_MPA_CACHE_KEY
from apps.domain.models import (
    ApprovalRequest,
    AuditLog,
    Mpa,
    MpaComponentBoundaryVersion,
    Notification,
    Role,
    User,
)
from apps.domain.services.approvals import (
    approve_request,
    reject_request,
    submit_approval_request,
)
from apps.domain.services.approvals import mpa_operations, proposals
from apps.domain.services.approvals.errors import (
    ApprovalPermissionError,
    ApprovalRequestConflict,
    UnsupportedApprovalOperation,
    workflow_error,
)
from apps.domain.services.approvals.handlers import AppliedApproval
from apps.domain.services.approvals.proposals import (
    ProposalOperation,
    ProposalTarget,
    register_proposal_operation,
    registered_proposal_operation,
)
from apps.domain.services.boundary_versions import (
    BoundaryDraftPermissionError,
    create_boundary_draft,
    submit_boundary_draft,
    update_boundary_draft,
)
from apps.domain.services.mpas import update_mpa

DATABASE_TESTS = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
SKIP_REASON = (
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema."
)
GEOMETRY = {
    "type": "Polygon",
    "coordinates": [[
        [121.1, 9.1],
        [121.4, 9.1],
        [121.4, 9.4],
        [121.1, 9.4],
        [121.1, 9.1],
    ]],
}


class _LocationProposalSerializer(StrictMetadataSerializer):
    location_description = serializers.CharField(max_length=200)


def _resolve_mpa(*, mpa_id, spatial_component_id, boundary_version_id, ordinance_id, payload):
    if mpa_id is None or spatial_component_id or boundary_version_id or ordinance_id:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_target_mismatch",
            "Test proposal requires only an MPA target.",
        )
    mpa = Mpa.objects.select_for_update().filter(pk=mpa_id).first()
    if mpa is None:
        raise workflow_error(
            ApprovalRequestConflict,
            "approval_target_missing",
            "The target MPA does not exist.",
        )
    return ProposalTarget(mpa_id=mpa.mpa_id, label=mpa.name)


def _mpa_base(target, *, payload=None):
    mpa = Mpa.objects.get(pk=target.mpa_id)
    return {
        "mpa_id": str(mpa.mpa_id),
        "name": mpa.name,
        "location_description": mpa.location_description,
        "updated_at": mpa.updated_at.isoformat() if mpa.updated_at else None,
    }


def _apply_location(*, request, reviewer, payload, target, verification):
    mpa = update_mpa(mpa_id=target.mpa_id, actor=reviewer, **payload)
    return AppliedApproval(
        result_mpa_id=mpa.mpa_id,
        approved_snapshot=_mpa_base(target),
    )


def _failing_apply(*, request, reviewer, payload, target, verification):
    update_mpa(mpa_id=target.mpa_id, actor=reviewer, **payload)
    raise RuntimeError("Simulated failure after a domain write.")


LOCATION_PROPOSAL = ProposalOperation(
    request_type="mpa",
    action="update",
    validate_payload=proposals.serializer_payload_validator(_LocationProposalSerializer),
    resolve_target=_resolve_mpa,
    base_snapshot=_mpa_base,
    apply=_apply_location,
    public_cache_keys=(PUBLIC_MPA_CACHE_KEY,),
)


def _issue_codes(exc):
    return [issue.code for issue in exc.result.errors]


PRODUCTION_PROPOSAL_KEYS = {
    ("mpa", "create"),
    ("mpa", "update"),
    ("mpa_component", "create"),
    ("mpa_component", "update"),
    ("ordinance", "create"),
    ("ordinance", "update"),
    # B8b: the ordinance legal lifecycle (new instrument plus an amends/replaces/repeals relationship).
    ("ordinance", "amend"),
    ("ordinance", "replace"),
    ("ordinance", "repeal"),
}


class ProposalRegistryTests(SimpleTestCase):
    def test_startup_registers_exactly_the_phase_2b_operations(self):
        # Registered by DomainConfig.ready() during normal Django setup; the
        # test process uses the same startup path.
        self.assertEqual(set(proposals._REGISTRY), PRODUCTION_PROPOSAL_KEYS)
        self.assertIs(
            proposals.get_proposal_operation("mpa", "update"),
            mpa_operations.MPA_UPDATE_PROPOSAL,
        )
        # Re-running registration is a no-op, not a duplicate error.
        mpa_operations.register_mpa_proposal_operations()
        from apps.domain.services.approvals import ordinance_legal_layer_operations as legal_layer

        legal_layer.register_ordinance_legal_layer_operations()
        self.assertEqual(set(proposals._REGISTRY), PRODUCTION_PROPOSAL_KEYS)
        self.assertIs(proposals.get_proposal_operation("ordinance", "repeal"), legal_layer.ORDINANCE_REPEAL_PROPOSAL)
        # The legal lifecycle is separate from administrative retirement and from corrections.
        self.assertIsNone(proposals.get_proposal_operation("ordinance", "retire"))

    def test_target_only_workflows_cannot_be_registered(self):
        for request_type, action in proposals.LEGACY_TARGET_ONLY_OPERATIONS:
            with self.assertRaises(ValueError):
                register_proposal_operation(
                    dataclasses.replace(
                        LOCATION_PROPOSAL, request_type=request_type, action=action
                    )
                )
            with self.assertRaises(ValueError):
                with proposals.overridden_proposal_operation(
                    dataclasses.replace(
                        LOCATION_PROPOSAL, request_type=request_type, action=action
                    )
                ):
                    pass
        self.assertEqual(set(proposals._REGISTRY), PRODUCTION_PROPOSAL_KEYS)

    def test_create_operations_require_a_duplicate_rule_and_pairs_are_unique(self):
        with self.assertRaises(ValueError):
            register_proposal_operation(
                dataclasses.replace(LOCATION_PROPOSAL, action="create")
            )
        with self.assertRaises(ValueError):
            register_proposal_operation(LOCATION_PROPOSAL)
        spare = dataclasses.replace(LOCATION_PROPOSAL, action="delete")
        with registered_proposal_operation(spare):
            with self.assertRaises(ValueError):
                register_proposal_operation(spare)
        self.assertIsNone(proposals.get_proposal_operation("mpa", "delete"))

    def test_override_restores_the_production_operation(self):
        with proposals.overridden_proposal_operation(LOCATION_PROPOSAL):
            self.assertIs(proposals.get_proposal_operation("mpa", "update"), LOCATION_PROPOSAL)
        self.assertIs(
            proposals.get_proposal_operation("mpa", "update"),
            mpa_operations.MPA_UPDATE_PROPOSAL,
        )

    def test_audit_attribution_only_applies_inside_a_proposal_scope(self):
        request = ApprovalRequest(
            approval_request_id=uuid.uuid4(), requester_id=uuid.uuid4()
        )
        outside = AuditLog(metadata={"changed_fields": ["name"]})
        proposals.attribute_audit_entry(outside)
        self.assertIsNone(outside.approval_request_id)
        self.assertEqual(outside.metadata, {"changed_fields": ["name"]})

        inside = AuditLog(metadata={"changed_fields": ["name"]})
        with proposals.proposal_audit_scope(request):
            proposals.attribute_audit_entry(inside)
        self.assertEqual(inside.approval_request_id, request.approval_request_id)
        self.assertEqual(
            inside.metadata["approval_requester_id"], str(request.requester_id)
        )
        self.assertEqual(inside.metadata["changed_fields"], ["name"])

        unrelated_id = uuid.uuid4()
        linked = AuditLog(approval_request_id=unrelated_id, metadata=None)
        with proposals.proposal_audit_scope(request):
            proposals.attribute_audit_entry(linked)
        self.assertEqual(linked.approval_request_id, unrelated_id)
        self.assertIsNone(linked.metadata)

    def test_staleness_compares_the_stored_base_snapshot(self):
        request = ApprovalRequest(
            request_type="mpa",
            action="update",
            previous_snapshot={"name": "A", "location_description": "Old"},
        )
        proposals.ensure_not_stale(
            request, {"location_description": "Old", "name": "A"}
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            proposals.ensure_not_stale(
                request, {"name": "A", "location_description": "New"}
            )
        issue = raised.exception.result.errors[0]
        self.assertEqual(issue.code, "stale_proposal")
        self.assertEqual(issue.details["changed_fields"], ["location_description"])


class _Fixtures:
    def _create_users(self):
        admin_role = Role.objects.get(role_code="admin")
        staff_role = Role.objects.get(role_code="staff")
        self.admin_id, self.staff_id, self.other_staff_id = (
            uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        )
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) "
                "VALUES (%s, %s, %s, 'Proposal Admin', 'active'), "
                "(%s, %s, %s, 'Proposal Staff', 'active'), "
                "(%s, %s, %s, 'Other Proposal Staff', 'active')",
                [
                    self.admin_id, admin_role.role_id, f"{self.admin_id}@example.invalid",
                    self.staff_id, staff_role.role_id, f"{self.staff_id}@example.invalid",
                    self.other_staff_id, staff_role.role_id,
                    f"{self.other_staff_id}@example.invalid",
                ],
            )
        self.admin = User.objects.get(pk=self.admin_id)
        self.staff = User.objects.get(pk=self.staff_id)
        self.other_staff = User.objects.get(pk=self.other_staff_id)

    def _create_mpa(self):
        self.mpa_id = uuid.uuid4()
        self.component_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, status, location_description) "
                "VALUES (%s, 'Proposal Test MPA', 'marine sanctuary', 'active', 'Original location')",
                [self.mpa_id],
            )
            cursor.execute(
                "INSERT INTO mpa_spatial_components "
                "(spatial_component_id, mpa_id, name, component_type, status, display_order) "
                "VALUES (%s, %s, 'Proposal Test Component', 'reserve', 'active', 0)",
                [self.component_id, self.mpa_id],
            )


@unittest.skipUnless(DATABASE_TESTS, SKIP_REASON)
class ProposalFrameworkTests(_Fixtures, TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self._create_users()
        self._create_mpa()
        # Framework mechanics use a test-only stand-in for mpa/update; the
        # production operation is restored afterwards.
        self.registration = proposals.overridden_proposal_operation(LOCATION_PROPOSAL)
        self.registration.__enter__()

    def tearDown(self):
        self.registration.__exit__(None, None, None)
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    def _submit(self, payload=None, requester=None, **extra):
        return submit_approval_request(
            requester=requester or self.staff,
            request_type="mpa",
            action="update",
            proposed_payload=(
                {"location_description": "Proposed location"} if payload is None else payload
            ),
            target_mpa_id=self.mpa_id,
            reason="Correct the location text.",
            **extra,
        )

    def _location(self):
        return Mpa.objects.get(pk=self.mpa_id).location_description

    def test_submission_stores_payload_and_base_without_changing_domain(self):
        request = self._submit()

        self.assertEqual(request.status, "pending")
        self.assertEqual(request.requester_id, self.staff_id)
        self.assertEqual(request.target_mpa_id, self.mpa_id)
        self.assertEqual(request.target_entity_id, self.mpa_id)
        self.assertEqual(
            request.proposed_payload, {"location_description": "Proposed location"}
        )
        self.assertEqual(
            request.previous_snapshot["location_description"], "Original location"
        )
        self.assertEqual(self._location(), "Original location")
        self.assertTrue(
            Notification.objects.filter(
                request_id=request.pk,
                recipient_user_id=self.admin_id,
                notification_type="approval_submitted",
            ).exists()
        )
        self.assertFalse(
            AuditLog.objects.filter(mpa_id=self.mpa_id, action="mpa_metadata_updated").exists()
        )

    def test_invalid_payloads_are_rejected_at_submission(self):
        for payload in (
            {},
            {"location_description": ""},
            {"location_description": "x", "name": "Smuggled field"},
            {"location_description": "x" * 201},
        ):
            with self.subTest(payload=payload), self.assertRaises(ApprovalRequestConflict) as raised:
                self._submit(payload=payload)
            self.assertEqual(_issue_codes(raised.exception), ["approval_payload_invalid"])
        self.assertFalse(ApprovalRequest.objects.filter(target_mpa_id=self.mpa_id).exists())

    def test_reason_rule_and_duplicate_pending_rule(self):
        with registered_proposal_operation(
            dataclasses.replace(LOCATION_PROPOSAL, action="delete", reason_required=True)
        ):
            with self.assertRaises(ApprovalRequestConflict) as raised:
                submit_approval_request(
                    requester=self.staff,
                    request_type="mpa",
                    action="delete",
                    proposed_payload={"location_description": "x"},
                    target_mpa_id=self.mpa_id,
                    reason="  ",
                )
            self.assertEqual(_issue_codes(raised.exception), ["action_reason_required"])

        self._submit()
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit(requester=self.other_staff)
        self.assertEqual(_issue_codes(raised.exception), ["duplicate_pending_request"])

    def test_approval_applies_through_domain_command_with_attribution(self):
        request = self._submit()

        approved = approve_request(request.pk, self.admin, decision_note="Checked.")

        self.assertEqual(approved.status, "approved")
        self.assertEqual(approved.reviewer_id, self.admin_id)
        self.assertEqual(approved.requester_id, self.staff_id)
        self.assertEqual(approved.result_mpa_id, self.mpa_id)
        self.assertEqual(self._location(), "Proposed location")
        approved.refresh_from_db()
        self.assertEqual(
            approved.proposed_payload, {"location_description": "Proposed location"}
        )
        self.assertEqual(
            approved.previous_snapshot["location_description"], "Original location"
        )
        self.assertEqual(
            approved.approved_snapshot["location_description"], "Proposed location"
        )

        command_audit = AuditLog.objects.get(
            mpa_id=self.mpa_id, action="mpa_metadata_updated"
        )
        self.assertEqual(command_audit.actor_user_id, self.admin_id)
        self.assertEqual(command_audit.approval_request_id, request.pk)
        self.assertEqual(command_audit.metadata["approval_requester_id"], str(self.staff_id))
        self.assertEqual(command_audit.metadata["changed_fields"], ["location_description"])

        decision_audit = AuditLog.objects.get(
            approval_request_id=request.pk, action="approval_request_approved"
        )
        self.assertEqual(decision_audit.actor_user_id, self.admin_id)
        self.assertEqual(decision_audit.metadata["requester_id"], str(self.staff_id))
        self.assertEqual(decision_audit.metadata["reviewer_id"], str(self.admin_id))
        self.assertEqual(
            decision_audit.metadata["previous_snapshot"]["location_description"],
            "Original location",
        )
        self.assertTrue(
            Notification.objects.filter(
                request_id=request.pk,
                recipient_user_id=self.staff_id,
                notification_type="approval_approved",
            ).exists()
        )

        # Attribution is scoped to the approval: later writes are not linked.
        update_mpa(mpa_id=self.mpa_id, actor=self.admin, location_description="Later")
        later = AuditLog.objects.filter(
            mpa_id=self.mpa_id, action="mpa_metadata_updated"
        ).exclude(pk=command_audit.pk).get()
        self.assertIsNone(later.approval_request_id)
        self.assertNotIn("approval_requester_id", later.metadata)

    def test_stale_proposal_cannot_be_approved(self):
        request = self._submit()
        update_mpa(
            mpa_id=self.mpa_id, actor=self.admin, location_description="Changed by Admin"
        )

        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin)

        self.assertEqual(_issue_codes(raised.exception), ["stale_proposal"])
        self.assertIn(
            "location_description",
            raised.exception.result.errors[0].details["changed_fields"],
        )
        request.refresh_from_db()
        self.assertEqual(request.status, "pending")
        self.assertEqual(self._location(), "Changed by Admin")
        self.assertFalse(
            AuditLog.objects.filter(approval_request_id=request.pk).exists()
        )

    def test_payload_is_revalidated_at_approval(self):
        request = self._submit()
        ApprovalRequest.objects.filter(pk=request.pk).update(
            proposed_payload={"location_description": "x", "name": "Unvalidated"}
        )

        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin)

        self.assertEqual(_issue_codes(raised.exception), ["proposal_revalidation_conflict"])
        request.refresh_from_db()
        self.assertEqual(request.status, "pending")
        mpa = Mpa.objects.get(pk=self.mpa_id)
        self.assertEqual(mpa.name, "Proposal Test MPA")
        self.assertEqual(mpa.location_description, "Original location")

    def test_failure_while_applying_rolls_back_domain_and_request(self):
        request = self._submit()
        self.registration.__exit__(None, None, None)
        self.registration = proposals.overridden_proposal_operation(
            dataclasses.replace(LOCATION_PROPOSAL, apply=_failing_apply)
        )
        self.registration.__enter__()

        with self.assertRaises(RuntimeError):
            approve_request(request.pk, self.admin)

        request.refresh_from_db()
        self.assertEqual(request.status, "pending")
        self.assertIsNone(request.reviewer_id)
        self.assertEqual(self._location(), "Original location")
        self.assertFalse(AuditLog.objects.filter(mpa_id=self.mpa_id).exists())
        self.assertFalse(
            Notification.objects.filter(
                request_id=request.pk, recipient_user_id=self.staff_id
            ).exists()
        )

    def test_rejection_preserves_payload_and_domain_record(self):
        request = self._submit()
        # A proposal stays rejectable even if it no longer validates.
        ApprovalRequest.objects.filter(pk=request.pk).update(
            proposed_payload={"location_description": ""}
        )

        rejected = reject_request(request.pk, self.admin, "  Location is not supported by the source.  ")

        self.assertEqual(rejected.status, "rejected")
        self.assertEqual(rejected.reviewer_id, self.admin_id)
        self.assertEqual(
            rejected.rejection_reason, "Location is not supported by the source."
        )
        rejected.refresh_from_db()
        self.assertEqual(rejected.proposed_payload, {"location_description": ""})
        self.assertEqual(
            rejected.previous_snapshot["location_description"], "Original location"
        )
        self.assertIsNone(rejected.approved_snapshot)
        self.assertIsNone(rejected.result_mpa_id)
        self.assertEqual(self._location(), "Original location")
        self.assertFalse(
            AuditLog.objects.filter(mpa_id=self.mpa_id, action="mpa_metadata_updated").exists()
        )
        decision_audit = AuditLog.objects.get(
            approval_request_id=request.pk, action="approval_request_rejected"
        )
        self.assertEqual(decision_audit.metadata["requester_id"], str(self.staff_id))
        self.assertEqual(
            decision_audit.metadata["previous_snapshot"]["location_description"],
            "Original location",
        )
        notification = Notification.objects.get(
            request_id=request.pk, recipient_user_id=self.staff_id
        )
        self.assertEqual(notification.notification_type, "approval_rejected")
        self.assertEqual(
            notification.rejection_reason, "Location is not supported by the source."
        )

    def test_only_admin_decides_and_verification_metadata_needs_opt_in(self):
        request = self._submit()
        with self.assertRaises(ApprovalPermissionError):
            approve_request(request.pk, self.other_staff)
        with self.assertRaises(ApprovalPermissionError):
            reject_request(request.pk, self.staff, "Self rejection.")
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin, source_checked=True)
        self.assertEqual(_issue_codes(raised.exception), ["approval_payload_unsupported"])
        request.refresh_from_db()
        self.assertEqual(request.status, "pending")
        self.assertEqual(self._location(), "Original location")

    def test_api_submission_detail_decision_and_error_statuses(self):
        staff = APIClient()
        staff.force_authenticate(self.staff)
        admin = APIClient()
        admin.force_authenticate(self.admin)

        invalid = staff.post(
            "/api/v1/approvals/",
            {
                "request_type": "mpa",
                "action": "update",
                "target_mpa_id": str(self.mpa_id),
                "proposed_payload": {"location_description": ""},
            },
            format="json",
        )
        self.assertEqual(invalid.status_code, 400, invalid.content)
        self.assertEqual(invalid.data["issues"][0]["code"], "approval_payload_invalid")
        self.assertFalse(ApprovalRequest.objects.filter(target_mpa_id=self.mpa_id).exists())

        created = staff.post(
            "/api/v1/approvals/",
            {
                "request_type": "mpa",
                "action": "update",
                "target_mpa_id": str(self.mpa_id),
                "proposed_payload": {"location_description": "Proposed location"},
                "reason": "Correct the location text.",
            },
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        request_id = created.data["approval_request_id"]
        self.assertNotIn("proposed_payload", created.data)

        detail = staff.get(f"/api/v1/approvals/{request_id}/")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(
            detail.data["proposed_payload"], {"location_description": "Proposed location"}
        )
        self.assertEqual(
            staff.post(f"/api/v1/approvals/{request_id}/approve/", {}, format="json").status_code,
            403,
        )
        self.assertEqual(self._location(), "Original location")

        update_mpa(mpa_id=self.mpa_id, actor=self.admin, location_description="Admin edit")
        stale = admin.post(f"/api/v1/approvals/{request_id}/approve/", {}, format="json")
        self.assertEqual(stale.status_code, 409, stale.content)
        self.assertEqual(stale.data["issues"][0]["code"], "stale_proposal")

        rejected = admin.post(
            f"/api/v1/approvals/{request_id}/reject/",
            {"reason": "Superseded by a newer record."},
            format="json",
        )
        self.assertEqual(rejected.status_code, 200, rejected.content)
        self.assertEqual(rejected.data["status"], "rejected")
        self.assertEqual(self._location(), "Admin edit")


@unittest.skipUnless(DATABASE_TESTS, SKIP_REASON)
class TargetOnlyWorkflowCompatibilityTests(_Fixtures, TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self._create_users()
        self._create_mpa()

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    def test_unregistered_payload_requests_remain_unsupported(self):
        # mpa/delete has no registered proposal operation in Phase 2B.
        self.assertIsNone(proposals.get_proposal_operation("mpa", "delete"))
        with self.assertRaises(UnsupportedApprovalOperation):
            submit_approval_request(
                requester=self.staff,
                request_type="mpa",
                action="delete",
                proposed_payload={"location_description": "x"},
                target_mpa_id=self.mpa_id,
            )
        now = timezone.now()
        orphan = ApprovalRequest.objects.create(
            approval_request_id=uuid.uuid4(),
            request_type="mpa",
            action="delete",
            requester_id=self.staff_id,
            status="pending",
            target_entity_type="mpa",
            target_entity_id=self.mpa_id,
            proposed_payload={"location_description": "x"},
            submitted_at=now,
            created_at=now,
            updated_at=now,
            target_mpa_id=self.mpa_id,
        )
        with self.assertRaises(UnsupportedApprovalOperation):
            approve_request(orphan.pk, self.admin)
        with self.assertRaises(UnsupportedApprovalOperation):
            reject_request(orphan.pk, self.admin, "No handler.")
        orphan.refresh_from_db()
        self.assertEqual(orphan.status, "pending")

    def test_lifecycle_requests_keep_target_only_contract(self):
        with self.assertRaises(UnsupportedApprovalOperation):
            submit_approval_request(
                requester=self.staff,
                request_type="mpa",
                action="archive",
                proposed_payload={"status": "archived"},
                target_mpa_id=self.mpa_id,
                reason="Archive.",
            )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            submit_approval_request(
                requester=self.staff,
                request_type="mpa",
                action="archive",
                target_mpa_id=self.mpa_id,
                target_ordinance_id=uuid.uuid4(),
                reason="Archive.",
            )
        self.assertEqual(_issue_codes(raised.exception), ["approval_target_mismatch"])

        request = submit_approval_request(
            requester=self.staff,
            request_type="mpa",
            action="archive",
            target_mpa_id=self.mpa_id,
            reason="Archive the MPA.",
        )
        approved = approve_request(request.pk, self.admin)
        self.assertEqual(approved.status, "approved")
        self.assertEqual(Mpa.objects.get(pk=self.mpa_id).status, "archived")
        audit = AuditLog.objects.get(
            approval_request_id=request.pk, action="approval_request_approved"
        )
        self.assertEqual(audit.metadata["requester_id"], str(self.staff_id))
        self.assertEqual(audit.metadata["reviewer_id"], str(self.admin_id))


@unittest.skipUnless(DATABASE_TESTS, SKIP_REASON)
class BoundaryDraftOwnershipTests(_Fixtures, TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self._create_users()
        self._create_mpa()
        self.draft = create_boundary_draft(
            component_id=self.component_id,
            actor=self.staff,
            geometry=GEOMETRY,
            declared_area_ha="4.0000",
        )

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    def _update(self, actor, area="5.0000"):
        return update_boundary_draft(
            boundary_version_id=self.draft.boundary_version_id,
            actor=actor,
            declared_area_ha=area,
            fields_present={"declared_area_ha"},
        )

    def _assert_unchanged(self):
        self.draft.refresh_from_db()
        self.assertEqual(self.draft.status, "draft")
        self.assertEqual(str(self.draft.declared_area_ha), "4.0000")
        self.assertFalse(
            ApprovalRequest.objects.filter(
                target_boundary_version_id=self.draft.boundary_version_id
            ).exists()
        )

    def test_other_staff_cannot_edit_or_submit_a_draft(self):
        with self.assertRaises(BoundaryDraftPermissionError):
            self._update(self.other_staff)
        with self.assertRaises(BoundaryDraftPermissionError):
            submit_boundary_draft(
                boundary_version_id=self.draft.boundary_version_id,
                requester=self.other_staff,
            )
        self._assert_unchanged()

    def test_creator_and_admin_can_edit_and_creator_can_submit(self):
        self.assertEqual(str(self._update(self.staff, "5.0000").declared_area_ha), "5.0000")
        self.assertEqual(str(self._update(self.admin, "6.0000").declared_area_ha), "6.0000")

        version, request = submit_boundary_draft(
            boundary_version_id=self.draft.boundary_version_id,
            requester=self.staff,
        )
        self.assertEqual(version.status, "pending")
        self.assertEqual(request.requester_id, self.staff_id)

    def test_admin_can_submit_another_users_draft(self):
        version, request = submit_boundary_draft(
            boundary_version_id=self.draft.boundary_version_id,
            requester=self.admin,
        )
        self.assertEqual(version.status, "pending")
        self.assertEqual(request.requester_id, self.admin_id)

    def test_draft_without_creator_is_admin_only(self):
        MpaComponentBoundaryVersion.objects.filter(
            pk=self.draft.boundary_version_id
        ).update(created_by=None)
        with self.assertRaises(BoundaryDraftPermissionError):
            self._update(self.staff)
        with self.assertRaises(BoundaryDraftPermissionError):
            submit_boundary_draft(
                boundary_version_id=self.draft.boundary_version_id,
                requester=self.staff,
            )
        self._assert_unchanged()
        self.assertEqual(str(self._update(self.admin).declared_area_ha), "5.0000")

    def test_inactive_creator_and_unknown_actor_are_denied(self):
        User.objects.filter(pk=self.staff_id).update(status="inactive")
        with self.assertRaises(BoundaryDraftPermissionError):
            self._update(self.staff)
        with self.assertRaises(BoundaryDraftPermissionError):
            self._update(User(user_id=uuid.uuid4()))
        self._assert_unchanged()

    def test_api_returns_403_for_non_owner_staff(self):
        client = APIClient()
        client.force_authenticate(self.other_staff)
        path = f"/api/v1/boundaries/{self.draft.boundary_version_id}/"

        patch = client.patch(path, {"declared_area_ha": "9.0000"}, format="json")
        submit = client.post(f"{path}submit/", {}, format="json")

        self.assertEqual(patch.status_code, 403, patch.content)
        self.assertEqual(patch.data["code"], "boundary_draft_permission_denied")
        self.assertEqual(submit.status_code, 403, submit.content)
        self.assertEqual(submit.data["code"], "boundary_draft_permission_denied")
        self._assert_unchanged()

        owner = APIClient()
        owner.force_authenticate(self.staff)
        allowed = owner.patch(path, {"declared_area_ha": "4.5000"}, format="json")
        self.assertEqual(allowed.status_code, 200, allowed.content)
