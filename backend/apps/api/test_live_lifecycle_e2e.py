"""Phase 2E-H: real browser-to-backend lifecycle end-to-end verification (opt-in).

Starts a Django live server on the isolated test database, commits synthetic fixtures (never real records), then runs
``src/app/test-utils/phase2eHLiveE2e.ts`` (real Chromium sessions through the actual React app, no mocked API) and finally
asserts the resulting database state here.

Opt-in (``RUN_DATABASE_TESTS=true`` plus ``RUN_LIVE_E2E=true``)::

    $env:RUN_DATABASE_TESTS="true"; $env:RUN_LIVE_E2E="true"
    python manage.py test apps.api.test_live_lifecycle_e2e --noinput
"""

import json
import os
import shutil
import subprocess
import tempfile
import unittest
import uuid
from datetime import timedelta
from pathlib import Path

from django.conf import settings
from django.db import connection
from django.test import LiveServerTestCase, override_settings
from django.utils import timezone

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
from apps.identity.services import issue_login_tokens
from apps.research.services import issue_research_client

REPO_ROOT = Path(settings.BASE_DIR).parent
ENABLED = all(os.getenv(name, "").lower() in {"1", "true", "yes"} for name in ("RUN_DATABASE_TESTS", "RUN_LIVE_E2E"))
PARENT_WKT = "MULTIPOLYGON(((121 9, 122 9, 122 10, 121 10, 121 9)))"
INSIDE_WKT = "MULTIPOLYGON(((121.2 9.2, 121.4 9.2, 121.4 9.4, 121.2 9.4, 121.2 9.2)))"
SOLO_WKT = "MULTIPOLYGON(((123 9, 124 9, 124 10, 123 10, 123 9)))"


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true and RUN_LIVE_E2E=true (starts a live server and real browsers).")
@override_settings(
    RESEARCH_API_TOKEN_HMAC_KEY="live-lifecycle-research-hmac-key",
    STATIC_URL="/static/",
    MEDIA_URL="/media/",
    REST_FRAMEWORK={**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"], "auth_refresh": "1000/min"}},
)
class Phase2eHLiveLifecycleE2E(LiveServerTestCase):
    host = "127.0.0.1"

    def _user(self, cursor, name, role_code):
        user_id = uuid.uuid4()
        cursor.execute(
            "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES (%s, %s, %s, %s, 'active')",
            [user_id, Role.objects.get(role_code=role_code).role_id, f"{user_id}@example.invalid", name],
        )
        return user_id

    def _mpa(self, cursor, name, now, with_child):
        mpa_id, parent_id, child_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        cursor.execute("INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, %s, 'marine sanctuary', 'active')", [mpa_id, name])
        cursor.execute(
            "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, parent_component_id, name, component_type, status, display_order) "
            "VALUES (%s, %s, NULL, %s, 'reserve', 'active', 0)",
            [parent_id, mpa_id, f"{name.split()[0]} Parent"],
        )
        wkt = PARENT_WKT if with_child else SOLO_WKT
        cursor.execute(
            "INSERT INTO mpa_component_boundary_versions (boundary_version_id, spatial_component_id, geometry, status, verification_status, "
            "verified_by, verified_at, created_by, created_at, updated_at) VALUES (%s, %s, ST_GeomFromText(%s, 4326), 'current', 'verified', %s, %s, %s, %s, %s)",
            [uuid.uuid4(), parent_id, wkt, self.admin_id, now, self.staff_id, now, now],
        )
        if with_child:
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, parent_component_id, name, component_type, status, display_order) "
                "VALUES (%s, %s, %s, %s, 'zone', 'active', 1)",
                [child_id, mpa_id, parent_id, f"{name.split()[0]} Child"],
            )
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions (boundary_version_id, spatial_component_id, geometry, status, verification_status, "
                "verified_by, verified_at, created_by, created_at, updated_at) VALUES (%s, %s, ST_GeomFromText(%s, 4326), 'current', 'verified', %s, %s, %s, %s, %s)",
                [uuid.uuid4(), child_id, INSIDE_WKT, self.admin_id, now, self.staff_id, now, now],
            )
        return mpa_id, parent_id, child_id

    def setUp(self):
        now = timezone.now()
        with connection.cursor() as cursor:
            self.admin_id = self._user(cursor, "Lifecycle E2E Admin", "admin")
            self.admin2_id = self._user(cursor, "Lifecycle E2E Admin Two", "admin")
            self.admin3_id = self._user(cursor, "Lifecycle E2E Admin Three", "admin")
            self.staff_id = self._user(cursor, "Lifecycle E2E Staff", "staff")
            self.mpa_id, self.parent_id, self.child_id = self._mpa(cursor, "Life MPA", now, True)
            self.solo_id, self.solo_parent_id, _ = self._mpa(cursor, "Solo MPA", now, False)
        self.admin = User.objects.get(pk=self.admin_id)
        self.staff = User.objects.get(pk=self.staff_id)
        self.research_token = issue_research_client(
            actor=self.admin, name="Lifecycle live E2E client", organization="Test University", contact_email="live@example.invalid",
            purpose="Phase 2E-H live lifecycle verification", scopes=["mpas:read", "spatial:read"], expires_at=timezone.now() + timedelta(days=1),
        ).token
        self.boundaries_before = sorted(MpaComponentBoundaryVersion.objects.values_list("boundary_version_id", "status", "verification_status", "updated_at"))

    def test_lifecycle_flows_in_real_browsers(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required")
        artifacts = Path(os.getenv("E2E_ARTIFACT_DIR", str(Path(tempfile.gettempdir()) / "mpa-e2e-lifecycle-artifacts")))
        artifacts.mkdir(parents=True, exist_ok=True)
        env = {
            **os.environ,
            "E2E_API_URL": f"{self.live_server_url}/api/v1",
            "E2E_ADMIN_REFRESH": issue_login_tokens(self.admin)["refresh"],
            "E2E_API_ADMIN_REFRESH": issue_login_tokens(self.admin)["refresh"],
            "E2E_ADMIN2_REFRESH": issue_login_tokens(User.objects.get(pk=self.admin2_id))["refresh"],
            "E2E_ADMIN3_REFRESH": issue_login_tokens(User.objects.get(pk=self.admin3_id))["refresh"],
            "E2E_STAFF_REFRESH": issue_login_tokens(self.staff)["refresh"],
            "E2E_API_STAFF_REFRESH": issue_login_tokens(self.staff)["refresh"],
            "E2E_RESEARCH_TOKEN": self.research_token,
            "E2E_IDS": json.dumps({
                "mpa": str(self.mpa_id), "child": str(self.child_id), "parent": str(self.parent_id),
                "solo": str(self.solo_id), "soloParent": str(self.solo_parent_id),
                "admin2": str(self.admin2_id), "admin3": str(self.admin3_id),
            }),
            "E2E_ARTIFACT_DIR": str(artifacts),
        }
        completed = subprocess.run(
            [node, "--experimental-strip-types", "src/app/test-utils/phase2eHLiveE2e.ts"],
            cwd=REPO_ROOT, env=env, capture_output=True, text=True, timeout=1500, encoding="utf-8", errors="replace",
        )
        print(completed.stdout[-6000:])
        if completed.returncode != 0:
            print(completed.stderr[-6000:])
        self.assertEqual(completed.returncode, 0, "the browser flow failed (see the printed [e2e] steps)")
        self.assertIn("[e2e] COMPLETE 8 steps", completed.stdout)
        self._assert_final_database_state()

    def _assert_final_database_state(self):
        # Direct operations: exactly the intended audit entries, all marked direct and unreviewed, none for failed attempts.
        life = AuditLog.objects.filter(mpa_id=self.mpa_id)
        by_action = {}
        for entry in life:
            by_action.setdefault(entry.action, []).append(entry)
        direct_actions = {"mpa_archived": 3, "mpa_reactivated": 3, "component_retired": 1, "component_reactivated": 1}
        for action, expected in direct_actions.items():
            self.assertEqual(len(by_action.get(action, [])), expected, action)
            for entry in by_action[action]:
                self.assertEqual(entry.actor_user_id, self.admin_id)
                self.assertEqual(entry.metadata["route"], "direct_admin")
                self.assertIs(entry.metadata["independent_review"], False)
        self.assertEqual({entry.action for entry in life} - set(direct_actions), {"approval_request_rejected"}, "no other audit entries for the MPA")
        first = min(by_action["mpa_archived"], key=lambda entry: entry.created_at)
        self.assertEqual(first.metadata["reason"], "E2E seasonal closure")
        self.assertEqual((first.metadata["previous_snapshot"]["status"], first.metadata["new_snapshot"]["status"]), ("active", "archived"))
        # No fictitious approval records: the only request for Life MPA is Staff's, and it was rejected as superseded.
        life_requests = ApprovalRequest.objects.filter(target_mpa_id=self.mpa_id)
        self.assertEqual(life_requests.count(), 1)
        staff_request = life_requests.get()
        self.assertEqual((staff_request.requester_id, staff_request.status, staff_request.action), (self.staff_id, "rejected", "archive"))
        self.assertTrue(Notification.objects.filter(recipient_user_id=self.staff_id, notification_type="approval_rejected", request_id=staff_request.approval_request_id).exists())
        # Final lifecycle state of the Life MPA and its components.
        mpa = Mpa.objects.get(pk=self.mpa_id)
        self.assertEqual((mpa.status, mpa.archived_at, mpa.archived_by_id), ("active", None, None))
        self.assertEqual(set(MpaSpatialComponent.objects.filter(mpa_id=self.mpa_id).values_list("status", flat=True)), {"active"})
        # Solo MPA: the approval-routed retirement with the public-visibility acknowledgement.
        solo_request = ApprovalRequest.objects.get(target_mpa_id=self.solo_id)
        self.assertEqual((solo_request.requester_id, solo_request.reviewer_id, solo_request.status, solo_request.action), (self.staff_id, self.admin_id, "approved", "retire"))
        solo_parent = MpaSpatialComponent.objects.get(pk=self.solo_parent_id)
        self.assertEqual((solo_parent.status, solo_parent.retired_by_id), ("retired", self.admin_id))
        decision = AuditLog.objects.get(action="approval_request_approved", approval_request_id=solo_request.approval_request_id)
        self.assertEqual(decision.metadata["public_visibility"]["acknowledged"], True)
        self.assertEqual(decision.metadata["public_visibility"]["mpa_id"], str(self.solo_id))
        self.assertEqual(AuditLog.objects.filter(action="approval_request_approved").count(), 1)
        self.assertEqual(Notification.objects.filter(recipient_user_id=self.staff_id, notification_type="approval_approved").count(), 1)
        # Boundaries: nothing created, published or altered by any lifecycle operation.
        self.assertEqual(
            self.boundaries_before,
            sorted(MpaComponentBoundaryVersion.objects.values_list("boundary_version_id", "status", "verification_status", "updated_at")),
        )
        # The permission changes made by the 403/401 steps: the withdrawn Admins changed nothing.
        self.assertEqual(User.objects.get(pk=self.admin2_id).role.role_code, "staff")
        self.assertEqual(User.objects.get(pk=self.admin3_id).status, "inactive")
