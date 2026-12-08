"""Phase 2B B2: mpa/update, mpa_component/create and mpa_component/update proposals."""

import datetime
import decimal
import os
import unittest
import uuid
from unittest.mock import patch

from django.core.cache import cache
from django.db import connection, transaction
from django.test import TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.public_cache import PUBLIC_MPA_CACHE_KEY
from apps.domain.models import (
    ApprovalRequest,
    AuditLog,
    Mpa,
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    Notification,
    Ordinance,
    Role,
    User,
)
from apps.domain.services.approvals import (
    approve_request,
    reject_request,
    submit_approval_request,
)
from apps.domain.services.approvals.errors import (
    ApprovalPermissionError,
    ApprovalRequestConflict,
)
from apps.domain.services.approvals.mpa_operations import (
    component_record_snapshot,
    mpa_record_snapshot,
)
from apps.domain.services.errors import DomainValidationError, SpatialValidationError
from apps.domain.services.mpas import update_mpa
from apps.domain.services.spatial_components import update_spatial_component

DATABASE_TESTS = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
INVALIDATE = "apps.domain.services.approvals.decisions.invalidate_public_cache_on_commit"

PARENT_WKT = "MULTIPOLYGON(((121 9, 122 9, 122 10, 121 10, 121 9)))"
CHILD_WKT = "MULTIPOLYGON(((121.1 9.1, 121.4 9.1, 121.4 9.4, 121.1 9.4, 121.1 9.1)))"
SIBLING_WKT = "MULTIPOLYGON(((122.5 9, 123 9, 123 9.5, 122.5 9.5, 122.5 9)))"


def _codes(exc):
    return [issue.code for issue in exc.result.errors]


