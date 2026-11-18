"""Phase 2B B8b: ordinance/amend, ordinance/replace and ordinance/repeal proposals (isolated test database)."""

import os
import unittest
import uuid
from datetime import date, timedelta
from unittest.mock import patch

from django.core.cache import cache
from django.db import connection, transaction
from django.test import TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import (
    ApprovalRequest,
    AuditLog,
    Notification,
    Ordinance,
    OrdinanceRelationship,
    Role,
    User,
)
from apps.domain.selectors import legal as legal_selectors
from apps.domain.services.approvals import approve_request, reject_request, submit_approval_request
from apps.domain.services.approvals.errors import ApprovalRequestConflict
from apps.domain.services.approvals.ordinance_operations import ordinance_aggregate_snapshot
from apps.domain.services.errors import DomainValidationError
from apps.domain.services.ordinance_commands import amend_ordinance, correct_ordinance, create_ordinance, retire_ordinance
from apps.research.services import issue_research_client

DATABASE_TESTS = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
HMAC_KEY = "b8b-legal-layer-tests-hmac-key"
ACTIONS = ("amend", "replace", "repeal")
RELATIONSHIP = {"amend": "amends", "replace": "replaces", "repeal": "repeals"}
COMMAND_AUDIT = {"amend": "ordinance_amended", "replace": "ordinance_replaced", "repeal": "ordinance_repealed"}


def _codes(exc):
    return [issue.code for issue in exc.result.errors]


