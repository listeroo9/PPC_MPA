import type { ResearchScope } from "../api/researchClients.ts";

/**
 * Researcher-facing dataset catalog (single source for the request form and the data page).
 * Only datasets that are actually served by implemented Research API endpoints are `available`.
 */

export type ResearchDatasetId = "mpa-records" | "mpa-boundaries";

export interface ResearchDataset {
  id: ResearchDatasetId;
  scope: ResearchScope;
  label: string;
  description: string;
  format: "JSON" | "GeoJSON";
  /** Research API path (relative to the API base URL). */
  path: "/research/mpas/" | "/research/mpas.geojson";
  /** records = paginated `results[]`; features = GeoJSON FeatureCollection paginated by MPA. */
  kind: "records" | "features";
  mime: "application/json" | "application/geo+json";
  filenameStem: string;
  extension: "json" | "geojson";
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
  },
};

export const RESEARCH_DATASET_LIST: ResearchDataset[] = [
  RESEARCH_DATASETS["mpa-records"],
  RESEARCH_DATASETS["mpa-boundaries"],
];

/** The only scopes the public request form may submit. */
export const REQUESTABLE_SCOPES: ResearchScope[] = RESEARCH_DATASET_LIST.map((dataset) => dataset.scope);

/** Display-only: planned datasets that are NOT available yet and can never be selected or submitted. */
export const COMING_SOON_DATASETS: Array<{ label: string; description: string }> = [
  { label: "Ordinances", description: "Marine protection ordinances and their rules." },
  { label: "Effectiveness assessments", description: "Reviewed management effectiveness results." },
  { label: "Ecosystems", description: "Ecosystem records, once they are reviewed for release." },
];
