import test from "node:test";
import assert from "node:assert/strict";
import type { MPA, Ordinance, OrdinanceRelationship } from "../data/mockData.ts";
import {
  checkMpaDeletionFromStorage,
  checkMpaDeletionDependencies,
  checkOrdinanceDeletionDependencies,
  formatDeletionDependencyCounts,
} from "./deletionDependencyChecks.ts";

const emptyMpa = (): MPA => ({
  id: "mpa-1",
  name: "Test MPA",
  type: "core",
  ordinanceNumber: "No. 1",
  dateEstablished: "2024-01-01",
  area: 10,
  coordinates: [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]],
  barangay: "Sample",
  status: "active",
  ecosystems: { mangrove: 1, seagrass: 2, coralReef: 3 },
  spatialComponents: [],
});

const blankOrdinance = (id: string, number: string, title: string): Ordinance => ({
  id,
  number,
  title,
  dateEnacted: "2024-01-01",
  summary: "placeholder",
  isActive: true,
  isAmended: false,
  isRepealed: false,
  isReplaced: false,
});

test("allows permanent deletion for unreferenced ordinance", () => {
  const ordinance = blankOrdinance("ord-empty", "Ordinance 777", "Accidental test ordinance");
  const result = checkOrdinanceDeletionDependencies({
    ordinance,
    ordinances: [ordinance],
    relationships: [],
    mpas: [emptyMpa()],
  });

  assert.equal(result.canDeletePermanently, true);
  assert.deepEqual(result.dependencies, []);
});

test("blocks ordinance deletion when a spatial component still uses its source ordinance", () => {
  const ordinance = blankOrdinance("ord-source", "Ordinance 101", "Source ordinance");
  const mpa: MPA = {
    ...emptyMpa(),
    spatialComponents: [{
      id: "component-1",
      mpaId: "mpa-1",
      name: "Outer reserve",
      displayOrder: 1,
      geometry: { type: "MultiPolygon", polygons: [{ exterior: [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]] }] },
      sourceOrdinanceId: ordinance.id,
      boundaryVersions: [{
        id: "component-1-v1",
        spatialComponentId: "component-1",
        geometry: { type: "MultiPolygon", polygons: [{ exterior: [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]] }] },
        sourceOrdinanceId: ordinance.id,
        status: "current",
      }],
    }],
  };

  const result = checkOrdinanceDeletionDependencies({
    ordinance,
    ordinances: [ordinance],
    relationships: [],
    mpas: [mpa],
  });

  assert.equal(result.canDeletePermanently, false);
  assert.ok(result.dependencies.some((dependency) => dependency.type === "spatial-component"));
  assert.ok(result.dependencies.some((dependency) => dependency.type === "boundary-version"));
});

test("blocks MPA permanent deletion while linked ordinance history remains", () => {
  const ordinance = blankOrdinance("ord-linked", "Ordinance 333", "Linked ordinance");
  const mpa: MPA = {
    ...emptyMpa(),
    spatialComponents: [{
      id: "component-2",
      mpaId: "mpa-1",
      name: "Protected zone",
      displayOrder: 1,
      geometry: { type: "MultiPolygon", polygons: [{ exterior: [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]] }] },
      sourceOrdinanceId: ordinance.id,
    }],
  };
  const relationships: OrdinanceRelationship[] = [{
    id: "rel-1",
    sourceOrdinanceId: ordinance.id,
    targetOrdinanceId: "ord-other",
    type: "amends",
  }];

  const result = checkMpaDeletionDependencies({
    mpaId: mpa.id,
    mpas: [mpa],
    ordinances: [{ ...ordinance, mpaId: mpa.id }],
    relationships,
    boundaryRequests: [{ id: "req-1", mpa: { id: mpa.id, name: mpa.name }, status: "pending", action: "update" }],
  });

  assert.equal(result.canDeletePermanently, false);
  assert.ok(result.dependencies.length > 0);
});

test("stored MEAT, effectiveness, incidents, citizen reports, and approval history block MPA deletion", () => {
  const scenarios = [
    ["mpa_meat_assessments", [{ id: "meat-1", mpaId: "mpa-1" }], "meat-assessment"],
    ["mpa_effectiveness_assessments", [{ id: "effect-1", mpaId: "mpa-1" }], "effectiveness-assessment"],
    ["field_incidents", [{ id: "incident-1", mpaId: "mpa-1" }], "field-incident"],
    ["citizen_reports", [{ id: "report-1", mpaId: "mpa-1" }], "citizen-report"],
    ["mpa_pending", [{ id: "request-1", status: "rejected", data: { mpaId: "mpa-1" } }], "approval-history"],
  ] as const;

  for (const [storageKey, value, dependencyType] of scenarios) {
    const stored = new Map<string, string>([[storageKey, JSON.stringify(value)]]);
    const result = checkMpaDeletionFromStorage("mpa-1", {
      mpas: [emptyMpa()],
      ordinances: [],
      relationships: [],
      boundaryRequests: [],
    }, (key) => stored.get(key) ?? null);
    assert.equal(result.canDeletePermanently, false, `${storageKey} must block`);
    assert.ok(result.dependencies.some((dependency) => dependency.type === dependencyType), storageKey);
  }
});

test("stored lifecycle dependencies produce user-facing aggregate labels", () => {
  const mpa = emptyMpa();
  mpa.spatialComponents = [{
    id: "component-1",
    mpaId: mpa.id,
    name: "Core zone",
    displayOrder: 1,
    geometry: { type: "MultiPolygon", polygons: [{ exterior: [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]] }] },
  }];
  const values = new Map<string, string>([
    ["mpa_meat_assessments", JSON.stringify([{ id: "meat-1", mpaId: mpa.id }, { id: "meat-2", mpaId: mpa.id }])],
    ["field_incidents", JSON.stringify([{ id: "incident-1", mpaId: mpa.id }])],
  ]);
  const result = checkMpaDeletionFromStorage(mpa.id, {
    mpas: [mpa],
    ordinances: [],
    relationships: [],
    boundaryRequests: [],
  }, (key) => values.get(key) ?? null);
  assert.deepEqual(formatDeletionDependencyCounts(result.dependencies), [
    "1 spatial component",
    "2 MEAT assessments",
    "1 field incident",
  ]);
});

test("malformed dependency storage fails closed", () => {
  const result = checkMpaDeletionFromStorage("mpa-1", {
    mpas: [emptyMpa()],
    ordinances: [],
    relationships: [],
    boundaryRequests: [],
  }, (key) => key === "field_incidents" ? "not-json" : null);
  assert.equal(result.canDeletePermanently, false);
  assert.ok(result.dependencies.some((dependency) => dependency.type === "storage-integrity"));
});
