import { api } from "./client.ts";
import { ApiError } from "./errors.ts";
import {
  buildListQuery,
  parsePaginatedResult,
  type PaginatedResult,
  type PaginationOptions,
} from "./pagination.ts";

/**
 * Admin-only Research API credential management.
 * The full credential is only present in the create/rotate response objects and
 * must never be persisted (no storage, no URL, no cache).
 */

export const RESEARCH_SCOPES = [
  "mpas:read",
  "spatial:read",
  "ordinances:read",
  "ecosystems:read",
  "effectiveness:read",
  "incident-stats:read",
] as const;

export type ResearchScope = (typeof RESEARCH_SCOPES)[number];

export const RESEARCH_SCOPE_DETAILS: Record<ResearchScope, { label: string; description: string; availability: string }> = {
  "mpas:read": {
    label: "MPA records",
    description: "Approved MPA records.",
    availability: "Available: MPA metadata endpoints.",
  },
  "spatial:read": {
    label: "Spatial boundaries",
    description: "Current and verified boundary geometry only.",
    availability: "Available: boundary JSON and GeoJSON endpoints.",
  },
  "ordinances:read": {
    label: "Ordinances",
    description: "Registered ordinances, dates, rules, declared areas and MPA links.",
    availability: "Available: ordinance list and detail endpoints.",
  },
  "ecosystems:read": {
    label: "Ecosystems",
    description: "Verified ecosystem baseline and monitoring records.",
    availability: "Available: verified ecosystem records only.",
  },
  "effectiveness:read": {
    label: "Effectiveness assessments",
    description: "Reviewed MEAT assessments only, without evaluator or reviewer identities.",
    availability: "Available: reviewed assessment list and detail endpoints.",
  },
  "incident-stats:read": {
    label: "Incident statistics",
    description: "Aggregated yearly MPA incident statistics only. Does not grant access to individual field incident reports.",
    availability: "Available: aggregated statistics endpoint only.",
  },
};

export type ResearchClientStatus = "active" | "revoked";
export type ResearchClientEffectiveStatus = "active" | "expired" | "revoked";

export interface ResearchUserReference {
  id: string;
  displayName: string;
}

export interface ResearchApiClient {
  id: string;
  name: string;
  organization: string;
  contactEmail: string;
  purpose: string;
  status: ResearchClientStatus;
  effectiveStatus: ResearchClientEffectiveStatus;
  tokenPrefix: string;
  scopes: ResearchScope[];
  createdAt: string;
  createdBy: ResearchUserReference;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokedBy: ResearchUserReference | null;
  revocationReason: string | null;
  rotatedFromClientId: string | null;
  rotatedToClientId: string | null;
}

export interface ResearchAccessLogEntry {
  id: string;
  requestedAt: string;
  method: string;
  path: string;
  statusCode: number;
  scope: string | null;
  resultCount: number | null;
  ipAddress: string | null;
  userAgent: string | null;
}

/** One-time result: `credential` is shown once and then discarded by the UI. */
export interface IssuedResearchCredential {
  client: ResearchApiClient;
  previousClient?: ResearchApiClient;
  credential: string;
}

export interface CreateResearchApiClientInput {
  name: string;
  organization: string;
  contactEmail: string;
  purpose: string;
  scopes: ResearchScope[];
  expiresAt?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function invalid(code: string): never {
  throw new ApiError("The server returned invalid Research API client data.", { code });
}

function mapUserReference(value: unknown): ResearchUserReference {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.display_name !== "string") {
    invalid("INVALID_RESEARCH_CLIENT");
  }
  return { id: value.id, displayName: value.display_name };
}

const EFFECTIVE_STATUSES: ResearchClientEffectiveStatus[] = ["active", "expired", "revoked"];

