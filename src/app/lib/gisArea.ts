import proj4 from "proj4";
import type { MpaSpatialGeometry, MpaSpatialPosition } from "../data/mockData";

/**
 * Calculated GIS area as measured by the server (PostGIS `ST_Area(geometry::geography) / 10000`, WGS84 ellipsoid, hectares).
 * `geometryKey` identifies the exact geometry that was measured: a value is only ever shown beside the geometry it describes.
 * `areaHa: null` means the server could not measure that geometry (missing, empty or invalid).
 */
export interface GisArea {
  areaHa: number | null;
  geometryKey: string;
}

/** Server-calculated current-only MPA extent (union of active top-level components' current versions). */
export interface GisExtent {
  areaHa: number | null;
  complete: boolean;
  boundaryVersionIds: string[];
}

export type EstimateAccuracy = "within-tolerance" | "approximate";

export type DisplayedArea =
  | { kind: "calculated"; areaHa: number }
  | { kind: "estimate"; areaHa: number; accuracy: EstimateAccuracy }
  | { kind: "unavailable" };

/** Canonical identity of a geometry's content (full precision); two geometries with the same key are the same shape. */
export function gisGeometryKey(geometry: MpaSpatialGeometry | null | undefined): string {
  if (!geometry || !Array.isArray(geometry.polygons)) return "";
  return JSON.stringify(geometry.polygons.map((polygon) => [polygon.exterior, polygon.holes || []]));
}

/** Builds a GisArea from an API value; anything that is not a finite, non-negative number (or null) is rejected. */
export function gisAreaFromApi(value: unknown, geometry: MpaSpatialGeometry | null | undefined): GisArea | undefined {
  if (value === undefined) return undefined;
  if (value === null) return { areaHa: null, geometryKey: gisGeometryKey(geometry) };
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return { areaHa: value, geometryKey: gisGeometryKey(geometry) };
}

const WGS84_LONGLAT = "+proj=longlat +ellps=WGS84 +no_defs";
const KM_PER_DEGREE = 111.32;
/** Tested accuracy envelope of the estimate: |est - PostGIS| <= max(1e-5 x PostGIS, 1e-6 ha). */
export const ESTIMATE_RELATIVE_TOLERANCE = 1e-5;
export const ESTIMATE_ABSOLUTE_TOLERANCE_HA = 1e-6;
const ENVELOPE_MAX_POLYGON_KM = 51; // the tested corpus includes 50 km squares (worst 7.7e-6)
const ENVELOPE_MIN_LATITUDE = 4;
const ENVELOPE_MAX_LATITUDE = 14;
/** Above this polygon extent the straight-edge approximation is not offered at all. */
const ESTIMATE_MAX_POLYGON_KM = 110;

type Ring = ReadonlyArray<readonly [number, number] | MpaSpatialPosition | number[]>;

function planarRingArea(ring: Array<[number, number]>): number {
  let sum = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const [x1, y1] = ring[index];
    const [x2, y2] = ring[(index + 1) % ring.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function validRing(ring: Ring): boolean {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  return ring.every((position) => Array.isArray(position) && position.length >= 2
    && Number.isFinite(position[0]) && Number.isFinite(position[1])
    && Math.abs(position[0]) <= 180 && Math.abs(position[1]) <= 90);
}

interface PolygonEstimate { areaM2: number; withinEnvelope: boolean }

/**
 * Ellipsoidal area of one polygon (exterior minus holes): Lambert azimuthal equal-area on WGS84, centred on the polygon's
 * bounding-box centre, then the planar shoelace formula. Undefined when the polygon is unusable or too large to estimate.
 */
function estimatePolygon(rings: Ring[]): PolygonEstimate | undefined {
  if (rings.length === 0 || !rings.every(validRing)) return undefined;
  const exterior = rings[0];
  let minLon = Infinity; let maxLon = -Infinity; let minLat = Infinity; let maxLat = -Infinity;
  for (const [lon, lat] of exterior) {
    minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
    minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
  }
  if (maxLon - minLon > 180) return undefined; // crosses the antimeridian
  const centreLon = (minLon + maxLon) / 2;
  const centreLat = (minLat + maxLat) / 2;
  const heightKm = (maxLat - minLat) * KM_PER_DEGREE;
  const widthKm = (maxLon - minLon) * KM_PER_DEGREE * Math.cos((centreLat * Math.PI) / 180);
  const extentKm = Math.max(heightKm, widthKm);
  if (!Number.isFinite(extentKm) || extentKm > ESTIMATE_MAX_POLYGON_KM) return undefined;
  const projection = proj4(
    WGS84_LONGLAT,
    `+proj=laea +lat_0=${centreLat} +lon_0=${centreLon} +ellps=WGS84 +x_0=0 +y_0=0 +units=m +no_defs`,
  );
  let areaM2 = 0;
  for (const [index, ring] of rings.entries()) {
    const projected = ring.map((position) => projection.forward([position[0], position[1]]) as [number, number]);
    if (!projected.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))) return undefined;
    const ringArea = planarRingArea(projected);
    areaM2 += index === 0 ? ringArea : -ringArea;
  }
  if (!Number.isFinite(areaM2) || areaM2 < 0) return undefined;
  return {
    areaM2,
    withinEnvelope: extentKm <= ENVELOPE_MAX_POLYGON_KM
      && minLat >= ENVELOPE_MIN_LATITUDE && maxLat <= ENVELOPE_MAX_LATITUDE,
  };
}

export interface AreaEstimate { areaHa: number; accuracy: EstimateAccuracy }

/** Estimates GeoJSON MultiPolygon coordinates (polygons -> rings -> [lng, lat]); used for Turf union results. */
export function estimateMultiPolygonCoordinatesAreaHa(polygons: Ring[][]): AreaEstimate | undefined {
  if (!Array.isArray(polygons) || polygons.length === 0) return undefined;
  let areaM2 = 0;
  let withinEnvelope = true;
  for (const rings of polygons) {
    const estimate = estimatePolygon(rings);
    if (!estimate) return undefined;
    areaM2 += estimate.areaM2;
    withinEnvelope &&= estimate.withinEnvelope;
  }
  const areaHa = areaM2 / 10_000;
  if (!Number.isFinite(areaHa) || areaHa < 0) return undefined;
  return { areaHa, accuracy: withinEnvelope ? "within-tolerance" : "approximate" };
}

/**
 * Client-side ellipsoidal ESTIMATE of an unsaved or hypothetical geometry. Never an authoritative value: saved geometry is
 * measured by PostGIS. The caller is responsible for topology validation (invalid geometry must not be estimated).
 */
export function estimateGeometryAreaHa(geometry: MpaSpatialGeometry | null | undefined): AreaEstimate | undefined {
  if (!geometry || geometry.type !== "MultiPolygon" || !Array.isArray(geometry.polygons)) return undefined;
  return estimateMultiPolygonCoordinatesAreaHa(
    geometry.polygons.map((polygon) => [polygon.exterior, ...(polygon.holes || [])]),
  );
}

/** Numeric value of a displayed area (NaN when unavailable) for callers that keep a number. */
export function displayedAreaValue(area: DisplayedArea): number {
  return area.kind === "unavailable" ? Number.NaN : area.areaHa;
}

export const ESTIMATE_APPROXIMATE_NOTE = "approximate: outside the tested accuracy range";

/** " (approximate: …)" for an estimate outside the tested envelope, else "". */
export function estimateAccuracySuffix(accuracy: EstimateAccuracy): string {
  return accuracy === "approximate" ? ` (${ESTIMATE_APPROXIMATE_NOTE})` : "";
}
