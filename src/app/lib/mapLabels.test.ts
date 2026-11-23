import assert from "node:assert/strict";
import test from "node:test";

import type { MpaSpatialGeometry } from "../data/mockData.ts";
import {
  COMPONENT_TYPE_GLYPHS,
  componentGlyphShape,
  labelAnchorForGeometry,
  maxAutomaticLabels,
  placeExternalLabels,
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
  assert.equal(shortenLabel("Coral Reef Fish Sanctuary of Barangay Santa Lourdes and the Adjacent Seagrass Meadows", 48).endsWith("…"), true);
  assert.equal(shortenLabel("Buffer Zone", 28), "Buffer Zone");
  const [label] = placeLabels([candidate("Coral Reef Fish Sanctuary of Barangay Santa Lourdes and the Adjacent Seagrass Meadows", 400, 250, { radiusPx: 150 })], options);
  assert.ok(label.text.length <= 48 && label.text.endsWith("…"));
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

test("Phase 2F-I-H: a component name that does not fit on one line breaks onto two (at the most even space) when the polygon is tall enough for that", () => {
  const spots = [{ x: 400, y: 250, fitWidth: 60, fitWidth2: 150 }];
  const [label] = placeLabels([candidate("component:wrap", 400, 250, { kind: "component", text: "Core Sanctuary of the Marine Reserve", radiusPx: 30, spots })], options);
  assert.ok(label, "the wrapped label is placed");
  assert.match(label.text, /^[^\n]+\n[^\n]+$/, "two lines");
  assert.equal(label.text.replace("\n", " "), "Core Sanctuary of the Marine Reserve", "nothing was cut or changed, only broken at a space");
  assert.ok(label.height > 25, "a two-line box");
});

test("Phase 2F-I-H: a name that fits neither on one line nor on two is not forced in (no overlap, no partial label)", () => {
  const spots = [{ x: 400, y: 250, fitWidth: 40, fitWidth2: 40 }];
  assert.deepEqual(placeLabels([candidate("component:tiny", 400, 250, { kind: "component", text: "Core Sanctuary of the Marine Reserve", radiusPx: 20, spots })], options), []);
});

test("Phase 2F-I-H: the SELECTED component's name may sit just outside its polygon, so it is always named on the map", () => {
  const bounds = { x1: 380, y1: 230, x2: 420, y2: 270 };
  const spots = [{ x: 400, y: 250, fitWidth: 30, fitWidth2: 30 }];
  const [label] = placeLabels([candidate("component:sel", 400, 250, { kind: "component", text: "Coral Reef Sanctuary", radiusPx: 15, spots, bounds, outside: true, priority: -2 })], options);
  assert.ok(label && label.placement !== "inside", "placed beside the polygon");
  const other = placeLabels([candidate("component:other", 400, 250, { kind: "component", text: "Coral Reef Sanctuary", radiusPx: 15, spots, bounds })], options);
  assert.deepEqual(other, [], "an unselected component that does not fit is not drawn outside");
});

// ---- Phase 2F-I-I: exterior component labels with leader lines ----
const rectOutline = (id: string, x1: number, y1: number, x2: number, y2: number) => ({ id, rings: [[[x1, y1], [x2, y1], [x2, y2], [x1, y2]] as Array<[number, number]>], bbox: { x1, y1, x2, y2 } });
const ext = (id: string, x: number, y: number, text: string, extra: Partial<import("./mapLabels.ts").ExternalLabelCandidate> = {}) => ({ id: `component:${id}`, text, priority: 1, x, y, radiusPx: 10, fontSize: 12, fontWeight: 500, glyphWidth: 14, allowedIds: [id, "parent"], ...extra });
const extOptions = (outlines: ReturnType<typeof rectOutline>[], extra: Record<string, unknown> = {}) => ({ width: 400, height: 400, obstacles: [] as LabelRect[], taken: [] as LabelRect[], outlines, measure, maxLabels: 20, ...extra });

test("Phase 2F-I-I: an exterior label sits outside its small component, its leader ends INSIDE that component, and the label is fully inside the map", () => {
  const outlines = [rectOutline("a", 190, 190, 210, 210)];
  const [label] = placeExternalLabels([ext("a", 200, 200, "Martafe Reef Sanctuary")], extOptions(outlines));
  assert.ok(label, "placed");
  assert.equal(label.placement, "external");
  assert.deepEqual([label.leader!.x2, label.leader!.y2], [200, 200], "the leader ends at the component's interior anchor");
  assert.ok(label.rect.x1 >= 6 && label.rect.y1 >= 6 && label.rect.x2 <= 394 && label.rect.y2 <= 394, "inside the map");
  assert.ok(label.leader!.x1 >= label.rect.x1 - 0.5 && label.leader!.x1 <= label.rect.x2 + 0.5 && label.leader!.y1 >= label.rect.y1 - 0.5 && label.leader!.y1 <= label.rect.y2 + 0.5, "the leader starts at the label's edge");
});

test("Phase 2F-I-I: a leader never passes over another component (only its own and its ancestors), and a label avoids covering other components when it can", () => {
  // a is hemmed in on three sides by siblings, open to the right
  const outlines = [
    rectOutline("a", 190, 190, 210, 210), rectOutline("up", 150, 120, 250, 185), rectOutline("down", 150, 215, 250, 280), rectOutline("left", 120, 120, 185, 280),
    rectOutline("parent", 100, 100, 300, 300),
  ];
  const [label] = placeExternalLabels([ext("a", 200, 200, "Core Sanctuary")], extOptions(outlines));
  assert.ok(label, "placed");
  const { leader } = label;
  for (let i = 0; i <= 40; i += 1) {
    const x = leader!.x1 + ((leader!.x2 - leader!.x1) * i) / 40;
    const y = leader!.y1 + ((leader!.y2 - leader!.y1) * i) / 40;
    for (const sibling of ["up", "down", "left"]) {
      const o = outlines.find((item) => item.id === sibling)!;
      assert.ok(!(x > o.bbox.x1 && x < o.bbox.x2 && y > o.bbox.y1 && y < o.bbox.y2), `the leader does not cross the ${sibling} component`);
    }
  }
  const sibling = (name: string) => outlines.find((item) => item.id === name)!.bbox;
  for (const name of ["up", "down", "left"]) assert.ok(label.rect.x2 <= sibling(name).x1 || label.rect.x1 >= sibling(name).x2 || label.rect.y2 <= sibling(name).y1 || label.rect.y1 >= sibling(name).y2, `the label does not cover the ${name} component`);
});

test("Phase 2F-I-I: when every route is blocked the component is NOT labelled, and the reason is reported", () => {
  const walls = [rectOutline("a", 195, 195, 205, 205), rectOutline("wall", 0, 0, 400, 190), rectOutline("wall2", 0, 210, 400, 400), rectOutline("wall3", 0, 190, 190, 210), rectOutline("wall4", 210, 190, 400, 210)];
  const diagnostics = new Map<string, string>();
  const placed = placeExternalLabels([ext("a", 200, 200, "Hemmed In Reef")], extOptions(walls, { diagnostics }));
  assert.deepEqual(placed, []);
  assert.match(diagnostics.get("component:a") ?? "", /leaderPassesOverOtherComponent|coversOtherComponent|leaderCross|otherLabel|outsideMap/);
});

test("Phase 2F-I-I: several exterior labels never overlap each other, a control, or each other's leaders", () => {
  const outlines = [rectOutline("a", 100, 150, 120, 170), rectOutline("b", 140, 150, 160, 170), rectOutline("c", 180, 150, 200, 170), rectOutline("parent", 80, 130, 240, 190)];
  const obstacles: LabelRect[] = [{ x1: 0, y1: 0, x2: 70, y2: 60 }];
  const labels = placeExternalLabels([ext("a", 110, 160, "Coral Reef Fish Sanctuary"), ext("b", 150, 160, "Mangrove Rehabilitation Area"), ext("c", 190, 160, "Seagrass Conservation Zone")], extOptions(outlines, { obstacles }));
  assert.ok(labels.length >= 2, `${labels.length} placed`);
  for (let i = 0; i < labels.length; i += 1) {
    for (const obstacle of obstacles) assert.ok(labels[i].rect.x2 <= obstacle.x1 || labels[i].rect.x1 >= obstacle.x2 || labels[i].rect.y2 <= obstacle.y1 || labels[i].rect.y1 >= obstacle.y2, "clear of the control");
    for (let j = i + 1; j < labels.length; j += 1) {
      const a = labels[i].rect;
      const b = labels[j].rect;
      assert.ok(a.x2 <= b.x1 || a.x1 >= b.x2 || a.y2 <= b.y1 || a.y1 >= b.y2, "labels do not overlap");
    }
  }
});

test("Phase 2F-I-I: the full official name is kept (uncut) on two or three lines when that is possible, and placement is deterministic", () => {
  const name = "Coral Reef Fish Sanctuary of Barangay Santa Lourdes and the Adjacent Seagrass Meadows";
  const outlines = [rectOutline("a", 190, 190, 210, 210)];
  const first = placeExternalLabels([ext("a", 200, 200, name)], extOptions(outlines));
  const second = placeExternalLabels([ext("a", 200, 200, name)], extOptions(outlines));
  assert.deepEqual(first, second, "same input, same output");
  assert.equal(first[0].text.replace(/\n/g, " "), name, "nothing was cut or changed, only broken at spaces");
  assert.ok(first[0].text.split("\n").length >= 2);
});
