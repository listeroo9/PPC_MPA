// Mock data for Puerto Princesa MPA System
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
  calculatedAreaHa?: number;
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
  calculatedAreaHa?: number;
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
  scopeType?: "mpa" | "component";
  spatialComponentId?: string;
}

export interface OrdinanceRuleScope {
  scopeType: "mpa" | "component";
  spatialComponentId?: string;
}

export interface MpaOrdinanceDetails {
  ordinanceId?: string;
  relatedLegalBasis?: string;
  ordinanceNumber?: string;
  title?: string;
  issuingBody?: string;
  dateApproved?: string;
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

// Puerto Princesa coordinates: approximately 9.7°N, 118.7°E
// Source references for center points:
// - Puerto Princesa Bay: https://geohack.toolforge.org/geohack.php?pagename=List_of_bays_of_the_Philippines&params=9.7275_N_118.716111_E_region:PH_type:waterbody&title=Puerto+Princesa+Bay
// - Honda Bay: https://geohack.toolforge.org/geohack.php?pagename=List_of_bays_of_the_Philippines&params=9.900556_N_118.782778_E_region:PH_type:waterbody&title=Honda+Bay
// - Ulugan Bay: https://geohack.toolforge.org/geohack.php?pagename=List_of_bays_of_the_Philippines&params=10.085_N_118.796944_E_region:PH_type:waterbody&title=Ulugan+Bay
// - St Paul Bay: https://geohack.toolforge.org/geohack.php?pagename=List_of_bays_of_the_Philippines&params=10.229167_N_118.918333_E_region:PH_type:waterbody&title=Saint+Paul+Bay
// - Puerto Princesa Subterranean River NP: https://geohack.toolforge.org/geohack.php?pagename=List_of_World_Heritage_Sites_in_Southeast_Asia&params=10_10_0_N_118_55_0_E_region:PH_type:landmark&title=Puerto-Princesa+Subterranean+River+National+Park
// - Iwahig River mouth: https://waterwaymap.org/river/Iwahig%20River%20003604469037/
// Note: polygons below are local demo approximations around sourced centers, not legal boundary surveys.
export const mockMPAs: MPA[] = [
  {
    id: 'mpa-1',
    name: 'Puerto Princesa Bay Core Zone',
    type: 'core',
    ordinanceNumber: 'CO-142-2012',
    dateEstablished: '2012-03-15',
    area: 45.8,
    coordinates: [
      [9.7355, 118.7061],
      [9.7355, 118.7261],
      [9.7195, 118.7261],
      [9.7195, 118.7061],
      [9.7355, 118.7061]
    ],
    barangay: 'Puerto Princesa Bay',
    status: 'active',
    ecosystems: {
      mangrove: 12.3,
      seagrass: 18.5,
      coralReef: 15.0
    },
    publicDescription:
      'Nearshore core zone adjoining Puerto Princesa Bay, focused on reef and seagrass protection and small-scale regulated access.',
    publicHistory:
      'Declared to support coastal fisheries recovery and ecotourism; management involves barangay watch and city ENRO monitoring.'
  },
  {
    id: 'mpa-2',
    name: 'Honda Bay Fishery Reserve',
    type: 'fishery-reserve',
    ordinanceNumber: 'CO-089-2010',
    dateEstablished: '2010-08-22',
    area: 78.2,
    coordinates: [
      [9.9106, 118.7728],
      [9.9106, 118.7928],
      [9.8906, 118.7928],
      [9.8906, 118.7728],
      [9.9106, 118.7728]
    ],
    barangay: 'Honda Bay',
    status: 'active',
    ecosystems: {
      mangrove: 28.4,
      seagrass: 32.1,
      coralReef: 17.7
    },
    publicDescription:
      'Eastern Palawan fishery reserve associated with Honda Bay, protecting spawning grounds, coral patches, and island-mangrove corridors.',
    publicHistory:
      'Aligned with city coastal zoning; seasonal closures and gear rules may apply—verify current LGU advisories before fishing or boating.'
  },
  {
    id: 'mpa-3',
    name: 'Tagburos Nearshore Sanctuary',
    type: 'core',
    ordinanceNumber: 'CO-201-2016',
    dateEstablished: '2016-11-05',
    area: 62.5,
    coordinates: [
      [9.8310, 118.7342],
      [9.8310, 118.7542],
      [9.8110, 118.7542],
      [9.8110, 118.7342],
      [9.8310, 118.7342]
    ],
    barangay: 'Tagburos',
    status: 'active',
    ecosystems: {
      mangrove: 15.8,
      seagrass: 25.3,
      coralReef: 21.4
    },
    publicDescription:
      'Nearshore sanctuary north of the city center, combining reef flats and seagrass beds important to fish nurseries and turtles.',
    publicHistory:
      'Established through city ordinance with community stewardship; snorkeling and diving may be regulated—follow posted rules.'
  },
  {
    id: 'mpa-4',
    name: 'Ulugan Bay Buffer Zone',
    type: 'buffer',
    ordinanceNumber: 'CO-178-2014',
    dateEstablished: '2014-06-18',
    area: 95.3,
    coordinates: [
      [10.0950, 118.7869],
      [10.0950, 118.8069],
      [10.0750, 118.8069],
      [10.0750, 118.7869],
      [10.0950, 118.7869]
    ],
    barangay: 'Ulugan',
    status: 'active',
    ecosystems: {
      mangrove: 35.6,
      seagrass: 28.9,
      coralReef: 30.8
    },
    publicDescription:
      'Transitional buffer west of the city facing Ulugan Bay, easing pressure on core habitats while allowing some traditional use.',
    publicHistory:
      'Buffer design supports connectivity between mangrove-fringed bays and offshore reefs; enforcement is coordinated with BFAR and coast guard.'
  },
  {
    id: 'mpa-5',
    name: 'St Paul Bay Multi-Use Area',
    type: 'multiple-use',
    ordinanceNumber: 'CO-234-2018',
    dateEstablished: '2018-04-12',
    area: 112.7,
    coordinates: [
      [10.2392, 118.9083],
      [10.2392, 118.9283],
      [10.2192, 118.9283],
      [10.2192, 118.9083],
      [10.2392, 118.9083]
    ],
    barangay: 'St. Paul',
    status: 'active',
    ecosystems: {
      mangrove: 42.1,
      seagrass: 38.7,
      coralReef: 31.9
    },
    publicDescription:
      'Multi-use marine area near St. Paul Bay, balancing sustainable fishing, tourism, and habitat protection near the UNESCO river corridor.',
    publicHistory:
      'Management emphasizes zoned activities; this demo boundary is approximate—official maps are maintained by the city and PENRO/CENRO.'
  },
  {
    id: 'mpa-6',
    name: 'Iwahig Estuarine Reserve',
    type: 'core',
    ordinanceNumber: 'CO-267-2020',
    dateEstablished: '2020-09-28',
    area: 54.6,
    coordinates: [
      [9.7464, 118.6875],
      [9.7464, 118.7075],
      [9.7264, 118.7075],
      [9.7264, 118.6875],
      [9.7464, 118.6875]
    ],
    barangay: 'Iwahig',
    status: 'active',
    ecosystems: {
      mangrove: 18.2,
      seagrass: 20.5,
      coralReef: 15.9
    },
    publicDescription:
      'Estuarine and mangrove-linked reserve at the Iwahig river mouth, critical for sediment trapping, fisheries connectivity, and biodiversity.',
    publicHistory:
      'Recognized for relatively intact estuary habitat; ordinances address cutting, waste, and illegal structures along the banks and mudflats.'
  }
];

const rawMockOrdinances = [
  {
    id: 'ord-1',
    number: 'CO-142-2012',
    title: 'Establishing Sta. Lourdes Marine Sanctuary',
    dateEnacted: '2012-03-15',
    status: 'active',
    mpaId: 'mpa-1',
    summary: 'An ordinance establishing the Sta. Lourdes Marine Sanctuary, defining its boundaries, and providing penalties for violations.'
  },
  {
    id: 'ord-2',
    number: 'CO-089-2010',
    title: 'Creating Bacungan Fishery Reserve',
    dateEnacted: '2010-08-22',
    status: 'active',
    mpaId: 'mpa-2',
    summary: 'An ordinance creating a fishery reserve in Barangay Bacungan to protect spawning grounds and juvenile fish habitat.'
  },
  {
    id: 'ord-3',
    number: 'CO-201-2016',
    title: 'Tagburos Marine Sanctuary Establishment',
    dateEnacted: '2016-11-05',
    status: 'active',
    mpaId: 'mpa-3',
    summary: 'Ordinance establishing marine sanctuary in Tagburos with strict no-take zones to preserve coral reef ecosystems.'
  },
  {
    id: 'ord-4',
    number: 'CO-178-2014',
    title: 'Macarascas Buffer Zone Designation',
    dateEnacted: '2014-06-18',
    status: 'active',
    mpaId: 'mpa-4',
    summary: 'Designating buffer zones in Macarascas to provide transitional area between core protection zones and fishing areas.'
  },
  {
    id: 'ord-5',
    number: 'CO-234-2018',
    title: 'Simpocan Multi-Use Marine Area',
    dateEnacted: '2018-04-12',
    status: 'active',
    mpaId: 'mpa-5',
    summary: 'Establishing multi-use area allowing sustainable fishing practices while protecting critical mangrove ecosystems.'
  },
  {
    id: 'ord-6',
    number: 'CO-267-2020',
    title: 'Marufinas Coastal Reserve Creation',
    dateEnacted: '2020-09-28',
    status: 'active',
    mpaId: 'mpa-6',
    summary: 'Creating coastal reserve with enhanced protection measures for sea turtle nesting sites and seagrass meadows.'
  },
  {
    id: 'ord-7',
    number: 'CO-312-2024',
    title: 'Amendment to MPA Management Guidelines',
    dateEnacted: '2024-02-14',
    status: 'amended',
    summary: 'Amending previous ordinances to strengthen enforcement mechanisms and community participation requirements.'
  },
  {
    id: 'ord-8',
    number: 'CO-156-2008',
    title: 'Old Coastal Protection Ordinance',
    dateEnacted: '2008-05-10',
    status: 'repealed',
    summary: 'Repealed ordinance that was superseded by more comprehensive marine protection laws.'
  },
  {
    id: 'ord-9',
    number: 'CO-299-2022',
    title: 'Previous MPA Zoning Framework',
    dateEnacted: '2022-01-20',
    status: 'replaced',
    summary: 'Original zoning framework that has been replaced by the 2024 updated version.'
  }
];

export const mockOrdinances: Ordinance[] = rawMockOrdinances.map(normalizeOrdinance);

export const mockEffectivenessData: EffectivenessData[] = [
  {
    id: 'assessment-mpa-1-2025-q4',
    mpaId: 'mpa-1',
    mpaName: 'Sta. Lourdes Marine Sanctuary',
    reportingFrequency: 'Quarterly',
    reportingPeriod: 'Q4 2025',
    year: 2025,
    quarter: 4,
    periodNumber: 4,
    assessmentDate: '2025-12-20',
    submittedBy: '2',
    submittedByName: 'Carlos Rivera',
    status: 'Reviewed',
    notes: 'Community participation remained strong during the quarter.',
    scores: {
      management: 85,
      enforcement: 78,
      community: 92,
      ecological: 88
    },
    overall: 85.75
  },
  {
    id: 'assessment-mpa-2-2025-q4',
    mpaId: 'mpa-2',
    mpaName: 'Bacungan Fishery Reserve',
    reportingFrequency: 'Quarterly',
    reportingPeriod: 'Q4 2025',
    year: 2025,
    quarter: 4,
    periodNumber: 4,
    assessmentDate: '2025-12-19',
    submittedBy: '2',
    submittedByName: 'Carlos Rivera',
    status: 'Reviewed',
    notes: 'Enforcement patrol coverage improved from the previous quarter.',
    scores: {
      management: 82,
      enforcement: 88,
      community: 85,
      ecological: 90
    },
    overall: 86.25
  },
  {
    id: 'assessment-mpa-3-2025-q4',
    mpaId: 'mpa-3',
    mpaName: 'Tagburos Marine Sanctuary',
    reportingFrequency: 'Quarterly',
    reportingPeriod: 'Q4 2025',
    year: 2025,
    quarter: 4,
    periodNumber: 4,
    assessmentDate: '2025-12-18',
    submittedBy: '2',
    submittedByName: 'Carlos Rivera',
    status: 'Reviewed',
    notes: 'Continue community engagement activities in the nearshore zone.',
    scores: {
      management: 78,
      enforcement: 72,
      community: 80,
      ecological: 85
    },
    overall: 78.75
  },
  {
    id: 'assessment-mpa-4-2025-q4',
    mpaId: 'mpa-4',
    mpaName: 'Macarascas Buffer Zone',
    reportingFrequency: 'Quarterly',
    reportingPeriod: 'Q4 2025',
    year: 2025,
    quarter: 4,
    periodNumber: 4,
    assessmentDate: '2025-12-17',
    submittedBy: '2',
    submittedByName: 'Carlos Rivera',
    status: 'Reviewed',
    notes: 'Buffer-zone compliance remained consistently high.',
    scores: {
      management: 88,
      enforcement: 85,
      community: 88,
      ecological: 92
    },
    overall: 88.25
  },
  {
    id: 'assessment-mpa-5-2025-q4',
    mpaId: 'mpa-5',
    mpaName: 'Simpocan Multi-Use Area',
    reportingFrequency: 'Quarterly',
    reportingPeriod: 'Q4 2025',
    year: 2025,
    quarter: 4,
    periodNumber: 4,
    assessmentDate: '2025-12-16',
    submittedBy: '2',
    submittedByName: 'Carlos Rivera',
    status: 'Reviewed',
    notes: 'Multi-use zoning requires continued monitoring of fishing pressure.',
    scores: {
      management: 75,
      enforcement: 70,
      community: 78,
      ecological: 82
    },
    overall: 76.25
  },
  {
    id: 'assessment-mpa-6-2025-q4',
    mpaId: 'mpa-6',
    mpaName: 'Marufinas Coastal Reserve',
    reportingFrequency: 'Quarterly',
    reportingPeriod: 'Q4 2025',
    year: 2025,
    quarter: 4,
    periodNumber: 4,
    assessmentDate: '2025-12-15',
    submittedBy: '2',
    submittedByName: 'Carlos Rivera',
    status: 'Reviewed',
    notes: 'Ecological condition and community stewardship were excellent.',
    scores: {
      management: 90,
      enforcement: 92,
      community: 95,
      ecological: 88
    },
    overall: 91.25
  }
];

// Historical data for trend analysis
export const historicalEffectiveness: EffectivenessData[] = [
  ...mockEffectivenessData.map(data => ({
    ...data,
    id: `${data.mpaId}-2025-q3`,
    reportingPeriod: 'Q3 2025',
    quarter: 3,
    periodNumber: 3,
    assessmentDate: '2025-09-20',
    scores: {
      management: data.scores.management - 3,
      enforcement: data.scores.enforcement - 2,
      community: data.scores.community - 4,
      ecological: data.scores.ecological - 1
    },
    overall: data.overall - 2.5
  })),
  ...mockEffectivenessData.map(data => ({
    ...data,
    id: `${data.mpaId}-2025-q2`,
    reportingPeriod: 'Q2 2025',
    quarter: 2,
    periodNumber: 2,
    assessmentDate: '2025-06-20',
    scores: {
      management: data.scores.management - 5,
      enforcement: data.scores.enforcement - 4,
      community: data.scores.community - 6,
      ecological: data.scores.ecological - 3
    },
    overall: data.overall - 4.5
  }))
];
