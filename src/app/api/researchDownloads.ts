import { apiBaseUrl } from "./client.ts";
import { RESEARCH_DATASET_LIST, type ResearchDataset } from "../lib/researchDatasets.ts";
import {
  MAX_RESEARCH_PAGES,
  MAX_RESEARCH_EXPORT_CHARS,
  MAX_RESEARCH_PACKAGE_BYTES,
  RESEARCH_PAGE_SIZE,
  ResearchDataError,
  assertAdvertisedTotalStable,
  collectFeatures,
  collectRecords,
  isEcosystemRecord,
  isEffectivenessRecord,
  isIncidentStatisticsRecord,
  isOrdinanceRecord,
  readFeaturesPage,
  readRecordsPage,
  researchFilename,
  researchPackageFilename,
  safeNextLink,
  serializeBoundariesExport,
  serializeRecordsExport,
  type AssembledExport,
  type DatasetData,
  type FeaturesPage,
  type RecordsPage,
} from "../lib/researchExport.ts";
import { buildManifest, packagePaths, zipPackage, type PackageEntry, type PackageFile } from "../lib/researchPackage.ts";
import { buildDatasetWorkbook } from "../lib/researchWorkbooks.ts";

/**
 * Researcher data access with a time-limited `ppcr_…` token.
 *
 * Deliberately independent of the shared `ApiClient`: that client attaches the Admin/Staff JWT and runs
 * refresh logic, neither of which may ever touch a researcher request. Here the ONLY credential sent is
 * `Authorization: Bearer <token>`, only to the Research API, and the token is never logged, stored,
 * placed in a URL, or included in an error message. Using the token never consumes it.
 */

const TOKEN_PATTERN = /^ppcr_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/;

export interface ResearchFetchDependencies {
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

export interface DownloadProgress {
  page: number;
  /** Set while a package is being built: which included dataset is being fetched. */
  dataset?: { index: number; total: number; label: string };
}

/** Fetched-JSON character budget shared by the datasets of one package (the existing cap, never raised). */
export interface CharBudget {
  used: number;
  max: number;
}

export interface DownloadOptions extends ResearchFetchDependencies {
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
  now?: () => Date;
  /** Serialized-size cap for the page loop (defaults to MAX_RESEARCH_EXPORT_CHARS; lowered only by tests). */
  maxChars?: number;
  /** Cap on generated binary output (workbook / package) in bytes (defaults to MAX_RESEARCH_PACKAGE_BYTES; lowered only by tests). */
  maxBytes?: number;
  /** Internal: shared budget so a package never fetches more JSON than a single download may. */
  charBudget?: CharBudget;
}

export interface PreparedDownload {
  filename: string;
  mime: string;
  text: string;
  count: number;
}

export interface PreparedBinary {
  filename: string;
  mime: string;
  bytes: Uint8Array;
  count: number;
}

function normalizeToken(token: string): string {
  const trimmed = token.trim();
  // A malformed token can never be valid: fail locally with the same generic message.
  if (!TOKEN_PATTERN.test(trimmed)) throw new ResearchDataError("invalid_token");
  return trimmed;
}

function pageUrl(baseUrl: string, dataset: ResearchDataset, page: number, pageSize: number): string {
  return `${baseUrl.replace(/\/+$/, "")}${dataset.path}?page=${page}&page_size=${pageSize}`;
}

async function fetchPage(
  token: string,
  dataset: ResearchDataset,
  page: number,
  pageSize: number,
  options: ResearchFetchDependencies & { signal?: AbortSignal },
): Promise<{ body: unknown; chars: number }> {
  const fetcher = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let response: Response;
  try {
    response = await fetcher(pageUrl(options.baseUrl ?? apiBaseUrl, dataset, page, pageSize), {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: `${dataset.mime}, application/json` },
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      // A redirect must never be able to forward the token somewhere else.
      redirect: "error",
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) {
      throw new ResearchDataError("aborted");
    }
    throw new ResearchDataError("network");
  }
  if (response.status === 401) throw new ResearchDataError("invalid_token");
  if (response.status === 403) throw new ResearchDataError("scope_denied");
  if (response.status === 429) throw new ResearchDataError("throttled");
  if (response.status >= 500) throw new ResearchDataError("server");
  if (!response.ok) throw new ResearchDataError("invalid_response");
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    if (options.signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) {
      throw new ResearchDataError("aborted");
    }
    // The connection dropped mid-body: nothing was saved and the token is unaffected.
    throw new ResearchDataError("network");
  }
  try {
    return { body: JSON.parse(text) as unknown, chars: text.length };
  } catch {
    throw new ResearchDataError("invalid_response");
  }
}

/** Per-dataset record guards: Ordinances look like Phase 5A records, Effectiveness like 6A, Ecosystems like 7B, Incident Statistics like 8A. */
const RECORD_GUARDS: Partial<Record<ResearchDataset["id"], (row: Record<string, unknown>) => boolean>> = {
  ordinances: isOrdinanceRecord,
  "effectiveness-assessments": isEffectivenessRecord,
  ecosystems: isEcosystemRecord,
  "incident-statistics": isIncidentStatisticsRecord,
};

