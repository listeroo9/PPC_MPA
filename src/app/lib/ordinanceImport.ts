import proj4 from "proj4";

export type ImportReviewStatus = "confirmed" | "needs-review" | "uncertain";
export type VerificationStatus = "unreviewed" | "reviewed" | "verified" | "rejected" | "unresolved";
export type GeometryStatus = "none" | "candidate" | "needs-review" | "verified" | "published" | "rejected";
export type LegalRuleType = "prohibited" | "conditional" | "exception" | "management" | "governance" | "other";
export type LegalRuleScope = "ordinance-wide" | "section-specific" | "spatial-component-specific" | "zone-specific" | "site-specific";
export type CoordinateSourceType = "geographic-dms" | "geographic-ddm" | "geographic-decimal" | "projected-xy" | "projected" | "local-grid" | "bearing-distance" | "unknown";
export type SpatialSourceType = "geographic-dms" | "geographic-ddm" | "geographic-decimal" | "projected-xy" | "bearing-distance" | "textual-boundary" | "map-reference" | "unknown";
export type SpatialSourceConfidence = "high" | "medium" | "low";
export type SpatialGeometryReadiness = "ready" | "needs-review" | "blocked" | "not-applicable";
export type ImportedMpaType = "core" | "buffer" | "multiple-use" | "fishery-reserve" | "unclassified";
export type AxisConfidence = "verified" | "likely" | "ambiguous" | "unknown";
export type DateCandidateClass = "legal" | "template-footer" | "signature-certification" | "unknown";
export type ProjectedAxisOrder = "unresolved" | "x-easting-y-northing" | "x-northing-y-easting";
export type ProjectedUnits = "unresolved" | "meters" | "feet" | "other" | "unknown";
export type ProjectedCrsVerification = "unresolved" | "entered" | "verified";
export type ProjectedTransformationState = "not-available" | "ready" | "completed" | "failed";
export type ProjectedTransformationReview = "unreviewed" | "confirmed";
export type BearingDistanceSegmentStatus = "unreviewed" | "verified" | "unresolved" | "excluded";
export type BearingDistanceAnchorStatus = "unresolved" | "described" | "coordinate-provided" | "verified";

export interface BearingDistanceSegment {
  id: string;
  sequence: number;
  fromLabel?: string;
  toLabel?: string;
  rawBearing: string;
  normalizedBearing?: { quadrantStart: "N" | "S"; degrees: number; minutes?: number; seconds?: number; quadrantEnd: "E" | "W" };
  rawDistance: string;
  distance?: number;
  unit?: "meters" | "feet" | "other" | "unresolved";
  monumentOrReference?: string;
  verification: BearingDistanceSegmentStatus;
  warnings: string[];
  rawText: string;
}

export interface SourceProvenance {
  fileName?: string;
  page?: number;
  section?: string;
  table?: string;
  figure?: string;
  originalText?: string;
  sourceLocation?: string;
  verification?: VerificationStatus;
  reviewedBy?: string;
  reviewedAt?: string;
  correctedValue?: string;
  correctionReason?: string;
}

export interface ImportedDate extends SourceProvenance {
  value: string;
  role: "session" | "adopted" | "certified" | "approved" | "published" | "effective" | "other";
  candidateClass?: DateCandidateClass;
  classificationReason?: string;
}

export interface ImportedArea extends SourceProvenance {
  value: number;
  unit: string;
  scope?: string;
  areaType: "total-declared" | "component-declared" | "zone" | "site" | "calculated-geometry" | "other";
}

export interface OrdinanceAmendmentRelationship extends SourceProvenance {
  referencedOrdinanceNumber: string;
  referencedOrdinanceId?: string;
  amendmentType: "amends" | "repeals" | "replaces" | "references" | "other";
  affectedSection?: string;
  verification?: VerificationStatus;
}

export interface ImportedLegalRule extends SourceProvenance {
  type: LegalRuleType;
  description: string;
  scope?: LegalRuleScope;
  spatialComponentId?: string;
  verification?: VerificationStatus;
}

export interface ImportedMapReference extends SourceProvenance {
  label: string;
  type: "map" | "figure" | "appendix" | "schedule" | "other";
  description?: string;
  verification?: VerificationStatus;
}

