import assert from "node:assert/strict";
import test from "node:test";

import { ApiError } from "../api/errors.ts";
import type { MPA, MpaBoundaryVersion, MpaSpatialComponent } from "../data/mockData.ts";
import { planRecordProposal } from "./recordProposalPlan.ts";

const ring: [number, number][] = [[118.7, 9.7], [118.71, 9.7], [118.71, 9.71], [118.7, 9.7]];
const moved: [number, number][] = [[118.7, 9.7], [118.72, 9.7], [118.72, 9.72], [118.7, 9.7]];

function component(id: string, extra: Partial<MpaSpatialComponent> = {}): MpaSpatialComponent {
  return {
    id,
    mpaId: "mpa-1",
    status: "active",
    name: `Zone ${id}`,
    componentType: "core-zone",
    displayOrder: 0,
    geometry: { type: "MultiPolygon", polygons: [{ exterior: ring }] },
    ...extra,
  };
}

function record(components: MpaSpatialComponent[], extra: Partial<MPA> = {}): MPA {
  return {
    id: "mpa-1",
    name: "Test Marine Sanctuary",
    type: "marine sanctuary",
    managementType: "locally-managed",
    ordinanceNumber: "",
    dateEstablished: "2004-06-15",
    area: 0,
    coordinates: [],
    status: "active",
    barangay: "Barangay 1",
    locationDescription: "North coast",
    publicDescription: "A reef.",
    publicHistory: "Declared 2004.",
    ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
    spatialComponents: components,
    ...extra,
  } as MPA;
}

const draft = (id: string, createdBy: string | undefined, status: MpaBoundaryVersion["status"] = "draft"): MpaBoundaryVersion => ({
  id,
  spatialComponentId: "c1",
  geometry: { type: "MultiPolygon", polygons: [{ exterior: ring }] },
  status,
  ...(createdBy ? { createdBy } : {}),
});

const problemsOf = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, "RECORD_PROPOSAL_UNSUPPORTED");
    return (error.details as { problems: string[] }).problems;
  }
  assert.fail("expected a refusal");
};

test("an unchanged record (or one with only a reason) is refused: nothing to propose", () => {
  const original = record([component("c1")]);
  assert.throws(() => planRecordProposal(original, record([component("c1")]), "staff-1"), (error: unknown) =>
    error instanceof ApiError && error.code === "RECORD_PROPOSAL_EMPTY");
});

test("metadata only: one mpa/update step with exactly the changed fields; the stored classification is never rewritten", () => {
  const original = record([component("c1")]);
  const plan = planRecordProposal(original, record([component("c1")], { name: "Renamed", type: "marine sanctuary", publicHistory: "" }), "staff-1");
  assert.deepEqual(plan.steps, [{ key: "mpa-update", kind: "mpa-update", label: "MPA details", changes: { name: "Renamed", publicHistory: null } }]);
});

test("component metadata: one mpa_component/update per changed component, changed fields only (zone/site/description never sent)", () => {
  const original = record([component("c1"), component("c2", { displayOrder: 1 })]);
  const edited = record([component("c1", { displayOrder: 1 }), component("c2", { displayOrder: 0, name: "Buffer" })]);
  const plan = planRecordProposal(original, edited, "staff-1");
  assert.deepEqual(plan.steps.map((step) => step.kind === "component-update" ? [step.componentId, step.payload] : step.kind), [
    // in the edited display order
    ["c2", { name: "Buffer", display_order: 0 }],
    ["c1", { display_order: 1 }],
  ]);
});

test("a new component under an existing parent is one mpa_component/create (metadata only)", () => {
  const original = record([component("c1")]);
  const added = component("new-1", { displayOrder: 1, parentComponentId: "c1", geometry: { type: "MultiPolygon", polygons: [] } });
  const plan = planRecordProposal(original, record([component("c1"), added]), "staff-1");
  assert.deepEqual(plan.steps, [{
    key: "component-create:new-1",
    kind: "component-create",
    label: "New component “Zone new-1”",
    payload: { name: "Zone new-1", component_type: "core-zone", parent_component_id: "c1", display_order: 1 },
  }]);
});

test("refused: a new child under a new parent, a new component with coordinates, and an existing component moved under a new one", () => {
  const original = record([component("c1")]);
  const parent = component("new-p", { displayOrder: 1, geometry: { type: "MultiPolygon", polygons: [] } });
  const child = component("new-c", { displayOrder: 2, parentComponentId: "new-p", geometry: { type: "MultiPolygon", polygons: [] } });
  const problems = problemsOf(() => planRecordProposal(original, record([component("c1"), parent, child]), "staff-1"));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /a parent must exist before its child is proposed/);

  const withCoordinates = component("new-g", { displayOrder: 1 });
  assert.match(problemsOf(() => planRecordProposal(original, record([component("c1"), withCoordinates]), "staff-1"))[0], /proposed without a boundary/);

  const reparented = record([component("c1", { parentComponentId: "new-p" }), parent]);
  assert.match(problemsOf(() => planRecordProposal(original, reparented, "staff-1"))[0], /cannot be placed under the new component/);
});

test("boundary correction: the Staff member's own draft is updated; with no draft a new one is created", () => {
  const editedGeometry = { type: "MultiPolygon" as const, polygons: [{ exterior: moved }] };
  const own = record([component("c1", { boundaryVersions: [draft("d-own", "staff-1")] })]);
  const plan = planRecordProposal(own, record([component("c1", { geometry: editedGeometry, boundaryVersions: [draft("d-own", "staff-1")] })]), "staff-1");
  assert.equal(plan.steps.length, 1);
  const [step] = plan.steps;
  assert.equal(step.kind, "boundary");
  assert.equal(step.kind === "boundary" && step.ownDraftId, "d-own");
  assert.deepEqual(step.kind === "boundary" && step.input.geometry, { type: "MultiPolygon", coordinates: [[moved]] });

  const none = planRecordProposal(record([component("c1")]), record([component("c1", { geometry: editedGeometry })]), "staff-1");
  assert.equal(none.steps[0].kind === "boundary" && none.steps[0].ownDraftId, undefined);
});

test("boundary correction refused: another user's draft, a draft without a recorded author, or a boundary already pending review", () => {
  const editedGeometry = { type: "MultiPolygon" as const, polygons: [{ exterior: moved }] };
  for (const [version, pattern] of [
    [draft("d-other", "staff-2"), /boundary draft by another user/],
    [draft("d-anon", undefined), /boundary draft by another user/],
    [draft("d-pending", "staff-1", "pending"), /waiting for Admin review/],
  ] as const) {
    const original = record([component("c1", { boundaryVersions: [version] })]);
    const edited = record([component("c1", { geometry: editedGeometry, boundaryVersions: [version] })]);
    assert.match(problemsOf(() => planRecordProposal(original, edited, "staff-1"))[0], pattern);
  }
});

test("retire / reactivate is never part of a record proposal (dedicated lifecycle requests with a reason)", () => {
  const original = record([component("c1")]);
  assert.match(problemsOf(() => planRecordProposal(original, record([component("c1", { status: "retired" })]), "staff-1"))[0], /separate lifecycle request/);
});

test("all problems are reported together, so nothing is sent until every one is resolved", () => {
  const original = record([component("c1"), component("c2", { displayOrder: 1 })]);
  const edited = record([component("c1", { status: "retired" }), component("c2", { displayOrder: 1 }), component("new-g", { displayOrder: 2 })], { name: "Renamed" });
  assert.equal(problemsOf(() => planRecordProposal(original, edited, "staff-1")).length, 2);
});