@unittest.skipUnless(
    DATABASE_TESTS,
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class OrdinanceLegalLayerProposalTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        cache.clear()
        self.today = timezone.localdate()
        admin_role, staff_role = Role.objects.get(role_code="admin"), Role.objects.get(role_code="staff")
        self.admin_id, self.staff_id, self.other_staff_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        # One MPA per target so each MPA has exactly one candidate ordinance for the resolver.
        self.mpa = {label: uuid.uuid4() for label in ("amend", "replace", "repeal", "other", "free")}
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'B8b Admin', 'active'), (%s, %s, %s, 'B8b Staff', 'active'), (%s, %s, %s, 'B8b Other Staff', 'active')",
                [
                    self.admin_id, admin_role.role_id, f"{self.admin_id}@example.invalid",
                    self.staff_id, staff_role.role_id, f"{self.staff_id}@example.invalid",
                    self.other_staff_id, staff_role.role_id, f"{self.other_staff_id}@example.invalid",
                ],
            )
            for label, mpa_id in self.mpa.items():
                cursor.execute(
                    "INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, %s, 'marine sanctuary', 'active')",
                    [mpa_id, f"B8b MPA {label}"],
                )
        self.admin, self.staff, self.other_staff = (User.objects.get(pk=pk) for pk in (self.admin_id, self.staff_id, self.other_staff_id))
        self.target = {}
        for label in ("amend", "replace", "repeal"):
            self.target[label] = self._ordinance(f"BASE-{label}", self.mpa[label])
        self.unlinked_target = self._ordinance("BASE-unlinked", None)
        self.baseline_audits = AuditLog.objects.count()

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)
        cache.clear()

    # --- fixtures ----------------------------------------------------------------

    def _ordinance(self, number, mpa_id):
        return create_ordinance(
            actor=self.admin,
            metadata={
                "ordinance_number": number, "title": f"Title {number}", "issuing_body": "City Council",
                "date_enacted": date(2020, 1, 1), "effectivity_date": date(2020, 2, 1),
            },
            mpa_associations=[{"mpa_id": mpa_id, "relationship_scope": "primary", "is_primary": True}] if mpa_id else [],
        ).ordinance_id

    def _payload(self, action="amend", number=None, **overrides):
        payload = {
            "metadata": {
                "ordinance_number": number or f"NEW-{action}", "title": f"Legal instrument {number or action}",
                "issuing_body": "City Council", "date_enacted": "2023-12-01",
                "source_reference": "Ordinance No. 101, Series of 2023, Section 4",
            },
            "mpa_associations": [{"mpa_id": str(self.mpa[action]), "relationship_scope": "applicable", "is_primary": False}],
            "effective_date": "2024-01-01",
            "relationship_note": "Proposed by Staff.",
        }
        payload.update(overrides)
        return payload

    def _submit(self, action, payload=None, requester=None, target=None):
        return submit_approval_request(
            requester=requester or self.staff,
            request_type="ordinance",
            action=action,
            proposed_payload=payload or self._payload(action),
            target_ordinance_id=target or self.target[action],
            reason="Legal instrument enacted.",
        )

    def _submit_error(self, action, payload=None, target=None):
        with self.assertRaises((ApprovalRequestConflict, DomainValidationError)) as raised:
            self._submit(action, payload, target=target)
        return _codes(raised.exception)

    def _official_state(self):
        return {
            "ordinances": sorted(str(pk) for pk in Ordinance.objects.values_list("ordinance_id", flat=True)),
            "relationships": OrdinanceRelationship.objects.count(),
            "stored_status": sorted(Ordinance.objects.values_list("ordinance_number", "legal_status", "lifecycle_status")),
            "legal_audits": AuditLog.objects.filter(action__in=tuple(COMMAND_AUDIT.values())).count(),
            "targets": {label: ordinance_aggregate_snapshot(pk) for label, pk in self.target.items()},
        }

    def _researcher_numbers(self):
        if not hasattr(self, "_research_token"):
            self._research_token = issue_research_client(
                actor=self.admin, name="B8b isolation test", organization="Test University",
                contact_email="b8b-test@example.invalid", purpose="Pending proposal isolation",
                scopes=["ordinances:read"], expires_at=timezone.now() + timedelta(days=1),
            ).token
        cache.clear()
        response = APIClient().get("/api/v1/research/ordinances/", HTTP_AUTHORIZATION=f"Bearer {self._research_token}")
        self.assertEqual(response.status_code, 200, response.content)
        return sorted(row["ordinance_number"] for row in response.json()["results"])

    def _public_payload(self):
        cache.clear()
        response = APIClient().get("/api/v1/public/mpas/")
        self.assertEqual(response.status_code, 200, response.content)
        return response.content.decode()

    # --- valid submission, approval, rejection -------------------------------------

    def test_each_operation_is_isolated_until_approved_then_applies_the_existing_command(self):
        for action in ACTIONS:
            with self.subTest(action=action):
                research_before, public_before, state_before = self._researcher_numbers(), self._public_payload(), self._official_state()

                request = self._submit(action)

                self.assertEqual((request.status, request.request_type, request.action), ("pending", "ordinance", action))
                self.assertEqual(request.target_ordinance_id, self.target[action])
                self.assertIsNone(request.result_ordinance_id)
                self.assertEqual(self._official_state(), state_before, "the submission dry run leaves nothing behind")
                self.assertEqual(self._researcher_numbers(), research_before)
                self.assertEqual(self._public_payload(), public_before)
                self.assertTrue(Notification.objects.filter(request_id=request.pk, notification_type="approval_submitted").exists())

                approved = approve_request(request.pk, self.admin)

                new = Ordinance.objects.get(pk=approved.result_ordinance_id)
                self.assertEqual(new.ordinance_number, f"NEW-{action}")
                relationship = OrdinanceRelationship.objects.get(source_ordinance=new, target_ordinance_id=self.target[action])
                self.assertEqual(relationship.relationship_type, RELATIONSHIP[action])
                self.assertEqual(relationship.effective_date, date(2024, 1, 1))
                # The citation is recorded as a written, UNVERIFIED reference; approval verifies nothing.
                self.assertEqual(relationship.verification_status, "unreviewed")
                self.assertIsNone(relationship.source_document_id)
                self.assertEqual(relationship.source_reference, "Ordinance No. 101, Series of 2023, Section 4")
                self.assertEqual(relationship.created_by_id, self.admin_id)
                # The stored legal status is never rewritten to represent the derived effect.
                self.assertEqual(Ordinance.objects.get(pk=self.target[action]).legal_status, "active")
                self.assertEqual(new.legal_status, "active")
                # Result references and snapshots.
                approved.refresh_from_db()
                self.assertEqual((approved.status, approved.reviewer_id), ("approved", self.admin_id))
                self.assertEqual(approved.target_ordinance_id, self.target[action])
                self.assertEqual(approved.approved_snapshot["relationship"]["verification_status"], "unreviewed")
                self.assertEqual(approved.approved_snapshot["new_ordinance"]["ordinance"]["ordinance_id"], str(new.ordinance_id))
                self.assertIsNotNone(approved.previous_snapshot["legal_graph"])

    def test_audit_and_notification_attribution(self):
        for action in ACTIONS:
            with self.subTest(action=action):
                request = self._submit(action)
                approved = approve_request(request.pk, self.admin)
                command_audit = AuditLog.objects.get(action=COMMAND_AUDIT[action], approval_request_id=request.pk)
                self.assertEqual(command_audit.actor_user_id, self.admin_id)
                self.assertEqual(command_audit.metadata["approval_requester_id"], str(self.staff_id))
                self.assertEqual(str(command_audit.metadata["target_ordinance_id"]), str(self.target[action]))
                decision = AuditLog.objects.get(action="approval_request_approved", approval_request_id=request.pk)
                self.assertEqual(decision.metadata["requester_id"], str(self.staff_id))
                self.assertEqual(decision.metadata["reviewer_id"], str(self.admin_id))
                self.assertEqual(decision.metadata["result"]["relationship"]["relationship_type"], RELATIONSHIP[action])
                self.assertEqual(decision.metadata["result"]["relationship"]["verification_status"], "unreviewed")
                notice = Notification.objects.get(request_id=request.pk, recipient_user_id=self.staff_id, notification_type="approval_approved")
                self.assertIn(f"of Ordinance BASE-{action}", notice.message)
                self.assertEqual(approved.result_ordinance_id, Ordinance.objects.get(ordinance_number=f"NEW-{action}").ordinance_id)

    def test_rejection_keeps_the_payload_and_creates_nothing(self):
        research_before, public_before = self._researcher_numbers(), self._public_payload()
        for action in ACTIONS:
            with self.subTest(action=action):
                state_before = self._official_state()
                request = self._submit(action)
                rejected = reject_request(request.pk, self.admin, "Not yet enacted.")
                self.assertEqual((rejected.status, rejected.result_ordinance_id), ("rejected", None))
                rejected.refresh_from_db()
                self.assertEqual(rejected.proposed_payload["effective_date"], "2024-01-01")
                self.assertEqual(self._official_state(), state_before)
                self.assertFalse(Ordinance.objects.filter(ordinance_number=f"NEW-{action}").exists())
                self.assertTrue(Notification.objects.filter(request_id=request.pk, recipient_user_id=self.staff_id, notification_type="approval_rejected").exists())
        self.assertEqual(self._researcher_numbers(), research_before)
        self.assertEqual(self._public_payload(), public_before)

    def test_approval_invalidates_no_cache_because_no_cached_payload_holds_legal_data(self):
        request = self._submit("amend")
        approved_before_public = self._public_payload()
        self.assertNotIn("BASE-amend", approved_before_public)
        with patch("apps.domain.services.approvals.decisions.invalidate_public_cache_on_commit") as invalidate:
            approve_request(request.pk, self.admin)
        invalidate.assert_not_called()
        after = self._public_payload()
        self.assertEqual(after, approved_before_public)
        self.assertNotIn("NEW-amend", after)
        self.assertNotIn("ordinance", after.lower().replace("ordinance_", ""), "the public MPA payload carries no ordinance data")

    # --- legal evidence ----------------------------------------------------------

    def test_a_meaningful_written_citation_is_required(self):
        for citation in (None, "", "   ", "N/A", "12345", "??? ---", "abc"):
            with self.subTest(citation=citation):
                metadata = self._payload()["metadata"]
                if citation is None:
                    metadata.pop("source_reference")
                else:
                    metadata["source_reference"] = citation
                self.assertEqual(self._submit_error("amend", self._payload(metadata=metadata)), ["legal_citation_required"])
        self.assertEqual(ApprovalRequest.objects.count(), 0)
        ok = self._payload()
        ok["metadata"]["source_reference"] = "  Ord. 12-2023  "
        self.assertEqual(self._submit("amend", ok).status, "pending")

    def test_no_verification_input_can_verify_the_citation(self):
        request = self._submit("replace")
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin, verification_note="Checked against the gazette.", source_checked=True)
        self.assertEqual(_codes(raised.exception), ["approval_payload_unsupported"])
        self.assertEqual(ApprovalRequest.objects.get(pk=request.pk).status, "pending")
        self.assertFalse(OrdinanceRelationship.objects.filter(relationship_type="replaces").exists())

    def test_payload_cannot_carry_documents_or_stored_status(self):
        for extra in ({"source_document_id": str(uuid.uuid4())}, {"legal_status": "repealed"}, {"verification_status": "verified"}):
            with self.subTest(extra=list(extra)):
                self.assertEqual(self._submit_error("repeal", self._payload("repeal", **extra)), ["approval_payload_invalid"])

    # --- dates -------------------------------------------------------------------

    def test_effective_dates(self):
        payload = lambda **kw: self._payload("replace", **kw)  # noqa: E731
        for action in ACTIONS:  # B8c: an amendment proposal states its date explicitly too
            base = self._payload(action)
            base.pop("effective_date")
            self.assertEqual(self._submit_error(action, base), ["legal_effective_date_required"])
            self.assertEqual(self._submit_error(action, {**base, "effective_date": None}), ["legal_effective_date_required"])
        self.assertEqual(self._submit_error("replace", payload(effective_date="31/12/2024")), ["approval_payload_invalid"])
        self.assertEqual(self._submit_error("replace", payload(effective_date="not-a-date")), ["approval_payload_invalid"])
        # Before the target's own effectivity date (2020-02-01).
        self.assertEqual(self._submit_error("replace", payload(effective_date="2019-12-31")), ["legal_effective_date_invalid"])
        self.assertEqual(self._submit_error("replace", payload(effective_date="2020-01-15")), ["legal_effective_date_invalid"])
        self.assertEqual(self._submit("replace", payload(effective_date="2020-02-01")).status, "pending")
        # The instrument's own dates do not stand in for the effective date at the proposal level.
        instrument_dated = self._payload("amend")
        instrument_dated.pop("effective_date")
        instrument_dated["metadata"]["effectivity_date"] = "2024-05-01"
        self.assertEqual(self._submit_error("amend", instrument_dated), ["legal_effective_date_required"])
        self.assertEqual(self._submit("amend", self._payload("amend", effective_date="2024-05-01")).status, "pending")

    def test_future_dated_events_are_scheduled_until_effective(self):
        future = self.today + timedelta(days=60)
        request = self._submit("repeal", self._payload("repeal", effective_date=future.isoformat()))
        approve_request(request.pk, self.admin)
        target = str(self.target["repeal"])
        now = legal_selectors.legal_effects_for_ordinances([target])[target]
        self.assertEqual((now["state"], now["scheduled_incoming_count"], now["next_transition_date"]), ("no_effect", 1, future.isoformat()))
        later = legal_selectors.legal_effects_for_ordinances([target], as_of=future + timedelta(days=1))[target]
        self.assertEqual(later["state"], "repealed")
        # MPA standing is the resolver's: unchanged today, repealed after the effective date; stored status untouched.
        resolution_now = legal_selectors.legal_resolutions_for_mpas([self.mpa["repeal"]])[str(self.mpa["repeal"])]
        self.assertEqual(resolution_now["state"], "current")
        resolution_later = legal_selectors.legal_resolutions_for_mpas([self.mpa["repeal"]], as_of=future + timedelta(days=1))[str(self.mpa["repeal"])]
        self.assertIn(resolution_later["state"], ("repealed", "none"))
        self.assertEqual(Ordinance.objects.get(pk=target).legal_status, "active")

    # --- relationships, scope, ambiguity -------------------------------------------

    def test_second_terminal_relationship_is_refused_at_submission(self):
        first = self._submit("replace")
        approve_request(first.pk, self.admin)
        second = self._payload("repeal", number="NEW-second-terminal", mpa_associations=[{"mpa_id": str(self.mpa["replace"]), "relationship_scope": "applicable", "is_primary": False}])
        # The command reports the target already has an effective replacement (nothing else may replace or repeal it).
        self.assertEqual(self._submit_error("repeal", second, target=self.target["replace"]), ["ordinance_relationship_target_terminal"])

    def test_mpa_scope_is_required_and_must_overlap_the_targets_mpas(self):
        elsewhere = self._payload("amend", mpa_associations=[{"mpa_id": str(self.mpa["other"]), "relationship_scope": "applicable", "is_primary": False}])
        self.assertEqual(self._submit_error("amend", elsewhere), ["legal_layer_mpa_scope_invalid"])
        for associations in ([], None):
            payload = self._payload("amend")
            if associations is None:
                payload.pop("mpa_associations")
            else:
                payload["mpa_associations"] = associations
            self.assertEqual(self._submit_error("amend", payload), ["legal_layer_mpa_scope_invalid"])
        # A target with no MPA links accepts any (or no) association: the effect then applies to no MPA.
        unscoped = self._payload("amend", number="NEW-unscoped")
        unscoped.pop("mpa_associations")
        self.assertEqual(self._submit("amend", unscoped, target=self.unlinked_target).status, "pending")

    def test_a_newly_ambiguous_legal_outcome_is_refused(self):
        # An existing undated amendment; a second undated amendment makes the amendment order indeterminate for the MPA.
        amend_ordinance(
            target_ordinance_id=self.target["amend"], actor=self.admin,
            metadata={"ordinance_number": "EXISTING-A1", "title": "First amendment", "issuing_body": "City Council"},
            mpa_associations=[{"mpa_id": self.mpa["amend"], "relationship_scope": "applicable", "is_primary": False}],
        )
        # The existing undated amendment (created directly by an Admin) keeps the order indeterminate whatever is added.
        self.assertEqual(self._submit_error("amend", self._payload("amend", number="NEW-A2")), ["legal_outcome_ambiguous"])
        self.assertFalse(Ordinance.objects.filter(ordinance_number="NEW-A2").exists())
        # A different MPA's target is unaffected.
        self.assertEqual(self._submit("replace").status, "pending")

    def test_ambiguity_that_already_existed_is_not_blamed_on_the_proposal(self):
        same = {"today:mpa:x": "ambiguous"}
        with patch("apps.domain.services.approvals.ordinance_legal_layer_operations._ambiguity_signature", side_effect=[same, dict(same)]):
            self.assertEqual(self._submit("amend").status, "pending")

    def test_invalid_targets(self):
        self.assertEqual(self._submit_error("amend", target=uuid.uuid4()), ["approval_target_missing"])
        retire_ordinance(ordinance_id=self.target["amend"], actor=self.admin, reason="Retired for the test.")
        self.assertEqual(self._submit_error("amend"), ["ordinance_retired_conflict"])
        with self.assertRaises(ApprovalRequestConflict) as raised:
            submit_approval_request(
                requester=self.staff, request_type="ordinance", action="repeal", proposed_payload=self._payload("repeal"),
                target_mpa_id=self.mpa["repeal"],
            )
        self.assertEqual(_codes(raised.exception), ["approval_target_mismatch"])
        with self.assertRaises(ApprovalRequestConflict) as raised:
            submit_approval_request(requester=self.staff, request_type="ordinance", action="repeal", proposed_payload=self._payload("repeal"))
        self.assertEqual(_codes(raised.exception), ["approval_target_mismatch"])

    def test_the_new_instrument_follows_the_ordinance_number_rule(self):
        same = self._payload("amend", number="BASE-amend")
        same["metadata"]["title"] = "Title BASE-amend"
        self.assertEqual(self._submit_error("amend", same), ["ordinance_duplicate_instrument_conflict"])
        distinct = self._payload("amend", number="BASE-amend")
        self.assertEqual(self._submit_error("amend", distinct), ["ordinance_number_confirmation_required"])
        confirmed = {**distinct, "confirm_distinct_instrument": True}
        self.assertEqual(self._submit("amend", confirmed).status, "pending")

    # --- stale proposals -----------------------------------------------------------

    def test_stale_target_data_is_refused_at_approval(self):
        request = self._submit("amend")
        correct_ordinance(
            ordinance_id=self.target["amend"], actor=self.admin, correction_reason="Typo in the title.",
            source_reference="Gazette 2020-02-02", metadata={"title": "Corrected title"},
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["stale_proposal"])
        self.assertEqual(ApprovalRequest.objects.get(pk=request.pk).status, "pending")
        self.assertFalse(Ordinance.objects.filter(ordinance_number="NEW-amend").exists())

    def test_a_changed_legal_graph_makes_the_proposal_stale(self):
        request = self._submit("replace")
        amend_ordinance(
            target_ordinance_id=self.target["replace"], actor=self.admin, effective_date=date(2022, 1, 1),
            metadata={"ordinance_number": "LATE-A1", "title": "Later amendment", "issuing_body": "City Council"},
            mpa_associations=[{"mpa_id": self.mpa["replace"], "relationship_scope": "applicable", "is_primary": False}],
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["stale_proposal"])

    def test_target_retired_or_deleted_after_submission_cannot_be_approved(self):
        request = self._submit("repeal")
        retire_ordinance(ordinance_id=self.target["repeal"], actor=self.admin, reason="Administratively retired.")
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(request.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["ordinance_retired_conflict"])
        self.assertEqual(ApprovalRequest.objects.get(pk=request.pk).status, "pending")

    def test_a_conflicting_relationship_added_before_approval_fails_revalidation(self):
        first, second = self._submit("amend"), None
        # Admin applies the same terminal event directly through the legal-layer command after the proposal was stored.
        from apps.domain.services.ordinance_commands import replace_ordinance

        replace_ordinance(
            target_ordinance_id=self.target["amend"], actor=self.admin, effective_date=date(2024, 6, 1),
            metadata={"ordinance_number": "DIRECT-R1", "title": "Direct replacement", "issuing_body": "City Council"},
            mpa_associations=[{"mpa_id": self.mpa["amend"], "relationship_scope": "applicable", "is_primary": False}],
        )
        with self.assertRaises(ApprovalRequestConflict) as raised:
            approve_request(first.pk, self.admin)
        self.assertIn(_codes(raised.exception)[0], ("stale_proposal", "ordinance_relationship_target_terminal"))
        self.assertIsNone(second)
        self.assertFalse(Ordinance.objects.filter(ordinance_number="NEW-amend").exists())

    # --- duplicates -----------------------------------------------------------------

    def test_duplicate_pending_proposals_are_refused(self):
        self._submit("replace")
        # The same operation on the same target again.
        self.assertEqual(self._submit_error("replace", self._payload("replace", number="NEW-other-number")), ["duplicate_pending_request"])
        # Only one terminal event can act on a target, so a pending repeal conflicts with the pending replacement.
        self.assertEqual(self._submit_error("repeal", self._payload("repeal", number="NEW-repeal-same-target", mpa_associations=[{"mpa_id": str(self.mpa["replace"]), "relationship_scope": "applicable", "is_primary": False}]), target=self.target["replace"]), ["duplicate_pending_request"])
        # An amendment of the same target is a different operation and is allowed.
        amend_payload = self._payload("replace", number="NEW-amend-of-replace-target")
        self.assertEqual(self._submit("amend", amend_payload, target=self.target["replace"]).status, "pending")
        # The same new instrument cannot be pending twice, for any target or operation.
        reused = self._payload("amend", number="NEW-replace")
        self.assertEqual(self._submit_error("amend", reused), ["duplicate_pending_request"])
        # ... nor as an ordinary new-ordinance proposal (and the other way round).
        create_payload = {"metadata": {"ordinance_number": "NEW-replace", "title": "Legal instrument", "issuing_body": "City Council"}}
        with self.assertRaises(ApprovalRequestConflict) as raised:
            submit_approval_request(requester=self.staff, request_type="ordinance", action="create", proposed_payload=create_payload)
        self.assertEqual(_codes(raised.exception), ["duplicate_pending_request"])
        submit_approval_request(
            requester=self.staff, request_type="ordinance", action="create",
            proposed_payload={"metadata": {"ordinance_number": "FRESH-1", "title": "Fresh", "issuing_body": "City Council"}},
        )
        self.assertEqual(self._submit_error("repeal", self._payload("repeal", number="FRESH-1")), ["duplicate_pending_request"])

    def test_a_rejected_proposal_does_not_block_a_new_one(self):
        first = self._submit("replace")
        reject_request(first.pk, self.admin, "Needs a better citation.")
        self.assertEqual(self._submit("replace").status, "pending")

    # --- atomicity ------------------------------------------------------------------

    def test_failure_inside_the_command_rolls_back_everything(self):
        request = self._submit("replace")
        audits = AuditLog.objects.count()
        with patch("apps.domain.services.ordinance_commands._create_aggregate_rules", side_effect=RuntimeError("Simulated failure.")):
            with self.assertRaises(RuntimeError):
                approve_request(request.pk, self.admin)
        request.refresh_from_db()
        self.assertEqual((request.status, request.result_ordinance_id), ("pending", None))
        self.assertFalse(Ordinance.objects.filter(ordinance_number="NEW-replace").exists())
        self.assertFalse(OrdinanceRelationship.objects.filter(relationship_type="replaces").exists())
        self.assertEqual(AuditLog.objects.count(), audits)
        self.assertFalse(Notification.objects.filter(request_id=request.pk, recipient_user_id=self.staff_id, notification_type="approval_approved").exists())

    def test_failure_after_the_command_succeeded_still_rolls_back_the_ordinance_and_relationship(self):
        request = self._submit("amend")
        audits = AuditLog.objects.count()
        with patch("apps.domain.services.approvals.decisions.record_decision_side_effects", side_effect=RuntimeError("Simulated audit failure.")):
            with self.assertRaises(RuntimeError):
                approve_request(request.pk, self.admin)
        request.refresh_from_db()
        self.assertEqual((request.status, request.result_ordinance_id), ("pending", None))
        self.assertFalse(Ordinance.objects.filter(ordinance_number="NEW-amend").exists())
        self.assertFalse(OrdinanceRelationship.objects.filter(relationship_type="amends").exists())
        self.assertEqual(AuditLog.objects.count(), audits)

    def test_a_newly_ambiguous_outcome_found_at_approval_rolls_back(self):
        request = self._submit("amend", self._payload("amend", number="NEW-late-amend"))
        with patch(
            "apps.domain.services.approvals.ordinance_legal_layer_operations._ambiguity_signature",
            side_effect=[{"today:mpa:x": "current"}, {"today:mpa:x": "ambiguous"}],
        ):
            with self.assertRaises(ApprovalRequestConflict) as raised:
                approve_request(request.pk, self.admin)
        self.assertEqual(_codes(raised.exception), ["legal_outcome_ambiguous"])
        self.assertFalse(Ordinance.objects.filter(ordinance_number="NEW-late-amend").exists())
        self.assertEqual(ApprovalRequest.objects.get(pk=request.pk).status, "pending")

    # --- permissions and API --------------------------------------------------------

    def test_staff_cannot_write_directly_or_decide_and_the_api_round_trip_works(self):
        staff, admin = APIClient(), APIClient()
        staff.force_authenticate(self.staff)
        admin.force_authenticate(self.admin)
        target = self.target["amend"]
        direct = self._payload("amend")
        for route in ("amendments", "replacements", "repeals"):
            self.assertEqual(staff.post(f"/api/v1/ordinances/{target}/{route}/", direct, format="json").status_code, 403, route)
        body = {"request_type": "ordinance", "action": "amend", "target_ordinance_id": str(target), "proposed_payload": direct}
        created = staff.post("/api/v1/approvals/", body, format="json")
        self.assertEqual(created.status_code, 201, created.content)
        self.assertEqual((created.data["action"], created.data["target_ordinance_id"]), ("amend", str(target)))
        self.assertFalse(Ordinance.objects.filter(ordinance_number="NEW-amend").exists())
        bad = staff.post("/api/v1/approvals/", {**body, "proposed_payload": {**direct, "metadata": {**direct["metadata"], "source_reference": ""}}}, format="json")
        self.assertEqual(bad.status_code, 400, bad.content)
        mpa_amend = staff.post("/api/v1/approvals/", {**body, "request_type": "mpa", "target_ordinance_id": None, "target_mpa_id": str(self.mpa["amend"])}, format="json")
        self.assertIn(mpa_amend.status_code, (400, 409), mpa_amend.content)
        request_id = created.data["approval_request_id"]
        self.assertEqual(staff.post(f"/api/v1/approvals/{request_id}/approve/", {}, format="json").status_code, 403)
        self.assertEqual(staff.post(f"/api/v1/approvals/{request_id}/reject/", {"reason": "x"}, format="json").status_code, 403)
        approved = admin.post(f"/api/v1/approvals/{request_id}/approve/", {}, format="json")
        self.assertEqual(approved.status_code, 200, approved.content)
        self.assertEqual(approved.data["action"], "amend")
        self.assertTrue(Ordinance.objects.filter(pk=approved.data["result_ordinance_id"], ordinance_number="NEW-amend").exists())

    def test_requesters_cannot_approve_their_own_proposal_as_staff(self):
        request = self._submit("amend")
        from apps.domain.services.approvals.errors import ApprovalPermissionError

        with self.assertRaises(ApprovalPermissionError):
            approve_request(request.pk, self.other_staff)
