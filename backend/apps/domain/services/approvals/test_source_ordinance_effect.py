"""B8a: the declared-area source ordinance must not be one that an effective replacement or repeal has superseded."""

import os
import unittest
import uuid
from datetime import timedelta

from django.db import connection
from django.test import TestCase
from django.utils import timezone

from apps.domain.services.approvals.errors import ApprovalRequestConflict
from apps.domain.services.approvals.mpa_operations import _check_source_ordinance

DATABASE_TESTS = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}


@unittest.skipUnless(
    DATABASE_TESTS,
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class SourceOrdinanceDerivedEffectTests(TestCase):
    def setUp(self):
        self.mpa, self.other_mpa = uuid.uuid4(), uuid.uuid4()
        self.source, self.successor, self.outsider = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, 'Source MPA', 'marine sanctuary', 'active'), "
                "(%s, 'Other MPA', 'marine sanctuary', 'active')",
                [self.mpa, self.other_mpa],
            )
            for rid, number in ((self.source, "SRC-1"), (self.successor, "SRC-2"), (self.outsider, "SRC-3")):
                cursor.execute(
                    "INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body, legal_status) "
                    "VALUES (%s, %s, %s, 'City Council', 'active')",
                    [rid, number, f"Title {number}"],
                )
            # The source and its successor are linked to the MPA; the outsider only to another MPA.
            cursor.execute(
                "INSERT INTO ordinance_mpas (ordinance_id, mpa_id, is_primary) VALUES (%s, %s, true), (%s, %s, false), (%s, %s, true)",
                [self.source, self.mpa, self.successor, self.mpa, self.outsider, self.other_mpa],
            )

    def _relate(self, kind, source, target, when):
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO ordinance_relationships (relationship_id, source_ordinance_id, target_ordinance_id, "
                "relationship_type, verification_status, effective_date) VALUES (%s, %s, %s, %s, 'verified', %s)",
                [uuid.uuid4(), source, target, kind, when],
            )

    def _refused(self):
        with self.assertRaises(ApprovalRequestConflict) as raised:
            _check_source_ordinance(self.source, self.mpa)
        self.assertEqual([issue.code for issue in raised.exception.result.errors], ["declared_area_source_ordinance_invalid"])
        return " ".join(issue.message for issue in raised.exception.result.errors)

    def test_a_source_with_no_effective_replacement_or_repeal_is_accepted(self):
        self.assertEqual(_check_source_ordinance(self.source, self.mpa).ordinance_id, self.source)
        # An amendment does not supersede the base ordinance.
        self._relate("amends", self.successor, self.source, "2022-01-01")
        self.assertEqual(_check_source_ordinance(self.source, self.mpa).ordinance_id, self.source)

    def test_an_effective_replacement_or_repeal_refuses_the_source_even_though_the_recorded_status_is_active(self):
        self._relate("replaces", self.successor, self.source, "2023-01-01")
        message = self._refused()
        self.assertIn("replaced by Ordinance SRC-2 effective 2023-01-01", message)

    def test_an_effective_repeal_is_refused_the_same_way(self):
        self._relate("repeals", self.successor, self.source, "2023-01-01")
        self.assertIn("repealed by Ordinance SRC-2", self._refused())

    def test_a_future_dated_replacement_does_not_count_until_its_effective_date(self):
        self._relate("replaces", self.successor, self.source, (timezone.localdate() + timedelta(days=10)).isoformat())
        self.assertEqual(_check_source_ordinance(self.source, self.mpa).ordinance_id, self.source)

    def test_the_rule_is_scoped_to_the_mpas_own_ordinances(self):
        # A replacement that is not linked to this MPA does not supersede the source for this MPA (documented MPA scoping).
        self._relate("replaces", self.outsider, self.source, "2023-01-01")
        self.assertEqual(_check_source_ordinance(self.source, self.mpa).ordinance_id, self.source)

    def _link(self, ordinance_id, mpa_id):
        with connection.cursor() as cursor:
            cursor.execute("INSERT INTO ordinance_mpas (ordinance_id, mpa_id, is_primary) VALUES (%s, %s, false)", [ordinance_id, mpa_id])

    def test_conflicting_terminal_relationships_fail_safe(self):
        # Two effective replacements/repeals both act on the source: it is superseded either way, so it is not accepted.
        self._relate("replaces", self.successor, self.source, "2023-01-01")
        second = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body, legal_status) VALUES (%s, 'SRC-4', 'Title SRC-4', 'City Council', 'active')",
                [second],
            )
        self._link(second, self.mpa)
        self._relate("repeals", second, self.source, "2024-01-01")
        message = self._refused()
        self.assertIn("ambiguous", message)
        self.assertIn("more than one effective replacement or repeal", message)

    def test_a_relationship_cycle_fails_safe(self):
        self._relate("amends", self.successor, self.source, "2022-01-01")
        self._relate("amends", self.source, self.successor, "2023-01-01")
        self.assertIn("form a cycle", self._refused())

    def test_ambiguity_among_ordinances_outside_the_mpa_does_not_block(self):
        # The conflicting relationships involve ordinances that are not linked to this MPA, so they are not effective for it.
        self._relate("replaces", self.outsider, self.source, "2023-01-01")
        other = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body, legal_status) VALUES (%s, 'SRC-5', 'Title SRC-5', 'City Council', 'active')",
                [other],
            )
        self._link(other, self.other_mpa)
        self._relate("repeals", other, self.source, "2024-01-01")
        self.assertEqual(_check_source_ordinance(self.source, self.mpa).ordinance_id, self.source)
