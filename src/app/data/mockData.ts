// Mock data for Puerto Princesa MPA System
import type { RecordedLegalDate } from "../lib/ordinanceLegalDates";
import type { GisArea, GisExtent } from "../lib/gisArea";
import { normalizeImportedOrdinanceData, type GeometryStatus, type ImportedCoordinatePoint, type ImportedOrdinanceData, type ProjectedCrsVerification, type ProjectedUnits, type SpatialSourceType, type VerificationStatus } from "../lib/ordinanceImport";

export interface MpaCoordinateSource {
  coordinateSourceType: SpatialSourceType;
  datum?: string;
  projection?: string;
  gridZone?: string;
  hemisphere?: "north" | "south";
  epsgCode?: string;
  unitsType?: ProjectedUnits;
  crsVerification: ProjectedCrsVerification;
  verification: VerificationStatus;
  rawCoordinateText?: string;
  points: ImportedCoordinatePoint[];
}

/** GeoJSON position order: [longitude, latitude]. */
export type MpaSpatialPosition = [number, number];

export interface MpaSpatialPolygon {
  exterior: MpaSpatialPosition[];
  holes?: MpaSpatialPosition[][];
}

export interface MpaSpatialGeometry {
  type: "MultiPolygon";
  polygons: MpaSpatialPolygon[];
}

export type MpaBoundaryVersionStatus = "draft" | "pending" | "current" | "historical" | "rejected";
export type MpaSpatialComponentStatus = "active" | "retired";

export interface MpaOrdinanceReference {
  id: string;
  number: string;
  title: string;
}

export interface MpaBoundaryVersion {
  id: string;
  spatialComponentId: string;
  geometry: MpaSpatialGeometry;
  coordinateSource?: MpaCoordinateSource;
  /** Server (PostGIS) area of this version's own geometry, keyed to it. Set only by API mappers. */
  gisArea?: GisArea;
  declaredAreaHa?: number;
  sourceOrdinanceId?: string;
  sourceOrdinance?: MpaOrdinanceReference;
  effectiveDate?: string;
  status: MpaBoundaryVersionStatus;
  verificationStatus?: VerificationStatus | null;
  sourceChecked?: boolean | null;
  verificationReviewedBy?: string;
  verificationReviewedByName?: string;
  verificationReviewedAt?: string;
  verificationNote?: string;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string;
}

export interface MpaSpatialComponent {
  id: string;
  mpaId: string;
  /** Component lifecycle is independent from geometry verification and boundary-version status. */
  status?: MpaSpatialComponentStatus;
  name?: string;
  componentType?: string;
  parentComponentId?: string;
  retiredAt?: string;
  retirementReason?: string;
  establishingOrdinance?: MpaOrdinanceReference;
  displayOrder: number;
  geometry: MpaSpatialGeometry;
  /** Server (PostGIS) area of exactly `geometry`, keyed to it; carried only together with the geometry it measured. */
  gisArea?: GisArea;
  declaredAreaHa?: number;
  coordinateSource?: MpaCoordinateSource;
  geometryStatus?: GeometryStatus;
  verificationStatus?: VerificationStatus | null;
  sourceOrdinanceId?: string;
  /** Authoritative geometry history; `geometry` and related fields project its current version. */
  boundaryVersions?: MpaBoundaryVersion[];
  /** Present only on non-persisted projections of legacy MPA geometry. */
  compatibility?: {
    kind: "legacy-projection";
    source: "coordinates" | "multiPolygonRings";
    interpretation: "single-unclassified-polygon" | "ambiguous-multiple-rings";
    status: "unresolved";
    inheritedCoordinateSource?: MpaCoordinateSource;
  };
}

