import type {
  MPA,
  MpaBoundaryVersion,
  MpaSpatialComponent,
  MpaSpatialGeometry,
} from "../data/mockData.ts";
import type { MpaBoundaryRequest } from "../contexts/MpaContext.tsx";
import {
  analyzeMpaSpatialExtent,
  estimateMpaSpatialExtentAreaHa,
  getMpaSpatialComponents,
  validateMpaSpatialComponents,
  validateMpaSpatialContainment,
  validateMpaSpatialGeometry,
} from "./mpaSpatialComponents.ts";
import { getBoundaryRevisionPreviewMpa } from "./mpaBoundaryVersions.ts";
import { resolveDisplayedArea } from "./displayedArea.ts";
import type { GisArea } from "./gisArea.ts";

export type MpaSpatialChangeKind =
  | "boundary-revision"
  | "component-retirement"
  | "component-reactivation"
  | "new-component"
  | "boundary-change"
  | "component-removed";

export interface BoundaryGeometryCounts {
  polygonParts: number;
  exteriorVertices: number;
  holes: number;
}

export interface BoundarySnapshot {
  id?: string;
  status?: MpaBoundaryVersion["status"];
  geometry: MpaSpatialGeometry;
  coordinateSource?: MpaSpatialComponent["coordinateSource"];
  /** Server value of exactly `geometry` (carried with it); absent for unsaved proposals. */
  gisArea?: GisArea;
  declaredAreaHa?: number;
  sourceOrdinanceId?: string;
  effectiveDate?: string;
  verificationStatus?: MpaSpatialComponent["verificationStatus"];
  sourceChecked?: boolean | null;
  verificationReviewedByName?: string;
  verificationReviewedAt?: string;
  verificationNote?: string;
}

export interface MpaSpatialChangeReview {
  kind: MpaSpatialChangeKind;
  componentId: string;
  componentName: string;
  parentComponentName?: string;
  isTopLevel: boolean;
  currentComponent?: MpaSpatialComponent;
  proposedComponent?: MpaSpatialComponent;
  currentBoundary?: BoundarySnapshot;
  proposedBoundary?: BoundarySnapshot;
  /** Current boundary: its server-measured value only. */
  currentAreaHa?: number;
  /** Proposed boundary: its own server value when saved and measured, otherwise a client estimate (see `proposedAreaKind`). */
  proposedAreaHa?: number;
  proposedAreaKind?: "calculated" | "estimate";
  /** Only when both sides are server values (an estimate is never subtracted from a calculated value). */
  areaDifferenceHa?: number;
  currentExtentHa?: number;
  proposedExtentHa?: number;
  currentCounts?: BoundaryGeometryCounts;
  proposedCounts?: BoundaryGeometryCounts;
  establishingOrdinanceId?: string;
  currentSourceOrdinanceId?: string;
  proposedSourceOrdinanceId?: string;
  effectiveDate?: string;
  versionCount: number;
  stale: boolean;
  blockingReason?: string;
}

export interface MpaSpatialApprovalReview {
  mpaId: string;
  changes: MpaSpatialChangeReview[];
  blockingReasons: string[];
  warnings: string[];
  canApprove: boolean;
}

function snapshotFromComponent(
  component: MpaSpatialComponent,
  version?: MpaBoundaryVersion,
): BoundarySnapshot {
  return {
    id: version?.id,
    status: version?.status,
    geometry: version?.geometry ?? component.geometry,
    coordinateSource: version ? version.coordinateSource : component.coordinateSource,
    gisArea: version ? version.gisArea : component.gisArea,
    declaredAreaHa: version ? version.declaredAreaHa : component.declaredAreaHa,
    sourceOrdinanceId: version ? version.sourceOrdinanceId : component.sourceOrdinanceId,
    effectiveDate: version?.effectiveDate,
    verificationStatus: version ? version.verificationStatus : component.verificationStatus,
    sourceChecked: version?.sourceChecked,
    verificationReviewedByName: version?.verificationReviewedByName,
    verificationReviewedAt: version?.verificationReviewedAt,
    verificationNote: version?.verificationNote,
  };
}

function uniqueCurrentVersion(component: MpaSpatialComponent): MpaBoundaryVersion | undefined {
  const currentVersions = component.boundaryVersions?.filter((version) => version.status === "current") || [];
  return currentVersions.length === 1 ? currentVersions[0] : undefined;
}

