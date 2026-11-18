"""B8a: per-ordinance derived legal effect. Pure unit tests (no database)."""

import uuid
from datetime import date

from django.test import SimpleTestCase

from apps.domain.selectors.legal import (
    LEGAL_EFFECT_STATES,
    ordinance_legal_effects,
    resolve_legal_state,
)

TODAY = date(2026, 6, 1)


def ordinance(label, *, status="active", enacted=None, effectivity=None):
    return {
        "ordinance_id": uuid.uuid5(uuid.NAMESPACE_URL, label),
        "ordinance_number": label,
        "title": f"Title {label}",
        "legal_status": status,
        "date_enacted": enacted,
        "effectivity_date": effectivity,
    }


def relation(kind, source, target, effective=None, key=None):
    return {
        "relationship_id": uuid.uuid5(uuid.NAMESPACE_URL, key or f"{kind}:{source['ordinance_number']}:{target['ordinance_number']}"),
        "relationship_type": kind,
        "source_ordinance_id": source["ordinance_id"],
        "target_ordinance_id": target["ordinance_id"],
        "effective_date": effective,
    }


def effect_of(records, relations, target, as_of=TODAY):
    return ordinance_legal_effects(records, relations, as_of=as_of)[str(target["ordinance_id"])]


class LegalEffectTests(SimpleTestCase):
    def test_states_are_the_documented_vocabulary(self):
        self.assertEqual(LEGAL_EFFECT_STATES, ("no_effect", "amended", "replaced", "repealed", "ambiguous"))

    def test_without_relationships_no_effect_is_reported_not_in_force(self):
        base = ordinance("A")
        effect = effect_of([base], [], base)
        self.assertEqual(effect["state"], "no_effect")
        self.assertEqual(effect["effects"], [])
        self.assertEqual(effect["scheduled_incoming_count"], 0)
        self.assertIsNone(effect["next_transition_date"])
        self.assertEqual(effect["as_of"], "2026-06-01")

    def test_effective_replacement_and_repeal_override_a_stored_active_status(self):
        old, new, gone, repealer = ordinance("OLD"), ordinance("NEW"), ordinance("GONE"), ordinance("REPEALER")
        records = [old, new, gone, repealer]
        relations = [
            relation("replaces", new, old, date(2025, 1, 1)),
            relation("repeals", repealer, gone, date(2025, 2, 1)),
        ]
        replaced = effect_of(records, relations, old)
        self.assertEqual((replaced["state"], replaced["recorded_status"], replaced["recorded_status_consistent"]), ("replaced", "active", False))
        self.assertEqual(replaced["effects"][0]["other_ordinance"]["ordinance_number"], "NEW")
        self.assertEqual((replaced["effects"][0]["direction"], replaced["effects"][0]["status"]), ("incoming", "effective"))
        self.assertEqual(effect_of(records, relations, gone)["state"], "repealed")
        # The replacing and repealing instruments carry an outgoing effect but no effect on themselves.
        self.assertEqual(effect_of(records, relations, new)["state"], "no_effect")
        self.assertEqual(effect_of(records, relations, new)["effects"][0]["direction"], "outgoing")

    def test_amendment_keeps_the_base_amended_and_a_matching_recorded_status_is_consistent(self):
        base, amendment = ordinance("BASE", status="amended"), ordinance("AMEND")
        effect = effect_of([base, amendment], [relation("amends", amendment, base, date(2024, 1, 1))], base)
        self.assertEqual((effect["state"], effect["recorded_status_consistent"]), ("amended", True))
        stored_active = ordinance("BASE2")
        amendment2 = ordinance("AMEND2")
        self.assertFalse(effect_of([stored_active, amendment2], [relation("amends", amendment2, stored_active, date(2024, 1, 1))], stored_active)["recorded_status_consistent"])

    def test_recorded_status_without_a_relationship_is_flagged(self):
        orphan = ordinance("ORPHAN", status="repealed")
        effect = effect_of([orphan], [], orphan)
        self.assertEqual((effect["state"], effect["recorded_status_consistent"]), ("no_effect", False))

    def test_future_dated_event_is_scheduled_until_its_effective_date(self):
        base, repealer = ordinance("BASE"), ordinance("REPEALER")
        relations = [relation("repeals", repealer, base, date(2026, 9, 1))]
        before = effect_of([base, repealer], relations, base)
        self.assertEqual(before["state"], "no_effect")
        self.assertEqual((before["scheduled_incoming_count"], before["next_transition_date"]), (1, "2026-09-01"))
        self.assertEqual((before["effects"][0]["status"], before["effects"][0]["effective_date"]), ("scheduled", "2026-09-01"))
        # Effective-date transition: no write is needed for the state to change.
        on_the_day = effect_of([base, repealer], relations, base, as_of=date(2026, 9, 1))
        self.assertEqual((on_the_day["state"], on_the_day["scheduled_incoming_count"], on_the_day["effects"][0]["status"]), ("repealed", 0, "effective"))
        self.assertEqual(effect_of([base, repealer], relations, base, as_of=date(2026, 8, 31))["state"], "no_effect")

    def test_effective_date_falls_back_to_the_source_instruments_dates_like_the_resolver(self):
        base = ordinance("BASE")
        future_source = ordinance("FUT", effectivity=date(2027, 1, 1))
        dated_by_enactment = ordinance("ENACTED", enacted=date(2020, 1, 1))
        self.assertEqual(effect_of([base, future_source], [relation("replaces", future_source, base)], base)["state"], "no_effect")
        self.assertEqual(effect_of([base, dated_by_enactment], [relation("replaces", dated_by_enactment, base)], base)["state"], "replaced")
        # No date at all: treated as already effective, exactly as the resolver does.
        undated = ordinance("UNDATED")
        self.assertEqual(effect_of([base, undated], [relation("repeals", undated, base)], base)["state"], "repealed")

    def test_terminal_beats_amendment_and_references_are_ignored(self):
        base, amendment, successor, other = ordinance("BASE"), ordinance("AMEND"), ordinance("SUCC"), ordinance("OTHER")
        relations = [
            relation("amends", amendment, base, date(2022, 1, 1)),
            relation("replaces", successor, base, date(2024, 1, 1)),
            relation("references", other, base, date(2020, 1, 1)),
        ]
        effect = effect_of([base, amendment, successor, other], relations, base)
        self.assertEqual(effect["state"], "replaced")
        self.assertEqual({item["relationship_type"] for item in effect["effects"]}, {"amends", "replaces"})

    def test_conflicting_terminal_relationships_and_cycles_are_ambiguous(self):
        base, first, second = ordinance("BASE"), ordinance("FIRST"), ordinance("SECOND")
        conflict = effect_of(
            [base, first, second],
            [relation("replaces", first, base, date(2024, 1, 1)), relation("repeals", second, base, date(2024, 2, 1))],
            base,
        )
        self.assertEqual((conflict["state"], conflict["ambiguity_reason"], conflict["recorded_status_consistent"]), ("ambiguous", "conflicting_terminal_relationships", None))
        a, b = ordinance("CYCLE-A"), ordinance("CYCLE-B")
        cycle = ordinance_legal_effects(
            [a, b], [relation("amends", a, b, date(2020, 1, 1)), relation("amends", b, a, date(2021, 1, 1))], as_of=TODAY
        )
        self.assertEqual({item["state"] for item in cycle.values()}, {"ambiguous"})
        self.assertEqual({item["ambiguity_reason"] for item in cycle.values()}, {"effect_relationship_cycle"})

    def test_relationships_to_unknown_ordinances_are_ignored(self):
        base, stranger = ordinance("BASE"), ordinance("STRANGER")
        self.assertEqual(effect_of([base], [relation("repeals", stranger, base, date(2020, 1, 1))], base)["state"], "no_effect")

    def test_effect_agrees_with_the_mpa_resolver_on_the_same_records(self):
        """One rule set: an ordinance the effect marks replaced/repealed is never the resolver's current ordinance."""
        base, amendment, old, new = ordinance("BASE"), ordinance("AMEND"), ordinance("OLD"), ordinance("NEW")
        records = [base, amendment, old, new]
        relations = [relation("amends", amendment, base, date(2022, 1, 1)), relation("replaces", new, old, date(2023, 1, 1))]
        effects = ordinance_legal_effects(records, relations, as_of=TODAY)
        resolution = resolve_legal_state(records, relations, as_of=TODAY)
        current = {str(item) for item in resolution["candidate_ordinance_ids"]}
        for key, effect in effects.items():
            if effect["state"] in ("replaced", "repealed"):
                self.assertNotIn(key, current)
        self.assertEqual(effects[str(base["ordinance_id"])]["state"], "amended")


