import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SUPPORTED_MPA_TYPES } from "../api/mpas.ts";
import { mapPublicMpa } from "../api/publicMpas.ts";
import { mapBoundaryDetail, mapSpatialComponent, type BoundaryDetailDto, type SpatialComponentDto } from "../api/spatial.ts";
import type { MPA } from "../data/mockData.ts";
import {
  MPA_CLASSIFICATION_STYLES,
  SELECTED_STROKE_SHADE,
  UNCLASSIFIED_MPA_STYLE,
  approximateRingArea,
  compareMpaComponentDrawOrder,
  getMpaComponentDepth,
  shadeMpaColor,
  getMpaClassificationColor,
  getMpaClassificationLegendEntries,
  getMpaClassificationStyle,
  getMpaComponentPolygonStyle,
  mpaClassificationLabel,
} from "./mpaClassificationStyle.ts";
import { getMpaComponentMapFeatures } from "./mpaComponentMap.ts";
import { projectMpaWithSpatialData } from "./operationalSpatial.ts";

// Established project palette (previously hard-coded in MapView/SimpleMapView).
const LEGACY_PALETTE = new Set(["#0ea5e9", "#14b8a6", "#22c55e", "#eab308"]);
const NEUTRAL = "#6b7280";

test("POL-03: classification labels are readable, keep stored values, and never relabel an unknown value as another classification", () => {
  assert.deepEqual(SUPPORTED_MPA_TYPES.map((type) => mpaClassificationLabel(type)),
    ["Locally Managed MPA", "NIPAS Protected Seascape", "Marine Sanctuary", "Marine Reserve"]);
  assert.equal(mpaClassificationLabel("Marine_Sanctuary"), "Marine Sanctuary", "same normalisation as the map styles");
  assert.equal(mpaClassificationLabel("buffer"), "Buffer Zone", "legacy values keep their historical label");
  assert.equal(mpaClassificationLabel("lagoon park"), "lagoon park (unrecognized classification)");
  assert.equal(mpaClassificationLabel(""), "Not recorded");
  assert.equal(mpaClassificationLabel(null), "Not recorded");
});

test("every supported MPA classification has a style from the established palette", () => {
  for (const type of SUPPORTED_MPA_TYPES) {
    const style = getMpaClassificationStyle(type);
    assert.notEqual(style, UNCLASSIFIED_MPA_STYLE, `${type} must not fall back to neutral`);
    assert.ok(LEGACY_PALETTE.has(style.color), `${type} must reuse an existing project color`);
  }
});

test("known classifications resolve to their canonical colors", () => {
  assert.equal(getMpaClassificationColor("marine sanctuary"), "#0ea5e9");
  assert.equal(getMpaClassificationColor("marine reserve"), "#14b8a6");
  assert.equal(getMpaClassificationColor("locally-managed"), "#22c55e");
  assert.equal(getMpaClassificationColor("nipas-seascape"), "#eab308");
  // Stored casing/separator variants resolve to the same classification.
  assert.equal(getMpaClassificationColor("Marine Reserve"), "#14b8a6");
  assert.equal(getMpaClassificationColor("marine_reserve"), "#14b8a6");
  assert.equal(getMpaClassificationColor("locally managed"), "#22c55e");
});

test("different current classifications are visually distinct", () => {
  const colors = SUPPORTED_MPA_TYPES.map(getMpaClassificationColor);
  assert.equal(new Set(colors).size, SUPPORTED_MPA_TYPES.length);
  assert.notEqual(getMpaClassificationColor("marine reserve"), getMpaClassificationColor("locally-managed"));
});

test("legacy zone-style values keep their original colors", () => {
  assert.equal(getMpaClassificationColor("core"), "#0ea5e9");
  assert.equal(getMpaClassificationColor("buffer"), "#14b8a6");
  assert.equal(getMpaClassificationColor("multiple-use"), "#22c55e");
  assert.equal(getMpaClassificationColor("fishery-reserve"), "#eab308");
});

test("null, empty and unsupported classifications use the neutral fallback, never a real class", () => {
  for (const value of [null, undefined, "", "   ", "unclassified", "coastal park", "reserve"]) {
    assert.equal(getMpaClassificationStyle(value), UNCLASSIFIED_MPA_STYLE, String(value));
    assert.equal(getMpaClassificationColor(value), NEUTRAL);
  }
});

