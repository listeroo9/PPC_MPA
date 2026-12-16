import { sourceOnlyCoordinateSource } from "./spatialSourceDisplay.ts";
import type { MPA, MpaBoundaryVersion, MpaSpatialComponent } from "../data/mockData";
import {
  createMpaSpatialComponentId,
  getMpaSpatialComponents,
  projectSpatialComponentsToLegacyGeometry,
} from "./mpaSpatialComponents.ts";
import type { MpaSpatialComponentStatus } from "../data/mockData";
import { boundaryStatusLabel, verificationStatusLabel } from "./boundaryStatusLabels.ts";
import { resolveDisplayedArea } from "./displayedArea.ts";
import type { DisplayedArea } from "./gisArea.ts";
import {
  hasManualCoordinateInput,
  parseManualCoordinateRows,
  type CoordinateDisplayFormat,
  type ManualCoordinateFormat,
  type ManualCoordinateRow,
  type ParsedManualCoordinates,
  type ProjectedCoordinateSettings,
} from "./manualCoordinates.ts";

export interface ManualBoundaryComponentDraft {
  id: string;
  originalComponent?: MpaSpatialComponent;
  originalCoordinateInputSnapshot?: string;
  isCurrentVersionCorrection?: boolean;
  applyImmediately?: boolean;
  coordinatesReconstructed?: boolean;
  name: string;
  componentType: string;
  status: MpaSpatialComponentStatus;
  parentComponentId: string;
  displayOrder: number;
  coordinateFormat: ManualCoordinateFormat;
  displayAs: CoordinateDisplayFormat;
  coordinateRows: ManualCoordinateRow[];
  projectedSettings: ProjectedCoordinateSettings;
  rawCoordinateText: string;
  declaredAreaHa: string;
  sourceOrdinanceId: string;
}

export interface ManualBoundaryComponentEvaluation {
  draft: ManualBoundaryComponentDraft;
  parsed: ParsedManualCoordinates;
  isSourceOnly: boolean;
  error?: string;
  /** Unchanged saved geometry: its server value (or unavailable). Entered/edited geometry: a labelled client estimate. */
  boundaryArea?: DisplayedArea;
}

export interface ManualMpaSpatialFields {
  spatialComponents: MpaSpatialComponent[];
  coordinates: MPA["coordinates"];
  multiPolygonRings?: MPA["multiPolygonRings"];
  coordinateSource?: MPA["coordinateSource"];
  area: number;
}

