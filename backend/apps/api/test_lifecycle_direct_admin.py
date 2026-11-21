"""Phase 2E-H: direct Admin MPA/component lifecycle operations and their shared commands.

Admins archive/reactivate MPAs and retire/reactivate components directly
(``POST /mpas/<id>/archive|reactivate/``, ``POST /components/<id>/retire|reactivate/``).
Staff keep using ``POST /approvals/``. Both routes run through the shared commands in
``domain/services/lifecycle_commands.py``. Direct operations create no approval request,
no notification, and an audit entry that says they were direct.
"""

import os
import unittest
import uuid
from datetime import timedelta
from unittest import mock

from django.core.cache import cache
from django.db import connection, transaction
from django.test import TransactionTestCase, override_settings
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
    Role,
    User,
)
from apps.domain.services import lifecycle_commands
from apps.domain.services.lifecycle_commands import (
    LifecyclePermissionDenied,
    admin_set_mpa_lifecycle,
)
from apps.identity.services import issue_login_tokens
from apps.research.services import issue_research_client, revoke_research_client
from apps.domain.models import ResearchApiClient
from apps.research.selectors import eligible_mpas

PARENT_WKT = "MULTIPOLYGON(((121 9, 122 9, 122 10, 121 10, 121 9)))"
INSIDE_WKT = "MULTIPOLYGON(((121.2 9.2, 121.4 9.2, 121.4 9.4, 121.2 9.4, 121.2 9.2)))"
OUTSIDE_WKT = "MULTIPOLYGON(((123 9, 123.2 9, 123.2 9.2, 123 9.2, 123 9)))"


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY="lifecycle-test-research-hmac-key")
class DirectAdminLifecycleTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        cache.clear()
        self.admin_id, self.staff_id, self.other_admin_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        admin_role = Role.objects.get(role_code="admin").role_id
        staff_role = Role.objects.get(role_code="staff").role_id
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'Lifecycle Admin', 'active'), (%s, %s, %s, 'Lifecycle Staff', 'active'), "
                "(%s, %s, %s, 'Other Admin', 'active')",
                [
                    self.admin_id, admin_role, f"{self.admin_id}@example.invalid",
                    self.staff_id, staff_role, f"{self.staff_id}@example.invalid",
                    self.other_admin_id, admin_role, f"{self.other_admin_id}@example.invalid",
                ],
            )
        self.admin = self._client(self.admin_id)
        self.other_admin = self._client(self.other_admin_id)
        self.staff = self._client(self.staff_id)

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)
        cache.clear()

    @staticmethod
    def _client(user_id):
        client = APIClient()
        client.force_authenticate(User.objects.get(pk=user_id))
        return client

    def _mpa(self, name="Lifecycle MPA", with_child=True, child_status="active", child_wkt=INSIDE_WKT):
        """A public MPA: one top-level parent with a verified boundary and (optionally) one child."""
        now = timezone.now()
        mpa_id, parent_id, child_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, %s, 'marine sanctuary', 'active')",
                [mpa_id, name],
            )
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, parent_component_id, name, "
                "component_type, status, display_order) VALUES (%s, %s, NULL, %s, 'reserve', 'active', 0)",
                [parent_id, mpa_id, f"{name} Parent"],
            )
            self._boundary(parent_id, PARENT_WKT, now)
            if with_child:
                cursor.execute(
                    "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, parent_component_id, name, "
                    "component_type, status, display_order, retired_at, retirement_reason) VALUES "
                    "(%s, %s, %s, %s, 'zone', %s, 1, " + ("now(), 'Fixture')" if child_status == "retired" else "NULL, NULL)"),
                    [child_id, mpa_id, parent_id, f"{name} Child", child_status],
                )
                self._boundary(child_id, child_wkt, now)
        return mpa_id, parent_id, child_id

    def _boundary(self, component_id, wkt, now):
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions (boundary_version_id, spatial_component_id, geometry, "
                "status, verification_status, verified_by, verified_at, created_by, created_at, updated_at) "
                "VALUES (%s, %s, ST_GeomFromText(%s, 4326), 'current', 'verified', %s, %s, %s, %s, %s)",
                [uuid.uuid4(), component_id, wkt, self.admin_id, now, self.staff_id, now, now],
            )

    def _public(self):
        cache.clear()
        return {item["id"] for item in APIClient().get("/api/v1/public/mpas/").json()}

    @staticmethod
    def _code(response):
        return response.data["issues"][0]["code"]

    def _lifecycle_urls(self, mpa_id, component_id):
        return [
            (f"/api/v1/mpas/{mpa_id}/archive/", {"reason": "Closed season"}),
            (f"/api/v1/mpas/{mpa_id}/reactivate/", {}),
            (f"/api/v1/components/{component_id}/retire/", {"reason": "Merged"}),
            (f"/api/v1/components/{component_id}/reactivate/", {}),
        ]

    # --- 1-3: who may call the direct endpoints ----------------------------------------

    def test_anonymous_and_researcher_tokens_cannot_use_direct_endpoints(self):
        mpa_id, _, child_id = self._mpa()
        researcher = APIClient()
        researcher.credentials(HTTP_AUTHORIZATION="Bearer ppcr_abcd1234_notarealsecret")
        for client, label in ((APIClient(), "anonymous"), (researcher, "researcher token")):
            for url, body in self._lifecycle_urls(mpa_id, child_id):
                response = client.post(url, body, format="json")
                self.assertIn(response.status_code, (401, 403), f"{label} {url}")
        self.assertEqual(Mpa.objects.get(pk=mpa_id).status, "active")
        self.assertEqual(MpaSpatialComponent.objects.get(pk=child_id).status, "active")
        self.assertFalse(AuditLog.objects.filter(entity_id__in=[mpa_id, child_id]).exists())

    def test_staff_receive_403_and_nothing_changes(self):
        mpa_id, _, child_id = self._mpa()
        for url, body in self._lifecycle_urls(mpa_id, child_id):
            response = self.staff.post(url, body, format="json")
            self.assertEqual(response.status_code, 403, url)
        self.assertEqual(Mpa.objects.get(pk=mpa_id).status, "active")
        self.assertEqual(MpaSpatialComponent.objects.get(pk=child_id).status, "active")
        self.assertFalse(AuditLog.objects.filter(entity_id__in=[mpa_id, child_id]).exists())

    def test_command_rejects_non_admin_and_inactive_admin_even_if_called_directly(self):
        mpa_id, _, _ = self._mpa()
        with self.assertRaises(LifecyclePermissionDenied):
            admin_set_mpa_lifecycle(
                mpa_id=mpa_id, target_status="archived", actor=User.objects.get(pk=self.staff_id), reason="x"
            )
        User.objects.filter(pk=self.other_admin_id).update(status="inactive")
        with self.assertRaises(LifecyclePermissionDenied):
            admin_set_mpa_lifecycle(
                mpa_id=mpa_id, target_status="archived", actor=User.objects.get(pk=self.other_admin_id), reason="x"
            )
        self.assertEqual(Mpa.objects.get(pk=mpa_id).status, "active")

    # --- 4-5: MPA archive / reactivate ---------------------------------------------------

    def test_admin_archive_and_reactivate_mpa_directly(self):
        mpa_id, parent_id, _ = self._mpa()
        boundaries_before = sorted(
            MpaComponentBoundaryVersion.objects.values_list("boundary_version_id", "status")
        )
        approvals_before = ApprovalRequest.objects.count()
        notifications_before = Notification.objects.count()
        self.assertIn(str(mpa_id), self._public())
        url = f"/api/v1/mpas/{mpa_id}/archive/"

        for bad in ({}, {"reason": "   "}, {"reason": "x", "status": "active"}):
            self.assertEqual(self.admin.post(url, bad, format="json").status_code, 400, bad)
        self.assertEqual(Mpa.objects.get(pk=mpa_id).status, "active")

        with mock.patch.object(lifecycle_commands, "invalidate_public_cache_on_commit") as invalidate:
            archived = self.admin.post(url, {"reason": "  Seasonal closure ended.  "}, format="json")
        self.assertEqual(archived.status_code, 200, archived.content)
        invalidate.assert_called_with(PUBLIC_MPA_CACHE_KEY)
        mpa = Mpa.objects.get(pk=mpa_id)
        self.assertEqual((mpa.status, mpa.archive_reason), ("archived", "Seasonal closure ended."))
        self.assertEqual(mpa.archived_by_id, self.admin_id)
        self.assertIsNotNone(mpa.archived_at)
        self.assertNotIn(str(mpa_id), self._public())
        self.assertNotIn(mpa_id, set(eligible_mpas().values_list("mpa_id", flat=True)))

        audit = AuditLog.objects.get(action="mpa_archived", entity_id=mpa_id)
        self.assertEqual(audit.actor_user_id, self.admin_id)
        self.assertEqual(audit.metadata["route"], "direct_admin")
        self.assertIs(audit.metadata["independent_review"], False)
        self.assertEqual(audit.metadata["reason"], "Seasonal closure ended.")
        self.assertEqual(audit.metadata["previous_snapshot"]["status"], "active")
        self.assertEqual(audit.metadata["new_snapshot"]["status"], "archived")
        self.assertEqual(audit.metadata["new_snapshot"]["archived_by"], str(self.admin_id))

        # Stale: archiving again is a conflict that changes nothing.
        again = self.admin.post(url, {"reason": "again"}, format="json")
        self.assertEqual((again.status_code, self._code(again)), (409, "stale_mpa_request"))

        reactivated = self.admin.post(f"/api/v1/mpas/{mpa_id}/reactivate/", {}, format="json")
        self.assertEqual(reactivated.status_code, 200, reactivated.content)
        mpa = Mpa.objects.get(pk=mpa_id)
        self.assertEqual((mpa.status, mpa.archived_at, mpa.archived_by_id, mpa.archive_reason), ("active", None, None, None))
        self.assertIn(str(mpa_id), self._public())  # existing verified geometry is eligible again
        self.assertIn(mpa_id, set(eligible_mpas().values_list("mpa_id", flat=True)))
        self.assertEqual(
            boundaries_before,
            sorted(MpaComponentBoundaryVersion.objects.values_list("boundary_version_id", "status")),
            "no boundary was created, changed or published",
        )
        self.assertTrue(AuditLog.objects.filter(action="mpa_reactivated", entity_id=mpa_id).exists())
        # 18: a direct change creates no approval record and no notification.
        self.assertEqual(ApprovalRequest.objects.count(), approvals_before)
        self.assertEqual(Notification.objects.count(), notifications_before)
        missing = self.admin.post(f"/api/v1/mpas/{uuid.uuid4()}/reactivate/", {}, format="json")
        self.assertEqual(missing.status_code, 404)

    # --- 6-8: component retire / reactivate ---------------------------------------------

    def test_admin_retire_and_reactivate_component_with_hierarchy_rules(self):
        mpa_id, parent_id, child_id = self._mpa()
        retire_child = f"/api/v1/components/{child_id}/retire/"
        retire_parent = f"/api/v1/components/{parent_id}/retire/"

        self.assertEqual(self.admin.post(retire_child, {}, format="json").status_code, 400, "reason required")
        blocked = self.admin.post(retire_parent, {"reason": "Merge"}, format="json")
        self.assertEqual((blocked.status_code, self._code(blocked)), (400, "active_children_prevent_retirement"))

        with mock.patch.object(lifecycle_commands, "invalidate_public_cache_on_commit") as invalidate:
            retired = self.admin.post(retire_child, {"reason": "Merged into parent"}, format="json")
        self.assertEqual(retired.status_code, 200, retired.content)
        invalidate.assert_called_with(PUBLIC_MPA_CACHE_KEY)
        child = MpaSpatialComponent.objects.get(pk=child_id)
        self.assertEqual((child.status, child.retirement_reason, child.retired_by_id), ("retired", "Merged into parent", self.admin_id))
        self.assertIn(str(mpa_id), self._public(), "retiring a child does not hide the MPA")
        audit = AuditLog.objects.get(action="component_retired", entity_id=child_id)
        self.assertEqual((audit.metadata["route"], audit.metadata["operation"]), ("direct_admin", "retire"))
        self.assertEqual(audit.metadata["previous_snapshot"]["status"], "active")
        self.assertEqual(audit.metadata["new_snapshot"]["retired_by"], str(self.admin_id))
        self.assertEqual(audit.mpa_id, mpa_id)
        again = self.admin.post(retire_child, {"reason": "again"}, format="json")
        self.assertEqual((again.status_code, self._code(again)), (409, "stale_component_request"))

        # A retired parent blocks reactivating its child.
        self.assertEqual(self.admin.post(retire_parent, {"reason": "Merge"}, format="json").status_code, 409)  # last top-level: needs acknowledgement
        ack = {"public_visibility_acknowledgement": {"mpa_id": str(mpa_id)}}
        self.assertEqual(self.admin.post(retire_parent, {"reason": "Merge", **ack}, format="json").status_code, 200)
        inactive_parent = self.admin.post(f"/api/v1/components/{child_id}/reactivate/", {}, format="json")
        self.assertEqual((inactive_parent.status_code, self._code(inactive_parent)), (400, "parent_component_inactive"))
        self.assertEqual(self.admin.post(f"/api/v1/components/{parent_id}/reactivate/", {}, format="json").status_code, 200)
        reactivated = self.admin.post(f"/api/v1/components/{child_id}/reactivate/", {}, format="json")
        self.assertEqual(reactivated.status_code, 200, reactivated.content)
        child = MpaSpatialComponent.objects.get(pk=child_id)
        self.assertEqual((child.status, child.retired_at, child.retired_by_id, child.retirement_reason), ("active", None, None, None))

    def test_reactivation_enforces_parent_containment(self):
        _, _, child_id = self._mpa(child_status="retired", child_wkt=OUTSIDE_WKT)
        response = self.admin.post(f"/api/v1/components/{child_id}/reactivate/", {}, format="json")
        self.assertEqual(response.status_code, 400, response.content)
        self.assertEqual(MpaSpatialComponent.objects.get(pk=child_id).status, "retired")

    def test_component_lifecycle_refused_beneath_archived_mpa(self):
        mpa_id, _, child_id = self._mpa()
        self.assertEqual(self.admin.post(f"/api/v1/mpas/{mpa_id}/archive/", {"reason": "Closed"}, format="json").status_code, 200)
        response = self.admin.post(f"/api/v1/components/{child_id}/retire/", {"reason": "x"}, format="json")
        self.assertEqual((response.status_code, self._code(response)), (409, "stale_component_request"))

    # --- 14: public-visibility acknowledgement ------------------------------------------

    def test_retiring_the_last_top_level_component_needs_acknowledgement(self):
        mpa_id, parent_id, _ = self._mpa(with_child=False)
        other_id, _, _ = self._mpa("Other MPA", with_child=False)
        url = f"/api/v1/components/{parent_id}/retire/"
        body = {"reason": "Boundary merged elsewhere"}
        self.assertIn(str(mpa_id), self._public())

        refused = self.admin.post(url, body, format="json")
        self.assertEqual((refused.status_code, self._code(refused)), (409, "unacknowledged_public_visibility_conflict"))
        self.assertIn("no longer have any active top-level component", refused.data["issues"][0]["detail"])
        self.assertEqual(refused.data["issues"][0]["context"]["mpa_id"], str(mpa_id))
        self.assertEqual(MpaSpatialComponent.objects.get(pk=parent_id).status, "active", "rolled back")
        self.assertFalse(AuditLog.objects.filter(action="component_retired").exists(), "rolled back")

        wrong = self.admin.post(url, {**body, "public_visibility_acknowledgement": {"mpa_id": str(other_id)}}, format="json")
        self.assertEqual(wrong.status_code, 409)
        malformed = self.admin.post(url, {**body, "public_visibility_acknowledgement": {"x": 1}}, format="json")
        self.assertEqual(malformed.status_code, 400)

        done = self.admin.post(url, {**body, "public_visibility_acknowledgement": {"mpa_id": str(mpa_id)}}, format="json")
        self.assertEqual(done.status_code, 200, done.content)
        self.assertNotIn(str(mpa_id), self._public())
        self.assertIn(str(other_id), self._public())
        impact = AuditLog.objects.get(action="public_visibility_impact_acknowledged", mpa_id=mpa_id)
        self.assertEqual(impact.actor_user_id, self.admin_id)
        self.assertTrue(AuditLog.objects.filter(action="component_retired", entity_id=parent_id).exists())

        # Reactivation restores the existing verified boundary; an acknowledgement is refused when nothing is hidden.
        unexpected = self.admin.post(
            f"/api/v1/components/{parent_id}/reactivate/",
            {"public_visibility_acknowledgement": {"mpa_id": str(mpa_id)}}, format="json",
        )
        self.assertEqual(unexpected.status_code, 400)
        restored = self.admin.post(f"/api/v1/components/{parent_id}/reactivate/", {}, format="json")
        self.assertEqual(restored.status_code, 200, restored.content)
        self.assertIn(str(mpa_id), self._public())

    def test_approval_routed_retirement_requires_the_same_acknowledgement(self):
        mpa_id, parent_id, _ = self._mpa(with_child=False)
        created = self.staff.post(
            "/api/v1/approvals/",
            {"request_type": "mpa_component", "action": "retire", "target_spatial_component_id": str(parent_id),
             "target_mpa_id": str(mpa_id), "reason": "Merged"},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        approve = f"/api/v1/approvals/{created.data['approval_request_id']}/approve/"
        refused = self.admin.post(approve, {}, format="json")
        self.assertEqual((refused.status_code, self._code(refused)), (409, "unacknowledged_public_visibility_conflict"))
        self.assertEqual(MpaSpatialComponent.objects.get(pk=parent_id).status, "active")
        self.assertEqual(ApprovalRequest.objects.get(pk=created.data["approval_request_id"]).status, "pending")
        done = self.admin.post(approve, {"public_visibility_acknowledgement": {"mpa_id": str(mpa_id)}}, format="json")
        self.assertEqual(done.status_code, 200, done.content)
        component = MpaSpatialComponent.objects.get(pk=parent_id)
        self.assertEqual((component.status, component.retired_by_id), ("retired", self.admin_id))
        self.assertNotIn(str(mpa_id), self._public())

    # --- 15-17: approval routing is preserved and uses the shared commands ----------------

    def test_staff_requests_still_route_through_approvals_and_use_shared_commands(self):
        mpa_id, _, child_id = self._mpa()
        with mock.patch.object(lifecycle_commands, "apply_mpa_lifecycle", wraps=lifecycle_commands.apply_mpa_lifecycle) as mpa_cmd, \
                mock.patch.object(lifecycle_commands, "apply_component_lifecycle", wraps=lifecycle_commands.apply_component_lifecycle) as component_cmd:
            for body in (
                {"request_type": "mpa_component", "action": "retire", "target_spatial_component_id": str(child_id),
                 "target_mpa_id": str(mpa_id), "reason": "Merged"},
                {"request_type": "mpa", "action": "archive", "target_mpa_id": str(mpa_id), "reason": "Closed"},
            ):
                created = self.staff.post("/api/v1/approvals/", body, format="json")
                self.assertEqual(created.status_code, 201, created.content)
                self.assertEqual(self.admin.get("/api/v1/mpas/").status_code, 200)
                approved = self.other_admin.post(f"/api/v1/approvals/{created.data['approval_request_id']}/approve/", {}, format="json")
                self.assertEqual(approved.status_code, 200, approved.content)
            self.assertEqual(component_cmd.call_count, 1)
            self.assertEqual(mpa_cmd.call_count, 1)
            self.assertFalse(component_cmd.call_args.kwargs["require_reason"])
        mpa = Mpa.objects.get(pk=mpa_id)
        self.assertEqual((mpa.status, mpa.archived_by_id, mpa.archive_reason), ("archived", self.other_admin_id, "Closed"))
        self.assertEqual(MpaSpatialComponent.objects.get(pk=child_id).retired_by_id, self.other_admin_id)
        decision = AuditLog.objects.get(action="approval_request_approved", entity_type="mpa")
        self.assertEqual(decision.metadata["requester_id"], str(self.staff_id))
        self.assertTrue(Notification.objects.filter(recipient_user_id=self.staff_id, notification_type="approval_approved").exists())

    def test_admin_self_approval_of_a_lifecycle_request_is_still_allowed(self):
        """Documented policy (migration 010): an Admin may decide their own request; it is not independent review."""
        mpa_id, _, _ = self._mpa()
        created = self.admin.post(
            "/api/v1/approvals/", {"request_type": "mpa", "action": "archive", "target_mpa_id": str(mpa_id), "reason": "Closed"},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        approved = self.admin.post(f"/api/v1/approvals/{created.data['approval_request_id']}/approve/", {}, format="json")
        self.assertEqual(approved.status_code, 200, approved.content)
        request = ApprovalRequest.objects.get(pk=created.data["approval_request_id"])
        self.assertEqual((request.requester_id, request.reviewer_id), (self.admin_id, self.admin_id))
        self.assertEqual(Mpa.objects.get(pk=mpa_id).archived_by_id, self.admin_id)

    def test_pending_request_goes_stale_after_a_direct_change_and_is_not_rewritten(self):
        mpa_id, _, _ = self._mpa()
        created = self.staff.post(
            "/api/v1/approvals/", {"request_type": "mpa", "action": "archive", "target_mpa_id": str(mpa_id), "reason": "Closed"},
            format="json",
        )
        request_id = created.data["approval_request_id"]
        before = ApprovalRequest.objects.values().get(pk=request_id)
        self.assertEqual(self.admin.post(f"/api/v1/mpas/{mpa_id}/archive/", {"reason": "Direct"}, format="json").status_code, 200)
        stale = self.admin.post(f"/api/v1/approvals/{request_id}/approve/", {}, format="json")
        self.assertEqual((stale.status_code, self._code(stale)), (409, "stale_mpa_request"))
        self.assertEqual(ApprovalRequest.objects.values().get(pk=request_id), before, "request untouched, still pending")
        self.assertEqual(Mpa.objects.get(pk=mpa_id).archive_reason, "Direct", "newer decision not overwritten")

    def test_direct_and_approved_routes_produce_the_same_domain_result(self):
        direct_mpa, direct_parent, direct_child = self._mpa("Parity Direct")
        routed_mpa, routed_parent, routed_child = self._mpa("Parity Routed")

        def state(mpa_id, child_id):
            mpa, child = Mpa.objects.get(pk=mpa_id), MpaSpatialComponent.objects.get(pk=child_id)
            return (
                (mpa.status, mpa.archived_at is not None, mpa.archived_by_id, mpa.archive_reason),
                (child.status, child.retired_by_id, child.retirement_reason, child.retired_at is not None),
            )

        def run(mpa_id, child_id, *, direct):
            states = []
            steps = [
                ("component", "retire", child_id, "Merged"),
                ("mpa", "archive", mpa_id, "Closed"),
                ("mpa", "reactivate", mpa_id, None),
            ]
            for kind, action, target, reason in steps:
                if direct:
                    path = f"/api/v1/{'mpas' if kind == 'mpa' else 'components'}/{target}/{action}/"
                    response = self.admin.post(path, {"reason": reason} if reason else {}, format="json")
                else:
                    body = {"request_type": "mpa" if kind == "mpa" else "mpa_component", "action": action}
                    body["target_mpa_id" if kind == "mpa" else "target_spatial_component_id"] = str(target)
                    if kind == "component":
                        body["target_mpa_id"] = str(mpa_id)
                    if reason:
                        body["reason"] = reason
                    created = self.staff.post("/api/v1/approvals/", body, format="json")
                    self.assertEqual(created.status_code, 201, created.content)
                    response = self.admin.post(f"/api/v1/approvals/{created.data['approval_request_id']}/approve/", {}, format="json")
                self.assertEqual(response.status_code, 200, (direct, action, response.content))
                states.append(state(mpa_id, child_id))
            return states

        direct_states = run(direct_mpa, direct_child, direct=True)
        routed_states = run(routed_mpa, routed_child, direct=False)
        self.assertEqual(direct_states, routed_states, "identical domain state after every step, including the archived state")
        self.assertEqual(direct_states[1][0], ("archived", True, self.admin_id, "Closed"))
        self.assertEqual(direct_states[0][1], ("retired", self.admin_id, "Merged", True))
        self.assertEqual(ApprovalRequest.objects.filter(target_mpa_id=direct_mpa).count(), 0, "direct route made no approval records")
        self.assertEqual(ApprovalRequest.objects.filter(target_mpa_id=routed_mpa).count(), 3)

    def test_retired_component_leaves_public_and_researcher_spatial_output_and_returns_with_its_boundary(self):
        import json

        from apps.research.selectors import build_mpa_boundaries

        mpa_id, _, child_id = self._mpa()
        boundary_id = str(MpaComponentBoundaryVersion.objects.get(spatial_component_id=child_id, status="current").boundary_version_id)

        def public_payload():
            cache.clear()
            items = APIClient().get("/api/v1/public/mpas/").json()
            return json.dumps([item for item in items if item["id"] == str(mpa_id)], default=str)

        def researcher_payload():
            return json.dumps(build_mpa_boundaries([Mpa.objects.get(pk=mpa_id)]), default=str)

        for label, payload in (("public", public_payload), ("researcher", researcher_payload)):
            self.assertIn(str(child_id), payload(), f"{label}: the active child is present before retirement")
        self.assertEqual(self.admin.post(f"/api/v1/components/{child_id}/retire/", {"reason": "Merged"}, format="json").status_code, 200)
        for label, payload in (("public", public_payload), ("researcher", researcher_payload)):
            text = payload()
            self.assertNotIn(str(child_id), text, f"{label}: a retired component is excluded")
            self.assertNotIn(boundary_id, text, f"{label}: nor its boundary")
        self.assertEqual(self.admin.post(f"/api/v1/components/{child_id}/reactivate/", {}, format="json").status_code, 200)
        for label, payload in (("public", public_payload), ("researcher", researcher_payload)):
            self.assertIn(str(child_id), payload(), f"{label}: reactivation restores the component")
        self.assertEqual(
            str(MpaComponentBoundaryVersion.objects.get(spatial_component_id=child_id, status="current").boundary_version_id),
            boundary_id,
            "the same existing boundary version is current again; none was created",
        )

    def test_research_spatial_eligibility_follows_lifecycle(self):
        from apps.research.selectors import build_mpa_boundaries

        mpa_id, _, _ = self._mpa()

        def spatial():
            return build_mpa_boundaries(list(eligible_mpas().filter(pk=mpa_id)))

        self.assertTrue(spatial())
        self.admin.post(f"/api/v1/mpas/{mpa_id}/archive/", {"reason": "Closed"}, format="json")
        self.assertFalse(spatial())
        self.admin.post(f"/api/v1/mpas/{mpa_id}/reactivate/", {}, format="json")
        self.assertTrue(spatial())

    # --- Phase 2E-H final verification -------------------------------------------------------------

    def _issue_researcher(self, name="Lifecycle probe"):
        return issue_research_client(
            actor=User.objects.get(pk=self.admin_id), name=name, organization="Test University",
            contact_email="probe@example.invalid", purpose="Lifecycle authorization probe",
            scopes=["mpas:read", "spatial:read"], expires_at=timezone.now() + timedelta(days=1),
        )

    def test_real_researcher_credentials_expired_revoked_and_invalid_cannot_use_direct_endpoints(self):
        mpa_id, _, child_id = self._mpa()
        anonymous = {url: APIClient().post(url, body, format="json") for url, body in self._lifecycle_urls(mpa_id, child_id)}
        self.assertTrue(all(response.status_code == 401 for response in anonymous.values()), "anonymous gets 401")
        staff_body = self.staff.post(f"/api/v1/mpas/{mpa_id}/archive/", {"reason": "x"}, format="json")
        self.assertEqual(staff_body.status_code, 403)
        self.assertIn("detail", staff_body.data)

        def research_get(token):
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
            return client.get("/api/v1/research/mpas/")

        def assert_refused(token, label):
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
            for url, body in self._lifecycle_urls(mpa_id, child_id):
                response = client.post(url, body, format="json")
                # Same convention as an anonymous caller: the dashboard authenticator does not recognise a research token.
                self.assertEqual(response.status_code, anonymous[url].status_code, f"{label} {url}")

        valid = self._issue_researcher("Valid")
        self.assertEqual(research_get(valid.token).status_code, 200, "control: the credential is genuinely valid for research reads")
        assert_refused(valid.token, "valid research credential")

        expired = self._issue_researcher("Expired")
        ResearchApiClient.objects.filter(pk=expired.client.pk).update(created_at=timezone.now() - timedelta(minutes=5), expires_at=timezone.now() - timedelta(minutes=1))
        self.assertEqual(research_get(expired.token).status_code, 401, "control: expired is refused by the research API")
        assert_refused(expired.token, "expired")

        revoked = self._issue_researcher("Revoked")
        revoke_research_client(actor=User.objects.get(pk=self.admin_id), client_id=revoked.client.pk, reason="test")
        self.assertEqual(research_get(revoked.token).status_code, 401, "control: revoked is refused by the research API")
        assert_refused(revoked.token, "revoked")

        tampered = valid.token[:-1] + ("A" if valid.token[-1] != "A" else "B")
        self.assertEqual(research_get(tampered).status_code, 401)
        assert_refused(tampered, "tampered")
        assert_refused("not-a-token", "garbage")

        # And the reverse: a dashboard JWT never authenticates the research API.
        jwt_client = APIClient()
        jwt_client.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(User.objects.get(pk=self.admin_id))['access']}")
        self.assertEqual(jwt_client.get("/api/v1/research/mpas/").status_code, 401)

        self.assertEqual(Mpa.objects.get(pk=mpa_id).status, "active")
        self.assertEqual(MpaSpatialComponent.objects.get(pk=child_id).status, "active")
        self.assertFalse(AuditLog.objects.filter(action__in=["mpa_archived", "mpa_reactivated", "component_retired", "component_reactivated"]).exists())

    def test_staff_requested_last_top_level_retirement_full_approval_trail(self):
        from apps.research.selectors import build_mpa_boundaries

        mpa_id, parent_id, _ = self._mpa(with_child=False)
        created = self.staff.post(
            "/api/v1/approvals/",
            {"request_type": "mpa_component", "action": "retire", "target_spatial_component_id": str(parent_id),
             "target_mpa_id": str(mpa_id), "reason": "Boundary merged elsewhere"},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        request_id = created.data["approval_request_id"]
        self.assertEqual(
            sorted(Notification.objects.filter(request_id=request_id, notification_type="approval_submitted").values_list("recipient_user_id", flat=True)),
            sorted([self.admin_id, self.other_admin_id]),
        )
        approve = f"/api/v1/approvals/{request_id}/approve/"
        detail = self.admin.get(f"/api/v1/approvals/{request_id}/").data
        self.assertEqual((detail["request_type"], detail["action"], detail["status"]), ("mpa_component", "retire", "pending"))

        refused = self.admin.post(approve, {}, format="json")
        self.assertEqual((refused.status_code, self._code(refused)), (409, "unacknowledged_public_visibility_conflict"))
        wrong = self.admin.post(approve, {"public_visibility_acknowledgement": {"mpa_id": str(uuid.uuid4())}}, format="json")
        self.assertEqual(wrong.status_code, 409)
        self.assertEqual(ApprovalRequest.objects.get(pk=request_id).status, "pending")
        self.assertEqual(MpaSpatialComponent.objects.get(pk=parent_id).status, "active")
        self.assertFalse(AuditLog.objects.filter(action="approval_request_approved").exists(), "a refused approval leaves no decision audit")
        self.assertFalse(Notification.objects.filter(recipient_user_id=self.staff_id, notification_type="approval_approved").exists())
        self.assertIn(str(mpa_id), self._public())

        approved = self.other_admin.post(approve, {"public_visibility_acknowledgement": {"mpa_id": str(mpa_id)}}, format="json")
        self.assertEqual(approved.status_code, 200, approved.content)
        component = MpaSpatialComponent.objects.get(pk=parent_id)
        self.assertEqual((component.status, component.retired_by_id, component.retirement_reason), ("retired", self.other_admin_id, "Boundary merged elsewhere"))
        self.assertNotIn(str(mpa_id), self._public(), "public map reflects the change")
        self.assertIn(mpa_id, set(eligible_mpas().values_list("mpa_id", flat=True)), "the MPA itself stays eligible for research metadata")
        self.assertNotIn(str(parent_id), str(build_mpa_boundaries([Mpa.objects.get(pk=mpa_id)])), "Researcher spatial output no longer includes the retired component")
        decision = AuditLog.objects.get(action="approval_request_approved", approval_request_id=request_id)
        self.assertEqual((decision.actor_user_id, decision.metadata["requester_id"], decision.metadata["reviewer_id"]), (self.other_admin_id, str(self.staff_id), str(self.other_admin_id)))
        self.assertEqual(decision.metadata["public_visibility"], {
            "mpa_id": str(mpa_id), "mpa_name": "Lifecycle MPA", "hidden_from_public_map": True, "acknowledged": True,
        })
        self.assertEqual((decision.metadata["previous_snapshot"]["status"], decision.metadata["approved_snapshot"]["status"]), ("active", "retired"))
        self.assertEqual(AuditLog.objects.filter(action="approval_request_approved").count(), 1)
        self.assertEqual(Notification.objects.filter(recipient_user_id=self.staff_id, notification_type="approval_approved").count(), 1)

    def test_direct_operations_leave_boundaries_untouched_and_audit_exactly_the_intended_entries(self):
        mpa_id, parent_id, child_id = self._mpa()

        def boundary_rows():
            return list(MpaComponentBoundaryVersion.objects.order_by("boundary_version_id").values())

        before = boundary_rows()
        notifications_before = Notification.objects.count()
        for url, body in (
            (f"/api/v1/components/{child_id}/retire/", {"reason": "Merged"}),
            (f"/api/v1/components/{child_id}/reactivate/", {}),
            (f"/api/v1/mpas/{mpa_id}/archive/", {"reason": "Closed"}),
            (f"/api/v1/mpas/{mpa_id}/reactivate/", {}),
        ):
            self.assertEqual(self.admin.post(url, body, format="json").status_code, 200, url)
        self.assertEqual(before, boundary_rows(), "boundary versions are unchanged: nothing created, published or altered")
        for component_id in (parent_id, child_id):
            self.assertEqual(MpaComponentBoundaryVersion.objects.filter(spatial_component_id=component_id, status="current").count(), 1)
        trail = list(AuditLog.objects.filter(mpa_id=mpa_id).order_by("created_at").values_list("action", flat=True))
        self.assertEqual(trail, ["component_retired", "component_reactivated", "mpa_archived", "mpa_reactivated"], "exactly the four intended entries")
        self.assertEqual(ApprovalRequest.objects.count(), 0)
        self.assertEqual(Notification.objects.count(), notifications_before)

    def test_rejected_invalid_transitions_write_no_audit_and_change_nothing(self):
        mpa_id, parent_id, child_id = self._mpa()
        attempts = (
            (f"/api/v1/mpas/{mpa_id}/reactivate/", {}, 409),
            (f"/api/v1/components/{child_id}/reactivate/", {}, 409),
            (f"/api/v1/components/{parent_id}/retire/", {"reason": "x"}, 400),
        )
        for url, body, expected in attempts:
            self.assertEqual(self.admin.post(url, body, format="json").status_code, expected, url)
        self.assertFalse(AuditLog.objects.filter(mpa_id=mpa_id).exists())
        self.assertEqual(MpaSpatialComponent.objects.filter(mpa_id=mpa_id, status="active").count(), 2)
