import assert from "node:assert/strict";
import test from "node:test";
import type { MPA, MpaSpatialComponent } from "../data/mockData.ts";
import { COMPONENT_TYPE_GLYPHS } from "./mapLabels.ts";
import { EMPTY_MAP_LEGEND_DATA, summarizeMapLegendData } from "./mapLegendData.ts";
import { getMpaClassificationColor } from "./mpaClassificationStyle.ts";
import {
  COMPONENT_TYPE_NOT_RECORDED_STYLE,
  SPATIAL_COMPONENT_TYPE_STYLES,
  SUPPORTED_SPATIAL_COMPONENT_TYPES,
  UNRECOGNIZED_COMPONENT_TYPE_STYLE,
  getSpatialComponentTypeLegendEntries,
  getSpatialComponentTypeStyle,
  spatialComponentTypeLabel,
} from "./spatialComponentTypes.ts";

const APPROVED_ORDER: string[] = ["sanctuary", "fish-sanctuary", "reserve", "reef", "zone", "buffer", "island"];

test("POL-02 D4: the seven supported component types use the approved palette and keep their glyphs", () => {
  assert.equal(SUPPORTED_SPATIAL_COMPONENT_TYPES.length, 7);
  assert.deepEqual(
    [...SUPPORTED_SPATIAL_COMPONENT_TYPES].sort((left, right) => APPROVED_ORDER.indexOf(left) - APPROVED_ORDER.indexOf(right))
      .map((type) => [type, SPATIAL_COMPONENT_TYPE_STYLES[type].color, SPATIAL_COMPONENT_TYPE_STYLES[type].glyph]),
    [
      ["sanctuary", "#1d4ed8", "diamond"],
      ["fish-sanctuary", "#0891b2", "triangle"],
      ["reserve", "#0f766e", "square"],
      ["reef", "#db2777", "hexagon"],
      ["zone", "#d97706", "ring"],
      ["buffer", "#facc15", "bar"],
      ["island", "#92400e", "circle"],
    ],
  );
  assert.equal(UNRECOGNIZED_COMPONENT_TYPE_STYLE.color, "#57534e");
  assert.equal(COMPONENT_TYPE_NOT_RECORDED_STYLE.color, "#a8a29e");
  const all = [...Object.values(SPATIAL_COMPONENT_TYPE_STYLES), UNRECOGNIZED_COMPONENT_TYPE_STYLE, COMPONENT_TYPE_NOT_RECORDED_STYLE];
  assert.equal(new Set(all.map((style) => style.color)).size, all.length, "every row has its own colour");
  const glyphs = Object.values(SPATIAL_COMPONENT_TYPE_STYLES).map((style) => style.glyph);
  assert.equal(new Set(glyphs).size, glyphs.length, "every supported type has its own glyph, so colour is never the only cue");
  // the map-label glyphs are read from the same table
  for (const type of SUPPORTED_SPATIAL_COMPONENT_TYPES) assert.equal(COMPONENT_TYPE_GLYPHS[type], SPATIAL_COMPONENT_TYPE_STYLES[type].glyph);
});

test("POL-02: the colour is chosen from the stored type only, never from the component name", () => {
  assert.equal(getSpatialComponentTypeStyle("sanctuary"), SPATIAL_COMPONENT_TYPE_STYLES.sanctuary);
  assert.equal(getSpatialComponentTypeStyle("fish-sanctuary"), SPATIAL_COMPONENT_TYPE_STYLES["fish-sanctuary"]);
  // an unknown stored value is kept as unrecognized; it is not guessed into a supported type
  for (const value of ["Sanctuary", "fish sanctuary", "marine sanctuary", "wetland", "toString", "__proto__"]) {
    assert.equal(getSpatialComponentTypeStyle(value), UNRECOGNIZED_COMPONENT_TYPE_STYLE, value);
  }
  for (const value of [undefined, null, "", "   "]) {
    assert.equal(getSpatialComponentTypeStyle(value), COMPONENT_TYPE_NOT_RECORDED_STYLE, String(value));
  }
  assert.equal(spatialComponentTypeLabel("sanctuary"), "Marine Sanctuary");
  assert.equal(spatialComponentTypeLabel("wetland_patch"), "Wetland Patch", "an unknown value stays readable as written");
});

test("POL-02 D6: the component legend is the seven types, plus a fallback row only when the map has that case", () => {
  const keys = (entries: ReturnType<typeof getSpatialComponentTypeLegendEntries>) => entries.map((entry) => entry.key);
  assert.deepEqual(keys(getSpatialComponentTypeLegendEntries()), [...SUPPORTED_SPATIAL_COMPONENT_TYPES]);
  assert.deepEqual(keys(getSpatialComponentTypeLegendEntries({ unrecognized: true, notRecorded: true })), [...SUPPORTED_SPATIAL_COMPONENT_TYPES, "unrecognized", "not-recorded"]);
  assert.deepEqual(keys(getSpatialComponentTypeLegendEntries({ notRecorded: true })).slice(-1), ["not-recorded"]);
});

test("POL-02: a component-type colour is never confused with a whole-MPA classification colour", () => {
  const classificationColors = new Set(["locally-managed", "nipas-seascape", "marine sanctuary", "marine reserve", "core", "buffer", "multiple-use", "fishery-reserve"].map(getMpaClassificationColor));
  for (const style of Object.values(SPATIAL_COMPONENT_TYPE_STYLES)) assert.ok(!classificationColors.has(style.color), style.key);
});

const makeMpa = (id: string, type: string, components: Array<Partial<MpaSpatialComponent>> | null): MPA => ({
  id,
  name: id,
  type,
  ordinanceNumber: "",
  dateEstablished: "",
  area: 1,
  coordinates: [[9, 118], [9, 118.01], [9.01, 118], [9, 118]],
  barangay: "",
  status: "active",
  ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
  ...(components
    ? {
      spatialComponents: components.map((component, index) => ({
        id: `${id}-c${index}`,
        mpaId: id,
        displayOrder: index,
        geometry: { type: "MultiPolygon", polygons: [{ exterior: [[118 + index, 9], [118.01 + index, 9], [118 + index, 9.01]] }] },
        ...component,
      }) as MpaSpatialComponent),
    }
    : {}),
});

test("POL-01/02: legend data is read from the drawn polygons: classifications present, unrecognized and not-recorded types", () => {
  assert.deepEqual(summarizeMapLegendData([]), EMPTY_MAP_LEGEND_DATA);
  const typed = makeMpa("typed", "locally-managed", [{ componentType: "reserve" }, { componentType: "sanctuary" }]);
  assert.deepEqual(summarizeMapLegendData([typed]), { classificationValues: ["locally-managed"], hasUnrecognizedComponentType: false, hasComponentTypeNotRecorded: false });
  const legacyBoundary = makeMpa("legacy", "marine sanctuary", null);
  const unknownType = makeMpa("unknown", "buffer", [{ componentType: "wetland" }]);
  assert.deepEqual(summarizeMapLegendData([typed, legacyBoundary, unknownType]), {
    classificationValues: ["buffer", "locally-managed", "marine sanctuary"],
    hasUnrecognizedComponentType: true,
    hasComponentTypeNotRecorded: true,
  });
  // an MPA with nothing drawn adds nothing to the legend
  const nothingDrawn = { ...makeMpa("empty", "marine reserve", null), coordinates: [] };
  assert.deepEqual(summarizeMapLegendData([nothingDrawn]), EMPTY_MAP_LEGEND_DATA);
});
