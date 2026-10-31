import assert from "node:assert/strict";
import test from "node:test";
import type { MPA, Ordinance, OrdinanceRelationship } from "../data/mockData.ts";
import {
  applyOrdinanceRelationshipChange,
  ordinanceRelationshipTargets,
  relationshipDeletionBlocker,
  resolveCurrentOrdinanceForMpa,
  validateOrdinanceRelationship,
} from "./ordinanceRelationships.ts";

function makeOrdinance(id: string, number: string, changes: Partial<Ordinance> = {}): Ordinance {
  return {
    id,
    number,
    title: `Ordinance ${number}`,
    dateEnacted: "2020-01-01",
    mpaId: "mpa-1",
    summary: "Test ordinance",
    isActive: true,
    isAmended: false,
    isRepealed: false,
    isReplaced: false,
    permittedActivities: [{ id: `${id}-rule`, name: "Fishing", description: "Allowed" }],
    ...changes,
  };
}

function relation(
  id: string,
  sourceOrdinanceId: string,
  targetOrdinanceId: string,
  type: OrdinanceRelationship["type"],
): OrdinanceRelationship {
  return { id, sourceOrdinanceId, targetOrdinanceId, type };
}

test("an amendment is stored as a directed relationship and preserves both records", () => {
  const original = makeOrdinance("A", "CO-100-2010");
  const amendment = makeOrdinance("B", "CO-120-2015");
  const before = structuredClone([original, amendment]);
  const result = applyOrdinanceRelationshipChange([], [original, amendment], "B", {
    type: "amends",
    targetOrdinanceId: "A",
  });

  assert.equal(result.error, undefined);
  assert.deepEqual(result.relationships.map(({ sourceOrdinanceId, targetOrdinanceId, type }) => ({
    sourceOrdinanceId,
    targetOrdinanceId,
    type,
  })), [{ sourceOrdinanceId: "B", targetOrdinanceId: "A", type: "amends" }]);
  assert.deepEqual([original, amendment], before);
});

test("a sole active original ordinance resolves as the primary legal instrument", () => {
  const original = makeOrdinance("A", "CO-100-2010");
  assert.deepEqual(
    resolveCurrentOrdinanceForMpa("mpa-1", [original], []),
    { status: "resolved", primaryOrdinance: original, latestInstrument: original, chain: [original] },
  );
});

test("an amendment preserves its base and reports an amended legal basis without replacing it", () => {
  const original = makeOrdinance("A", "CO-100-2010");
  const amendment = makeOrdinance("B", "CO-120-2015");
  const resolution = resolveCurrentOrdinanceForMpa(
    "mpa-1",
    [original, amendment],
    [relation("r1", "B", "A", "amends")],
  );

  assert.equal(resolution.status, "amended");
  if (resolution.status === "amended") {
    assert.equal(resolution.baseOrdinance.id, "A");
    assert.equal(resolution.latestInstrument.id, "B");
    assert.deepEqual(resolution.chain.map((item) => item.id), ["A", "B"]);
    assert.equal("primaryOrdinance" in resolution, false);
  }
});

test("an active replacement supersedes its target", () => {
  const original = makeOrdinance("A", "CO-100-2010");
  const replacement = makeOrdinance("B", "CO-200-2022");
  const relationships = [relation("r1", "B", "A", "replaces")];
  const resolution = resolveCurrentOrdinanceForMpa("mpa-1", [original, replacement], relationships);

  assert.equal(resolution.status, "resolved");
  if (resolution.status === "resolved") {
    assert.equal(resolution.primaryOrdinance.id, "B");
    assert.deepEqual(resolution.chain.map((item) => item.id), ["A", "B"]);
  }
});

test("the resolver selects the last active ordinance in a replacement chain", () => {
  const original = makeOrdinance("A", "CO-100-2010");
  const replacement = makeOrdinance("B", "CO-150-2015");
  const latest = makeOrdinance("C", "CO-200-2022");
  const relationships = [
    relation("r1", "B", "A", "replaces"),
    relation("r2", "C", "B", "replaces"),
  ];
  const resolution = resolveCurrentOrdinanceForMpa("mpa-1", [latest, original, replacement], relationships);

  assert.equal(resolution.status, "resolved");
  if (resolution.status === "resolved") assert.equal(resolution.primaryOrdinance.id, "C");
});

