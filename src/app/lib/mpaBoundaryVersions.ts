import type {
  MPA,
  MpaBoundaryVersion,
  MpaSpatialComponent,
  MpaSpatialGeometry,
} from "../data/mockData";
import {
  calculateMpaSpatialExtentAreaHa,
  calculateMpaSpatialComponentAreaHa,
  projectSpatialComponentsToLegacyGeometry,
  validateMpaSpatialContainment,
  validateMpaSpatialGeometry,
} from "./mpaSpatialComponents.ts";

export interface BoundaryRevisionInput {
  geometry: MpaSpatialGeometry;
  coordinateSource?: MpaSpatialComponent["coordinateSource"];
  calculatedAreaHa?: number;
  declaredAreaHa?: number;
  sourceOrdinanceId: string;
  effectiveDate: string;
  verificationStatus?: MpaBoundaryVersion["verificationStatus"];
  createdBy?: string;
}

export interface BoundaryVerificationReview {
  reviewerId: string;
  reviewerName: string;
  note?: string;
  reviewedAt?: string;
}

function createVersionId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return `mpa-boundary-version-${uuid || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`;
}

function cloneGeometry(geometry: MpaSpatialGeometry): MpaSpatialGeometry {
  return {
    type: "MultiPolygon",
    polygons: geometry.polygons.map((polygon) => ({
      exterior: polygon.exterior.map(([longitude, latitude]) => [longitude, latitude]),
      ...(polygon.holes
        ? { holes: polygon.holes.map((ring) => ring.map(([longitude, latitude]) => [longitude, latitude])) }
        : {}),
    })),
  };
}

function versionFromComponent(
  component: MpaSpatialComponent,
  status: MpaBoundaryVersion["status"] = "current",
): MpaBoundaryVersion {
  return {
    id: createVersionId(),
    spatialComponentId: component.id,
    geometry: cloneGeometry(component.geometry),
    coordinateSource: component.coordinateSource ? structuredClone(component.coordinateSource) : undefined,
    calculatedAreaHa: component.calculatedAreaHa,
    declaredAreaHa: component.declaredAreaHa,
    sourceOrdinanceId: component.sourceOrdinanceId,
    status,
    verificationStatus: component.verificationStatus || "unreviewed",
    createdAt: new Date().toISOString(),
  };
}

export function hasMappedBoundaryGeometry(geometry: MpaSpatialGeometry): boolean {
  return geometry.polygons.some((polygon) => polygon.exterior.length >= 3);
}

function projectCurrentVersion(component: MpaSpatialComponent): MpaSpatialComponent {
  const current = component.boundaryVersions?.filter((version) => version.status === "current") || [];
  if (current.length !== 1) return component;
  const [version] = current;
  return {
    ...component,
    geometry: cloneGeometry(version.geometry),
    coordinateSource: version.coordinateSource,
    calculatedAreaHa: version.calculatedAreaHa,
    declaredAreaHa: version.declaredAreaHa,
    verificationStatus: version.verificationStatus,
  };
}

export function ensureInitialBoundaryVersions(mpa: MPA): MPA {
  const spatialComponents = (mpa.spatialComponents || []).map((component) => {
    const versions = component.boundaryVersions?.length
      ? component.boundaryVersions
      : hasMappedBoundaryGeometry(component.geometry)
        ? [versionFromComponent(component)]
        : undefined;
    return projectCurrentVersion({ ...component, boundaryVersions: versions });
  });
  return withCurrentGeometryProjection(mpa, spatialComponents);
}

export function withCurrentGeometryProjection(mpa: MPA, components: MpaSpatialComponent[]): MPA {
  const spatialComponents = components.map(projectCurrentVersion);
  const extent = calculateMpaSpatialExtentAreaHa(spatialComponents);
  const legacy = projectSpatialComponentsToLegacyGeometry(spatialComponents);
  return {
    ...mpa,
    spatialComponents,
    area: extent ?? Number.NaN,
    coordinates: legacy?.coordinates || [],
    multiPolygonRings: legacy?.multiPolygonRings,
  };
}