/** The current (approved) boundary is saved geometry: its server value or nothing. A proposal may be estimated (labelled). */
function boundaryArea(boundary: BoundarySnapshot, context: "saved" | "unsaved") {
  return resolveDisplayedArea(boundary.geometry, boundary.gisArea, context);
}

function geometryCounts(geometry: MpaSpatialGeometry): BoundaryGeometryCounts {
  return {
    polygonParts: geometry.polygons.length,
    exteriorVertices: geometry.polygons.reduce((sum, polygon) => {
      const ring = polygon.exterior;
      const isClosed = ring.length > 1
        && ring[0][0] === ring[ring.length - 1][0]
        && ring[0][1] === ring[ring.length - 1][1];
      return sum + ring.length - (isClosed ? 1 : 0);
    }, 0),
    holes: geometry.polygons.reduce((sum, polygon) => sum + (polygon.holes?.length || 0), 0),
  };
}

function sameGeometry(left: MpaSpatialGeometry, right: MpaSpatialGeometry): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function componentExtent(
  mpa: MPA,
  componentId: string,
  replacement?: MpaSpatialComponent,
): number | undefined {
  const components = getMpaSpatialComponents(mpa);
  const replaced = components.map((component) => component.id === componentId && replacement
    ? replacement
    : component);
  if (replacement && !replaced.some((component) => component.id === componentId)) {
    replaced.push(replacement);
  }
  // A hypothetical extent (current set with one component replaced): always a client estimate.
  return estimateMpaSpatialExtentAreaHa(replaced);
}

function reviewForChange(
  kind: MpaSpatialChangeKind,
  componentId: string,
  currentMpa: MPA,
  proposedMpa: MPA,
  currentComponent: MpaSpatialComponent | undefined,
  proposedComponent: MpaSpatialComponent | undefined,
  options: {
    proposedBoundary?: BoundarySnapshot;
    baselineVersionId?: string;
    requiresBoundaryRevision?: boolean;
  } = {},
): MpaSpatialChangeReview {
  const currentVersion = currentComponent ? uniqueCurrentVersion(currentComponent) : undefined;
  const currentBoundary = currentComponent
    ? snapshotFromComponent(currentComponent, currentVersion)
    : undefined;
  const proposedBoundary = kind === "component-retirement"
    ? undefined
    : options.proposedBoundary
      ?? (proposedComponent ? snapshotFromComponent(proposedComponent, uniqueCurrentVersion(proposedComponent)) : undefined);
  const isTopLevel = Boolean(proposedComponent ? !proposedComponent.parentComponentId : currentComponent && !currentComponent.parentComponentId);
  const currentArea = currentComponent && currentBoundary ? boundaryArea(currentBoundary, "saved") : undefined;
  const proposedArea = proposedComponent && proposedBoundary ? boundaryArea(proposedBoundary, "unsaved") : undefined;
  const currentAreaHa = currentArea?.kind === "calculated" ? currentArea.areaHa : undefined;
  const proposedAreaHa = proposedArea && proposedArea.kind !== "unavailable" ? proposedArea.areaHa : undefined;
  const proposedAreaKind = proposedArea && proposedArea.kind !== "unavailable" ? proposedArea.kind : undefined;
  const replacedComponent = proposedComponent && proposedBoundary
    ? {
      ...proposedComponent,
      geometry: proposedBoundary.geometry,
      coordinateSource: proposedBoundary.coordinateSource,
      gisArea: proposedBoundary.gisArea,
      boundaryVersions: undefined,
    }
    : undefined;
  const currentExtentHa = componentExtent(currentMpa, componentId);
  const proposedExtentHa = kind === "component-removed"
    ? undefined
    : componentExtent(proposedMpa, componentId, replacedComponent);

  let blockingReason: string | undefined;
  let stale = false;
  if (kind === "component-removed") {
    blockingReason = "This request removes a persisted spatial component. Component deletion is not available in this phase.";
  } else if (currentComponent?.boundaryVersions?.length && !currentVersion) {
    blockingReason = "The component does not have exactly one current approved boundary version.";
  } else if (options.requiresBoundaryRevision && !currentComponent) {
    blockingReason = "The target component no longer exists in the current MPA.";
  } else if (options.requiresBoundaryRevision && !proposedComponent) {
    blockingReason = "The target component is missing from the submitted revision payload.";
  } else if (options.requiresBoundaryRevision && !options.proposedBoundary) {
    blockingReason = "The proposed boundary version is missing from the submitted request.";
  } else if (options.requiresBoundaryRevision) {
    const liveVersionId = currentVersion?.id;
    stale = !options.baselineVersionId || liveVersionId !== options.baselineVersionId;
    if (stale) {
      blockingReason = "The current boundary has changed since this request was submitted. Review against the latest version before approving.";
    }
  }

  return {
    kind,
    componentId,
    componentName: proposedComponent?.name || currentComponent?.name || "Spatial component",
    parentComponentName: (proposedComponent || currentComponent)?.parentComponentId
      ? currentMpa.spatialComponents?.find((component) => component.id === (proposedComponent || currentComponent)?.parentComponentId)?.name
        || proposedMpa.spatialComponents?.find((component) => component.id === (proposedComponent || currentComponent)?.parentComponentId)?.name
      : undefined,
    isTopLevel,
    currentComponent,
    proposedComponent,
    currentBoundary,
    proposedBoundary,
    currentAreaHa,
    proposedAreaHa,
    proposedAreaKind,
    areaDifferenceHa: currentAreaHa !== undefined && proposedAreaHa !== undefined && proposedAreaKind === "calculated"
      ? proposedAreaHa - currentAreaHa
      : undefined,
    currentExtentHa,
    proposedExtentHa,
    currentCounts: currentBoundary ? geometryCounts(currentBoundary.geometry) : undefined,
    proposedCounts: proposedBoundary ? geometryCounts(proposedBoundary.geometry) : undefined,
    establishingOrdinanceId: currentComponent?.sourceOrdinanceId || proposedComponent?.sourceOrdinanceId,
    currentSourceOrdinanceId: currentBoundary?.sourceOrdinanceId,
    proposedSourceOrdinanceId: proposedBoundary?.sourceOrdinanceId,
    effectiveDate: proposedBoundary?.effectiveDate,
    versionCount: currentComponent?.boundaryVersions?.length || proposedComponent?.boundaryVersions?.length || 0,
    stale,
    blockingReason,
  };
}

