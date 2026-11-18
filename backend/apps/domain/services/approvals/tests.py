import json
import os
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import patch

from django.contrib.gis.geos import GEOSGeometry
from django.db import close_old_connections, connection, transaction
from django.test import TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import (
    ApprovalRequest,
    AuditLog,
    Mpa,
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    Notification,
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
    ApprovalRequestFinalized,
    UnsupportedApprovalOperation,
)
from apps.domain.services.boundary_versions import (
    BoundaryApplicationPermissionError,
    BoundaryVersionConflict,
    apply_boundary_as_admin,
    create_boundary_draft,
    submit_boundary_draft,
    update_boundary_draft,
)
from apps.domain.services.errors import DomainValidationError


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class ApprovalWorkflowTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self.now = timezone.now()
        self.admin_role = Role.objects.get(role_code="admin")
        self.staff_role = Role.objects.get(role_code="staff")
        self.admin_id, self.other_admin_id, self.staff_id, self.other_staff_id = [
            uuid.uuid4() for _ in range(4)
        ]
        self.mpa_id = uuid.uuid4()
        self.other_mpa_id = uuid.uuid4()
        self.component_id = uuid.uuid4()
        self.current_version_id = uuid.uuid4()
        self.proposed_version_id = uuid.uuid4()
        self._create_fixtures()

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    def _create_fixtures(self):
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users "
                "(user_id, role_id, email, display_name, status) "
                "VALUES (%s, %s, %s, 'Approval Admin', 'active'), "
                "(%s, %s, %s, 'Second Approval Admin', 'active'), "
                "(%s, %s, %s, 'Approval Staff', 'active'), "
                "(%s, %s, %s, 'Other Approval Staff', 'active')",
                [
                    self.admin_id,
                    self.admin_role.role_id,
                    f"{self.admin_id}@example.invalid",
                    self.other_admin_id,
                    self.admin_role.role_id,
                    f"{self.other_admin_id}@example.invalid",
                    self.staff_id,
                    self.staff_role.role_id,
                    f"{self.staff_id}@example.invalid",
                    self.other_staff_id,
                    self.staff_role.role_id,
                    f"{self.other_staff_id}@example.invalid",
                ],
            )
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES "
                "(%s, 'Approval Test MPA', 'marine sanctuary', 'active'), "
                "(%s, 'Other Approval MPA', 'marine reserve', 'active')",
                [self.mpa_id, self.other_mpa_id],
            )
            cursor.execute(
                "INSERT INTO mpa_spatial_components "
                "(spatial_component_id, mpa_id, name, component_type, "
                "status, display_order) "
                "VALUES (%s, %s, 'Approval Test Component', 'reserve', 'active', 0)",
                [self.component_id, self.mpa_id],
            )
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions "
                "(boundary_version_id, spatial_component_id, geometry, status, "
                "verification_status, created_at, updated_at) VALUES "
                "(%s, %s, ST_GeomFromText(%s, 4326), 'current', 'unreviewed', %s, %s), "
                "(%s, %s, ST_GeomFromText(%s, 4326), 'pending', 'unreviewed', %s, %s)",
                [
                    self.current_version_id,
                    self.component_id,
                    "MULTIPOLYGON(((121 9, 122 9, 122 10, 121 10, 121 9)))",
                    self.now,
                    self.now,
                    self.proposed_version_id,
                    self.component_id,
                    "MULTIPOLYGON(((121 9, 121.5 9, 121.5 9.5, 121 9.5, 121 9)))",
                    self.now,
                    self.now,
                ],
            )

    def _boundary_request(self, requester_id=None):
        return ApprovalRequest.objects.create(
            approval_request_id=uuid.uuid4(),
            request_type="mpa_boundary",
            action="update",
            requester_id=requester_id or self.staff_id,
            status="pending",
            target_entity_type="mpa_boundary",
            target_entity_id=self.proposed_version_id,
            reason="Update the verified boundary.",
            proposed_payload={},
            previous_snapshot={"boundary_version_id": str(self.current_version_id)},
            submitted_at=self.now,
            created_at=self.now,
            updated_at=self.now,
            target_mpa_id=self.mpa_id,
            target_spatial_component_id=self.component_id,
            target_boundary_version_id=self.proposed_version_id,
        )

    def test_boundary_approval_promotes_atomically_and_records_audit_and_notification(self):
        request = self._boundary_request()
        reviewer = User.objects.get(pk=self.admin_id)
        proposed_before = MpaComponentBoundaryVersion.objects.get(
            pk=self.proposed_version_id
        )
        original_geometry = bytes(proposed_before.geometry.ewkb)

        approved = approve_request(
            request.pk,
            reviewer,
            decision_note="Verified against source.",
            verification_note="Reviewed map source.",
            source_checked=True,
        )

        old = MpaComponentBoundaryVersion.objects.get(pk=self.current_version_id)
        proposed = MpaComponentBoundaryVersion.objects.get(pk=self.proposed_version_id)
        self.assertEqual((old.status, proposed.status), ("historical", "current"))
        self.assertEqual(proposed.verification_status, "verified")
        self.assertEqual(bytes(proposed.geometry.ewkb), original_geometry)
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=self.component_id,
                status="current",
            ).count(),
            1,
        )
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=self.component_id,
                status="pending",
            ).count(),
            0,
        )
        self.assertEqual(proposed.verified_by_id, self.admin_id)
        self.assertEqual(proposed.source_checked, True)
        self.assertEqual(approved.status, "approved")
        self.assertEqual(approved.result_boundary_version_id, self.proposed_version_id)
        self.assertEqual(approved.previous_snapshot["boundary_version_id"], str(self.current_version_id))
        self.assertEqual(approved.approved_snapshot["boundary_version_id"], str(self.proposed_version_id))
        audit = AuditLog.objects.get(approval_request_id=request.pk)
        notification = Notification.objects.get(request_id=request.pk)
        self.assertEqual(audit.actor_user_id, self.admin_id)
        self.assertEqual(audit.action, "approval_request_approved")
        self.assertEqual(audit.metadata["approval_request_id"], str(request.pk))
        self.assertEqual(audit.metadata["result"]["status"], "current")
        self.assertEqual(notification.recipient_user_id, self.staff_id)
        self.assertEqual(notification.notification_type, "approval_approved")
        self.assertEqual(notification.boundary_version_id, self.proposed_version_id)
        self.assertEqual(
            notification.deduplication_key,
            f"approval:{request.pk}:approved:{self.staff_id}",
        )

    def test_first_boundary_approval_promotes_pending_geometry_without_previous_current(self):
        MpaComponentBoundaryVersion.objects.filter(
            pk=self.current_version_id
        ).delete()
        proposed = MpaComponentBoundaryVersion.objects.get(
            pk=self.proposed_version_id
        )
        original_geometry = bytes(proposed.geometry.ewkb)
        request = self._boundary_request()

        approved = approve_request(
            request.pk,
            User.objects.get(pk=self.admin_id),
            source_checked=True,
        )

        proposed.refresh_from_db()
        request.refresh_from_db()
        self.assertEqual(proposed.status, "current")
        self.assertEqual(proposed.verification_status, "verified")
        self.assertEqual(bytes(proposed.geometry.ewkb), original_geometry)
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=self.component_id,
                status="current",
            ).count(),
            1,
        )
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=self.component_id,
                status="pending",
            ).count(),
            0,
        )
        self.assertEqual(request.status, "approved")
        self.assertEqual(approved.result_boundary_version_id, self.proposed_version_id)

    def test_boundary_rejection_preserves_current_and_keeps_proposal(self):
        request = self._boundary_request()
        rejected = reject_request(
            request.pk,
            User.objects.get(pk=self.admin_id),
            "Source map does not match.",
        )

        old = MpaComponentBoundaryVersion.objects.get(pk=self.current_version_id)
        proposed = MpaComponentBoundaryVersion.objects.get(pk=self.proposed_version_id)
        self.assertEqual(old.status, "current")
        self.assertEqual(proposed.status, "rejected")
        self.assertEqual(proposed.verification_status, "rejected")
        self.assertEqual(proposed.verified_by_id, self.admin_id)
        self.assertEqual(rejected.status, "rejected")
        self.assertIsNone(rejected.result_boundary_version_id)
        self.assertEqual(rejected.rejection_reason, "Source map does not match.")
        self.assertEqual(AuditLog.objects.filter(approval_request_id=request.pk).count(), 1)
        self.assertEqual(Notification.objects.get(request_id=request.pk).rejection_reason, "Source map does not match.")

    def test_boundary_draft_save_update_and_submit_use_persisted_version(self):
        actor = User.objects.get(pk=self.staff_id)
        geometry = {
            "type": "Polygon",
            "coordinates": [[
                [121.1, 9.1],
                [121.4, 9.1],
                [121.4, 9.4],
                [121.1, 9.4],
                [121.1, 9.1],
            ]],
        }
        draft = create_boundary_draft(
            component_id=self.component_id,
            actor=actor,
            geometry=geometry,
            declared_area_ha="4.2500",
        )
        self.assertEqual(draft.status, "draft")
        self.assertEqual(draft.created_by_id, self.staff_id)
        self.assertEqual(draft.geometry.geom_type, "MultiPolygon")

        updated = update_boundary_draft(
            boundary_version_id=draft.boundary_version_id,
            actor=actor,
            declared_area_ha="4.5000",
            fields_present={"declared_area_ha"},
        )
        self.assertEqual(updated.boundary_version_id, draft.boundary_version_id)
        self.assertEqual(str(updated.declared_area_ha), "4.5000")
        self.assertEqual(updated.status, "draft")

        with self.assertRaises(BoundaryVersionConflict):
            submit_boundary_draft(
                boundary_version_id=draft.boundary_version_id,
                requester=actor,
            )
        draft.refresh_from_db()
        self.assertEqual(draft.status, "draft")

        MpaComponentBoundaryVersion.objects.filter(
            pk=self.proposed_version_id
        ).update(status="rejected")
        with self.assertRaises(DomainValidationError):
            submit_boundary_draft(
                boundary_version_id=draft.boundary_version_id,
                requester=SimpleNamespace(pk=uuid.uuid4()),
            )
        draft.refresh_from_db()
        self.assertEqual(draft.status, "draft")

        version, request = submit_boundary_draft(
            boundary_version_id=draft.boundary_version_id,
            requester=actor,
        )
        self.assertEqual(version.status, "pending")
        self.assertEqual(request.request_type, "mpa_boundary")
        self.assertEqual(request.action, "update")
        self.assertEqual(request.target_boundary_version_id, draft.boundary_version_id)

    def test_admin_can_apply_first_boundary_without_creating_an_approval_request(self):
        MpaComponentBoundaryVersion.objects.filter(
            pk=self.current_version_id
        ).update(status="historical")
        MpaComponentBoundaryVersion.objects.filter(
            pk=self.proposed_version_id
        ).update(status="rejected", verification_status="rejected")
        geometry = {
            "type": "Polygon",
            "coordinates": [[
                [121.1, 9.1],
                [121.4, 9.1],
                [121.4, 9.4],
                [121.1, 9.4],
                [121.1, 9.1],
            ]],
        }
        before = MpaComponentBoundaryVersion.objects.filter(
            spatial_component_id=self.component_id,
            status="current",
        ).count()

        applied = apply_boundary_as_admin(
            actor=User.objects.get(pk=self.admin_id),
            component_id=self.component_id,
            geometry=geometry,
            declared_area_ha="4.2500",
        )

        self.assertEqual(before, 0)
        self.assertEqual(applied.status, "current")
        self.assertEqual(applied.verification_status, "verified")
        self.assertEqual(applied.verified_by_id, self.admin_id)
        self.assertEqual(applied.geometry.geom_type, "MultiPolygon")
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=self.component_id,
                status="current",
            ).count(),
            1,
        )
        self.assertFalse(
            ApprovalRequest.objects.filter(
                target_boundary_version_id=applied.boundary_version_id
            ).exists()
        )
        audit = AuditLog.objects.get(
            entity_id=applied.boundary_version_id,
            action="boundary_applied_by_admin",
        )
        self.assertEqual(audit.actor_user_id, self.admin_id)
        self.assertEqual(audit.metadata["mpa_id"], str(self.mpa_id))
        self.assertEqual(audit.metadata["component_id"], str(self.component_id))
        self.assertIsNone(audit.metadata["previous_current_boundary_version_id"])

    def test_admin_can_apply_parent_before_children_have_current_boundaries(self):
        MpaComponentBoundaryVersion.objects.filter(
            pk=self.current_version_id
        ).update(status="historical")
        MpaComponentBoundaryVersion.objects.filter(
            pk=self.proposed_version_id
        ).update(status="rejected", verification_status="rejected")
        child_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components "
                "(spatial_component_id, mpa_id, name, component_type, "
                "parent_component_id, status, display_order) "
                "VALUES (%s, %s, 'Child without current boundary', 'reef', %s, 'active', 1)",
                [child_id, self.mpa_id, self.component_id],
            )
        parent_draft = create_boundary_draft(
            component_id=self.component_id,
            actor=User.objects.get(pk=self.admin_id),
            geometry={
                "type": "Polygon",
                "coordinates": [[
                    [121.0, 9.0],
                    [122.0, 9.0],
                    [122.0, 10.0],
                    [121.0, 10.0],
                    [121.0, 9.0],
                ]],
            },
        )
        child_draft = MpaComponentBoundaryVersion.objects.create(
            boundary_version_id=uuid.uuid4(),
            spatial_component_id=child_id,
            geometry=parent_draft.geometry,
            status="draft",
            verification_status="unreviewed",
            created_at=self.now,
            updated_at=self.now,
        )

        client = APIClient()
        client.force_authenticate(User.objects.get(pk=self.admin_id))
        # Mirror the frontend apply payload (it always resends the draft geometry);
        # an empty body is rejected by the update serializer before domain validation.
        response = client.post(
            f"/api/v1/boundaries/{child_draft.boundary_version_id}/apply/",
            {"geometry": json.loads(child_draft.geometry.geojson)},
            format="json",
        )
        self.assertEqual(response.status_code, 400, response.content)
        self.assertIn(
            "parent_current_boundary_missing",
            {issue["code"] for issue in response.json()["issues"]},
        )

        with self.assertRaises(DomainValidationError) as raised:
            apply_boundary_as_admin(
                actor=User.objects.get(pk=self.admin_id),
                boundary_version_id=child_draft.boundary_version_id,
            )
        self.assertIn(
            "parent_current_boundary_missing",
            {issue.code for issue in raised.exception.result.errors},
        )

        applied_parent = apply_boundary_as_admin(
            actor=User.objects.get(pk=self.admin_id),
            boundary_version_id=parent_draft.boundary_version_id,
        )
        self.assertEqual(applied_parent.status, "current")
        self.assertEqual(applied_parent.verification_status, "verified")

        applied_child = apply_boundary_as_admin(
            actor=User.objects.get(pk=self.admin_id),
            boundary_version_id=child_draft.boundary_version_id,
        )
        self.assertEqual(applied_child.status, "current")
        self.assertEqual(applied_child.verification_status, "verified")

    def test_child_apply_still_rejects_geometry_outside_parent_tolerance(self):
        MpaComponentBoundaryVersion.objects.filter(
            pk=self.current_version_id
        ).update(status="historical")
        MpaComponentBoundaryVersion.objects.filter(
            pk=self.proposed_version_id
        ).update(status="rejected", verification_status="rejected")
        child_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components "
                "(spatial_component_id, mpa_id, name, component_type, "
                "parent_component_id, status, display_order) "
                "VALUES (%s, %s, 'Outside child', 'reef', %s, 'active', 1)",
                [child_id, self.mpa_id, self.component_id],
            )
        parent = create_boundary_draft(
            component_id=self.component_id,
            actor=User.objects.get(pk=self.admin_id),
            geometry={
                "type": "Polygon",
                "coordinates": [[
                    [121.0, 9.0],
                    [122.0, 9.0],
                    [122.0, 10.0],
                    [121.0, 10.0],
                    [121.0, 9.0],
                ]],
            },
        )
        apply_boundary_as_admin(
            actor=User.objects.get(pk=self.admin_id),
            boundary_version_id=parent.boundary_version_id,
        )
        outside_child = MpaComponentBoundaryVersion.objects.create(
            boundary_version_id=uuid.uuid4(),
            spatial_component_id=child_id,
            geometry=GEOSGeometry(
                "MULTIPOLYGON(((121.9 9.9, 123 9.9, 123 11, 121.9 11, 121.9 9.9)))",
                srid=4326,
            ),
            status="draft",
            verification_status="unreviewed",
            created_at=self.now,
            updated_at=self.now,
        )

        with self.assertRaises(DomainValidationError) as raised:
            apply_boundary_as_admin(
                actor=User.objects.get(pk=self.admin_id),
                boundary_version_id=outside_child.boundary_version_id,
            )
        self.assertIn(
            "child_outside_parent",
            {issue.code for issue in raised.exception.result.errors},
        )

    def test_admin_apply_promotes_draft_and_historicalizes_previous_current(self):
        MpaComponentBoundaryVersion.objects.filter(
            pk=self.proposed_version_id
        ).update(status="rejected", verification_status="rejected")
        draft = create_boundary_draft(
            component_id=self.component_id,
            actor=User.objects.get(pk=self.admin_id),
            geometry={
                "type": "Polygon",
                "coordinates": [[
                    [121.1, 9.1],
                    [121.4, 9.1],
                    [121.4, 9.4],
                    [121.1, 9.4],
                    [121.1, 9.1],
                ]],
            },
            declared_area_ha="4.2500",
        )
        geometry_before = bytes(draft.geometry.ewkb)

        applied = apply_boundary_as_admin(
            actor=User.objects.get(pk=self.admin_id),
            boundary_version_id=draft.boundary_version_id,
        )

        old = MpaComponentBoundaryVersion.objects.get(pk=self.current_version_id)
        self.assertEqual(old.status, "historical")
        self.assertEqual(applied.status, "current")
        self.assertEqual(applied.verification_status, "verified")
        self.assertEqual(bytes(applied.geometry.ewkb), geometry_before)
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=self.component_id,
                status="current",
            ).count(),
            1,
        )
        self.assertFalse(
            ApprovalRequest.objects.filter(
                target_boundary_version_id=draft.boundary_version_id
            ).exists()
        )
        audit = AuditLog.objects.get(
            entity_id=draft.boundary_version_id,
            action="boundary_applied_by_admin",
        )
        self.assertEqual(
            audit.metadata["previous_current_boundary_version_id"],
            str(self.current_version_id),
        )

    def test_staff_cannot_apply_boundary_directly(self):
        client = APIClient()
        client.force_authenticate(User.objects.get(pk=self.staff_id))
        draft = create_boundary_draft(
            component_id=self.component_id,
            actor=User.objects.get(pk=self.admin_id),
            geometry={
                "type": "Polygon",
                "coordinates": [[
                    [121.1, 9.1],
                    [121.4, 9.1],
                    [121.4, 9.4],
                    [121.1, 9.4],
                    [121.1, 9.1],
                ]],
            },
        )

        response = client.post(
            f"/api/v1/boundaries/{draft.boundary_version_id}/apply/",
            {"declared_area_ha": "4.2500"},
            format="json",
        )

        self.assertEqual(response.status_code, 403, response.content)
        draft.refresh_from_db()
        self.assertEqual(draft.status, "draft")
        with self.assertRaises(BoundaryApplicationPermissionError):
            apply_boundary_as_admin(
                actor=User.objects.get(pk=self.staff_id),
                boundary_version_id=draft.boundary_version_id,
            )

    def test_staff_review_and_finalized_reprocessing_are_denied(self):
        request = self._boundary_request()
        with self.assertRaises(ApprovalPermissionError):
            approve_request(request.pk, User.objects.get(pk=self.other_staff_id))

        approve_request(request.pk, User.objects.get(pk=self.admin_id))
        with self.assertRaises(ApprovalRequestFinalized):
            approve_request(request.pk, User.objects.get(pk=self.other_admin_id))
        with self.assertRaises(ApprovalRequestFinalized):
            reject_request(
                request.pk,
                User.objects.get(pk=self.other_admin_id),
                "Too late.",
            )
        self.assertEqual(AuditLog.objects.filter(approval_request_id=request.pk).count(), 1)
        self.assertEqual(Notification.objects.filter(request_id=request.pk).count(), 1)

    def test_admin_can_approve_own_boundary_request_and_is_recorded_as_reviewer(self):
        request = self._boundary_request(requester_id=self.admin_id)
        admin = User.objects.get(pk=self.admin_id)
        client = APIClient()
        client.force_authenticate(admin)

        response = client.post(
            f"/api/v1/approvals/{request.pk}/approve/",
            {
                "decision_note": "Verified by the submitting Admin.",
                "source_checked": True,
            },
            format="json",
        )

        self.assertEqual(response.status_code, 200, response.content)
        approved = ApprovalRequest.objects.get(pk=request.pk)
        current = client.get(
            f"/api/v1/components/{self.component_id}/current-boundary/"
        )
        boundary = MpaComponentBoundaryVersion.objects.get(
            pk=self.proposed_version_id
        )
        self.assertEqual(current.status_code, 200, current.content)
        self.assertEqual(
            current.data["boundary_version_id"],
            str(self.proposed_version_id),
        )
        audit = AuditLog.objects.get(approval_request_id=request.pk)
        self.assertEqual(approved.status, "approved")
        self.assertEqual(approved.requester_id, self.admin_id)
        self.assertEqual(approved.reviewer_id, self.admin_id)
        self.assertEqual(boundary.status, "current")
        self.assertEqual(boundary.verification_status, "verified")
        self.assertEqual(boundary.verified_by_id, self.admin_id)
        self.assertEqual(audit.actor_user_id, self.admin_id)
        self.assertEqual(audit.action, "approval_request_approved")

    def test_peer_admin_can_approve_boundary_request(self):
        request = self._boundary_request(requester_id=self.admin_id)
        reviewer = User.objects.get(pk=self.other_admin_id)

        approved = approve_request(request.pk, reviewer, source_checked=True)

        self.assertEqual(approved.status, "approved")
        self.assertEqual(approved.requester_id, self.admin_id)
        self.assertEqual(approved.reviewer_id, self.other_admin_id)
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.get(
                pk=self.proposed_version_id
            ).verified_by_id,
            self.other_admin_id,
        )

    def test_admin_can_reject_own_boundary_request(self):
        request = self._boundary_request(requester_id=self.admin_id)

        rejected = reject_request(
            request.pk,
            User.objects.get(pk=self.admin_id),
            "The submitted boundary needs correction.",
        )

        boundary = MpaComponentBoundaryVersion.objects.get(
            pk=self.proposed_version_id
        )
        self.assertEqual(rejected.status, "rejected")
        self.assertEqual(rejected.requester_id, self.admin_id)
        self.assertEqual(rejected.reviewer_id, self.admin_id)
        self.assertEqual(boundary.status, "rejected")
        self.assertEqual(boundary.verification_status, "rejected")
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=self.component_id,
                status="current",
            ).count(),
            1,
        )

    def test_stale_child_invalidates_parent_boundary_approval(self):
        child_id = uuid.uuid4()
        child_version_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components "
                "(spatial_component_id, mpa_id, parent_component_id, name, "
                "component_type, status, display_order) "
                "VALUES (%s, %s, %s, 'New active child', 'zone', 'active', 1)",
                [child_id, self.mpa_id, self.component_id],
            )
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions "
                "(boundary_version_id, spatial_component_id, geometry, status) "
                "VALUES (%s, %s, ST_GeomFromText(%s, 4326), 'current')",
                [
                    child_version_id,
                    child_id,
                    "MULTIPOLYGON(((121.75 9.75, 121.9 9.75, 121.9 9.9, 121.75 9.9, 121.75 9.75)))",
                ],
            )
        request = self._boundary_request()
        with self.assertRaises(DomainValidationError) as raised:
            approve_request(request.pk, User.objects.get(pk=self.admin_id))
        self.assertIn(
            "parent_revision_excludes_child",
            {issue.code for issue in raised.exception.result.errors},
        )
        request.refresh_from_db()
        self.assertEqual(request.status, "pending")
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.get(pk=self.current_version_id).status,
            "current",
        )

    def test_late_audit_failure_rolls_back_domain_request_and_notification(self):
        request = self._boundary_request()
        with patch(
            "apps.domain.services.approvals.records.create_notification",
            side_effect=RuntimeError("simulated audit/notification failure"),
        ) as create_notification:
            with self.assertRaises(RuntimeError):
                approve_request(request.pk, User.objects.get(pk=self.admin_id))

        create_notification.assert_called_once()
        notification_fields = create_notification.call_args.kwargs
        self.assertEqual(notification_fields["recipient_user_id"], self.staff_id)
        self.assertEqual(notification_fields["request_id"], request.pk)
        self.assertEqual(notification_fields["mpa_id"], self.mpa_id)
        self.assertEqual(
            notification_fields["spatial_component_id"], self.component_id
        )
        self.assertEqual(
            notification_fields["boundary_version_id"], self.proposed_version_id
        )
        self.assertEqual(notification_fields["notification_type"], "approval_approved")
        self.assertEqual(
            notification_fields["deduplication_key"],
            f"approval:{request.pk}:approved:{self.staff_id}",
        )

        request.refresh_from_db()
        self.assertEqual(request.status, "pending")
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.get(pk=self.current_version_id).status,
            "current",
        )
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.get(pk=self.proposed_version_id).status,
            "pending",
        )
        self.assertFalse(AuditLog.objects.filter(approval_request_id=request.pk).exists())
        self.assertFalse(Notification.objects.filter(request_id=request.pk).exists())

    def test_submit_boundary_request_validates_target_and_prevents_duplicates(self):
        requester = User.objects.get(pk=self.staff_id)
        request = submit_approval_request(
            requester=requester,
            request_type="mpa_boundary",
            action="update",
            target_mpa_id=self.mpa_id,
            target_spatial_component_id=self.component_id,
            target_boundary_version_id=self.proposed_version_id,
            reason="Boundary changed per adopted map.",
        )
        self.assertEqual(request.status, "pending")
        self.assertEqual(request.previous_snapshot["boundary_version_id"], str(self.current_version_id))
        submission_notifications = Notification.objects.filter(
            request_id=request.pk,
            notification_type="approval_submitted",
        )
        expected_active_admins = set(
            User.objects.filter(status="active", role__role_code="admin").values_list(
                "user_id", flat=True
            )
        )
        self.assertSetEqual(
            set(submission_notifications.values_list("recipient_user_id", flat=True)),
            expected_active_admins,
        )
        with self.assertRaises(ApprovalRequestConflict):
            submit_approval_request(
                requester=requester,
                request_type="mpa_boundary",
                action="update",
                target_mpa_id=self.mpa_id,
                target_spatial_component_id=self.component_id,
                target_boundary_version_id=self.proposed_version_id,
                reason="Duplicate submission.",
            )
        self.assertEqual(submission_notifications.count(), len(expected_active_admins))

    def test_lifecycle_actions_use_allowlisted_payloads_and_current_state(self):
        requester = User.objects.get(pk=self.staff_id)
        request = submit_approval_request(
            requester=requester,
            request_type="mpa",
            action="archive",
            target_mpa_id=self.mpa_id,
            reason="The site is being consolidated.",
        )
        approved = approve_request(request.pk, User.objects.get(pk=self.admin_id))
        mpa = Mpa.objects.get(pk=self.mpa_id)
        self.assertEqual(mpa.status, "archived")
        self.assertEqual(mpa.archived_by_id, self.admin_id)
        self.assertIsNotNone(mpa.archived_at)
        self.assertEqual(approved.result_mpa_id, self.mpa_id)

        with self.assertRaises(ApprovalRequestConflict):
            submit_approval_request(
                requester=requester,
                request_type="mpa",
                action="archive",
                target_mpa_id=self.mpa_id,
                reason="Already archived.",
            )

    def test_component_lifecycle_submission_prevents_duplicate_pending_requests(self):
        requester = User.objects.get(pk=self.staff_id)
        request = submit_approval_request(
            requester=requester,
            request_type="mpa_component",
            action="retire",
            target_mpa_id=self.mpa_id,
            target_spatial_component_id=self.component_id,
            reason="The component is no longer active.",
        )
        self.assertEqual(request.target_mpa_id, self.mpa_id)
        with self.assertRaises(ApprovalRequestConflict):
            submit_approval_request(
                requester=requester,
                request_type="mpa_component",
                action="retire",
                target_mpa_id=self.mpa_id,
                target_spatial_component_id=self.component_id,
                reason="Duplicate retirement request.",
            )

    def test_component_retire_and_reactivate_apply_lifecycle_metadata(self):
        requester = User.objects.get(pk=self.staff_id)
        reviewer = User.objects.get(pk=self.admin_id)
        retirement = submit_approval_request(
            requester=requester,
            request_type="mpa_component",
            action="retire",
            target_mpa_id=self.mpa_id,
            target_spatial_component_id=self.component_id,
            reason="The component is no longer active.",
        )
        approved_retirement = approve_request(retirement.pk, reviewer)
        component = MpaSpatialComponent.objects.get(pk=self.component_id)
        self.assertEqual(component.status, "retired")
        self.assertEqual(component.retired_by_id, self.admin_id)
        self.assertIsNotNone(component.retired_at)
        self.assertEqual(
            approved_retirement.result_spatial_component_id,
            self.component_id,
        )

        reactivation = submit_approval_request(
            requester=requester,
            request_type="mpa_component",
            action="reactivate",
            target_mpa_id=self.mpa_id,
            target_spatial_component_id=self.component_id,
        )
        approve_request(reactivation.pk, reviewer)
        component.refresh_from_db()
        self.assertEqual(component.status, "active")
        self.assertIsNone(component.retired_at)
        self.assertIsNone(component.retired_by_id)
        self.assertIsNone(component.retirement_reason)

    def test_unsupported_request_combinations_fail_explicitly(self):
        # ordinance/create became a registered proposal in Phase 2B B3;
        # ordinance/delete remains unsupported.
        with self.assertRaises(UnsupportedApprovalOperation):
            submit_approval_request(
                requester=User.objects.get(pk=self.staff_id),
                request_type="ordinance",
                action="delete",
                proposed_payload={"title": "not implemented"},
            )


    def test_staff_can_only_read_own_requests_and_only_admin_can_decide(self):
        own_request = self._boundary_request(requester_id=self.staff_id)
        another_request = ApprovalRequest.objects.create(
            approval_request_id=uuid.uuid4(),
            request_type="mpa",
            action="archive",
            requester_id=self.other_staff_id,
            status="pending",
            target_entity_type="mpa",
            target_entity_id=self.other_mpa_id,
            reason="Other request.",
            proposed_payload={},
            submitted_at=self.now,
            created_at=self.now,
            updated_at=self.now,
            target_mpa_id=self.other_mpa_id,
        )
        client = APIClient()
        client.force_authenticate(User.objects.get(pk=self.staff_id))

        own_detail = client.get(f"/api/v1/approvals/{own_request.pk}/")
        other_detail = client.get(f"/api/v1/approvals/{another_request.pk}/")
        staff_pending = client.get("/api/v1/approvals/?status=pending")
        staff_decision = client.post(
            f"/api/v1/approvals/{own_request.pk}/approve/",
            {},
            format="json",
        )

        self.assertEqual(own_detail.status_code, 200)
        self.assertEqual(other_detail.status_code, 404)
        self.assertEqual(staff_pending.status_code, 200)
        self.assertEqual(staff_pending.data["count"], 1)
        self.assertEqual(staff_decision.status_code, 403)

        admin = APIClient()
        admin.force_authenticate(User.objects.get(pk=self.admin_id))
        admin_pending = admin.get("/api/v1/approvals/?status=pending")
        self.assertEqual(admin_pending.data["count"], 2)
        decision = admin.post(
            f"/api/v1/approvals/{own_request.pk}/approve/",
            {"decision_note": "Reviewed", "source_checked": True},
            format="json",
        )
        self.assertEqual(decision.status_code, 200)
        self.assertEqual(decision.data["status"], "approved")
        current = admin.get(
            f"/api/v1/components/{self.component_id}/current-boundary/"
        )
        self.assertEqual(current.status_code, 200)
        self.assertEqual(
            current.data["boundary_version_id"], str(self.proposed_version_id)
        )
        self.assertEqual(
            admin.get("/api/v1/approvals/?status=approved").data["count"],
            1,
        )
        rejection = admin.post(
            f"/api/v1/approvals/{another_request.pk}/reject/",
            {"reason": "The requested change is not justified."},
            format="json",
        )
        self.assertEqual(rejection.status_code, 200)
        self.assertEqual(rejection.data["status"], "rejected")
        self.assertEqual(
            rejection.data["rejection_reason"],
            "The requested change is not justified.",
        )
        self.assertEqual(
            Mpa.objects.get(pk=self.other_mpa_id).status,
            "active",
        )
        self.assertEqual(
            Notification.objects.get(request_id=another_request.pk).rejection_reason,
            "The requested change is not justified.",
        )
        self.assertEqual(
            admin.get("/api/v1/approvals/?status=rejected").data["count"],
            1,
        )

        anonymous = APIClient().post(
            f"/api/v1/approvals/{another_request.pk}/approve/",
            {},
            format="json",
        )
        self.assertEqual(anonymous.status_code, 401)


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class ApprovalConcurrencyTests(TransactionTestCase):
    def setUp(self):
        self.admin_role_id = Role.objects.get(role_code="admin").role_id
        self.staff_role_id = Role.objects.get(role_code="staff").role_id
        self.admin_ids = [uuid.uuid4(), uuid.uuid4()]
        self.staff_id = uuid.uuid4()
        self.mpa_id = uuid.uuid4()
        self.component_id = uuid.uuid4()
        self.current_id = uuid.uuid4()
        self.pending_id = uuid.uuid4()
        self.request_id = uuid.uuid4()
        now = timezone.now()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users "
                "(user_id, role_id, email, display_name, status) "
                "VALUES (%s, %s, %s, 'Concurrent Admin A', 'active'), "
                "(%s, %s, %s, 'Concurrent Admin B', 'active'), "
                "(%s, %s, %s, 'Concurrent Staff', 'active')",
                [
                    self.admin_ids[0],
                    self.admin_role_id,
                    f"{self.admin_ids[0]}@example.invalid",
                    self.admin_ids[1],
                    self.admin_role_id,
                    f"{self.admin_ids[1]}@example.invalid",
                    self.staff_id,
                    self.staff_role_id,
                    f"{self.staff_id}@example.invalid",
                ],
            )
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type) "
                "VALUES (%s, 'Concurrent MPA', 'marine sanctuary')",
                [self.mpa_id],
            )
            cursor.execute(
                "INSERT INTO mpa_spatial_components "
                "(spatial_component_id, mpa_id, name, component_type) "
                "VALUES (%s, %s, 'Concurrent Component', 'reserve')",
                [self.component_id, self.mpa_id],
            )
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions "
                "(boundary_version_id, spatial_component_id, geometry, status) "
                "VALUES (%s, %s, "
                "ST_GeomFromText('MULTIPOLYGON(((121 9, 122 9, 122 10, 121 10, 121 9)))', 4326), 'current'), "
                "(%s, %s, "
                "ST_GeomFromText('MULTIPOLYGON(((121 9, 121.5 9, 121.5 9.5, 121 9.5, 121 9)))', 4326), 'pending')",
                [self.current_id, self.component_id, self.pending_id, self.component_id],
            )
        self.request = ApprovalRequest.objects.create(
            approval_request_id=self.request_id,
            request_type="mpa_boundary",
            action="update",
            requester_id=self.staff_id,
            status="pending",
            target_entity_type="mpa_boundary",
            target_entity_id=self.pending_id,
            proposed_payload={},
            submitted_at=now,
            created_at=now,
            updated_at=now,
            target_mpa_id=self.mpa_id,
            target_spatial_component_id=self.component_id,
            target_boundary_version_id=self.pending_id,
        )

    def tearDown(self):
        close_old_connections()
        with transaction.atomic():
            Notification.objects.filter(request_id=self.request_id).delete()
            AuditLog.objects.filter(approval_request_id=self.request_id).delete()
            ApprovalRequest.objects.filter(pk=self.request_id).update(
                status="pending",
                reviewer_id=None,
                reviewed_at=None,
                decision_note=None,
                rejection_reason=None,
                result_mpa_id=None,
                result_spatial_component_id=None,
                result_boundary_version_id=None,
                result_ordinance_id=None,
                approved_snapshot=None,
            )
            ApprovalRequest.objects.filter(pk=self.request_id).delete()
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=self.component_id
            ).delete()
            MpaSpatialComponent.objects.filter(pk=self.component_id).delete()
            Mpa.objects.filter(pk=self.mpa_id).delete()
            User.objects.filter(pk__in=[*self.admin_ids, self.staff_id]).delete()

    def test_two_reviewers_cannot_approve_the_same_request(self):
        barrier = Barrier(2)

        def decide(reviewer_id):
            close_old_connections()
            try:
                reviewer = User.objects.get(pk=reviewer_id)
                barrier.wait(timeout=10)
                return approve_request(self.request_id, reviewer)
            except ApprovalRequestFinalized:
                return "finalized"
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(decide, self.admin_ids))

        self.assertEqual(sum(result != "finalized" for result in results), 1)
        self.assertEqual(
            ApprovalRequest.objects.get(pk=self.request_id).status,
            "approved",
        )
        self.assertEqual(
            AuditLog.objects.filter(approval_request_id=self.request_id).count(),
            1,
        )
        self.assertEqual(
            Notification.objects.filter(request_id=self.request_id).count(),
            1,
        )
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=self.component_id,
                status="current",
            ).count(),
            1,
        )