class LegalEffectMpaScopeTests(SimpleTestCase):
    """The effect is a fact about relationships; ``mpa_scope`` says where it is effective (both ordinances linked to the MPA)."""

    def scoped(self, records, relations, target, links):
        return ordinance_legal_effects(records, relations, as_of=TODAY, mpa_links=links)[str(target["ordinance_id"])]

    def key(self, record):
        return str(record["ordinance_id"])

    def test_scope_is_absent_unless_links_are_supplied(self):
        old, new = ordinance("OLD"), ordinance("NEW")
        effect = effect_of([old, new], [relation("replaces", new, old, date(2025, 1, 1))], old)
        self.assertEqual((effect["state"], effect["mpa_scope"], effect["linked_mpa_count"]), ("replaced", None, None))

    def test_same_ordinance_replaced_for_one_mpa_and_current_for_another(self):
        old, new = ordinance("OLD"), ordinance("NEW")
        records, relations = [old, new], [relation("replaces", new, old, date(2025, 1, 1))]
        everywhere = self.scoped(records, relations, old, {self.key(old): {"m1"}, self.key(new): {"m1"}})
        some = self.scoped(records, relations, old, {self.key(old): {"m1", "m2"}, self.key(new): {"m1"}})
        none = self.scoped(records, relations, old, {self.key(old): {"m2"}, self.key(new): {"m1"}})
        unlinked = self.scoped(records, relations, old, {self.key(new): {"m1"}})
        self.assertEqual([item["state"] for item in (everywhere, some, none, unlinked)], ["replaced"] * 4)
        self.assertEqual(
            [item["mpa_scope"] for item in (everywhere, some, none, unlinked)],
            ["all_linked_mpas", "some_linked_mpas", "no_linked_mpa", "unlinked"],
        )
        self.assertEqual(some["linked_mpa_count"], 2)

    def test_amendment_scope_unions_the_amending_ordinances_and_untouched_states_have_no_scope(self):
        base, first, second, other = ordinance("BASE"), ordinance("A1"), ordinance("A2"), ordinance("PLAIN")
        relations = [relation("amends", first, base, date(2020, 1, 1)), relation("amends", second, base, date(2021, 1, 1))]
        links = {self.key(base): {"m1", "m2"}, self.key(first): {"m1"}, self.key(second): {"m2"}, self.key(other): {"m1"}}
        self.assertEqual(self.scoped([base, first, second, other], relations, base, links)["mpa_scope"], "all_linked_mpas")
        self.assertIsNone(self.scoped([base, first, second, other], relations, other, links)["mpa_scope"])
        self.assertEqual(self.scoped([base, first, second, other], relations, other, links)["linked_mpa_count"], 1)
