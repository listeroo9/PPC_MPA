import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../api/errors.ts";
import type { MpaSpatialComponent } from "../data/mockData.ts";
import { planManualSpatialSave } from "./manualRecordSavePlan.ts";

const SQUARE = { exterior: [[118, 9], [118.02, 9], [118.02, 9.02], [118, 9.02], [118, 9]] as Array<[number, number]> };

function component(id: string, overrides: Partial<MpaSpatialComponent> = {}): MpaSpatialComponent {
  return {
    id,
    mpaId: "mpa-1",
    name: `Component ${id}`,
    componentType: "reserve",
    displayOrder: 0,
    geometry: { type: "MultiPolygon", polygons: [SQUARE] },
    ...overrides,
  } as MpaSpatialComponent;
}

const refused = (message: RegExp) => (error: unknown) => error instanceof ApiError && message.test(error.message);

test("only new or changed boundary data is planned; unchanged components produce no writes", () => {
  const original = [component("a"), component("b")];
  const updated = [component("a"), component("b", { declaredAreaHa: 12 })];
  const plan = planManualSpatialSave(original, updated);
  assert.deepEqual(plan.changedBoundaryComponents.map((entry) => entry.component.id), ["b"]);
  assert.equal(plan.changedBoundaryComponents[0].previous, original[1]);
  assert.deepEqual(plan.creationOrder, []);
});

test("new components are ordered so every parent exists before its child, whatever the input order", () => {
  const original = [component("a")];
  const updated = [
    component("grandchild", { parentComponentId: "child", displayOrder: 2 }),
    component("child", { parentComponentId: "a", displayOrder: 1 }),
    component("top", { displayOrder: 3 }),
    component("a"),
  ];
  const plan = planManualSpatialSave(original, updated);
  assert.deepEqual(plan.creationOrder.map((entry) => entry.id), ["child", "grandchild", "top"]);
  assert.ok(plan.changedBoundaryComponents.every((entry) => entry.previous === undefined || entry.component.id !== "a"));
});

test("local validation errors are raised before any write can happen", () => {
  const original = [component("a")];
  // A new component whose parent never exists (or forms a cycle) can never be created in order.
  assert.throws(
    () => planManualSpatialSave(original, [component("a"), component("orphan", { parentComponentId: "missing" })]),
    refused(/Resolve each new component's parent/),
  );
  assert.throws(
    () => planManualSpatialSave(original, [component("a"), component("x", { parentComponentId: "y" }), component("y", { parentComponentId: "x" })]),
    refused(/Resolve each new component's parent/),
  );
  // Clearing the boundary of a component that had one, or keeping data without geometry.
  const cleared = component("a", { geometry: { type: "MultiPolygon", polygons: [] } });
  assert.throws(() => planManualSpatialSave(original, [cleared]), refused(/needs a valid boundary before its changes can be saved/));
  const unboundedWithArea = component("b", { geometry: { type: "MultiPolygon", polygons: [] }, declaredAreaHa: 5 });
  assert.throws(() => planManualSpatialSave(original, [component("a"), unboundedWithArea]), refused(/declared area can be saved/));
  const unboundedWithSource = component("c", {
    geometry: { type: "MultiPolygon", polygons: [] },
    coordinateSource: { coordinateSourceType: "geographic-decimal" } as MpaSpatialComponent["coordinateSource"],
  });
  assert.throws(() => planManualSpatialSave(original, [component("a"), unboundedWithSource]), refused(/source coordinates could not be saved/));
  // A new component with no geometry and no area or source is a valid metadata-only component.
  const metadataOnly = component("d", { geometry: { type: "MultiPolygon", polygons: [] } });
  assert.deepEqual(planManualSpatialSave(original, [component("a"), metadataOnly]).creationOrder.map((entry) => entry.id), ["d"]);
});