export interface ImportedCoordinatePoint extends SourceProvenance {
  pointNumber?: number;
  sourceLatitude?: string;
  sourceLongitude?: string;
  latitude?: number;
  longitude?: number;
  rawCoordinateText?: string;
  rawRowText?: string;
  rawCells?: string[];
  candidateFirst?: string;
  candidateSecond?: string;
  axisConfidence?: AxisConfidence;
  validation?: "valid" | "invalid" | "unresolved" | "unreviewed";
  verification?: VerificationStatus;
  excluded?: boolean;
  longitudeDms?: { degrees?: number; minutes?: number; seconds?: number; hemisphere?: "E" | "W" };
  latitudeDms?: { degrees?: number; minutes?: number; seconds?: number; hemisphere?: "N" | "S" };
  longitudeDdm?: { degrees?: number; decimalMinutes?: number; hemisphere?: "E" | "W" };
  latitudeDdm?: { degrees?: number; decimalMinutes?: number; hemisphere?: "N" | "S" };
  rawX?: string;
  rawY?: string;
  x?: number;
  y?: number;
  transformedLatitude?: number;
  transformedLongitude?: number;
}

export interface ImportedCoordinateTable extends SourceProvenance {
  id: string;
  label?: string;
  componentId?: string;
  sourceColumnOrder?: "latitude-longitude" | "longitude-latitude" | "other";
  coordinateSourceType?: CoordinateSourceType;
  rawCrsText?: string;
  datum?: string;
  projection?: string;
  gridZone?: string;
  epsgCode?: string;
  units?: string;
  unitsType?: ProjectedUnits;
  unitsDescription?: string;
  axisOrder?: ProjectedAxisOrder;
  crsVerification?: ProjectedCrsVerification;
  transformationState?: ProjectedTransformationState;
  transformationReview?: ProjectedTransformationReview;
  transformationWarning?: string;
  reviewerNotes?: string;
  tableConfirmation?: ProjectedTransformationReview;
  axisConfidence?: AxisConfidence;
  points: ImportedCoordinatePoint[];
  verification?: VerificationStatus;
  warnings?: string[];
}

export type GeographicDmsPayload = { kind: "geographic-dms"; coordinateTable: ImportedCoordinateTable };
export type GeographicDdmPayload = { kind: "geographic-ddm"; rawText: string; coordinateTable: ImportedCoordinateTable };
export type GeographicDecimalPayload = { kind: "geographic-decimal"; coordinateTable: ImportedCoordinateTable };
export type ProjectedXyPayload = { kind: "projected-xy"; rawText: string; coordinateTable: ImportedCoordinateTable; xAxis?: string; yAxis?: string; units?: string; crsRawText?: string; crsVerification?: ProjectedCrsVerification; transformedLatitude?: number; transformedLongitude?: number };
export type BearingDistancePayload = {
  kind: "bearing-distance";
  rawText: string;
  sourcePage?: number;
  sourceSection?: string;
  componentLabel?: string;
  anchor?: string;
  anchorStatus: BearingDistanceAnchorStatus;
  segments: BearingDistanceSegment[];
  defaultDistanceUnit?: "meters" | "feet" | "other" | "unresolved";
  sequence?: string;
  sequenceConfirmed: boolean;
  warnings: string[];
  verification: VerificationStatus;
};
export type TextualBoundaryPayload = {
  kind: "textual-boundary";
  rawText: string;
  sourcePage?: number;
  sourceSection?: string;
  componentLabel?: string;
  landmarks: string[];
  interpretationStatus: "needs-review" | "verified" | "unresolved";
  reviewerNotes: string[];
  warnings: string[];
  verification: VerificationStatus;
};
export type MapReferencePayload = {
  kind: "map-reference";
  rawText: string;
  reference?: string;
  sourcePage?: number;
  sourceSection?: string;
  componentLabel?: string;
  description?: string;
  linkedDocument?: string;
  reviewerNotes: string[];
  verification: VerificationStatus;
  geometryReadiness: SpatialGeometryReadiness;
};
export type UnknownSpatialPayload = { kind: "unknown"; rawText: string };
export type ImportedSpatialPayload = GeographicDmsPayload | GeographicDdmPayload | GeographicDecimalPayload | ProjectedXyPayload | BearingDistancePayload | TextualBoundaryPayload | MapReferencePayload | UnknownSpatialPayload;