export function preferredBoundaryVersionForDisplay(
  component: Pick<MpaSpatialComponent, "boundaryVersions">,
) {
  const versions = [...(component.boundaryVersions ?? [])].sort((a, b) =>
    (b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
  );
  return versions.find((version) => version.status === "current") ?? versions[0];
}

/** The boundary the read-only record card shows as "Recorded Boundary": the newest draft, otherwise the preferred display version. */
export function recordedBoundaryVersionForDisplay(
  component: Pick<MpaSpatialComponent, "boundaryVersions">,
) {
  return component.boundaryVersions
    ?.filter((version) => version.status === "draft")
    .sort((left, right) => (right.createdAt || "").localeCompare(left.createdAt || ""))[0]
    ?? preferredBoundaryVersionForDisplay(component);
}

/**
 * Area of the recorded boundary's OWN geometry (not the current version's): the server value measured on exactly that version, or
 * unavailable. A recorded version is saved geometry, so it is never estimated.
 */
export function recordedBoundaryArea(
  recordedBoundary: Pick<MpaBoundaryVersion, "geometry" | "gisArea"> | undefined,
): DisplayedArea {
  return resolveDisplayedArea(recordedBoundary?.geometry, recordedBoundary?.gisArea, "saved");
}

export function getParentBoundaryAvailability(
  component: Pick<MpaSpatialComponent, "boundaryVersions"> | undefined,
): { hasCurrentBoundary: boolean; statusLabel: string } {
  const currentBoundary = component?.boundaryVersions?.find((version) => version.status === "current");
  if (currentBoundary) {
    return {
      hasCurrentBoundary: true,
      statusLabel: `${boundaryStatusLabel(currentBoundary.status)} / ${verificationStatusLabel(currentBoundary.verificationStatus)}`,
    };
  }
  const recordedBoundary = component ? preferredBoundaryVersionForDisplay(component) : undefined;
  return {
    hasCurrentBoundary: false,
    statusLabel: recordedBoundary
      ? `${boundaryStatusLabel(recordedBoundary.status)} / ${verificationStatusLabel(recordedBoundary.verificationStatus)}`
      : "No recorded boundary",
  };
}

export function hasManualBoundaryInput(
  draft: Pick<ManualBoundaryComponentDraft, "coordinateFormat" | "coordinateRows" | "rawCoordinateText">,
): boolean {
  return draft.coordinateFormat === "textual-boundary"
    ? Boolean(draft.rawCoordinateText.trim())
    : draft.coordinateRows.some((row) => hasManualCoordinateInput(row, draft.coordinateFormat));
}

export const createManualCoordinateRow = (): ManualCoordinateRow => ({
  id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  longitude: "",
  latitude: "",
  longitudeDegrees: "",
  longitudeMinutes: "",
  longitudeSeconds: "",
  longitudeDirection: "E",
  latitudeDegrees: "",
  latitudeMinutes: "",
  latitudeSeconds: "",
  latitudeDirection: "N",
  longitudeDdmDegrees: "",
  longitudeDdmMinutes: "",
  longitudeDdmDirection: "E",
  latitudeDdmDegrees: "",
  latitudeDdmMinutes: "",
  latitudeDdmDirection: "N",
  easting: "",
  northing: "",
});

export function createManualBoundaryComponentDraft(displayOrder: number): ManualBoundaryComponentDraft {
  return {
    id: createMpaSpatialComponentId(),
    name: "",
    componentType: "",
    status: "active",
    parentComponentId: "",
    displayOrder,
    coordinateFormat: "geographic-decimal",
    displayAs: "original",
    coordinateRows: Array.from({ length: 3 }, createManualCoordinateRow),
    projectedSettings: { datum: "", projection: "", gridZone: "", hemisphere: "", epsgCode: "", unitsType: "unresolved" },
    rawCoordinateText: "",
    declaredAreaHa: "",
    sourceOrdinanceId: "",
  };
}

function coordinateInputSnapshot(draft: Pick<ManualBoundaryComponentDraft, "coordinateFormat" | "coordinateRows" | "projectedSettings" | "rawCoordinateText">): string {
  return JSON.stringify({
    coordinateFormat: draft.coordinateFormat,
    coordinateRows: draft.coordinateRows.map(({ id: _id, ...row }) => row),
    projectedSettings: draft.projectedSettings,
    rawCoordinateText: draft.rawCoordinateText,
  });
}

function sameRingCoordinates(first: [number, number][], second: [number, number][]): boolean {
  const withoutClosingPoint = (coordinates: [number, number][]) => {
    if (coordinates.length < 2) return coordinates;
    const [firstPoint] = coordinates;
    const lastPoint = coordinates[coordinates.length - 1];
    return firstPoint[0] === lastPoint[0] && firstPoint[1] === lastPoint[1]
      ? coordinates.slice(0, -1)
      : coordinates;
  };
  const a = withoutClosingPoint(first);
  const b = withoutClosingPoint(second);
  return a.length === b.length && a.every(([firstValue, secondValue], index) =>
    firstValue === b[index][0] && secondValue === b[index][1],
  );
}

function coordinateRowsFromComponent(
  component: MpaSpatialComponent,
  fallbackCoordinates: [number, number][],
  format: ManualCoordinateFormat,
): ManualCoordinateRow[] {
  const source = component.coordinateSource || component.compatibility?.inheritedCoordinateSource;
  const points = source?.points || [];
  const rows = points.map((point, index) => {
    const row = { ...createManualCoordinateRow(), id: `${component.id}-point-${index + 1}` };
    if (format === "geographic-dms") {
      const cells = point.rawCells || [];
      return {
        ...row,
        longitudeDegrees: cells[0] ?? String(point.longitudeDms?.degrees ?? ""),
        longitudeMinutes: cells[1] ?? String(point.longitudeDms?.minutes ?? ""),
        longitudeSeconds: cells[2] ?? String(point.longitudeDms?.seconds ?? ""),
        longitudeDirection: (cells[3] ?? point.longitudeDms?.hemisphere ?? "E") as "E" | "W",
        latitudeDegrees: cells[4] ?? String(point.latitudeDms?.degrees ?? ""),
        latitudeMinutes: cells[5] ?? String(point.latitudeDms?.minutes ?? ""),
        latitudeSeconds: cells[6] ?? String(point.latitudeDms?.seconds ?? ""),
        latitudeDirection: (cells[7] ?? point.latitudeDms?.hemisphere ?? "N") as "N" | "S",
      };
    }
    if (format === "geographic-ddm") {
      const cells = point.rawCells || [];
      return {
        ...row,
        longitudeDdmDegrees: cells[0] ?? String(point.longitudeDdm?.degrees ?? ""),
        longitudeDdmMinutes: cells[1] ?? String(point.longitudeDdm?.decimalMinutes ?? ""),
        longitudeDdmDirection: (cells[2] ?? point.longitudeDdm?.hemisphere ?? "E") as "E" | "W",
        latitudeDdmDegrees: cells[3] ?? String(point.latitudeDdm?.degrees ?? ""),
        latitudeDdmMinutes: cells[4] ?? String(point.latitudeDdm?.decimalMinutes ?? ""),
        latitudeDdmDirection: (cells[5] ?? point.latitudeDdm?.hemisphere ?? "N") as "N" | "S",
      };
    }
    if (format === "projected-xy") {
      return { ...row, easting: point.rawX ?? String(point.x ?? ""), northing: point.rawY ?? String(point.y ?? "") };
    }
    return {
      ...row,
      longitude: point.sourceLongitude ?? String(point.longitude ?? ""),
      latitude: point.sourceLatitude ?? String(point.latitude ?? ""),
    };
  });

  if (rows.length > 0) return rows.length >= 3 ? rows : [...rows, ...Array.from({ length: 3 - rows.length }, createManualCoordinateRow)];
  return fallbackCoordinates.map(([latitude, longitude], index) => ({
    ...createManualCoordinateRow(),
    id: `${component.id}-point-${index + 1}`,
    longitude: String(longitude),
    latitude: String(latitude),
  }));
}

export function hydrateManualBoundaryComponentDrafts(mpa: MPA): ManualBoundaryComponentDraft[] {
  return getMpaSpatialComponents(mpa).map((component) => {
    // A backend component keeps its source on a boundary version. A source-only draft (no polygon) is restored as written, never as decimal degrees.
    const source = component.coordinateSource || component.compatibility?.inheritedCoordinateSource || sourceOnlyCoordinateSource(component);
    const sourceType = source?.coordinateSourceType;
    const hasSourcePoints = Boolean(source?.points.length);
    const coordinateFormat: ManualCoordinateFormat = sourceType === "textual-boundary" && source?.rawCoordinateText
      ? "textual-boundary"
      : hasSourcePoints && (
        sourceType === "geographic-dms"
        || sourceType === "geographic-ddm"
        || sourceType === "projected-xy"
      )
        ? sourceType
        : "geographic-decimal";
    const fallbackCoordinates = component.geometry.polygons[0]?.exterior
      .map(([longitude, latitude]) => [latitude, longitude] as [number, number]) || [];
    const draft: ManualBoundaryComponentDraft = {
      id: component.id,
      originalComponent: component,
      coordinatesReconstructed: !source?.points.length && coordinateFormat !== "textual-boundary",
      name: component.name || "",
      componentType: component.componentType || "",
      status: component.status === "retired" ? "retired" : "active",
      parentComponentId: component.parentComponentId || "",
      displayOrder: component.displayOrder,
      coordinateFormat,
      displayAs: "original",
      coordinateRows: coordinateFormat === "textual-boundary"
        ? Array.from({ length: 3 }, createManualCoordinateRow)
        : coordinateRowsFromComponent(component, fallbackCoordinates, coordinateFormat),
      projectedSettings: {
        datum: source?.datum || "",
        projection: source?.projection || "",
        gridZone: source?.gridZone || "",
        hemisphere: source?.hemisphere || "",
        epsgCode: source?.epsgCode || "",
        unitsType: source?.unitsType || "unresolved",
      },
      rawCoordinateText: source?.rawCoordinateText || "",
      declaredAreaHa: component.declaredAreaHa === undefined ? "" : String(component.declaredAreaHa),
      sourceOrdinanceId: component.sourceOrdinanceId || "",
    };
    draft.originalCoordinateInputSnapshot = coordinateInputSnapshot(draft);
    return draft;
  });
}

export function reorderManualBoundaryComponent(
  drafts: ManualBoundaryComponentDraft[],
  componentId: string,
  direction: "up" | "down",
): ManualBoundaryComponentDraft[] {
  const ordered = [...drafts].sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id));
  const index = ordered.findIndex((component) => component.id === componentId);
  const nextIndex = index + (direction === "up" ? -1 : 1);
  if (index < 0 || nextIndex < 0 || nextIndex >= ordered.length) return ordered;
  [ordered[index], ordered[nextIndex]] = [ordered[nextIndex], ordered[index]];
  return ordered.map((component, displayOrder) => ({ ...component, displayOrder }));
}

