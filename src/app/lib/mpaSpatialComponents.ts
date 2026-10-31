import {
  area,
  booleanValid,
  difference,
  featureCollection,
  intersect,
  kinks,
  multiPolygon,
  union,
} from "@turf/turf";
import type { MPA, MpaSpatialComponent, MpaSpatialGeometry, MpaSpatialPolygon, MpaSpatialPosition } from "../data/mockData";

type LegacyLatLng = [number, number];

function compareComponents(a: MpaSpatialComponent, b: MpaSpatialComponent): number {
  return a.displayOrder - b.displayOrder || a.id.localeCompare(b.id);
}

function toGeoJsonPosition([latitude, longitude]: LegacyLatLng): MpaSpatialPosition {
  return [longitude, latitude];
}

function toLegacyLatLng([longitude, latitude]: MpaSpatialPosition): LegacyLatLng {
  return [latitude, longitude];
}

function closeRing(ring: MpaSpatialPosition[]): MpaSpatialPosition[] {
  if (ring.length === 0) return [];
  const first = ring[0];
  const last = ring[ring.length - 1];
  return first[0] === last[0] && first[1] === last[1]
    ? [...ring]
    : [...ring, first];
}

function geometryFromLegacyRings(rings: LegacyLatLng[][]): MpaSpatialGeometry {
  return {
    type: "MultiPolygon",
    polygons: rings.map((ring) => ({ exterior: ring.map(toGeoJsonPosition) })),
  };
}

function legacyRings(mpa: MPA): { rings: LegacyLatLng[][]; source: "coordinates" | "multiPolygonRings" } {
  if (mpa.multiPolygonRings && mpa.multiPolygonRings.length > 0) {
    return { rings: mpa.multiPolygonRings, source: "multiPolygonRings" };
  }
  return { rings: [mpa.coordinates], source: "coordinates" };
}

function hasHoles(component: MpaSpatialComponent): boolean {
  return component.geometry.polygons.some((polygon) => (polygon.holes?.length || 0) > 0);
}

function topLevelComponents(components: MpaSpatialComponent[]): MpaSpatialComponent[] {
  return components.filter((component) => !component.parentComponentId);
}

function isActiveComponent(component: MpaSpatialComponent): boolean {
  return component.status !== "retired";
}

function currentVersionProjection(component: MpaSpatialComponent): MpaSpatialComponent {
  const currentVersions = component.boundaryVersions?.filter((version) => version.status === "current") || [];
  if (currentVersions.length !== 1) return component;
  const [version] = currentVersions;
  return {
    ...component,
    geometry: version.geometry,
    coordinateSource: version.coordinateSource,
    calculatedAreaHa: version.calculatedAreaHa,
    declaredAreaHa: version.declaredAreaHa,
    verificationStatus: version.verificationStatus,
  };
}

/**
 * Returns actual components when present. Legacy rings are represented as one
 * unresolved compatibility projection because their legal/component grouping is unknown.
 */
export function getMpaSpatialComponents(mpa: MPA): MpaSpatialComponent[] {
  if (mpa.spatialComponents && mpa.spatialComponents.length > 0) {
    return mpa.spatialComponents.map(currentVersionProjection).sort(compareComponents);
  }

  const { rings, source } = legacyRings(mpa);
  const hasMultipleRings = rings.length > 1;
  return [{
    id: `${mpa.id}:legacy-geometry`,
    mpaId: mpa.id,
    displayOrder: 0,
    geometry: geometryFromLegacyRings(rings),
    compatibility: {
      kind: "legacy-projection",
      source,
      interpretation: hasMultipleRings ? "ambiguous-multiple-rings" : "single-unclassified-polygon",
      status: "unresolved",
      inheritedCoordinateSource: mpa.coordinateSource,
    },
  }];
}

/**
 * Exposes exterior rings in legacy Leaflet [latitude, longitude] order.
 * Returns an empty array when explicit components contain holes, which legacy
 * consumers cannot represent faithfully.
 */
export function getMpaCompatiblePolygonArrays(mpa: MPA): LegacyLatLng[][] {
  if (mpa.spatialComponents && mpa.spatialComponents.length > 0) {
    const components = topLevelComponents(mpa.spatialComponents.map(currentVersionProjection))
      .filter(isActiveComponent)
      .sort(compareComponents);
    if (components.some(hasHoles)) return [];
    return components.flatMap((component) =>
      component.geometry.polygons.map((polygon) => polygon.exterior.map(toLegacyLatLng)),
    );
  }
  return legacyRings(mpa).rings;
}

/**
 * Projects component exteriors to legacy fields only if no hole topology would
 * be discarded. Array order is presentation order, not component identity.
 */
export function projectSpatialComponentsToLegacyGeometry(
  components: MpaSpatialComponent[],
): Pick<MPA, "coordinates" | "multiPolygonRings"> | undefined {
  const ordered = topLevelComponents(components.map(currentVersionProjection))
    .filter(isActiveComponent)
    .sort(compareComponents);
  if (ordered.length === 0 || ordered.some(hasHoles)) return undefined;
  const rings = ordered.flatMap((component) =>
    component.geometry.polygons.map((polygon) => polygon.exterior.map(toLegacyLatLng)),
  );
  if (rings.length === 0) return undefined;
  return { coordinates: rings[0], multiPolygonRings: rings };
}