function recordGuard(dataset: ResearchDataset): ((row: Record<string, unknown>) => boolean) | undefined {
  return RECORD_GUARDS[dataset.id];
}

export interface AccessCheckResult {
  /** Records (MPA Records) or features (Spatial Boundaries) available to this token. */
  available: number;
}

/**
 * Establish access with one real, scoped, 1-row data call (no separate "validate" endpoint, and no
 * credential metadata is exposed). 401 is deliberately generic: invalid, expired and revoked look the same.
 */
export async function checkResearchAccess(
  token: string,
  dataset: ResearchDataset,
  options: ResearchFetchDependencies & { signal?: AbortSignal } = {},
): Promise<AccessCheckResult> {
  const bearer = normalizeToken(token);
  const { body } = await fetchPage(bearer, dataset, 1, 1, options);
  if (dataset.kind === "records") return { available: readRecordsPage(body, recordGuard(dataset)).count };
  return { available: readFeaturesPage(body).numberMatched };
}

/**
 * Fetch EVERY page of a dataset (Bearer header on each request) and return the validated rows. Any problem —
 * including detected inconsistency — throws and produces nothing.
 */
export async function fetchResearchDataset(
  token: string,
  dataset: ResearchDataset,
  options: DownloadOptions = {},
): Promise<DatasetData> {
  const bearer = normalizeToken(token);
  const baseUrl = options.baseUrl ?? apiBaseUrl;
  const recordPages: RecordsPage[] = [];
  const featurePages: FeaturesPage[] = [];
  let page = 1;
  let chars = 0;
  const cap = options.maxChars ?? MAX_RESEARCH_EXPORT_CHARS;

  for (;;) {
    const { body, chars: pageChars } = await fetchPage(bearer, dataset, page, RESEARCH_PAGE_SIZE, options);
    chars += pageChars;
    if (chars > cap) throw new ResearchDataError("too_large");
    if (options.charBudget) {
      options.charBudget.used += pageChars;
      if (options.charBudget.used > options.charBudget.max) throw new ResearchDataError("too_large");
    }
    let next: string | null;
    if (dataset.kind === "records") {
      const parsed = readRecordsPage(body, recordGuard(dataset));
      if (recordPages.length > 0) assertAdvertisedTotalStable(recordPages[0].count, parsed.count);
      recordPages.push(parsed);
      next = parsed.next;
    } else {
      const parsed = readFeaturesPage(body);
      if (featurePages.length > 0) assertAdvertisedTotalStable(featurePages[0].numberMatched, parsed.numberMatched);
      featurePages.push(parsed);
      next = parsed.next;
    }
    options.onProgress?.({ page });
    if (next === null) break;
    if (page >= MAX_RESEARCH_PAGES) throw new ResearchDataError("unsafe_pagination");
    // Only a link on the Research API origin/path with just page/page_size is followed; the next
    // request is rebuilt from the trusted base + this validated page number.
    page = safeNextLink(next, { apiBaseUrl: baseUrl, endpointPath: dataset.path, currentPage: page });
  }

  return dataset.kind === "records"
    ? { kind: "records", ...collectRecords(recordPages) }
    : { kind: "features", ...collectFeatures(featurePages) };
}

/** The canonical JSON / GeoJSON text of a fetched dataset (exactly the existing export envelopes). */
export function serializeDataset(dataset: ResearchDataset, data: DatasetData, exportedAt: Date): AssembledExport {
  if (data.kind === "records") return serializeRecordsExport(data.results, exportedAt, dataset.exportName);
  return serializeBoundariesExport(data.features);
}

/** Canonical JSON / GeoJSON download (unchanged behaviour and bytes). */
export async function prepareResearchDownload(
  token: string,
  dataset: ResearchDataset,
  options: DownloadOptions = {},
): Promise<PreparedDownload> {
  const data = await fetchResearchDataset(token, dataset, options);
  const assembled = serializeDataset(dataset, data, (options.now ?? (() => new Date()))());
  return {
    filename: researchFilename(dataset, (options.now ?? (() => new Date()))()),
    mime: dataset.mime,
    text: assembled.text,
    count: assembled.count,
  };
}

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function asExportFailure(error: unknown): ResearchDataError {
  return error instanceof ResearchDataError ? error : new ResearchDataError("export_failed");
}

/** Excel workbook of one dataset, built in the browser from the validated API data. Nothing is returned on any failure. */
export async function prepareResearchWorkbook(
  token: string,
  dataset: ResearchDataset,
  options: DownloadOptions = {},
): Promise<PreparedBinary> {
  const data = await fetchResearchDataset(token, dataset, options);
  const now = (options.now ?? (() => new Date()))();
  try {
    const bytes = await buildDatasetWorkbook(dataset, data, now, { maxBytes: options.maxBytes ?? MAX_RESEARCH_PACKAGE_BYTES });
    return { filename: researchFilename(dataset, now, "xlsx"), mime: XLSX_MIME, bytes, count: data.count };
  } catch (error) {
    throw asExportFailure(error);
  }
}