export interface ImportedSpatialSource {
  id: string;
  componentId?: string;
  label: string;
  page?: number;
  rawText: string;
  sourceType: SpatialSourceType;
  classificationConfidence: SpatialSourceConfidence;
  verification: VerificationStatus;
  geometryReadiness: SpatialGeometryReadiness;
  warnings: string[];
  payload: ImportedSpatialPayload;
}

export interface ImportedSpatialComponent extends SourceProvenance {
  id: string;
  name: string;
  type?: string;
  zone?: string;
  site?: string;
  parentComponentId?: string;
  declaredAreas?: ImportedArea[];
  boundaryDescription?: string;
  coordinateTables?: ImportedCoordinateTable[];
  bearingDistance?: BearingDistancePayload & { id: string };
  textualBoundary?: TextualBoundaryPayload & { id: string };
  mapReference?: MapReferencePayload & { id: string };
  coordinateSourceType?: CoordinateSourceType;
  rawCrsText?: string;
  mapReferences?: ImportedMapReference[];
  geometry?: { status: GeometryStatus; ring?: [number, number][]; sourceTableId?: string };
  verification?: VerificationStatus;
}

export interface OrdinanceSourceDocument {
  fileName?: string;
  fileType: string;
  fileSize?: number;
  importDate: string;
  storageKey?: string;
  pageCount?: number;
}

export interface SourceTrace extends SourceProvenance {
  originalText: string;
  status: ImportReviewStatus;
}

export interface ImportedActivity extends SourceTrace {
  name: string;
  description?: string;
  icon?: string;
}

export interface ImportedPenalty extends SourceTrace {
  offense: string;
  amount?: number;
  currency?: string;
  additionalConsequences: string[];
}

export interface ImportedBuffer extends SourceTrace {
  distance: number;
  unit: "meters" | "kilometers";
  geometryStatus: "not-generated";
}

export interface ImportedSubarea extends SourceTrace {
  name: string;
  areaHa: number;
}

export interface ImportedSpatialArea extends SourceTrace {
  name: string;
  declaredAreaHa?: number;
  calculatedAreaHa?: number;
  pointCount: number;
  geometryStatus: "needs-verification" | "verified";
  ring?: [number, number][];
}

export type ImportedSectionCategory = "title" | "policy" | "definitions" | "scope" | "prohibitions" | "exceptions" | "implementation" | "governance" | "boundary_marking" | "penalties" | "additional_penalties" | "no_contest" | "effectivity" | "other";

export interface ImportedSection extends SourceTrace {
  number: number;
  heading: string;
  text: string;
  category: ImportedSectionCategory;
}

export interface ImportedOrdinanceData {
  sourceDocument: OrdinanceSourceDocument;
  ordinanceNumber?: string;
  ordinanceNumberSource?: SourceTrace;
  title?: string;
  titleSource?: SourceTrace;
  dateAdopted?: string;
  effectivity?: string;
  issuingBody?: string;
  location?: string;
  locationSource?: SourceTrace;
  bay?: string;
  mpaName?: string;
  mpaNameSource?: SourceTrace;
  mpaNameVerification?: VerificationStatus;
  mpaType?: ImportedMpaType;
  mpaTypeCandidate?: ImportedMpaType;
  mpaTypeVerification?: VerificationStatus;
  locationVerification?: VerificationStatus;
  barangay?: string;
  barangaySource?: SourceTrace;
  city?: string;
  province?: string;
  locations?: string[];
  barangays?: string[];
  dates?: ImportedDate[];
  areas?: ImportedArea[];
  amendmentRelationships?: OrdinanceAmendmentRelationship[];
  legalRules?: ImportedLegalRule[];
  spatialComponents?: ImportedSpatialComponent[];
  spatialSources?: ImportedSpatialSource[];
  mapReferences?: ImportedMapReference[];
  verification?: VerificationStatus;
  review?: { reviewedBy?: string; reviewedAt?: string; notes?: string; submittedAt?: string; submittedBy?: string; submissionId?: string };
  declaredAreaHa?: number;
  declaredAreaSource?: SourceTrace;
  subareas: ImportedSubarea[];
  spatialAreas: ImportedSpatialArea[];
  spatialReviewRequired: boolean;
  sections: ImportedSection[];
  purpose?: string;
  prohibitedActivities: ImportedActivity[];
  conditionalActivities: ImportedActivity[];
  penalties: ImportedPenalty[];
  buffers: ImportedBuffer[];
  warnings: { message: string; field?: string; page?: number; sourceText?: string; severity?: "info" | "warning" | "error"; blocking?: boolean; verificationImpact?: VerificationStatus }[];
  reviewStatus: ImportReviewStatus;
}

