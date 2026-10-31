import assert from "node:assert/strict";
import test from "node:test";
import type { MPA, MpaSpatialComponent, Ordinance, OrdinanceRelationship } from "../data/mockData.ts";
import { resolveCurrentOrdinanceForMpa } from "./ordinanceRelationships.ts";
import { reactivateOrdinanceRecord, retireOrdinanceRecord } from "./ordinanceLifecycle.ts";
import {
  currentRuleOrdinances,
  getOrdinanceRuleScope,
  getPersistedRuleScopeOptions,
  ruleScopeDisplayLabel,
  scopedRulesForDisplay,
  validateOrdinanceRuleScope,
} from "./ordinanceRuleScope.ts";

const geometry = {
  type: "MultiPolygon" as const,
  polygons: [{ exterior: [[0, 0], [1, 0], [1, 1], [0, 0]] as [number, number][] }],
};

function component(id: string, name: string, changes: Partial<MpaSpatialComponent> = {}): MpaSpatialComponent {
  return { id, mpaId: "mpa-1", name, displayOrder: 0, geometry, ...changes };
}

function makeMpa(spatialComponents: MpaSpatialComponent[] = []): MPA {
  return {
    id: "mpa-1",
    name: "Test MPA",
    type: "core",
    ordinanceNumber: "",
    dateEstablished: "2020-01-01",
    area: 10,
    coordinates: [],
    barangay: "Test",
    status: "active",
    ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
    spatialComponents,
  };
}

function ordinance(id: string, number: string, changes: Partial<Ordinance> = {}): Ordinance {
  return {
    id,
    number,
    title: `Ordinance ${number}`,
    dateEnacted: "2020-01-01",
    mpaId: "mpa-1",
    summary: "",
    isActive: true,
    isAmended: false,
    isRepealed: false,
    isReplaced: false,
    ...changes,
  };
}

test("legacy rule scope defaults to MPA-wide without modifying the stored rule", () => {
  const legacyRule = { id: "legacy", name: "Fishing", description: "" };
  const before = structuredClone(legacyRule);

  assert.deepEqual(getOrdinanceRuleScope(legacyRule), { scopeType: "mpa" });
  assert.deepEqual(legacyRule, before);
  assert.equal(ruleScopeDisplayLabel(legacyRule, makeMpa()), "Entire MPA");
});

test("JSON persistence preserves component rule IDs and scope across all supported rule groups", () => {
  const record = ordinance("o1", "345", {
    permittedActivities: [{ id: "permitted", name: "Fishing", description: "", scopeType: "component", spatialComponentId: "reef-1" }],
    prohibitedActivities: [{ id: "prohibited", text: "Anchoring", scopeType: "component", spatialComponentId: "reef-1" }],
    restrictions: [{ id: "restriction", name: "Seasonal closure", description: "", scopeType: "component", spatialComponentId: "reef-1" }],
    penalties: [{ id: "penalty", text: "Fine", scopeType: "component", spatialComponentId: "reef-1" }],
  });
  const persisted = JSON.parse(JSON.stringify(record)) as Ordinance;

  assert.equal(persisted.permittedActivities?.[0].spatialComponentId, "reef-1");
  assert.equal(persisted.prohibitedActivities?.[0].spatialComponentId, "reef-1");
  assert.equal(persisted.restrictions?.[0].spatialComponentId, "reef-1");
  assert.equal(persisted.penalties?.[0].spatialComponentId, "reef-1");
  assert.deepEqual([
    persisted.permittedActivities?.[0].id,
    persisted.prohibitedActivities?.[0].id,
    persisted.restrictions?.[0].id,
    persisted.penalties?.[0].id,
  ], ["permitted", "prohibited", "restriction", "penalty"]);
});

test("scope choices use stable persisted component IDs and hierarchy labels", () => {
  const mpa = makeMpa([
    component("reef", "Reef", { displayOrder: 1 }),
    component("north", "North Zone", { parentComponentId: "reef", displayOrder: 2 }),
    component("old", "Old Zone", { status: "retired", displayOrder: 3 }),
  ]);
  const choices = getPersistedRuleScopeOptions(mpa);

  assert.deepEqual(choices.map(({ id, label }) => ({ id, label })), [
    { id: "reef", label: "Reef" },
    { id: "north", label: "Reef → North Zone" },
  ]);
  assert.equal(ruleScopeDisplayLabel({ id: "historical", scopeType: "component", spatialComponentId: "old" }, mpa), "Old Zone (Retired)");
});

