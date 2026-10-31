import assert from "node:assert/strict";
import test from "node:test";
import type { MPA, Ordinance } from "../data/mockData.ts";
import {
  clearOrdinanceProjection,
  syncOrdinanceForMpa,
  updateOrdinanceProjection,
} from "./ordinanceMpaSync.ts";

function makeMpa(id: string, ordinanceId?: string, ordinanceNumber = "ORD-1"): MPA {
  return {
    id,
    name: `MPA ${id}`,
    type: "core",
    ordinanceNumber,
    dateEstablished: "2020-01-01",
    area: 10,
    coordinates: [],
    barangay: "Barangay A",
    status: "active",
    ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
    ordinanceDetails: {
      ordinanceId,
      ordinanceNumber,
      title: "Snapshot title",
      legalStatus: "active",
      permittedActivities: [{ id: "permit-1", name: "Fishing", description: "Allowed" }],
      prohibitedActivities: [],
      restrictions: [],
      penalties: [],
    },
  };
}

function makeOrdinance(id: string, mpaId: string, number: string, title = `Title ${id}`): Ordinance {
  return {
    id,
    mpaId,
    number,
    title,
    dateEnacted: "2020-01-01",
    summary: `Summary ${id}`,
    isActive: true,
    isAmended: false,
    isRepealed: false,
    isReplaced: false,
    permittedActivities: [{ id: `${id}-rule`, name: `Rule ${id}`, description: `Description ${id}` }],
    prohibitedActivities: [],
    restrictions: [],
    penalties: [],
  };
}

test("publishing an MPA snapshot updates only its designated ordinance", () => {
  const mpa = makeMpa("X", "B", "ORD-B");
  const ordinanceA = makeOrdinance("A", "X", "ORD-A");
  const ordinanceB = makeOrdinance("B", "X", "ORD-B");
  const result = syncOrdinanceForMpa(mpa, [ordinanceA, ordinanceB]);

  assert.deepEqual(result.ordinances[0], ordinanceA);
  assert.equal(result.ordinances[1].id, "B");
  assert.equal(result.ordinances[1].title, "Snapshot title");
  assert.deepEqual(result.ordinances[1].permittedActivities?.map((rule) => rule.name), ["Fishing"]);
  assert.deepEqual(result.ordinances.map((ordinance) => ordinance.id), ["A", "B"]);
  assert.equal(new Set(result.ordinances.map((ordinance) => ordinance.id)).size, 2);
});

