"""Phase 2B B4: new MPA creation proposals (mpa/create), plus the dry-run safety check."""

import copy
import os
import unittest
import uuid
from datetime import timedelta
from unittest.mock import patch

from django.core.cache import cache
from django.db import connection, transaction
from django.test import TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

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
from apps.domain.services.approvals.proposals import dry_run
from apps.domain.services.boundary_versions import submit_boundary_draft
from apps.domain.services.errors import DomainValidationError
from apps.domain.services.manual_mpa_entry import create_manual_mpa_entry
from apps.domain.services.ordinance_commands import create_ordinance
from apps.research.services import issue_research_client

DATABASE_TESTS = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
HMAC_KEY = "b4-mpa-create-proposal-tests-hmac-key"

OUTER = [[118.0, 9.0], [118.02, 9.0], [118.02, 9.02], [118.0, 9.02], [118.0, 9.0]]
INNER = [[118.005, 9.005], [118.01, 9.005], [118.01, 9.01], [118.005, 9.01], [118.005, 9.005]]
OUTSIDE = [[118.1, 9.1], [118.12, 9.1], [118.12, 9.12], [118.1, 9.12], [118.1, 9.1]]


def _codes(exc):
    return [issue.code for issue in exc.result.errors]


def entry_payload(**mpa_overrides):
    payload = {
        "mpa": {
            "name": "Lacson Reef Marine Sanctuary",
            "short_name": "Lacson Reef",
            "mpa_type": "locally-managed",
            "sitio": "Tanabag",
            "barangay": "Tanabag",
            "municipality": "Puerto Princesa City",
            "province": "Palawan",
            "declared_area_ha": "500.0000",
        },
        "ordinance": {
            "ordinance_number": "345",
            "title": "Lacson Reef Marine Sanctuary",
            "issuing_body": "Puerto Princesa City Council",
            "source_reference": "Ordinance 345",
        },
        "components": [
            {
                "client_key": "main",
                "name": "Lacson Reef Marine Sanctuary",
                "component_type": "sanctuary",
                "display_order": 0,
                "declared_area_ha": "400.0000",
                "geometry": {"type": "MultiPolygon", "coordinates": [[OUTER]]},
            },
            {
                "client_key": "reef",
                "parent_client_key": "main",
                "name": "Lacson Reef I",
                "component_type": "reef",
                "display_order": 1,
                "geometry": {"type": "MultiPolygon", "coordinates": [[INNER]]},
            },
        ],
        "ecosystems": [
            {"ecosystem_type": "coral-reef", "area_value": "120.0000", "area_unit": "hectares"}
        ],
        "rules": [
            {
                "rule_type": "permitted",
                "rule_label": "Fishing for subsistence",
                "description": "Permitted under the ordinance conditions.",
                "scope_type": "entire_mpa",
            }
        ],
    }
    payload["mpa"].update(mpa_overrides)
    return payload


