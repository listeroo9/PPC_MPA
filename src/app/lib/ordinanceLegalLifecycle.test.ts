import assert from "node:assert/strict";
import test from "node:test";

import type { MpaLegalStanding, OrdinanceLegalEffect } from "../api/ordinances.ts";
import {
  citationProblem,
  effectiveDateProblem,
  expectedLegalOutcome,
  isLegalLifecycleAction,
  isMeaningfulCitation,
  legalProposalBanner,
  legalProposalTitle,
  legalScopeAssociations,
  legalScopeProblem,
  reviewLegalLayer,
} from "./ordinanceLegalLifecycle.ts";

const standing = (overrides: Partial<MpaLegalStanding> = {}): MpaLegalStanding => ({
  mpaId: "m1", mpaName: "MPA One", relationshipScope: "primary", isPrimary: true, state: "current", isCurrentOrdinance: true,
  currentOrdinance: { id: "t", number: "ORD-T", title: "Target" }, ambiguityReason: null, scheduledCount: 0, ...overrides,
});
const effect = (overrides: Partial<OrdinanceLegalEffect> = {}): OrdinanceLegalEffect => ({
  state: "no_effect", asOf: "2026-06-01", ambiguityReason: null, scheduledIncomingCount: 0, nextTransitionDate: null,
  recordedStatus: "active", recordedStatusConsistent: true, mpaScope: null, linkedMpaCount: null, effects: [], ...overrides,
});

test("the citation rule mirrors the backend: a meaningful written reference, never a placeholder", () => {
  for (const good of ["Ord. 12-2023", "RA 1234", "  Ordinance No. 101, Series of 2023, Section 4  "]) assert.equal(isMeaningfulCitation(good), true, good);
  for (const bad of [null, undefined, "", "   ", "N/A", "12345", "??? ---", "abc"]) assert.equal(isMeaningfulCitation(bad), false, String(bad));
  assert.match(citationProblem("N/A") ?? "", /written legal citation/);
  assert.equal(citationProblem("Ord. 12-2023"), null);
});

test("an effective date is required, must be valid, and may be in the future but not before the target's own date", () => {
  assert.match(effectiveDateProblem("") ?? "", /required/);
  assert.match(effectiveDateProblem(null) ?? "", /required/);
  assert.match(effectiveDateProblem("31/12/2024") ?? "", /valid date/);
  assert.match(effectiveDateProblem("2024-13-45") ?? "", /valid date/);
  assert.match(effectiveDateProblem("2019-12-31", "2020-02-01") ?? "", /earlier than the target/);
  assert.equal(effectiveDateProblem("2020-02-01", "2020-02-01"), null);
  assert.equal(effectiveDateProblem("2099-01-01", "2020-02-01"), null);
  assert.equal(effectiveDateProblem("2024-05-01"), null);
});

test("titles and banner name the target and the new instrument and say nothing is official until approved", () => {
  assert.equal(legalProposalTitle("replace"), "Propose ordinance replacement");
  const banner = legalProposalBanner("repeal", { number: "ORD-100", title: "Sanctuary Act" });
  assert.match(banner, /proposing the repeal of Ordinance ORD-100 — Sanctuary Act/);
  assert.match(banner, /NEW legal instrument that repeals it/);
  assert.match(banner, /pending proposal only/);
  assert.equal(isLegalLifecycleAction("amend"), true);
  assert.equal(isLegalLifecycleAction("update"), false);
});

const snapshot = { target: { ordinance: { ordinance_number: "ORD-T", title: "Target", issuing_body: "Council", legal_status: "active", lifecycle_status: "active", date_enacted: "2020-01-01" } } };
const payload = {
  metadata: { ordinance_number: "ORD-N", title: "New", issuing_body: "Council", source_reference: " Ord. 12-2024 " },
  effective_date: "2099-03-01", relationship_note: "Note",
  mpa_associations: [{ mpa_id: "m1", relationship_scope: "applicable", is_primary: false }],
  rules: [{ rule_label: "No anchoring", rule_type: "prohibited", description: "Not allowed" }],
  confirm_distinct_instrument: true,
};

test("the review model separates the target, the new instrument, the unverified citation and the date", () => {
  const review = reviewLegalLayer("replace", snapshot, payload, (id) => (id === "m1" ? "MPA One" : undefined));
  assert.equal(review.noun, "replacement");
  assert.equal(review.citation, "Ord. 12-2024");
  assert.equal(review.effectiveDate, "2099-03-01");
  assert.equal(review.confirmDistinct, true);
  assert.deepEqual(review.target.map((row) => row.label), ["Ordinance number", "Title", "Issuing body", "Date enacted", "Recorded legal status", "Administrative lifecycle"]);
  assert.deepEqual(review.associations, [{ id: "m1", label: "MPA One (applicable)" }]);
  assert.equal(review.rules[0].label, "No anchoring");
  const empty = reviewLegalLayer("amend", null, {});
  assert.equal(empty.citation, null);
  assert.equal(empty.effectiveDate, null);
});

