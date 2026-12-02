"""UX-11B Stage 3: legal-date correction safeguard, Admin/Staff date-floor parity and impact confirmation (isolated test DB)."""

import datetime
import os
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest import mock

from django.db import close_old_connections, connection, connections, transaction
from django.test import TestCase, TransactionTestCase
from django.utils import timezone

from apps.domain.models import (
    ApprovalRequest,
    AuditLog,
    Notification,
    Ordinance,
    OrdinanceMpa,
    OrdinanceRelationship,
    Role,
    User,
)
from apps.domain.services import ordinance_commands
from apps.domain.services.approvals import approve_request, submit_approval_request
from apps.domain.services.approvals.errors import ApprovalRequestConflict
from apps.domain.services.errors import DomainValidationError, LegalValidationError
from apps.domain.services import legal_date_integrity
from apps.domain.services.legal_date_integrity import CONFIRMATION_CODE, CONFLICT_CODE, INCOMPLETE_CODE, LegalDateCorrection
from apps.domain.services.ordinance_commands import (
    OrdinanceCommandConflict,
    amend_ordinance,
    correct_ordinance,
    create_ordinance,
    repeal_ordinance,
    replace_ordinance,
)

DATABASE_TESTS = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
SKIP = "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema."
D = datetime.date


def _code(exc):
    return exc.result.errors[0].code


def _context(exc):
    return exc.result.errors[0].details


class _Fixture:
    def _users_and_mpas(self, prefix):
        self.admin_id, self.staff_id = uuid.uuid4(), uuid.uuid4()
        self.mpa_ids = [uuid.uuid4(), uuid.uuid4(), uuid.uuid4()]
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'Dates Admin', 'active'), (%s, %s, %s, 'Dates Staff', 'active')",
                [
                    self.admin_id, Role.objects.get(role_code="admin").role_id, f"{self.admin_id}@example.invalid",
                    self.staff_id, Role.objects.get(role_code="staff").role_id, f"{self.staff_id}@example.invalid",
                ],
            )
            for index, mpa_id in enumerate(self.mpa_ids):
                cursor.execute(
                    "INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, %s, 'marine sanctuary', 'active')",
                    [mpa_id, f"{prefix} MPA {index + 1}"],
                )
        self.admin = User.objects.get(pk=self.admin_id)
        self.staff = User.objects.get(pk=self.staff_id)

    def _ordinance(self, number, *, enacted=None, effectivity=None, mpas=(0,), primary=False):
        metadata = {"ordinance_number": number, "title": f"Ordinance {number}", "issuing_body": "City Council",
                    "date_enacted": enacted, "effectivity_date": effectivity}
        links = [{"mpa_id": self.mpa_ids[i], "relationship_scope": "primary" if primary else "applicable",
                  "is_primary": primary and i == mpas[0]} for i in mpas]
        return create_ordinance(actor=self.admin, metadata=metadata, mpa_associations=links)

    def _layer(self, command, target, number, *, effective=None, enacted=None, effectivity=None, mpas=(0,)):
        return command(
            target_ordinance_id=target.ordinance_id, actor=self.admin, effective_date=effective,
            metadata={"ordinance_number": number, "title": f"Ordinance {number}", "issuing_body": "City Council",
                      "date_enacted": enacted, "effectivity_date": effectivity, "source_reference": f"Ordinance {number}, Section 1"},
            mpa_associations=[{"mpa_id": self.mpa_ids[i], "relationship_scope": "applicable", "is_primary": False} for i in mpas],
        )

    def _historical_relationship(self, source, target, relationship_type, effective):
        """A relationship recorded before the floor rule applied to every path (written directly, as historical data)."""
        return OrdinanceRelationship.objects.create(
            relationship_id=uuid.uuid4(), source_ordinance=source, target_ordinance=target, relationship_type=relationship_type,
            affected_section=None, source_document=None, source_page=None, source_reference="Historical record",
            verification_status="unreviewed", created_by=self.admin, created_at=timezone.now(), effective_date=effective, note=None,
        )

    def _correct(self, ordinance, confirmation=None, associations=None, **metadata):
        return correct_ordinance(
            ordinance_id=ordinance.ordinance_id, actor=self.admin, correction_reason="Checked against the city gazette.",
            source_reference="City Gazette 2026, p. 4", metadata=metadata, legal_impact_confirmation=confirmation,
            mpa_associations=associations,
        )

    def _link(self, ordinance, mpa_index):
        OrdinanceMpa.objects.create(ordinance=ordinance, mpa_id=self.mpa_ids[mpa_index], relationship_scope="applicable",
                                    is_primary=False, created_at=timezone.now())

    def _linked(self, ordinance):
        return set(OrdinanceMpa.objects.filter(ordinance=ordinance).values_list("mpa_id", flat=True))

    def _correct_confirmed(self, ordinance, **metadata):
        """Correct, answering exactly one legal-impact confirmation (as the UI does). Returns (result, impacts)."""
        try:
            return self._correct(ordinance, **metadata), []
        except LegalValidationError as exc:
            self.assertEqual(_code(exc), CONFIRMATION_CODE, exc)
            context = _context(exc)
            return self._correct(ordinance, context["confirmation"], **metadata), context["impacts"]

    def _corrections(self, ordinance):
        return AuditLog.objects.filter(entity_id=ordinance.ordinance_id, action="ordinance_corrected")

    def _dates(self, ordinance):
        ordinance.refresh_from_db()
        return ordinance.date_enacted, ordinance.effectivity_date


