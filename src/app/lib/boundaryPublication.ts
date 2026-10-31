import type { MPA, MpaBoundaryVersion, MpaSpatialComponent } from "../data/mockData";
import {
  calculateMpaSpatialComponentAreaHa,
  calculateMpaSpatialExtentAreaHa,
  projectSpatialComponentsToLegacyGeometry,
  validateMpaSpatialGeometry,
} from "./mpaSpatialComponents.ts";

export type BoundaryPublicationVerificationState =
  | "verified"
  | "explicitly-unverified"
  | "legacy-unknown"
  | "pending"
  | "rejected"
  | "unavailable";

export interface PublishedBoundaryResolution {
  componentId: string;
  version?: MpaBoundaryVersion;
  geometry?: MpaSpatialComponent["geometry"];
  verificationState: BoundaryPublicationVerificationState;
  source: "current" | "historical-fallback" | "legacy" | "none";
  reason?: string;
}

function verificationState(
  status: MpaBoundaryVersion["verificationStatus"] | MpaSpatialComponent["verificationStatus"],
): BoundaryPublicationVerificationState {
  if (status === "verified") return "verified";
  return status === undefined || status === null ? "legacy-unknown" : "explicitly-unverified";
}

function usableGeometry(geometry: MpaSpatialComponent["geometry"]): boolean {
  return validateMpaSpatialGeometry(geometry).length === 0;
}

function versionResolution(
  component: MpaSpatialComponent,
  version: MpaBoundaryVersion,
  source: "current" | "historical-fallback",
): PublishedBoundaryResolution {
  const state = verificationState(version.verificationStatus
    ?? (source === "current" ? component.verificationStatus : undefined));
  if (state !== "verified" && state !== "legacy-unknown") {
    return {
      componentId: component.id,
      version,
      verificationState: state,
      source: "none",
      reason: "Boundary verification is not complete.",
    };
  }
  if (!usableGeometry(version.geometry)) {
    return {
      componentId: component.id,
      version,
      verificationState: state,
      source: "none",
      reason: "Boundary geometry is not usable.",
    };
  }
  return { componentId: component.id, version, geometry: version.geometry, verificationState: state, source };
}

/** Resolves the latest eligible public boundary without changing operational component state. */
export function resolvePublishedBoundaryVersion(
  component: MpaSpatialComponent,
): PublishedBoundaryResolution {
  const versions = component.boundaryVersions || [];
  if (versions.length === 0) {
    const state = verificationState(component.verificationStatus);
    if (state !== "verified" && state !== "legacy-unknown") {
      return {
        componentId: component.id,
        verificationState: state,
        source: "none",
        reason: "Boundary verification is not complete.",
      };
    }
    return usableGeometry(component.geometry)
      ? { componentId: component.id, geometry: component.geometry, verificationState: state, source: "legacy" }
      : {
        componentId: component.id,
        verificationState: state,
        source: "none",
        reason: "Boundary geometry is not usable.",
      };
  }

  const currentVersions = versions.filter((version) => version.status === "current");
  if (currentVersions.length === 1) {
    const currentResolution = versionResolution(component, currentVersions[0], "current");
    if (currentResolution.geometry) return currentResolution;
  }

  const historicalVersions = versions
    .filter((version) => version.status === "historical")
    .sort((left, right) => (right.createdAt || "").localeCompare(left.createdAt || ""));
  for (const version of historicalVersions) {
    const historicalResolution = versionResolution(component, version, "historical-fallback");
    if (historicalResolution.geometry) return historicalResolution;
  }

  const current = currentVersions[0];
  const state = current
    ? verificationState(current.verificationStatus ?? component.verificationStatus)
    : versions.some((version) => version.status === "pending")
      ? "pending"
      : versions.some((version) => version.status === "rejected")
        ? "rejected"
        : "unavailable";
  return {
    componentId: component.id,
    ...(current ? { version: current } : {}),
    verificationState: state,
    source: "none",
    reason: current
      ? "The current boundary is not eligible for public publication."
      : "No current or historically published boundary is available.",
  };
}

/**
 * Returns a non-persisted MPA projection whose component geometries and area
 * represent the same public publication state.
 */
export function projectMpaToPublishedBoundary(mpa: MPA): MPA | undefined {
  if (mpa.status !== "active") return undefined;
  if (!mpa.spatialComponents?.length) return mpa;

  const components = mpa.spatialComponents.flatMap((component) => {
    if (component.status === "retired") return [];
    const resolution = resolvePublishedBoundaryVersion(component);
    if (!resolution.geometry) return [];
    const selectedVersion = resolution.version;
    return [{
      ...component,
      geometry: resolution.geometry,
      calculatedAreaHa: selectedVersion
        ? calculateMpaSpatialComponentAreaHa({ ...component, geometry: resolution.geometry, boundaryVersions: undefined })
        : component.calculatedAreaHa,
      ...(selectedVersion ? { declaredAreaHa: selectedVersion.declaredAreaHa } : {}),
      verificationStatus: resolution.verificationState === "verified" ? "verified" as const : undefined,
      boundaryVersions: undefined,
    }];
  });
  const legacyGeometry = projectSpatialComponentsToLegacyGeometry(components);
  return {
    ...mpa,
    spatialComponents: components,
    area: calculateMpaSpatialExtentAreaHa(components) ?? Number.NaN,
    coordinates: legacyGeometry?.coordinates || [],
    multiPolygonRings: legacyGeometry?.multiPolygonRings || [],
  };
}
