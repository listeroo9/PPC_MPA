import type { ResearchDataset } from "./researchDatasets.ts";

/**
 * Pure helpers for complete research exports: pagination-link safety, assembling pages into one
 * valid file with BLOCKING consistency checks, deterministic filenames, and Blob download.
 * Nothing here ever sees or stores an API token.
 */

export type ResearchDataErrorKind =
  | "invalid_token"
  | "scope_denied"
  | "throttled"
  | "network"
  | "server"
  | "invalid_response"
  | "unsafe_pagination"
  | "inconsistent"
  | "too_large"
  | "aborted";

// Fixed researcher-friendly strings. They are never built from the token, URLs or server text.
export const RESEARCH_DATA_MESSAGES: Record<ResearchDataErrorKind, string> = {
  invalid_token: "This token isn't valid or is no longer active.",
  scope_denied: "Your approved access doesn't include this dataset.",
  throttled: "The service is busy. Please wait a few minutes and try again.",
  network: "Couldn't reach the server. Your access is unchanged — please try again.",
  server: "The service had a problem. Your access is unchanged — please try again later.",
  invalid_response: "The service returned something unexpected. Please try again.",
  unsafe_pagination: "The service returned something unexpected. Please try again.",
  inconsistent: "The dataset changed while it was being prepared. Please try the download again.",
  too_large: "This dataset is too large to prepare in the browser.",
  aborted: "The download was cancelled.",
};

export const INCONSISTENT_DATASET_MESSAGE = RESEARCH_DATA_MESSAGES.inconsistent;

export class ResearchDataError extends Error {
  readonly kind: ResearchDataErrorKind;

  constructor(kind: ResearchDataErrorKind) {
    super(RESEARCH_DATA_MESSAGES[kind]);
    this.name = "ResearchDataError";
    this.kind = kind;
  }
}

export const RESEARCH_PAGE_SIZE = 100;
export const MAX_RESEARCH_PAGES = 200;
export const MAX_RESEARCH_EXPORT_CHARS = 200 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function positiveInteger(text: string): number | null {
  return /^[1-9][0-9]{0,8}$/.test(text) ? Number(text) : null;
}

/**
 * Validate a pagination `next` link and return the page number to request next.
 * The caller must build the next request itself from the TRUSTED base URL, endpoint path and
 * this page number — never from the raw link — so the token can only ever go to the Research API.
 */
export function safeNextLink(
  next: unknown,
  options: { apiBaseUrl: string; endpointPath: string; currentPage: number },
): number {
  const fail = () => { throw new ResearchDataError("unsafe_pagination"); };
  if (typeof next !== "string" || next.length === 0 || next.length > 2048) return fail();
  let base: URL;
  let link: URL;
  try {
    base = new URL(options.apiBaseUrl);
    link = new URL(next, options.apiBaseUrl);
  } catch {
    return fail();
  }
  const expectedPath = `${base.pathname.replace(/\/+$/, "")}${options.endpointPath}`;
  if (
    link.origin !== base.origin
    || link.username !== ""
    || link.password !== ""
    || link.hash !== ""
    || link.pathname !== expectedPath
  ) return fail();
  const keys = [...link.searchParams.keys()];
  if (keys.some((key) => key !== "page" && key !== "page_size")) return fail();
  if (new Set(keys).size !== keys.length) return fail();
  const pageText = link.searchParams.get("page");
  const page = pageText === null ? null : positiveInteger(pageText);
  if (page === null || page <= options.currentPage) return fail();
  const sizeText = link.searchParams.get("page_size");
  if (sizeText !== null) {
    const size = positiveInteger(sizeText);
    if (size === null || size > RESEARCH_PAGE_SIZE) return fail();
  }
  return page;
}

// ---------------------------------------------------------------- page readers
export interface RecordsPage {
  count: number;
  next: string | null;
  results: Array<Record<string, unknown>>;
}

export interface FeaturesPage {
  numberMatched: number;
  next: string | null;
  features: Array<Record<string, unknown>>;
}

const ORDINANCE_NESTED_KEYS = ["dates", "mpas", "declared_areas", "sections", "rules", "relationships", "source_documents"] as const;

/**
 * Light shape guard for Ordinance records (presence/array-ness only; values are never interpreted or
 * rewritten). A page that does not look like Phase 5A ordinance records aborts the download.
 */
export function isOrdinanceRecord(row: Record<string, unknown>): boolean {
  return typeof row.ordinance_number === "string"
    && ORDINANCE_NESTED_KEYS.every((key) => Array.isArray(row[key]));
}