@unittest.skipUnless(DATABASE_TESTS, SKIP)
class LegalDateCorrectionTests(_Fixture, TestCase):
    def setUp(self):
        self._users_and_mpas("Integrity")
        self.base = self._ordinance("B-1", enacted=D(2010, 1, 1), effectivity=D(2010, 2, 1), mpas=(0, 1), primary=True)

    # --- corrections that are not assessed or have no legal impact -----------------------------------------------

    def test_unrelated_metadata_correction_is_not_blocked_by_a_historical_violation(self):
        amending = self._ordinance("A-1", mpas=(0,))
        self._historical_relationship(amending, self.base, "amends", D(2010, 1, 15))  # 17 days before the floor
        with mock.patch.object(LegalDateCorrection, "__init__", side_effect=AssertionError("must not be assessed")):
            self._correct(self.base, title="Ordinance B-1 (corrected title)")
        audit = self._corrections(self.base).get()
        self.assertNotIn("legal_date_assessment", audit.metadata)

    def test_valid_correction_without_legal_impact_needs_no_confirmation_and_is_audited(self):
        self._correct(self.base, date_enacted=D(2009, 12, 1))
        self.assertEqual(self._dates(self.base), (D(2009, 12, 1), D(2010, 2, 1)))
        summary = self._corrections(self.base).get().metadata["legal_date_assessment"]
        self.assertEqual(summary["changes"], {"date_enacted": ["2010-01-01", "2009-12-01"]})
        self.assertEqual(summary["legal_impacts"], [])
        self.assertIsNone(summary["confirmation"])

    def test_adding_clearing_and_changing_both_dates(self):
        undated = self._ordinance("U-1", mpas=(2,))
        self._correct(undated, date_enacted=D(2011, 5, 1))
        self._correct(undated, date_enacted=D(2011, 5, 2), effectivity_date=D(2011, 6, 1))
        self.assertEqual(self._dates(undated), (D(2011, 5, 2), D(2011, 6, 1)))
        self._correct(undated, date_enacted=None, effectivity_date=None)
        self.assertEqual(self._dates(undated), (None, None), "intentional clearing is saved")
        self.assertEqual(self._corrections(undated).count(), 3)

    def test_unchanged_dates_are_not_assessed(self):
        with mock.patch.object(LegalDateCorrection, "__init__", side_effect=AssertionError("must not be assessed")):
            self._correct(self.base, date_enacted=D(2010, 1, 1), summary="Same dates restated.")

    # --- the date-floor rule for relationships targeting the corrected ordinance -----------------------------------

    def test_a_correction_that_introduces_a_floor_violation_is_refused_and_writes_nothing(self):
        amendment = self._layer(amend_ordinance, self.base, "A-2", effective=D(2010, 3, 1))
        with self.assertRaises(LegalValidationError) as caught:
            self._correct(self.base, effectivity_date=D(2010, 6, 1))
        self.assertEqual(_code(caught.exception), CONFLICT_CODE)
        violation = _context(caught.exception)["violations"][0]
        self.assertEqual((violation["kind"], violation["status"], violation["source_ordinance_number"]), ("effective_date_floor", "introduced", "A-2"))
        self.assertEqual(self._dates(self.base), (D(2010, 1, 1), D(2010, 2, 1)), "nothing was saved")
        self.assertEqual(self._corrections(self.base).count(), 0, "no correction audit for a refused correction")
        # a confirmation cannot make an invalid correction valid
        with self.assertRaises(LegalValidationError) as again:
            self._correct(self.base, "0" * 32, effectivity_date=D(2010, 6, 1))
        self.assertEqual(_code(again.exception), CONFLICT_CODE)
        self.assertIsNotNone(amendment)

    def test_repeal_targeting_the_corrected_ordinance_is_checked_too(self):
        self._layer(repeal_ordinance, self.base, "P-1", effective=D(2010, 5, 1))
        with self.assertRaises(LegalValidationError) as caught:
            self._correct(self.base, date_enacted=None, effectivity_date=D(2010, 6, 1))
        self.assertEqual(_code(caught.exception), CONFLICT_CODE)

    def test_historical_violations_worsened_refused_unchanged_reduced_and_resolved_allowed(self):
        amending = self._ordinance("A-3", mpas=(0,))
        self._historical_relationship(amending, self.base, "amends", D(2010, 1, 15))  # 17 days early
        with self.assertRaises(LegalValidationError) as worse:
            self._correct(self.base, effectivity_date=D(2010, 3, 1))
        self.assertEqual(_context(worse.exception)["violations"][0]["status"], "worsened")
        self._correct_confirmed(self.base, date_enacted=D(2009, 12, 31))  # floor (effectivity) unchanged
        notes = self._corrections(self.base).latest("created_at").metadata["legal_date_assessment"]["historical_floor_findings"]
        self.assertEqual(notes[0]["status"], "unchanged")
        self._correct_confirmed(self.base, effectivity_date=D(2010, 1, 20))
        self.assertEqual(self._corrections(self.base).latest("created_at").metadata["legal_date_assessment"]["historical_floor_findings"][0]["status"], "reduced")
        self._correct_confirmed(self.base, effectivity_date=D(2010, 1, 10))
        self.assertEqual(self._corrections(self.base).latest("created_at").metadata["legal_date_assessment"]["historical_floor_findings"][0]["status"], "resolved")
        self.assertEqual(self._dates(self.base)[1], D(2010, 1, 10))

    def test_clearing_the_floor_makes_chronology_unknown_which_needs_confirmation(self):
        self._layer(amend_ordinance, self.base, "A-4", effective=D(2010, 3, 1))
        with self.assertRaises(LegalValidationError) as caught:
            self._correct(self.base, date_enacted=None, effectivity_date=None)
        self.assertEqual(_code(caught.exception), CONFIRMATION_CODE)
        self.assertIn("floor_unknown", [item["kind"] for item in _context(caught.exception)["impacts"]])
        self._correct(self.base, _context(caught.exception)["confirmation"], date_enacted=None, effectivity_date=None)
        self.assertEqual(self._dates(self.base), (None, None))

    # --- the corrected ordinance as a SOURCE whose dates are the relationship's fallback ---------------------------

    def test_material_change_needs_confirmation_bound_to_the_assessed_state(self):
        # R replaces B with no explicit relationship date: the replacement takes effect on R's own effectivity date.
        replacement = self._layer(replace_ordinance, self.base, "R-1", effectivity=D(2015, 1, 1), mpas=(0, 1))
        future = timezone.localdate() + datetime.timedelta(days=365)
        with self.assertRaises(LegalValidationError) as caught:
            self._correct(replacement, effectivity_date=future)
        self.assertEqual(_code(caught.exception), CONFIRMATION_CODE)
        context = _context(caught.exception)
        impacted_mpas = {item["id"] for item in context["impacts"] if item.get("scope") == "mpa"}
        self.assertEqual(impacted_mpas, {str(self.mpa_ids[0]), str(self.mpa_ids[1])}, "each linked MPA is assessed")
        self.assertIn("public_effectivity", [item["kind"] for item in context["impacts"]])
        self.assertEqual(self._dates(replacement)[1], D(2015, 1, 1), "an unconfirmed correction writes nothing")
        self.assertEqual(self._corrections(replacement).count(), 0)

        # the authoritative state changes before the confirmation arrives: the old confirmation no longer matches
        for ordinance in (self.base, replacement):
            OrdinanceMpa.objects.create(ordinance=ordinance, mpa_id=self.mpa_ids[2], relationship_scope="applicable",
                                        is_primary=False, created_at=timezone.now())
        with self.assertRaises(LegalValidationError) as stale:
            self._correct(replacement, context["confirmation"], effectivity_date=future)
        self.assertEqual(_code(stale.exception), CONFIRMATION_CODE)
        self.assertTrue(_context(stale.exception)["reassessed"])
        fresh = _context(stale.exception)["confirmation"]
        self.assertNotEqual(fresh, context["confirmation"])

        self._correct(replacement, fresh, effectivity_date=future)
        self.assertEqual(self._dates(replacement)[1], future)
        summary = self._corrections(replacement).get().metadata["legal_date_assessment"]
        self.assertEqual(summary["confirmation"], fresh)
        self.assertTrue(summary["legal_impacts"], "the before-and-after legal outcomes are audited")

    def test_explicit_relationship_date_takes_precedence_over_the_source_dates(self):
        amendment = self._layer(amend_ordinance, self.base, "A-5", effective=D(2012, 1, 1), effectivity=D(2012, 1, 1))
        self._correct(amendment, effectivity_date=D(2013, 1, 1))  # the relationship keeps its own date: no legal impact
        self.assertEqual(self._dates(amendment)[1], D(2013, 1, 1))
        self.assertEqual(self._corrections(amendment).get().metadata["legal_date_assessment"]["legal_impacts"], [])

    def test_making_a_determinable_amendment_order_ambiguous_is_refused(self):
        self._layer(amend_ordinance, self.base, "A-6", effectivity=D(2012, 1, 1))
        later = self._layer(amend_ordinance, self.base, "A-7", effectivity=D(2013, 1, 1))
        for change in ({"effectivity_date": D(2012, 1, 1)}, {"effectivity_date": None, "date_enacted": None}):
            with self.assertRaises(LegalValidationError) as caught:
                self._correct(later, **change)
            self.assertEqual(_code(caught.exception), CONFLICT_CODE, change)
            self.assertIn("ambiguous", [item["kind"] for item in _context(caught.exception)["violations"]])
        self.assertEqual(self._dates(later)[1], D(2013, 1, 1))

    def test_duplicate_identity_is_still_a_conflict(self):
        other = self._ordinance("B-1", enacted=D(2011, 1, 1), mpas=(2,))
        with self.assertRaises(OrdinanceCommandConflict):
            self._correct(other, date_enacted=D(2010, 1, 1))  # same issuing body, number and enacted date as the base

    # --- refinement A: date and association changes in one correction -----------------------------------------------

    def test_a_newly_associated_mpa_is_assessed_including_a_future_change(self):
        # MPA 3 has no link to the replacement, the base or anything they relate to: only this correction links it.
        replacement = self._layer(replace_ordinance, self.base, "R-3", effectivity=D(2015, 1, 1), mpas=(0, 1))
        future = timezone.localdate() + datetime.timedelta(days=200)
        add_mpa3 = [{"action": "add", "mpa_id": self.mpa_ids[2], "relationship_scope": "applicable", "is_primary": False}]

        def mpa3_impacts(exc):
            return [item for item in _context(exc)["impacts"] if item.get("scope") == "mpa" and item["id"] == str(self.mpa_ids[2])]

        with self.assertRaises(LegalValidationError) as caught:
            self._correct(replacement, associations=add_mpa3, effectivity_date=future)
        self.assertTrue(mpa3_impacts(caught.exception), "the newly associated MPA is part of the assessment and the fingerprint")
        # an unconfirmed correction writes neither the date nor the association
        self.assertEqual(self._dates(replacement)[1], D(2015, 1, 1))
        self.assertNotIn(self.mpa_ids[2], self._linked(replacement))
        self.assertEqual(self._corrections(replacement).count(), 0)

        # a relevant association changes before the confirmation arrives (the base now also governs MPA 3): reassessed
        self._link(self.base, 2)
        with self.assertRaises(LegalValidationError) as stale:
            self._correct(replacement, _context(caught.exception)["confirmation"], associations=add_mpa3, effectivity_date=future)
        self.assertEqual(_code(stale.exception), CONFIRMATION_CODE)
        self.assertTrue(_context(stale.exception)["reassessed"])
        self.assertIn(future.isoformat(), {item["as_of"] for item in mpa3_impacts(stale.exception)},
                      "MPA 3 is now replaced only from the future date, which is assessed")
        self._correct(replacement, _context(stale.exception)["confirmation"], associations=add_mpa3, effectivity_date=future)
        self.assertEqual(self._dates(replacement)[1], future)
        self.assertIn(self.mpa_ids[2], self._linked(replacement), "the association is saved with the confirmed correction")

    def test_a_removed_association_is_assessed(self):
        # (An association that is part of a legal-relationship history cannot be removed at all; this ordinance has none.)
        standalone = self._ordinance("S-1", enacted=D(2011, 1, 1), mpas=(2,))
        remove_mpa3 = [{"action": "remove", "mpa_id": self.mpa_ids[2]}]
        with self.assertRaises(LegalValidationError) as caught:
            self._correct(standalone, associations=remove_mpa3, date_enacted=D(2011, 2, 1))
        mpa3 = [item for item in _context(caught.exception)["impacts"] if item.get("id") == str(self.mpa_ids[2])]
        self.assertTrue(mpa3, "the MPA losing the association is assessed (its governing ordinance changes)")
        self.assertIn(self.mpa_ids[2], self._linked(standalone), "nothing is removed without the confirmation")
        self.assertEqual(self._dates(standalone)[0], D(2011, 1, 1))
        self._correct(standalone, _context(caught.exception)["confirmation"], associations=remove_mpa3, date_enacted=D(2011, 2, 1))
        self.assertNotIn(self.mpa_ids[2], self._linked(standalone))
        self.assertEqual(self._dates(standalone)[0], D(2011, 2, 1))

    def test_a_date_correction_with_unchanged_associations_assesses_the_linked_mpas_only(self):
        self._correct(self.base, date_enacted=D(2009, 12, 1))
        self.assertEqual(self._linked(self.base), {self.mpa_ids[0], self.mpa_ids[1]})

    def test_a_refused_combined_correction_changes_neither_dates_nor_associations(self):
        self._layer(amend_ordinance, self.base, "A-8", effective=D(2010, 3, 1))
        add_mpa3 = [{"action": "add", "mpa_id": self.mpa_ids[2], "relationship_scope": "applicable", "is_primary": False}]
        with self.assertRaises(LegalValidationError) as caught:
            self._correct(self.base, associations=add_mpa3, effectivity_date=D(2010, 6, 1))
        self.assertEqual(_code(caught.exception), CONFLICT_CODE)
        self.assertEqual(self._dates(self.base), (D(2010, 1, 1), D(2010, 2, 1)))
        self.assertNotIn(self.mpa_ids[2], self._linked(self.base))
        self.assertEqual(self._corrections(self.base).count(), 0)

    # --- refinement B: every relevant future event date, without truncation -----------------------------------------

    def _many_future_amendments(self, count, *, step=10):
        today = timezone.localdate()
        return [today + datetime.timedelta(days=step * (index + 1)) for index in range(count)], [
            self._layer(amend_ordinance, self.base, f"F-{index}", effective=today + datetime.timedelta(days=step * (index + 1)))
            for index in range(count)
        ]

    def test_more_than_twelve_future_event_dates_are_all_assessed(self):
        dates, _ = self._many_future_amendments(13)
        replacement = self._layer(replace_ordinance, self.base, "R-5", effectivity=timezone.localdate() + datetime.timedelta(days=300))
        later = timezone.localdate() + datetime.timedelta(days=400)
        result, impacts = self._correct_confirmed(replacement, effectivity_date=later)
        self.assertIsNotNone(result)
        assessed = self._corrections(replacement).get().metadata["legal_date_assessment"]["assessed_dates"]
        self.assertGreater(len(assessed), 13, "more than the former limit of 12 future dates")
        self.assertTrue({day.isoformat() for day in dates} <= set(assessed), "every relationship effective date in scope")
        change_day = (timezone.localdate() + datetime.timedelta(days=300)).isoformat()
        self.assertGreater(sorted(assessed).index(change_day), 12, "the material change lies beyond the former limit")
        self.assertIn(change_day, {item.get("as_of") for item in impacts}, "and it is detected")

    def test_event_dates_are_deduplicated(self):
        dates, _ = self._many_future_amendments(3)
        replacement = self._layer(replace_ordinance, self.base, "R-6", effectivity=dates[1])  # shares a date with an amendment
        self._correct_confirmed(replacement, effectivity_date=dates[2])  # and moves to another shared date
        assessed = self._corrections(replacement).get().metadata["legal_date_assessment"]["assessed_dates"]
        self.assertEqual(len(assessed), len(set(assessed)), "each date is assessed once")
        self.assertEqual(assessed, sorted(assessed))
        self.assertEqual(set(assessed[1:]), {day.isoformat() for day in dates}, "the shared dates are assessed once each")

    def test_an_assessment_that_cannot_be_complete_is_refused_and_not_confirmable(self):
        self._many_future_amendments(4)
        replacement = self._layer(replace_ordinance, self.base, "R-7", effectivity=D(2015, 1, 1))
        future = timezone.localdate() + datetime.timedelta(days=500)
        with mock.patch.object(legal_date_integrity, "MAX_ASSESSED_EVENT_DATES", 3):
            for confirmation in (None, "0" * 32):
                with self.assertRaises(LegalValidationError) as caught:
                    self._correct(replacement, confirmation, effectivity_date=future)
                self.assertEqual(_code(caught.exception), INCOMPLETE_CODE)
                self.assertEqual(_context(caught.exception)["limit"], 3)
        self.assertEqual(self._dates(replacement)[1], D(2015, 1, 1), "nothing was saved")
        self.assertEqual(self._corrections(replacement).count(), 0)

    # --- Admin and Staff date-floor parity --------------------------------------------------------------------------

    def test_admin_direct_legal_layers_apply_the_same_floor_as_staff_proposals(self):
        for command, number in ((amend_ordinance, "X-1"), (replace_ordinance, "X-2"), (repeal_ordinance, "X-3")):
            before = Ordinance.objects.count()
            with self.assertRaises(DomainValidationError) as caught:
                self._layer(command, self.base, number, effective=D(2010, 1, 20))
            self.assertIn("legal_effective_date_invalid", [issue.code for issue in caught.exception.result.errors])
            self.assertEqual(Ordinance.objects.count(), before, f"{number}: nothing persisted")
        self.assertIsNotNone(self._layer(amend_ordinance, self.base, "X-4"), "an undated Admin amendment is unchanged")
        payload = {
            "metadata": {"ordinance_number": "X-5", "title": "Ordinance X-5", "issuing_body": "City Council",
                         "source_reference": "Ordinance X-5, Series of 2010"},
            "mpa_associations": [{"mpa_id": str(self.mpa_ids[0]), "relationship_scope": "applicable", "is_primary": False}],
            "effective_date": "2010-01-20",
        }
        with self.assertRaises(ApprovalRequestConflict) as staff:
            submit_approval_request(requester=self.staff, request_type="ordinance", action="amend", proposed_payload=payload,
                                    target_ordinance_id=self.base.ordinance_id, reason="Staff amendment.")
        self.assertEqual(_code(staff.exception), "legal_effective_date_invalid")

    def test_approval_revalidates_the_floor_against_the_current_target(self):
        payload = {
            "metadata": {"ordinance_number": "X-6", "title": "Ordinance X-6", "issuing_body": "City Council",
                         "source_reference": "Ordinance X-6, Series of 2010"},
            "mpa_associations": [{"mpa_id": str(self.mpa_ids[0]), "relationship_scope": "applicable", "is_primary": False}],
            "effective_date": "2010-03-01",
        }
        request = submit_approval_request(requester=self.staff, request_type="ordinance", action="amend", proposed_payload=payload,
                                          target_ordinance_id=self.base.ordinance_id, reason="Staff amendment.")
        self._correct(self.base, effectivity_date=D(2010, 4, 1))  # no relationship yet: allowed
        with self.assertRaises(ApprovalRequestConflict):
            approve_request(request.pk, self.admin)
        request.refresh_from_db()
        self.assertEqual(request.status, "pending", "the invalid proposal stays pending")
        self.assertFalse(Ordinance.objects.filter(ordinance_number="X-6").exists(), "nothing persisted")

    # --- Staff correction proposals ---------------------------------------------------------------------------------

    def test_staff_acknowledgement_never_replaces_the_reviewers_confirmation(self):
        replacement = self._layer(replace_ordinance, self.base, "R-2", effectivity=D(2015, 1, 1))
        future = (timezone.localdate() + datetime.timedelta(days=365)).isoformat()
        payload = {"correction_reason": "Gazette shows a later effectivity.", "source_reference": "City Gazette 2026, p. 9",
                   "metadata": {"effectivity_date": future}}

        def submit(body):
            return submit_approval_request(requester=self.staff, request_type="ordinance", action="update", proposed_payload=body,
                                           target_ordinance_id=replacement.ordinance_id, reason="Correction.")

        with self.assertRaises(ApprovalRequestConflict) as unacknowledged:
            submit(payload)
        self.assertEqual(_code(unacknowledged.exception), CONFIRMATION_CODE, "Staff see the impact before submitting")
        token = _context(unacknowledged.exception)["confirmation"]
        request = submit({**payload, "legal_impact_confirmation": token})
        self.assertEqual(self._dates(replacement)[1], D(2015, 1, 1), "nothing changes while pending")

        with self.assertRaises(ApprovalRequestConflict) as reviewer:
            approve_request(request.pk, self.admin)  # the stored Staff acknowledgement is not the reviewer's confirmation
        self.assertEqual(_code(reviewer.exception), CONFIRMATION_CODE)
        request.refresh_from_db()
        self.assertEqual(request.status, "pending")
        self.assertEqual(self._dates(replacement)[1], D(2015, 1, 1))

        approve_request(request.pk, self.admin, legal_impact_confirmation=_context(reviewer.exception)["confirmation"])
        request.refresh_from_db()
        self.assertEqual(request.status, "approved")
        self.assertEqual(self._dates(replacement)[1].isoformat(), future)
        self.assertIn("legal_date_assessment", self._corrections(replacement).get().metadata)

    def test_a_confirmation_is_refused_for_other_request_types(self):
        payload = {
            "metadata": {"ordinance_number": "X-7", "title": "Ordinance X-7", "issuing_body": "City Council",
                         "source_reference": "Ordinance X-7, Series of 2010"},
            "mpa_associations": [{"mpa_id": str(self.mpa_ids[0]), "relationship_scope": "applicable", "is_primary": False}],
            "effective_date": "2010-03-01",
        }
        request = submit_approval_request(requester=self.staff, request_type="ordinance", action="amend", proposed_payload=payload,
                                          target_ordinance_id=self.base.ordinance_id, reason="Staff amendment.")
        with self.assertRaises(ApprovalRequestConflict) as caught:
            approve_request(request.pk, self.admin, legal_impact_confirmation="0" * 32)
        self.assertEqual(_code(caught.exception), "legal_impact_confirmation_unexpected")


