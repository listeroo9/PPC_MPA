import { apiBaseUrl } from "./client.ts";
import { containsSecretMaterial } from "./researchRequests.ts";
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
import {
  buildManifest,
  packagePaths,
  zipPackage,
  type PackageEntry,
  type PackageFile,
  type PackageTargetScope,
} from "../lib/researchPackage.ts";
import { buildDatasetWorkbook } from "../lib/researchWorkbooks.ts";

/**
 * Researcher data access with a time-limited `ppcr_…` token.
 *
 * Deliberately independent of the shared `ApiClient`: that client attaches the Admin/Staff JWT and runs
 * refresh logic, neither of which may ever touch a researcher request. Here the ONLY credential sent is
 * `Authorization: Bearer <token>`, only to the Research API, and the token is never logged, stored,
 * placed in a URL, or included in an error message. Using the token never consumes it.
 *
 * Phase 2C-F: what the token may read comes from `GET /research/access/` (the credential's own effective
 * access), never from probing datasets. A download may be narrowed to ONE approved record with the
 * dataset's target filter (`?mpa=` / `?ordinance=`); the backend intersects it with the grant, so a filter
 * can only ever narrow.
 */

const TOKEN_PATTERN = /^ppcr_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACCESS_PATH = "/research/access/";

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

/** The dataset's own target filter: `ordinance` for Ordinances, `mpa` for every MPA-targeted dataset. */
export type TargetFilterParameter = "mpa" | "ordinance";

