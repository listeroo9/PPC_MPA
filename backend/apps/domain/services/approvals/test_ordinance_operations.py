"""Phase 2B B3: ordinance/create and ordinance/update (correction) proposals."""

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
    Mpa,
    Notification,
    Ordinance,
    OrdinanceMpa,
    OrdinanceRule,
    OrdinanceSection,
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
from apps.domain.services.approvals.ordinance_operations import ordinance_aggregate_snapshot
from apps.domain.services.errors import DomainValidationError
from apps.domain.services.ordinance_commands import (
    amend_ordinance,
    correct_ordinance,
    create_ordinance,
)
from apps.research.services import issue_research_client

DATABASE_TESTS = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
HMAC_KEY = "b3-ordinance-proposal-tests-hmac-key"


def _codes(exc):
    return [issue.code for issue in exc.result.errors]


@unittest.skipUnless(
    DATABASE_TESTS,
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class OrdinanceProposalTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        cache.clear()
        self.now = timezone.now()
        self._create_fixtures()

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)
        cache.clear()

    # --- fixtures -----------------------------------------------------------

    def _create_fixtures(self):
        admin_role = Role.objects.get(role_code="admin")
        staff_role = Role.objects.get(role_code="staff")
        self.admin_id, self.staff_id, self.other_staff_id = (
            uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        )
        self.mpa_a, self.mpa_b, self.mpa_c = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        self.component_b = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'B3 Admin', 'active'), (%s, %s, %s, 'B3 Staff', 'active'), "
                "(%s, %s, %s, 'B3 Other Staff', 'active')",
                [
                    self.admin_id, admin_role.role_id, f"{self.admin_id}@example.invalid",
                    self.staff_id, staff_role.role_id, f"{self.staff_id}@example.invalid",
                    self.other_staff_id, staff_role.role_id,
                    f"{self.other_staff_id}@example.invalid",
                ],
            )
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES "
                "(%s, 'B3 MPA A', 'marine sanctuary', 'active'), "
                "(%s, 'B3 MPA B', 'marine reserve', 'active'), "
                "(%s, 'B3 MPA C', 'marine reserve', 'active')",
                [self.mpa_a, self.mpa_b, self.mpa_c],
            )
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, name, "
                "component_type, status, display_order) VALUES (%s, %s, 'B Zone', 'zone', 'active', 0)",
                [self.component_b, self.mpa_b],
            )
        self.admin = User.objects.get(pk=self.admin_id)
        self.staff = User.objects.get(pk=self.staff_id)
        self.other_staff = User.objects.get(pk=self.other_staff_id)

        baseline = create_ordinance(
            actor=self.admin,
            metadata={
                "ordinance_number": "ORD-100",
                "title": "Sanctuary Act",
                "issuing_body": "City Council",
            },
            mpa_associations=[
                {"mpa_id": self.mpa_a, "relationship_scope": "primary", "is_primary": True}
            ],
            sections=[
                {"client_key": "s1", "section_label": "Sec 1", "sequence_number": 1, "content": "Text"}
            ],
            rules=[
                {
                    "rule_type": "permitted",
                    "rule_label": "Snorkeling",
                    "description": "Allowed in daylight.",
                    "scope_type": "entire_mpa",
                    "section_key": "s1",
                }
            ],
        )
        self.ordinance_id = baseline.ordinance_id
        self.section_id = OrdinanceSection.objects.get(ordinance_id=self.ordinance_id).section_id
        self.rule_id = OrdinanceRule.objects.get(ordinance_id=self.ordinance_id).rule_id
        self.other_ordinance_id = create_ordinance(
            actor=self.admin,
            metadata={"ordinance_number": "ORD-300", "title": "Reserve Act", "issuing_body": "City Council"},
            mpa_associations=[
                {"mpa_id": self.mpa_b, "relationship_scope": "primary", "is_primary": True}
            ],
        ).ordinance_id
        self.verified_doc, self.unreviewed_doc, self.foreign_doc = (
            uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        )
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO source_documents (source_document_id, ordinance_id, file_name, "
                "storage_key, verification_status) VALUES "
                "(%s, %s, 'ord-100.pdf', 'docs/ord-100.pdf', 'verified'), "
                "(%s, %s, 'ord-100-draft.pdf', 'docs/ord-100-draft.pdf', 'unreviewed'), "
                "(%s, %s, 'ord-300.pdf', 'docs/ord-300.pdf', 'verified')",
                [
                    self.verified_doc, self.ordinance_id,
                    self.unreviewed_doc, self.ordinance_id,
                    self.foreign_doc, self.other_ordinance_id,
                ],
            )
        self.baseline_audits = AuditLog.objects.count()

    def _create_payload(self, **overrides):
        payload = {
            "metadata": {
                "ordinance_number": "ORD-200",
                "title": "Reef Protection Act",
                "issuing_body": "City Council",
            },
            "mpa_associations": [
                {"mpa_id": str(self.mpa_c), "relationship_scope": "primary", "is_primary": True}
            ],
            "sections": [
                {"client_key": "a", "section_label": "Sec 1", "sequence_number": 1, "content": "Body"}
            ],
            "rules": [
                {
                    "rule_type": "prohibited",
                    "rule_label": "No anchoring",
                    "description": "Anchoring is prohibited.",
                    "scope_type": "entire_mpa",
                    "section_key": "a",
                }
            ],
        }
        payload.update(overrides)
        return payload

    def _correction_payload(self, **overrides):
        payload = {
            "correction_reason": "Title typo in the encoded record.",
            "source_document_id": str(self.verified_doc),
            "metadata": {"title": "Sanctuary Act (Corrected)"},
            "rules": [{"rule_id": str(self.rule_id), "description": "Allowed from 6am to 6pm."}],
            "sections": [{"section_id": str(self.section_id), "content": "Corrected text"}],
        }
        payload.update(overrides)
        return payload

    def _submit_create(self, payload=None, requester=None, **targets):
        return submit_approval_request(
            requester=requester or self.staff,
            request_type="ordinance",
            action="create",
            proposed_payload=payload or self._create_payload(),
            reason="New ordinance enacted.",
            **targets,
        )

    def _submit_correction(self, payload=None, requester=None, **targets):
        targets.setdefault("target_ordinance_id", self.ordinance_id)
        return submit_approval_request(
            requester=requester or self.staff,
            request_type="ordinance",
            action="update",
            proposed_payload=payload or self._correction_payload(),
            reason="Correct the encoded record.",
            **targets,
        )

    # --- Staff request details (read-only view of their own proposals) ---------------

    def test_staff_detail_is_limited_to_the_requester_and_hides_internal_storage_details(self):
        request = self._submit_correction()
        own = APIClient()
        own.force_authenticate(self.staff)
        response = own.get(f"/api/v1/approvals/{request.pk}/")
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        # The submitted proposal and the saved snapshot are returned, so Staff can see what they sent and the record at submission.
        self.assertEqual(body["proposed_payload"]["correction_reason"], "Title typo in the encoded record.")
        self.assertEqual(body["reason"], "Correct the encoded record.")
        self.assertIsNotNone(body["previous_snapshot"])
        documents = body["previous_snapshot"]["source_documents"]
        self.assertTrue(documents)
        for document in documents:
            self.assertEqual(
                set(document),
                {"source_document_id", "ordinance_id", "file_name", "document_type", "page_count", "verification_status"},
            )
        self.assertNotIn("storage_key", response.content.decode())
        self.assertNotIn("checksum", response.content.decode())
        self.assertNotIn("uploaded_by", response.content.decode())

        # Another Staff member cannot see it: the same 404 as a request that does not exist.
        other = APIClient()
        other.force_authenticate(self.other_staff)
        self.assertEqual(other.get(f"/api/v1/approvals/{request.pk}/").status_code, 404)
        self.assertEqual(other.get(f"/api/v1/approvals/{uuid.uuid4()}/").status_code, 404)
        self.assertEqual(
            [item["approval_request_id"] for item in other.get("/api/v1/approvals/").json()["results"]],
            [],
        )

        # Admins keep the unredacted audit view, and the stored snapshot itself is untouched.
        admin = APIClient()
        admin.force_authenticate(self.admin)
        admin_body = admin.get(f"/api/v1/approvals/{request.pk}/").json()
        self.assertIn("storage_key", admin_body["previous_snapshot"]["source_documents"][0])
        request.refresh_from_db()
        self.assertIn("storage_key", request.previous_snapshot["source_documents"][0])

    def test_staff_detail_is_available_after_a_decision_with_the_decision_information(self):
        rejected = self._submit_correction()
        reject_request(rejected.pk, self.admin, reason="Cite the verified page.")
        client = APIClient()
        client.force_authenticate(self.staff)
        body = client.get(f"/api/v1/approvals/{rejected.pk}/").json()
        self.assertEqual(body["status"], "rejected")
        self.assertEqual(body["rejection_reason"], "Cite the verified page.")
        self.assertEqual(body["reviewer_name"], self.admin.display_name)
        self.assertEqual(body["proposed_payload"]["metadata"], {"title": "Sanctuary Act (Corrected)"})
        self.assertNotIn("storage_key", str(body["previous_snapshot"]))

    def _official_state(self):
        return {
            "ordinances": sorted(
                str(pk) for pk in Ordinance.objects.values_list("ordinance_id", flat=True)
            ),
            "sections": OrdinanceSection.objects.count(),
            "rules": OrdinanceRule.objects.count(),
            "links": OrdinanceMpa.objects.count(),
            "baseline": ordinance_aggregate_snapshot(self.ordinance_id),
            "audits": AuditLog.objects.count(),
        }

    def _researcher_numbers(self):
        if not hasattr(self, "_research_token"):
            self._research_token = issue_research_client(
                actor=self.admin,
                name="B3 isolation test",
                organization="Test University",
                contact_email="b3-test@example.invalid",
                purpose="Pending proposal isolation",
                scopes=["ordinances:read"],
                expires_at=timezone.now() + timedelta(days=1),
            ).token
        cache.clear()
        response = APIClient().get(
            "/api/v1/research/ordinances/",
            HTTP_AUTHORIZATION=f"Bearer {self._research_token}",
        )
        self.assertEqual(response.status_code, 200, response.content)
        return sorted(row["ordinance_number"] for row in response.json()["results"])

    # --- ordinance/create ---------------------------------------------------

    def test_create_proposal_is_isolated_until_approved_and_sets_result(self):
        research_before = self._researcher_numbers()
        state_before = self._official_state()

        request = self._submit_create()

        self.assertIsNone(request.target_ordinance_id)
        self.assertEqual(request.status, "pending")
        self.assertEqual(self._official_state(), state_before)  # preflight left nothing
        self.assertEqual(self._researcher_numbers(), research_before)
        self.assertTrue(
            Notification.objects.filter(
                request_id=request.pk, recipient_user_id=self.admin_id,
                notification_type="approval_submitted",
            ).exists()
        )

        approved = approve_request(request.pk, self.admin, decision_note="Matches the gazette.")

        ordinance = Ordinance.objects.get(pk=approved.result_ordinance_id)
        self.assertEqual(ordinance.ordinance_number, "ORD-200")
        self.assertEqual(ordinance.legal_status, "active")
        self.assertEqual(ordinance.created_by_id, self.admin_id)
        self.assertEqual(
            list(OrdinanceMpa.objects.filter(ordinance=ordinance).values_list("mpa_id", "is_primary")),
            [(self.mpa_c, True)],
        )
        self.assertEqual(OrdinanceRule.objects.filter(ordinance=ordinance).count(), 1)
        approved.refresh_from_db()
        self.assertEqual(
            approved.approved_snapshot["ordinance"]["ordinance_id"], str(ordinance.ordinance_id)
        )
        created_audit = AuditLog.objects.get(action="ordinance_created", ordinance=ordinance)
        self.assertEqual(created_audit.actor_user_id, self.admin_id)
        self.assertEqual(created_audit.approval_request_id, request.pk)
        self.assertEqual(created_audit.metadata["approval_requester_id"], str(self.staff_id))
        decision = AuditLog.objects.get(
            approval_request_id=request.pk, action="approval_request_approved"
        )
        self.assertEqual(decision.entity_id, ordinance.ordinance_id)
        self.assertEqual(decision.ordinance_id, ordinance.ordinance_id)
        self.assertEqual(decision.metadata["requester_id"], str(self.staff_id))
        self.assertEqual(decision.metadata["reviewer_id"], str(self.admin_id))
        notification = Notification.objects.get(
            request_id=request.pk, recipient_user_id=self.staff_id
        )
        self.assertEqual(notification.notification_type, "approval_approved")
        self.assertEqual(notification.ordinance_id, ordinance.ordinance_id)
        self.assertIn("ORD-200", self._researcher_numbers())

    def test_create_rejection_leaves_official_and_research_data_unchanged(self):
        research_before = self._researcher_numbers()
        state_before = self._official_state()
        request = self._submit_create()

        rejected = reject_request(request.pk, self.admin, "Not yet enacted.")

        self.assertEqual(rejected.status, "rejected")
        self.assertIsNone(rejected.result_ordinance_id)
        rejected.refresh_from_db()
        self.assertEqual(rejected.proposed_payload["metadata"]["ordinance_number"], "ORD-200")
        state_after = self._official_state()
        self.assertEqual(state_after["ordinances"], state_before["ordinances"])
        self.assertEqual(state_after["baseline"], state_before["baseline"])
        self.assertEqual(self._researcher_numbers(), research_before)
        self.assertFalse(AuditLog.objects.filter(action="ordinance_created").exclude(
            ordinance_id__in=(self.ordinance_id, self.other_ordinance_id)
        ).exists())

    def test_create_validation_reuses_domain_rules(self):
        state_before = self._official_state()
        for payload in (
            {"metadata": {"ordinance_number": "X", "title": "Y"}},
            self._create_payload(legal_status="repealed"),
            {**self._create_payload(), "metadata": {
                "ordinance_number": "ORD-201", "title": "T", "issuing_body": "B",
                "legal_status": "repealed",
            }},
        ):
            with self.subTest(payload=payload), self.assertRaises(ApprovalRequestConflict) as raised:
                self._submit_create(payload)
            self.assertEqual(_codes(raised.exception), ["approval_payload_invalid"])

        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit_create(target_ordinance_id=self.ordinance_id)
        self.assertEqual(_codes(raised.exception), ["approval_target_mismatch"])

        # Primary-ordinance guard (legal relationship rule) from create_ordinance.
        primary_conflict = self._create_payload(
            mpa_associations=[
                {"mpa_id": str(self.mpa_a), "relationship_scope": "primary", "is_primary": True}
            ]
        )
        with self.assertRaises(DomainValidationError) as raised:
            self._submit_create(primary_conflict)
        self.assertIn("ordinance_mpa_primary_conflict", _codes(raised.exception))

        # Rule scoped to a component of an MPA the ordinance is not linked to.
        bad_scope = self._create_payload(
            rules=[{
                "rule_type": "prohibited", "rule_label": "No fishing", "description": "No.",
                "scope_type": "component", "spatial_component_id": str(self.component_b),
            }]
        )
        with self.assertRaises(DomainValidationError):
            self._submit_create(bad_scope)

        Mpa.objects.filter(pk=self.mpa_c).update(status="archived", archived_at=self.now)
        with self.assertRaises(DomainValidationError) as raised:
            self._submit_create()
        self.assertIn("ordinance_mpa_ineligible", _codes(raised.exception))

        self.assertFalse(ApprovalRequest.objects.filter(request_type="ordinance").exists())
        state_after = self._official_state()
        self.assertEqual(state_after["ordinances"], state_before["ordinances"])
        self.assertEqual(state_after["sections"], state_before["sections"])

    def test_duplicate_ordinance_numbers(self):
        same_instrument = self._create_payload(
            metadata={"ordinance_number": " ord-100 ", "title": "sanctuary  act", "issuing_body": "CITY council"},
            mpa_associations=[],
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit_create(same_instrument)
        self.assertEqual(_codes(raised.exception), ["ordinance_duplicate_instrument_conflict"])

        distinct = self._create_payload(
            metadata={"ordinance_number": "ORD-100", "title": "Fisheries Code", "issuing_body": "City Council"},
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit_create(distinct)
        self.assertEqual(_codes(raised.exception), ["ordinance_number_confirmation_required"])
        confirmed = self._submit_create({**distinct, "confirm_distinct_instrument": True})
        self.assertEqual(confirmed.status, "pending")
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit_create({**distinct, "confirm_distinct_instrument": "yes"})
        self.assertEqual(_codes(raised.exception), ["approval_payload_invalid"])

        self._submit_create()
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit_create(
                self._create_payload(
                    metadata={"ordinance_number": "ord-200", "title": "Other", "issuing_body": "city council"},
                    mpa_associations=[],
                ),
                requester=self.other_staff,
            )
        self.assertEqual(_codes(raised.exception), ["duplicate_pending_request"])

        # Corrections that change the number follow the same rule.
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit_correction(
                self._correction_payload(metadata={"ordinance_number": "ORD-300"}, rules=[], sections=[]),
                target_ordinance_id=self.ordinance_id,
            )
        self.assertEqual(_codes(raised.exception), ["ordinance_number_confirmation_required"])

    def test_create_changes_between_submission_and_approval(self):
        stale = self._submit_create()
        create_ordinance(
            actor=self.admin,
            metadata={"ordinance_number": "ORD-999", "title": "Direct", "issuing_body": "City Council"},
            mpa_associations=[
                {"mpa_id": self.mpa_c, "relationship_scope": "primary", "is_primary": True}
            ],
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(stale.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["stale_proposal"])
        self.assertIn("primary_links", raised.exception.result.errors[0].details["changed_fields"])
        self.assertFalse(Ordinance.objects.filter(ordinance_number="ORD-200").exists())
        reject_request(stale.pk, self.admin, "Superseded.")

        numbered = self._submit_create(self._create_payload(mpa_associations=[]))
        create_ordinance(
            actor=self.admin,
            metadata={"ordinance_number": "ORD-200", "title": "Other", "issuing_body": "Province"},
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(numbered.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["ordinance_number_confirmation_required"])
        numbered.refresh_from_db()
        self.assertEqual(numbered.status, "pending")

    def test_partial_failure_during_approval_rolls_back_everything(self):
        request = self._submit_create()
        audits_before = AuditLog.objects.count()
        with patch(
            "apps.domain.services.ordinance_commands._create_aggregate_rules",
            side_effect=RuntimeError("Simulated failure after ordinance and sections."),
        ):
            with self.assertRaises(RuntimeError):
                approve_request(request.pk, self.admin)
        request.refresh_from_db()
        self.assertEqual(request.status, "pending")
        self.assertIsNone(request.result_ordinance_id)
        self.assertFalse(Ordinance.objects.filter(ordinance_number="ORD-200").exists())
        self.assertFalse(OrdinanceMpa.objects.filter(mpa_id=self.mpa_c).exists())
        self.assertEqual(AuditLog.objects.count(), audits_before)
        self.assertFalse(
            Notification.objects.filter(request_id=request.pk, recipient_user_id=self.staff_id).exists()
        )

    # --- ordinance/update (correction) --------------------------------------

    def test_correction_pending_isolated_then_applied_with_attribution(self):
        before = ordinance_aggregate_snapshot(self.ordinance_id)
        request = self._submit_correction()
        self.assertEqual(request.target_ordinance_id, self.ordinance_id)
        self.assertEqual(request.target_entity_id, self.ordinance_id)
        self.assertEqual(request.previous_snapshot, before)
        self.assertEqual(ordinance_aggregate_snapshot(self.ordinance_id), before)
        self.assertFalse(AuditLog.objects.filter(action="ordinance_corrected").exists())

        approved = approve_request(request.pk, self.admin)

        self.assertEqual(approved.result_ordinance_id, self.ordinance_id)
        ordinance = Ordinance.objects.get(pk=self.ordinance_id)
        self.assertEqual(ordinance.title, "Sanctuary Act (Corrected)")
        self.assertEqual(OrdinanceRule.objects.get(pk=self.rule_id).description, "Allowed from 6am to 6pm.")
        self.assertEqual(OrdinanceSection.objects.get(pk=self.section_id).content, "Corrected text")
        corrected_audit = AuditLog.objects.get(action="ordinance_corrected")
        self.assertEqual(corrected_audit.actor_user_id, self.admin_id)
        self.assertEqual(corrected_audit.approval_request_id, request.pk)
        self.assertEqual(corrected_audit.metadata["approval_requester_id"], str(self.staff_id))
        self.assertEqual(corrected_audit.metadata["source_document_id"], str(self.verified_doc))
        self.assertEqual(
            corrected_audit.metadata["correction_reason"], "Title typo in the encoded record."
        )
        decision = AuditLog.objects.get(
            approval_request_id=request.pk, action="approval_request_approved"
        )
        self.assertEqual(decision.entity_id, self.ordinance_id)
        self.assertEqual(decision.metadata["previous_snapshot"], before)
        self.assertEqual(
            Notification.objects.get(request_id=request.pk, recipient_user_id=self.staff_id).ordinance_id,
            self.ordinance_id,
        )

    def test_correction_requires_reason_and_valid_source(self):
        payload_cases = (
            self._correction_payload(correction_reason="   "),
            {k: v for k, v in self._correction_payload().items() if k != "correction_reason"},
            {k: v for k, v in self._correction_payload().items() if k != "source_document_id"},
            self._correction_payload(metadata={"legal_status": "repealed"}),
            {"correction_reason": "x", "source_reference": "Gazette p.2"},
        )
        for payload in payload_cases:
            with self.subTest(payload=payload), self.assertRaises(ApprovalRequestConflict) as raised:
                self._submit_correction(payload)
            self.assertEqual(_codes(raised.exception), ["approval_payload_invalid"])

        domain_cases = (
            (self._correction_payload(source_document_id=str(self.unreviewed_doc)), "correction_source_document_invalid"),
            (self._correction_payload(source_document_id=str(self.foreign_doc)), "correction_source_document_invalid"),
            (self._correction_payload(rules=[{"rule_id": str(uuid.uuid4()), "description": "x"}]), "correction_rule_not_found"),
            (
                self._correction_payload(
                    mpa_associations=[{"action": "add", "mpa_id": str(self.mpa_a), "relationship_scope": "applicable"}]
                ),
                "correction_mpa_association_exists",
            ),
        )
        for payload, code in domain_cases:
            with self.subTest(code=code), self.assertRaises(DomainValidationError) as raised:
                self._submit_correction(payload)
            self.assertIn(code, _codes(raised.exception))

        # A written source reference is accepted per the existing correction rules.
        written = self._submit_correction(
            {
                "correction_reason": "Title typo.",
                "source_reference": "Gazette vol. 3, p. 12",
                "metadata": {"title": "Sanctuary Act (Gazette)"},
            }
        )
        self.assertEqual(written.status, "pending")

        for targets, code in (
            ({"target_ordinance_id": None}, "approval_target_mismatch"),
            ({"target_mpa_id": self.mpa_a}, "approval_target_mismatch"),
            ({"target_ordinance_id": uuid.uuid4()}, "approval_target_missing"),
        ):
            with self.subTest(targets=targets), self.assertRaises(ApprovalRequestConflict) as raised:
                self._submit_correction(**targets)
            self.assertEqual(_codes(raised.exception), [code])

        Ordinance.objects.filter(pk=self.other_ordinance_id).update(
            lifecycle_status="retired", retired_at=self.now, retired_by_id=self.admin_id,
            retirement_reason="Test retirement.",
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            self._submit_correction(
                {"correction_reason": "x", "source_reference": "y", "metadata": {"title": "z"}},
                target_ordinance_id=self.other_ordinance_id,
            )
        self.assertEqual(_codes(raised.exception), ["ordinance_retired_conflict"])
        self.assertFalse(AuditLog.objects.filter(action="ordinance_corrected").exists())

    def test_correction_detects_stale_metadata_and_aggregate_changes(self):
        def assert_stale(request, field):
            with self.assertRaises(ApprovalRequestConflict) as raised:
                approve_request(request.pk, self.admin)
            self.assertEqual(_codes(raised.exception), ["stale_proposal"])
            self.assertIn(field, raised.exception.result.errors[0].details["changed_fields"])
            reject_request(request.pk, self.admin, "Stale.")

        request = self._submit_correction()
        correct_ordinance(
            ordinance_id=self.ordinance_id, actor=self.admin, correction_reason="Direct",
            source_reference="Gazette", metadata={"summary": "Direct summary"},
        )
        assert_stale(request, "ordinance")

        request = self._submit_correction()
        correct_ordinance(
            ordinance_id=self.ordinance_id, actor=self.admin, correction_reason="Direct",
            source_reference="Gazette", rules=[{"rule_id": self.rule_id, "rule_label": "Snorkel"}],
        )
        assert_stale(request, "rules")

        request = self._submit_correction()
        correct_ordinance(
            ordinance_id=self.ordinance_id, actor=self.admin, correction_reason="Direct",
            source_reference="Gazette",
            mpa_associations=[{"action": "add", "mpa_id": self.mpa_c, "relationship_scope": "applicable"}],
        )
        assert_stale(request, "mpa_links")

        request = self._submit_correction()
        amend_ordinance(
            target_ordinance_id=self.ordinance_id,
            actor=self.admin,
            metadata={"ordinance_number": "ORD-101", "title": "Amendment", "issuing_body": "City Council"},
            mpa_associations=[{"mpa_id": self.mpa_a, "relationship_scope": "applicable"}],
        )
        assert_stale(request, "relationships")

        request = self._submit_correction()
        with connection.cursor() as cursor:
            cursor.execute(
                "UPDATE source_documents SET verification_status = 'unreviewed' "
                "WHERE source_document_id = %s",
                [self.verified_doc],
            )
        assert_stale(request, "source_documents")
        self.assertEqual(Ordinance.objects.get(pk=self.ordinance_id).title, "Sanctuary Act")

    def test_correction_rejection_keeps_payload_and_leaves_records(self):
        before = ordinance_aggregate_snapshot(self.ordinance_id)
        request = self._submit_correction()
        rejected = reject_request(request.pk, self.admin, "The source does not support this.")
        rejected.refresh_from_db()
        self.assertEqual(rejected.status, "rejected")
        self.assertIsNone(rejected.result_ordinance_id)
        self.assertEqual(rejected.proposed_payload["metadata"]["title"], "Sanctuary Act (Corrected)")
        self.assertEqual(ordinance_aggregate_snapshot(self.ordinance_id), before)
        self.assertFalse(AuditLog.objects.filter(action="ordinance_corrected").exists())

    # --- roles, API and compatibility ---------------------------------------

    def test_staff_direct_writes_and_decisions_are_denied_and_api_round_trip(self):
        staff = APIClient()
        staff.force_authenticate(self.staff)
        admin = APIClient()
        admin.force_authenticate(self.admin)

        self.assertEqual(
            staff.post("/api/v1/ordinances/", self._create_payload(), format="json").status_code, 403
        )
        self.assertEqual(
            staff.patch(
                f"/api/v1/ordinances/{self.ordinance_id}/corrections/",
                self._correction_payload(), format="json",
            ).status_code,
            403,
        )
        created = staff.post(
            "/api/v1/approvals/",
            {"request_type": "ordinance", "action": "create", "proposed_payload": self._create_payload()},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        correction = staff.post(
            "/api/v1/approvals/",
            {
                "request_type": "ordinance",
                "action": "update",
                "target_ordinance_id": str(self.ordinance_id),
                "proposed_payload": self._correction_payload(),
            },
            format="json",
        )
        self.assertEqual(correction.status_code, 201, correction.content)
        self.assertEqual(correction.data["target_ordinance_id"], str(self.ordinance_id))
        unverified = staff.post(
            "/api/v1/approvals/",
            {
                "request_type": "ordinance",
                "action": "update",
                "target_ordinance_id": str(self.other_ordinance_id),
                "proposed_payload": self._correction_payload(source_document_id=str(self.unreviewed_doc)),
            },
            format="json",
        )
        self.assertEqual(unverified.status_code, 400, unverified.content)

        for request_id in (created.data["approval_request_id"], correction.data["approval_request_id"]):
            self.assertEqual(
                staff.post(f"/api/v1/approvals/{request_id}/approve/", {}, format="json").status_code, 403
            )
            self.assertEqual(
                staff.post(f"/api/v1/approvals/{request_id}/reject/", {"reason": "x"}, format="json").status_code,
                403,
            )
        with self.assertRaises(ApprovalPermissionError):
            approve_request(created.data["approval_request_id"], self.other_staff)
        self.assertFalse(Ordinance.objects.filter(ordinance_number="ORD-200").exists())

        acknowledged = admin.post(
            f"/api/v1/approvals/{created.data['approval_request_id']}/approve/",
            {"public_visibility_acknowledgement": {"mpa_id": str(self.mpa_c)}},
            format="json",
        )
        self.assertEqual(acknowledged.status_code, 400, acknowledged.content)
        approved = admin.post(
            f"/api/v1/approvals/{created.data['approval_request_id']}/approve/", {}, format="json"
        )
        self.assertEqual(approved.status_code, 200, approved.content)
        self.assertTrue(
            Ordinance.objects.filter(pk=approved.data["result_ordinance_id"], ordinance_number="ORD-200").exists()
        )
        corrected = admin.post(
            f"/api/v1/approvals/{correction.data['approval_request_id']}/approve/", {}, format="json"
        )
        self.assertEqual(corrected.status_code, 200, corrected.content)
        self.assertEqual(corrected.data["result_ordinance_id"], str(self.ordinance_id))

    def test_ordinance_approval_invalidates_no_cache(self):
        request = self._submit_create()
        with patch(
            "apps.domain.services.approvals.decisions.invalidate_public_cache_on_commit"
        ) as invalidate:
            approve_request(request.pk, self.admin)
        invalidate.assert_not_called()