test("reordering and renaming components do not change a rule's stored identity", () => {
  const rule = { id: "scoped", scopeType: "component" as const, spatialComponentId: "north" };
  const originalMpa = makeMpa([
    component("north", "North Zone", { displayOrder: 1 }),
    component("south", "South Zone", { displayOrder: 2 }),
  ]);
  const updatedMpa = makeMpa([
    component("south", "South Zone", { displayOrder: 1 }),
    component("north", "Northern Zone", { displayOrder: 2 }),
  ]);

  assert.equal(rule.spatialComponentId, "north");
  assert.equal(ruleScopeDisplayLabel(rule, originalMpa), "North Zone");
  assert.equal(ruleScopeDisplayLabel(rule, updatedMpa), "Northern Zone");
  assert.deepEqual(getPersistedRuleScopeOptions(updatedMpa).map(({ id }) => id), ["south", "north"]);
  assert.equal(rule.spatialComponentId, "north");
});

test("new component scopes require a selected MPA and a component belonging to that MPA", () => {
  const rule = { id: "r", scopeType: "component" as const, spatialComponentId: "component-1" };
  const mpa = makeMpa([
    component("component-1", "Reef"),
    component("child-1", "North Zone", { parentComponentId: "component-1", displayOrder: 1 }),
  ]);

  assert.match(validateOrdinanceRuleScope(rule) || "", /Select a related MPA/);
  assert.equal(validateOrdinanceRuleScope(rule, mpa), undefined);
  assert.equal(validateOrdinanceRuleScope({ ...rule, spatialComponentId: "child-1" }, mpa), undefined);
  assert.match(validateOrdinanceRuleScope({ ...rule, spatialComponentId: "other-mpa-component" }, mpa) || "", /belonging to the selected MPA/);
  assert.match(validateOrdinanceRuleScope({ id: "missing", scopeType: "component" }, mpa) || "", /Select a spatial component/);
});

test("missing component IDs remain unresolved component scope and do not display as MPA-wide", () => {
  const rule = { id: "orphan", scopeType: "component" as const, spatialComponentId: "deleted-component" };
  const mpa = makeMpa([component("present", "Present Zone")]);
  const source = ordinance("o1", "345", { permittedActivities: [{ ...rule, description: "" }] });

  assert.equal(ruleScopeDisplayLabel(rule, mpa), "Referenced spatial component unavailable");
  assert.deepEqual(scopedRulesForDisplay([source], "permittedActivities", mpa), []);
  assert.deepEqual(getOrdinanceRuleScope(rule), { scopeType: "component", spatialComponentId: "deleted-component" });
});

test("scope display includes MPA-wide and exact selected-component rules without parent inheritance", () => {
  const mpa = makeMpa([
    component("reef", "Reef"),
    component("north", "North Zone", { parentComponentId: "reef", displayOrder: 1 }),
    component("south", "South Zone", { parentComponentId: "reef", displayOrder: 2 }),
    component("retired", "Retired Zone", { status: "retired", displayOrder: 3 }),
  ]);
  const source = ordinance("o1", "345", {
    permittedActivities: [
      { id: "whole", name: "MPA activity", description: "" },
      { id: "parent-only", name: "Parent activity", description: "", scopeType: "component", spatialComponentId: "reef" },
      { id: "north-only", name: "North activity", description: "", scopeType: "component", spatialComponentId: "north" },
      { id: "south-only", name: "South activity", description: "", scopeType: "component", spatialComponentId: "south" },
      { id: "retired-only", name: "Retired activity", description: "", scopeType: "component", spatialComponentId: "retired" },
    ],
  });
  const resolution = resolveCurrentOrdinanceForMpa(mpa.id, [source], []);
  const activeSources = currentRuleOrdinances(resolution, [source]);
  const visible = scopedRulesForDisplay(activeSources, "permittedActivities", mpa, "north");
  const mpaWide = scopedRulesForDisplay(activeSources, "permittedActivities", mpa);

  assert.deepEqual(visible.map(({ rule }) => rule.id), ["whole", "north-only"]);
  assert.deepEqual(mpaWide.map(({ rule }) => rule.id), ["whole"]);
  assert.equal(visible[0].scopeLabel, "Entire MPA");
  assert.equal(visible[1].scopeLabel, "Reef → North Zone");
});

