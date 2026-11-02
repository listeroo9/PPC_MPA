import { api } from "./client.ts";
import { ApiError } from "./errors.ts";
import {
  buildListQuery,
  collectAllPages,
  parsePaginatedResult,
  type PaginatedResult,
  type PaginationOptions,
} from "./pagination.ts";

export type AuditLogEntry = {
  id: string;
  timestamp: string;
  user: string;
  role?: string;
  action: string;
  target?: string;
  mpaId?: string;
  mpaName?: string;
  details?: string;
  status: "Success" | "Failed";
  ipAddress?: string;
  device?: string;
  browser?: string;
  severity?: string;
  module?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function mapAuditLog(value: unknown): AuditLogEntry {
  if (
    !isRecord(value)
    || typeof value.id !== "string"
    || typeof value.timestamp !== "string"
    || typeof value.user !== "string"
    || !(typeof value.role === "string" || value.role === null)
    || typeof value.action !== "string"
    || !isNullableString(value.target)
    || !isNullableString(value.mpaId)
    || !isNullableString(value.mpaName)
    || !isNullableString(value.details)
    || typeof value.status !== "string"
    || !["success", "failed", "failure", "Success", "Failed", "Failure"].includes(value.status)
    || !isNullableString(value.ipAddress)
    || !isNullableString(value.device)
    || !isNullableString(value.browser)
    || !isNullableString(value.severity)
    || !isNullableString(value.module)
  ) {
    throw new ApiError("The server returned an invalid audit log entry.", {
      code: "INVALID_AUDIT_LOG",
    });
  }
  return {
    id: value.id,
    timestamp: value.timestamp,
    user: value.user,
    role: value.role || undefined,
    action: value.action,
    target: value.target || undefined,
    mpaId: value.mpaId || undefined,
    mpaName: value.mpaName || undefined,
    details: value.details || undefined,
    status: ["failed", "failure"].includes(value.status.toLowerCase()) ? "Failed" : "Success",
    ipAddress: value.ipAddress || undefined,
    device: value.device || undefined,
    browser: value.browser || undefined,
    severity: value.severity || undefined,
    module: value.module || undefined,
  };
}

export interface AuditLogListOptions extends PaginationOptions {
  search?: string;
  status?: "success" | "failed";
  user?: string;
  action?: string;
  module?: string;
  mpaId?: string;
  role?: string;
  dateFrom?: string;
  dateTo?: string;
  signal?: AbortSignal;
}

export async function listAuditLogs(
  options: AuditLogListOptions = {},
): Promise<PaginatedResult<AuditLogEntry>> {
  const query = buildListQuery({
    page: options.page,
    page_size: options.pageSize,
    search: options.search,
    status: options.status,
    user: options.user,
    action: options.action,
    module: options.module,
    mpa_id: options.mpaId,
    role: options.role,
    date_from: options.dateFrom,
    date_to: options.dateTo,
  });
  const response = await api.get<unknown>(`/audit-logs/${query}`, { signal: options.signal });
  return parsePaginatedResult(
    response,
    mapAuditLog,
    "The server returned invalid audit log data.",
    "INVALID_AUDIT_LOG_RESPONSE",
  );
}

export async function listAllAuditLogs(
  options: Omit<AuditLogListOptions, "page"> = {},
): Promise<AuditLogEntry[]> {
  return collectAllPages((page) => listAuditLogs({ ...options, page, pageSize: 100 }));
}