/** Phase 6A publication contract: a published assessment carries one response per catalog item. */
export const EFFECTIVENESS_RESPONSE_COUNT = 48;

/**
 * Structural guard for Effectiveness (MEAT) assessment records, matching the Phase 6A contract. It only
 * detects malformed contract responses; it never evaluates, recomputes or compares MEAT scoring.
 */
export function isEffectivenessRecord(row: Record<string, unknown>): boolean {
  const mpa = row.mpa;
  return typeof row.assessment_date === "string"
    && row.status === "reviewed"
    && isRecord(mpa)
    && typeof mpa.id === "string"
    && typeof mpa.name === "string"
    && typeof mpa.date_established === "string"
    && typeof mpa.research_mpa_available === "boolean"
    && isRecord(row.result)
    && Array.isArray(row.responses)
    && row.responses.length === EFFECTIVENESS_RESPONSE_COUNT;
}

/**
 * Structural guard for Ecosystem records, matching the Phase 7B contract. It only detects malformed contract
 * responses: it never recalculates, checks units/provenance/verification, or compares areas with GIS/MPA areas
 * (the backend owns publication eligibility).
 */
export function isEcosystemRecord(row: Record<string, unknown>): boolean {
  const mpa = row.mpa;
  return typeof row.ecosystem_type === "string"
    && (row.record_kind === "baseline" || row.record_kind === "monitoring")
    && (row.observation_date === null || typeof row.observation_date === "string")
    && typeof row.area_value === "number"
    && Number.isFinite(row.area_value)
    && typeof row.area_unit === "string"
    && typeof row.verified_at === "string"
    && isRecord(mpa)
    && typeof mpa.id === "string"
    && typeof mpa.name === "string"
    && typeof mpa.mpa_type === "string"
    && typeof mpa.research_mpa_available === "boolean";
}

const INCIDENT_SEVERITIES = ["low", "medium", "high", "critical", "unspecified"];

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

/**
 * Structural guard for Incident Statistics rows, matching the Phase 8A contract. It checks SHAPE only: the
 * suppression policy (including its numeric threshold), totals, year, MPA availability and the breakdown sums are
 * owned by the backend and are never recalculated or compared here. The only cross-field rule is that the
 * `breakdowns_suppressed` flag agrees with the breakdowns being absent (true) or present (false).
 */
export function isIncidentStatisticsRecord(row: Record<string, unknown>): boolean {
  const mpa = row.mpa;
  if (
    !isRecord(mpa)
    || typeof mpa.id !== "string"
    || typeof mpa.name !== "string"
    || typeof mpa.mpa_type !== "string"
    || typeof mpa.research_mpa_available !== "boolean"
    || !isInteger(row.year)
    || !isNonNegativeInteger(row.total_incidents)
    || typeof row.breakdowns_suppressed !== "boolean"
  ) return false;
  const severity = row.by_severity;
  const resolution = row.by_resolution;
  if (severity !== null) {
    if (!Array.isArray(severity) || severity.length !== INCIDENT_SEVERITIES.length) return false;
    const seen = new Set<unknown>();
    for (const entry of severity) {
      if (!isRecord(entry) || !INCIDENT_SEVERITIES.includes(entry.severity as string) || seen.has(entry.severity) || !isNonNegativeInteger(entry.count)) return false;
      seen.add(entry.severity);
    }
  }
  if (resolution !== null) {
    if (!isRecord(resolution) || !isNonNegativeInteger(resolution.resolved) || !isNonNegativeInteger(resolution.unresolved) || !isNonNegativeInteger(resolution.archived)) return false;
  }
  return row.breakdowns_suppressed ? severity === null && resolution === null : severity !== null && resolution !== null;
}

export function readRecordsPage(raw: unknown, validateRecord?: (row: Record<string, unknown>) => boolean): RecordsPage {
  if (
    !isRecord(raw)
    || !isNonNegativeInteger(raw.count)
    || !(raw.next === null || typeof raw.next === "string")
    || !Array.isArray(raw.results)
    || !raw.results.every((row) => isRecord(row) && typeof row.id === "string" && row.id.length > 0)
    || (validateRecord !== undefined && !raw.results.every((row) => validateRecord(row as Record<string, unknown>)))
  ) {
    throw new ResearchDataError("invalid_response");
  }
  return { count: raw.count, next: raw.next, results: raw.results as Array<Record<string, unknown>> };
}