export interface MPA {
  id: string;
  name: string;
  type: string;
  ordinanceNumber: string;
  dateEstablished: string;
  area: number; // in hectares
  archivedAt?: string;
  archived?: boolean;
  archiveReason?: string;
  archivedBy?: string;
  componentCount?: number;
  locationDescription?: string;
  createdAt?: string;
  updatedAt?: string;
  /** Legal area stated by the source ordinance; `area` remains the calculated GIS value. */
  declaredAreaHa?: number;
  /** Operational records only: server-calculated current-only extent and the version ids it measured. */
  gisExtent?: GisExtent;
  coordinates: [number, number][];
  coordinateSource?: MpaCoordinateSource;
  /** When set, map draws multiple disjoint rings as one MPA (e.g. West + East reef tables). First ring mirrors `coordinates`. */
  multiPolygonRings?: [number, number][][];
  /** Explicit, stable-identity component geometry. Legacy geometry remains supported when absent. */
  spatialComponents?: MpaSpatialComponent[];
  barangay: string;
  status: 'active' | 'pending' | 'review' | 'archived';
  ecosystems: {
    mangrove: number;
    seagrass: number;
    coralReef: number;
  };
  ordinanceDetails?: MpaOrdinanceDetails;
  managementType?: 'locally-managed' | 'nipas-seascape';
  shortName?: string;
  sitio?: string;
  municipality?: string;
  province?: string;
  primaryOrdinanceStatus?: "available" | "linked" | "ambiguous" | "unknown";
  primaryOrdinance?: MpaOrdinanceReference;
  legislation?: string;
  evaluationDate?: string;
  ecosystemsProtected?: string[];
  coralCoverPercent?: number;
  fishBiomassDensity?: number;
  evaluators?: Array<{ name: string; affiliation: string; email: string; contactNumber: string }>;
  /** Short plain-language summary for public map popups */
  publicDescription?: string;
  /** Establishment / management context for citizens */
  publicHistory?: string;
  /** Named area within a parent MPA, when imported as a separate spatial record. */
  subareaName?: string;
  /** Reviewed ordinance import package retained for later public/legal integration. */
  importedOrdinanceData?: ImportedOrdinanceData;
}

export type OrdinanceStatus = 'active' | 'amended' | 'repealed' | 'replaced';

export interface OrdinanceRuleEntry {
  id: string;
  iconKey?: string;
  name?: string;
  offense?: string;
  description: string;
  amount?: number;
  penaltyCurrency?: string;
  scopeType?: "mpa" | "component";
  spatialComponentId?: string;
}

export interface OrdinanceRuleScope {
  scopeType: "mpa" | "component";
  spatialComponentId?: string;
}

export interface MpaOrdinanceDetails {
  ordinanceId?: string;
  confirmDistinctInstrument?: boolean;
  relatedLegalBasis?: string;
  ordinanceNumber?: string;
  title?: string;
  issuingBody?: string;
  adoptionDate?: string;
  approvalDate?: string;
  dateApproved?: string;
  /** UX-11B: how the stored adoption/approval dates read when they need more than one date (historical role name, differing values). */
  adoptionDateText?: string;
  approvalDateText?: string;
  /** UX-11B: the ordinance's recorded enactment and effectivity dates (separate legal facts; never inferred). */
  dateEnacted?: string;
  effectivityDate?: string;
  legalStatus?: OrdinanceStatus;
  permittedActivities: OrdinanceRuleEntry[];
  prohibitedActivities: OrdinanceRuleEntry[];
  restrictions: OrdinanceRuleEntry[];
  penalties: OrdinanceRuleEntry[];
}

export type OrdinanceRelationshipType = 'amends' | 'replaces' | 'repeals';

export interface OrdinanceRelationship {
  id: string;
  sourceOrdinanceId: string;
  targetOrdinanceId: string;
  type: OrdinanceRelationshipType;
  effectiveDate?: string;
  note?: string;
}

export interface OrdinanceRelationshipDraft {
  relationshipId?: string;
  type: OrdinanceRelationshipType | null;
  targetOrdinanceId?: string;
}

