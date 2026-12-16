import assert from "node:assert/strict";
import test from "node:test";
import type { MPA, MpaSpatialComponent } from "../data/mockData.ts";
import {
  analyzeMpaSpatialExtent,
  estimateMpaSpatialExtentAreaHa,
  estimateMpaSpatialComponentAreaHa,
  componentLabelFromDisplayOrder,
  createMpaSpatialComponentId,
  getMpaCompatiblePolygonArrays,
  getMpaSpatialComponents,
  projectSpatialComponentsToLegacyGeometry,
  validateMpaSpatialContainment,
  validateMpaSpatialGeometry,
  validateMpaSpatialComponents,
} from "./mpaSpatialComponents.ts";
import { getMpaComponentMapFeatures } from "./mpaComponentMap.ts";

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
  polygons: MpaSpatialComponent["geometry"]["polygons"] = [{
    exterior: [[118, 9], [119, 9], [118, 10], [118, 9]],
  }],
  changes: Partial<MpaSpatialComponent> = {},
): MpaSpatialComponent => ({
  id,
  mpaId: "mpa-1",
  displayOrder,
  geometry: { type: "MultiPolygon", polygons },
  ...changes,
});

test("component IDs remain attached to records when display order changes", () => {
  const a = component("component-a", 0);
  const b = component("component-b", 1);
  const reordered = [{ ...a, displayOrder: 1 }, { ...b, displayOrder: 0 }];
  assert.deepEqual(reordered.map((item) => item.id), ["component-a", "component-b"]);
  assert.deepEqual(validateMpaSpatialComponents("mpa-1", reordered), []);
  assert.match(validateMpaSpatialComponents("mpa-1", [a, { ...b, id: "component-a" }])[0], /Duplicate/);
  const generatedIds = [createMpaSpatialComponentId(), createMpaSpatialComponentId()];
  assert.ok(generatedIds.every((id) => id.length > 0));
  assert.notEqual(generatedIds[0], generatedIds[1]);
});

test("display-order labels derive A/B/C without becoming component identity", () => {
  assert.deepEqual([0, 1, 2, 25, 26].map(componentLabelFromDisplayOrder), ["A", "B", "C", "Z", "AA"]);
  assert.equal(componentLabelFromDisplayOrder(-1), undefined);
  assert.equal(component("legal-zone-A", 0).id, "legal-zone-A");
});

test("one explicit component projects to legacy coordinates", () => {
  const legacy = projectSpatialComponentsToLegacyGeometry([component("stable-id", 0)]);
  assert.deepEqual(legacy?.coordinates, [[9, 118], [9, 119], [10, 118], [9, 118]]);
  assert.equal(legacy?.multiPolygonRings?.length, 1);
});

test("several simple components project their exteriors in display order", () => {
  const first = component("b", 1, [{ exterior: [[120, 9], [121, 9], [120, 10]] }]);
  const second = component("a", 0);
  const projected = projectSpatialComponentsToLegacyGeometry([first, second]);
  assert.deepEqual(projected?.coordinates, [[9, 118], [9, 119], [10, 118], [9, 118]]);
  assert.deepEqual(projected?.multiPolygonRings, [
    [[9, 118], [9, 119], [10, 118], [9, 118]],
    [[9, 120], [9, 121], [10, 120]],
  ]);
});

test("nested components remain stored but do not expand the MPA extent projection or area", () => {
  const reserve = component("reserve", 0);
  const sanctuary = component("sanctuary", 1, [{
    exterior: [[118.2, 9.2], [118.3, 9.2], [118.2, 9.3]],
  }], { parentComponentId: "reserve" });

  assert.deepEqual(validateMpaSpatialComponents("mpa-1", [reserve, sanctuary]), []);
  assert.equal(estimateMpaSpatialExtentAreaHa([reserve, sanctuary]), estimateMpaSpatialComponentAreaHa(reserve));
  assert.equal(projectSpatialComponentsToLegacyGeometry([reserve, sanctuary])?.multiPolygonRings?.length, 1);
  assert.equal(getMpaCompatiblePolygonArrays(makeMpa({ spatialComponents: [reserve, sanctuary] })).length, 1);
});

test("retired components remain historical but are excluded from extent and compatibility geometry", () => {
  const active = component("active", 0);
  const retiredTopLevel = component("retired-top-level", 1, undefined, { status: "retired" });
  const retiredChild = component("retired-child", 2, undefined, {
    parentComponentId: "active",
    status: "retired",
  });
  const onlyActiveArea = estimateMpaSpatialComponentAreaHa(active);

  assert.equal(estimateMpaSpatialExtentAreaHa([active, retiredTopLevel, retiredChild]), onlyActiveArea);
  assert.equal(estimateMpaSpatialExtentAreaHa([retiredTopLevel]), 0);
  assert.deepEqual(projectSpatialComponentsToLegacyGeometry([active, retiredTopLevel])?.multiPolygonRings?.length, 1);
  assert.deepEqual(getMpaCompatiblePolygonArrays(makeMpa({ spatialComponents: [active, retiredTopLevel] })).length, 1);
  assert.equal(getMpaComponentMapFeatures(makeMpa({ spatialComponents: [active, retiredTopLevel, retiredChild] }))
    .some((feature) => feature.componentId === "retired-top-level" || feature.componentId === "retired-child"), false);
});

