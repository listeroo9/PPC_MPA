import assert from "node:assert/strict";
import test from "node:test";

import type { OrdinanceRule } from "../api/ordinances.ts";
import { recordRuleScopeLabel, summarizeRecordRules } from "./recordOrdinanceRules.ts";

const rule = (overrides: Partial<OrdinanceRule> & Pick<OrdinanceRule, "id" | "type">): OrdinanceRule => ({
  label: null,
  description: "Recorded description.",
  scopeType: "entire_mpa",
  scope: null,
  spatialComponentId: null,
  component: null,
  iconKey: null,
  penaltyAmount: null,
  penaltyCurrency: null,
  sectionReference: null,
  ...overrides,
});
const componentRule = (id: string, type: OrdinanceRule["type"], componentId: string, name: string, status = "active") =>
  rule({ id, type, scopeType: "component", spatialComponentId: componentId, component: { id: componentId, name, status } });

const THIS_MPA = [
  { id: "comp-core", name: "Core Zone", componentType: "core", status: "active" },
  { id: "comp-old", name: "Old Buffer", componentType: "buffer", status: "retired" },
];

test("each rule keeps its recorded label, type, section reference and penalty exactly as recorded", () => {
  const summary = summarizeRecordRules([
    rule({ id: "r1", type: "permitted", label: "Snorkeling", description: "Allowed in daylight.", iconKey: " no_fishing.png ", sectionReference: { id: "s1", label: "Section 4(a)" } }),
    rule({ id: "r2", type: "penalty", label: "First offense", description: "Fine and confiscation.", penaltyAmount: "2500.00", penaltyCurrency: "PHP" }),
    rule({ id: "r3", type: "penalty", label: null, description: "Imprisonment of up to six months." }),
  ], THIS_MPA);
  assert.deepEqual(summary.bySection.permitted[0], {
    id: "r1", section: "permitted", type: "permitted", typeLabel: "Permitted", label: "Snorkeling", description: "Allowed in daylight.",
    sectionReference: "Section 4(a)", scope: { kind: "entire-mpa", text: null }, penalty: null, iconKey: "no_fishing.png",
  });
  assert.equal(summary.bySection.penalties[0].iconKey, null, "no icon recorded, none shown");
  assert.deepEqual(summary.bySection.penalties[0].penalty, { amount: "2500.00", currency: "PHP" }, "amount and currency as recorded");
  assert.equal(summary.bySection.penalties[1].label, null, "a missing label is not invented");
  assert.equal(summary.bySection.penalties[1].penalty, null, "no amount recorded, none shown");
});

test("rules are grouped like the record sections: E permitted, F prohibited, H penalties, G every other rule type", () => {
  const types = ["permitted", "prohibited", "conditional", "exception", "penalty", "management", "governance", "other"] as const;
  const summary = summarizeRecordRules(types.map((type, index) => rule({ id: `r${index}`, type })), THIS_MPA);
  assert.deepEqual(summary.bySection.permitted.map((item) => item.type), ["permitted"]);
  assert.deepEqual(summary.bySection.prohibited.map((item) => item.type), ["prohibited"]);
  assert.deepEqual(summary.bySection.penalties.map((item) => item.type), ["penalty"]);
  assert.deepEqual(summary.bySection.restrictions.map((item) => item.typeLabel), ["Condition / restriction", "Exception", "Management rule", "Governance rule", "Other rule"]);
});

test("applicability: Entire-MPA rules and this MPA's component rules are listed; another MPA's component rules are counted, not listed", () => {
  const summary = summarizeRecordRules([
    rule({ id: "wide", type: "prohibited", scope: "All waters of the sanctuary" }),
    componentRule("core", "prohibited", "comp-core", "Core Zone"),
    componentRule("retired", "conditional", "comp-old", "Old Buffer", "retired"),
    componentRule("elsewhere", "prohibited", "comp-other-mpa", "Another MPA's Zone"),
  ], THIS_MPA);
  assert.deepEqual(summary.bySection.prohibited.map((item) => item.id), ["wide", "core"]);
  assert.equal(summary.otherMpaRuleCount, 1);
  assert.equal(recordRuleScopeLabel(summary.bySection.prohibited[0].scope), "Entire MPA (All waters of the sanctuary)");
  assert.equal(recordRuleScopeLabel(summary.bySection.prohibited[1].scope), "Component: Core Zone");
  assert.equal(recordRuleScopeLabel(summary.bySection.restrictions[0].scope), "Component: Old Buffer (retired)");
});

test("without this MPA's component list, component rules are shown as undetermined, never hidden or claimed", () => {
  const summary = summarizeRecordRules([componentRule("c", "prohibited", "comp-x", "Zone X"), rule({ id: "w", type: "prohibited" })], undefined);
  assert.equal(summary.otherMpaRuleCount, 0);
  assert.deepEqual(summary.bySection.prohibited.map((item) => item.id), ["c", "w"]);
  assert.equal(recordRuleScopeLabel(summary.bySection.prohibited[0].scope), "Component: Zone X (MPA not confirmed)");
});