/** Narrow a download to one record. `label` is display/metadata text only and is never sent or used in a name. */
export interface TargetFilter {
  id: string;
  label?: string;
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
  /** Optional: only this one approved record (single-dataset downloads). */
  filter?: TargetFilter;
  /** Optional plain-language record scope for the workbook's About sheet (e.g. the approved records of a selected grant). */
  recordsIncluded?: string;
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

export function filterParameterFor(dataset: ResearchDataset): TargetFilterParameter {
  return dataset.scope === "ordinances:read" ? "ordinance" : "mpa";
}

/** The validated query pair for a filter (canonical lower-case UUID, the backend's echo form), or undefined. */
function filterQuery(dataset: ResearchDataset, filter: TargetFilter | undefined): { name: TargetFilterParameter; value: string } | undefined {
  if (filter === undefined) return undefined;
  const value = typeof filter.id === "string" ? filter.id.trim().toLowerCase() : "";
  if (!UUID_PATTERN.test(value)) throw new ResearchDataError("invalid_filter");
  return { name: filterParameterFor(dataset), value };
}

function pageUrl(baseUrl: string, dataset: ResearchDataset, page: number, pageSize: number, filter?: { name: string; value: string }): string {
  const query = `page=${page}&page_size=${pageSize}${filter ? `&${filter.name}=${encodeURIComponent(filter.value)}` : ""}`;
  return `${baseUrl.replace(/\/+$/, "")}${dataset.path}?${query}`;
}

/** One GET to the Research API with the Bearer header only. Statuses map to fixed messages; server text is never shown. */
async function fetchResearchJson(
  token: string,
  url: string,
  accept: string,
  options: ResearchFetchDependencies & { signal?: AbortSignal },
): Promise<{ body: unknown; chars: number }> {
  const fetcher = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: accept },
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

// ---------------------------------------------------------------- effective access (GET /research/access/)
export interface ResearchAccessTarget {
  id: string;
  /** Present only while the record is currently available; an unavailable record has no label and no reason. */
  label: string | null;
  currentlyAvailable: boolean;
}

export interface ResearchAccessDataset {
  dataset: ResearchDataset;
  targetKind: "mpa" | "ordinance";
  /** `all` = every currently eligible record (listed nowhere); `selected` = exactly `targets`. */
  targetMode: "selected" | "all";
  filterParameter: TargetFilterParameter;
  /** Empty for `all`. */
  targets: ResearchAccessTarget[];
}

export interface ResearchAccessSummary {
  credential: { name: string; organization: string; tokenPrefix: string; expiresAt: string | null };
  /** Granted, unrevoked datasets in catalog order. Datasets outside the access are simply absent. */
  datasets: ResearchAccessDataset[];
  limits: { rate: string | null; pageSizeDefault: number; pageSizeMax: number };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** Strict reader for the access summary. Anything off-contract (or carrying secret material) is invalid. */
export function readAccessSummary(body: unknown): ResearchAccessSummary {
  const invalid = () => new ResearchDataError("invalid_response");
  if (!isPlainRecord(body) || containsSecretMaterial(body)) throw invalid();
  const { credential, datasets, limits } = body;
  if (
    !isPlainRecord(credential)
    || typeof credential.name !== "string"
    || typeof credential.organization !== "string"
    || typeof credential.token_prefix !== "string"
    || !/^[0-9a-f]{12}$/.test(credential.token_prefix)
    || !(credential.expires_at === null || typeof credential.expires_at === "string")
    || !Array.isArray(datasets)
    || !isPlainRecord(limits)
    || !(limits.rate === null || typeof limits.rate === "string")
    || !isPositiveInteger(limits.page_size_default)
    || !isPositiveInteger(limits.page_size_max)
  ) throw invalid();

  const byScope = new Map<string, ResearchAccessDataset>();
  for (const entry of datasets) {
    if (!isPlainRecord(entry) || typeof entry.scope !== "string") throw invalid();
    const dataset = RESEARCH_DATASET_LIST.find((candidate) => candidate.scope === entry.scope);
    // A dataset this portal does not know is simply not offered (never guessed at).
    if (!dataset) continue;
    if (byScope.has(entry.scope)) throw invalid();
    const parameter = filterParameterFor(dataset);
    const kind = parameter === "ordinance" ? "ordinance" : "mpa";
    if (entry.target_kind !== kind || entry.target_filter !== parameter) throw invalid();
    let targets: ResearchAccessTarget[] = [];
    if (entry.target_mode === "all") {
      // The access summary is not a discovery endpoint: an all-records grant lists no records.
      if ("targets" in entry) throw invalid();
    } else if (entry.target_mode === "selected") {
      if (!Array.isArray(entry.targets) || entry.targets.length === 0) throw invalid();
      const seen = new Set<string>();
      targets = entry.targets.map((target) => {
        if (
          !isPlainRecord(target)
          || typeof target.id !== "string"
          || !UUID_PATTERN.test(target.id)
          || seen.has(target.id)
          || typeof target.currently_available !== "boolean"
          || (target.currently_available ? typeof target.label !== "string" : target.label !== null)
        ) throw invalid();
        seen.add(target.id);
        return { id: target.id, label: target.label as string | null, currentlyAvailable: target.currently_available };
      });
    } else {
      throw invalid();
    }
    byScope.set(entry.scope, { dataset, targetKind: kind, targetMode: entry.target_mode, filterParameter: parameter, targets });
  }
  return {
    credential: {
      name: credential.name,
      organization: credential.organization,
      tokenPrefix: credential.token_prefix,
      expiresAt: credential.expires_at as string | null,
    },
    datasets: RESEARCH_DATASET_LIST.flatMap((dataset) => byScope.get(dataset.scope) ?? []),
    limits: { rate: limits.rate as string | null, pageSizeDefault: limits.page_size_default, pageSizeMax: limits.page_size_max },
  };
}

/**
 * The credential's own effective access: one call, no dataset data. 401 is deliberately generic (invalid,
 * expired and revoked look the same).
 */
export async function getResearchAccess(
  token: string,
  options: ResearchFetchDependencies & { signal?: AbortSignal } = {},
): Promise<ResearchAccessSummary> {
  const bearer = normalizeToken(token);
  const url = `${(options.baseUrl ?? apiBaseUrl).replace(/\/+$/, "")}${ACCESS_PATH}`;
  const { body } = await fetchResearchJson(bearer, url, "application/json", options);
  return readAccessSummary(body);
}

/** The approved records of a `selected` dataset that can be used as a download filter right now. */
export function filterableTargets(entry: ResearchAccessDataset): Array<{ id: string; label: string }> {
  if (entry.targetMode !== "selected") return [];
  return entry.targets.flatMap((target) => (target.currentlyAvailable && target.label !== null ? [{ id: target.id, label: target.label }] : []));
}

/** Plain-language record scope of a `selected` dataset (undefined for all-records grants). Only available labels are named. */
export function selectedScopeText(entry: ResearchAccessDataset): string | undefined {
  if (entry.targetMode !== "selected") return undefined;
  const available = filterableTargets(entry);
  const unavailable = entry.targets.length - available.length;
  const names = available.map((target) => target.label).join(", ");
  return `Only your approved records: ${names || "none available"}${unavailable > 0 ? ` (${unavailable} approved record${unavailable === 1 ? " was" : "s were"} not available and ${unavailable === 1 ? "is" : "are"} not included)` : ""}`;
}

/** Records scope of a dataset entry for the package manifest (available records only, plus an unavailable count). */
export function packageTargetScope(entry: ResearchAccessDataset): PackageTargetScope {
  if (entry.targetMode === "all") return { mode: "all" };
  const records = filterableTargets(entry);
  return { mode: "selected", records, unavailableCount: entry.targets.length - records.length };
}

// ---------------------------------------------------------------- one dataset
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
  const filter = filterQuery(dataset, options.filter);
  const baseUrl = options.baseUrl ?? apiBaseUrl;
  const recordPages: RecordsPage[] = [];
  const featurePages: FeaturesPage[] = [];
  let page = 1;
  let chars = 0;
  const cap = options.maxChars ?? MAX_RESEARCH_EXPORT_CHARS;

