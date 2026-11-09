import type { ResearchScope } from "../api/researchClients.ts";

/**
 * Researcher-facing dataset catalog (single source for the request form and the data page).
 * Only datasets that are actually served by implemented Research API endpoints are `available`.
 */

export type ResearchDatasetId = "mpa-records" | "mpa-boundaries" | "ordinances";

export interface ResearchDataset {
  id: ResearchDatasetId;
  scope: ResearchScope;
  label: string;
  description: string;
  format: "JSON" | "GeoJSON";
  /** Research API path (relative to the API base URL). */
  path: "/research/mpas/" | "/research/mpas.geojson" | "/research/ordinances/";
  /** records = paginated `results[]`; features = GeoJSON FeatureCollection paginated by MPA. */
  kind: "records" | "features";
  mime: "application/json" | "application/geo+json";
  filenameStem: string;
  extension: "json" | "geojson";
  /** `dataset` value inside the JSON export envelope (records datasets only). */
  exportName: string;
  /** Plural noun for "N … available" and "Downloaded N …". */
  availableNoun: string;
  downloadedNoun: string;
  /** Optional one-line researcher note shown next to the dataset. */
  note?: string;
}

export const RESEARCH_DATASETS: Record<ResearchDatasetId, ResearchDataset> = {
  "mpa-records": {
    id: "mpa-records",
    scope: "mpas:read",
    label: "MPA Records",
    description: "Marine protected area records: names, classification, location and descriptive details.",
    format: "JSON",
    path: "/research/mpas/",
    kind: "records",
    mime: "application/json",
    filenameStem: "puerto-princesa-mpa-records",
    extension: "json",
    exportName: "mpa-records",
    availableNoun: "records",
    downloadedNoun: "records",
  },
  "mpa-boundaries": {
    id: "mpa-boundaries",
    scope: "spatial:read",
    label: "Spatial Boundaries",
    description: "Verified, currently authoritative MPA boundaries as GeoJSON, ready for GIS tools.",
    format: "GeoJSON",
    path: "/research/mpas.geojson",
    kind: "features",
    mime: "application/geo+json",
    filenameStem: "puerto-princesa-mpa-boundaries",
    extension: "geojson",
    exportName: "mpa-boundaries",
    availableNoun: "boundaries",
    downloadedNoun: "features",
  },
  ordinances: {
    id: "ordinances",
    scope: "ordinances:read",
    label: "Ordinances",
    description: "Legal ordinance records, dates, sections, rules, declared areas, linked MPAs and ordinance relationships available for research.",
    format: "JSON",
    path: "/research/ordinances/",
    kind: "records",
    mime: "application/json",
    filenameStem: "puerto-princesa-ordinances",
    extension: "json",
    exportName: "ordinances",
    availableNoun: "ordinances",
    downloadedNoun: "ordinances",
    note: "Legal status and relationships are provided as recorded data and should not be interpreted as legal advice.",
  },
};

export const RESEARCH_DATASET_LIST: ResearchDataset[] = [
  RESEARCH_DATASETS["mpa-records"],
  RESEARCH_DATASETS["mpa-boundaries"],
  RESEARCH_DATASETS.ordinances,
];

/** The only scopes the public request form may submit. */
export const REQUESTABLE_SCOPES: ResearchScope[] = RESEARCH_DATASET_LIST.map((dataset) => dataset.scope);

/** Display-only: planned datasets that are NOT available yet and can never be selected or submitted. */
export const COMING_SOON_DATASETS: Array<{ label: string; description: string }> = [
  { label: "Effectiveness assessments", description: "Reviewed management effectiveness results." },
  { label: "Ecosystems", description: "Ecosystem records, once they are reviewed for release." },
];