test("ordinance rule scope survives both directions of the MPA snapshot projection", () => {
  const mpa = makeMpa("X", "B", "ORD-B");
  const scopedRule = {
    id: "permit-component",
    name: "Fishing",
    description: "Allowed in the north zone",
    iconKey: "bundled:fishing",
    scopeType: "component" as const,
    spatialComponentId: "component-north",
  };
  const scopedRules = {
    permittedActivities: [scopedRule],
    prohibitedActivities: [{ ...scopedRule, id: "prohibited-component", name: undefined, text: "Anchoring prohibited", iconKey: "bundled:no-anchoring", icon: "bundled:no-anchoring" }],
    restrictions: [{ ...scopedRule, id: "restriction-component", name: "Seasonal limit" }],
    penalties: [{ ...scopedRule, id: "penalty-component", name: undefined, offense: "Unauthorized anchoring" }],
  };
  Object.assign(mpa.ordinanceDetails!, scopedRules);
  const ordinanceA = makeOrdinance("A", "X", "ORD-A");
  const ordinanceB = makeOrdinance("B", "X", "ORD-B");

  const published = syncOrdinanceForMpa(mpa, [ordinanceA, ordinanceB]);
  assert.deepEqual(published.ordinances[1].permittedActivities?.[0], {
    ...scopedRule,
    text: "Fishing: Allowed in the north zone",
  });
  assert.equal(published.ordinances[1].prohibitedActivities?.[0].id, "prohibited-component");
  assert.equal(published.ordinances[1].prohibitedActivities?.[0].scopeType, "component");
  assert.equal(published.ordinances[1].prohibitedActivities?.[0].spatialComponentId, "component-north");
  assert.equal(published.ordinances[1].prohibitedActivities?.[0].iconKey, "bundled:no-anchoring");
  assert.equal(published.ordinances[1].restrictions?.[0].id, "restriction-component");
  assert.equal(published.ordinances[1].restrictions?.[0].spatialComponentId, "component-north");
  assert.equal(published.ordinances[1].restrictions?.[0].description, scopedRule.description);
  assert.equal(published.ordinances[1].penalties?.[0].id, "penalty-component");
  assert.equal(published.ordinances[1].penalties?.[0].spatialComponentId, "component-north");
  assert.equal(published.ordinances[1].penalties?.[0].description, scopedRule.description);

  const projected = updateOrdinanceProjection(
    [makeMpa("X", "B", "ORD-B")],
    [ordinanceA, published.ordinances[1]],
    published.ordinances[1],
  );
  assert.equal(projected[0].ordinanceDetails?.permittedActivities[0].scopeType, "component");
  assert.equal(projected[0].ordinanceDetails?.permittedActivities[0].spatialComponentId, "component-north");
  assert.equal(projected[0].ordinanceDetails?.permittedActivities[0].iconKey, "bundled:fishing");
  assert.equal(projected[0].ordinanceDetails?.prohibitedActivities[0].scopeType, "component");
  assert.equal(projected[0].ordinanceDetails?.prohibitedActivities[0].spatialComponentId, "component-north");
  assert.equal(projected[0].ordinanceDetails?.prohibitedActivities[0].iconKey, "bundled:no-anchoring");
  assert.equal(projected[0].ordinanceDetails?.restrictions[0].id, "restriction-component");
  assert.equal(projected[0].ordinanceDetails?.restrictions[0].spatialComponentId, "component-north");
  assert.equal(projected[0].ordinanceDetails?.restrictions[0].description, scopedRule.description);
  assert.equal(projected[0].ordinanceDetails?.penalties[0].id, "penalty-component");
  assert.equal(projected[0].ordinanceDetails?.penalties[0].spatialComponentId, "component-north");
  assert.equal(projected[0].ordinanceDetails?.penalties[0].description, scopedRule.description);
});

test("publishing a new MPA creates one ordinance and keeps its ID on republish", () => {
  const newMpa = makeMpa("new", undefined, "ORD-NEW");
  const created = syncOrdinanceForMpa(newMpa, [], true);
  assert.equal(created.ordinances.length, 1);
  assert.equal(created.mpa.ordinanceDetails?.ordinanceId, created.ordinances[0].id);

  const republished = syncOrdinanceForMpa(created.mpa, created.ordinances, false);
  assert.equal(republished.ordinances.length, 1);
  assert.equal(republished.ordinances[0].id, created.ordinances[0].id);
  assert.equal(republished.mpa.ordinanceDetails?.ordinanceId, created.ordinances[0].id);
});

test("editing B updates its designated snapshot and preserves other ordinances linked to the same MPA", () => {
  const mpa = makeMpa("X", "B", "ORD-B");
  const ordinanceA = makeOrdinance("A", "X", "ORD-A");
  const ordinanceB = makeOrdinance("B", "X", "ORD-B");
  const ordinanceC = makeOrdinance("C", "X", "ORD-C");
  const editedB = { ...ordinanceB, title: "Edited B" };
  const updated = updateOrdinanceProjection([mpa], [ordinanceA, ordinanceB, ordinanceC], editedB);

  assert.equal(updated[0].ordinanceDetails?.ordinanceId, "B");
  assert.equal(updated[0].ordinanceDetails?.title, "Edited B");
  assert.deepEqual(ordinanceA, makeOrdinance("A", "X", "ORD-A"));
  assert.deepEqual(ordinanceC, makeOrdinance("C", "X", "ORD-C"));
  assert.equal(editedB.title, "Edited B");
});