  for (;;) {
    const { body, chars: pageChars } = await fetchResearchJson(
      bearer,
      pageUrl(baseUrl, dataset, page, RESEARCH_PAGE_SIZE, filter),
      `${dataset.mime}, application/json`,
      options,
    );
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
    // Only a link on the Research API origin/path with just page/page_size (and this download's own, unchanged
    // filter) is followed; the next request is rebuilt from the trusted base + this validated page number.
    page = safeNextLink(next, { apiBaseUrl: baseUrl, endpointPath: dataset.path, currentPage: page, filter });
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

function filenameVariant(options: DownloadOptions): "filtered" | undefined {
  return options.filter ? "filtered" : undefined;
}

/** Canonical JSON / GeoJSON download. Unfiltered output is byte-for-byte the pre-2C-F export. */
export async function prepareResearchDownload(
  token: string,
  dataset: ResearchDataset,
  options: DownloadOptions = {},
): Promise<PreparedDownload> {
  const data = await fetchResearchDataset(token, dataset, options);
  const assembled = serializeDataset(dataset, data, (options.now ?? (() => new Date()))());
  return {
    filename: researchFilename(dataset, (options.now ?? (() => new Date()))(), dataset.extension, filenameVariant(options)),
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
    const bytes = await buildDatasetWorkbook(dataset, data, now, {
      maxBytes: options.maxBytes ?? MAX_RESEARCH_PACKAGE_BYTES,
      recordsIncluded: options.filter ? `Only one approved record: ${options.filter.label ?? options.filter.id}` : options.recordsIncluded,
    });
    return { filename: researchFilename(dataset, now, "xlsx", filenameVariant(options)), mime: XLSX_MIME, bytes, count: data.count };
  } catch (error) {
    throw asExportFailure(error);
  }
}

// ---------------------------------------------------------------- "All available datasets"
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

/**
 * Build the whole package in memory: the credential's access summary (fetched now, so it is current), then each
 * granted dataset sequentially (canonical JSON/GeoJSON plus the Excel workbook), a manifest, then the ZIP.
 * Datasets outside the access are never requested. Any failure — including a later 401/403 or a limit breach —
 * throws and NOTHING is returned, so nothing can be saved. Retained generated bytes and the final archive are
 * bounded by `maxBytes`; fetched JSON stays within one shared copy of the existing character cap.
 */
export async function prepareResearchPackage(token: string, options: DownloadOptions = {}): Promise<PreparedPackage> {
  const exportedAt = (options.now ?? (() => new Date()))();
  const maxBytes = options.maxBytes ?? MAX_RESEARCH_PACKAGE_BYTES;
  const access = await getResearchAccess(token, options);
  if (access.datasets.length === 0) throw new ResearchDataError("scope_denied");
  const budget: CharBudget = { used: 0, max: options.maxChars ?? MAX_RESEARCH_EXPORT_CHARS };
  const total = access.datasets.length;
  const entries: PackageEntry[] = [];
  const files: PackageFile[] = [];
  const summary: PackageSummary = { included: [], empty: [], notIncluded: [] };
  let retained = 0;
  const reserve = (bytes: number) => {
    retained += bytes;
    if (retained > maxBytes) throw new ResearchDataError("too_large");
  };
  const encoder = new TextEncoder();
  let index = 0;

  for (const dataset of RESEARCH_DATASET_LIST) {
    if (options.signal?.aborted) throw new ResearchDataError("aborted");
    const granted = access.datasets.find((entry) => entry.dataset.id === dataset.id);
    if (!granted) {
      entries.push({ dataset, status: "not_included", recordCount: 0, files: [] });
      summary.notIncluded.push(dataset.label);
      continue;
    }
    index += 1;
    const targetScope = packageTargetScope(granted);
    // The whole grant (no filter): the backend returns exactly the granted, currently eligible records.
    const data = await fetchResearchDataset(token, dataset, {
      ...options,
      filter: undefined,
      charBudget: budget,
      onProgress: ({ page }) => options.onProgress?.({ page, dataset: { index, total, label: dataset.label } }),
    });
    if (data.count === 0) {
      entries.push({ dataset, status: "empty", recordCount: 0, files: [], targetScope });
      summary.empty.push(dataset.label);
      continue;
    }
    try {
      const paths = packagePaths(dataset);
      const canonicalBytes = encoder.encode(serializeDataset(dataset, data, exportedAt).text);
      reserve(canonicalBytes.length);
      files.push({ path: paths.canonical, format: paths.canonicalFormat, bytes: canonicalBytes });
      const workbook = await buildDatasetWorkbook(dataset, data, exportedAt, { maxBytes: Math.max(0, maxBytes - retained) });
      reserve(workbook.length);
      files.push({ path: paths.workbook, format: "xlsx", bytes: workbook });
      entries.push({
        dataset,
        status: "included",
        recordCount: data.count,
        files: [{ path: paths.workbook, format: "xlsx" }, { path: paths.canonical, format: paths.canonicalFormat }],
        targetScope,
      });
      summary.included.push(dataset.label);
    } catch (error) {
      throw asExportFailure(error);
    }
  }

  try {
    const manifestText = JSON.stringify(buildManifest(exportedAt, entries), null, 2);
    reserve(encoder.encode(manifestText).length);
    const bytes = await zipPackage(files, manifestText);
    if (bytes.length > maxBytes) throw new ResearchDataError("too_large");
    return { filename: researchPackageFilename(exportedAt), mime: "application/zip", bytes, summary };
  } catch (error) {
    throw asExportFailure(error);
  }
}