// ---------------------------------------------------------------- "All available datasets"
export interface DatasetAccess {
  dataset: ResearchDataset;
  /** available = readable with records; empty = readable with zero records; denied = the token lacks this dataset. */
  status: "available" | "empty" | "denied";
  available: number;
}

/**
 * Discover which datasets the token can read with the existing 1-row access check (the token is never decoded).
 * 403 => denied (skipped). 401, 429, 5xx, network, malformed responses and aborts abort everything. If every
 * dataset is denied, nothing can be exported and the usual "no access" error is thrown.
 */
export async function discoverResearchAccess(
  token: string,
  options: ResearchFetchDependencies & { signal?: AbortSignal } = {},
): Promise<DatasetAccess[]> {
  const result: DatasetAccess[] = [];
  for (const dataset of RESEARCH_DATASET_LIST) {
    try {
      const { available } = await checkResearchAccess(token, dataset, options);
      result.push({ dataset, status: available > 0 ? "available" : "empty", available });
    } catch (error) {
      if (error instanceof ResearchDataError && error.kind === "scope_denied") {
        result.push({ dataset, status: "denied", available: 0 });
        continue;
      }
      throw error;
    }
  }
  if (result.every((entry) => entry.status === "denied")) throw new ResearchDataError("scope_denied");
  return result;
}

export interface PackageSummary {
  included: string[];
  empty: string[];
  notIncluded: string[];
}

export interface PreparedPackage {
  filename: string;
  mime: string;
  bytes: Uint8Array;
  summary: PackageSummary;
}

export function summarizeAccess(access: DatasetAccess[]): PackageSummary {
  return {
    included: access.filter((entry) => entry.status === "available").map((entry) => entry.dataset.label),
    empty: access.filter((entry) => entry.status === "empty").map((entry) => entry.dataset.label),
    notIncluded: access.filter((entry) => entry.status === "denied").map((entry) => entry.dataset.label),
  };
}

/**
 * Build the whole package in memory: discovery, then each included dataset sequentially (canonical JSON/GeoJSON
 * plus the Excel workbook), a manifest, then the ZIP. Any failure — including a later 401/403 or a limit breach —
 * throws and NOTHING is returned, so nothing can be saved. Retained generated bytes and the final archive are
 * bounded by `maxBytes`; fetched JSON stays within one shared copy of the existing character cap.
 */
export async function prepareResearchPackage(token: string, options: DownloadOptions = {}): Promise<PreparedPackage> {
  const exportedAt = (options.now ?? (() => new Date()))();
  const maxBytes = options.maxBytes ?? MAX_RESEARCH_PACKAGE_BYTES;
  const access = await discoverResearchAccess(token, options);
  const budget: CharBudget = { used: 0, max: options.maxChars ?? MAX_RESEARCH_EXPORT_CHARS };
  const total = access.filter((entry) => entry.status === "available").length;
  const entries: PackageEntry[] = [];
  const files: PackageFile[] = [];
  let retained = 0;
  const reserve = (bytes: number) => {
    retained += bytes;
    if (retained > maxBytes) throw new ResearchDataError("too_large");
  };
  const encoder = new TextEncoder();
  let index = 0;

  for (const entry of access) {
    if (options.signal?.aborted) throw new ResearchDataError("aborted");
    if (entry.status !== "available") {
      entries.push({ dataset: entry.dataset, status: entry.status === "empty" ? "empty" : "not_included", recordCount: 0, files: [] });
      continue;
    }
    index += 1;
    const data = await fetchResearchDataset(token, entry.dataset, {
      ...options,
      charBudget: budget,
      onProgress: ({ page }) => options.onProgress?.({ page, dataset: { index, total, label: entry.dataset.label } }),
    });
    try {
      const paths = packagePaths(entry.dataset);
      const canonicalBytes = encoder.encode(serializeDataset(entry.dataset, data, exportedAt).text);
      reserve(canonicalBytes.length);
      files.push({ path: paths.canonical, format: paths.canonicalFormat, bytes: canonicalBytes });
      const workbook = await buildDatasetWorkbook(entry.dataset, data, exportedAt, { maxBytes: Math.max(0, maxBytes - retained) });
      reserve(workbook.length);
      files.push({ path: paths.workbook, format: "xlsx", bytes: workbook });
      entries.push({
        dataset: entry.dataset,
        status: "included",
        recordCount: data.count,
        files: [{ path: paths.workbook, format: "xlsx" }, { path: paths.canonical, format: paths.canonicalFormat }],
      });
    } catch (error) {
      throw asExportFailure(error);
    }
  }

  try {
    const manifestText = JSON.stringify(buildManifest(exportedAt, entries), null, 2);
    reserve(encoder.encode(manifestText).length);
    const bytes = await zipPackage(files, manifestText);
    if (bytes.length > maxBytes) throw new ResearchDataError("too_large");
    return { filename: researchPackageFilename(exportedAt), mime: "application/zip", bytes, summary: summarizeAccess(access) };
  } catch (error) {
    throw asExportFailure(error);
  }
}