export function componentLabelFromDisplayOrder(displayOrder: number): string | undefined {
  if (!Number.isInteger(displayOrder) || displayOrder < 0) return undefined;
  let remainder = displayOrder;
  let label = "";
  do {
    label = String.fromCharCode(65 + (remainder % 26)) + label;
    remainder = Math.floor(remainder / 26) - 1;
  } while (remainder >= 0);
  return label;
}

export function createMpaSpatialComponentId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return `mpa-component-${uuid || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`;
}

export function validateMpaSpatialComponents(mpaId: string, components: MpaSpatialComponent[]): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const component of components) {
    if (!component.id.trim()) errors.push("Every spatial component must have a stable ID.");
    else if (ids.has(component.id)) errors.push(`Duplicate spatial component ID: ${component.id}.`);
    ids.add(component.id);
    if (component.mpaId !== mpaId) errors.push(`Spatial component ${component.id} belongs to a different MPA.`);
    if (!Number.isInteger(component.displayOrder) || component.displayOrder < 0) {
      errors.push(`Spatial component ${component.id} must have a non-negative integer display order.`);
    }
  }
  const componentsById = new Map(components.map((component) => [component.id, component]));
  for (const component of components) {
    if (!component.parentComponentId) continue;
    if (component.parentComponentId === component.id) {
      errors.push(`Spatial component ${component.id} cannot be its own parent.`);
      continue;
    }
    if (!componentsById.has(component.parentComponentId)) {
      errors.push(`Parent component ${component.parentComponentId} for ${component.id} does not exist.`);
      continue;
    }
    if (isActiveComponent(component) && !isActiveComponent(componentsById.get(component.parentComponentId)!)) {
      errors.push(`Active component ${component.id} cannot have retired parent ${component.parentComponentId}.`);
    }
    const visited = new Set([component.id]);
    let parentId: string | undefined = component.parentComponentId;
    while (parentId) {
      if (visited.has(parentId)) {
        errors.push(`Spatial component hierarchy contains a cycle involving ${component.id}.`);
        break;
      }
      visited.add(parentId);
      parentId = componentsById.get(parentId)?.parentComponentId;
    }
  }
  return errors;
}

const AREA_EPSILON_HA = 0.0001;

function isValidRing(ring: MpaSpatialPosition[]): boolean {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  const distinctPositions = new Set<string>();
  for (const position of ring) {
    if (!Array.isArray(position) || position.length !== 2) return false;
    const [longitude, latitude] = position;
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180
      || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) return false;
    distinctPositions.add(`${longitude},${latitude}`);
  }
  return distinctPositions.size >= 3;
}

function geometryFeature(geometry: MpaSpatialGeometry) {
  return multiPolygon(geometry.polygons.map((polygon) =>
    [polygon.exterior, ...(polygon.holes || [])].map(closeRing),
  ));
}

export function validateMpaSpatialGeometry(geometry: MpaSpatialGeometry): string[] {
  if (!geometry || geometry.type !== "MultiPolygon" || !Array.isArray(geometry.polygons)
    || geometry.polygons.length === 0) {
    return ["Geometry must contain at least one polygon."];
  }
  const errors: string[] = [];
  for (const [polygonIndex, polygon] of geometry.polygons.entries()) {
    const polygonLabel = `Polygon ${polygonIndex + 1}`;
    if (!polygon || !Array.isArray(polygon.exterior) || !isValidRing(polygon.exterior)) {
      errors.push(`${polygonLabel} must have an exterior ring with at least three distinct, in-range positions.`);
      continue;
    }
    const holes = polygon.holes || [];
    if (!Array.isArray(holes) || holes.some((ring) => !isValidRing(ring))) {
      errors.push(`${polygonLabel} has an invalid interior ring.`);
      continue;
    }
  }
  if (errors.length) return errors;

  try {
    const feature = geometryFeature(geometry);
    if (!booleanValid(feature)) errors.push("Geometry contains invalid polygon topology.");
    if (kinks(feature).features.length > 0) errors.push("Geometry contains a self-intersection.");
  } catch {
    errors.push("Geometry could not be validated.");
  }
  return [...new Set(errors)];
}

export interface MpaSpatialExtentResult {
  areaHa?: number;
  warnings: string[];
  errors: string[];
}

function componentGeometryErrors(component: MpaSpatialComponent): string[] {
  const label = component.name?.trim() || "Unnamed spatial component";
  return validateMpaSpatialGeometry(component.geometry).map((error) => `${label}: ${error}`);
}

function componentAreaHa(component: MpaSpatialComponent): number | undefined {
  if (validateMpaSpatialGeometry(component.geometry).length) return undefined;
  try {
    return area(geometryFeature(component.geometry)) / 10_000;
  } catch {
    return undefined;
  }
}

