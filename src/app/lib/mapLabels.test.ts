import assert from "node:assert/strict";
import test from "node:test";

import type { MpaSpatialGeometry } from "../data/mockData.ts";
import {
  COMPONENT_TYPE_GLYPHS,
  componentGlyphShape,
  labelAnchorForGeometry,
  maxAutomaticLabels,
  placeLabels,
  distinctComponentName,
  shortenLabel,
  type LabelCandidate,
  type LabelRect,
} from "./mapLabels.ts";

const geometry = (...polygons: Array<{ exterior: Array<[number, number]>; holes?: Array<Array<[number, number]>> }>): MpaSpatialGeometry => ({ type: "MultiPolygon", polygons });
const rect = (x: number, y: number, w: number, h: number): Array<[number, number]> => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];

function inside(rings: Array<Array<[number, number]>>, x: number, y: number) {
  let result = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) result = !result;
    }
  }
  return result;
}

// ---- anchors: always inside the polygon, even where the centroid / bounding-box middle is not ----

test("a U-shaped (concave) polygon is labelled inside the polygon, not in the bay its centroid falls in", () => {
  // a U: two arms joined by a base. The bounding-box middle (0.5, 0.5) lies in the empty notch.
  const u = [[0, 0], [1, 0], [1, 1], [0.7, 1], [0.7, 0.3], [0.3, 0.3], [0.3, 1], [0, 1], [0, 0]] as Array<[number, number]>;
  assert.equal(inside([u], 0.5, 0.5), false, "the bounding-box middle really is outside");
  const anchor = labelAnchorForGeometry(geometry({ exterior: u }))!;
  assert.ok(anchor);
  assert.equal(inside([u], anchor.lng, anchor.lat), true, "the anchor is inside the U");
  assert.ok(anchor.radiusLat > 0.05, "and has room around it");
});

test("a polygon with a hole is labelled outside the hole", () => {
  const hole = rect(0.3, 0.3, 0.4, 0.4);
  const donut = geometry({ exterior: rect(0, 0, 1, 1), holes: [hole] });
  const anchor = labelAnchorForGeometry(donut)!;
  assert.equal(inside([rect(0, 0, 1, 1), hole], anchor.lng, anchor.lat), true, "inside the ring of land, not in the hole");
  assert.equal(inside([hole], anchor.lng, anchor.lat), false);
});

test("a multipolygon is labelled on its largest part, and its bounds cover every part", () => {
  const small = rect(5, 5, 0.1, 0.1);
  const big = rect(0, 0, 1, 1);
  const anchor = labelAnchorForGeometry(geometry({ exterior: small }, { exterior: big }))!;
  assert.equal(inside([big], anchor.lng, anchor.lat), true);
  assert.deepEqual(anchor.bounds, [0, 0, 5.1, 5.1]);
});

test("a thin coastal sliver still gets an interior anchor and an honest (small) radius", () => {
  const sliver = rect(0, 0, 1, 0.002);
  const anchor = labelAnchorForGeometry(geometry({ exterior: sliver }))!;
  assert.equal(inside([sliver], anchor.lng, anchor.lat), true);
  assert.ok(anchor.radiusLat <= 0.0011, "the radius reflects how thin it is, so a label is not forced into it");
});

test("anchors are cached per geometry object and deterministic", () => {
  const g = geometry({ exterior: rect(0, 0, 2, 1) });
  assert.equal(labelAnchorForGeometry(g), labelAnchorForGeometry(g));
  const again = labelAnchorForGeometry(geometry({ exterior: rect(0, 0, 2, 1) }))!;
  const first = labelAnchorForGeometry(g)!;
  assert.deepEqual([again.lng, again.lat, again.radiusLat], [first.lng, first.lat, first.radiusLat]);
});

test("degenerate geometry has no anchor instead of throwing", () => {
  assert.equal(labelAnchorForGeometry(geometry({ exterior: [[0, 0], [1, 1]] })), null);
  assert.equal(labelAnchorForGeometry(geometry()), null);
});

// ---- placement ----

const measure = (text: string, size: number) => text.length * size * 0.55;
const candidate = (id: string, x: number, y: number, extra: Partial<LabelCandidate> = {}): LabelCandidate => ({
  id, kind: "component", text: id, priority: 1, x, y, radiusPx: 80, bounds: { x1: x - 80, y1: y - 40, x2: x + 80, y2: y + 40 }, fontSize: 12, fontWeight: 500, glyphWidth: 14, ...extra,
});
const options = { width: 800, height: 500, obstacles: [] as LabelRect[], maxLabels: 24, measure };
const overlaps = (a: LabelRect, b: LabelRect) => !(a.x2 <= b.x1 || a.x1 >= b.x2 || a.y2 <= b.y1 || a.y1 >= b.y2);