export interface OrdinanceReadiness {
  metadataReady: boolean;
  spatialReady: boolean;
  blockingIssues: number;
  unresolvedPoints: number;
  spatialBlockerReason?: string;
}

const projectedCrsDefinitions: Record<string, string> = {
  "EPSG:4326": "+proj=longlat +datum=WGS84 +no_defs +type=crs",
  "EPSG:4683": "+proj=longlat +ellps=GRS80 +no_defs +type=crs",
  "EPSG:32651": "+proj=utm +zone=51 +datum=WGS84 +units=m +no_defs +type=crs",
};
Object.entries(projectedCrsDefinitions).forEach(([code, definition]) => proj4.defs(code, definition));

export function normalizeProjectedEpsg(value?: string): string | undefined {
  const match = value?.trim().match(/^(?:EPSG\s*:\s*)?(\d+)$/i);
  return match ? `EPSG:${match[1]}` : undefined;
}

export function resolveProjectedCrs(value?: string): { code?: string; description?: string; error?: string } {
  const code = normalizeProjectedEpsg(value);
  if (!code) return { error: "Enter a valid EPSG code, for example EPSG:32651." };
  const definition = projectedCrsDefinitions[code];
  if (!definition) return { code, error: `${code} is not available in the configured transformation library.` };
  return { code, description: definition };
}

export function transformProjectedCoordinateTable(table: ImportedCoordinateTable): ImportedCoordinateTable {
  const crs = resolveProjectedCrs(table.epsgCode || table.rawCrsText);
  const units = table.unitsType || "unresolved";
  const axisOrder = table.axisOrder || "unresolved";
  if (table.crsVerification !== "verified" || !crs.code || crs.error || axisOrder === "unresolved" || (units !== "meters" && units !== "feet")) {
    return { ...table, transformationState: "not-available", transformationWarning: crs.error || "Confirm axis order, supported units, and CRS before transformation." };
  }
  try {
    const transformedPoints = table.points.map((point) => {
      if (point.excluded) return point;
      const first = Number(point.rawX ?? point.candidateFirst);
      const second = Number(point.rawY ?? point.candidateSecond);
      if (!Number.isFinite(first) || !Number.isFinite(second)) throw new Error("One or more projected rows has non-numeric raw X/Y values.");
      const [rawEasting, rawNorthing] = axisOrder === "x-northing-y-easting" ? [second, first] : [first, second];
      const unitScale = units === "feet" ? 0.3048 : 1;
      const [longitude, latitude] = proj4(crs.code!, "EPSG:4326", [rawEasting * unitScale, rawNorthing * unitScale]);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) throw new Error("Transformation produced coordinates outside valid latitude/longitude ranges.");
      return { ...point, transformedLatitude: latitude, transformedLongitude: longitude, validation: "valid" as const, verification: "unreviewed" as const };
    });
    const included = transformedPoints.filter((point) => !point.excluded);
    const unique = new Set(included.map((point) => `${point.transformedLatitude},${point.transformedLongitude}`)).size;
    if (included.length < 3 || unique < 3) throw new Error("At least three unique included transformed points are required.");
    return { ...table, points: transformedPoints, transformationState: "completed", transformationReview: "unreviewed", tableConfirmation: "unreviewed", transformationWarning: undefined };
  } catch (error) {
    return { ...table, transformationState: "failed", transformationReview: "unreviewed", tableConfirmation: "unreviewed", transformationWarning: error instanceof Error ? error.message : "Projected transformation failed." };
  }
}

