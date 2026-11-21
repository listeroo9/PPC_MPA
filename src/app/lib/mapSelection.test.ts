import assert from "node:assert/strict";
import test from "node:test";

import { distanceToRings, measurePick, pointInRings, resolvePick, type PickCandidate, type PixelPoint } from "./mapSelection.ts";

const square = (x: number, y: number, size: number): PixelPoint[] => [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
const c = (extra: Partial<PickCandidate>): PickCandidate => ({ mpaId: "m1", componentId: "c1", name: "Component", depth: 0, area: 100, distancePx: 0, contains: true, ...extra });

test("point in polygon: inside, outside, and inside a hole counts as outside", () => {
  const rings = [square(0, 0, 100), square(40, 40, 20)];
  assert.equal(pointInRings(rings, 10, 10), true);
  assert.equal(pointInRings(rings, 150, 10), false);
  assert.equal(pointInRings(rings, 50, 50), false, "in the hole");
});

test("distance to the outline, and measurePick reports a near miss for a thin strip", () => {
  assert.equal(Math.round(distanceToRings([square(0, 0, 100)], 110, 50)), 10);
  const strip: PixelPoint[] = [[0, 0], [200, 0], [200, 3], [0, 3], [0, 0]];
  assert.deepEqual(measurePick([strip], 100, 3.5).contains, false);
  assert.ok(measurePick([strip], 100, 8).distancePx <= 5.01);
});

test("nested components of one MPA: the deepest (most specific) component wins", () => {
  const result = resolvePick([c({ componentId: "parent", depth: 0, area: 1000 }), c({ componentId: "child", depth: 1, area: 100 }), c({ componentId: "grandchild", depth: 2, area: 10 })], 10);
  assert.equal(result.kind, "select");
  if (result.kind === "select") assert.equal(result.candidate.componentId, "grandchild");
});

test("overlapping siblings at the same depth are not guessed: the user chooses", () => {
  const result = resolvePick([c({ componentId: "a", depth: 1, area: 80 }), c({ componentId: "b", depth: 1, area: 90 })], 10);
  assert.equal(result.kind, "choose");
  if (result.kind === "choose") assert.deepEqual(result.options.map((o) => o.componentId).sort(), ["a", "b"]);
});

test("a parent and a sibling-free child inside it is NOT ambiguous", () => {
  const result = resolvePick([c({ componentId: "parent", depth: 0, area: 1000 }), c({ componentId: "child", depth: 1, area: 100 })], 10);
  assert.equal(result.kind, "select");
});

test("geometry from different MPAs under the pointer asks instead of choosing an unrelated MPA", () => {
  const result = resolvePick([c({ mpaId: "m1", componentId: "x", area: 100 }), c({ mpaId: "m2", componentId: "y", area: 50 })], 10);
  assert.equal(result.kind, "choose");
  if (result.kind === "choose") assert.deepEqual(result.options.map((o) => o.mpaId).sort(), ["m1", "m2"], "one option per MPA");
});

test("a near miss within the tolerance selects the nearest boundary; beyond it, nothing", () => {
  const near = resolvePick([c({ contains: false, distancePx: 6 })], 10);
  assert.equal(near.kind, "select");
  assert.equal(resolvePick([c({ contains: false, distancePx: 14 })], 10).kind, "none");
  assert.equal(resolvePick([], 10).kind, "none");
});

test("near misses of two MPAs: a clearly nearer one wins, a toss-up asks", () => {
  const clear = resolvePick([c({ mpaId: "m1", contains: false, distancePx: 2 }), c({ mpaId: "m2", contains: false, distancePx: 9 })], 10);
  assert.equal(clear.kind, "select");
  if (clear.kind === "select") assert.equal(clear.candidate.mpaId, "m1");
  const tossUp = resolvePick([c({ mpaId: "m1", contains: false, distancePx: 5 }), c({ mpaId: "m2", contains: false, distancePx: 6 })], 10);
  assert.equal(tossUp.kind, "choose");
});

test("an exact hit beats a nearby miss of another MPA", () => {
  const result = resolvePick([c({ mpaId: "m1", componentId: "hit" }), c({ mpaId: "m2", componentId: "miss", contains: false, distancePx: 3 })], 10);
  assert.equal(result.kind, "select");
  if (result.kind === "select") assert.equal(result.candidate.componentId, "hit");
});

test("resolution is deterministic regardless of candidate order", () => {
  const list = [c({ componentId: "a", depth: 1, area: 80 }), c({ componentId: "b", depth: 1, area: 90 }), c({ componentId: "p", depth: 0, area: 900 })];
  assert.deepEqual(resolvePick(list, 10), resolvePick([...list].reverse(), 10));
});