test("component parent references reject missing parents, self-links, and cycles", () => {
  const a = component("a", 0);
  const b = component("b", 1, undefined, { parentComponentId: "a" });
  assert.match(validateMpaSpatialComponents("mpa-1", [{ ...b, parentComponentId: "missing" }])[0], /does not exist/);
  assert.match(validateMpaSpatialComponents("mpa-1", [{ ...a, parentComponentId: "a" }])[0], /own parent/);
  assert.ok(validateMpaSpatialComponents("mpa-1", [
    { ...a, parentComponentId: "b" },
    b,
  ]).some((error) => /cycle/.test(error)));
  assert.match(validateMpaSpatialComponents("mpa-1", [
    { ...a, status: "retired" },
    b,
  ])[0], /retired parent/);
});

test("legacy one-polygon MPA gets an unresolved, non-persisted compatibility projection", () => {
  const mpa = makeMpa();
  const before = structuredClone(mpa);
  const projected = getMpaSpatialComponents(mpa);
  assert.equal(projected.length, 1);
  assert.equal(projected[0].compatibility?.status, "unresolved");
  assert.equal(projected[0].compatibility?.interpretation, "single-unclassified-polygon");
  assert.deepEqual(getMpaCompatiblePolygonArrays(mpa), [mpa.coordinates]);
  assert.equal(mpa.spatialComponents, undefined);
  assert.deepEqual(mpa, before);
});

test("legacy multi-rings remain renderable but project as one ambiguous unresolved component", () => {
  const mpa = makeMpa({
    multiPolygonRings: [
      [[9, 118], [9, 119], [10, 118]],
      [[11, 120], [11, 121], [12, 120]],
    ],
  });
  const projected = getMpaSpatialComponents(mpa);
  assert.equal(projected.length, 1);
  assert.equal(projected[0].compatibility?.interpretation, "ambiguous-multiple-rings");
  assert.equal(projected[0].name, undefined);
  assert.equal(projected[0].componentType, undefined);
  assert.equal(projected[0].sourceOrdinanceId, undefined);
  assert.equal(getMpaCompatiblePolygonArrays(mpa).length, 2);
});

test("components retain independent coordinate-source metadata", () => {
  const dd = { coordinateSourceType: "geographic-decimal" as const, crsVerification: "verified" as const, verification: "verified" as const, points: [] };
  const dms = { coordinateSourceType: "geographic-dms" as const, crsVerification: "verified" as const, verification: "reviewed" as const, points: [] };
  const components = [
    component("dd", 0, undefined, { coordinateSource: dd }),
    component("dms", 1, undefined, { coordinateSource: dms }),
  ];
  assert.equal(components[0].coordinateSource?.coordinateSourceType, "geographic-decimal");
  assert.equal(components[1].coordinateSource?.coordinateSourceType, "geographic-dms");
});

// Estimates are offered for polygons up to ~110 km across (real MPAs are far smaller), so these fixtures use ~11 km triangles.
test("component area is estimated independently in hectares", () => {
  const first = estimateMpaSpatialComponentAreaHa(component("a", 0, [{ exterior: [[118, 9], [118.1, 9], [118, 9.1], [118, 9]] }]));
  const second = estimateMpaSpatialComponentAreaHa(component("b", 1, [{ exterior: [[118, 9], [118.05, 9], [118, 9.05]] }]));
  assert.ok(first !== undefined && first > 0);
  assert.ok(second !== undefined && second > 0);
  assert.notEqual(first, second);
  const withHole = component("hole", 0, [{
    exterior: [[118, 9], [118.1, 9], [118, 9.1], [118, 9]],
    holes: [[[118.02, 9.02], [118.03, 9.02], [118.02, 9.03], [118.02, 9.02]]],
  }]);
  const holeArea = estimateMpaSpatialComponentAreaHa(withHole);
  assert.ok(holeArea !== undefined && holeArea < first!);
});