export function getMpaSpatialApprovalReview(
  request: MpaBoundaryRequest,
  currentMpa?: MPA,
): MpaSpatialApprovalReview {
  const baseline = currentMpa || request.previousMpa || (request.action === "create"
    ? { ...request.mpa, spatialComponents: [], coordinates: [], multiPolygonRings: [] }
    : request.mpa);
  const blockingReasons: string[] = [];
  const warnings: string[] = [];

  if (request.boundaryRevision) {
    const { componentId, versionId, previousCurrentVersionId } = request.boundaryRevision;
    const currentComponent = currentMpa?.spatialComponents?.find((component) => component.id === componentId);
    const proposedComponent = request.mpa.spatialComponents?.find((component) => component.id === componentId);
    const proposedVersion = proposedComponent?.boundaryVersions?.find((version) => version.id === versionId);
    const change = reviewForChange(
      "boundary-revision",
      componentId,
      baseline,
      request.mpa,
      currentComponent,
      proposedComponent,
      {
        proposedBoundary: proposedComponent && proposedVersion
          ? snapshotFromComponent(proposedComponent, proposedVersion)
          : undefined,
        baselineVersionId: previousCurrentVersionId,
        requiresBoundaryRevision: true,
      },
    );
    if (!currentMpa && !change.blockingReason) {
      change.blockingReason = "The current MPA record is unavailable for comparison.";
    }
    if (change.blockingReason) blockingReasons.push(change.blockingReason);
    const proposedMpa = getBoundaryRevisionPreviewMpa(request.mpa, componentId, versionId);
    const targetGeometry = proposedVersion?.geometry;
    if (!targetGeometry) {
      blockingReasons.push("The proposed boundary geometry is missing.");
    } else {
      blockingReasons.push(...validateMpaSpatialGeometry(targetGeometry)
        .map((error) => `${proposedComponent?.name || "Proposed component"}: ${error}`));
    }
    if (proposedMpa) {
      blockingReasons.push(...validateMpaSpatialContainment(
        proposedMpa.spatialComponents || [],
        new Set((proposedMpa.spatialComponents || [])
          .filter((component) => component.id === componentId || component.parentComponentId === componentId)
          .map((component) => component.id)),
      ));
      const extentResult = analyzeMpaSpatialExtent(proposedMpa.spatialComponents || []);
      if (proposedComponent && !proposedComponent.parentComponentId) {
        warnings.push(...extentResult.warnings, ...extentResult.errors);
      }
    }
    return {
      mpaId: request.mpa.id,
      changes: [change],
      blockingReasons: [...new Set(blockingReasons)],
      warnings: [...new Set(warnings)],
      canApprove: blockingReasons.length === 0,
    };
  }

  const currentComponents = request.action === "create" && !currentMpa
    ? []
    : getMpaSpatialComponents(baseline);
  const proposedComponents = getMpaSpatialComponents(request.mpa);
  const currentById = new Map(currentComponents.map((component) => [component.id, component]));
  const proposedById = new Map(proposedComponents.map((component) => [component.id, component]));
  const ids = new Set([...currentById.keys(), ...proposedById.keys()]);
  const changes: MpaSpatialChangeReview[] = [];
  const changedGeometryIds = new Set<string>();
  const containmentIds = new Set<string>();

  for (const componentId of ids) {
    const currentComponent = currentById.get(componentId);
    const proposedComponent = proposedById.get(componentId);
    let kind: MpaSpatialChangeKind | undefined;
    if (!currentComponent && proposedComponent) kind = "new-component";
    else if (currentComponent && !proposedComponent) kind = "component-removed";
    else if (currentComponent?.status !== "retired" && proposedComponent?.status === "retired") kind = "component-retirement";
    else if (currentComponent?.status === "retired" && proposedComponent?.status !== "retired") kind = "component-reactivation";
    else if (
      currentComponent && proposedComponent
      && !sameGeometry(
        snapshotFromComponent(currentComponent, uniqueCurrentVersion(currentComponent)).geometry,
        snapshotFromComponent(proposedComponent, uniqueCurrentVersion(proposedComponent)).geometry,
      )
    ) kind = "boundary-change";
    if (!kind) continue;

    if (proposedComponent && (!currentComponent || !sameGeometry(
      snapshotFromComponent(currentComponent, uniqueCurrentVersion(currentComponent)).geometry,
      snapshotFromComponent(proposedComponent, uniqueCurrentVersion(proposedComponent)).geometry,
    ))) {
      changedGeometryIds.add(componentId);
      blockingReasons.push(...validateMpaSpatialGeometry(proposedComponent.geometry)
        .map((error) => `${proposedComponent.name || "Proposed component"}: ${error}`));
    }
    if (proposedComponent && (
      changedGeometryIds.has(componentId)
      || (proposedComponent.parentComponentId && changedGeometryIds.has(proposedComponent.parentComponentId))
      || currentComponent?.parentComponentId !== proposedComponent.parentComponentId
    )) containmentIds.add(componentId);

    const change = reviewForChange(
      kind,
      componentId,
      baseline,
      request.mpa,
      currentComponent,
      proposedComponent,
    );
    if (change.blockingReason) blockingReasons.push(change.blockingReason);
    changes.push(change);
  }

  for (const component of proposedComponents) {
    if (component.parentComponentId && changedGeometryIds.has(component.parentComponentId)) {
      containmentIds.add(component.id);
    }
  }
  if (changes.length > 0) {
    blockingReasons.push(...validateMpaSpatialComponents(request.mpa.id, proposedComponents));
  }
  blockingReasons.push(...validateMpaSpatialContainment(proposedComponents, containmentIds));
  if (proposedComponents.some((component) => !component.parentComponentId
    && component.status !== "retired"
    && changedGeometryIds.has(component.id))) {
    const extentResult = analyzeMpaSpatialExtent(proposedComponents);
    warnings.push(...extentResult.warnings, ...extentResult.errors);
  }

  if (request.action === "update" && !currentMpa) {
    blockingReasons.push("The current MPA record is unavailable. This update cannot be approved.");
  }

  return {
    mpaId: request.mpa.id,
    changes,
    blockingReasons: [...new Set(blockingReasons)],
    warnings: [...new Set(warnings)],
    canApprove: blockingReasons.length === 0,
  };
}

export function countBoundaryGeometry(geometry: MpaSpatialGeometry): BoundaryGeometryCounts {
  return geometryCounts(geometry);
}
