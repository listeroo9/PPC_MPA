import { api } from "./client.ts";
import { ApiError } from "./errors.ts";
import { buildListQuery } from "./pagination.ts";
import { RESEARCH_SCOPES, type ResearchScope } from "./researchClients.ts";

/**
 * Target records for the Researcher API (Phase 2C-E).
 *
 * Two DIFFERENT sources, never mixed:
 * - the PUBLIC catalog (anonymous): only identities the public site already shows
 *   (public-map MPAs; ordinance number + title only when an Admin enabled it);
 * - the ADMIN target search (dashboard JWT): every record an Admin may grant.
 * The researcher pages only ever call the public catalog.
 */

export type ResearchTargetKind = "mpa" | "ordinance";

export interface ResearchTarget {
  id: string;
  kind: ResearchTargetKind;
  /** Display name: MPA name, or "number — title" for an ordinance. */
  label: string;
  /** Secondary line (barangay / type, or "archived"), plain text. */
  detail: string | null;
}

export interface ResearchTargetPage {
  results: ResearchTarget[];
  /** True when another page can be requested (page number + 1). */
  hasMore: boolean;
}

export interface CatalogDatasetDefinition {
  scope: ResearchScope;
  targetKind: ResearchTargetKind;
  directSelection: boolean;
  targetModes: Array<"selected" | "assisted" | "all">;
}

const PUBLIC_CATALOG = "/public/research-access/catalog/";
const ADMIN_TARGETS = "/admin/research-targets/";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(code: string): never {
  throw new ApiError("The server returned invalid research target data.", { code });
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export function targetKindForScope(scope: ResearchScope): ResearchTargetKind {
  return scope === "ordinances:read" ? "ordinance" : "mpa";
}

export function mapResearchTarget(value: unknown, kind: ResearchTargetKind): ResearchTarget {
  if (!isRecord(value) || typeof value.id !== "string" || !UUID_PATTERN.test(value.id)) invalid("INVALID_RESEARCH_TARGET");
  if (kind === "mpa") {
    if (typeof value.name !== "string") invalid("INVALID_RESEARCH_TARGET");
    const parts = [text(value.barangay), text(value.mpa_type)].filter(Boolean) as string[];
    if (value.archived === true) parts.push("archived");
    if (typeof value.status === "string" && value.status !== "active") parts.push(value.status);
    return { id: value.id, kind, label: value.name, detail: parts.length ? parts.join(" · ") : null };
  }
  if (typeof value.ordinance_number !== "string" || typeof value.title !== "string") invalid("INVALID_RESEARCH_TARGET");
  return { id: value.id, kind, label: `${value.ordinance_number} — ${value.title}`, detail: null };
}

function mapPage(value: unknown, kind: ResearchTargetKind): ResearchTargetPage {
  if (!isRecord(value) || !Array.isArray(value.results) || !(value.next === null || typeof value.next === "string")) {
    invalid("INVALID_RESEARCH_TARGET_PAGE");
  }
  return { results: value.results.map((row) => mapResearchTarget(row, kind)), hasMore: value.next !== null };
}

/** Anonymous: which datasets allow direct selection (fails with 404 when the catalog is off). */
export async function getCatalogDefinitions(signal?: AbortSignal): Promise<CatalogDatasetDefinition[]> {
  const response = await api.get<unknown>(PUBLIC_CATALOG, { authenticated: false, signal });
  if (!isRecord(response) || !Array.isArray(response.datasets)) invalid("INVALID_RESEARCH_CATALOG");
  return response.datasets.map((row) => {
    if (
      !isRecord(row)
      || !RESEARCH_SCOPES.includes(row.scope as ResearchScope)
      || (row.target_kind !== "mpa" && row.target_kind !== "ordinance")
      || typeof row.direct_selection !== "boolean"
      || !Array.isArray(row.target_modes)
    ) invalid("INVALID_RESEARCH_CATALOG");
    return {
      scope: row.scope as ResearchScope,
      targetKind: row.target_kind,
      directSelection: row.direct_selection,
      targetModes: row.target_modes.filter((mode): mode is "selected" | "assisted" | "all" => ["selected", "assisted", "all"].includes(mode as string)),
    };
  });
}

export interface TargetQuery {
  search?: string;
  page?: number;
  signal?: AbortSignal;
}

/** Anonymous: one page of the PUBLIC catalog for a dataset. */
export async function listCatalogTargets(scope: ResearchScope, query: TargetQuery = {}): Promise<ResearchTargetPage> {
  const qs = buildListQuery({ dataset: scope, search: query.search?.trim(), page: query.page && query.page > 1 ? query.page : undefined });
  const response = await api.get<unknown>(`${PUBLIC_CATALOG}${qs}`, { authenticated: false, signal: query.signal });
  return mapPage(response, targetKindForScope(scope));
}

/** Admin only: research-eligible targets (optionally ordinances linked to one MPA). */
export async function searchAdminTargets(
  scope: ResearchScope,
  query: TargetQuery & { linkedMpa?: string } = {},
): Promise<ResearchTargetPage> {
  const qs = buildListQuery({
    dataset: scope,
    search: query.search?.trim(),
    linked_mpa: query.linkedMpa,
    page: query.page && query.page > 1 ? query.page : undefined,
  });
  const response = await api.get<unknown>(`${ADMIN_TARGETS}${qs}`, { signal: query.signal });
  return mapPage(response, targetKindForScope(scope));
}