export function mapResearchApiClient(value: unknown): ResearchApiClient {
  if (
    !isRecord(value)
    || typeof value.id !== "string"
    || typeof value.name !== "string"
    || typeof value.organization !== "string"
    || typeof value.contact_email !== "string"
    || typeof value.purpose !== "string"
    || (value.status !== "active" && value.status !== "revoked")
    || !EFFECTIVE_STATUSES.includes(value.effective_status as ResearchClientEffectiveStatus)
    || typeof value.token_prefix !== "string"
    || !Array.isArray(value.scopes)
    || !value.scopes.every((scope) => RESEARCH_SCOPES.includes(scope as ResearchScope))
    || typeof value.created_at !== "string"
    || !isNullableString(value.expires_at)
    || !isNullableString(value.last_used_at)
    || !isNullableString(value.revoked_at)
    || !isNullableString(value.revocation_reason)
    || !isNullableString(value.rotated_from_client_id)
    || !isNullableString(value.rotated_to_client_id)
    // A credential secret or hash must never arrive in list/detail data.
    || "token_hash" in value
    || "credential" in value
  ) {
    invalid("INVALID_RESEARCH_CLIENT");
  }
  return {
    id: value.id,
    name: value.name,
    organization: value.organization,
    contactEmail: value.contact_email,
    purpose: value.purpose,
    status: value.status,
    effectiveStatus: value.effective_status as ResearchClientEffectiveStatus,
    tokenPrefix: value.token_prefix,
    scopes: value.scopes as ResearchScope[],
    createdAt: value.created_at,
    createdBy: mapUserReference(value.created_by),
    expiresAt: value.expires_at,
    lastUsedAt: value.last_used_at,
    revokedAt: value.revoked_at,
    revokedBy: value.revoked_by == null ? null : mapUserReference(value.revoked_by),
    revocationReason: value.revocation_reason,
    rotatedFromClientId: value.rotated_from_client_id,
    rotatedToClientId: value.rotated_to_client_id,
  };
}

function mapAccessLog(value: unknown): ResearchAccessLogEntry {
  if (
    !isRecord(value)
    || typeof value.id !== "string"
    || typeof value.requested_at !== "string"
    || typeof value.method !== "string"
    || typeof value.path !== "string"
    || typeof value.status_code !== "number"
    || !isNullableString(value.scope)
    || !(value.result_count === null || typeof value.result_count === "number")
    || !isNullableString(value.ip_address)
    || !isNullableString(value.user_agent)
  ) {
    invalid("INVALID_RESEARCH_ACCESS_LOG");
  }
  return {
    id: value.id,
    requestedAt: value.requested_at,
    method: value.method,
    path: value.path,
    statusCode: value.status_code,
    scope: value.scope,
    resultCount: value.result_count as number | null,
    ipAddress: value.ip_address,
    userAgent: value.user_agent,
  };
}

function mapIssued(value: unknown): IssuedResearchCredential {
  if (!isRecord(value) || typeof value.credential !== "string" || !/^ppcr_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/.test(value.credential)) {
    invalid("INVALID_RESEARCH_CREDENTIAL");
  }
  return {
    client: mapResearchApiClient(value.client),
    previousClient: value.previous_client === undefined ? undefined : mapResearchApiClient(value.previous_client),
    credential: value.credential,
  };
}

const BASE = "/admin/research-api-clients/";

export interface ResearchListOptions extends PaginationOptions {
  signal?: AbortSignal;
}

export async function listResearchApiClients(
  options: ResearchListOptions = {},
): Promise<PaginatedResult<ResearchApiClient>> {
  const query = buildListQuery({ page: options.page, page_size: options.pageSize });
  const response = await api.get<unknown>(`${BASE}${query}`, { signal: options.signal });
  return parsePaginatedResult(
    response,
    mapResearchApiClient,
    "The server returned invalid Research API client data.",
    "INVALID_RESEARCH_CLIENT_RESPONSE",
  );
}

export async function getResearchApiClient(id: string, signal?: AbortSignal): Promise<ResearchApiClient> {
  return mapResearchApiClient(await api.get<unknown>(`${BASE}${encodeURIComponent(id)}/`, { signal }));
}

export async function createResearchApiClient(input: CreateResearchApiClientInput): Promise<IssuedResearchCredential> {
  const response = await api.post<unknown>(BASE, {
    name: input.name,
    organization: input.organization,
    contact_email: input.contactEmail,
    purpose: input.purpose,
    scopes: input.scopes,
    expires_at: input.expiresAt ?? null,
  });
  return mapIssued(response);
}

export async function revokeResearchApiClient(id: string, reason: string): Promise<ResearchApiClient> {
  return mapResearchApiClient(
    await api.post<unknown>(`${BASE}${encodeURIComponent(id)}/revoke/`, { reason }),
  );
}

export async function rotateResearchApiClient(id: string): Promise<IssuedResearchCredential> {
  return mapIssued(await api.post<unknown>(`${BASE}${encodeURIComponent(id)}/rotate/`, {}));
}

export async function listResearchApiAccessLogs(
  id: string,
  options: ResearchListOptions = {},
): Promise<PaginatedResult<ResearchAccessLogEntry>> {
  const query = buildListQuery({ page: options.page, page_size: options.pageSize });
  const response = await api.get<unknown>(`${BASE}${encodeURIComponent(id)}/access-logs/${query}`, {
    signal: options.signal,
  });
  return parsePaginatedResult(
    response,
    mapAccessLog,
    "The server returned invalid Research API access-log data.",
    "INVALID_RESEARCH_ACCESS_LOG_RESPONSE",
  );
}