export function readFeaturesPage(raw: unknown): FeaturesPage {
  if (
    !isRecord(raw)
    || raw.type !== "FeatureCollection"
    || !isNonNegativeInteger(raw.numberMatched)
    || !(raw.next === null || raw.next === undefined || typeof raw.next === "string")
    || !Array.isArray(raw.features)
    || !raw.features.every((feature) => isRecord(feature) && feature.type === "Feature" && typeof feature.id === "string" && feature.id.length > 0)
  ) {
    throw new ResearchDataError("invalid_response");
  }
  return {
    numberMatched: raw.numberMatched,
    next: typeof raw.next === "string" ? raw.next : null,
    features: raw.features as Array<Record<string, unknown>>,
  };
}

/** Consistency check 5: the advertised total must not change between pages. */
export function assertAdvertisedTotalStable(firstTotal: number, pageTotal: number): void {
  if (firstTotal !== pageTotal) throw new ResearchDataError("inconsistent");
}

function assertUniqueIds(ids: string[]): void {
  if (new Set(ids).size !== ids.length) throw new ResearchDataError("inconsistent");
}

// ------------------------------------------------------------------ assembly
export interface AssembledExport {
  /** Final file text. Only produced when every consistency check passed. */
  text: string;
  /** Records or features included. */
  count: number;
}

/**
 * Combine MPA record pages into ONE valid JSON export, or throw ResearchDataError("inconsistent").
 * Blocking checks: advertised count stable across pages, no duplicate ids, collected count === API count.
 */
export function assembleRecords(pages: RecordsPage[], exportedAt: Date, exportName: string): AssembledExport {
  if (pages.length === 0) throw new ResearchDataError("invalid_response");
  const total = pages[0].count;
  for (const page of pages) assertAdvertisedTotalStable(total, page.count);
  const results = pages.flatMap((page) => page.results);
  assertUniqueIds(results.map((row) => row.id as string));
  if (results.length !== total) throw new ResearchDataError("inconsistent");
  const text = JSON.stringify(
    { dataset: exportName, exported_at: exportedAt.toISOString(), count: results.length, results },
    null,
    2,
  );
  if (text.length > MAX_RESEARCH_EXPORT_CHARS) throw new ResearchDataError("too_large");
  return { text, count: results.length };
}

/** MPA Records export (kept for callers/tests that name the dataset explicitly). */
export function assembleMpaRecords(pages: RecordsPage[], exportedAt: Date): AssembledExport {
  return assembleRecords(pages, exportedAt, "mpa-records");
}

/**
 * Combine GeoJSON pages into ONE valid FeatureCollection, or throw ResearchDataError("inconsistent").
 * Blocking checks: `numberMatched` stable across pages, no duplicate feature ids,
 * collected feature count === `numberMatched`. Paging members are dropped; no `crs` is added.
 */
export function assembleBoundaries(pages: FeaturesPage[]): AssembledExport {
  if (pages.length === 0) throw new ResearchDataError("invalid_response");
  const total = pages[0].numberMatched;
  for (const page of pages) assertAdvertisedTotalStable(total, page.numberMatched);
  const features = pages.flatMap((page) => page.features);
  assertUniqueIds(features.map((feature) => feature.id as string));
  if (features.length !== total) throw new ResearchDataError("inconsistent");
  const text = JSON.stringify(
    { type: "FeatureCollection", numberMatched: total, numberReturned: features.length, features },
    null,
    2,
  );
  if (text.length > MAX_RESEARCH_EXPORT_CHARS) throw new ResearchDataError("too_large");
  return { text, count: features.length };
}

// ------------------------------------------------------------- file download
/** `puerto-princesa-mpa-records-YYYY-MM-DD.json` (local date; never contains secrets). */
export function researchFilename(dataset: ResearchDataset, date: Date = new Date()): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${dataset.filenameStem}-${year}-${month}-${day}.${dataset.extension}`;
}

export interface DownloadEnvironment {
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
  document: Pick<Document, "createElement" | "body">;
  setTimeout: (callback: () => void, ms: number) => unknown;
}

export const BLOB_REVOKE_DELAY_MS = 500;

/** Save text as a file via a temporary Blob URL, which is always revoked afterwards. */
export function saveTextFile(
  filename: string,
  mime: string,
  text: string,
  environment: DownloadEnvironment,
): void {
  const url = environment.createObjectURL(new Blob([text], { type: mime }));
  try {
    const anchor = environment.document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    anchor.style.display = "none";
    environment.document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    // Delay slightly so the browser has started reading the Blob before it is released.
    environment.setTimeout(() => environment.revokeObjectURL(url), BLOB_REVOKE_DELAY_MS);
  }
}

export function browserDownloadEnvironment(): DownloadEnvironment {
  return {
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
    document,
    setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  };
}
