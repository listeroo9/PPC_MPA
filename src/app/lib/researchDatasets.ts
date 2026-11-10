import type { ResearchScope } from "../api/researchClients.ts";

/**
 * Researcher-facing dataset catalog (single source for the request form and the data page).
 * Only datasets that are actually served by implemented Research API endpoints are `available`.
 */

export type ResearchDatasetId =
  | "mpa-records"
  | "mpa-boundaries"
  | "ordinances"
  | "effectiveness-assessments"
  | "ecosystems"
  | "incident-statistics";

/** Export formats the portal can produce for a dataset (xlsx is built in the browser from the validated API data). */
export type ResearchFormat = "xlsx" | "json" | "geojson";

export interface ResearchDataset {
  id: ResearchDatasetId;
  scope: ResearchScope;
  label: string;
  description: string;
  /** One plain-language line for overview lists (the full `description` stays on the request form). */
  summary: string;
  format: "JSON" | "GeoJSON";
  /** Research API path (relative to the API base URL). */
  path: "/research/mpas/" | "/research/mpas.geojson" | "/research/ordinances/" | "/research/effectiveness-assessments/" | "/research/ecosystems/" | "/research/incident-statistics/";
  /** records = paginated `results[]`; features = GeoJSON FeatureCollection paginated by MPA. */
  kind: "records" | "features";
  mime: "application/json" | "application/geo+json";
  filenameStem: string;
  extension: "json" | "geojson";
  /** Formats offered on the data page; the first one is the default. The canonical API format is always included. */
  formats: ResearchFormat[];
  /** `dataset` value inside the JSON export envelope (records datasets only). */
  exportName: string;
  /** Plural noun for "N … available" and "Downloaded N …". */
  availableNoun: string;
  downloadedNoun: string;
  /** Optional singular forms used when the count is exactly 1 (otherwise the plural nouns above are used). */
  availableNounSingular?: string;
  downloadedNounSingular?: string;
  /** Optional one-line researcher note shown next to the dataset. */
  note?: string;
  /** Optional message shown when access is valid but the dataset is currently empty. */
  emptyMessage?: string;
}

export const RESEARCH_DATASETS: Record<ResearchDatasetId, ResearchDataset> = {
  "mpa-records": {
    id: "mpa-records",
    scope: "mpas:read",
    label: "MPA Records",
    summary: "Names, classification, location and descriptive details for each MPA.",
    description: "Marine protected area records: names, classification, location and descriptive details, with a summary of the verified boundary available for each MPA (full coordinates are in the spatial export).",
    format: "JSON",
    path: "/research/mpas/",
    kind: "records",
    mime: "application/json",
    filenameStem: "puerto-princesa-mpa-records",
    extension: "json",
    formats: ["xlsx", "json"],
    exportName: "mpa-records",
    availableNoun: "records",
    downloadedNoun: "records",
  },
  "mpa-boundaries": {
    id: "mpa-boundaries",
    scope: "spatial:read",
    label: "Spatial Boundaries",
    summary: "Verified, current MPA boundaries for use in GIS tools.",
    description: "Verified, currently authoritative MPA boundaries as GeoJSON, ready for GIS tools.",
    format: "GeoJSON",
    path: "/research/mpas.geojson",
    kind: "features",
    mime: "application/geo+json",
    filenameStem: "puerto-princesa-mpa-boundaries",
    extension: "geojson",
    formats: ["geojson", "xlsx"],
    exportName: "mpa-boundaries",
    availableNoun: "boundaries",
    downloadedNoun: "features",
  },
  ordinances: {
    id: "ordinances",
    scope: "ordinances:read",
    label: "Ordinances",
    summary: "Ordinance records with dates, rules, declared areas and linked MPAs.",
    description: "Legal ordinance records: dates, rules, declared areas, linked MPAs, ordinance relationships and source-document references available for research.",
    format: "JSON",
    path: "/research/ordinances/",
    kind: "records",
    mime: "application/json",
    filenameStem: "puerto-princesa-ordinances",
    extension: "json",
    formats: ["xlsx", "json"],
    exportName: "ordinances",
    availableNoun: "ordinances",
    downloadedNoun: "ordinances",
    note: "Legal status and relationships are provided as recorded data and should not be interpreted as legal advice.",
  },
  "effectiveness-assessments": {
    id: "effectiveness-assessments",
    scope: "effectiveness:read",
    label: "Effectiveness Assessments",
    summary: "Reviewed MEAT effectiveness assessments, scores and management levels.",
    description: "Reviewed MPA effectiveness assessments with MEAT scores, management levels and item-level results available for research.",
    format: "JSON",
    path: "/research/effectiveness-assessments/",
    kind: "records",
    mime: "application/json",
    filenameStem: "puerto-princesa-effectiveness-assessments",
    extension: "json",
    formats: ["xlsx", "json"],
    exportName: "effectiveness-assessments",
    availableNoun: "effectiveness assessments",
    downloadedNoun: "effectiveness assessments",
    note: "Effectiveness results are calculated from reviewed MEAT assessments using the system’s current scoring rules and the MPA’s current establishment date.",
    emptyMessage: "Access confirmed, but no reviewed effectiveness assessments are currently available.",
  },
  ecosystems: {
    id: "ecosystems",
    scope: "ecosystems:read",
    label: "Ecosystems",
    summary: "Verified ecosystem baseline and monitoring records.",
    description: "Verified ecosystem baseline and monitoring records for Puerto Princesa MPAs, including recorded area values and observation dates where applicable.",
    format: "JSON",
    path: "/research/ecosystems/",
    kind: "records",
    mime: "application/json",
    filenameStem: "puerto-princesa-ecosystems",
    extension: "json",
    formats: ["xlsx", "json"],
    exportName: "ecosystems",
    availableNoun: "ecosystem records",
    downloadedNoun: "ecosystem records",
    note: "Ecosystem areas are recorded values from verified baseline or monitoring records. They are not GIS-calculated MPA areas, legal declared areas or percentages.",
    emptyMessage: "Access confirmed, but no verified ecosystem records are currently available.",
  },
  "incident-statistics": {
    id: "incident-statistics",
    scope: "incident-stats:read",
    label: "Incident Statistics",
    summary: "Aggregated yearly counts from approved incident reports.",
    description: "Aggregated yearly incident statistics for Puerto Princesa MPAs, based on approved field incident reports. Individual reports, exact locations, identities and free-text incident details are not included.",
    format: "JSON",
    path: "/research/incident-statistics/",
    kind: "records",
    mime: "application/json",
    filenameStem: "puerto-princesa-incident-statistics",
    extension: "json",
    formats: ["xlsx", "json"],
    exportName: "incident-statistics",
    availableNoun: "incident statistic records",
    downloadedNoun: "incident statistic records",
    availableNounSingular: "incident statistic record",
    downloadedNounSingular: "incident statistic record",
    note: "Incident Statistics provides aggregated yearly counts from approved incident reports. It does not expose individual reports, exact locations, identities or free-text incident details. Incident statistics are observational indicators, not direct measures of ordinance effectiveness or compliance, and should not be interpreted by themselves as proof that an ordinance is effective or ineffective. Counts may also reflect patrol intensity, reporting behaviour and monitoring coverage.",
    emptyMessage: "Access confirmed, but no research-visible incident statistics are currently available.",
  },
};