function projectedCoordinateReadiness(source: ImportedSpatialSource): SpatialGeometryReadiness {
  if (source.payload.kind !== "projected-xy") return "blocked";
  const table = source.payload.coordinateTable;
  if (table.crsVerification !== "verified") return "blocked";
  if (table.transformationState === "failed") return "blocked";
  if (table.transformationState !== "completed" || table.transformationReview !== "confirmed" || table.tableConfirmation !== "confirmed") return "needs-review";
  const points = table.points.filter((point) => !point.excluded);
  const valid = points.length >= 3 && points.every((point) => point.validation === "valid" && Number.isFinite(point.transformedLatitude) && Number.isFinite(point.transformedLongitude));
  const unique = new Set(points.map((point) => `${point.transformedLatitude},${point.transformedLongitude}`)).size >= 3;
  return valid && unique ? "ready" : "blocked";
}

function coordinateReadiness(source: ImportedSpatialSource): SpatialGeometryReadiness {
  if (source.sourceType === "unknown" || source.sourceType === "bearing-distance") return "blocked";
  if (source.sourceType === "projected-xy") return projectedCoordinateReadiness(source);
  const payload = source.payload;
  if (payload.kind !== "geographic-dms" && payload.kind !== "geographic-decimal" && payload.kind !== "geographic-ddm") return "not-applicable";
  const points = payload.coordinateTable.points.filter((point) => !point.excluded);
  if (points.length < 3) return "needs-review";
  const valid = points.every((point) => point.validation === "valid" && Number.isFinite(point.latitude) && Number.isFinite(point.longitude));
  const verified = points.every((point) => point.verification === "verified");
  return valid && verified ? "ready" : "needs-review";
}

function sourceTypeForTable(table: ImportedCoordinateTable): SpatialSourceType {
  switch (table.coordinateSourceType) {
    case "geographic-dms": return "geographic-dms";
    case "geographic-ddm": return "geographic-ddm";
    case "geographic-decimal": return "geographic-decimal";
    case "projected-xy":
    case "projected":
    case "local-grid": return "projected-xy";
    case "bearing-distance": return "bearing-distance";
    default: return "unknown";
  }
}

export function buildImportedSpatialSources(components: ImportedSpatialComponent[]): ImportedSpatialSource[] {
  return components.flatMap((component) => {
    const sources: ImportedSpatialSource[] = [];
    const add = (source: ImportedSpatialSource) => sources.push(source);

    if (component.bearingDistance) {
      const payload = component.bearingDistance;
      add({ id: payload.id, componentId: component.id, label: component.name, page: component.page, rawText: payload.rawText, sourceType: "bearing-distance", classificationConfidence: "high", verification: payload.verification, geometryReadiness: "blocked", warnings: payload.warnings, payload });
    }
    if (component.textualBoundary) {
      const payload = component.textualBoundary;
      add({ id: payload.id, componentId: component.id, label: payload.componentLabel || component.name, page: payload.sourcePage || component.page, rawText: payload.rawText, sourceType: "textual-boundary", classificationConfidence: "high", verification: payload.verification, geometryReadiness: "not-applicable", warnings: payload.warnings, payload });
    }
    if (component.mapReference) {
      const payload = component.mapReference;
      add({ id: payload.id, componentId: component.id, label: payload.componentLabel || component.name, page: payload.sourcePage || component.page, rawText: payload.rawText, sourceType: "map-reference", classificationConfidence: "high", verification: payload.verification, geometryReadiness: "not-applicable", warnings: [], payload });
    }
    for (const reference of component.mapReferences || []) {
      const rawText = reference.originalText || reference.description || reference.label;
      const payload: MapReferencePayload = {
        kind: "map-reference", rawText, reference: reference.label, sourcePage: reference.page,
        sourceSection: reference.section, componentLabel: reference.label, description: reference.description,
        reviewerNotes: [], verification: reference.verification || "unreviewed", geometryReadiness: "not-applicable",
      };
      add({ id: `${component.id}-map-${reference.label || "reference"}`, componentId: component.id, label: reference.label, page: reference.page, rawText, sourceType: "map-reference", classificationConfidence: "high", verification: payload.verification, geometryReadiness: "not-applicable", warnings: [], payload });
    }
    for (const table of component.coordinateTables || []) {
      const sourceType = sourceTypeForTable(table);
      const rawText = table.points.map((point) => point.rawRowText || point.rawCoordinateText || "").filter(Boolean).join("\n");
      const coordinatePayload = { kind: sourceType, coordinateTable: table } as GeographicDmsPayload | GeographicDdmPayload | GeographicDecimalPayload | ProjectedXyPayload;
      const payload = sourceType === "geographic-ddm" || sourceType === "projected-xy"
        ? { ...coordinatePayload, rawText }
        : coordinatePayload;
      const source: ImportedSpatialSource = {
        id: table.id, componentId: component.id, label: table.label || component.name, page: table.page,
        rawText, sourceType, classificationConfidence: sourceType === "unknown" ? "low" : "high",
        verification: table.verification || "unreviewed", geometryReadiness: "needs-review",
        warnings: table.warnings || [], payload,
      };
      source.geometryReadiness = coordinateReadiness(source);
      add(source);
    }
    if (component.boundaryDescription && !component.textualBoundary) {
      const payload: TextualBoundaryPayload = {
        kind: "textual-boundary", rawText: component.boundaryDescription, sourcePage: component.page,
        sourceSection: component.section, componentLabel: component.name, landmarks: [],
        interpretationStatus: "needs-review", reviewerNotes: [], warnings: [], verification: "unreviewed",
      };
      add({ id: `${component.id}-textual-boundary`, componentId: component.id, label: component.name, page: component.page, rawText: payload.rawText, sourceType: "textual-boundary", classificationConfidence: "medium", verification: "unreviewed", geometryReadiness: "not-applicable", warnings: [], payload });
    }
    return sources;
  });
}