/** Calculates the valid area of one component, including holes and all polygon parts. */
export function calculateMpaSpatialComponentAreaHa(component: MpaSpatialComponent): number | undefined {
  return componentAreaHa(currentVersionProjection(component));
}

function intersectionAreaHa(left: MpaSpatialComponent, right: MpaSpatialComponent): number {
  const intersection = intersect(featureCollection([
    geometryFeature(left.geometry),
    geometryFeature(right.geometry),
  ]));
  return intersection ? area(intersection) / 10_000 : 0;
}

/** Measures child-minus-parent area; edge contact is allowed because it has no area. */
export function validateMpaSpatialContainment(
  components: MpaSpatialComponent[],
  componentIds?: ReadonlySet<string>,
): string[] {
  const projected = components.map(currentVersionProjection);
  const byId = new Map(projected.map((component) => [component.id, component]));
  const errors: string[] = [];
  for (const child of projected.filter((component) =>
    isActiveComponent(component)
    && component.parentComponentId
    && (!componentIds || componentIds.has(component.id)),
  )) {
    const parent = byId.get(child.parentComponentId!);
    if (!parent || !isActiveComponent(parent)) continue;
    if (!child.geometry.polygons.length || !parent.geometry.polygons.length) {
      errors.push(`The boundary relationship between ${child.name?.trim() || "a child component"} and ${parent.name?.trim() || "its parent"} cannot be verified because geometry is unavailable.`);
      continue;
    }
    if (componentGeometryErrors(child).length || componentGeometryErrors(parent).length) continue;
    try {
      const outside = difference(featureCollection([
        geometryFeature(child.geometry),
        geometryFeature(parent.geometry),
      ]));
      const outsideHa = outside ? area(outside) / 10_000 : 0;
      if (outsideHa > AREA_EPSILON_HA) {
        errors.push(`${child.name?.trim() || "Child component"} extends outside ${parent.name?.trim() || "its parent component"}.`);
      }
    } catch {
      errors.push(`The boundary relationship between ${child.name?.trim() || "a child component"} and ${parent.name?.trim() || "its parent"} could not be validated.`);
    }
  }
  return errors;
}

/**
 * Unions active top-level components to calculate MPA extent. Child components
 * remain independently measurable but are not added to the outer MPA extent.
 */
export function analyzeMpaSpatialExtent(components: MpaSpatialComponent[]): MpaSpatialExtentResult {
  const allTopLevel = topLevelComponents(components.map(currentVersionProjection));
  const topLevel = allTopLevel.filter(isActiveComponent);
  if (topLevel.length === 0) return {
    areaHa: allTopLevel.length > 0 ? 0 : undefined,
    warnings: [],
    errors: [],
  };
  const errors = topLevel.flatMap(componentGeometryErrors);
  if (errors.length) return { warnings: [], errors };

  const warnings: string[] = [];
  const peerGroups = new Map<string, MpaSpatialComponent[]>();
  for (const component of components.map(currentVersionProjection).filter(isActiveComponent)) {
    const parentId = component.parentComponentId || "top-level";
    peerGroups.set(parentId, [...(peerGroups.get(parentId) || []), component]);
  }
  for (const peers of peerGroups.values()) {
    for (let leftIndex = 0; leftIndex < peers.length; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < peers.length; rightIndex += 1) {
        const left = peers[leftIndex];
        const right = peers[rightIndex];
        if (componentGeometryErrors(left).length || componentGeometryErrors(right).length) continue;
        try {
          const overlapHa = intersectionAreaHa(left, right);
          if (overlapHa > AREA_EPSILON_HA) {
            const leftArea = componentAreaHa(left) || 0;
            const rightArea = componentAreaHa(right) || 0;
            const duplicate = Math.abs(overlapHa - leftArea) <= AREA_EPSILON_HA
              && Math.abs(overlapHa - rightArea) <= AREA_EPSILON_HA;
            warnings.push(duplicate
              ? `${left.name?.trim() || "A component"} duplicates ${right.name?.trim() || "another component"}.`
              : `${left.name?.trim() || "A component"} overlaps ${right.name?.trim() || "another component"}.`);
          }
        } catch {
          warnings.push(`Overlap between ${left.name?.trim() || "a component"} and ${right.name?.trim() || "another component"} could not be checked.`);
        }
      }
    }
  }

  try {
    const features = topLevel.map((component) => geometryFeature(component.geometry));
    const merged = features.length === 1 ? features[0] : union(featureCollection(features));
    return { areaHa: merged ? area(merged) / 10_000 : 0, warnings, errors: [] };
  } catch {
    return { warnings, errors: ["The MPA extent could not be calculated from the component boundaries."] };
  }
}

/** Returns the union-based area, or undefined when active top-level geometry is invalid. */
export function calculateMpaSpatialExtentAreaHa(components: MpaSpatialComponent[]): number | undefined {
  return analyzeMpaSpatialExtent(components).areaHa;
}
