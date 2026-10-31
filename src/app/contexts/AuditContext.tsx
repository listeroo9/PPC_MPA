import React, { createContext, useContext, useEffect, useState } from 'react';
import { AuditLogEntry, auditLogUpdatedEvent, loadAuditLogs, logAuditEvent as auditServiceLog, clearAuditLogs as clearAuditLogsService } from '../services/auditLogger';

interface AuditContextType {
  logs: AuditLogEntry[];
  logAuditEvent: (entry: Partial<AuditLogEntry>) => AuditLogEntry;
  clearAuditLogs: () => void;
}

const AuditContext = createContext<AuditContextType | undefined>(undefined);

export function AuditProvider({ children }: { children: React.ReactNode }) {
  const [logs, setLogs] = useState<AuditLogEntry[]>(() => loadAuditLogs());

  useEffect(() => {
    const handler = () => setLogs(loadAuditLogs());
    window.addEventListener(auditLogUpdatedEvent, handler);
    return () => {
      window.removeEventListener(auditLogUpdatedEvent, handler);
    };
  }, []);

  const logAuditEvent = (entry: Partial<AuditLogEntry>) => auditServiceLog(entry);
  const clearAuditLogs = () => clearAuditLogsService();

  return (
    <AuditContext.Provider value={{ logs, logAuditEvent, clearAuditLogs }}>
      {children}
    </AuditContext.Provider>
  );
}

export function useAudit() {
  const context = useContext(AuditContext);
  if (context === undefined) {
    throw new Error('useAudit must be used within an AuditProvider');
  }
  return context;
}