export function removeManualBoundaryComponent(
  drafts: ManualBoundaryComponentDraft[],
  componentId: string,
): ManualBoundaryComponentDraft[] {
  const target = drafts.find((component) => component.id === componentId);
  if (!target) return drafts;
  const hasActiveChildren = drafts.some((component) =>
    component.parentComponentId === componentId && component.status !== "retired",
  );
  if (hasActiveChildren) return drafts;
  if (target.originalComponent && !target.originalComponent.compatibility) {
    return drafts.map((component) => component.id === componentId
      ? { ...component, status: "retired" }
      : component);
  }
  if (drafts.length <= 1 || drafts.some((component) => component.parentComponentId === componentId)) return drafts;
  return drafts
    .filter((component) => component.id !== componentId)
    .sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id))
    .map((component, displayOrder) => ({ ...component, displayOrder }));
}

export function reactivateManualBoundaryComponent(
  drafts: ManualBoundaryComponentDraft[],
  componentId: string,
): ManualBoundaryComponentDraft[] {
  const target = drafts.find((component) => component.id === componentId);
  if (!target) return drafts;
  if (target.parentComponentId) {
    const parent = drafts.find((component) => component.id === target.parentComponentId);
    if (!parent || parent.status === "retired") return drafts;
  }
  return drafts.map((component) => component.id === componentId
    ? { ...component, status: "active" }
    : component);
}

