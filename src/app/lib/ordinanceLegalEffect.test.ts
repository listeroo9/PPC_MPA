import assert from "node:assert/strict";
import test from "node:test";

import { mapOrdinanceDetail, mapOrdinanceSummary, type MpaLegalStanding, type OrdinanceLegalEffect } from "../api/ordinances.ts";
import {
  LEGAL_EFFECT_LABEL,
  legalEffectCounts,
  legalEffectBadgeText,
  legalEffectLines,
  legalEffectMpaNote,
  legalEffectTone,
  mpaStandingSummary,
  outgoingEffectLines,
  recordedStatusNotice,
  scheduledEffectLines,
} from "./ordinanceLegalEffect.ts";

const effect = (overrides: Partial<OrdinanceLegalEffect> = {}): OrdinanceLegalEffect => ({
  state: "no_effect", asOf: "2026-06-01", ambiguityReason: null, scheduledIncomingCount: 0, nextTransitionDate: null,
  recordedStatus: "active", recordedStatusConsistent: true, mpaScope: null, linkedMpaCount: null, effects: [], ...overrides,
});
const item = (type: "amends" | "replaces" | "repeals", direction: "incoming" | "outgoing", status: "effective" | "scheduled", date: string | null, number = "ORD-2") => ({
  relationshipId: "r", type, direction, status, effectiveDate: date, otherOrdinance: { id: "o", number, title: `Title ${number}` },
});

test("no legal event is described as an absence of records, never as the ordinance being in force", () => {
  const [line] = legalEffectLines(effect());
  assert.match(line, /No effective amendment, replacement or repeal is recorded/);
  assert.match(line, /does not by itself confirm that the ordinance is in force/);
  assert.equal(LEGAL_EFFECT_LABEL.no_effect, "No legal event recorded");
});

test("effective events, scheduled events and outgoing effects are described separately", () => {
  const value = effect({
    state: "replaced",
    scheduledIncomingCount: 1,
    nextTransitionDate: "2027-01-01",
    effects: [
      item("replaces", "incoming", "effective", "2025-01-01", "ORD-9"),
      item("repeals", "incoming", "scheduled", "2027-01-01", "ORD-10"),
      item("amends", "outgoing", "effective", null, "ORD-3"),
      item("repeals", "outgoing", "scheduled", "2028-02-02", "ORD-4"),
    ],
  });
  assert.deepEqual(legalEffectLines(value), ["Replaced by Ordinance ORD-9 (effective 2025-01-01)."]);
  assert.deepEqual(scheduledEffectLines(value), ["Scheduled repeal by Ordinance ORD-10, taking effect 2027-01-01."]);
  assert.deepEqual(outgoingEffectLines(value), [
    "Amends Ordinance ORD-3 (no effective date recorded; treated as already effective).",
    "Repeals Ordinance ORD-4 (effective 2028-02-02), not yet in effect.",
  ]);
});

test("ambiguous outcomes explain themselves and have no recorded-status verdict", () => {
  const conflict = effect({ state: "ambiguous", ambiguityReason: "conflicting_terminal_relationships", recordedStatusConsistent: null });
  assert.match(legalEffectLines(conflict)[0], /More than one effective replacement or repeal/);
  assert.match(legalEffectLines(effect({ state: "ambiguous", ambiguityReason: "effect_relationship_cycle" }))[0], /form a cycle/);
  assert.match(legalEffectLines(effect({ state: "ambiguous", ambiguityReason: "something_new" }))[0], /do not give a single outcome/);
  assert.equal(recordedStatusNotice(conflict, "active"), null);
});

test("the recorded status is flagged only when it disagrees, and is described as kept for audit", () => {
  const mismatch = effect({ state: "repealed", recordedStatusConsistent: false });
  assert.match(recordedStatusNotice(mismatch, "active") ?? "", /recorded status "active" does not match .*repealed/);
  assert.match(recordedStatusNotice(mismatch, "active") ?? "", /kept unchanged for audit/);
  assert.equal(recordedStatusNotice(effect(), "active"), null);
  assert.equal(recordedStatusNotice(undefined, "active"), null);
});

test("MPA standing reads differently for the same ordinance in different MPAs", () => {
  const base: MpaLegalStanding = {
    mpaId: "m1", mpaName: "One", relationshipScope: "primary", isPrimary: true, state: "amended", isCurrentOrdinance: true,
    currentOrdinance: { id: "a", number: "ORD-A", title: "A" }, ambiguityReason: null, scheduledCount: 0,
  };
  assert.equal(mpaStandingSummary(base), "This is the current ordinance for this MPA, as amended.");
  assert.equal(mpaStandingSummary({ ...base, state: "current" }), "This is the current ordinance for this MPA.");
  assert.equal(mpaStandingSummary({ ...base, isCurrentOrdinance: false, currentOrdinance: { id: "z", number: "ORD-Z", title: "Z" } }), "Ordinance ORD-Z is the current ordinance for this MPA.");
  assert.equal(mpaStandingSummary({ ...base, isCurrentOrdinance: false, currentOrdinance: null, state: "repealed" }), "Repealed; no successor identified for this MPA.");
  assert.equal(mpaStandingSummary({ ...base, state: "ambiguous", scheduledCount: 2 }), "The legal state for this MPA is ambiguous. 2 scheduled changes not yet in effect.");
});