test("expected result: amendment keeps the target current, replacement hands over, repeal leaves none; scheduled means no change today", () => {
  const base = { today: "2026-06-01", targetNumber: "ORD-T", newNumber: "ORD-N", newMpaIds: ["m1"], standing: [standing()] };
  const amend = expectedLegalOutcome({ ...base, action: "amend", effectiveDate: "2025-01-01" });
  assert.equal(amend.summary, "Ordinance ORD-T would be amended by Ordinance ORD-N effective 2025-01-01.");
  assert.match(amend.perMpa[0].expected, /stays the current ordinance, as amended by Ordinance ORD-N/);
  const replace = expectedLegalOutcome({ ...base, action: "replace", effectiveDate: "2025-01-01" });
  assert.match(replace.perMpa[0].expected, /Ordinance ORD-N becomes the current ordinance/);
  const repeal = expectedLegalOutcome({ ...base, action: "repeal", effectiveDate: "2025-01-01" });
  assert.match(repeal.perMpa[0].expected, /no current ordinance/);
  const scheduled = expectedLegalOutcome({ ...base, action: "repeal", effectiveDate: "2099-01-01" });
  assert.equal(scheduled.scheduled, true);
  assert.match(scheduled.summary, /from 2099-01-01 \(scheduled, not yet in effect\)/);
  assert.match(scheduled.perMpa[0].expected, /^No change today\. From 2099-01-01:/);
});

test("expected result is MPA-specific: an MPA the new instrument is not linked to is unchanged, and the warnings say why", () => {
  const outcome = expectedLegalOutcome({
    action: "replace", effectiveDate: "2025-01-01", today: "2026-06-01", targetNumber: "ORD-T", newNumber: "ORD-N",
    newMpaIds: ["m1"], standing: [standing(), standing({ mpaId: "m2", mpaName: "MPA Two" })],
  });
  assert.deepEqual(outcome.perMpa.map((row) => row.applies), [true, false]);
  assert.match(outcome.perMpa[1].expected, /^No change: the new instrument is not linked to this MPA/);
  const none = expectedLegalOutcome({ action: "amend", effectiveDate: "2025-01-01", today: "2026-06-01", targetNumber: "T", newNumber: "N", newMpaIds: ["zzz"], standing: [standing()] });
  assert.ok(none.warnings.some((warning) => /linked to none of this ordinance's MPAs/.test(warning)));
  const unlinked = expectedLegalOutcome({ action: "amend", effectiveDate: "2025-01-01", today: "2026-06-01", targetNumber: "T", newNumber: "N", newMpaIds: [], standing: [] });
  assert.ok(unlinked.warnings.some((warning) => /no linked MPA/.test(warning)));
  // When the target is not the MPA's current ordinance, a replacement or repeal does not change the current ordinance.
  const notCurrent = expectedLegalOutcome({
    action: "repeal", effectiveDate: "2025-01-01", today: "2026-06-01", targetNumber: "ORD-T", newNumber: "ORD-N", newMpaIds: ["m1"],
    standing: [standing({ isCurrentOrdinance: false, currentOrdinance: { id: "x", number: "ORD-X", title: "X" } })],
  });
  assert.match(notCurrent.perMpa[0].expected, /not the current ordinance in this MPA/);
});

test("existing terminal events, scheduled events and ambiguity are surfaced as warnings", () => {
  const outcome = expectedLegalOutcome({
    action: "repeal", effectiveDate: "2025-01-01", today: "2026-06-01", targetNumber: "ORD-T", newNumber: "ORD-N", newMpaIds: ["m1"],
    standing: [standing({ state: "ambiguous" })],
    legalEffect: effect({ state: "replaced", scheduledIncomingCount: 2, nextTransitionDate: "2027-01-01" }),
  });
  assert.ok(outcome.warnings.some((warning) => /already replaced by recorded relationships/.test(warning)));
  assert.ok(outcome.warnings.some((warning) => /2 scheduled legal events \(next 2027-01-01\)/.test(warning)));
  assert.ok(outcome.warnings.some((warning) => /ambiguous legal state/.test(warning)));
  const ambiguous = expectedLegalOutcome({
    action: "amend", effectiveDate: "2025-01-01", today: "2026-06-01", targetNumber: "T", newNumber: "N", newMpaIds: ["m1"],
    standing: [standing()], legalEffect: effect({ state: "ambiguous" }),
  });
  assert.ok(ambiguous.warnings.some((warning) => /already ambiguous/.test(warning)));
});

const links = [
  { id: "m1", name: "MPA One", relationshipScope: "primary", isPrimary: true },
  { id: "m2", name: "MPA Two", relationshipScope: "applicable", isPrimary: false },
];

test("the affected-MPA scope is exactly the ticked links, each keeping its own scope and primary flag", () => {
  assert.deepEqual(legalScopeAssociations(links, ["m1", "m2"]), [
    { mpaId: "m1", relationshipScope: "primary", isPrimary: true },
    { mpaId: "m2", relationshipScope: "applicable", isPrimary: false },
  ]);
  assert.deepEqual(legalScopeAssociations(links, ["m2"]), [{ mpaId: "m2", relationshipScope: "applicable", isPrimary: false }]);
  // An id that is not one of the target's links is never sent.
  assert.deepEqual(legalScopeAssociations(links, ["m9"]), []);
  assert.deepEqual(legalScopeAssociations([], ["m1"]), []);
});

test("at least one affected MPA is required when the target has MPA links, and none when it has none", () => {
  assert.match(legalScopeProblem(links, []) ?? "", /Choose at least one affected MPA/);
  assert.match(legalScopeProblem(links, ["m9"]) ?? "", /Choose at least one affected MPA/);
  assert.equal(legalScopeProblem(links, ["m2"]), null);
  assert.equal(legalScopeProblem([], []), null);
});

test("the expected result names the affected MPAs and those that keep their standing", () => {
  const outcome = expectedLegalOutcome({
    action: "replace", effectiveDate: "2025-01-01", today: "2026-06-01", targetNumber: "T", newNumber: "N",
    newMpaIds: ["m1"], standing: [standing({ mpaId: "m1", mpaName: "MPA One" }), standing({ mpaId: "m2", mpaName: "MPA Two" })],
  });
  assert.deepEqual([outcome.affectedMpas, outcome.unaffectedMpas], [["MPA One"], ["MPA Two"]]);
});