export function recalculateCoordinateTableWarnings(table: ImportedCoordinateTable): string[] {
  if (table.coordinateSourceType !== "geographic-dms" && table.coordinateSourceType !== "geographic-ddm" && table.coordinateSourceType !== "geographic-decimal") return table.warnings || [];
  const included = table.points.filter((point) => !point.excluded);
  const allResolved = included.length >= 3 && included.every((point) => point.validation === "valid" && point.verification === "verified");
  const warnings: string[] = [];
  if (!allResolved) warnings.push("Coordinate entries require visual verification; source hemisphere and table completeness are unconfirmed.");
  if (included.some((point) => point.validation === "unresolved")) warnings.push("One or more coordinate rows could not be normalized and remain unresolved.");
  if (included.length === 0) warnings.push("No complete coordinate rows are recorded in this table.");
  return warnings;
}

export function getOrdinanceReadiness(data: ImportedOrdinanceData): OrdinanceReadiness {
  const components = data.spatialComponents || [];
  const tables = components.flatMap((component) => component.coordinateTables || []);
  const points = tables.flatMap((table) => table.points).filter((point) => !point.excluded);
  const unknownCrs = tables.filter((table) => table.coordinateSourceType === "projected" || table.coordinateSourceType === "local-grid" || table.coordinateSourceType === "unknown" && table.points.length > 0).filter((table) => !table.rawCrsText || table.verification !== "verified");
  const tablesWithWarnings = tables.filter((table) => recalculateCoordinateTableWarnings(table).length > 0);
  const blockingIssues = data.warnings.filter((warning) => warning.blocking || warning.severity === "error").length
    + tablesWithWarnings.length
    + points.filter((point) => point.validation !== "valid" || point.verification !== "verified").length;
  const blockingWithCrs = blockingIssues + unknownCrs.length;
  const metadataReady = Boolean(data.ordinanceNumber && data.title)
    && Boolean(data.mpaName && data.mpaNameVerification === "verified")
    && Boolean(data.mpaType && data.mpaType !== "unclassified" && data.mpaTypeVerification === "verified")
    && [data.ordinanceNumberSource, data.titleSource, data.declaredAreaSource].filter(Boolean).every((trace) => trace?.verification === "verified")
    && data.sections.every((section) => section.verification === "verified" && section.status === "confirmed")
    && (data.dates || []).every((date) => date.verification === "verified")
    && (data.areas || []).every((area) => area.verification === "verified")
    && (data.amendmentRelationships || []).every((relationship) => relationship.verification === "verified");
  const unverifiedComponent = components.find((component) => component.verification !== "verified");
  const unresolvedPointCount = points.filter((point) => point.validation !== "valid" || point.verification !== "verified").length;
  const spatialReady = components.length > 0 && components.every((component) => component.verification === "verified")
    && points.length > 0 && points.every((point) => point.validation === "valid" && point.verification === "verified") && blockingWithCrs === 0;
  const spatialBlockerReason = spatialReady ? undefined
    : components.length === 0 ? "Spatial review incomplete: no spatial components are recorded for this ordinance."
    : unverifiedComponent ? `Spatial review incomplete: component "${unverifiedComponent.name}" has not been verified.`
    : unresolvedPointCount > 0 ? `Spatial review incomplete: ${unresolvedPointCount} coordinate row${unresolvedPointCount === 1 ? "" : "s"} remain unresolved.`
    : tablesWithWarnings.length > 0 ? "Spatial review incomplete: coordinate table completeness is not confirmed."
    : unknownCrs.length > 0 ? "Spatial review incomplete: projected coordinate system is not verified."
    : "Spatial review incomplete: resolve remaining blocking issues before continuing.";
  return { metadataReady, spatialReady, blockingIssues: blockingWithCrs, unresolvedPoints: points.filter((point) => point.verification !== "verified").length, spatialBlockerReason };
}