test("labels never overlap each other, and the higher priority one wins a collision", () => {
  const placed = placeLabels([candidate("low", 400, 250, { priority: 3 }), candidate("high", 405, 252, { priority: 1 }), candidate("far", 150, 100)], options);
  assert.deepEqual(placed.map((label) => label.id).sort(), ["far", "high"]);
  for (let i = 0; i < placed.length; i += 1) for (let j = i + 1; j < placed.length; j += 1) assert.equal(overlaps(placed[i].rect, placed[j].rect), false);
});

test("the FULL text box must stay inside the usable viewport, not only the anchor", () => {
  const placed = placeLabels([candidate("edge", 792, 250), candidate("top", 400, 4), candidate("ok", 400, 250)], options);
  assert.deepEqual(placed.map((label) => label.id), ["ok"]);
  for (const label of placed) assert.ok(label.rect.x1 >= 6 && label.rect.x2 <= 794 && label.rect.y1 >= 6 && label.rect.y2 <= 494);
});

test("labels avoid map controls and panels", () => {
  const control: LabelRect = { x1: 340, y1: 230, x2: 460, y2: 270 };
  const placed = placeLabels([candidate("under-control", 400, 250), candidate("clear", 600, 250)], { ...options, obstacles: [control] });
  assert.deepEqual(placed.map((label) => label.id), ["clear"]);
});

test("a component label needs a polygon that can hold it; an MPA name may sit just outside a small polygon instead", () => {
  const tiny = { radiusPx: 6, bounds: { x1: 394, y1: 244, x2: 406, y2: 256 } };
  assert.deepEqual(placeLabels([candidate("component", 400, 250, tiny)], options), []);
  const [mpa] = placeLabels([candidate("Napsan Seascape", 400, 250, { ...tiny, kind: "mpa", fontSize: 14, fontWeight: 600 })], options);
  assert.equal(mpa.placement, "below");
  assert.ok(mpa.rect.y1 >= 256, "below the polygon, not across it");
});

test("the density cap holds, and placement is deterministic regardless of input order", () => {
  const many = Array.from({ length: 40 }, (_, i) => candidate(`c${String(i).padStart(2, "0")}`, 60 + (i % 10) * 70, 60 + Math.floor(i / 10) * 110, { radiusPx: 34, bounds: { x1: 0, y1: 0, x2: 1, y2: 1 } }));
  const capped = placeLabels(many, { ...options, maxLabels: 8 });
  assert.equal(capped.length <= 8, true);
  const reversed = placeLabels([...many].reverse(), { ...options, maxLabels: 8 });
  assert.deepEqual(reversed.map((label) => label.id), capped.map((label) => label.id));
  assert.deepEqual(placeLabels(many, { ...options, maxLabels: 8 }), capped, "same input, same output: no flicker");
});

test("long names are shortened with an ellipsis (the full name stays in the details)", () => {
  assert.equal(shortenLabel("Coral Reef Fish Sanctuary of Barangay Santa Lourdes and the Adjacent Seagrass Meadows", 28).endsWith("…"), true);
  assert.equal(shortenLabel("Buffer Zone", 28), "Buffer Zone");
  const [label] = placeLabels([candidate("Coral Reef Fish Sanctuary of Barangay Santa Lourdes and the Adjacent Seagrass Meadows", 400, 250, { radiusPx: 150 })], options);
  assert.ok(label.text.length <= 28);
});

test("phones get fewer automatic labels than desktops", () => {
  assert.ok(maxAutomaticLabels(320) < maxAutomaticLabels(900));
  assert.ok(maxAutomaticLabels(900) < maxAutomaticLabels(1440));
});

test("every implemented component type has its own glyph shape, and unknown types fall back to a dot", () => {
  const types = ["reserve", "sanctuary", "fish-sanctuary", "zone", "reef", "island", "buffer"];
  assert.deepEqual(Object.keys(COMPONENT_TYPE_GLYPHS).sort(), [...types].sort());
  assert.equal(new Set(types.map(componentGlyphShape)).size, 7, "no two types share a shape");
  assert.equal(componentGlyphShape("core"), "dot");
  assert.equal(componentGlyphShape(undefined), "dot");
});

test("a component name does not repeat its MPA name on the map", () => {
  assert.equal(distinctComponentName("St. Paul Bay Marine Reserve — Whole Management Area", "St. Paul Bay Marine Reserve"), "Whole Management Area");
  assert.equal(distinctComponentName("Napsan South", "Napsan"), "South");
  assert.equal(distinctComponentName("Napsanity Zone", "Napsan"), "Napsanity Zone", "no word-boundary, no stripping");
  assert.equal(distinctComponentName("Core Sanctuary", "Bay Reserve"), "Core Sanctuary");
  assert.equal(distinctComponentName("Bay Reserve", "Bay Reserve"), "", "an identical name adds nothing");
});
