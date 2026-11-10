import { RESEARCH_DATASET_LIST, type ResearchDataset, type ResearchDatasetId } from "./researchDatasets.ts";
import { ResearchDataError } from "./researchExport.ts";
import { SOURCE_SYSTEM, datasetCaveats } from "./researchWorkbooks.ts";

/**
 * "All available datasets" package: a ZIP of per-dataset folders plus `manifest.json`.
 * Every entry name is built from the constants below — API text (names, titles, ids) never reaches a path.
 */

export const PACKAGE_MANIFEST_VERSION = 1;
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

export interface PackageEntry {
  dataset: ResearchDataset;
  status: PackageStatus;
  recordCount: number;
  files: Array<{ path: string; format: "xlsx" | "json" | "geojson" }>;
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
    note: string;
  }>;
}

/** The manifest lists ALL catalog datasets, in catalog order. It carries no token, scope, credential, user or workflow data. */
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
