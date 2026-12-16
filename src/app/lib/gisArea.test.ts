import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { MpaSpatialGeometry } from "../data/mockData.ts";
import {
  ESTIMATE_ABSOLUTE_TOLERANCE_HA,
  ESTIMATE_RELATIVE_TOLERANCE,
  estimateGeometryAreaHa,
  estimateMultiPolygonCoordinatesAreaHa,
  gisAreaFromApi,
  gisGeometryKey,
} from "./gisArea.ts";

// PostGIS ST_Area(geometry::geography)/10000 references (WGS84 ellipsoid), measured on literal geometries; see the fixture header.
const reference = JSON.parse(readFileSync(new URL("../test-fixtures/areaReference.json", import.meta.url), "utf8")) as {
  measuredWith: string;
  cases: Array<{ name: string; geometry: { type: "Polygon" | "MultiPolygon"; coordinates: unknown }; postgisAreaHa: number }>;
};
const polygonsOf = (geometry: { type: string; coordinates: unknown }) =>
  (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates) as number[][][][];
const withinTolerance = (estimate: number, postgis: number) =>
  Math.abs(estimate - postgis) <= Math.max(ESTIMATE_RELATIVE_TOLERANCE * postgis, ESTIMATE_ABSOLUTE_TOLERANCE_HA);

test("A11 every reference geometry is estimated within max(1e-5 relative, 1e-6 ha) of PostGIS (numeric comparison)", () => {
  assert.equal(reference.cases.length, 37);
  let worst = 0;
  for (const item of reference.cases) {
    const estimate = estimateMultiPolygonCoordinatesAreaHa(polygonsOf(item.geometry));
    assert.ok(estimate, item.name);
    assert.ok(Number.isFinite(estimate.areaHa), item.name);
    assert.ok(withinTolerance(estimate.areaHa, item.postgisAreaHa), `${item.name}: ${estimate.areaHa} vs ${item.postgisAreaHa}`);
    worst = Math.max(worst, Math.abs(estimate.areaHa - item.postgisAreaHa) / item.postgisAreaHa);
  }
  assert.ok(worst < 1e-5, `worst relative error ${worst}`);
});

test("A11 real MPA geometries are far inside the tolerance and inside the tested envelope", () => {
  for (const item of reference.cases.filter((candidate) => candidate.name.startsWith("real: "))) {
    const estimate = estimateMultiPolygonCoordinatesAreaHa(polygonsOf(item.geometry))!;
    assert.equal(estimate.accuracy, "within-tolerance", item.name);
    assert.ok(Math.abs(estimate.areaHa - item.postgisAreaHa) / item.postgisAreaHa <= 1e-7, item.name);
  }
});

const square = (centreLat: number, sizeKm: number, centreLon = 118.7): number[][][][] => {
  const dLat = sizeKm / 2 / 111.32;
  const dLon = sizeKm / 2 / (111.32 * Math.cos((centreLat * Math.PI) / 180));
  return [[[
    [centreLon - dLon, centreLat - dLat], [centreLon + dLon, centreLat - dLat], [centreLon + dLon, centreLat + dLat],
    [centreLon - dLon, centreLat + dLat], [centreLon - dLon, centreLat - dLat],
  ]]];
};

test("A11 envelope: outside 4-14°N or above ~50 km per polygon the estimate is labelled approximate; above ~110 km it is not offered", () => {
  assert.equal(estimateMultiPolygonCoordinatesAreaHa(square(9.7, 5))?.accuracy, "within-tolerance");
  assert.equal(estimateMultiPolygonCoordinatesAreaHa(square(4.1, 5))?.accuracy, "within-tolerance");
  assert.equal(estimateMultiPolygonCoordinatesAreaHa(square(13.9, 5))?.accuracy, "within-tolerance");
  assert.equal(estimateMultiPolygonCoordinatesAreaHa(square(3, 5))?.accuracy, "approximate");
  assert.equal(estimateMultiPolygonCoordinatesAreaHa(square(15, 5))?.accuracy, "approximate");
  assert.equal(estimateMultiPolygonCoordinatesAreaHa(square(9.7, 80))?.accuracy, "approximate");
  assert.equal(estimateMultiPolygonCoordinatesAreaHa(square(9.7, 150)), undefined);
  // Crossing the antimeridian is not supported.
  assert.equal(estimateMultiPolygonCoordinatesAreaHa([[[[179.9, 9], [-179.9, 9], [-179.9, 9.1], [179.9, 9]]]]), undefined);
  // Non-finite input is never estimated.
  assert.equal(estimateMultiPolygonCoordinatesAreaHa([[[[118, 9], [Number.NaN, 9], [118, 9.1]]]]), undefined);
  assert.equal(estimateMultiPolygonCoordinatesAreaHa([]), undefined);
});

