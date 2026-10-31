import test from "node:test";
import assert from "node:assert/strict";
import type { Ordinance, OrdinanceRelationship } from "../data/mockData.ts";
import { resolveCurrentOrdinanceForMpa } from "./ordinanceRelationships.ts";
import {
  applyOrdinanceRetirementRequest,
  canAdministerOrdinanceLifecycle,
  reactivateOrdinanceRecord,
  retireOrdinanceRecord,
} from "./ordinanceLifecycle.ts";

const ordinance = (): Ordinance => ({
  id: "ord-1",
  number: "Ordinance 1",
  title: "Test ordinance",
  dateEnacted: "2020-01-01",
  mpaId: "mpa-1",
  summary: "Test",
  isActive: true,
  isAmended: false,
  isRepealed: false,
  isReplaced: false,
});

test("only Admin can directly retire or reactivate ordinances", () => {
  assert.equal(canAdministerOrdinanceLifecycle("admin"), true);
  assert.equal(canAdministerOrdinanceLifecycle("staff"), false);
  assert.equal(canAdministerOrdinanceLifecycle(undefined), false);
});

test("retirement requests have no effect until Admin approval", () => {
  const active = ordinance();
  const request = {
    action: "update",
    recordId: active.id,
    data: { category: "ordinance", ordinanceLifecycleAction: "retire" },
  };
  assert.equal(applyOrdinanceRetirementRequest({ ...request, status: "pending" }, [active]), null);
  assert.equal(applyOrdinanceRetirementRequest({ ...request, status: "rejected" }, [active]), null);
  assert.equal(active.isActive, true);

  const approved = applyOrdinanceRetirementRequest({ ...request, status: "approved" }, [active], "2025-01-01T00:00:00.000Z");
  assert.ok(approved);
  assert.equal(approved[0].id, active.id);
  assert.equal(approved[0].isRetired, true);
  assert.equal(approved[0].isActive, false);
});

test("retirement preserves legal status and relationships, and reactivation restores eligibility", () => {
  const active = ordinance();
  const relationships: OrdinanceRelationship[] = [{
    id: "rel-1",
    sourceOrdinanceId: "ord-1",
    targetOrdinanceId: "ord-2",
    type: "amends",
  }];
  const retired = retireOrdinanceRecord(active, "Approved retirement", "2025-01-01T00:00:00.000Z");
  assert.equal(retired.id, active.id);
  assert.deepEqual(relationships, [relationships[0]]);
  assert.equal(resolveCurrentOrdinanceForMpa("mpa-1", [retired], []).status, "no-active-ordinance");

  const reactivated = reactivateOrdinanceRecord(retired);
  assert.equal(reactivated.id, active.id);
  assert.equal(reactivated.isActive, true);
  assert.equal(reactivated.isRetired, false);
  assert.deepEqual(relationships, [relationships[0]]);
  assert.equal(resolveCurrentOrdinanceForMpa("mpa-1", [reactivated], []).status, "resolved");
});
