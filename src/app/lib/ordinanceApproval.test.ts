import assert from "node:assert/strict";
import test from "node:test";
import type { MPA, Ordinance } from "../data/mockData.ts";
import { applyApprovedOrdinanceUpdate } from "./ordinanceApproval.ts";

function makeMpa(): MPA {
  return {
    id: "mpa-1",
    name: "Test MPA",
    type: "core",
    ordinanceNumber: "ORD-1",
    dateEstablished: "2020-01-01",
    area: 10,
    coordinates: [],
    barangay: "Test",
    status: "active",
    ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
    ordinanceDetails: {
      ordinanceId: "ordinance-1",
      ordinanceNumber: "ORD-1",
      title: "Test Ordinance",
      permittedActivities: [{ id: "rule-1", name: "Fishing", description: "" }],
      prohibitedActivities: [],
      restrictions: [],
      penalties: [],
    },
  };
}

function makeOrdinance(): Ordinance {
  return {
    id: "ordinance-1",
    number: "ORD-1",
    title: "Test Ordinance",
    dateEnacted: "2020-01-01",
    mpaId: "mpa-1",
    summary: "",
    isActive: true,
    isAmended: false,
    isRepealed: false,
    isReplaced: false,
    permittedActivities: [{ id: "rule-1", name: "Fishing", description: "" }],
  };
}

function makeProposedOrdinance(): Ordinance {
  return {
    ...makeOrdinance(),
    permittedActivities: [{
      id: "rule-1",
      name: "Fishing",
      description: "Restricted to the north zone",
      iconKey: "bundled:fishing",
      scopeType: "component",
      spatialComponentId: "component-north",
    }],
  };
}

function request(status: "pending" | "approved" | "rejected") {
  return {
    action: "update",
    category: "ordinance",
    recordId: "ordinance-1",
    status,
    data: makeProposedOrdinance(),
  };
}

test("pending Staff scope changes leave ordinance and MPA data unchanged", () => {
  const ordinances = [makeOrdinance()];
  const mpas = [makeMpa()];
  const originalOrdinances = structuredClone(ordinances);
  const originalMpas = structuredClone(mpas);

  assert.equal(applyApprovedOrdinanceUpdate(request("pending"), makeProposedOrdinance(), ordinances, mpas), undefined);
  assert.deepEqual(ordinances, originalOrdinances);
  assert.deepEqual(mpas, originalMpas);
});

test("Admin approval applies component scope and synchronizes the same rule into the MPA projection", () => {
  const result = applyApprovedOrdinanceUpdate(request("approved"), makeProposedOrdinance(), [makeOrdinance()], [makeMpa()]);

  assert.ok(result);
  const savedRule = result.ordinances[0].permittedActivities?.[0];
  const projectedRule = result.mpas[0].ordinanceDetails?.permittedActivities[0];
  for (const rule of [savedRule, projectedRule]) {
    assert.equal(rule?.id, "rule-1");
    assert.equal(rule?.scopeType, "component");
    assert.equal(rule?.spatialComponentId, "component-north");
    assert.equal(rule?.iconKey, "bundled:fishing");
    assert.equal(rule?.description, "Restricted to the north zone");
  }
});

test("Admin rejection does not apply the proposed component scope", () => {
  const ordinances = [makeOrdinance()];
  const mpas = [makeMpa()];
  const originalOrdinances = structuredClone(ordinances);
  const originalMpas = structuredClone(mpas);

  assert.equal(applyApprovedOrdinanceUpdate(request("rejected"), makeProposedOrdinance(), ordinances, mpas), undefined);
  assert.deepEqual(ordinances, originalOrdinances);
  assert.deepEqual(mpas, originalMpas);
  assert.equal(ordinances[0].permittedActivities?.[0].scopeType, undefined);
});