export function evaluateManualBoundaryComponent(
  draft: ManualBoundaryComponentDraft,
  options: { allowGeometryChanges?: boolean } = {},
): ManualBoundaryComponentEvaluation {
  const parsed = parseManualCoordinateRows(
    draft.coordinateRows,
    draft.coordinateFormat,
    {
      projectedSettings: draft.projectedSettings,
      rawCoordinateText: draft.rawCoordinateText,
    },
  );
  const hasBoundaryInput = hasManualBoundaryInput(draft);
  const isSourceOnly = parsed.status === "unresolved" && (
    (draft.coordinateFormat === "textual-boundary" && Boolean(draft.rawCoordinateText.trim()))
    || (draft.coordinateFormat === "projected-xy" && parsed.sourcePoints.length >= 3)
  );
  const originalPolygons = draft.originalComponent?.geometry.polygons || [];
  const hasComplexTopology = originalPolygons.length > 1
    || originalPolygons.some((polygon) => Boolean(polygon.holes?.length));
  if (
    hasComplexTopology
    && draft.originalCoordinateInputSnapshot !== coordinateInputSnapshot(draft)
  ) {
    return {
      draft,
      parsed,
      isSourceOnly,
      error: "This component contains multiple polygons or holes. Its coordinates cannot be edited safely here; the original geometry will be preserved.",
    };
  }
  if (parsed.error && !isSourceOnly && hasBoundaryInput) {
    return { draft, parsed, isSourceOnly, error: parsed.error };
  }

  const sourceExterior = draft.originalComponent?.geometry.polygons[0]?.exterior
    .map(([longitude, latitude]) => [latitude, longitude] as [number, number]) || [];
  const matchesOriginalExterior = sameRingCoordinates(sourceExterior, parsed.coordinates);
  if (
    draft.originalComponent
    && !options.allowGeometryChanges
    && !draft.isCurrentVersionCorrection
    && draft.originalCoordinateInputSnapshot !== coordinateInputSnapshot(draft)
  ) {
    return {
      draft,
      parsed,
      isSourceOnly,
      error: "Coordinate and provenance changes must be saved as a boundary revision, not an ordinary record edit.",
    };
  }
  if (
    draft.originalComponent
    && !matchesOriginalExterior
    && !options.allowGeometryChanges
    && !draft.isCurrentVersionCorrection
  ) {
    return {
      draft,
      parsed,
      isSourceOnly,
      error: "Coordinate edits to an existing component must use Revise Boundary. Use this form for metadata and source corrections.",
    };
  }
  const boundaryArea: DisplayedArea | undefined = parsed.status === "valid" && parsed.coordinates.length >= 3
    ? draft.originalComponent && matchesOriginalExterior
      // Unchanged saved geometry: only its own server value.
      ? resolveDisplayedArea(draft.originalComponent.geometry, draft.originalComponent.gisArea, "saved")
      // Entered or edited geometry is not saved yet: a labelled estimate (invalid topology is never estimated).
      : resolveDisplayedArea({
        type: "MultiPolygon",
        polygons: [{ exterior: parsed.coordinates.map(([latitude, longitude]) => [longitude, latitude] as [number, number]) }],
      }, undefined, "unsaved")
    : undefined;
  const declaredAreaText = draft.declaredAreaHa.trim();
  if (declaredAreaText && (!Number.isFinite(Number(declaredAreaText)) || Number(declaredAreaText) < 0)) {
    return { draft, parsed, isSourceOnly, boundaryArea, error: "Declared component area must be zero or greater, or left blank." };
  }
  return { draft, parsed, isSourceOnly, boundaryArea };
}