export function createBoundaryRevision(
  mpa: MPA,
  componentId: string,
  input: BoundaryRevisionInput,
  status: "current" | "pending",
): { mpa: MPA; versionId: string } {
  if (!input.sourceOrdinanceId.trim()) throw new Error("Select the ordinance supporting this boundary revision.");
  if (!input.effectiveDate.trim()) throw new Error("Enter the boundary revision effective date.");
  if (!hasMappedBoundaryGeometry(input.geometry)) throw new Error("A boundary revision requires mapped geometry.");
  const geometryErrors = validateMpaSpatialGeometry(input.geometry);
  if (geometryErrors.length) throw new Error(`Boundary revision geometry is invalid: ${geometryErrors.join(" ")}`);

  let versionId = "";
  const spatialComponents = (mpa.spatialComponents || []).map((original) => {
    if (original.id !== componentId) return original;
    const componentWithHistory = original.boundaryVersions?.length
      ? original
      : {
        ...original,
        boundaryVersions: hasMappedBoundaryGeometry(original.geometry)
          ? [versionFromComponent(original)]
          : [],
      };
    const { compatibility: _compatibility, ...component } = componentWithHistory;
    const existingCurrent = component.boundaryVersions?.filter((version) => version.status === "current") || [];
    if (existingCurrent.length > 1) {
      throw new Error(`Component ${componentId} has more than one current boundary version.`);
    }
    if (component.boundaryVersions?.some((version) => version.status === "pending")) {
      throw new Error(`Component ${componentId} already has a pending boundary revision.`);
    }
    const now = new Date().toISOString();
    const revision: MpaBoundaryVersion = {
      ...input,
      id: createVersionId(),
      spatialComponentId: componentId,
      geometry: cloneGeometry(input.geometry),
      coordinateSource: input.coordinateSource ? structuredClone(input.coordinateSource) : undefined,
      calculatedAreaHa: calculateMpaSpatialComponentAreaHa({
        id: componentId,
        mpaId: mpa.id,
        displayOrder: component.displayOrder,
        geometry: input.geometry,
      }) ?? input.calculatedAreaHa,
      verificationStatus: "unreviewed",
      status,
      createdAt: now,
    };
    versionId = revision.id;
    const boundaryVersions = [...(component.boundaryVersions || [])];
    if (status === "current") {
      for (let index = 0; index < boundaryVersions.length; index += 1) {
        if (boundaryVersions[index].status === "current") {
          boundaryVersions[index] = { ...boundaryVersions[index], status: "historical" };
        }
      }
    }
    boundaryVersions.push(revision);
    return projectCurrentVersion({ ...component, boundaryVersions });
  });
  if (!versionId) throw new Error(`Spatial component ${componentId} was not found.`);
  if (status === "current") {
    const affectedContainmentIds = new Set(spatialComponents
      .filter((component) => component.id === componentId || component.parentComponentId === componentId)
      .map((component) => component.id));
    const containmentErrors = validateMpaSpatialContainment(spatialComponents, affectedContainmentIds);
    if (containmentErrors.length) throw new Error(containmentErrors[0]);
  }
  return { mpa: withCurrentGeometryProjection(mpa, spatialComponents), versionId };
}

export function promotePendingBoundaryVersion(
  mpa: MPA,
  componentId: string,
  versionId: string,
  verificationReview?: BoundaryVerificationReview,
): MPA {
  let found = false;
  const spatialComponents = (mpa.spatialComponents || []).map((component) => {
    if (component.id !== componentId) return component;
    const versions = component.boundaryVersions || [];
    const target = versions.find((version) => version.id === versionId);
    if (!target || target.status !== "pending" || target.spatialComponentId !== componentId) {
      throw new Error("The pending boundary version could not be found for approval.");
    }
    found = true;
    const currentCount = versions.filter((version) => version.status === "current").length;
    if (currentCount > 1) throw new Error("Approval blocked because this component has multiple current boundary versions.");
    return projectCurrentVersion({
      ...component,
      boundaryVersions: versions.map((version) => version.id === versionId
        ? {
          ...version,
          status: "current",
          verificationStatus: verificationReview ? "verified" : "unreviewed",
          ...(verificationReview ? { sourceChecked: true } : {}),
          ...(verificationReview ? {
            verificationReviewedBy: verificationReview.reviewerId,
            verificationReviewedByName: verificationReview.reviewerName,
            verificationReviewedAt: verificationReview.reviewedAt || new Date().toISOString(),
            verificationNote: verificationReview.note?.trim() || undefined,
          } : {}),
        }
        : version.status === "current"
          ? { ...version, status: "historical" }
          : version),
    });
  });
  if (!found) throw new Error(`Spatial component ${componentId} was not found.`);
  const promotedComponent = spatialComponents.find((component) => component.id === componentId);
  const promotedGeometry = promotedComponent && projectCurrentVersion(promotedComponent).geometry;
  const geometryError = promotedGeometry
    ? validateMpaSpatialGeometry(promotedGeometry)[0]
    : "The promoted boundary geometry is unavailable.";
  const affectedContainmentIds = new Set(spatialComponents
    .filter((component) => component.id === componentId || component.parentComponentId === componentId)
    .map((component) => component.id));
  const containmentError = validateMpaSpatialContainment(spatialComponents, affectedContainmentIds)[0];
  const blockingError = geometryError || containmentError;
  if (blockingError) throw new Error(blockingError);
  return withCurrentGeometryProjection(mpa, spatialComponents);
}