test("legend rows come from the same mapping as polygons", () => {
  const entries = getMpaClassificationLegendEntries();
  assert.deepEqual(entries.slice(0, MPA_CLASSIFICATION_STYLES.length), [...MPA_CLASSIFICATION_STYLES]);
  for (const entry of entries.slice(0, -1)) {
    assert.equal(getMpaClassificationColor(entry.key), entry.color);
  }
  assert.equal(entries.at(-1), UNCLASSIFIED_MPA_STYLE);
});

/** True when `stroke` is `base` darkened toward black (same hue family). */
function isShadeOf(stroke: string, base: string): boolean {
  const channels = (hex: string) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
  const [r, g, b] = channels(base);
  const [sr, sg, sb] = channels(stroke);
  if (sr > r || sg > g || sb > b) return false;
  const ratio = (sg || 1) / (g || 1);
  return [sr / (r || 1), sb / (b || 1)].every((value) => Math.abs(value - ratio) < 0.05 || (value === 0));
}

test("shadeMpaColor darkens deterministically within the same hue", () => {
  assert.equal(shadeMpaColor("#14b8a6", 0), "#14b8a6");
  assert.equal(shadeMpaColor("#14b8a6", 1), "#000000");
  assert.equal(shadeMpaColor("#14b8a6", 0.45), shadeMpaColor("#14b8a6", 0.45));
  assert.ok(isShadeOf(shadeMpaColor("#14b8a6", 0.45), "#14b8a6"));
  assert.equal(shadeMpaColor("not-a-color", 0.5), "not-a-color");
});

test("top-level standalone Current keeps the base classification treatment (Lacson-style)", () => {
  const color = getMpaClassificationColor("locally-managed");
  const style = getMpaComponentPolygonStyle({ classificationColor: color, boundaryStatus: "current" });
  assert.equal(style.fillColor, color);
  assert.ok(isShadeOf(style.color, color));
  assert.equal(style.dashArray, undefined);
  assert.equal(style.fillOpacity, 0.4);
  assert.equal(style.weight, 2, "single-component MPAs must not become heavier");
});

test("parent with children gets a calmer fill; child gets a stronger, darker same-hue edge", () => {
  const color = getMpaClassificationColor("marine reserve");
  const standalone = getMpaComponentPolygonStyle({ classificationColor: color, role: "standalone" });
  const parent = getMpaComponentPolygonStyle({ classificationColor: color, role: "parent" });
  const child = getMpaComponentPolygonStyle({ classificationColor: color, role: "child" });
  for (const style of [parent, child]) {
    assert.equal(style.fillColor, color, "children never get unrelated colors");
    assert.ok(isShadeOf(style.color, color));
  }
  assert.ok(parent.fillOpacity < standalone.fillOpacity, "parent fill is calmer so children stay visible");
  assert.ok(child.fillOpacity > parent.fillOpacity, "child area reads denser than the parent around it");
  assert.ok(child.weight >= parent.weight);
  assert.ok(child.opacity > parent.opacity || child.opacity === 1);
  // Child outline is materially darker than the parent's outline, not a tiny opacity tweak.
  assert.ok(parseInt(child.color.slice(3, 5), 16) < parseInt(parent.color.slice(3, 5), 16) * 0.8);
});

test("Pending and Draft keep the classification color with distinct lifecycle treatment", () => {
  const color = getMpaClassificationColor("locally-managed");
  const pending = getMpaComponentPolygonStyle({ classificationColor: color, boundaryStatus: "pending" });
  const draft = getMpaComponentPolygonStyle({ classificationColor: color, boundaryStatus: "draft" });
  for (const style of [pending, draft]) {
    assert.equal(style.fillColor, color);
    assert.ok(isShadeOf(style.color, color));
    assert.notEqual(style.color, NEUTRAL);
    assert.ok(style.fillOpacity < 0.4);
  }
  assert.equal(pending.dashArray, "8 5");
  assert.equal(draft.dashArray, "3 5");
  assert.notEqual(pending.dashArray, draft.dashArray);
});

test("child Draft and Pending keep strong dashed edges distinguishable from a Current parent", () => {
  const color = getMpaClassificationColor("marine reserve");
  const parent = getMpaComponentPolygonStyle({ classificationColor: color, role: "parent", boundaryStatus: "current" });
  const draftChild = getMpaComponentPolygonStyle({ classificationColor: color, role: "child", boundaryStatus: "draft" });
  const pendingChild = getMpaComponentPolygonStyle({ classificationColor: color, role: "child", boundaryStatus: "pending" });
  const currentChild = getMpaComponentPolygonStyle({ classificationColor: color, role: "child", boundaryStatus: "current" });
  assert.equal(draftChild.dashArray, "3 5");
  assert.equal(pendingChild.dashArray, "8 5");
  assert.equal(parent.dashArray, undefined);
  for (const style of [draftChild, pendingChild]) {
    assert.equal(style.fillColor, color);
    assert.equal(style.color, currentChild.color, "lifecycle does not weaken the child edge color");
    assert.equal(style.weight, currentChild.weight);
    assert.equal(style.opacity, 1);
    assert.ok(style.fillOpacity < currentChild.fillOpacity, "lifecycle still reduces fill");
  }
});