test("counts are derived from the effect, count scheduled and mismatches separately, and tolerate a missing effect", () => {
  const counts = legalEffectCounts([
    { legalEffect: effect({ state: "amended", recordedStatusConsistent: false }) },
    { legalEffect: effect({ state: "replaced", recordedStatusConsistent: false, scheduledIncomingCount: 0 }) },
    { legalEffect: effect({ state: "no_effect", scheduledIncomingCount: 1 }) },
    { legalEffect: effect({ state: "ambiguous", recordedStatusConsistent: null }) },
    { legalEffect: effect({ state: "repealed" }) },
    {},
  ]);
  assert.deepEqual(counts, { amended: 1, replaced: 1, repealed: 1, ambiguous: 1, noEffect: 1, scheduled: 1, recordedMismatch: 2, unknown: 1 });
  assert.equal(legalEffectTone("repealed"), "danger");
  assert.equal(legalEffectTone("no_effect"), "neutral");
});

test("API mapping keeps the recorded status unchanged and the effect additive; older responses without it still map", () => {
  const dto = {
    ordinance_id: "o1", ordinance_number: "ORD-1", title: "T", issuing_body: "Council", legal_status: "active" as const,
    lifecycle_status: "active" as const, date_enacted: null, effectivity_date: null,
  };
  const older = mapOrdinanceSummary(dto);
  assert.equal(older.legalStatus, "active");
  assert.equal(older.legalEffect, undefined);
  const withEffect = mapOrdinanceSummary({
    ...dto,
    legal_effect: {
      state: "replaced", as_of: "2026-06-01", ambiguity_reason: null, scheduled_incoming_count: 1, next_transition_date: "2027-01-01",
      recorded_status: "active", recorded_status_consistent: false,
    },
  });
  assert.equal(withEffect.legalStatus, "active", "the recorded status is never replaced by the derived effect");
  assert.deepEqual([withEffect.legalEffect?.state, withEffect.legalEffect?.recordedStatusConsistent, withEffect.legalEffect?.nextTransitionDate], ["replaced", false, "2027-01-01"]);
  assert.throws(() => mapOrdinanceSummary({ ...dto, legal_effect: { state: "bogus" } as never }), /invalid ordinance/);

  const detail = mapOrdinanceDetail({
    ...dto, summary: null, retired_at: null, retirement_reason: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    linked_mpas: [], relationship_summary: { incoming: 0, outgoing: 0 }, legal_resolution: {},
  });
  assert.deepEqual(detail.mpaLegalStanding, []);
  const standing = mapOrdinanceDetail({
    ...dto, summary: null, retired_at: null, retirement_reason: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    linked_mpas: [], relationship_summary: { incoming: 0, outgoing: 0 }, legal_resolution: {},
    mpa_legal_standing: [{
      mpa_id: "m1", mpa_name: "One", relationship_scope: "primary", is_primary: true, state: "amended", is_current_ordinance: false,
      current_ordinance: { ordinance_id: "o2", ordinance_number: "ORD-2", title: "Two" }, ambiguity_reason: null, scheduled_count: 0,
    }],
  });
  assert.equal(standing.mpaLegalStanding[0].currentOrdinance?.number, "ORD-2");
});

test("a relationship effect is qualified by where it applies, so it is never read as a universal status", () => {
  const text = (state: OrdinanceLegalEffect["state"], mpaScope: OrdinanceLegalEffect["mpaScope"]) => legalEffectBadgeText(effect({ state, mpaScope }));
  assert.equal(text("replaced", "all_linked_mpas"), "Relationship effect: Replaced");
  assert.equal(text("replaced", null), "Relationship effect: Replaced");
  assert.equal(text("replaced", "some_linked_mpas"), "Relationship effect: Replaced in some of its MPAs");
  assert.equal(text("amended", "no_linked_mpa"), "Relationship effect: Amended but not through its linked MPAs");
  assert.equal(text("repealed", "unlinked"), "Relationship effect: Repealed (no MPA linked)");
  assert.equal(text("no_effect", "some_linked_mpas"), "Relationship effect: No legal event recorded");
  assert.equal(text("ambiguous", null), "Relationship effect: Ambiguous");
  assert.match(legalEffectMpaNote(effect({ state: "replaced" })) ?? "", /Whether it applies in a given MPA depends on which of those ordinances are linked to that MPA/);
  assert.equal(legalEffectMpaNote(effect({ state: "no_effect" })), null);
  assert.equal(legalEffectMpaNote(effect({ state: "ambiguous" })), null);
});

test("the API mapping carries the scope and tolerates its absence", () => {
  const base = {
    ordinance_id: "o1", ordinance_number: "ORD-1", title: "T", issuing_body: "Council", legal_status: "active" as const,
    lifecycle_status: "active" as const, date_enacted: null, effectivity_date: null,
  };
  const dto = { state: "replaced" as const, as_of: "2026-06-01", ambiguity_reason: null, scheduled_incoming_count: 0, next_transition_date: null, recorded_status: "active", recorded_status_consistent: false };
  const withScope = mapOrdinanceSummary({ ...base, legal_effect: { ...dto, mpa_scope: "some_linked_mpas", linked_mpa_count: 2 } });
  assert.deepEqual([withScope.legalEffect?.mpaScope, withScope.legalEffect?.linkedMpaCount], ["some_linked_mpas", 2]);
  assert.equal(mapOrdinanceSummary({ ...base, legal_effect: dto }).legalEffect?.mpaScope, null);
  assert.throws(() => mapOrdinanceSummary({ ...base, legal_effect: { ...dto, mpa_scope: "everywhere" as never } }), /invalid ordinance/);
});