test("A5 holes are subtracted and every polygon part is counted", () => {
  const outer: [number, number][] = [[118.7, 9.7], [118.71, 9.7], [118.71, 9.71], [118.7, 9.71], [118.7, 9.7]];
  const hole: [number, number][] = [[118.702, 9.702], [118.704, 9.702], [118.704, 9.704], [118.702, 9.704], [118.702, 9.702]];
  const shifted = outer.map(([lng, lat]) => [lng + 0.05, lat] as [number, number]);
  const plain = estimateGeometryAreaHa({ type: "MultiPolygon", polygons: [{ exterior: outer }] })!.areaHa;
  const holeOnly = estimateGeometryAreaHa({ type: "MultiPolygon", polygons: [{ exterior: hole }] })!.areaHa;
  const withHole = estimateGeometryAreaHa({ type: "MultiPolygon", polygons: [{ exterior: outer, holes: [hole] }] })!.areaHa;
  const twoParts = estimateGeometryAreaHa({ type: "MultiPolygon", polygons: [{ exterior: outer }, { exterior: shifted }] })!.areaHa;
  assert.ok(Math.abs(withHole - (plain - holeOnly)) < 1e-9);
  assert.ok(Math.abs(twoParts - 2 * plain) / plain < 1e-6);
  // Ring orientation and an unclosed ring give the same area.
  const reversed = estimateGeometryAreaHa({ type: "MultiPolygon", polygons: [{ exterior: [...outer].reverse() }] })!.areaHa;
  const unclosed = estimateGeometryAreaHa({ type: "MultiPolygon", polygons: [{ exterior: outer.slice(0, -1) }] })!.areaHa;
  assert.ok(Math.abs(reversed - plain) < 1e-9 && Math.abs(unclosed - plain) < 1e-9);
});

test("A12 performance: 1,000 estimates of real MPA geometry take well under 100 ms", () => {
  const site4 = reference.cases.find((item) => item.name === "real: Site 4")!;
  const polygons = polygonsOf(site4.geometry);
  estimateMultiPolygonCoordinatesAreaHa(polygons);
  const started = performance.now();
  for (let index = 0; index < 1000; index += 1) estimateMultiPolygonCoordinatesAreaHa(polygons);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 100, `${elapsed.toFixed(1)} ms`);
});

test("geometry key: identical content gives the same key; any coordinate change gives a different key", () => {
  const geometry: MpaSpatialGeometry = { type: "MultiPolygon", polygons: [{ exterior: [[118.7, 9.7], [118.71, 9.7], [118.7, 9.71], [118.7, 9.7]] }] };
  const copy: MpaSpatialGeometry = structuredClone(geometry);
  assert.equal(gisGeometryKey(copy), gisGeometryKey(geometry));
  const moved = structuredClone(geometry);
  moved.polygons[0].exterior[1] = [118.7100001, 9.7];
  assert.notEqual(gisGeometryKey(moved), gisGeometryKey(geometry));
  assert.equal(gisAreaFromApi(undefined, geometry), undefined);
  assert.deepEqual(gisAreaFromApi(null, geometry), { areaHa: null, geometryKey: gisGeometryKey(geometry) });
  assert.deepEqual(gisAreaFromApi(0, geometry), { areaHa: 0, geometryKey: gisGeometryKey(geometry) });
});