test("selection adds a heavier, deeper same-hue outline and keeps the classification fill", () => {
  const color = getMpaClassificationColor("marine sanctuary");
  for (const role of ["standalone", "parent", "child"] as const) {
    for (const boundaryStatus of ["current", "pending", "draft"]) {
      const selected = getMpaComponentPolygonStyle({ classificationColor: color, role, boundaryStatus, selectedPart: true, emphasized: true });
      const idle = getMpaComponentPolygonStyle({ classificationColor: color, role, boundaryStatus });
      assert.equal(selected.fillColor, color);
      assert.equal(selected.color, shadeMpaColor(color, SELECTED_STROKE_SHADE));
      assert.ok(isShadeOf(selected.color, color), "selection is not a generic selection color");
      assert.ok(selected.weight > idle.weight);
      assert.ok(selected.fillOpacity > idle.fillOpacity);
      assert.equal(selected.dashArray, idle.dashArray, "selection must not erase lifecycle treatment");
    }
  }
});

test("unknown classification still gets safe neutral styling in every role", () => {
  const color = getMpaClassificationColor(null);
  for (const role of ["standalone", "parent", "child"] as const) {
    const style = getMpaComponentPolygonStyle({ classificationColor: color, role, boundaryStatus: "draft" });
    assert.equal(style.fillColor, NEUTRAL);
    assert.ok(isShadeOf(style.color, NEUTRAL));
  }
});

test("component depth follows the parent chain and is cycle-safe", () => {
  const parents = new Map<string, string | undefined>([
    ["main", undefined],
    ["martafe", "main"],
    ["nested", "martafe"],
    ["loop-a", "loop-b"],
    ["loop-b", "loop-a"],
  ]);
  assert.equal(getMpaComponentDepth("main", parents), 0);
  assert.equal(getMpaComponentDepth("martafe", parents), 1);
  assert.equal(getMpaComponentDepth("nested", parents), 2);
  assert.equal(getMpaComponentDepth(undefined, parents), 0);
  assert.ok(getMpaComponentDepth("loop-a", parents) <= 2);
});