export interface Ordinance {
  id: string;
  number: string;
  title: string;
  dateEnacted: string;
  adoptionDate?: string;
  approvalDate?: string;
  /** UX-11B: every stored adoption/approval date (historical role names included, differing values kept apart), for display only. */
  recordedAdoptionDates?: RecordedLegalDate[];
  recordedApprovalDates?: RecordedLegalDate[];
  effectivity?: string;
  mpaId?: string;
  sourceReference?: string;
  issuingBody?: string;
  legalStatus?: OrdinanceStatus;
  barangay?: string;
  location?: string;
  summary: string;
  isActive: boolean;
  isAmended: boolean;
  isRepealed: boolean;
  isReplaced: boolean;
  isRetired?: boolean;
  retiredAt?: string;
  retirementReason?: string;
  ordinanceLifecycleAction?: 'retire';
  retiredPreviousState?: {
    isActive: boolean;
    isRepealed: boolean;
    isReplaced: boolean;
    legalStatus?: OrdinanceStatus;
  };
  lifecycleAction?: 'amend' | 'replace';
  lifecycleSourceId?: string;
  importedData?: ImportedOrdinanceData;
  sections?: Array<{ id: string; number: string; title: string; content: string; section?: string }>;
  prohibitedActivities?: Array<{ id: string; text: string; section?: string; icon?: string; iconKey?: string; description?: string; sourceReference?: string; page?: number; scopeType?: "mpa" | "component"; spatialComponentId?: string }>;
  conditionalActivities?: Array<{ id: string; text: string; section?: string }>;
  permittedActivities?: OrdinanceRuleEntry[];
  restrictions?: OrdinanceRuleEntry[];
  exceptions?: Array<{ id: string; text: string; section?: string }>;
  penalties?: Array<{ id: string; text: string; section?: string; offense?: string; description?: string; amount?: number; sourceReference?: string; page?: number; scopeType?: "mpa" | "component"; spatialComponentId?: string }>;
  amendmentRelationships?: Array<{ id: string; type: string; targetNumber: string; targetTitle?: string; affectedSection?: string }>;
  areas?: Array<{ id: string; name: string; value: string; unit: string; scope?: string }>;
  spatialComponents?: Array<{ id: string; name: string; type: string; declaredArea?: string; description?: string; sourceSection?: string; geometryStatus?: string; coordinateSourceType?: string; rawCoordinateText?: string; crsText?: string }>;
  rawSpatialMetadata?: {
    sourceType?: string;
    rawDescription?: string;
    rawCoordinateText?: string;
    coordinateTableLabel?: string;
    sourceReference?: string;
    axisDescription?: string;
    units?: string;
    crsText?: string;
    datum?: string;
    projection?: string;
    gridZone?: string;
    epsgCode?: string;
    verification?: 'verified' | 'unresolved' | 'needs-review';
    unresolvedNote?: string;
    points?: Array<{ label: string; status: 'unresolved' | 'verified'; sourceNote?: string }>;
  };
}

