"""B8a: derived legal effect on the Ordinances API (list, detail, filters) and the unchanged recorded/researcher contracts."""

import os
import unittest
import uuid
from datetime import timedelta

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import Ordinance, OrdinanceRelationship, Role, User
from apps.identity.services import issue_login_tokens
from apps.research.ordinance_serializers import ResearchOrdinanceSerializer

DATABASE_TESTS = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}


@unittest.skipUnless(
    DATABASE_TESTS,
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class OrdinanceLegalEffectApiTests(TestCase):
    def setUp(self):
        today = timezone.localdate()
        self.future = today + timedelta(days=30)
        self.after_future = today + timedelta(days=31)
        self.admin_id, self.staff_id = uuid.uuid4(), uuid.uuid4()
        self.mpa1, self.mpa2 = uuid.uuid4(), uuid.uuid4()
        self.ids = {label: uuid.uuid4() for label in "ABCDEFGHI"}
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES "
                "(%s, %s, %s, 'Effect Admin', 'active'), (%s, %s, %s, 'Effect Staff', 'active')",
                [
                    self.admin_id, Role.objects.get(role_code="admin").role_id, f"{self.admin_id}@example.invalid",
                    self.staff_id, Role.objects.get(role_code="staff").role_id, f"{self.staff_id}@example.invalid",
                ],
            )
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, barangay, status) VALUES "
                "(%s, 'Effect MPA One', 'marine sanctuary', 'Tagburos', 'active'), "
                "(%s, 'Effect MPA Two', 'marine sanctuary', 'Bacungan', 'active')",
                [self.mpa1, self.mpa2],
            )
            for label, rid in self.ids.items():
                cursor.execute(
                    "INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body, legal_status) "
                    "VALUES (%s, %s, %s, 'City Council', 'active')",
                    [rid, f"ORD-{label}", f"Ordinance {label}"],
                )
            # A is shared by both MPAs; its amendment B is linked to MPA One only. C..I are not linked to any MPA.
            cursor.execute(
                "INSERT INTO ordinance_mpas (ordinance_id, mpa_id, is_primary) VALUES (%s, %s, true), (%s, %s, true), (%s, %s, false)",
                [self.ids["A"], self.mpa1, self.ids["A"], self.mpa2, self.ids["B"], self.mpa1],
            )
            for kind, source, target, when in (
                ("amends", "B", "A", "2022-01-01"),
                ("replaces", "D", "C", "2023-01-01"),
                ("repeals", "F", "E", self.future.isoformat()),  # scheduled: not effective yet
                ("replaces", "H", "G", "2024-01-01"),  # two terminal relationships on G: ambiguous
                ("repeals", "I", "G", "2024-02-01"),
            ):
                cursor.execute(
                    "INSERT INTO ordinance_relationships (relationship_id, source_ordinance_id, target_ordinance_id, "
                    "relationship_type, verification_status, effective_date) VALUES (%s, %s, %s, %s, 'verified', %s)",
                    [uuid.uuid4(), self.ids[source], self.ids[target], kind, when],
                )
        self.client = APIClient()
        self._as(self.admin_id)

    def _as(self, user_id):
        token = issue_login_tokens(User.objects.get(pk=user_id))["access"]
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")

    def _numbers(self, query):
        response = self.client.get(f"/api/v1/ordinances/?page_size=100&{query}")
        self.assertEqual(response.status_code, 200, response.content)
        return {row["ordinance_number"] for row in response.json()["results"]}

    def _detail(self, label, query=""):
        response = self.client.get(f"/api/v1/ordinances/{self.ids[label]}/{query}")
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def test_list_shows_derived_effect_next_to_the_unchanged_recorded_status(self):
        rows = {row["ordinance_number"]: row for row in self.client.get("/api/v1/ordinances/?page_size=100").json()["results"]}
        # Recorded value is returned exactly as stored, even though the relationships say otherwise.
        self.assertEqual({row["legal_status"] for row in rows.values()}, {"active"})
        amended = rows["ORD-A"]["legal_effect"]
        self.assertEqual((amended["state"], amended["recorded_status"], amended["recorded_status_consistent"]), ("amended", "active", False))
        self.assertEqual(rows["ORD-B"]["legal_effect"]["state"], "no_effect")
        self.assertEqual(rows["ORD-C"]["legal_effect"]["state"], "replaced")
        scheduled = rows["ORD-E"]["legal_effect"]
        self.assertEqual((scheduled["state"], scheduled["scheduled_incoming_count"], scheduled["next_transition_date"]), ("no_effect", 1, self.future.isoformat()))
        ambiguous = rows["ORD-G"]["legal_effect"]
        self.assertEqual((ambiguous["state"], ambiguous["ambiguity_reason"], ambiguous["recorded_status_consistent"]), ("ambiguous", "conflicting_terminal_relationships", None))
        self.assertNotIn("effects", amended, "the list carries the compact effect; the individual relationships are on the detail")

    def test_legal_effect_filter_counts_and_effective_date_transition(self):
        self.assertEqual(self._numbers("legal_effect=amended"), {"ORD-A"})
        self.assertEqual(self._numbers("legal_effect=replaced"), {"ORD-C"})
        self.assertEqual(self._numbers("legal_effect=ambiguous"), {"ORD-G"})
        self.assertEqual(self._numbers("legal_effect=scheduled"), {"ORD-E"})
        self.assertEqual(self._numbers("legal_effect=repealed"), set(), "the repeal is future-dated")
        self.assertEqual(self._numbers("legal_effect=no_effect"), {"ORD-B", "ORD-D", "ORD-E", "ORD-F", "ORD-H", "ORD-I"})
        # The same data one day after the effective date, with no write in between.
        self.assertEqual(self._numbers(f"legal_effect=repealed&as_of={self.after_future.isoformat()}"), {"ORD-E"})
        self.assertEqual(self._numbers(f"legal_effect=scheduled&as_of={self.after_future.isoformat()}"), set())
        self.assertEqual(self._numbers("legal_effect=amended&as_of=2000-01-01"), set(), "before the amendment took effect")
        # Combines with the existing filters; the recorded-status filter keeps its meaning.
        self.assertEqual(self._numbers(f"legal_effect=amended&mpa_id={self.mpa1}"), {"ORD-A"})
        self.assertEqual(self._numbers("legal_effect=amended&search=ORD-C"), set())
        self.assertEqual(len(self._numbers("legal_status=active")), 9)
        self.assertEqual(self._numbers("legal_status=repealed"), set())
        self.assertEqual(self.client.get("/api/v1/ordinances/?legal_effect=nonsense").status_code, 400)
        self.assertEqual(self.client.get("/api/v1/ordinances/?as_of=not-a-date").status_code, 400)

    def test_detail_separates_effect_and_each_mpas_standing_for_a_shared_ordinance(self):
        detail = self._detail("A")
        self.assertEqual(detail["legal_status"], "active")
        self.assertEqual(detail["lifecycle_status"], "active")
        effect = detail["legal_effect"]
        self.assertEqual(effect["state"], "amended")
        self.assertEqual([(item["relationship_type"], item["direction"], item["status"], item["other_ordinance"]["ordinance_number"]) for item in effect["effects"]],
                         [("amends", "incoming", "effective", "ORD-B")])
        standing = {row["mpa_name"]: row for row in detail["mpa_legal_standing"]}
        # The same ordinance has different standing in different MPAs: B is linked to MPA One only.
        self.assertEqual(standing["Effect MPA One"]["state"], "amended")
        self.assertEqual(standing["Effect MPA Two"]["state"], "current")
        self.assertTrue(standing["Effect MPA One"]["is_current_ordinance"] and standing["Effect MPA Two"]["is_current_ordinance"])
        self.assertEqual(detail["legal_resolution"][str(self.mpa1)]["state"], "amended")

        amending = {row["mpa_name"]: row for row in self._detail("B")["mpa_legal_standing"]}
        self.assertFalse(amending["Effect MPA One"]["is_current_ordinance"])
        self.assertEqual(amending["Effect MPA One"]["current_ordinance"]["ordinance_number"], "ORD-A")

    def test_ordinance_without_mpa_links_still_has_an_effect_but_no_standing(self):
        detail = self._detail("C")
        self.assertEqual(detail["linked_mpas"], [])
        self.assertEqual(detail["mpa_legal_standing"], [])
        self.assertEqual(detail["legal_resolution"], {})
        self.assertEqual(detail["legal_effect"]["state"], "replaced")
        self.assertEqual(detail["legal_effect"]["effects"][0]["other_ordinance"]["ordinance_number"], "ORD-D")

    def test_detail_accepts_the_same_as_of_date(self):
        today = self._detail("E")["legal_effect"]
        self.assertEqual((today["state"], today["next_transition_date"]), ("no_effect", self.future.isoformat()))
        later = self._detail("E", f"?as_of={self.after_future.isoformat()}")["legal_effect"]
        self.assertEqual((later["state"], later["scheduled_incoming_count"]), ("repealed", 0))
        self.assertEqual(later["as_of"], self.after_future.isoformat())

    def test_staff_can_read_the_derived_effect(self):
        self._as(self.staff_id)
        self.assertEqual(self._numbers("legal_effect=replaced"), {"ORD-C"})
        self.assertEqual(self._detail("A")["legal_effect"]["state"], "amended")

    def test_reading_the_effect_never_writes_stored_status_or_relationships(self):
        before = (
            sorted(Ordinance.objects.values_list("ordinance_number", "legal_status", "lifecycle_status", "updated_at")),
            sorted(OrdinanceRelationship.objects.values_list("relationship_id", "relationship_type", "effective_date", "updated_at" if hasattr(OrdinanceRelationship, "updated_at") else "verification_status")),
        )
        self._numbers("legal_effect=amended")
        self._detail("A")
        self._detail("C")
        after = (
            sorted(Ordinance.objects.values_list("ordinance_number", "legal_status", "lifecycle_status", "updated_at")),
            sorted(OrdinanceRelationship.objects.values_list("relationship_id", "relationship_type", "effective_date", "updated_at" if hasattr(OrdinanceRelationship, "updated_at") else "verification_status")),
        )
        self.assertEqual(before, after)

    def test_researcher_contract_is_unchanged_and_exposes_no_derived_interpretation(self):
        fields = set(ResearchOrdinanceSerializer().fields)
        self.assertIn("legal_status", fields)
        self.assertTrue({"lifecycle_status", "dates"} <= fields)
        for name in ("legal_effect", "mpa_legal_standing", "legal_resolution"):
            self.assertNotIn(name, fields)


