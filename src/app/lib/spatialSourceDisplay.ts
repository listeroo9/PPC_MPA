import type { MpaBoundaryVersion, MpaCoordinateSource, MpaSpatialComponent } from "../data/mockData.ts";

/** True when a recorded source has text or CRS notes worth showing to a reviewer. */
export function hasDisplayableSpatialSource(source?: MpaCoordinateSource | null): boolean {
  if (!source) return false;
  return Boolean(
    source.rawCoordinateText?.trim() || source.datum?.trim() || source.projection?.trim() || source.gridZone?.trim(),
  );
}

/**
 * The boundary version a record screen should present for a component: its newest draft, otherwise the current/newest version.
 * Backend components carry their source on boundary versions, not on the component itself.
 */
export function recordedBoundaryVersion(component: Pick<MpaSpatialComponent, "boundaryVersions">): MpaBoundaryVersion | undefined {
  const versions = [...(component.boundaryVersions ?? [])].sort((left, right) => (right.createdAt ?? "").localeCompare(left.createdAt ?? ""));
  return versions.find((version) => version.status === "draft")
    ?? versions.find((version) => version.status === "current")
    ?? versions[0];
}

/**
 * The preserved source of a source-only boundary: a recorded version with no polygon whose `coordinate_source` carries the original text.
 * Returns undefined for any version that has geometry, so ordinary components keep their existing hydration.
 */
export function sourceOnlyCoordinateSource(component: Pick<MpaSpatialComponent, "boundaryVersions">): MpaCoordinateSource | undefined {
  const version = recordedBoundaryVersion(component);
  if (!version || version.geometry.polygons.length > 0) return undefined;
  return hasDisplayableSpatialSource(version.coordinateSource) ? version.coordinateSource : undefined;
}
