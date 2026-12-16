import type { MPA, MpaBoundaryVersion, MpaSpatialComponent } from "../data/mockData.ts";
import type { BoundaryHistoryDto } from "../api/spatial.ts";

export type OperationalBoundaryCache = Record<string, MpaBoundaryVersion | null>;

export function selectAdminDisplayBoundaryVersion<T extends Pick<BoundaryHistoryDto, "status">>(
  versions: readonly T[],
): T | null {
  for (const status of ["current", "pending", "draft"] as const) {
    const version = versions.find((candidate) => candidate.status === status);
    if (version) return version;
  }
  return null;
}

export function projectMpaWithSpatialData(
  mpa: MPA,
  components: MpaSpatialComponent[],
  boundaries: OperationalBoundaryCache,
): MPA {
  const spatialComponents = components.map((component) => {
    const boundary = boundaries[component.id];
    return {
      ...component,
      geometry: boundary?.geometry ?? { type: "MultiPolygon" as const, polygons: [] },
      // The server area travels with the geometry it measured (the displayed boundary's own value).
      gisArea: boundary?.gisArea,
      boundaryVersions: boundary ? [boundary] : [],
      declaredAreaHa: boundary?.declaredAreaHa,
      verificationStatus: boundary?.verificationStatus,
    };
  });
  return { ...mpa, coordinates: [], multiPolygonRings: undefined, spatialComponents };
}