export function getBoundaryRevisionPreviewMpa(
  mpa: MPA,
  componentId: string,
  versionId: string,
): MPA | undefined {
  const component = mpa.spatialComponents?.find((item) => item.id === componentId);
  const target = component?.boundaryVersions?.find((version) =>
    version.id === versionId && version.status === "pending",
  );
  if (!component || !target) return undefined;
  const spatialComponents = (mpa.spatialComponents || []).map((item) => item.id !== componentId
    ? item
    : {
      ...item,
      boundaryVersions: (item.boundaryVersions || []).map((version) => version.id === versionId
        ? { ...version, status: "current" as const }
        : version.status === "current"
          ? { ...version, status: "historical" as const }
          : version),
    });
  return withCurrentGeometryProjection(mpa, spatialComponents);
}

export function rejectPendingBoundaryVersion(
  mpa: MPA,
  componentId: string,
  versionId: string,
  review?: BoundaryVerificationReview,
): MPA {
  const spatialComponents = (mpa.spatialComponents || []).map((component) => {
    if (component.id !== componentId) return component;
    return projectCurrentVersion({
      ...component,
      boundaryVersions: (component.boundaryVersions || []).map((version) =>
        version.id === versionId && version.status === "pending"
          ? {
            ...version,
            status: "rejected",
            verificationStatus: "rejected",
            ...(review ? {
              verificationReviewedBy: review.reviewerId,
              verificationReviewedByName: review.reviewerName,
              verificationReviewedAt: review.reviewedAt || new Date().toISOString(),
              verificationNote: review.note?.trim() || undefined,
            } : {}),
          }
          : version,
      ),
    });
  });
  return withCurrentGeometryProjection(mpa, spatialComponents);
}

export function verifyCurrentBoundaryVersion(
  mpa: MPA,
  componentId: string,
  versionId: string,
  review: BoundaryVerificationReview,
): MPA {
  let found = false;
  const spatialComponents = (mpa.spatialComponents || []).map((component) => {
    if (component.id !== componentId) return component;
    return projectCurrentVersion({
      ...component,
      boundaryVersions: (component.boundaryVersions || []).map((version) => {
        if (version.id !== versionId || version.status !== "current") return version;
        if (version.spatialComponentId !== componentId) {
          throw new Error("The boundary version belongs to another spatial component.");
        }
        found = true;
        return {
          ...version,
          verificationStatus: "verified",
          sourceChecked: true,
          verificationReviewedBy: review.reviewerId,
          verificationReviewedByName: review.reviewerName,
          verificationReviewedAt: review.reviewedAt || new Date().toISOString(),
          verificationNote: review.note?.trim() || undefined,
        };
      }),
    });
  });
  if (!found) throw new Error("Only the current boundary version can be verified directly.");
  return withCurrentGeometryProjection(mpa, spatialComponents);
}

export function validateBoundaryVersions(components: MpaSpatialComponent[]): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const component of components) {
    let currentCount = 0;
    for (const version of component.boundaryVersions || []) {
      if (ids.has(version.id)) errors.push(`Duplicate boundary version ID: ${version.id}.`);
      ids.add(version.id);
      if (version.spatialComponentId !== component.id) {
        errors.push(`Boundary version ${version.id} belongs to another component.`);
      }
      if (version.status === "current") currentCount += 1;
    }
    if (currentCount > 1) errors.push(`Component ${component.id} has more than one current boundary version.`);
  }
  return errors;
}

export function calculateVersionAreaHa(version: MpaBoundaryVersion): number | undefined {
  return calculateMpaSpatialComponentAreaHa({
    id: version.spatialComponentId,
    mpaId: "",
    displayOrder: 0,
    geometry: version.geometry,
  });
}