@unittest.skipUnless(
    DATABASE_TESTS,
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class OrdinanceEffectScopeApiTests(TestCase):
    """B8a follow-up: a global relationship effect is never presented as a universal status; MPA standing stays with the resolver."""

    def setUp(self):
        self.admin_id = uuid.uuid4()
        self.mpa1, self.mpa2, self.mpa3, self.mpa4, self.mpa5 = (uuid.uuid4() for _ in range(5))
        self.ids = {label: uuid.uuid4() for label in ("P", "S", "A", "B", "Q", "R", "U", "V")}
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES (%s, %s, %s, 'Scope Admin', 'active')",
                [self.admin_id, Role.objects.get(role_code="admin").role_id, f"{self.admin_id}@example.invalid"],
            )
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, 'Scope MPA One', 'marine sanctuary', 'active'), "
                "(%s, 'Scope MPA Two', 'marine sanctuary', 'active'), (%s, 'Scope MPA Three', 'marine sanctuary', 'active'), "
                "(%s, 'Scope MPA Four', 'marine sanctuary', 'active'), (%s, 'Scope MPA Five', 'marine sanctuary', 'active')",
                [self.mpa1, self.mpa2, self.mpa3, self.mpa4, self.mpa5],
            )
            for label, rid in self.ids.items():
                cursor.execute(
                    "INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body, legal_status) VALUES (%s, %s, %s, 'City Council', 'active')",
                    [rid, f"SC-{label}", f"Scope {label}"],
                )
            # Each ordinance group has its own MPA so the resolver sees one candidate per MPA: P+S in One, A+B in Two (A also alone in
            # Five), Q in Three and its replacement R in Four.
            for label, mpa in (("P", self.mpa1), ("S", self.mpa1), ("A", self.mpa2), ("A", self.mpa5), ("B", self.mpa2), ("Q", self.mpa3), ("R", self.mpa4)):
                cursor.execute("INSERT INTO ordinance_mpas (ordinance_id, mpa_id, is_primary) VALUES (%s, %s, true)", [self.ids[label], mpa])
            for kind, source, target in (("amends", "S", "P"), ("amends", "B", "A"), ("replaces", "R", "Q"), ("replaces", "V", "U")):
                self._relate(kind, self.ids[source], self.ids[target])
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(User.objects.get(pk=self.admin_id))['access']}")

    def _relate(self, kind, source, target):
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO ordinance_relationships (relationship_id, source_ordinance_id, target_ordinance_id, relationship_type, "
                "verification_status, effective_date) VALUES (%s, %s, %s, %s, 'verified', DATE '2022-01-01')",
                [uuid.uuid4(), source, target, kind],
            )

    def _rows(self):
        response = self.client.get("/api/v1/ordinances/?page_size=100")
        self.assertEqual(response.status_code, 200, response.content)
        return {row["ordinance_number"]: row for row in response.json()["results"]}

    def test_list_effect_states_where_it_is_effective(self):
        rows = self._rows()
        scope = {number: row["legal_effect"]["mpa_scope"] for number, row in rows.items()}
        self.assertEqual(scope["SC-P"], "all_linked_mpas")  # amended by S, both only in MPA One
        self.assertEqual(scope["SC-A"], "some_linked_mpas")  # shared by two MPAs, amended in one
        self.assertEqual(scope["SC-Q"], "no_linked_mpa")  # replaced by R, but R is not linked to Q's MPA
        self.assertEqual(scope["SC-U"], "unlinked")
        self.assertIsNone(scope["SC-B"], "no effect, so no scope")
        self.assertEqual(rows["SC-A"]["legal_effect"]["linked_mpa_count"], 2)
        self.assertEqual({row["legal_status"] for row in rows.values()}, {"active"})

    def test_replaced_ordinance_is_still_current_in_the_mpa_where_the_replacement_does_not_apply(self):
        listed = self._rows()["SC-Q"]
        self.assertEqual(listed["legal_effect"]["state"], "replaced")
        detail = self.client.get(f"/api/v1/ordinances/{self.ids['Q']}/").json()
        standing = {row["mpa_name"]: row for row in detail["mpa_legal_standing"]}
        # The resolver is authoritative for the MPA: Q is the current ordinance there, whatever the relationship says globally.
        self.assertEqual(standing["Scope MPA Three"]["state"], "current")
        self.assertTrue(standing["Scope MPA Three"]["is_current_ordinance"])
        amended = {row["mpa_name"]: row for row in self.client.get(f"/api/v1/ordinances/{self.ids['A']}/").json()["mpa_legal_standing"]}
        self.assertEqual((amended["Scope MPA Two"]["state"], amended["Scope MPA Five"]["state"]), ("amended", "current"))

    def test_scope_filter_semantics_are_unchanged(self):
        response = self.client.get("/api/v1/ordinances/?legal_effect=replaced&page_size=100")
        self.assertEqual({row["ordinance_number"] for row in response.json()["results"]}, {"SC-Q", "SC-U"})

    def test_query_counts_stay_bounded_as_relationships_and_ordinances_grow(self):
        def count(path):
            with CaptureQueriesContext(connection) as queries:
                self.assertEqual(self.client.get(path).status_code, 200)
            return len(queries)

        detail_path, list_path = f"/api/v1/ordinances/{self.ids['A']}/", "/api/v1/ordinances/?page_size=100"
        detail_before, list_before = count(detail_path), count(list_path)
        with connection.cursor() as cursor:
            for index in range(25):
                extra = uuid.uuid4()
                cursor.execute(
                    "INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body, legal_status) VALUES (%s, %s, %s, 'City Council', 'active')",
                    [extra, f"SC-X{index}", f"Extra {index}"],
                )
                cursor.execute("INSERT INTO ordinance_mpas (ordinance_id, mpa_id, is_primary) VALUES (%s, %s, false)", [extra, self.mpa2])
                self._relate("amends", extra, self.ids["A"])
        self.assertEqual(count(detail_path), detail_before, "detail queries do not grow with the number of relationships")
        self.assertEqual(count(list_path), list_before, "list queries do not grow with the number of ordinances or relationships")
        self.assertLessEqual(detail_before, 9)
        self.assertLessEqual(list_before, 8)
