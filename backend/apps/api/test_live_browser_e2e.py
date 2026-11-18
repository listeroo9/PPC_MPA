"""Phase 2B B7: real browser-to-backend end-to-end verification (opt-in).

Starts a Django live server on the isolated test database, builds committed fixtures, then runs
``src/app/test-utils/phase2bLiveE2e.ts`` (real Chromium sessions for a Staff user and an Admin through the
actual React app, no mocked API) and finally asserts the resulting database state here.

Opt-in (``RUN_LIVE_E2E=true`` plus ``RUN_DATABASE_TESTS=true``): it commits data and needs Node, Chromium and
the Vite dev server, so it is not part of the default suite.

    $env:RUN_DATABASE_TESTS="true"; $env:RUN_LIVE_E2E="true"
    python manage.py test apps.api.test_live_browser_e2e --noinput
"""

import os
import shutil
import subprocess
import tempfile
import unittest
import uuid
from datetime import date, timedelta
from pathlib import Path

from django.conf import settings
from django.db import connection
from django.test import LiveServerTestCase, override_settings
from django.utils import timezone

from apps.domain.models import (
    ApprovalRequest,
    AuditLog,
    EcosystemRecord,
    Mpa,
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    Notification,
    Ordinance,
    OrdinanceMpa,
    OrdinanceRelationship,
    Role,
    User,
)
from apps.domain.selectors import legal as legal_selectors
from apps.identity.services import issue_login_tokens
from apps.research.services import issue_research_client

REPO_ROOT = Path(settings.BASE_DIR).parent
ENABLED = all(os.getenv(name, "").lower() in {"1", "true", "yes"} for name in ("RUN_DATABASE_TESTS", "RUN_LIVE_E2E"))
PARENT_WKT = "MULTIPOLYGON(((121 9, 122 9, 122 10, 121 10, 121 9)))"