test("draw order: parent below children, larger below smaller, selection never lifts a parent over its children", () => {
  const order = (entries: Array<{ name: string; depth: number; area: number; emphasis: number }>) =>
    [...entries].sort(compareMpaComponentDrawOrder).map((entry) => entry.name);
  const parent = { name: "Main Reserve", depth: 0, area: 100, emphasis: 0 };
  const martafe = { name: "Martafe", depth: 1, area: 2, emphasis: 0 };
  const peodat = { name: "Peodat", depth: 1, area: 5, emphasis: 0 };
  assert.deepEqual(order([martafe, parent, peodat]), ["Main Reserve", "Peodat", "Martafe"]);
  // Selecting the parent (emphasis 2) keeps it below its children.
  assert.equal(order([martafe, { ...parent, emphasis: 2 }, peodat])[0], "Main Reserve");
  // Selected sibling rises above other siblings in its band.
  assert.deepEqual(order([{ ...peodat, emphasis: 2 }, martafe, parent]).slice(-1), ["Peodat"]);
  // Overlapping distinct MPAs: the smaller top-level polygon is not buried by a larger one drawn later.
  const bigMpa = { name: "Big MPA", depth: 0, area: 80, emphasis: 0 };
  const smallMpa = { name: "Small MPA", depth: 0, area: 3, emphasis: 0 };
  assert.deepEqual(order([smallMpa, bigMpa]), ["Big MPA", "Small MPA"]);
  assert.equal(approximateRingArea([[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]), 4);
});

const componentDto: SpatialComponentDto = {
  component_id: "component-1",
  mpa_id: "mpa-1",
  name: "Main Reserve Boundary",
  component_type: "reserve",
  parent_component_id: null,
  display_order: 0,
  status: "active",
  retired_at: null,
  retirement_reason: null,
  establishing_ordinance: null,
};

const boundaryDto: BoundaryDetailDto = {
  boundary_version_id: "boundary-1",
  spatial_component_id: "component-1",
  status: "current",
  verification_status: "verified",
  effective_date: null,
  source_ordinance: null,
  declared_area_ha: null,
  reviewer_id: null,
  reviewer_name: null,
  reviewed_at: null,
  verification_note: null,
  source_checked: null,
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
  geometry: { type: "MultiPolygon", coordinates: [[[[118, 10], [119, 10], [119, 11], [118, 10]]]] },
};

function mpa(type: string): MPA {
  return {
    id: "mpa-1",
    name: "Example",
    type,
    ordinanceNumber: "",
    dateEstablished: "",
    area: 1,
    coordinates: [],
    barangay: "",
    status: "active",
    ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
  };
}

test("Staff (Current-only) projection retains classification metadata", () => {
  const projected = projectMpaWithSpatialData(
    mpa("marine reserve"),
    [mapSpatialComponent(componentDto)],
    { "component-1": mapBoundaryDetail(boundaryDto) },
  );
  assert.equal(projected.type, "marine reserve");
  assert.equal(getMpaClassificationColor(projected.type), "#14b8a6");
  assert.equal(getMpaComponentMapFeatures(projected).length, 1);
});

test("Admin recorded-boundary fallback (Pending/Draft) retains classification metadata", () => {
  for (const status of ["pending", "draft"] as const) {
    const projected = projectMpaWithSpatialData(
      mpa("locally-managed"),
      [mapSpatialComponent(componentDto)],
      { "component-1": mapBoundaryDetail({ ...boundaryDto, status, verification_status: "unreviewed" }) },
    );
    const [feature] = getMpaComponentMapFeatures(projected);
    assert.equal(projected.type, "locally-managed");
    assert.equal(feature.component?.boundaryVersions?.[0]?.status, status);
    const style = getMpaComponentPolygonStyle({
      classificationColor: getMpaClassificationColor(projected.type),
      boundaryStatus: feature.component?.boundaryVersions?.[0]?.status,
    });
    assert.equal(style.fillColor, "#22c55e");
    assert.ok(style.dashArray);
  }
});

test("Public projection retains classification metadata", () => {
  const mapped = mapPublicMpa({
    id: "c2d7250b-4003-4f91-a2d5-3f89eb3157d1",
    name: "Published MPA",
    mpa_type: "marine sanctuary",
    barangay: null,
    status: "active",
    date_established: null,
    public_description: null,
    public_history: null,
    area_ha: 1,
    geometry: { type: "MultiPolygon", coordinates: [[[[118, 10], [119, 10], [119, 11], [118, 10]]]] },
    spatial_components: [],
  } as Parameters<typeof mapPublicMpa>[0]);
  assert.equal(mapped.type, "marine sanctuary");
  assert.equal(getMpaClassificationColor(mapped.type), "#0ea5e9");
});

test("map surfaces use the central mapping instead of local palettes", () => {
  const simple = readFileSync(new URL("../components/SimpleMapView.tsx", import.meta.url), "utf8");
  const legacy = readFileSync(new URL("../components/MapView.tsx", import.meta.url), "utf8");
  assert.match(simple, /getMpaClassificationColor\(mpa\.type\)/);
  assert.match(simple, /getMpaClassificationLegendEntries\(\)/);
  assert.match(simple, /layer\.setStyle\(getMpaComponentPolygonStyle\(/);
  assert.match(simple, /role: record\.role/);
  assert.match(simple, /\.sort\(\(left, right\) => compareMpaComponentDrawOrder\(/);
  // Hover/selection no longer bring a layer to the front ad hoc (that left parents above children).
  assert.doesNotMatch(simple, /if \(selectedPart \|\| hoveredPart\) layer\.bringToFront\(\)/);
  assert.match(legacy, /getMpaClassificationColor\(mpa\.type\)/);
  for (const source of [simple, legacy]) {
    assert.doesNotMatch(source, /case ["']core["']/);
    assert.doesNotMatch(source, /#0ea5e9|#14b8a6/);
  }
});

test("an explicit stroke base (effectiveness colouring) drives the outline; the fill and every other default stay as they were", () => {
  const withBase = getMpaComponentPolygonStyle({ classificationColor: "#ddd6fe", strokeBase: "#8a7fb8", boundaryStatus: "current" });
  const without = getMpaComponentPolygonStyle({ classificationColor: "#ddd6fe", boundaryStatus: "current" });
  assert.equal(withBase.fillColor, "#ddd6fe");
  assert.equal(withBase.fillOpacity, without.fillOpacity);
  assert.notEqual(withBase.color, without.color);
  assert.equal(withBase.color, shadeMpaColor("#8a7fb8", 0.15));
});