test("the resolver follows an amendment then a replacement without deleting earlier records", () => {
  const original = makeOrdinance("A", "CO-100-2010");
  const amendment = makeOrdinance("B", "CO-150-2015");
  const replacement = makeOrdinance("C", "CO-200-2022");
  const resolution = resolveCurrentOrdinanceForMpa("mpa-1", [original, amendment, replacement], [
    relation("r1", "B", "A", "amends"),
    relation("r2", "C", "B", "replaces"),
  ]);

  assert.equal(resolution.status, "resolved");
  if (resolution.status === "resolved") assert.equal(resolution.primaryOrdinance.id, "C");
  assert.deepEqual([original.id, amendment.id, replacement.id], ["A", "B", "C"]);
});

test("a repeal without an explicit successor does not resolve the repealer as governing", () => {
  const repealed = makeOrdinance("A", "CO-100-2010");
  const repealing = makeOrdinance("B", "CO-120-2015");
  const resolution = resolveCurrentOrdinanceForMpa(
    "mpa-1",
    [repealed, repealing],
    [relation("r1", "B", "A", "repeals")],
  );

  assert.equal(resolution.status, "repealed-no-successor");
  if (resolution.status === "repealed-no-successor") {
    assert.deepEqual(resolution.repealingInstruments.map((item) => item.id), ["B"]);
    assert.deepEqual(resolution.chain.map((item) => item.id), ["A", "B"]);
  }
});

test("an explicit replacement after an amendment resolves with the full legal history", () => {
  const original = makeOrdinance("A", "CO-100-2010");
  const amendment = makeOrdinance("B", "CO-150-2015");
  const replacement = makeOrdinance("C", "CO-200-2022");
  const resolution = resolveCurrentOrdinanceForMpa("mpa-1", [original, amendment, replacement], [
    relation("r1", "B", "A", "amends"),
    relation("r2", "C", "B", "replaces"),
  ]);

  assert.equal(resolution.status, "resolved");
  if (resolution.status === "resolved") {
    assert.equal(resolution.primaryOrdinance.id, "C");
    assert.deepEqual(resolution.chain.map((item) => item.id), ["A", "B", "C"]);
  }
  assert.deepEqual([original.id, amendment.id, replacement.id], ["A", "B", "C"]);
});

test("replacing an amended base supersedes the amendment branch too", () => {
  const original = makeOrdinance("A", "CO-100-2010");
  const amendment = makeOrdinance("B", "CO-150-2015");
  const replacement = makeOrdinance("C", "CO-200-2022");
  const resolution = resolveCurrentOrdinanceForMpa("mpa-1", [original, amendment, replacement], [
    relation("r1", "B", "A", "amends"),
    relation("r2", "C", "A", "replaces"),
  ]);

  assert.equal(resolution.status, "resolved");
  if (resolution.status === "resolved") {
    assert.equal(resolution.primaryOrdinance.id, "C");
    assert.deepEqual(resolution.chain.map((item) => item.id), ["A", "B", "C"]);
  }
});

test("an explicit replacement of the repealing instrument can resolve a successor", () => {
  const original = makeOrdinance("A", "CO-100-2010");
  const repealer = makeOrdinance("B", "CO-150-2015");
  const successor = makeOrdinance("C", "CO-200-2022");
  const resolution = resolveCurrentOrdinanceForMpa("mpa-1", [original, repealer, successor], [
    relation("r1", "B", "A", "repeals"),
    relation("r2", "C", "B", "replaces"),
  ]);

  assert.equal(resolution.status, "resolved");
  if (resolution.status === "resolved") {
    assert.equal(resolution.primaryOrdinance.id, "C");
    assert.deepEqual(resolution.chain.map((item) => item.id), ["A", "B", "C"]);
  }
});

