import assert from "node:assert/strict";
import test from "node:test";
import type { MPA, MpaBoundaryVersion, MpaSpatialComponent } from "../data/mockData.ts";
import { componentLabelFromDisplayOrder } from "./mpaSpatialComponents.ts";
import {
  clearMapSelection,
  componentFocusPositions,
  getExplicitMpaSpatialComponent,
  getMpaComponentMapFeatures,
  selectComponentOnMap,
  selectMpaOnMap,
} from "./mpaComponentMap.ts";

const makeMpa = (changes: Partial<MPA> = {}): MPA => ({
  id: "mpa-1",
  name: "Test MPA",
  type: "core",
  ordinanceNumber: "ORD-1",
  dateEstablished: "2020-01-01",
  area: 12,
  coordinates: [[9, 118], [9, 119], [10, 118], [9, 118]],
  barangay: "Test",
  status: "active",
  ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
  ...changes,
});

const component = (
  id: string,
  displayOrder: number,
  longitude: number,
  changes: Partial<MpaSpatialComponent> = {},
): MpaSpatialComponent => ({
  id,
  mpaId: "mpa-1",
  displayOrder,
  geometry: {
    type: "MultiPolygon",
    polygons: [
      { exterior: [[longitude, 9], [longitude + 0.01, 9], [longitude, 9.01]] },
      { exterior: [[longitude + 1, 9], [longitude + 1.01, 9], [longitude + 1, 9.01]] },
    ],
  },
  ...changes,
});

test("selecting a component also selects its parent MPA", () => {
  assert.deepEqual(selectComponentOnMap(clearMapSelection(), "mpa-1", "component-b"), {
    selectedMpaId: "mpa-1",
    selectedComponentId: "component-b",
  });
});

test("selecting another component within an MPA retains the MPA selection", () => {
  const first = selectComponentOnMap(clearMapSelection(), "mpa-1", "component-a");
  assert.deepEqual(selectComponentOnMap(first, "mpa-1", "component-b"), {
    selectedMpaId: "mpa-1",
    selectedComponentId: "component-b",
  });
});

test("selecting another MPA clears the previous component selection", () => {
  const first = selectComponentOnMap(clearMapSelection(), "mpa-1", "component-a");
  assert.deepEqual(selectMpaOnMap(first, "mpa-2"), {
    selectedMpaId: "mpa-2",
    selectedComponentId: null,
  });
});

test("labels derive from display order independently of component IDs", () => {
  const components = [component("reef-c", 2, 118), component("reserve-a", 0, 119), component("sanctuary-b", 1, 120)];
  const ordered = [...components].sort((a, b) => a.displayOrder - b.displayOrder);
  assert.deepEqual(ordered.map((item) => componentLabelFromDisplayOrder(item.displayOrder)), ["A", "B", "C"]);
  assert.deepEqual(ordered.map((item) => item.id), ["reserve-a", "sanctuary-b", "reef-c"]);
  assert.deepEqual(components.map((item) => item.id), ["reef-c", "reserve-a", "sanctuary-b"]);
});

test("every polygon part carries the same stable component identity", () => {
  const part = component("stable-multipolygon", 0, 118);
  const features = getMpaComponentMapFeatures(makeMpa({ spatialComponents: [part] }));
  assert.equal(features.length, 2);
  assert.deepEqual(features.map((feature) => feature.componentId), ["stable-multipolygon", "stable-multipolygon"]);
  assert.deepEqual(features.map((feature) => feature.mpaId), ["mpa-1", "mpa-1"]);
});

test("child components render as selectable map features without changing MPA extent", () => {
  const parent = component("reserve", 0, 118);
  const child = component("sanctuary", 1, 119, { parentComponentId: "reserve" });
  const mpa = makeMpa({ spatialComponents: [parent, child] });
  const features = getMpaComponentMapFeatures(mpa);
  assert.equal(features.length, 4);
  assert.ok(features.some((feature) => feature.componentId === "sanctuary" && feature.parentComponentId === "reserve"));
  assert.equal(mpa.area, 12);
});

