import { api } from "./client.ts";
import { ApiError } from "./errors.ts";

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
    || !["success", "failed", "Success", "Failed"].includes(value.status)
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
    status: value.status.toLowerCase() === "failed" ? "Failed" : "Success",
    ipAddress: value.ipAddress || undefined,
    device: value.device || undefined,
    browser: value.browser || undefined,
    severity: value.severity || undefined,
    module: value.module || undefined,
  };
}

export async function listAuditLogs(signal?: AbortSignal): Promise<AuditLogEntry[]> {
  const response = await api.get<unknown>("/audit-logs/", { signal });
  if (!isRecord(response) || !Array.isArray(response.results)) {
    throw new ApiError("The server returned invalid audit log data.", {
      code: "INVALID_AUDIT_LOG_RESPONSE",
    });
  }
  return response.results.map(mapAuditLog);
}
