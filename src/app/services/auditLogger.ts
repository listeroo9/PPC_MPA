export type AuditLogStatus = 'Success' | 'Failed';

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
  status: AuditLogStatus;
  ipAddress?: string;
  device?: string;
  browser?: string;
  severity?: 'low' | 'medium' | 'high' | 'critical';
  module?: string;
};

const AUDIT_LOG_STORAGE_KEY = 'mpa_audit_logs';
const AUDIT_LOG_UPDATED_EVENT = 'audit-log-updated';

function getClientContext() {
  if (typeof navigator === 'undefined') {
    return {};
  }

  const ua = navigator.userAgent || '';
  const device = /Mobi|Android|iPhone|iPad|iPod/i.test(ua) ? 'Mobile' : 'Desktop';

  return {
    browser: ua,
    device,
  };
}

export function loadAuditLogs(): AuditLogEntry[] {
  const raw = localStorage.getItem(AUDIT_LOG_STORAGE_KEY);
  if (!raw) return [];

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as AuditLogEntry[];
  } catch {
    return [];
  }
}

export function saveAuditLogs(logs: AuditLogEntry[]) {
  localStorage.setItem(AUDIT_LOG_STORAGE_KEY, JSON.stringify(logs));
  try {
    window.dispatchEvent(new Event(AUDIT_LOG_UPDATED_EVENT));
  } catch {
    // ignore dispatch errors
  }
}

export function clearAuditLogs() {
  saveAuditLogs([]);
}

export function createAuditLogEntry(entry: Partial<AuditLogEntry>): AuditLogEntry {
  const base: AuditLogEntry = {
    id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    timestamp: new Date().toISOString(),
    user: entry.user || 'unknown',
    role: entry.role,
    action: entry.action || 'Unknown Action',
    target: entry.target || 'unknown',
    mpaId: entry.mpaId,
    mpaName: entry.mpaName,
    details: entry.details || '',
    status: entry.status || 'Success',
    ipAddress: entry.ipAddress,
    device: entry.device,
    browser: entry.browser,
    severity: entry.severity,
    module: entry.module,
  };

  return {
    ...base,
    ...getClientContext(),
  };
}

export function logAuditEvent(entry: Partial<AuditLogEntry>): AuditLogEntry {
  const logEntry = createAuditLogEntry(entry);
  const logs = loadAuditLogs();
  const nextLogs = [logEntry, ...logs];
  saveAuditLogs(nextLogs);
  return logEntry;
}

export const auditLogUpdatedEvent = AUDIT_LOG_UPDATED_EVENT;