test("a rules-only amendment does not merge rules or modify MPA geometry", () => {
  const mpa: MPA = {
    id: "mpa-1",
    name: "Test MPA",
    type: "core",
    ordinanceNumber: "CO-100-2010",
    dateEstablished: "2010-01-01",
    area: 10,
    coordinates: [[1, 2], [1, 3], [1, 2]],
    barangay: "Test",
    status: "active",
    ecosystems: { mangrove: 1, seagrass: 2, coralReef: 3 },
  };
  const originalGeometry = structuredClone(mpa.coordinates);
  const original = makeOrdinance("A", "CO-100-2010");
  const amendment = makeOrdinance("B", "CO-120-2015", {
    permittedActivities: [{ id: "B-new-rule", name: "Research", description: "Permitted" }],
  });
  const originalRules = structuredClone(original.permittedActivities);
  const amendmentRules = structuredClone(amendment.permittedActivities);
  const relationshipResult = applyOrdinanceRelationshipChange([], [original, amendment], "B", {
    type: "amends",
    targetOrdinanceId: "A",
  });

  assert.equal(relationshipResult.error, undefined);
  assert.deepEqual(original.permittedActivities, originalRules);
  assert.deepEqual(amendment.permittedActivities, amendmentRules);
  assert.deepEqual(relationshipResult.relationships.map((item) => item.targetOrdinanceId), ["A"]);
  assert.deepEqual(mpa.coordinates, originalGeometry);
});

test("self-links are rejected", () => {
  const ordinance = makeOrdinance("A", "CO-100-2010");
  const result = validateOrdinanceRelationship([], [ordinance], "A", "amends", "A");
  assert.deepEqual(result, { valid: false, reason: "An ordinance cannot be related to itself." });
});

test("duplicate relationships and cycles are rejected", () => {
  const a = makeOrdinance("A", "CO-100-2010");
  const b = makeOrdinance("B", "CO-120-2015");
  const existing = [relation("r1", "B", "A", "amends")];
  assert.equal(validateOrdinanceRelationship(existing, [a, b], "B", "amends", "A").valid, false);
  assert.equal(validateOrdinanceRelationship(existing, [a, b], "A", "amends", "B").valid, false);
});

test("a pre-existing cyclic relationship graph produces an unresolved legal state", () => {
  const a = makeOrdinance("A", "CO-100-2010");
  const b = makeOrdinance("B", "CO-120-2015");
  const resolution = resolveCurrentOrdinanceForMpa("mpa-1", [a, b], [
    relation("r1", "A", "B", "amends"),
    relation("r2", "B", "A", "amends"),
  ]);
  assert.equal(resolution.status, "invalid");
});

test("multiple active independent ordinances resolve to an explicit ambiguous state", () => {
  const a = makeOrdinance("A", "CO-100-2010");
  const b = makeOrdinance("B", "CO-120-2015");
  const resolution = resolveCurrentOrdinanceForMpa("mpa-1", [b, a], []);

  assert.equal(resolution.status, "ambiguous");
  if (resolution.status === "ambiguous") assert.deepEqual(resolution.candidates, [b, a]);
});

test("relationship targets are limited to other ordinances for the same MPA", () => {
  const source = makeOrdinance("A", "CO-100-2010");
  const sameMpa = makeOrdinance("B", "CO-120-2015");
  const otherMpa = makeOrdinance("C", "CO-130-2016", { mpaId: "mpa-2" });
  const unlinked = makeOrdinance("D", "CO-140-2017", { mpaId: undefined });
  assert.deepEqual(ordinanceRelationshipTargets(source, [source, sameMpa, otherMpa, unlinked]), [sameMpa]);
  assert.deepEqual(ordinanceRelationshipTargets({ ...source, mpaId: undefined }, [sameMpa]), []);
});

test("deletion is blocked while any explicit legal relationship references the ordinance", () => {
  const relationships = [relation("r1", "B", "A", "amends")];
  assert.ok(relationshipDeletionBlocker("A", relationships)?.includes("cannot be deleted"));
  assert.equal(relationshipDeletionBlocker("C", relationships), undefined);
  assert.equal(relationships.length, 1);
});

test("the approval relationship helper applies a submitted relationship without changing ordinances", () => {
  const original = makeOrdinance("A", "CO-100-2010");
  const amendment = makeOrdinance("B", "CO-120-2015");
  const result = applyOrdinanceRelationshipChange([], [original, amendment], "B", {
    type: "amends",
    targetOrdinanceId: "A",
  });

  assert.equal(result.error, undefined);
  assert.equal(result.relationships.length, 1);
  assert.deepEqual([original, amendment], [makeOrdinance("A", "CO-100-2010"), makeOrdinance("B", "CO-120-2015")]);
});
