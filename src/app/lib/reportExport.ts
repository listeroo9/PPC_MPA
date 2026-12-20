import { csvFileText } from "./csv.ts";
import { datasetAvailabilityText, type DatasetStatus } from "./reportIntegrity.ts";

/**
 * Comprehensive report export: a ZIP archive of one CSV file per report section plus a summary file (scope, generation time in
 * Asia/Manila, filters, dataset availability, record counts and headline figures). Every file holds only its own dataset; no
 * unrelated records share a table. All files use the shared CSV serializer (lib/csv.ts: quoting and formula-injection protection).
 */

export interface CsvSection {
  /** File name inside the archive (ASCII, no directories). */
  path: string;
  /** What the file contains, as written in the summary. */
  title: string;
  headers: readonly string[];
  rows: readonly (readonly unknown[])[];
}

export interface ExportSummary {
  reportLabel: string;
  systemName: string;
  generatedAt: Date;
  /** [item, value] pairs, e.g. ["MPA lifecycle", "Active MPAs"]. */
  filters: readonly (readonly [string, string])[];
  datasets: readonly { label: string; status: DatasetStatus }[];
  /** [item, value, note] rows, e.g. ["Calculated area (ha)", 27.341357, "Complete: 2 of 2 MPAs"]. */
  figures: readonly (readonly [string, string | number, string])[];
}

export interface ExportFile { path: string; text: string; records: number }

export const SUMMARY_PATH = "00-summary.csv";
export const SUMMARY_HEADERS = ["Section", "Item", "Value", "Note"] as const;

/** "YYYY-MM-DD HH:mm" in Asia/Manila (24-hour), whatever the browser's time zone. */
export function manilaDateTime(instant: Date): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(instant).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

const SAFE_ENTRY = /^[A-Za-z0-9][A-Za-z0-9._-]*\.csv$/;

/** The summary file first, then one file per section in the given order. */
export function comprehensiveCsvFiles(summary: ExportSummary, sections: readonly CsvSection[]): ExportFile[] {
  const seen = new Set<string>([SUMMARY_PATH]);
  for (const section of sections) {
    if (!SAFE_ENTRY.test(section.path) || seen.has(section.path)) throw new Error(`Unsafe or duplicate export file name: ${section.path}`);
    seen.add(section.path);
  }
  const summaryRows: (readonly unknown[])[] = [
    ["Report", "Report type", summary.reportLabel, ""],
    ["Report", "System", summary.systemName, ""],
    ["Report", "Generated (Asia/Manila)", manilaDateTime(summary.generatedAt), "Generated from persisted records"],
    ...summary.filters.map(([item, value]) => ["Filters", item, value, ""]),
    ...summary.datasets.map(({ label, status }) => ["Dataset availability", label, datasetAvailabilityText(status), ""]),
    ...sections.map((section) => ["Files", section.path, section.rows.length, `${section.title} (records)`]),
    ...summary.figures.map(([item, value, note]) => ["Figures", item, value, note]),
  ];
  return [
    { path: SUMMARY_PATH, text: csvFileText(SUMMARY_HEADERS, summaryRows), records: summaryRows.length },
    ...sections.map((section) => ({ path: section.path, text: csvFileText(section.headers, section.rows), records: section.rows.length })),
  ];
}

/** The archive bytes (fflate, already a direct dependency; loaded on demand as in lib/researchPackage.ts). */
export async function zipExportFiles(files: readonly ExportFile[]): Promise<Uint8Array> {
  const { zipSync, strToU8 } = await import("fflate");
  return zipSync(Object.fromEntries(files.map((file) => [file.path, strToU8(file.text)])), { level: 6 });
}

/** e.g. PPC_MPA_Comprehensive_MPA_Report_all_years_2026-12-20.zip */
export function comprehensiveZipName(year: string, generatedAt: Date): string {
  const period = year === "all" ? "all_years" : year.replace(/[^0-9A-Za-z]+/g, "_");
  return `PPC_MPA_Comprehensive_MPA_Report_${period}_${manilaDateTime(generatedAt).slice(0, 10)}.zip`;
}