test("amendment scope data remains attributable to each legal instrument", () => {
  const base = ordinance("base", "100", {
    permittedActivities: [{ id: "base-rule", name: "Base rule", description: "" }],
  });
  const amendment = ordinance("amendment", "101", {
    permittedActivities: [{ id: "amend-rule", name: "Amendment rule", description: "", scopeType: "component", spatialComponentId: "component-1" }],
  });
  const relationship: OrdinanceRelationship = {
    id: "amends",
    sourceOrdinanceId: amendment.id,
    targetOrdinanceId: base.id,
    type: "amends",
  };
  const mpa = makeMpa([component("component-1", "North Zone")]);
  const resolution = resolveCurrentOrdinanceForMpa(mpa.id, [base, amendment], [relationship]);
  const sources = currentRuleOrdinances(resolution, [base, amendment]);
  const visible = scopedRulesForDisplay(sources, "permittedActivities", mpa, "component-1");

  assert.deepEqual(visible.map(({ ordinance: source }) => source.id), ["base", "amendment"]);
  assert.deepEqual(visible.map(({ rule }) => rule.id), ["base-rule", "amend-rule"]);
});

test("repealed, retired, and unrelated ordinances are not selected as current rule sources", () => {
  const retired = ordinance("retired", "100", { isActive: false, isRetired: true });
  retired.permittedActivities = [{
    id: "historical-rule",
    name: "Historical rule",
    description: "",
    scopeType: "component",
    spatialComponentId: "north",
  }];
  const resolution = resolveCurrentOrdinanceForMpa("mpa-1", [retired], []);
  assert.deepEqual(currentRuleOrdinances(resolution, [retired]), []);
  const reactivated = reactivateOrdinanceRecord(retireOrdinanceRecord(retired, "test", "2026-01-01"));
  const reactivatedResolution = resolveCurrentOrdinanceForMpa("mpa-1", [reactivated], []);
  assert.equal(reactivated.id, retired.id);
  assert.equal(reactivated.permittedActivities?.[0].spatialComponentId, "north");
  assert.deepEqual(currentRuleOrdinances(reactivatedResolution, [reactivated]).map(({ id }) => id), ["retired"]);

  const unrelated = ordinance("unrelated", "200", { mpaId: "other-mpa" });
  const active = ordinance("active", "101");
  const activeResolution = resolveCurrentOrdinanceForMpa("mpa-1", [active], []);
  assert.deepEqual(currentRuleOrdinances(activeResolution, [active, unrelated]).map(({ id }) => id), ["active"]);
});

test("replacement selects only the successor rules and repeal without successor exposes no current rules", () => {
  const predecessor = ordinance("old", "100", {
    isActive: false,
    isRepealed: true,
    isReplaced: true,
    permittedActivities: [{ id: "old-rule", name: "Old rule", description: "" }],
  });
  const successor = ordinance("new", "101", {
    permittedActivities: [{ id: "new-rule", name: "New rule", description: "", scopeType: "component", spatialComponentId: "north" }],
  });
  const replacement: OrdinanceRelationship = {
    id: "replaces",
    sourceOrdinanceId: successor.id,
    targetOrdinanceId: predecessor.id,
    type: "replaces",
  };
  const replacedResolution = resolveCurrentOrdinanceForMpa("mpa-1", [predecessor, successor], [replacement]);
  assert.deepEqual(currentRuleOrdinances(replacedResolution, [predecessor, successor]).map(({ id }) => id), ["new"]);
  const successorMpa = makeMpa([component("north", "North Zone")]);
  assert.deepEqual(scopedRulesForDisplay([successor], "permittedActivities", successorMpa, "north").map(({ rule }) => rule.id), ["new-rule"]);

  const repealedBase = ordinance("repealed-base", "99");
  const repealer = ordinance("repealer", "102");
  const repeal: OrdinanceRelationship = {
    id: "repeals",
    sourceOrdinanceId: repealer.id,
    targetOrdinanceId: repealedBase.id,
    type: "repeals",
  };
  const repealResolution = resolveCurrentOrdinanceForMpa("mpa-1", [repealedBase, repealer], [repeal]);
  assert.deepEqual(currentRuleOrdinances(repealResolution, [repealedBase, repealer]), []);
});