test("retired components are excluded from active map features and focus selection", () => {
  const retired = component("retired", 0, 118, { status: "retired" });
  const mpa = makeMpa({ spatialComponents: [retired] });
  assert.deepEqual(getMpaComponentMapFeatures(mpa), []);
  assert.equal(getExplicitMpaSpatialComponent(mpa, "retired"), undefined);
});

test("panel focus resolves the selected explicit component and all its polygon parts", () => {
  const selected = component("focus-me", 1, 119);
  const found = getExplicitMpaSpatialComponent(makeMpa({ spatialComponents: [selected] }), "focus-me");
  assert.ok(found);
  assert.equal(componentFocusPositions(found!).length, 6);
  assert.deepEqual(componentFocusPositions(found!)[0], [9, 119]);
});

test("legacy compatibility geometry renders without component labels or persistent identities", () => {
  const legacy = makeMpa({
    multiPolygonRings: [
      [[9, 118], [9, 119], [10, 118]],
      [[11, 120], [11, 121], [12, 120]],
    ],
  });
  const before = structuredClone(legacy);
  const features = getMpaComponentMapFeatures(legacy);
  assert.equal(features.length, 2);
  assert.ok(features.every((feature) => feature.componentId === undefined && feature.displayOrder === undefined));
  assert.deepEqual(legacy, before);
});

test("map features use only the current boundary version geometry", () => {
  const historical: MpaBoundaryVersion = {
    id: "version-old",
    spatialComponentId: "versioned-component",
    geometry: { type: "MultiPolygon", polygons: [{ exterior: [[124, 9], [124.01, 9], [124, 9.01]] }] },
    status: "historical",
  };
  const current: MpaBoundaryVersion = {
    id: "version-current",
    spatialComponentId: "versioned-component",
    geometry: { type: "MultiPolygon", polygons: [{ exterior: [[123, 9], [123.01, 9], [123, 9.01]] }] },
    status: "current",
  };
  const versioned = component("versioned-component", 0, 118, {
    boundaryVersions: [historical, current],
  });
  const features = getMpaComponentMapFeatures(makeMpa({ spatialComponents: [versioned] }));
  assert.equal(features.length, 1);
  assert.deepEqual(features[0].polygon.exterior[0], [123, 9]);
});

test("component focus uses current boundary-version coordinates", () => {
  const currentGeometry = { type: "MultiPolygon" as const, polygons: [{ exterior: [[123, 9], [123.01, 9], [123, 9.01]] as [number, number][] }] };
  const versioned = component("versioned-component", 0, 118, {
    boundaryVersions: [{
      id: "version-current",
      spatialComponentId: "versioned-component",
      geometry: currentGeometry,
      status: "current",
    }],
  });
  const selected = getExplicitMpaSpatialComponent(makeMpa({ spatialComponents: [versioned] }), "versioned-component");
  assert.ok(selected);
  assert.deepEqual(componentFocusPositions(selected!)[0], [9, 123]);
});

test("component map features preserve polygon holes", () => {
  const polygonWithHole = component("lagoon", 0, 118, {
    geometry: {
      type: "MultiPolygon",
      polygons: [{
        exterior: [[118, 9], [118.02, 9], [118, 9.02]],
        holes: [[[118.005, 9.005], [118.01, 9.005], [118.005, 9.01]]],
      }],
    },
  });
  const [feature] = getMpaComponentMapFeatures(makeMpa({ spatialComponents: [polygonWithHole] }));
  assert.deepEqual(feature.polygon.holes, polygonWithHole.geometry.polygons[0].holes);
});

test("component IDs remain attached to their geometry after display-order changes", () => {
  const first = component("first", 1, 118);
  const second = component("second", 0, 120);
  const features = getMpaComponentMapFeatures(makeMpa({ spatialComponents: [first, second] }));
  assert.deepEqual(features.map((feature) => [feature.componentId, feature.polygon.exterior[0][0]]), [
    ["second", 120],
    ["second", 121],
    ["first", 118],
    ["first", 119],
  ]);
});

test("rendering component features does not persist compatibility projections or mutate MPA data", () => {
  const mpa = makeMpa({ spatialComponents: [component("component-a", 0, 118)] });
  const before = structuredClone(mpa);
  getMpaComponentMapFeatures(mpa);
  assert.deepEqual(mpa, before);
});
