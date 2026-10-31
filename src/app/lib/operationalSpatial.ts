import type { MPA, MpaBoundaryVersion, MpaSpatialComponent } from "../data/mockData.ts";

export type OperationalBoundaryCache = Record<string, MpaBoundaryVersion | null>;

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
      boundaryVersions: boundary ? [boundary] : [],
      declaredAreaHa: boundary?.declaredAreaHa,
      verificationStatus: boundary?.verificationStatus,
    };
  });
  return { ...mpa, coordinates: [], multiPolygonRings: undefined, spatialComponents };
}
