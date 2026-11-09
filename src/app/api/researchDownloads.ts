import { apiBaseUrl } from "./client.ts";
import type { ResearchDataset } from "../lib/researchDatasets.ts";
import {
  MAX_RESEARCH_PAGES,
  MAX_RESEARCH_EXPORT_CHARS,
  RESEARCH_PAGE_SIZE,
  ResearchDataError,
  assembleBoundaries,
  assembleRecords,
  assertAdvertisedTotalStable,
  isEcosystemRecord,
  isEffectivenessRecord,
  isIncidentStatisticsRecord,
  isOrdinanceRecord,
  readFeaturesPage,
  readRecordsPage,
  researchFilename,
  safeNextLink,
  type FeaturesPage,
  type RecordsPage,
} from "../lib/researchExport.ts";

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
}

export interface DownloadOptions extends ResearchFetchDependencies {
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
  now?: () => Date;
  /** Serialized-size cap for the page loop (defaults to MAX_RESEARCH_EXPORT_CHARS; lowered only by tests). */
  maxChars?: number;
}

export interface PreparedDownload {
  filename: string;
  mime: string;
  text: string;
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
 * Fetch EVERY page of a dataset (Bearer header on each request), validate and combine them into one
 * export. Any problem — including detected inconsistency — throws and produces no file.
 */
export async function prepareResearchDownload(
  token: string,
  dataset: ResearchDataset,
  options: DownloadOptions = {},
): Promise<PreparedDownload> {
  const bearer = normalizeToken(token);
  const baseUrl = options.baseUrl ?? apiBaseUrl;
  const recordPages: RecordsPage[] = [];
  const featurePages: FeaturesPage[] = [];
  let page = 1;
  let chars = 0;

  for (;;) {
    const { body, chars: pageChars } = await fetchPage(bearer, dataset, page, RESEARCH_PAGE_SIZE, options);
    chars += pageChars;
    if (chars > (options.maxChars ?? MAX_RESEARCH_EXPORT_CHARS)) throw new ResearchDataError("too_large");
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

  const assembled = dataset.kind === "records"
    ? assembleRecords(recordPages, (options.now ?? (() => new Date()))(), dataset.exportName)
    : assembleBoundaries(featurePages);
  return {
    filename: researchFilename(dataset, (options.now ?? (() => new Date()))()),
    mime: dataset.mime,
    text: assembled.text,
    count: assembled.count,
  };
}
