import type {
  MPA,
  MpaBoundaryVersion,
  MpaSpatialComponent,
  Ordinance,
} from "../data/mockData";
import {
  analyzeMpaSpatialExtent,
  validateMpaSpatialContainment,
  validateMpaSpatialGeometry,
} from "./mpaSpatialComponents.ts";
import { resolveDisplayedArea } from "./displayedArea.ts";

export interface BoundaryVerificationReadiness {
  component?: MpaSpatialComponent;
  version?: MpaBoundaryVersion;
  geometryStatus: "valid" | "invalid" | "unavailable";
  containmentStatus: "valid" | "invalid" | "unavailable";
  provenanceStatus: "complete" | "partial" | "missing-critical";
  sourceReferenceStatus: "recorded" | "unresolved" | "missing";
  calculatedAreaHa?: number;
  areaDifferenceHa?: number;
  eligible: boolean;
  blockingReasons: string[];
  warnings: string[];
}

function isCoordinateSourceInterpretable(component?: MpaSpatialComponent, version?: MpaBoundaryVersion): boolean {
  const source = version ? version.coordinateSource : component?.coordinateSource;
  if (!source || source.coordinateSourceType === "unknown") return false;
  if (source.coordinateSourceType !== "projected-xy") return true;
  return Boolean(source.epsgCode || (
    source.projection?.trim()
    && source.unitsType
    && source.unitsType !== "unresolved"
    && source.unitsType !== "unknown"
  ));
}

function coordinateSourceWarnings(component?: MpaSpatialComponent, version?: MpaBoundaryVersion): string[] {
  const source = version ? version.coordinateSource : component?.coordinateSource;
  if (!source) return ["Coordinate source metadata is not recorded."];
  const warnings: string[] = [];
  if (source.coordinateSourceType === "unknown") {
    warnings.push("Coordinate format/source type is unknown.");
  }
  if (source.verification !== "verified") {
    warnings.push("Coordinate interpretation requires verification against the source.");
  }
  if (!source.rawCoordinateText?.trim() && !source.points.some((point) =>
    Boolean(
      point.rawCoordinateText?.trim()
      || point.rawRowText?.trim()
      || point.sourceLatitude?.trim()
      || point.sourceLongitude?.trim()
      || point.rawCells?.some((cell) => cell.trim()),
    ),
  )) {
    warnings.push("Original coordinate text or tokens are not recorded.");
  }
  if (
    (source.coordinateSourceType === "geographic-dms"
      || source.coordinateSourceType === "geographic-ddm"
      || source.coordinateSourceType === "geographic-decimal")
    && !source.datum?.trim()
  ) {
    warnings.push("Datum is not recorded.");
  }
  if (
    (source.coordinateSourceType === "geographic-dms"
      || source.coordinateSourceType === "geographic-ddm"
      || source.coordinateSourceType === "geographic-decimal")
    && !source.epsgCode?.trim()
  ) {
    warnings.push("CRS/EPSG metadata is not recorded; confirm the coordinate reference against the source.");
  }
  if (source.coordinateSourceType === "projected-xy" && source.crsVerification !== "verified") {
    warnings.push("Projected coordinate reference system has not been verified.");
  }
  return warnings;
}

