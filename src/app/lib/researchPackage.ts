import { RESEARCH_DATASET_LIST, type ResearchDataset, type ResearchDatasetId } from "./researchDatasets.ts";
import { ResearchDataError } from "./researchExport.ts";
import { SOURCE_SYSTEM, datasetCaveats } from "./researchWorkbooks.ts";

/**
 * "All available datasets" package: a ZIP of per-dataset folders plus `manifest.json`.
 * Every entry name is built from the constants below — API text (names, titles, ids) never reaches a path.
 */

/** 2 (Phase 2C-F): each dataset also describes the record scope of the access it was exported under. */
export const PACKAGE_MANIFEST_VERSION = 2;
export const MANIFEST_PATH = "manifest.json";

interface PackageNames {
  folder: string;
  base: string;
  /** Extension of the canonical machine-readable file. */
  canonical: "json" | "geojson";
  /** File name of the Excel workbook inside the folder. */
  workbook: string;
}

export const PACKAGE_NAMES: Record<ResearchDatasetId, PackageNames> = {
  "mpa-records": { folder: "mpa-records", base: "mpa-records", canonical: "json", workbook: "mpa-records.xlsx" },
  "mpa-boundaries": { folder: "spatial-boundaries", base: "spatial-boundaries", canonical: "geojson", workbook: "spatial-boundaries-attributes.xlsx" },
  ordinances: { folder: "ordinances", base: "ordinances", canonical: "json", workbook: "ordinances.xlsx" },
  "effectiveness-assessments": { folder: "effectiveness-assessments", base: "effectiveness-assessments", canonical: "json", workbook: "effectiveness-assessments.xlsx" },
  ecosystems: { folder: "ecosystems", base: "ecosystems", canonical: "json", workbook: "ecosystems.xlsx" },
  "incident-statistics": { folder: "incident-statistics", base: "incident-statistics", canonical: "json", workbook: "incident-statistics.xlsx" },
};

const SAFE_ENTRY = /^(manifest\.json|[a-z0-9-]+\/[a-z0-9-]+\.(xlsx|json|geojson))$/;

/** Reject anything that is not one of the exact, static entry shapes (no `..`, absolute, backslash or API-derived names). */
export function assertSafeEntryName(path: string): string {
  if (!SAFE_ENTRY.test(path) || path.includes("..") || path.startsWith("/") || path.includes("\\")) throw new ResearchDataError("export_failed");
  return path;
}

export interface PackageFile {
  path: string;
  format: "xlsx" | "json" | "geojson";
  bytes: Uint8Array;
}

export function packagePaths(dataset: ResearchDataset): { workbook: string; canonical: string; canonicalFormat: "json" | "geojson" } {
  const names = PACKAGE_NAMES[dataset.id];
  return {
    workbook: assertSafeEntryName(`${names.folder}/${names.workbook}`),
    canonical: assertSafeEntryName(`${names.folder}/${names.base}.${names.canonical}`),
    canonicalFormat: names.canonical,
  };
}

export type PackageStatus = "included" | "empty" | "not_included";

/**
 * Which records of a dataset the access covered at export time (from the credential's own access summary).
 * `selected`: the explicitly approved records that are currently available (id + label, exactly as the access
 * summary returned them to this credential) and only a COUNT of the approved records that are currently
 * unavailable (no id, label or reason). `all`: every currently eligible record, listed nowhere.
 */
export type PackageTargetScope =
  | { mode: "all" }
  | { mode: "selected"; records: Array<{ id: string; label: string }>; unavailableCount: number };

export interface PackageEntry {
  dataset: ResearchDataset;
  status: PackageStatus;
  recordCount: number;
  files: Array<{ path: string; format: "xlsx" | "json" | "geojson" }>;
  /** Omitted for datasets outside the access. */
  targetScope?: PackageTargetScope;
}

export type ManifestTargetScope =
  | null
  | { mode: "all_eligible_records"; description: string }
  | { mode: "selected_records"; records: Array<{ id: string; label: string }>; unavailable_record_count: number; description: string };

function manifestTargetScope(scope: PackageTargetScope | undefined): ManifestTargetScope {
  if (!scope) return null;
  if (scope.mode === "all") {
    return { mode: "all_eligible_records", description: "Every record of this dataset that was eligible for research at export time." };
  }
  return {
    mode: "selected_records",
    records: scope.records.map((record) => ({ id: record.id, label: record.label })),
    unavailable_record_count: scope.unavailableCount,
    description: scope.unavailableCount > 0
      ? "Only the approved records listed here. Some approved records were not available at export time and are not included."
      : "Only the approved records listed here.",
  };
}

export interface Manifest {
  package: string;
  manifest_version: number;
  exported_at: string;
  source: string;
  datasets: Array<{
    id: string;
    label: string;
    status: PackageStatus;
    record_count: number;
    files: Array<{ path: string; format: string }>;
    record_scope: ManifestTargetScope;
    note: string;
  }>;
}

/**
 * The manifest lists ALL catalog datasets, in catalog order. It carries no token, scope name, credential, user or
 * workflow data; `record_scope` describes only records this credential was itself told it may read.
 */
export function buildManifest(exportedAt: Date, entries: PackageEntry[]): Manifest {
  const byId = new Map(entries.map((entry) => [entry.dataset.id, entry]));
  return {
    package: "puerto-princesa-research-data",
    manifest_version: PACKAGE_MANIFEST_VERSION,
    exported_at: exportedAt.toISOString(),
    source: SOURCE_SYSTEM,
    datasets: RESEARCH_DATASET_LIST.map((dataset) => {
      const entry = byId.get(dataset.id);
      const status: PackageStatus = entry?.status ?? "not_included";
      return {
        id: dataset.id,
        label: dataset.label,
        status,
        record_count: status === "not_included" ? 0 : entry?.recordCount ?? 0,
        files: status === "included" ? (entry?.files ?? []).map((file) => ({ path: assertSafeEntryName(file.path), format: file.format })) : [],
        record_scope: status === "not_included" ? null : manifestTargetScope(entry?.targetScope),
        note: status === "not_included" ? "Not included in this access." : datasetCaveats(dataset).join(" "),
      };
    }),
  };
}

/** Zip the finished files plus the manifest. The caller checks the byte budget before and after. */
export async function zipPackage(files: PackageFile[], manifestText: string): Promise<Uint8Array> {
  const { zipSync, strToU8 } = await import("fflate");
  const entries: Record<string, Uint8Array> = { [assertSafeEntryName(MANIFEST_PATH)]: strToU8(manifestText) };
  for (const file of files) {
    const path = assertSafeEntryName(file.path);
    if (path in entries) throw new ResearchDataError("export_failed");
    entries[path] = file.bytes;
  }
  return zipSync(entries, { level: 6 });
}