test("MPA extent is the geometric union of overlapping top-level components", () => {
  const first = component("first", 0, [{ exterior: [[118, 9], [118.1, 9], [118, 9.1], [118, 9]] }]);
  const overlapping = component("overlapping", 1, [{
    exterior: [[118.05, 9], [118.15, 9], [118.05, 9.1], [118.05, 9]],
  }]);
  const componentSum = estimateMpaSpatialComponentAreaHa(first)! + estimateMpaSpatialComponentAreaHa(overlapping)!;
  const result = analyzeMpaSpatialExtent([first, overlapping]);
  assert.ok(result.estimateAreaHa !== undefined && result.estimateAreaHa < componentSum);
  assert.match(result.warnings[0], /overlaps/);
  assert.deepEqual(result.errors, []);
});

test("identical top-level components are diagnosed as duplicates and not double-counted", () => {
  const first = component("first", 0);
  const duplicate = component("duplicate", 1);
  const result = analyzeMpaSpatialExtent([first, duplicate]);
  assert.equal(result.estimateAreaHa, estimateMpaSpatialComponentAreaHa(first));
  assert.match(result.warnings[0], /duplicates/);
});

test("geometry validation accepts unclosed valid rings without mutating stored coordinates", () => {
  const unclosed = component("unclosed", 0, [{
    exterior: [[118, 9], [118.1, 9], [118, 9.1]],
  }]);
  const before = structuredClone(unclosed.geometry);
  assert.deepEqual(validateMpaSpatialGeometry(unclosed.geometry), []);
  assert.ok(estimateMpaSpatialComponentAreaHa(unclosed) !== undefined);
  assert.deepEqual(unclosed.geometry, before);
});

test("geometry validation rejects self-intersections and invalid coordinate ranges", () => {
  const bowtie = component("bowtie", 0, [{
    exterior: [[118, 9], [119, 10], [118, 10], [119, 9], [118, 9]],
  }]);
  const outOfRange = component("out-of-range", 0, [{
    exterior: [[181, 9], [182, 9], [181, 10]],
  }]);
  assert.ok(validateMpaSpatialGeometry(bowtie.geometry).length > 0);
  assert.ok(validateMpaSpatialGeometry(outOfRange.geometry).length > 0);
  assert.equal(estimateMpaSpatialComponentAreaHa(bowtie), undefined);
  assert.equal(estimateMpaSpatialExtentAreaHa([outOfRange]), undefined);
});

test("child containment allows boundary contact and rejects area outside parent", () => {
  const parent = component("parent", 0, [{
    exterior: [[118, 9], [119, 9], [119, 10], [118, 10], [118, 9]],
  }]);
  const touchingChild = component("touching-child", 1, [{
    exterior: [[118.2, 9], [118.4, 9], [118.2, 9.2], [118.2, 9]],
  }], { parentComponentId: "parent" });
  const outsideChild = component("outside-child", 2, [{
    exterior: [[119, 9], [119.2, 9], [119, 9.2], [119, 9]],
  }], { parentComponentId: "parent" });
  assert.deepEqual(validateMpaSpatialContainment([parent, touchingChild]), []);
  assert.match(validateMpaSpatialContainment([parent, outsideChild])[0], /extends outside/);
});

test("parent holes are excluded from child containment", () => {
  const parent = component("parent", 0, [{
    exterior: [[118, 9], [119, 9], [119, 10], [118, 10], [118, 9]],
    holes: [[[118.3, 9.3], [118.5, 9.3], [118.5, 9.5], [118.3, 9.5], [118.3, 9.3]]],
  }]);
  const child = component("child", 1, [{
    exterior: [[118.35, 9.35], [118.4, 9.35], [118.35, 9.4], [118.35, 9.35]],
  }], { parentComponentId: "parent" });
  assert.match(validateMpaSpatialContainment([parent, child])[0], /extends outside/);
});

test("legacy records need no migration and explicit topology with holes is not flattened", () => {
  const legacy = makeMpa();
  const before = structuredClone(legacy);
  assert.deepEqual(getMpaCompatiblePolygonArrays(legacy), [legacy.coordinates]);
  assert.deepEqual(legacy, before);
  const withHole = component("hole", 0, [{
    exterior: [[118, 9], [119, 9], [118, 10]],
    holes: [[[118.2, 9.2], [118.3, 9.2], [118.2, 9.3]]],
  }]);
  assert.deepEqual(getMpaCompatiblePolygonArrays({ ...legacy, spatialComponents: [withHole] }), []);
  assert.equal(projectSpatialComponentsToLegacyGeometry([withHole]), undefined);
});

test("source ordinance association does not mutate geometry or create legal relationships", () => {
  const spatial = component("component-a", 0, undefined, { sourceOrdinanceId: "ordinance-a" });
  const geometryBefore = structuredClone(spatial.geometry);
  assert.equal(spatial.sourceOrdinanceId, "ordinance-a");
  assert.deepEqual(spatial.geometry, geometryBefore);
  assert.equal("relationships" in spatial, false);
});