export function getManualBoundaryPreviewCoordinates(
  evaluations: ManualBoundaryComponentEvaluation[],
): [number, number][][] | null {
  const polygons = evaluations
    .flatMap((evaluation) => {
      if (evaluation.parsed.status !== "valid" || evaluation.parsed.coordinates.length < 3) return [];
      const original = evaluation.draft.originalComponent?.geometry.polygons;
      const firstExterior = original?.[0]?.exterior
        .map(([longitude, latitude]) => [latitude, longitude] as [number, number]);
      const matchesOriginal = firstExterior
        && sameRingCoordinates(firstExterior, evaluation.parsed.coordinates);
      return matchesOriginal && original
        ? original.map((polygon) => polygon.exterior.map(([longitude, latitude]) => [latitude, longitude] as [number, number]))
        : [evaluation.parsed.coordinates];
    });
  return polygons.length ? polygons : null;
}

export function buildMpaSpatialComponent(
  evaluation: ManualBoundaryComponentEvaluation,
  mpaId: string,
): MpaSpatialComponent {
  const { draft, parsed, isSourceOnly } = evaluation;
  const hasGeometry = parsed.status === "valid" && parsed.coordinates.length >= 3;
  const originalGeometry = draft.originalComponent?.geometry;
  const sourceGeometry = originalGeometry?.polygons[0]?.exterior.map(
    ([longitude, latitude]) => [latitude, longitude] as [number, number],
  ) || [];
  const coordinatesUnchanged = hasGeometry && sameRingCoordinates(sourceGeometry, parsed.coordinates);
  const sourceInputUnchanged = draft.originalCoordinateInputSnapshot === coordinateInputSnapshot(draft);
  const hasComplexTopology = Boolean(originalGeometry && (
    originalGeometry.polygons.length > 1
    || originalGeometry.polygons.some((polygon) => Boolean(polygon.holes?.length))
  ));
  const preserveComplexGeometry = Boolean(
    originalGeometry
    && hasComplexTopology
    && !sourceInputUnchanged,
  );
  let geometry: MpaSpatialComponent["geometry"] = !hasGeometry && originalGeometry
    ? originalGeometry
    : { type: "MultiPolygon", polygons: [] };
  if (hasGeometry) {
    if (originalGeometry && (coordinatesUnchanged || preserveComplexGeometry)) {
      geometry = originalGeometry;
    } else {
      const exterior = parsed.coordinates.map(([latitude, longitude]) => [longitude, latitude] as [number, number]);
      const [firstLongitude, firstLatitude] = exterior[0];
      const [lastLongitude, lastLatitude] = exterior[exterior.length - 1];
      if (firstLongitude !== lastLongitude || firstLatitude !== lastLatitude) {
        exterior.push([firstLongitude, firstLatitude]);
      }
      geometry = { type: "MultiPolygon", polygons: [{ exterior }] };
    }
  }

  const declaredAreaText = draft.declaredAreaHa.trim();
  const { compatibility: _compatibility, ...persistedOriginal } = draft.originalComponent || {};
  const boundaryVersions = draft.originalComponent?.boundaryVersions?.map((version) =>
    draft.isCurrentVersionCorrection && version.status === "current"
      ? {
        ...version,
        geometry,
        coordinateSource: sourceInputUnchanged
          ? version.coordinateSource
          : parsed.sourceMetadata,
        // The corrected geometry is not saved yet: its old server value is dropped (the save response brings the new one).
        gisArea: hasGeometry && !(coordinatesUnchanged || preserveComplexGeometry) ? undefined : version.gisArea,
        declaredAreaHa: declaredAreaText ? Number(declaredAreaText) : undefined,
        verificationStatus: hasGeometry ? "unreviewed" : version.verificationStatus,
      }
      : version,
  );
  return {
    ...persistedOriginal,
    id: draft.id,
    mpaId,
    status: draft.status,
    name: draft.name.trim() || undefined,
    componentType: draft.componentType.trim() || undefined,
    parentComponentId: draft.parentComponentId || undefined,
    displayOrder: draft.displayOrder,
    geometry,
    // Kept only while the geometry is the original one; replaced geometry has no server value until it is saved and read back.
    gisArea: hasGeometry && !(coordinatesUnchanged || preserveComplexGeometry) ? undefined : draft.originalComponent?.gisArea,
    declaredAreaHa: declaredAreaText ? Number(declaredAreaText) : undefined,
    coordinateSource: sourceInputUnchanged && draft.originalComponent
      ? draft.originalComponent.coordinateSource || draft.originalComponent.compatibility?.inheritedCoordinateSource
      : hasManualBoundaryInput(draft) ? parsed.sourceMetadata : undefined,
    geometryStatus: coordinatesUnchanged || preserveComplexGeometry
      ? draft.originalComponent?.geometryStatus
      : hasGeometry ? "candidate" : isSourceOnly ? "needs-review" : "none",
    verificationStatus: coordinatesUnchanged || preserveComplexGeometry
      ? draft.originalComponent?.verificationStatus
      : hasGeometry ? "unreviewed" : isSourceOnly ? "unresolved" : undefined,
    sourceOrdinanceId: draft.sourceOrdinanceId || undefined,
    boundaryVersions,
  };
}

export function buildManualMpaSpatialFields(
  evaluations: ManualBoundaryComponentEvaluation[],
  mpaId: string,
): ManualMpaSpatialFields {
  const spatialComponents = evaluations.map((evaluation) => buildMpaSpatialComponent(
    evaluation,
    mpaId,
  ));
  const projection = projectSpatialComponentsToLegacyGeometry(spatialComponents);
  // A pre-save extent is only an estimate; the saved record's area comes from the server.
  const area = Number.NaN;
  const activeComponents = spatialComponents.filter((component) => component.status !== "retired");
  return {
    spatialComponents,
    coordinates: projection?.coordinates || [],
    multiPolygonRings: projection?.multiPolygonRings,
    coordinateSource: activeComponents.length === 1 ? activeComponents[0].coordinateSource : undefined,
    area,
  };
}