test("editing a nondesignated ordinance does not switch the MPA snapshot", () => {
  const mpa = makeMpa("X", "A", "ORD-A");
  const ordinanceA = makeOrdinance("A", "X", "ORD-A");
  const ordinanceB = makeOrdinance("B", "X", "ORD-B");
  const editedB = { ...ordinanceB, title: "Edited B" };
  const updated = updateOrdinanceProjection([mpa], [ordinanceA, ordinanceB], editedB);

  assert.equal(updated[0].ordinanceDetails?.ordinanceId, "A");
  assert.equal(updated[0].ordinanceDetails?.title, "Snapshot title");
});

test("legacy snapshots resolve only a unique exact ordinance-number match", () => {
  const ordinanceA = makeOrdinance("A", "X", "ORD-A");
  const ordinanceB = makeOrdinance("B", "X", "ORD-B");
  const unique = syncOrdinanceForMpa(makeMpa("X", undefined, "ORD-B"), [ordinanceA, ordinanceB]);
  assert.equal(unique.mpa.ordinanceDetails?.ordinanceId, "B");
  assert.equal(unique.ordinances[0], ordinanceA);
  assert.equal(unique.ordinances[1].title, "Snapshot title");

  const ambiguousA = makeOrdinance("B1", "X", "ORD-B");
  const ambiguousB = makeOrdinance("B2", "X", "ORD-B");
  const ambiguous = syncOrdinanceForMpa(makeMpa("X", undefined, "ORD-B"), [ambiguousA, ambiguousB]);
  assert.deepEqual(ambiguous.ordinances, [ambiguousA, ambiguousB]);
  assert.equal(ambiguous.mpa.ordinanceDetails?.ordinanceId, undefined);
});

test("duplicate ordinance IDs are treated as ambiguous instead of updating multiple records", () => {
  const mpa = makeMpa("X", "B", "ORD-B");
  const firstB = makeOrdinance("B", "X", "ORD-B", "First B");
  const secondB = makeOrdinance("B", "X", "ORD-B", "Second B");
  const result = syncOrdinanceForMpa(mpa, [firstB, secondB]);

  assert.deepEqual(result.ordinances, [firstB, secondB]);
  assert.deepEqual(result.mpa, mpa);
});

test("deleting the designated ordinance clears only its projection", () => {
  const mpa = makeMpa("X", "B", "ORD-B");
  const ordinanceA = makeOrdinance("A", "X", "ORD-A");
  const ordinanceB = makeOrdinance("B", "X", "ORD-B");
  const ordinanceC = makeOrdinance("C", "X", "ORD-C");
  const remaining = [ordinanceA, ordinanceC];
  const cleared = clearOrdinanceProjection(mpa, ordinanceB, [ordinanceA, ordinanceB, ordinanceC]);

  assert.equal(remaining.length, 2);
  assert.deepEqual(remaining, [ordinanceA, ordinanceC]);
  assert.equal(cleared.ordinanceDetails, undefined);
  assert.equal(cleared.ordinanceNumber, "");
  assert.equal(cleared.legislation, undefined);
});

test("moving an ordinance clears its old projection and designates it on the new MPA", () => {
  const oldMpa = makeMpa("X", "B", "ORD-B");
  const newMpa = makeMpa("Y", undefined, "ORD-Y");
  const ordinanceA = makeOrdinance("A", "X", "ORD-A");
  const oldB = makeOrdinance("B", "X", "ORD-B");
  const ordinanceC = makeOrdinance("C", "Y", "ORD-C");
  const movedB = { ...oldB, mpaId: "Y" };
  const updated = updateOrdinanceProjection(
    [oldMpa, newMpa],
    [ordinanceA, oldB, ordinanceC],
    movedB,
    { previousMpaId: "X", previousOrdinance: oldB },
  );

  assert.equal(movedB.id, "B");
  assert.equal(updated[0].ordinanceDetails, undefined);
  assert.equal(updated[1].ordinanceDetails?.ordinanceId, "B");
  assert.equal(updated[1].ordinanceDetails?.ordinanceNumber, "ORD-B");
  assert.equal(ordinanceA.id, "A");
  assert.equal(ordinanceC.id, "C");
});