export function normalizeOrdinance(raw: unknown): Ordinance {
  const record = raw && typeof raw === 'object' ? raw as Record<string, any> : {};
  const status = record.status as OrdinanceStatus | undefined;
  const stableId = record.id ?? `ord-${String(record.number ?? 'unknown').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'unknown'}-${String(record.mpaId ?? 'unlinked').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  
  // If boolean flags are already set, use them
  if (typeof record.isAmended === 'boolean' && typeof record.isRepealed === 'boolean' && 
      typeof record.isReplaced === 'boolean' && typeof record.isActive === 'boolean') {
    const isRepealed = record.isRepealed || record.isReplaced;
    return {
      id: stableId,
      number: record.number ?? '',
      title: record.title ?? '',
      dateEnacted: record.dateEnacted ?? '',
      effectivity: record.effectivity ?? '',
      mpaId: record.mpaId,
      sourceReference: record.sourceReference ?? '',
      issuingBody: record.issuingBody,
      legalStatus: record.legalStatus,
      barangay: record.barangay ?? '',
      location: record.location ?? '',
      summary: record.summary ?? '',
      isActive: isRepealed ? false : record.isActive,
      isAmended: record.isAmended,
      isRepealed,
      isReplaced: record.isReplaced,
      lifecycleAction: record.lifecycleAction,
      lifecycleSourceId: record.lifecycleSourceId,
      importedData: normalizeImportedOrdinanceData(record.importedData),
      sections: Array.isArray(record.sections) ? record.sections : undefined,
      prohibitedActivities: Array.isArray(record.prohibitedActivities) ? record.prohibitedActivities : undefined,
      conditionalActivities: Array.isArray(record.conditionalActivities) ? record.conditionalActivities : undefined,
      permittedActivities: Array.isArray(record.permittedActivities) ? record.permittedActivities : undefined,
      restrictions: Array.isArray(record.restrictions) ? record.restrictions : undefined,
      exceptions: Array.isArray(record.exceptions) ? record.exceptions : undefined,
      penalties: Array.isArray(record.penalties) ? record.penalties : undefined,
      amendmentRelationships: Array.isArray(record.amendmentRelationships) ? record.amendmentRelationships : undefined,
      areas: Array.isArray(record.areas) ? record.areas : undefined,
      spatialComponents: Array.isArray(record.spatialComponents) ? record.spatialComponents : undefined,
      rawSpatialMetadata: record.rawSpatialMetadata,
    };
  }

  // Migrate from old single-status field
  let isActive = false;
  let isAmended = false;
  let isRepealed = false;
  let isReplaced = false;
  const isRetired = Boolean(record.isRetired ?? false);

  switch (status) {
    case 'active':
      isActive = true;
      break;
    case 'amended':
      isActive = true;
      isAmended = true;
      break;
    case 'repealed':
      isRepealed = true;
      break;
    case 'replaced':
      isRepealed = true;
      isReplaced = true;
      break;
    default:
      // Default to active if no status
      isActive = true;
  }

  // Apply any existing partial boolean flags
  if (typeof record.isAmended === 'boolean') isAmended = record.isAmended;
  if (typeof record.isRepealed === 'boolean') isRepealed = record.isRepealed;
  if (typeof record.isReplaced === 'boolean') isReplaced = record.isReplaced;
  if (typeof record.isActive === 'boolean') isActive = record.isActive;
  if (isRetired) isActive = false;
  if (isRepealed || isReplaced || isRetired) isActive = false;
  if (isReplaced) isRepealed = true;

  return {
    id: stableId,
    number: record.number ?? '',
    title: record.title ?? '',
    dateEnacted: record.dateEnacted ?? '',
    effectivity: record.effectivity ?? '',
    mpaId: record.mpaId,
    sourceReference: record.sourceReference ?? '',
    issuingBody: record.issuingBody,
    legalStatus: record.legalStatus,
    barangay: record.barangay ?? '',
    location: record.location ?? '',
    summary: record.summary ?? '',
    isActive,
    isAmended,
    isRepealed,
    isReplaced,
    isRetired,
    retiredAt: record.retiredAt ?? undefined,
    retirementReason: record.retirementReason ?? undefined,
    retiredPreviousState: record.retiredPreviousState,
    lifecycleAction: record.lifecycleAction,
    lifecycleSourceId: record.lifecycleSourceId,
    importedData: normalizeImportedOrdinanceData(record.importedData),
    sections: Array.isArray(record.sections) ? record.sections : undefined,
    prohibitedActivities: Array.isArray(record.prohibitedActivities) ? record.prohibitedActivities : undefined,
    conditionalActivities: Array.isArray(record.conditionalActivities) ? record.conditionalActivities : undefined,
    permittedActivities: Array.isArray(record.permittedActivities) ? record.permittedActivities : undefined,
    restrictions: Array.isArray(record.restrictions) ? record.restrictions : undefined,
    exceptions: Array.isArray(record.exceptions) ? record.exceptions : undefined,
    penalties: Array.isArray(record.penalties) ? record.penalties : undefined,
    amendmentRelationships: Array.isArray(record.amendmentRelationships) ? record.amendmentRelationships : undefined,
    areas: Array.isArray(record.areas) ? record.areas : undefined,
    spatialComponents: Array.isArray(record.spatialComponents) ? record.spatialComponents : undefined,
    rawSpatialMetadata: record.rawSpatialMetadata,
  };
}

export interface EffectivenessData {
  id: string;
  mpaId: string;
  mpaName: string;
  reportingFrequency: 'Monthly' | 'Quarterly' | 'Semi-Annual' | 'Annual';
  reportingPeriod: string;
  year: number;
  periodNumber?: number;
  quarter: number;
  assessmentDate: string;
  submittedBy: string;
  submittedByName: string;
  status: 'Draft' | 'Submitted' | 'Reviewed' | 'Returned';
  notes: string;
  adminFeedback?: string;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  criteria?: {
    management: Record<string, { score: number; observation: string }>;
    enforcement: Record<string, { score: number; observation: string }>;
    community: Record<string, { score: number; observation: string }>;
    ecological: Record<string, { score: number; observation: string }>;
  };
  scores: {
    management: number;
    enforcement: number;
    community: number;
    ecological: number;
  };
  overall: number;
}