@unittest.skipUnless(DATABASE_TESTS, SKIP)
class LegalDateCorrectionConcurrencyTests(_Fixture, TransactionTestCase):
    """Real, separate connections: a date correction and a new relationship on the same ordinance cannot both commit."""

    def setUp(self):
        self._users_and_mpas("Race Dates")
        self.base = self._ordinance("RACE-DATES-B", enacted=D(2010, 1, 1), effectivity=D(2010, 2, 1), mpas=(0,), primary=True)

    def tearDown(self):
        close_old_connections()
        with transaction.atomic():
            ids = list(Ordinance.objects.filter(ordinance_number__startswith="RACE-DATES").values_list("ordinance_id", flat=True))
            AuditLog.objects.filter(ordinance_id__in=ids).delete()
            AuditLog.objects.filter(actor_user_id__in=[self.admin_id, self.staff_id]).delete()
            OrdinanceRelationship.objects.filter(source_ordinance_id__in=ids).delete()
            OrdinanceMpa.objects.filter(ordinance_id__in=ids).delete()
            Ordinance.objects.filter(pk__in=ids).delete()
            request_ids = list(ApprovalRequest.objects.filter(requester_id__in=[self.admin_id, self.staff_id]).values_list("pk", flat=True))
            Notification.objects.filter(request_id__in=request_ids).delete()
            ApprovalRequest.objects.filter(pk__in=request_ids).delete()
            with connection.cursor() as cursor:
                cursor.execute("DELETE FROM mpas WHERE mpa_id = ANY(%s)", [self.mpa_ids])
            User.objects.filter(pk__in=[self.admin_id, self.staff_id]).delete()

    def _race(self, slow_side):
        """Correct the base's effectivity to 2010-06-01 while an amendment effective 2010-03-01 is created, one side slowed."""
        barrier = Barrier(2)
        real_evaluate = LegalDateCorrection._evaluate
        real_validate = ordinance_commands.validate_ordinance_relationship

        def slow_evaluate(self_, ordinance):
            time.sleep(1.0)  # inside the correction's transaction, holding its locks
            return real_evaluate(self_, ordinance)

        def slow_validate(*args, **kwargs):
            time.sleep(1.0)  # inside the legal-layer transaction, holding the target lock
            return real_validate(*args, **kwargs)

        def correct():
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                if slow_side == "amend":
                    time.sleep(0.3)  # let the amendment take the target lock first
                self._correct(Ordinance.objects.get(pk=self.base.pk), effectivity_date=D(2010, 6, 1))
                return "corrected"
            except (DomainValidationError, OrdinanceCommandConflict) as exc:
                return f"correction refused: {getattr(exc, 'result', None) and _code(exc)}"
            finally:
                connections.close_all()

        def amend():
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                if slow_side == "correct":
                    time.sleep(0.3)  # let the correction take the ordinance lock first
                self._layer(amend_ordinance, Ordinance.objects.get(pk=self.base.pk), f"RACE-DATES-A-{slow_side}", effective=D(2010, 3, 1))
                return "amended"
            except (DomainValidationError, OrdinanceCommandConflict) as exc:
                return f"amendment refused: {getattr(exc, 'result', None) and _code(exc)}"
            finally:
                connections.close_all()

        patches = (
            [mock.patch.object(LegalDateCorrection, "_evaluate", slow_evaluate)] if slow_side == "correct"
            else [mock.patch.object(ordinance_commands, "validate_ordinance_relationship", slow_validate)]
        )
        with patches[0]:
            with ThreadPoolExecutor(max_workers=2) as executor:
                futures = [executor.submit(correct), executor.submit(amend)]
                return sorted(future.result(timeout=60) for future in futures)

    def test_an_amendment_elsewhere_in_an_affected_mpa_waits_for_the_correction(self):
        """The correction of the base locks the ordinances of the MPAs it assesses; an amendment of another of them waits."""
        other = self._ordinance("RACE-DATES-W", mpas=(0,))
        finished = {}
        barrier = Barrier(2)
        real_evaluate = LegalDateCorrection._evaluate

        def slow_evaluate(self_, ordinance):
            time.sleep(1.0)
            return real_evaluate(self_, ordinance)

        def correct():
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                self._correct(Ordinance.objects.get(pk=self.base.pk), date_enacted=D(2009, 12, 1))
            finally:
                finished["correction"] = time.monotonic()
                connections.close_all()

        def amend():
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                time.sleep(0.3)  # the correction holds its locks by now
                # an instrument without MPA links, so only the ordinance lock (not the MPA row lock) is shared
                self._layer(amend_ordinance, Ordinance.objects.get(pk=other.pk), "RACE-DATES-WA", mpas=())
            finally:
                finished["amendment"] = time.monotonic()
                connections.close_all()

        with mock.patch.object(LegalDateCorrection, "_evaluate", slow_evaluate):
            with ThreadPoolExecutor(max_workers=2) as executor:
                for future in [executor.submit(correct), executor.submit(amend)]:
                    future.result(timeout=60)
        self.assertGreaterEqual(finished["amendment"], finished["correction"], "the amendment waited for the correction to commit")

    def _assert_consistent(self):
        self.base.refresh_from_db()
        floor = self.base.effectivity_date or self.base.date_enacted
        early = OrdinanceRelationship.objects.filter(target_ordinance_id=self.base.pk, effective_date__lt=floor)
        self.assertFalse(early.exists(), "no relationship takes effect before the committed floor")

    def test_correction_first_then_concurrent_amendment_is_refused(self):
        results = self._race("correct")
        self.assertEqual(results, ["amendment refused: legal_effective_date_invalid", "corrected"])
        self._assert_consistent()

    def test_amendment_first_then_concurrent_correction_is_refused(self):
        results = self._race("amend")
        self.assertEqual(results, ["amended", f"correction refused: {CONFLICT_CODE}"])
        self._assert_consistent()