@unittest.skipUnless(
    DATABASE_TESTS,
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class MpaComponentProposalTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self.now = timezone.now()
        self._create_fixtures()

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)
        cache.clear()

    # --- fixtures ---------------------------------------------------------

    def _create_fixtures(self):
        admin_role = Role.objects.get(role_code="admin")
        staff_role = Role.objects.get(role_code="staff")
        self.admin_id, self.staff_id, self.other_staff_id = (
            uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        )
        self.mpa_id, self.other_mpa_id = uuid.uuid4(), uuid.uuid4()
        self.parent_id, self.child_id, self.sibling_id, self.foreign_id = (
            uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        )
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'B2 Admin', 'active'), "
                "(%s, %s, %s, 'B2 Staff', 'active'), "
                "(%s, %s, %s, 'B2 Other Staff', 'active')",
                [
                    self.admin_id, admin_role.role_id, f"{self.admin_id}@example.invalid",
                    self.staff_id, staff_role.role_id, f"{self.staff_id}@example.invalid",
                    self.other_staff_id, staff_role.role_id,
                    f"{self.other_staff_id}@example.invalid",
                ],
            )
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, short_name, mpa_type, sitio, barangay, "
                "municipality, province, declared_area_ha, location_description, "
                "date_established, public_description, public_history, status) VALUES "
                "(%s, 'B2 Marine Sanctuary', 'B2MS', 'marine sanctuary', 'Sitio Uno', "
                "'Barangay Dos', 'Puerto Princesa', 'Palawan', 10.2500, 'Original location', "
                "'2001-02-03', 'Original public text', 'Original history', 'active'), "
                "(%s, 'B2 Other MPA', NULL, 'marine reserve', NULL, NULL, NULL, NULL, NULL, "
                "NULL, NULL, NULL, NULL, 'active')",
                [self.mpa_id, self.other_mpa_id],
            )
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, "
                "parent_component_id, name, component_type, zone_name, site_name, "
                "boundary_description, status, display_order) VALUES "
                "(%s, %s, NULL, 'Parent Reserve', 'reserve', 'Zone P', 'Site P', 'Parent text', 'active', 0), "
                "(%s, %s, %s, 'Child Sanctuary', 'sanctuary', 'Zone C', 'Site C', 'Child text', 'active', 1), "
                "(%s, %s, NULL, 'Sibling Reef', 'reef', NULL, NULL, NULL, 'active', 2), "
                "(%s, %s, NULL, 'Foreign Reserve', 'reserve', NULL, NULL, NULL, 'active', 0)",
                [
                    self.parent_id, self.mpa_id,
                    self.child_id, self.mpa_id, self.parent_id,
                    self.sibling_id, self.mpa_id,
                    self.foreign_id, self.other_mpa_id,
                ],
            )
        for component_id, wkt in (
            (self.parent_id, PARENT_WKT),
            (self.child_id, CHILD_WKT),
            (self.sibling_id, SIBLING_WKT),
        ):
            self._insert_current_boundary(component_id, wkt)
        self.ordinance_id, self.unlinked_ordinance_id = uuid.uuid4(), uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body, "
                "legal_status) VALUES "
                "(%s, 'B2-ORD-1', 'Establishing ordinance', 'City Council', 'active'), "
                "(%s, 'B2-ORD-2', 'Other MPA ordinance', 'City Council', 'active')",
                [self.ordinance_id, self.unlinked_ordinance_id],
            )
            cursor.execute(
                "INSERT INTO ordinance_mpas (ordinance_id, mpa_id, relationship_scope, is_primary) "
                "VALUES (%s, %s, 'primary', true), (%s, %s, 'primary', true)",
                [self.ordinance_id, self.mpa_id, self.unlinked_ordinance_id, self.other_mpa_id],
            )
        self.admin = User.objects.get(pk=self.admin_id)
        self.staff = User.objects.get(pk=self.staff_id)
        self.other_staff = User.objects.get(pk=self.other_staff_id)

    def _insert_current_boundary(self, component_id, wkt):
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions (boundary_version_id, "
                "spatial_component_id, geometry, status, verification_status, verified_by, "
                "verified_at, created_at, updated_at) VALUES "
                "(%s, %s, ST_GeomFromText(%s, 4326), 'current', 'verified', %s, %s, %s, %s)",
                [uuid.uuid4(), component_id, wkt, self.admin_id, self.now, self.now, self.now],
            )

    def _boundary_state(self):
        return sorted(
            MpaComponentBoundaryVersion.objects.values_list(
                "boundary_version_id", "spatial_component_id", "status", "verification_status"
            ),
            key=lambda row: str(row[0]),
        )

    def _domain_state(self):
        return {
            "mpas": {
                str(mpa.mpa_id): mpa_record_snapshot(mpa)
                for mpa in Mpa.objects.filter(pk__in=(self.mpa_id, self.other_mpa_id))
            },
            "components": {
                str(component.spatial_component_id): component_record_snapshot(component)
                for component in MpaSpatialComponent.objects.filter(
                    mpa_id__in=(self.mpa_id, self.other_mpa_id)
                )
            },
            "boundaries": self._boundary_state(),
        }

    def _public_names(self):
        cache.clear()
        response = APIClient().get("/api/v1/public/mpas/")
        self.assertEqual(response.status_code, 200, response.content)
        return {item["id"]: item["name"] for item in response.json()}

    def _submit(self, request_type, action, payload, requester=None, **targets):
        return submit_approval_request(
            requester=requester or self.staff,
            request_type=request_type,
            action=action,
            proposed_payload=payload,
            reason="Field correction.",
            **targets,
        )

    def _mpa_update(self, payload=None, **kwargs):
        return self._submit(
            "mpa",
            "update",
            payload or {"location_description": "Proposed location"},
            target_mpa_id=self.mpa_id,
            **kwargs,
        )

    def _component_create(self, payload=None, **kwargs):
        return self._submit(
            "mpa_component",
            "create",
            payload
            or {
                "name": "New Buffer",
                "component_type": "buffer",
                "parent_component_id": str(self.parent_id),
                "display_order": 5,
            },
            target_mpa_id=self.mpa_id,
            **kwargs,
        )

    def _component_update(self, payload, component_id=None, **kwargs):
        return self._submit(
            "mpa_component",
            "update",
            payload,
            target_spatial_component_id=component_id or self.child_id,
            **kwargs,
        )

    # --- pending / rejected never change official records -----------------

    def test_pending_and_rejected_proposals_leave_domain_and_public_map_unchanged(self):
        public_before = self._public_names()
        self.assertEqual(public_before.get(str(self.mpa_id)), "B2 Marine Sanctuary")
        state_before = self._domain_state()

        requests = [
            self._mpa_update(
                {
                    "name": "Renamed by Staff",
                    "declared_area_ha": "99.0000",
                    "declared_area_source": {
                        "justification": "Survey report revision.",
                        "source_reference": "Field survey report 2026, p. 4",
                    },
                }
            ),
            self._component_create(),
            self._component_update({"name": "Renamed Child", "parent_component_id": None}),
        ]

        self.assertEqual(self._domain_state(), state_before)
        self.assertEqual(self._public_names(), public_before)
        for request in requests:
            self.assertEqual(request.status, "pending")

        for request in requests:
            reject_request(request.pk, self.admin, "Not supported by the source.")

        self.assertEqual(self._domain_state(), state_before)
        self.assertEqual(self._public_names(), public_before)
        for request in requests:
            request.refresh_from_db()
            self.assertEqual(request.status, "rejected")
            self.assertIsNone(request.result_mpa_id)
            self.assertIsNone(request.result_spatial_component_id)
            self.assertIsNone(request.approved_snapshot)
            self.assertTrue(request.proposed_payload)
        self.assertFalse(
            AuditLog.objects.filter(
                action__in=(
                    "mpa_metadata_updated",
                    "spatial_component_created",
                    "spatial_component_metadata_updated",
                )
            ).exists()
        )

    # --- mpa/update -------------------------------------------------------

    def test_mpa_update_approval_applies_typed_fields_with_attribution(self):
        request = self._mpa_update(
            {
                "name": "B2 Marine Sanctuary (Revised)",
                "declared_area_ha": "12.5000",
                "date_established": "2002-03-04",
                "public_description": "Revised public text",
                "declared_area_source": {
                    "justification": "Section 2 states 12.5 hectares.",
                    "source_ordinance_id": str(self.ordinance_id),
                },
            }
        )
        self.assertEqual(request.previous_snapshot["declared_area_ha"], "10.2500")
        self.assertEqual(request.previous_snapshot["date_established"], "2001-02-03")

        approved = approve_request(request.pk, self.admin, decision_note="Matches ordinance.")

        mpa = Mpa.objects.get(pk=self.mpa_id)
        self.assertEqual(mpa.name, "B2 Marine Sanctuary (Revised)")
        self.assertEqual(mpa.declared_area_ha, decimal.Decimal("12.5000"))
        self.assertEqual(mpa.date_established, datetime.date(2002, 3, 4))
        self.assertEqual(mpa.public_description, "Revised public text")
        self.assertEqual(mpa.location_description, "Original location")
        self.assertEqual(approved.status, "approved")
        self.assertEqual(approved.result_mpa_id, self.mpa_id)
        approved.refresh_from_db()
        self.assertEqual(approved.approved_snapshot["declared_area_ha"], "12.5000")
        self.assertEqual(approved.approved_snapshot["date_established"], "2002-03-04")

        command_audit = AuditLog.objects.get(mpa_id=self.mpa_id, action="mpa_metadata_updated")
        self.assertEqual(command_audit.actor_user_id, self.admin_id)
        self.assertEqual(command_audit.approval_request_id, request.pk)
        self.assertEqual(command_audit.metadata["approval_requester_id"], str(self.staff_id))
        decision = AuditLog.objects.get(
            approval_request_id=request.pk, action="approval_request_approved"
        )
        self.assertEqual(decision.entity_id, self.mpa_id)
        self.assertEqual(decision.metadata["requester_id"], str(self.staff_id))
        self.assertTrue(
            Notification.objects.filter(
                request_id=request.pk,
                recipient_user_id=self.staff_id,
                notification_type="approval_approved",
            ).exists()
        )
        self.assertEqual(
            self._public_names()[str(self.mpa_id)], "B2 Marine Sanctuary (Revised)"
        )

    def test_mpa_update_submission_rules(self):
        for payload, code in (
            ({"status": "archived"}, "approval_payload_invalid"),
            ({"name": "   "}, "approval_payload_invalid"),
            ({"declared_area_ha": "-1"}, "approval_payload_invalid"),
        ):
            with self.subTest(payload=payload), self.assertRaises(ApprovalRequestConflict) as raised:
                self._mpa_update(payload)
            self.assertEqual(_codes(raised.exception), [code])
        with self.assertRaises(DomainValidationError) as raised:
            self._mpa_update({"mpa_type": "not-a-type"})
        self.assertEqual(_codes(raised.exception), ["mpa_type_unsupported"])
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit(
                "mpa",
                "update",
                {"name": "x"},
                target_mpa_id=self.mpa_id,
                target_spatial_component_id=self.child_id,
            )
        self.assertEqual(_codes(raised.exception), ["approval_target_mismatch"])

        self._mpa_update()
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._mpa_update({"name": "Another"}, requester=self.other_staff)
        self.assertEqual(_codes(raised.exception), ["duplicate_pending_request"])

        Mpa.objects.filter(pk=self.other_mpa_id).update(status="archived", archived_at=self.now)
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit("mpa", "update", {"name": "x"}, target_mpa_id=self.other_mpa_id)
        self.assertEqual(_codes(raised.exception), ["mpa_not_active_conflict"])
        self.assertFalse(ApprovalRequest.objects.filter(target_mpa_id=self.other_mpa_id).exists())

    def test_pol01_classification_policy_for_staff_proposals(self):
        # The fixture MPA holds the earlier classification "marine sanctuary".
        # A new proposal may not assign an earlier classification to another MPA...
        with self.assertRaises(DomainValidationError) as raised:
            self._submit("mpa", "update", {"mpa_type": "marine sanctuary"}, target_mpa_id=self.other_mpa_id)
        self.assertEqual(_codes(raised.exception), ["mpa_type_unsupported"])
        self.assertEqual(
            raised.exception.result.errors[0].details["supported_values"],
            ["locally-managed", "nipas-seascape"],
        )
        self.assertFalse(ApprovalRequest.objects.filter(target_mpa_id=self.other_mpa_id).exists())
        # ...but an unrelated change keeps the recorded earlier value, and is approved unchanged.
        unrelated = self._mpa_update({"location_description": "Corrected location"})
        approve_request(unrelated.pk, self.admin)
        mpa = Mpa.objects.get(pk=self.mpa_id)
        self.assertEqual(mpa.mpa_type, "marine sanctuary", "never rewritten or converted")
        self.assertEqual(mpa.location_description, "Corrected location")
        # An authorized correction to an adopted classification remains possible through the same workflow.
        correction = self._mpa_update({"mpa_type": "locally-managed"})
        approve_request(correction.pk, self.admin)
        self.assertEqual(Mpa.objects.get(pk=self.mpa_id).mpa_type, "locally-managed")
        correction.refresh_from_db()
        self.assertEqual(correction.previous_snapshot["mpa_type"], "marine sanctuary", "the earlier value stays traceable")

    def test_pol01_pending_proposal_from_before_the_policy_is_not_invalidated(self):
        from apps.domain.services.mpas import previously_submitted_request_rules

        # Emulate a proposal stored before the policy: it was validated under the earlier rules.
        with previously_submitted_request_rules():
            pending = self._submit("mpa", "update", {"mpa_type": "marine sanctuary"}, target_mpa_id=self.other_mpa_id)
        self.assertEqual(pending.status, "pending")
        approved = approve_request(pending.pk, self.admin)
        self.assertEqual(approved.status, "approved")
        self.assertEqual(Mpa.objects.get(pk=self.other_mpa_id).mpa_type, "marine sanctuary")
        # The allowance is scoped to approval: a direct new assignment is still refused afterwards.
        with self.assertRaises(DomainValidationError) as raised:
            update_mpa(mpa_id=self.other_mpa_id, actor=self.admin, mpa_type="marine reserve")
        self.assertEqual(_codes(raised.exception), ["mpa_type_unsupported"])
        # Unknown values are never accepted, even under the earlier rules.
        with previously_submitted_request_rules(), self.assertRaises(DomainValidationError):
            update_mpa(mpa_id=self.other_mpa_id, actor=self.admin, mpa_type="not-a-type")

    def test_pol05_future_establishment_date_in_staff_update_proposals(self):
        today = timezone.localdate()
        tomorrow = today + datetime.timedelta(days=1)
        # Submission: a future date is refused and no request is stored.
        requests_before = ApprovalRequest.objects.count()
        with self.assertRaises(DomainValidationError) as raised:
            self._mpa_update({"date_established": tomorrow.isoformat()})
        self.assertEqual(_codes(raised.exception), ["mpa_date_established_future"])
        self.assertEqual(ApprovalRequest.objects.count(), requests_before)

        # Approval revalidates: a proposal stored while its date was still valid is refused once the date is
        # in the future relative to the approval day (emulated by submitting with an earlier "today").
        with patch("django.utils.timezone.localdate", return_value=tomorrow + datetime.timedelta(days=1)):
            pending = self._mpa_update({"date_established": (tomorrow + datetime.timedelta(days=1)).isoformat()})
        with self.assertRaises(DomainValidationError) as raised:
            approve_request(pending.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["mpa_date_established_future"])
        pending.refresh_from_db()
        self.assertEqual(pending.status, "pending", "refused, not silently approved or rewritten")
        before = Mpa.objects.get(pk=self.mpa_id).date_established
        reject_request(pending.pk, self.admin, "Future establishment date.")
        self.assertEqual(Mpa.objects.get(pk=self.mpa_id).date_established, before)

        # Past and today are approved.
        for value in (datetime.date(2012, 5, 14), today):
            request = self._mpa_update({"date_established": value.isoformat()})
            approve_request(request.pk, self.admin)
            self.assertEqual(Mpa.objects.get(pk=self.mpa_id).date_established, value)

        # A record that already holds a later date keeps it through an unrelated proposal; it is never rewritten.
        held = today + datetime.timedelta(days=30)
        Mpa.objects.filter(pk=self.mpa_id).update(date_established=held)
        unrelated = self._mpa_update({"location_description": "Corrected location"})
        approve_request(unrelated.pk, self.admin)
        self.assertEqual(Mpa.objects.get(pk=self.mpa_id).date_established, held)
        # Clearing it (missing is valid) or correcting it to a past date remains possible.
        cleared = self._mpa_update({"date_established": None})
        approve_request(cleared.pk, self.admin)
        self.assertIsNone(Mpa.objects.get(pk=self.mpa_id).date_established)

        # Admin direct modification through the service is held to the same rule.
        with self.assertRaises(DomainValidationError) as raised:
            update_mpa(mpa_id=self.mpa_id, actor=self.admin, date_established=tomorrow)
        self.assertEqual(_codes(raised.exception), ["mpa_date_established_future"])
        self.assertIsNone(Mpa.objects.get(pk=self.mpa_id).date_established)

    def test_mpa_update_is_refused_when_stale_or_archived_after_submission(self):
        stale = self._mpa_update()
        update_mpa(mpa_id=self.mpa_id, actor=self.admin, public_history="Edited directly")
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(stale.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["stale_proposal"])
        self.assertIn("public_history", raised.exception.result.errors[0].details["changed_fields"])
        reject_request(stale.pk, self.admin, "Stale.")

        archived = self._mpa_update({"name": "Too late"})
        Mpa.objects.filter(pk=self.mpa_id).update(status="archived", archived_at=self.now)
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(archived.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["mpa_not_active_conflict"])
        archived.refresh_from_db()
        self.assertEqual(archived.status, "pending")
        self.assertEqual(Mpa.objects.get(pk=self.mpa_id).name, "B2 Marine Sanctuary")

    # --- mpa_component/create ---------------------------------------------

    def test_component_create_approval_creates_component_and_result_reference(self):
        request = self._component_create()
        self.assertIsNone(request.target_spatial_component_id)
        self.assertEqual(request.previous_snapshot["parent"]["spatial_component_id"], str(self.parent_id))
        self.assertEqual(
            MpaSpatialComponent.objects.filter(mpa_id=self.mpa_id).count(), 3
        )

        approved = approve_request(request.pk, self.admin)

        component = MpaSpatialComponent.objects.get(pk=approved.result_spatial_component_id)
        self.assertEqual(component.mpa_id, self.mpa_id)
        self.assertEqual(component.parent_component_id, self.parent_id)
        self.assertEqual(component.name, "New Buffer")
        self.assertEqual(component.status, "active")
        self.assertFalse(
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=component.spatial_component_id
            ).exists()
        )
        approved.refresh_from_db()
        self.assertEqual(
            approved.approved_snapshot["spatial_component_id"],
            str(component.spatial_component_id),
        )
        decision = AuditLog.objects.get(
            approval_request_id=request.pk, action="approval_request_approved"
        )
        self.assertEqual(decision.entity_id, component.spatial_component_id)
        self.assertEqual(decision.target_label, "New Buffer")
        created_audit = AuditLog.objects.get(action="spatial_component_created")
        self.assertEqual(created_audit.approval_request_id, request.pk)
        self.assertEqual(created_audit.actor_user_id, self.admin_id)
        notification = Notification.objects.get(
            request_id=request.pk, recipient_user_id=self.staff_id
        )
        self.assertEqual(notification.spatial_component_id, component.spatial_component_id)

    def test_component_create_validation_duplicates_and_revalidation(self):
        with self.assertRaises(DomainValidationError) as raised:
            self._component_create(
                {
                    "name": "Cross MPA",
                    "component_type": "zone",
                    "parent_component_id": str(self.foreign_id),
                    "display_order": 1,
                }
            )
        self.assertIn("parent_mpa_mismatch", _codes(raised.exception))
        with self.assertRaises(DomainValidationError) as raised:
            self._component_create(
                {"name": "Bad type", "component_type": "volcano", "display_order": 1}
            )
        self.assertEqual(_codes(raised.exception), ["component_type_unsupported"])

        request = self._component_create()
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._component_create(
                {
                    "name": "  new BUFFER ",
                    "component_type": "zone",
                    "parent_component_id": str(self.parent_id),
                    "display_order": 9,
                },
                requester=self.other_staff,
            )
        self.assertEqual(_codes(raised.exception), ["duplicate_pending_request"])
        # Same name under a different parent is a different proposal.
        self._component_create(
            {"name": "New Buffer", "component_type": "buffer", "display_order": 6}
        )

        # Parent retired after submission: approval re-validates and refuses.
        MpaSpatialComponent.objects.filter(pk=self.parent_id).update(
            status="retired", retired_at=self.now, retired_by=self.admin_id,
            retirement_reason="Test retirement.",
        )
        with self.assertRaises(DomainValidationError) as raised:
            approve_request(request.pk, self.admin)
        self.assertIn("parent_component_inactive", _codes(raised.exception))
        request.refresh_from_db()
        self.assertEqual(request.status, "pending")
        self.assertEqual(
            MpaSpatialComponent.objects.filter(mpa_id=self.mpa_id, name="New Buffer").count(), 0
        )

    def test_component_create_injected_cross_mpa_parent_is_refused_at_approval(self):
        request = self._component_create()
        ApprovalRequest.objects.filter(pk=request.pk).update(
            proposed_payload={
                "name": "New Buffer",
                "component_type": "buffer",
                "parent_component_id": str(self.foreign_id),
                "display_order": 5,
            }
        )
        with self.assertRaises(DomainValidationError) as raised:
            approve_request(request.pk, self.admin)
        self.assertIn("parent_mpa_mismatch", _codes(raised.exception))
        self.assertFalse(MpaSpatialComponent.objects.filter(name="New Buffer").exists())

    # --- public visibility impact (Option D) -------------------------------

    def _ack(self, mpa_id=None):
        return {"mpa_id": mpa_id or self.mpa_id}

    def _top_level_create(self, name="Outer Buffer", **kwargs):
        return self._component_create(
            {"name": name, "component_type": "buffer", "display_order": 7}, **kwargs
        )

    def test_hiding_a_public_mpa_requires_a_matching_acknowledgement(self):
        # Existing publication rule: every active top-level component needs an
        # eligible boundary, so a new top-level component hides the MPA.
        self.assertIn(str(self.mpa_id), self._public_names())
        request = self._top_level_create()

        for acknowledgement in (None, self._ack(self.other_mpa_id)):
            with self.subTest(acknowledgement=acknowledgement):
                with self.assertRaises(ApprovalRequestConflict) as raised:
                    approve_request(
                        request.pk, self.admin, public_visibility_acknowledgement=acknowledgement
                    )
                self.assertEqual(
                    _codes(raised.exception), ["unacknowledged_public_visibility_conflict"]
                )
                details = raised.exception.result.errors[0].details
                self.assertEqual(details["mpa_id"], str(self.mpa_id))
                self.assertEqual(details["mpa_name"], "B2 Marine Sanctuary")
                # Refusal rolls the applied change back.
                request.refresh_from_db()
                self.assertEqual(request.status, "pending")
                self.assertFalse(MpaSpatialComponent.objects.filter(name="Outer Buffer").exists())
                self.assertFalse(AuditLog.objects.filter(action="spatial_component_created").exists())
                self.assertIn(str(self.mpa_id), self._public_names())

        admin = APIClient()
        admin.force_authenticate(self.admin)
        refused = admin.post(f"/api/v1/approvals/{request.pk}/approve/", {}, format="json")
        self.assertEqual(refused.status_code, 409, refused.content)
        self.assertEqual(
            refused.data["issues"][0]["code"], "unacknowledged_public_visibility_conflict"
        )
        approved = admin.post(
            f"/api/v1/approvals/{request.pk}/approve/",
            {"public_visibility_acknowledgement": {"mpa_id": str(self.mpa_id)}},
            format="json",
        )
        self.assertEqual(approved.status_code, 200, approved.content)
        self.assertTrue(MpaSpatialComponent.objects.filter(name="Outer Buffer").exists())
        self.assertNotIn(str(self.mpa_id), self._public_names())
        decision = AuditLog.objects.get(
            approval_request_id=request.pk, action="approval_request_approved"
        )
        self.assertEqual(
            decision.metadata["public_visibility"],
            {
                "mpa_id": str(self.mpa_id),
                "mpa_name": "B2 Marine Sanctuary",
                "hidden_from_public_map": True,
                "acknowledged": True,
            },
        )

    def test_acknowledgement_without_an_impact_is_refused(self):
        nested = self._component_create()  # under the parent: stays public
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(nested.pk, self.admin, public_visibility_acknowledgement=self._ack())
        self.assertEqual(_codes(raised.exception), ["public_visibility_acknowledgement_unexpected"])
        nested.refresh_from_db()
        self.assertEqual(nested.status, "pending")
        self.assertFalse(MpaSpatialComponent.objects.filter(name="New Buffer").exists())
        approve_request(nested.pk, self.admin)
        decision = AuditLog.objects.get(
            approval_request_id=nested.pk, action="approval_request_approved"
        )
        self.assertNotIn("public_visibility", decision.metadata)

        # Operations that cannot hide an MPA never accept an acknowledgement.
        metadata = self._mpa_update()
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(metadata.pk, self.admin, public_visibility_acknowledgement=self._ack())
        self.assertEqual(_codes(raised.exception), ["public_visibility_acknowledgement_unexpected"])
        archive = submit_approval_request(
            requester=self.staff,
            request_type="mpa",
            action="archive",
            target_mpa_id=self.other_mpa_id,
            reason="Archive.",
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(archive.pk, self.admin, public_visibility_acknowledgement=self._ack())
        self.assertEqual(_codes(raised.exception), ["public_visibility_acknowledgement_unexpected"])
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(archive.pk, self.admin, public_visibility_acknowledgement={"name": "x"})
        self.assertEqual(_codes(raised.exception), ["approval_payload_invalid"])

    def _add_unbounded_top_level(self, name):
        component_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, name, "
                "component_type, status, display_order) VALUES (%s, %s, %s, 'zone', 'active', 9)",
                [component_id, self.mpa_id, name],
            )
        return component_id

    def test_visibility_impact_uses_state_at_approval_not_submission(self):
        # Hidden at submission, public again by approval: acknowledgement needed.
        blocker = self._add_unbounded_top_level("Unbounded Zone")
        self.assertNotIn(str(self.mpa_id), self._public_names())
        request = self._top_level_create()
        MpaSpatialComponent.objects.filter(pk=blocker).update(
            status="retired", retired_at=self.now, retired_by=self.admin_id,
            retirement_reason="Test retirement.",
        )
        self.assertIn(str(self.mpa_id), self._public_names())
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["unacknowledged_public_visibility_conflict"])
        approve_request(request.pk, self.admin, public_visibility_acknowledgement=self._ack())

    def test_no_acknowledgement_when_the_mpa_is_already_hidden_at_approval(self):
        request = self._top_level_create("Second Buffer")
        self._add_unbounded_top_level("Directly Added Zone")
        self.assertNotIn(str(self.mpa_id), self._public_names())
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin, public_visibility_acknowledgement=self._ack())
        self.assertEqual(_codes(raised.exception), ["public_visibility_acknowledgement_unexpected"])
        approved = approve_request(request.pk, self.admin)
        self.assertEqual(approved.status, "approved")

    def test_moving_an_unbounded_component_to_top_level_requires_acknowledgement(self):
        unbounded = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, "
                "parent_component_id, name, component_type, status, display_order) VALUES "
                "(%s, %s, %s, 'Unbounded Child', 'zone', 'active', 8)",
                [unbounded, self.mpa_id, self.parent_id],
            )
        self.assertIn(str(self.mpa_id), self._public_names())
        request = self._component_update({"parent_component_id": None}, component_id=unbounded)
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["unacknowledged_public_visibility_conflict"])
        self.assertEqual(MpaSpatialComponent.objects.get(pk=unbounded).parent_component_id, self.parent_id)
        approve_request(request.pk, self.admin, public_visibility_acknowledgement=self._ack())
        self.assertIsNone(MpaSpatialComponent.objects.get(pk=unbounded).parent_component_id)
        self.assertNotIn(str(self.mpa_id), self._public_names())

    def test_component_reactivation_request_checks_visibility(self):
        retired = self._add_unbounded_top_level("Retired Zone")
        MpaSpatialComponent.objects.filter(pk=retired).update(
            status="retired", retired_at=self.now, retired_by=self.admin_id,
            retirement_reason="Test retirement.",
        )
        self.assertIn(str(self.mpa_id), self._public_names())
        request = submit_approval_request(
            requester=self.staff,
            request_type="mpa_component",
            action="reactivate",
            target_spatial_component_id=retired,
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["unacknowledged_public_visibility_conflict"])
        self.assertEqual(MpaSpatialComponent.objects.get(pk=retired).status, "retired")
        approve_request(request.pk, self.admin, public_visibility_acknowledgement=self._ack())
        self.assertEqual(MpaSpatialComponent.objects.get(pk=retired).status, "active")
        self.assertNotIn(str(self.mpa_id), self._public_names())

    # --- declared legal area -------------------------------------------------

    def _area_update(self, source, value="11.0000", **kwargs):
        payload = {"declared_area_ha": value}
        if source is not None:
            payload["declared_area_source"] = source
        return self._mpa_update(payload, **kwargs)

    def test_declared_area_change_requires_justification_and_valid_source(self):
        ordinance = str(self.ordinance_id)
        invalid_payload = (
            {"source_reference": "Ordinance text"},
            {"justification": "   ", "source_reference": "Ordinance text"},
            {"justification": "Reason only"},
            {"justification": "Bad id", "source_ordinance_id": "not-a-uuid"},
            {"justification": "Extra", "source_reference": "x", "verified": True},
            {"justification": "Blank ref", "source_reference": "  "},
            "Ordinance 12, section 2",
        )
        for source in invalid_payload:
            with self.subTest(source=source), self.assertRaises(ApprovalRequestConflict) as raised:
                self._area_update(source)
            self.assertEqual(_codes(raised.exception), ["approval_payload_invalid"])
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._area_update(None)
        self.assertEqual(_codes(raised.exception), ["declared_area_source_required"])
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._area_update(None, value=None)
        self.assertEqual(_codes(raised.exception), ["declared_area_source_required"])

        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._area_update(
                {"justification": "Wrong MPA", "source_ordinance_id": str(self.unlinked_ordinance_id)}
            )
        self.assertEqual(_codes(raised.exception), ["declared_area_source_ordinance_invalid"])
        for update, label in (
            ({"legal_status": "repealed"}, "repealed"),
            ({"legal_status": "replaced"}, "replaced"),
            (
                {
                    "lifecycle_status": "retired",
                    "retired_at": self.now,
                    "retired_by_id": self.admin_id,
                    "retirement_reason": "Test retirement.",
                },
                "retired",
            ),
            ({"deleted_at": self.now}, "deleted"),
        ):
            with self.subTest(label=label):
                Ordinance.objects.filter(pk=self.ordinance_id).update(**update)
                with self.assertRaises(ApprovalRequestConflict) as raised:
                    self._area_update({"justification": label, "source_ordinance_id": ordinance})
                self.assertEqual(_codes(raised.exception), ["declared_area_source_ordinance_invalid"])
                Ordinance.objects.filter(pk=self.ordinance_id).update(
                    legal_status="active",
                    lifecycle_status="active",
                    retired_at=None,
                    retired_by_id=None,
                    retirement_reason=None,
                    deleted_at=None,
                )
        self.assertFalse(ApprovalRequest.objects.filter(target_mpa_id=self.mpa_id).exists())

        # Restating the current value is not a change and needs no source.
        unchanged = self._area_update(None, value="10.2500")
        self.assertEqual(unchanged.status, "pending")

    def test_written_reference_is_recorded_as_unverified_provenance(self):
        request = self._area_update(
            {
                "justification": "  Updated in the 2026 survey.  ",
                "source_reference": "Field survey report 2026, p. 4",
            }
        )
        self.assertEqual(
            request.proposed_payload["declared_area_source"]["source_reference"],
            "Field survey report 2026, p. 4",
        )
        approve_request(request.pk, self.admin)

        self.assertEqual(Mpa.objects.get(pk=self.mpa_id).declared_area_ha, decimal.Decimal("11.0000"))
        decision = AuditLog.objects.get(
            approval_request_id=request.pk, action="approval_request_approved"
        )
        self.assertEqual(
            decision.metadata["provenance"],
            {
                "field": "declared_area_ha",
                "previous_value": "10.2500",
                "approved_value": "11.0000",
                "justification": "Updated in the 2026 survey.",
                "source_ordinance_id": None,
                "source_ordinance_number": None,
                "source_ordinance_checks": None,
                "source_reference": "Field survey report 2026, p. 4",
                "source_reference_verification": "unverified",
            },
        )
        command_audit = AuditLog.objects.get(mpa_id=self.mpa_id, action="mpa_metadata_updated")
        self.assertEqual(command_audit.metadata["changed_fields"], ["declared_area_ha"])
        self.assertEqual(command_audit.approval_request_id, request.pk)

    def test_source_ordinance_is_revalidated_at_approval(self):
        linked = self._area_update(
            {"justification": "Section 2.", "source_ordinance_id": str(self.ordinance_id)}
        )
        Ordinance.objects.filter(pk=self.ordinance_id).update(legal_status="repealed")
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(linked.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["declared_area_source_ordinance_invalid"])
        linked.refresh_from_db()
        self.assertEqual(linked.status, "pending")
        self.assertEqual(Mpa.objects.get(pk=self.mpa_id).declared_area_ha, decimal.Decimal("10.2500"))

        Ordinance.objects.filter(pk=self.ordinance_id).update(legal_status="amended")
        approve_request(linked.pk, self.admin)
        decision = AuditLog.objects.get(
            approval_request_id=linked.pk, action="approval_request_approved"
        )
        self.assertEqual(decision.metadata["provenance"]["source_ordinance_number"], "B2-ORD-1")
        self.assertIsNone(decision.metadata["provenance"]["source_reference_verification"])

    def test_rejected_area_proposal_keeps_source_and_leaves_mpa_unchanged(self):
        request = self._area_update(
            {"justification": "Section 2.", "source_ordinance_id": str(self.ordinance_id)}
        )
        reject_request(request.pk, self.admin, "The ordinance states a different value.")
        request.refresh_from_db()
        self.assertEqual(request.status, "rejected")
        self.assertEqual(
            request.proposed_payload["declared_area_source"]["source_ordinance_id"],
            str(self.ordinance_id),
        )
        self.assertEqual(Mpa.objects.get(pk=self.mpa_id).declared_area_ha, decimal.Decimal("10.2500"))
        self.assertFalse(AuditLog.objects.filter(action="mpa_metadata_updated").exists())

    # --- mpa_component/update ---------------------------------------------

    def test_component_update_approval_applies_metadata(self):
        request = self._component_update(
            {"name": "Child Sanctuary (Revised)", "zone_name": "Zone C2", "display_order": 4}
        )
        self.assertEqual(request.target_mpa_id, self.mpa_id)
        self.assertEqual(request.target_spatial_component_id, self.child_id)
        boundaries_before = self._boundary_state()

        approved = approve_request(request.pk, self.admin)

        child = MpaSpatialComponent.objects.get(pk=self.child_id)
        self.assertEqual(child.name, "Child Sanctuary (Revised)")
        self.assertEqual(child.zone_name, "Zone C2")
        self.assertEqual(child.display_order, 4)
        self.assertEqual(child.parent_component_id, self.parent_id)
        self.assertEqual(approved.result_spatial_component_id, self.child_id)
        # Metadata approval never touches boundary versions or verification.
        self.assertEqual(self._boundary_state(), boundaries_before)
        audit = AuditLog.objects.get(action="spatial_component_metadata_updated")
        self.assertEqual(audit.approval_request_id, request.pk)

    def test_component_update_hierarchy_and_containment_rules(self):
        cases = (
            ({"parent_component_id": str(self.foreign_id)}, DomainValidationError, "parent_mpa_mismatch"),
            ({"parent_component_id": str(self.child_id)}, DomainValidationError, "component_self_parent"),
            ({"parent_component_id": str(self.sibling_id)}, DomainValidationError, "child_outside_parent"),
        )
        for payload, error, code in cases:
            with self.subTest(payload=payload), self.assertRaises(error) as raised:
                self._component_update(payload)
            self.assertIn(code, _codes(raised.exception))
        with self.assertRaises(DomainValidationError) as raised:
            self._component_update(
                {"parent_component_id": str(self.child_id)}, component_id=self.parent_id
            )
        self.assertIn("component_hierarchy_cycle", _codes(raised.exception))
        self.assertFalse(ApprovalRequest.objects.filter(request_type="mpa_component").exists())

        # Moving to top level is allowed (no containment applies).
        top = self._component_update({"parent_component_id": None})
        approve_request(top.pk, self.admin)
        self.assertIsNone(MpaSpatialComponent.objects.get(pk=self.child_id).parent_component_id)

    def test_containment_is_rechecked_at_approval(self):
        # The new parent has no current boundary at submission, so no
        # containment applies yet; a disjoint boundary published before review
        # must block the approval.
        new_parent_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, name, "
                "component_type, status, display_order) VALUES "
                "(%s, %s, 'Late Parent', 'zone', 'active', 3)",
                [new_parent_id, self.mpa_id],
            )
        request = self._component_update({"parent_component_id": str(new_parent_id)})
        self._insert_current_boundary(new_parent_id, SIBLING_WKT)

        with self.assertRaises(DomainValidationError) as raised:
            approve_request(request.pk, self.admin)
        self.assertIn("child_outside_parent", _codes(raised.exception))
        self.assertEqual(
            MpaSpatialComponent.objects.get(pk=self.child_id).parent_component_id, self.parent_id
        )

    def test_component_update_refused_when_stale_retired_or_mpa_archived(self):
        stale = self._component_update({"name": "Proposed Name"})
        update_spatial_component(component_id=self.child_id, actor=self.admin, site_name="Direct")
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(stale.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["stale_proposal"])
        reject_request(stale.pk, self.admin, "Stale.")

        retired = self._component_update({"name": "Proposed Name"}, component_id=self.sibling_id)
        MpaSpatialComponent.objects.filter(pk=self.sibling_id).update(
            status="retired", retired_at=self.now, retired_by=self.admin_id,
            retirement_reason="Test retirement.",
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(retired.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["component_retired_conflict"])
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._component_update({"name": "x"}, component_id=self.sibling_id)
        self.assertEqual(_codes(raised.exception), ["component_retired_conflict"])

        archived = self._component_update({"name": "Proposed Name"})
        Mpa.objects.filter(pk=self.mpa_id).update(status="archived", archived_at=self.now)
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(archived.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["mpa_not_active_conflict"])
        self.assertEqual(MpaSpatialComponent.objects.get(pk=self.child_id).name, "Child Sanctuary")

    # --- Admin direct parent changes (shared command) ---------------------

    def _admin_audit_count(self):
        return AuditLog.objects.filter(action="spatial_component_metadata_updated").count()

    def test_admin_direct_parent_change_outside_new_parent_is_refused(self):
        boundaries_before = self._boundary_state()
        with self.assertRaises(SpatialValidationError) as raised:
            update_spatial_component(
                component_id=self.child_id, actor=self.admin, parent_component_id=self.sibling_id
            )
        self.assertIn("child_outside_parent", _codes(raised.exception))
        self.assertEqual(
            MpaSpatialComponent.objects.get(pk=self.child_id).parent_component_id, self.parent_id
        )
        self.assertEqual(self._boundary_state(), boundaries_before)
        self.assertEqual(self._admin_audit_count(), 0)

        admin = APIClient()
        admin.force_authenticate(self.admin)
        response = admin.patch(
            f"/api/v1/components/{self.child_id}/",
            {"parent_component_id": str(self.sibling_id)},
            format="json",
        )
        self.assertEqual(response.status_code, 400, response.content)
        self.assertIn("child_outside_parent", [issue["code"] for issue in response.data["issues"]])
        self.assertEqual(
            MpaSpatialComponent.objects.get(pk=self.child_id).parent_component_id, self.parent_id
        )

    def test_admin_direct_valid_parent_changes_are_allowed(self):
        container_id, bare_id = uuid.uuid4(), uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, name, "
                "component_type, status, display_order) VALUES "
                "(%s, %s, 'Container Zone', 'zone', 'active', 3), "
                "(%s, %s, 'Bare Zone', 'zone', 'active', 4)",
                [container_id, self.mpa_id, bare_id, self.mpa_id],
            )
        self._insert_current_boundary(
            container_id, "MULTIPOLYGON(((121.05 9.05, 121.5 9.05, 121.5 9.5, 121.05 9.5, 121.05 9.05)))"
        )
        boundaries_before = self._boundary_state()

        # Contained within the new parent's current boundary.
        update_spatial_component(
            component_id=self.child_id, actor=self.admin, parent_component_id=container_id
        )
        self.assertEqual(MpaSpatialComponent.objects.get(pk=self.child_id).parent_component_id, container_id)
        # New parent without a current boundary: containment is enforced later
        # by the boundary workflow when that parent's boundary is published.
        update_spatial_component(
            component_id=self.child_id, actor=self.admin, parent_component_id=bare_id
        )
        self.assertEqual(MpaSpatialComponent.objects.get(pk=self.child_id).parent_component_id, bare_id)
        # Moving to top level and unchanged-parent edits need no containment.
        update_spatial_component(component_id=self.child_id, actor=self.admin, parent_component_id=None)
        update_spatial_component(
            component_id=self.sibling_id, actor=self.admin, parent_component_id=None, name="Sibling Reef 2"
        )
        self.assertIsNone(MpaSpatialComponent.objects.get(pk=self.child_id).parent_component_id)

        # Geometry, versions and verification are never changed by these edits.
        self.assertEqual(self._boundary_state(), boundaries_before)
        self.assertEqual(self._admin_audit_count(), 4)

    # --- cache invalidation, roles and API --------------------------------

    def test_approved_proposals_invalidate_public_map_cache(self):
        proposals = (
            self._mpa_update(),
            self._component_create(),
            self._component_update({"name": "Child Sanctuary (Revised)"}),
        )
        for request in proposals:
            with self.subTest(request_type=request.request_type, action=request.action):
                with patch(INVALIDATE) as invalidate:
                    approve_request(request.pk, self.admin)
                invalidate.assert_called_once_with(PUBLIC_MPA_CACHE_KEY)

        rejected = self._mpa_update({"name": "Rejected name"})
        with patch(INVALIDATE) as invalidate:
            reject_request(rejected.pk, self.admin, "No.")
        invalidate.assert_not_called()

        stale = self._component_update({"zone_name": "Stale"}, component_id=self.sibling_id)
        update_spatial_component(component_id=self.sibling_id, actor=self.admin, site_name="Direct")
        with patch(INVALIDATE) as invalidate, self.assertRaises(ApprovalRequestConflict):
            approve_request(stale.pk, self.admin)
        invalidate.assert_not_called()

    def test_only_admin_decides_and_api_round_trip(self):
        request = self._component_update({"name": "Via service"})
        with self.assertRaises(ApprovalPermissionError):
            approve_request(request.pk, self.other_staff)
        with self.assertRaises(ApprovalPermissionError):
            reject_request(request.pk, self.staff, "Self rejection.")

        staff = APIClient()
        staff.force_authenticate(self.staff)
        admin = APIClient()
        admin.force_authenticate(self.admin)

        created = staff.post(
            "/api/v1/approvals/",
            {
                "request_type": "mpa_component",
                "action": "create",
                "target_mpa_id": str(self.mpa_id),
                "proposed_payload": {
                    "name": "API Zone",
                    "component_type": "zone",
                    "parent_component_id": str(self.parent_id),
                    "display_order": 8,
                },
            },
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        request_id = created.data["approval_request_id"]
        invalid = staff.post(
            "/api/v1/approvals/",
            {
                "request_type": "mpa_component",
                "action": "update",
                "target_spatial_component_id": str(self.child_id),
                "proposed_payload": {"parent_component_id": str(self.foreign_id)},
            },
            format="json",
        )
        self.assertEqual(invalid.status_code, 400, invalid.content)
        direct = staff.post(
            f"/api/v1/mpas/{self.mpa_id}/components/",
            {"name": "Direct", "component_type": "zone", "display_order": 1},
            format="json",
        )
        self.assertEqual(direct.status_code, 403)
        self.assertEqual(
            staff.post(f"/api/v1/approvals/{request_id}/approve/", {}, format="json").status_code,
            403,
        )
        self.assertFalse(MpaSpatialComponent.objects.filter(name="API Zone").exists())

        approved = admin.post(f"/api/v1/approvals/{request_id}/approve/", {}, format="json")
        self.assertEqual(approved.status_code, 200, approved.content)
        self.assertIsNotNone(approved.data["result_spatial_component_id"])
        self.assertTrue(
            MpaSpatialComponent.objects.filter(
                pk=approved.data["result_spatial_component_id"], name="API Zone"
            ).exists()
        )