@unittest.skipUnless(ENABLED, "Set RUN_DATABASE_TESTS=true and RUN_LIVE_E2E=true (starts a live server and real browsers).")
# This API-only project leaves STATIC_URL/MEDIA_URL unset, which Django's live-server static handlers cannot parse.
# Each real page navigation refreshes the session, so a 20-step browser flow would hit the production refresh throttle (20/min) and
# end the session mid-run; only that one rate is relaxed here, in this opt-in test process.
@override_settings(
    RESEARCH_API_TOKEN_HMAC_KEY="live-e2e-research-hmac-key",
    STATIC_URL="/static/",
    MEDIA_URL="/media/",
    REST_FRAMEWORK={**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"], "auth_refresh": "1000/min"}},
)
class Phase2bLiveBrowserE2E(LiveServerTestCase):
    host = "127.0.0.1"

    def setUp(self):
        now = timezone.now()
        self.admin_id, self.staff_id = uuid.uuid4(), uuid.uuid4()
        self.mpa_id, self.component_id = uuid.uuid4(), uuid.uuid4()
        self.ordinance_id, self.doc_id = uuid.uuid4(), uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'E2E Admin', 'active'), (%s, %s, %s, 'E2E Staff', 'active')",
                [
                    self.admin_id, Role.objects.get(role_code="admin").role_id, f"{self.admin_id}@example.invalid",
                    self.staff_id, Role.objects.get(role_code="staff").role_id, f"{self.staff_id}@example.invalid",
                ],
            )
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, barangay, declared_area_ha, status) "
                "VALUES (%s, 'E2E Existing MPA', 'marine sanctuary', 'Tagburos', 10.2500, 'active')",
                [self.mpa_id],
            )
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, name, component_type, status, display_order) "
                "VALUES (%s, %s, 'E2E Existing Zone', 'reserve', 'active', 0)",
                [self.component_id, self.mpa_id],
            )
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions (boundary_version_id, spatial_component_id, geometry, status, "
                "verification_status, verified_by, verified_at, created_at, updated_at) VALUES "
                "(%s, %s, ST_GeomFromText(%s, 4326), 'current', 'verified', %s, %s, %s, %s)",
                [uuid.uuid4(), self.component_id, PARENT_WKT, self.admin_id, now, now, now],
            )
            cursor.execute(
                "INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body, legal_status) "
                "VALUES (%s, 'E2E-100', 'E2E Existing Ordinance', 'City Council', 'active')",
                [self.ordinance_id],
            )
            cursor.execute(
                "INSERT INTO ordinance_mpas (ordinance_id, mpa_id, relationship_scope, is_primary) VALUES (%s, %s, 'primary', true)",
                [self.ordinance_id, self.mpa_id],
            )
            cursor.execute(
                "INSERT INTO source_documents (source_document_id, ordinance_id, file_name, storage_key, verification_status) "
                "VALUES (%s, %s, 'e2e-100.pdf', 'private/e2e-100.pdf', 'verified')",
                [self.doc_id, self.ordinance_id],
            )
        self._create_legal_fixtures(now)
        self.admin = User.objects.get(pk=self.admin_id)
        self.staff = User.objects.get(pk=self.staff_id)
        self.research_token = issue_research_client(
            actor=self.admin,
            name="Live E2E research client",
            organization="Test University",
            contact_email="live-e2e@example.invalid",
            purpose="Phase 2B live end-to-end isolation checks",
            scopes=["mpas:read", "spatial:read", "ordinances:read"],
            expires_at=timezone.now() + timedelta(days=1),
        ).token

    def _create_legal_fixtures(self, now):
        """B8d: one MPA per legal target so the resolver has one candidate each; LEG-R is linked to two MPAs (Beta primary, Gamma)."""
        self.legal_mpa = {name: uuid.uuid4() for name in ("Alpha", "Beta", "Gamma", "Delta")}
        self.legal_ordinance = {number: uuid.uuid4() for number in ("LEG-A", "LEG-R", "LEG-P")}
        with connection.cursor() as cursor:
            for name, mpa_id in self.legal_mpa.items():
                cursor.execute(
                    "INSERT INTO mpas (mpa_id, name, mpa_type, barangay, status) VALUES (%s, %s, 'marine sanctuary', 'Legal', 'active')",
                    [mpa_id, f"Legal {name}"],
                )
            for number, ordinance_id in self.legal_ordinance.items():
                cursor.execute(
                    "INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body, legal_status, date_enacted, effectivity_date) "
                    "VALUES (%s, %s, %s, 'City Council', 'active', DATE '2020-01-01', DATE '2020-02-01')",
                    [ordinance_id, number, f"Legal target {number}"],
                )
            for number, mpa, primary in (
                ("LEG-A", "Alpha", True), ("LEG-R", "Beta", True), ("LEG-R", "Gamma", False), ("LEG-P", "Delta", True),
            ):
                cursor.execute(
                    "INSERT INTO ordinance_mpas (ordinance_id, mpa_id, relationship_scope, is_primary) VALUES (%s, %s, %s, %s)",
                    [self.legal_ordinance[number], self.legal_mpa[mpa], "primary" if primary else "applicable", primary],
                )

    def test_staff_to_admin_flow_in_real_browsers(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required")
        artifacts = Path(os.getenv("E2E_ARTIFACT_DIR", str(Path(tempfile.gettempdir()) / "mpa-e2e-artifacts")))
        artifacts.mkdir(parents=True, exist_ok=True)
        env = {
            **os.environ,
            "E2E_API_URL": f"{self.live_server_url}/api/v1",
            "E2E_STAFF_REFRESH": issue_login_tokens(self.staff)["refresh"],
            "E2E_ADMIN_REFRESH": issue_login_tokens(self.admin)["refresh"],
            "E2E_API_STAFF_REFRESH": issue_login_tokens(self.staff)["refresh"],
            "E2E_API_ADMIN_REFRESH": issue_login_tokens(self.admin)["refresh"],
            "E2E_RESEARCH_TOKEN": self.research_token,
            "E2E_DOC_ID": str(self.doc_id),
            "E2E_ARTIFACT_DIR": str(artifacts),
        }
        completed = subprocess.run(
            [node, "--experimental-strip-types", "src/app/test-utils/phase2bLiveE2e.ts"],
            cwd=REPO_ROOT, env=env, capture_output=True, text=True, timeout=1500, encoding="utf-8", errors="replace",
        )
        print(completed.stdout[-6000:])
        if completed.returncode != 0:
            print(completed.stderr[-6000:])
        self.assertEqual(completed.returncode, 0, "the browser flow failed (see the printed [e2e] steps)")
        self.assertIn("[e2e] COMPLETE 22 steps", completed.stdout)
        self._assert_final_database_state()

    def _assert_final_database_state(self):
        # Step 1-5: the new MPA, its unpublished-then-verified boundary and the Staff/Admin attribution.
        new_mpa = Mpa.objects.get(name="E2E Sanctuary II")
        self.assertEqual(new_mpa.short_name, "E2E Short")
        version = MpaComponentBoundaryVersion.objects.get(spatial_component__mpa=new_mpa)
        self.assertEqual((version.status, version.verification_status), ("current", "verified"))
        self.assertEqual(version.created_by_id, self.staff_id)
        self.assertEqual(version.verified_by_id, self.admin_id)
        self.assertEqual(EcosystemRecord.objects.filter(mpa=new_mpa).count(), 0)
        self.assertEqual(list(MpaSpatialComponent.objects.filter(mpa=new_mpa).values_list("name", flat=True)), ["E2E Main Reserve"])
        # Step 6-9: approved changes applied through the existing commands; the rejected ordinance never created.
        existing = Mpa.objects.get(pk=self.mpa_id)
        self.assertEqual((existing.short_name, existing.municipality), ("E2E Short Updated", "Puerto Princesa City"))
        self.assertEqual(MpaSpatialComponent.objects.get(pk=self.component_id).name, "E2E Existing Zone (Revised)")
        self.assertEqual(Ordinance.objects.get(pk=self.ordinance_id).title, "E2E Existing Ordinance (Corrected)")
        self.assertFalse(Ordinance.objects.filter(ordinance_number="E2E-200").exists())
        self.assertFalse(Mpa.objects.filter(name="Direct MPA").exists(), "no direct write got through")
        # Requests, outcomes and attribution.
        requests = ApprovalRequest.objects.filter(requester_id=self.staff_id)
        self.assertEqual(requests.filter(status="approved").count(), 7)
        self.assertEqual(requests.filter(status="rejected").count(), 2)
        rejected = requests.get(status="rejected", action="create")
        self.assertEqual(rejected.rejection_reason, "E2E: this ordinance is not yet enacted.")
        self.assertEqual(rejected.reviewer_id, self.admin_id)
        corrected = AuditLog.objects.get(action="ordinance_corrected", ordinance_id=self.ordinance_id)
        self.assertEqual(corrected.actor_user_id, self.admin_id)
        self.assertEqual(corrected.metadata["approval_requester_id"], str(self.staff_id))
        decisions = AuditLog.objects.filter(action="approval_request_approved", approval_request__requester_id=self.staff_id)
        self.assertEqual(decisions.count(), 7)
        for decision in decisions:
            self.assertEqual(decision.metadata["requester_id"], str(self.staff_id))
            self.assertEqual(decision.metadata["reviewer_id"], str(self.admin_id))
        notifications = Notification.objects.filter(recipient_user_id=self.staff_id)
        self.assertEqual(notifications.filter(notification_type="approval_approved").count(), 7)
        self.assertEqual(notifications.filter(notification_type="approval_rejected").count(), 2)
        self._assert_legal_lifecycle_state()
        # Step 13: only the MPA details of the cancelled multi-request save persisted.
        self.assertFalse(MpaSpatialComponent.objects.filter(name="E2E Outer Buffer").exists())

    def _assert_legal_lifecycle_state(self):
        """B8d: the real approvals created exactly the intended instruments and relationships, unreviewed, and nothing else."""
        citation = "Ordinance No. 101, Series of 2024, Section 4"
        # Approved amendment: a new ordinance linked to Alpha only, and an UNREVIEWED amends relationship to the target.
        amendment = Ordinance.objects.get(ordinance_number="LEG-A1")
        amends = OrdinanceRelationship.objects.get(source_ordinance=amendment)
        self.assertEqual((amends.relationship_type, str(amends.target_ordinance_id)), ("amends", str(self.legal_ordinance["LEG-A"])))
        self.assertEqual(amends.effective_date, date(2024, 1, 1))
        self.assertEqual(amends.verification_status, "unreviewed", "approval never verifies the citation or the relationship")
        self.assertIsNone(amends.source_document_id)
        self.assertEqual(amends.source_reference, citation)
        self.assertEqual(amends.created_by_id, self.admin_id)
        self.assertEqual(set(OrdinanceMpa.objects.filter(ordinance=amendment).values_list("mpa_id", flat=True)), {self.legal_mpa["Alpha"]})
        # Approved replacement of the two-MPA ordinance: linked only to the MPA Staff ticked (Beta).
        replacement = Ordinance.objects.get(ordinance_number="LEG-R1")
        replaces = OrdinanceRelationship.objects.get(source_ordinance=replacement)
        self.assertEqual((replaces.relationship_type, replaces.verification_status, replaces.source_document_id), ("replaces", "unreviewed", None))
        self.assertEqual(set(OrdinanceMpa.objects.filter(ordinance=replacement).values_list("mpa_id", flat=True)), {self.legal_mpa["Beta"]})
        # Rejected repeal: nothing official.
        self.assertFalse(Ordinance.objects.filter(ordinance_number__in=("LEG-P1", "LEG-X1", "LEG-DIRECT")).exists())
        self.assertEqual(OrdinanceRelationship.objects.filter(relationship_type="repeals").count(), 0)
        self.assertEqual(OrdinanceRelationship.objects.filter(relationship_type__in=("amends", "replaces")).count(), 2)
        # The recorded legal status is untouched everywhere.
        self.assertFalse(Ordinance.objects.exclude(legal_status="active").exists())
        # Derived standing is per MPA: Beta moved to the replacement, Gamma (not linked to it) kept the replaced ordinance.
        standing = legal_selectors.legal_resolutions_for_mpas([self.legal_mpa["Beta"], self.legal_mpa["Gamma"], self.legal_mpa["Alpha"]])
        self.assertEqual(str(standing[str(self.legal_mpa["Beta"])]["current_ordinance_id"]), str(replacement.ordinance_id))
        self.assertEqual(str(standing[str(self.legal_mpa["Gamma"])]["current_ordinance_id"]), str(self.legal_ordinance["LEG-R"]))
        self.assertEqual(standing[str(self.legal_mpa["Alpha"])]["state"], "amended")
        # Requests, attribution and notifications.
        legal_requests = ApprovalRequest.objects.filter(requester_id=self.staff_id, request_type="ordinance", action__in=("amend", "replace", "repeal"))
        self.assertEqual(sorted(legal_requests.values_list("action", "status")), [("amend", "approved"), ("repeal", "rejected"), ("replace", "approved")])
        self.assertEqual(legal_requests.get(action="repeal").rejection_reason, "E2E: the repeal has not been enacted.")
        for request, new in ((legal_requests.get(action="amend"), amendment), (legal_requests.get(action="replace"), replacement)):
            self.assertEqual(request.result_ordinance_id, new.ordinance_id)
        for audit_action in ("ordinance_amended", "ordinance_replaced"):
            audit = AuditLog.objects.get(action=audit_action)
            self.assertEqual(audit.actor_user_id, self.admin_id)
            self.assertEqual(audit.metadata["approval_requester_id"], str(self.staff_id))
        self.assertFalse(AuditLog.objects.filter(action="ordinance_repealed").exists())