export function cleanPenaltyText(raw: string): string {
  if (!raw || !raw.trim()) return "";
  let text = raw.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  text = text.replace(/^(?:[a-eA-E0-9]\s*[.\)]\s*|\(\s*[a-eA-E0-9]\s*\)\s*)+/i, "");
  const cutoffRegexes = [
    /\bSection\s+\d+/i, /\bPage\s*\d+/i, /\bARTICLE\b/i, /\bSO\s+ORDAINED\b/i,
    /\bI\s+HEREBY\s+CERTIFY\b/i, /;\s*provided\b/i, /\bprovided\s+however\b/i,
    /\bHowever,\s+in\s+case\s+of\b/i, /\botherwise\s+the\s+case\s+shall\b/i,
  ];
  for (const regex of cutoffRegexes) {
    const matchPos = text.search(regex);
    if (matchPos > 0) text = text.slice(0, matchPos).trim();
  }
  let previousText: string;
  do {
    previousText = text;
    text = text.replace(/(?:;\s*|,\s*|\.\s+)(?:\(\s*)?[a-hA-H1-9][.\)\s]*$/i, "");
    text = text.replace(/;\s*(?:or|and)?\s*$/i, "");
    text = text.replace(/[\s;,.-]+$/, "");
  } while (text !== previousText);
  text = text.replace(/^[a-z]{1,8}\.\s+/i, "");
  const offenseMatch = text.match(/\b(First|Second|Third|Fourth|Fifth)\s+[O|o]ffense\b/i);
  if (offenseMatch?.index && offenseMatch.index > 0) {
    const prefix = text.slice(0, offenseMatch.index);
    if (/^[a-z]|\bsecution\b|\bprovided\b/i.test(prefix)) text = text.slice(offenseMatch.index).trim();
  }
  return text.trim();
}

export function normalizeImportedOrdinanceData(raw: unknown): ImportedOrdinanceData | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Partial<ImportedOrdinanceData>;
  const spatialComponents = Array.isArray(value.spatialComponents) ? value.spatialComponents : [];
  const sourceDocument = value.sourceDocument || { fileType: "application/octet-stream", importDate: new Date(0).toISOString() };
  return {
    ...value,
    sourceDocument,
    subareas: Array.isArray(value.subareas) ? value.subareas : [],
    spatialAreas: Array.isArray(value.spatialAreas) ? value.spatialAreas : [],
    sections: Array.isArray(value.sections) ? value.sections : [],
    prohibitedActivities: Array.isArray(value.prohibitedActivities) ? value.prohibitedActivities : [],
    conditionalActivities: Array.isArray(value.conditionalActivities) ? value.conditionalActivities : [],
    penalties: Array.isArray(value.penalties) ? value.penalties : [],
    buffers: Array.isArray(value.buffers) ? value.buffers : [],
    spatialComponents,
    spatialSources: Array.isArray(value.spatialSources) ? value.spatialSources : buildImportedSpatialSources(spatialComponents),
    warnings: Array.isArray(value.warnings) ? value.warnings : [],
    spatialReviewRequired: value.spatialReviewRequired ?? true,
    reviewStatus: value.reviewStatus ?? "needs-review",
  } as ImportedOrdinanceData;
}