export const RESEARCH_DATASET_LIST: ResearchDataset[] = [
  RESEARCH_DATASETS["mpa-records"],
  RESEARCH_DATASETS["mpa-boundaries"],
  RESEARCH_DATASETS.ordinances,
  RESEARCH_DATASETS["effectiveness-assessments"],
  RESEARCH_DATASETS.ecosystems,
  RESEARCH_DATASETS["incident-statistics"],
];

/** The only scopes the public request form may submit. */
export const REQUESTABLE_SCOPES: ResearchScope[] = RESEARCH_DATASET_LIST.map((dataset) => dataset.scope);

export const RESEARCH_FORMAT_LABELS: Record<ResearchFormat, string> = {
  xlsx: "Excel (.xlsx)",
  json: "JSON",
  geojson: "GeoJSON",
};

/** Short format names for lists and chips. */
export function shortFormatLabel(dataset: ResearchDataset, format: ResearchFormat): string {
  if (dataset.kind === "features" && format === "xlsx") return "Excel (attributes only)";
  return { xlsx: "Excel", json: "JSON", geojson: "GeoJSON" }[format];
}

/** Spatial's workbook is attribute-only; its label says so wherever the format is shown. */
export function formatLabel(dataset: ResearchDataset, format: ResearchFormat): string {
  if (dataset.kind === "features" && format === "xlsx") return "Excel — attributes only (no geometry)";
  return RESEARCH_FORMAT_LABELS[format];
}

export function defaultFormat(dataset: ResearchDataset): ResearchFormat {
  return dataset.formats[0];
}

/** Noun for "N … available" / "Downloaded N …": the singular form when the count is exactly 1 and one is defined. */
export function datasetNoun(dataset: ResearchDataset, use: "available" | "downloaded", count: number): string {
  const plural = use === "available" ? dataset.availableNoun : dataset.downloadedNoun;
  const singular = use === "available" ? dataset.availableNounSingular : dataset.downloadedNounSingular;
  return count === 1 && singular !== undefined ? singular : plural;
}

/**
 * Display-only: planned datasets that are NOT available yet and can never be selected or submitted.
 * Empty since Phase 7C (every served scope is now downloadable); kept so a future unserved dataset has a place.
 */
export const COMING_SOON_DATASETS: Array<{ label: string; description: string }> = [];