@unittest.skipUnless(
    DATABASE_TESTS,
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class MpaCreateProposalTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        cache.clear()
        self.now = timezone.now()
        admin_role = Role.objects.get(role_code="admin")
        staff_role = Role.objects.get(role_code="staff")
        self.admin_id, self.staff_id, self.other_staff_id = (
            uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        )
        self.existing_mpa_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'B4 Admin', 'active'), (%s, %s, %s, 'B4 Staff', 'active'), "
                "(%s, %s, %s, 'B4 Other Staff', 'active')",
                [
                    self.admin_id, admin_role.role_id, f"{self.admin_id}@example.invalid",
                    self.staff_id, staff_role.role_id, f"{self.staff_id}@example.invalid",
                    self.other_staff_id, staff_role.role_id,
                    f"{self.other_staff_id}@example.invalid",
                ],
            )
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, barangay, municipality, province, status) "
                "VALUES (%s, 'Existing Sanctuary', 'marine sanctuary', 'Tanabag', "
                "'Puerto Princesa City', 'Palawan', 'active')",
                [self.existing_mpa_id],
            )
        self.admin = User.objects.get(pk=self.admin_id)
        self.staff = User.objects.get(pk=self.staff_id)
        self.other_staff = User.objects.get(pk=self.other_staff_id)
        self.existing_ordinance_id = create_ordinance(
            actor=self.admin,
            metadata={
                "ordinance_number": "500",
                "title": "Shared Sanctuaries Ordinance",
                "issuing_body": "Puerto Princesa City Council",
            },
        ).ordinance_id

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)
        cache.clear()

    # --- helpers --------------------------------------------------------------

    def _submit(self, payload=None, requester=None, **targets):
        return submit_approval_request(
            requester=requester or self.staff,
            request_type="mpa",
            action="create",
            proposed_payload=payload or entry_payload(),
            reason="Newly enacted sanctuary.",
            **targets,
        )

    def _official_counts(self):
        return {
            "mpas": Mpa.objects.count(),
            "components": MpaSpatialComponent.objects.count(),
            "boundaries": MpaComponentBoundaryVersion.objects.count(),
            "ordinances": Ordinance.objects.count(),
            "links": OrdinanceMpa.objects.count(),
            "ecosystems": EcosystemRecord.objects.count(),
            "audits": AuditLog.objects.count(),
        }

    def _public_names(self):
        cache.clear()
        response = APIClient().get("/api/v1/public/mpas/")
        self.assertEqual(response.status_code, 200, response.content)
        return sorted(item["name"] for item in response.json())

    def _research_names(self):
        if not hasattr(self, "_research_token"):
            self._research_token = issue_research_client(
                actor=self.admin,
                name="B4 isolation test",
                organization="Test University",
                contact_email="b4-test@example.invalid",
                purpose="Pending proposal isolation",
                scopes=["mpas:read"],
                expires_at=timezone.now() + timedelta(days=1),
            ).token
        cache.clear()
        response = APIClient().get(
            "/api/v1/research/mpas/", HTTP_AUTHORIZATION=f"Bearer {self._research_token}"
        )
        self.assertEqual(response.status_code, 200, response.content)
        return sorted(row["name"] for row in response.json()["results"])

    # --- submission, approval, rejection --------------------------------------

    def test_pending_proposal_creates_nothing_and_approval_creates_unpublished_records(self):
        # Issue the research credential (which writes its own audit row) first.
        public_before, research_before = self._public_names(), self._research_names()
        counts_before = self._official_counts()

        request = self._submit()

        self.assertIsNone(request.target_mpa_id)
        self.assertIsNone(request.target_entity_id)
        self.assertEqual(self._official_counts(), counts_before)
        self.assertEqual(self._public_names(), public_before)
        self.assertEqual(self._research_names(), research_before)

        approved = approve_request(request.pk, self.admin, decision_note="Matches ordinance 345.")

        mpa = Mpa.objects.get(pk=approved.result_mpa_id)
        self.assertEqual(mpa.name, "Lacson Reef Marine Sanctuary")
        self.assertEqual(mpa.created_by_id, self.admin_id)
        ordinance = Ordinance.objects.get(ordinance_number="345")
        self.assertTrue(
            OrdinanceMpa.objects.filter(ordinance=ordinance, mpa=mpa, is_primary=True).exists()
        )
        components = {c.name: c for c in MpaSpatialComponent.objects.filter(mpa=mpa)}
        self.assertEqual(components["Lacson Reef I"].parent_component_id,
                         components["Lacson Reef Marine Sanctuary"].spatial_component_id)
        versions = list(
            MpaComponentBoundaryVersion.objects.filter(spatial_component__mpa=mpa)
        )
        self.assertEqual(len(versions), 2)
        for version in versions:
            # Approval never verifies or publishes Staff-proposed geometry.
            self.assertEqual(version.status, "draft")
            self.assertNotEqual(version.verification_status, "verified")
            self.assertIsNone(version.verified_by_id)
            self.assertEqual(version.created_by_id, self.staff_id)
            # Draft history distinguishes approving Admin, Staff requester and final owner.
            history = {
                row.action: row
                for row in AuditLog.objects.filter(entity_id=version.boundary_version_id)
            }
            self.assertEqual(set(history), {"boundary_draft_created", "boundary_draft_owner_assigned"})
            for row in history.values():
                self.assertEqual(row.actor_user_id, self.admin_id)
                self.assertEqual(row.approval_request_id, request.pk)
                self.assertEqual(row.metadata["approval_requester_id"], str(self.staff_id))
            owner_row = history["boundary_draft_owner_assigned"]
            self.assertEqual(owner_row.metadata["changed_fields"], {"created_by": str(self.staff_id)})
            self.assertEqual(owner_row.metadata["previous_created_by"], str(self.admin_id))
        ecosystem = EcosystemRecord.objects.get(mpa=mpa)
        self.assertEqual(ecosystem.record_kind, "baseline")
        self.assertEqual(ecosystem.verification_status, "unreviewed")
        self.assertNotIn(mpa.name, self._public_names())

        approved.refresh_from_db()
        snapshot = approved.approved_snapshot
        self.assertEqual(snapshot["mpa"]["mpa_id"], str(mpa.mpa_id))
        self.assertEqual(snapshot["ordinance"]["ordinance_id"], str(ordinance.ordinance_id))
        self.assertFalse(snapshot["ordinance"]["reused_existing"])
        self.assertEqual(set(snapshot["component_ids"]), {"main", "reef"})
        self.assertEqual({d["status"] for d in snapshot["boundary_drafts"]}, {"draft"})
        self.assertEqual(snapshot["ecosystem_record_ids"], [str(ecosystem.ecosystem_record_id)])

        for action in (
            "mpa_created",
            "ordinance_created",
            "spatial_component_created",
            "boundary_draft_created",
            "ecosystem_record_created",
        ):
            with self.subTest(action=action):
                rows = AuditLog.objects.filter(action=action, approval_request_id=request.pk)
                self.assertTrue(rows.exists())
                for row in rows:
                    self.assertEqual(row.actor_user_id, self.admin_id)
                    self.assertEqual(row.metadata["approval_requester_id"], str(self.staff_id))
        decision = AuditLog.objects.get(
            approval_request_id=request.pk, action="approval_request_approved"
        )
        self.assertEqual(decision.entity_id, mpa.mpa_id)
        self.assertEqual(decision.mpa_id, mpa.mpa_id)
        self.assertEqual(decision.ordinance_id, ordinance.ordinance_id)
        self.assertEqual(decision.metadata["requester_id"], str(self.staff_id))
        notification = Notification.objects.get(
            request_id=request.pk, recipient_user_id=self.staff_id
        )
        self.assertEqual(notification.notification_type, "approval_approved")
        self.assertEqual(notification.mpa_id, mpa.mpa_id)

        # Verification and publication remain a separate, explicit workflow.
        main = components["Lacson Reef Marine Sanctuary"]
        draft = MpaComponentBoundaryVersion.objects.get(spatial_component=main)
        _, boundary_request = submit_boundary_draft(
            boundary_version_id=draft.boundary_version_id, requester=self.staff
        )
        self.assertNotIn(mpa.name, self._public_names())
        approve_request(boundary_request.pk, self.admin, source_checked=True)
        draft.refresh_from_db()
        self.assertEqual((draft.status, draft.verification_status), ("current", "verified"))
        self.assertIn(mpa.name, self._public_names())

    def test_rejection_creates_nothing_and_keeps_payload(self):
        research_before = self._research_names()
        counts_before = self._official_counts()
        request = self._submit()
        rejected = reject_request(request.pk, self.admin, "Boundary source not attached.")
        rejected.refresh_from_db()
        self.assertEqual(rejected.status, "rejected")
        self.assertIsNone(rejected.result_mpa_id)
        self.assertEqual(rejected.proposed_payload["mpa"]["name"], "Lacson Reef Marine Sanctuary")
        counts_after = self._official_counts()
        counts_after.pop("audits")
        counts_before.pop("audits")
        self.assertEqual(counts_after, counts_before)
        self.assertEqual(self._research_names(), research_before)
        self.assertFalse(AuditLog.objects.filter(action="mpa_created").exists())

    def test_publication_bypass_and_targets_are_refused(self):
        counts_before = self._official_counts()
        for flag in (True, "true", 1):
            payload = entry_payload()
            payload["components"][0]["apply_immediately"] = flag
            with self.subTest(flag=flag), self.assertRaises(ApprovalRequestConflict) as raised:
                self._submit(payload)
            self.assertEqual(_codes(raised.exception), ["apply_immediately_not_permitted"])
        explicit_false = entry_payload()
        explicit_false["components"][0]["apply_immediately"] = False
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit(target_mpa_id=self.existing_mpa_id)
        self.assertEqual(_codes(raised.exception), ["approval_target_mismatch"])
        self.assertEqual(self._official_counts(), counts_before)
        self.assertEqual(self._submit(explicit_false).status, "pending")

    def test_pol01_new_create_proposal_cannot_assign_an_earlier_classification(self):
        # POL-01: the pre-policy compatibility scope applies only at approval; a new
        # submission is dry-run outside it, so an earlier classification is refused.
        counts_before = self._official_counts()
        requests_before = ApprovalRequest.objects.count()
        for earlier in ("marine sanctuary", "marine reserve"):
            payload = entry_payload(name=f"POL-01 {earlier}", mpa_type=earlier)
            with self.subTest(earlier=earlier), self.assertRaises(
                (DomainValidationError, ApprovalRequestConflict)
            ) as raised:
                self._submit(payload)
            self.assertIn("mpa_type_unsupported", _codes(raised.exception))
        self.assertEqual(ApprovalRequest.objects.count(), requests_before)
        self.assertEqual(self._official_counts(), counts_before)

    def test_pol05_create_proposal_establishment_date(self):
        tomorrow = timezone.localdate() + timedelta(days=1)
        counts_before = self._official_counts()
        requests_before = ApprovalRequest.objects.count()
        payload = entry_payload(name="POL-05 Future Reserve")
        payload["ordinance"]["ordinance_number"] = "9051"
        payload["mpa"]["date_established"] = tomorrow.isoformat()
        with self.assertRaises((DomainValidationError, ApprovalRequestConflict)) as raised:
            self._submit(payload)
        self.assertIn("mpa_date_established_future", _codes(raised.exception))
        self.assertEqual(ApprovalRequest.objects.count(), requests_before)
        self.assertEqual(self._official_counts(), counts_before)

        # A create proposal stored while its date was valid is revalidated at approval and creates nothing.
        stored = entry_payload(name="POL-05 Stored Reserve")
        stored["ordinance"]["ordinance_number"] = "9052"
        stored["mpa"]["date_established"] = (tomorrow + timedelta(days=1)).isoformat()
        with patch("django.utils.timezone.localdate", return_value=tomorrow + timedelta(days=1)):
            pending = self._submit(stored)
        with self.assertRaises((DomainValidationError, ApprovalRequestConflict)) as raised:
            approve_request(pending.pk, self.admin)
        self.assertIn("mpa_date_established_future", _codes(raised.exception))
        pending.refresh_from_db()
        self.assertEqual(pending.status, "pending")
        self.assertEqual(self._official_counts(), counts_before)

        # Today is accepted and approved.
        today_payload = entry_payload(name="POL-05 Today Reserve")
        today_payload["ordinance"]["ordinance_number"] = "9053"
        today_payload["mpa"]["date_established"] = timezone.localdate().isoformat()
        approved = approve_request(self._submit(today_payload, requester=self.other_staff).pk, self.admin)
        self.assertEqual(Mpa.objects.get(pk=approved.result_mpa_id).date_established, timezone.localdate())

    # --- identity and duplicates -------------------------------------------------

    def test_identity_rules_for_official_records_and_pending_proposals(self):
        same = entry_payload(name="  existing   SANCTUARY ")
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit(same)
        self.assertEqual(_codes(raised.exception), ["mpa_duplicate_conflict"])

        possible = entry_payload(name="Existing Sanctuary", barangay=None, sitio=None)
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit(possible)
        self.assertEqual(_codes(raised.exception), ["mpa_identity_confirmation_required"])
        confirmed = self._submit({**possible, "confirm_distinct_mpa": True})
        self.assertEqual(confirmed.status, "pending")

        # A pending proposal with a compatible identity blocks another one, even confirmed.
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit(
                {**entry_payload(name="existing sanctuary", province=None), "confirm_distinct_mpa": True},
                requester=self.other_staff,
            )
        self.assertEqual(_codes(raised.exception), ["duplicate_pending_request"])

        # Same name in a different location is a distinct MPA.
        elsewhere = entry_payload(name="Existing Sanctuary", municipality="El Nido")
        elsewhere["ordinance"]["ordinance_number"] = "346"
        self.assertEqual(self._submit(elsewhere, requester=self.other_staff).status, "pending")

        # Archived records still count: reactivate instead of recreating.
        Mpa.objects.filter(pk=self.existing_mpa_id).update(status="archived", archived_at=self.now)
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit(entry_payload(name="Existing Sanctuary"))
        self.assertEqual(_codes(raised.exception), ["mpa_duplicate_conflict"])

    def test_identity_is_rechecked_at_approval(self):
        request = self._submit()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, barangay, municipality, province, status) "
                "VALUES (%s, 'Lacson Reef Marine Sanctuary', 'marine sanctuary', 'Tanabag', "
                "'Puerto Princesa City', 'Palawan', 'active')",
                [uuid.uuid4()],
            )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["mpa_duplicate_conflict"])
        request.refresh_from_db()
        self.assertEqual(request.status, "pending")

    # --- ordinances ----------------------------------------------------------------

    def test_existing_ordinance_selection_links_without_creating(self):
        payload = entry_payload()
        payload["ordinance"] = {
            "ordinance_number": "500",
            "title": "Shared Sanctuaries Ordinance",
            "issuing_body": "Puerto Princesa City Council",
            "existing_ordinance_id": str(self.existing_ordinance_id),
        }
        payload["rules"] = []
        ordinances_before = Ordinance.objects.count()
        request = self._submit(payload)
        approved = approve_request(request.pk, self.admin)
        self.assertEqual(Ordinance.objects.count(), ordinances_before)
        self.assertTrue(
            OrdinanceMpa.objects.filter(
                ordinance_id=self.existing_ordinance_id, mpa_id=approved.result_mpa_id, is_primary=True
            ).exists()
        )
        approved.refresh_from_db()
        self.assertTrue(approved.approved_snapshot["ordinance"]["reused_existing"])
        self.assertTrue(
            AuditLog.objects.filter(
                action="ordinance_mpa_associated", approval_request_id=request.pk
            ).exists()
        )

    def test_staff_proposal_carries_enacted_and_effectivity_dates_to_the_new_ordinance(self):
        payload = entry_payload()
        payload["ordinance"].update(date_enacted="2007-04-10", effectivity_date="2007-06-01")
        request = self._submit(payload)
        self.assertEqual(request.proposed_payload["ordinance"]["date_enacted"], "2007-04-10")
        self.assertFalse(Ordinance.objects.filter(ordinance_number="345").exists(), "nothing is created while pending")
        approved = approve_request(request.pk, self.admin)
        ordinance = Ordinance.objects.get(
            ordinance_id=OrdinanceMpa.objects.get(mpa_id=approved.result_mpa_id).ordinance_id
        )
        self.assertEqual((ordinance.date_enacted.isoformat(), ordinance.effectivity_date.isoformat()), ("2007-04-10", "2007-06-01"))

    def test_staff_proposal_cannot_change_a_selected_ordinance_date(self):
        payload = entry_payload()
        payload["ordinance"] = {
            "ordinance_number": "500",
            "title": "Shared Sanctuaries Ordinance",
            "issuing_body": "Puerto Princesa City Council",
            "existing_ordinance_id": str(self.existing_ordinance_id),
            "effectivity_date": "2010-01-01",
        }
        payload["rules"] = []
        with self.assertRaises(ApprovalRequestConflict):
            self._submit(payload)
        self.assertIsNone(Ordinance.objects.get(pk=self.existing_ordinance_id).effectivity_date)

    def test_ordinance_rules_from_manual_entry_are_enforced(self):
        different_body = entry_payload()
        different_body["ordinance"] = {
            "ordinance_number": "500",
            "title": "Another Instrument",
            "issuing_body": "Provincial Board",
        }
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit(different_body)
        self.assertEqual(_codes(raised.exception), ["manual_mpa_entry_conflict"])
        different_body["ordinance"]["confirm_distinct_instrument"] = True
        self.assertEqual(self._submit(different_body).status, "pending")

        with_rules = entry_payload(name="Rules Sanctuary", municipality="Roxas")
        with_rules["ordinance"] = {
            "ordinance_number": "500",
            "title": "Shared Sanctuaries Ordinance",
            "issuing_body": "Puerto Princesa City Council",
            "existing_ordinance_id": str(self.existing_ordinance_id),
        }
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit(with_rules)
        self.assertEqual(_codes(raised.exception), ["manual_mpa_entry_conflict"])

    def test_changed_ordinance_eligibility_before_approval(self):
        payload = entry_payload()
        payload["ordinance"] = {
            "ordinance_number": "500",
            "title": "Shared Sanctuaries Ordinance",
            "issuing_body": "Puerto Princesa City Council",
            "existing_ordinance_id": str(self.existing_ordinance_id),
        }
        payload["rules"] = []
        request = self._submit(payload)
        Ordinance.objects.filter(pk=self.existing_ordinance_id).update(
            lifecycle_status="retired", retired_at=self.now, retired_by_id=self.admin_id,
            retirement_reason="Superseded.",
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["stale_proposal"])
        self.assertIn("same_number_ordinances", raised.exception.result.errors[0].details["changed_fields"])
        self.assertFalse(Mpa.objects.filter(name="Lacson Reef Marine Sanctuary").exists())

    # --- components and boundaries ---------------------------------------------------

    def test_invalid_hierarchy_and_boundaries_are_refused(self):
        unknown_parent = entry_payload()
        unknown_parent["components"][1]["parent_client_key"] = "missing"
        cycle = entry_payload()
        cycle["components"][0]["parent_client_key"] = "reef"
        for payload in (unknown_parent, cycle):
            with self.assertRaises(ApprovalRequestConflict) as raised:
                self._submit(payload)
            self.assertEqual(_codes(raised.exception), ["approval_payload_invalid"])

        outside = entry_payload()
        outside["components"][1]["geometry"] = {"type": "MultiPolygon", "coordinates": [[OUTSIDE]]}
        with self.assertRaises(DomainValidationError) as raised:
            self._submit(outside)
        self.assertIn("child_outside_parent", _codes(raised.exception))

        bowtie = entry_payload()
        bowtie["components"][0]["geometry"] = {
            "type": "MultiPolygon",
            "coordinates": [[[[118.0, 9.0], [118.02, 9.02], [118.02, 9.0], [118.0, 9.02], [118.0, 9.0]]]],
        }
        with self.assertRaises(Exception) as raised:
            self._submit(bowtie)
        self.assertIsInstance(raised.exception, (DomainValidationError, ApprovalRequestConflict))
        self.assertFalse(Mpa.objects.filter(name="Lacson Reef Marine Sanctuary").exists())
        self.assertFalse(ApprovalRequest.objects.filter(request_type="mpa", action="create").exists())

    # --- atomicity -------------------------------------------------------------------

    def test_partial_failure_during_approval_rolls_back_everything(self):
        request = self._submit()
        counts_before = self._official_counts()
        with patch(
            "apps.domain.services.manual_mpa_entry.create_ecosystem_record",
            side_effect=RuntimeError("Simulated failure after MPA, ordinance and components."),
        ):
            with self.assertRaises(RuntimeError):
                approve_request(request.pk, self.admin)
        self.assertEqual(self._official_counts(), counts_before)
        request.refresh_from_db()
        self.assertEqual(request.status, "pending")
        self.assertIsNone(request.result_mpa_id)

    def test_admin_manual_entry_command_is_atomic(self):
        from apps.api.serializers import ManualMpaEntryCreateSerializer

        serializer = ManualMpaEntryCreateSerializer(data=entry_payload())
        self.assertTrue(serializer.is_valid(), serializer.errors)
        values = serializer.validated_data
        counts_before = self._official_counts()
        with patch(
            "apps.domain.services.manual_mpa_entry.create_ecosystem_record",
            side_effect=RuntimeError("Simulated failure"),
        ):
            with self.assertRaises(RuntimeError):
                create_manual_mpa_entry(
                    actor=self.admin,
                    mpa_values=values["mpa"],
                    ordinance_values=values["ordinance"],
                    components=values["components"],
                    ecosystems=values["ecosystems"],
                    rules=values["rules"],
                )
        self.assertEqual(self._official_counts(), counts_before)

    def test_dry_run_discards_rows_audits_and_on_commit_callbacks(self):
        fired = []
        counts_before = self._official_counts()
        on_commit_before = len(connection.run_on_commit)

        def command():
            transaction.on_commit(lambda: fired.append("callback"))
            return create_ordinance(
                actor=self.staff,
                metadata={"ordinance_number": "DRY-1", "title": "Dry", "issuing_body": "Council"},
            )

        created = dry_run(command)
        self.assertEqual(created.ordinance_number, "DRY-1")
        self.assertEqual(self._official_counts(), counts_before)
        self.assertFalse(Ordinance.objects.filter(ordinance_number="DRY-1").exists())
        self.assertEqual(len(connection.run_on_commit), on_commit_before)
        self.assertEqual(fired, [])

    # --- permissions -----------------------------------------------------------------

    def test_staff_direct_write_and_decisions_are_denied(self):
        staff = APIClient()
        staff.force_authenticate(self.staff)
        admin = APIClient()
        admin.force_authenticate(self.admin)
        self.assertEqual(
            staff.post("/api/v1/manual-mpa-entries/", entry_payload(), format="json").status_code, 403
        )
        created = staff.post(
            "/api/v1/approvals/",
            {"request_type": "mpa", "action": "create", "proposed_payload": entry_payload()},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        self.assertIsNone(created.data["target_mpa_id"])
        request_id = created.data["approval_request_id"]
        self.assertEqual(
            staff.post(f"/api/v1/approvals/{request_id}/approve/", {}, format="json").status_code, 403
        )
        with self.assertRaises(ApprovalPermissionError):
            approve_request(request_id, self.other_staff)
        self.assertFalse(Mpa.objects.filter(name="Lacson Reef Marine Sanctuary").exists())
        approved = admin.post(f"/api/v1/approvals/{request_id}/approve/", {}, format="json")
        self.assertEqual(approved.status_code, 200, approved.content)
        self.assertTrue(Mpa.objects.filter(pk=approved.data["result_mpa_id"]).exists())