export function analyzeBoundaryVerificationReadiness(
  mpa: MPA,
  componentId: string,
  versionId: string,
  ordinances: Ordinance[],
): BoundaryVerificationReadiness {
  const components = mpa.spatialComponents || [];
  const component = components.find((item) => item.id === componentId);
  const version = component?.boundaryVersions?.find((item) => item.id === versionId);
  const blockingReasons: string[] = [];
  const warnings: string[] = [];

  if (!component || !version || version.spatialComponentId !== componentId) {
    return {
      geometryStatus: "unavailable",
      containmentStatus: "unavailable",
      provenanceStatus: "missing-critical",
      sourceReferenceStatus: "missing",
      eligible: false,
      blockingReasons: ["The spatial component or boundary version could not be found."],
      warnings,
    };
  }

  const geometryErrors = validateMpaSpatialGeometry(version.geometry);
  if (geometryErrors.length) {
    blockingReasons.push(...geometryErrors.map((error) => `Geometry: ${error}`));
  }

  const proposedComponents = components.map((item) => item.id !== componentId
    ? item
    : {
      ...item,
      geometry: version.geometry,
      coordinateSource: version.coordinateSource,
      gisArea: version.gisArea,
      declaredAreaHa: version.declaredAreaHa,
      sourceOrdinanceId: version.sourceOrdinanceId,
      boundaryVersions: (item.boundaryVersions || []).map((candidate) =>
        candidate.id === version.id
          ? { ...candidate, status: "current" as const }
          : candidate.status === "current"
            ? { ...candidate, status: "historical" as const }
            : candidate),
    });
  const affectedIds = new Set(proposedComponents
    .filter((item) => item.id === componentId || item.parentComponentId === componentId)
    .map((item) => item.id));
  const containmentErrors = geometryErrors.length
    ? []
    : validateMpaSpatialContainment(proposedComponents, affectedIds);
  if (containmentErrors.length) {
    blockingReasons.push(...containmentErrors.map((error) => `Containment: ${error}`));
  }
  const extentDiagnostics = analyzeMpaSpatialExtent(proposedComponents);
  warnings.push(...extentDiagnostics.warnings);

  const sourceOrdinanceId = version.sourceOrdinanceId;
  let sourceReferenceStatus: BoundaryVerificationReadiness["sourceReferenceStatus"] = "missing";
  if (sourceOrdinanceId?.trim()) {
    const sourceOrdinance = ordinances.find((ordinance) => ordinance.id === sourceOrdinanceId);
    sourceReferenceStatus = sourceOrdinance ? "recorded" : "unresolved";
    if (!sourceOrdinance) warnings.push(`Source ordinance ID ${sourceOrdinanceId} is not present in the ordinance registry.`);
    else {
      if (!sourceOrdinance.sourceReference?.trim()) warnings.push("The source ordinance record has no document/reference citation.");
      if (sourceOrdinance.isRetired || sourceOrdinance.isRepealed || sourceOrdinance.isReplaced) {
        warnings.push(`Source ordinance ${sourceOrdinance.number} is retired; it remains valid historical provenance.`);
      }
    }
  } else {
    blockingReasons.push("A source ordinance reference is required before this boundary can be verified.");
  }

  if (!isCoordinateSourceInterpretable(component, version)) {
    blockingReasons.push("Coordinate interpretation is not sufficiently identified.");
  }
  warnings.push(...coordinateSourceWarnings(component, version));

  // A recorded version is saved geometry: only the server value measured on it is used (no client estimate, no declared substitute).
  const displayedArea = resolveDisplayedArea(version.geometry, version.gisArea, "saved");
  const calculatedAreaHa = displayedArea.kind === "calculated" ? displayedArea.areaHa : undefined;
  const areaDifferenceHa = version.declaredAreaHa !== undefined && calculatedAreaHa !== undefined
    ? calculatedAreaHa - version.declaredAreaHa
    : undefined;
  if (version.declaredAreaHa === undefined) warnings.push("Declared area is not recorded.");
  if (!version.effectiveDate?.trim()) warnings.push("Effective date is not recorded.");
  if (areaDifferenceHa !== undefined && Math.abs(areaDifferenceHa) >= 0.001) {
    warnings.push("Declared and calculated areas differ; review the source context.");
  }

  const sourceWarnings = warnings.some((warning) =>
    warning.includes("not recorded")
    || warning.includes("not present")
    || warning.includes("not been verified")
    || warning.includes("requires verification")
    || warning.includes("no document/reference"),
  );
  const provenanceStatus = blockingReasons.some((reason) =>
    reason.includes("source ordinance") || reason.includes("Coordinate interpretation"),
  )
    ? "missing-critical"
    : sourceWarnings
      ? "partial"
      : "complete";

  return {
    component,
    version,
    geometryStatus: geometryErrors.length ? "invalid" : "valid",
    containmentStatus: geometryErrors.length
      ? "unavailable"
      : containmentErrors.length
        ? "invalid"
        : "valid",
    provenanceStatus,
    sourceReferenceStatus,
    calculatedAreaHa,
    areaDifferenceHa,
    eligible: blockingReasons.length === 0,
    blockingReasons: [...new Set(blockingReasons)],
    warnings: [...new Set(warnings)],
  };
}

export function analyzeMpaBoundaryVerificationReadiness(
  mpa: MPA,
  ordinances: Ordinance[],
): BoundaryVerificationReadiness[] {
  return (mpa.spatialComponents || []).flatMap((component) =>
    (component.boundaryVersions || []).map((version) =>
      analyzeBoundaryVerificationReadiness(mpa, component.id, version.id, ordinances),
    ),
  );
}
