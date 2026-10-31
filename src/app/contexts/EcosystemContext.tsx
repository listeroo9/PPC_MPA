import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  listEcosystemRecords,
  type EcosystemRecord,
} from "../api/ecosystems.ts";
import { getApiErrorMessage } from "../api/errors.ts";
import { useAuth } from "./AuthContext";

interface EcosystemContextValue {
  records: EcosystemRecord[];
  count: number;
  loading: boolean;
  error: string | null;
  refreshEcosystemRecords: (signal?: AbortSignal) => Promise<void>;
}

const EcosystemContext = createContext<EcosystemContextValue | undefined>(undefined);

export function EcosystemProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [records, setRecords] = useState<EcosystemRecord[]>([]);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSequence = useRef(0);

  const refreshEcosystemRecords = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++requestSequence.current;
    if (!user || user.mustChangePassword) {
      setRecords([]);
      setCount(0);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const response = await listEcosystemRecords({}, signal);
      if (signal?.aborted || requestSequence.current !== sequence) return;
      setRecords(response.results);
      setCount(response.count);
    } catch (cause) {
      if (signal?.aborted || requestSequence.current !== sequence) return;
      setRecords([]);
      setCount(0);
      setError(getApiErrorMessage(cause));
      throw cause;
    } finally {
      if (!signal?.aborted && requestSequence.current === sequence) setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!user || user.mustChangePassword) {
      requestSequence.current += 1;
      setRecords([]);
      setCount(0);
      setLoading(false);
      setError(null);
      return;
    }
    const controller = new AbortController();
    void refreshEcosystemRecords(controller.signal).catch(() => undefined);
    return () => controller.abort();
  }, [refreshEcosystemRecords, user]);

  const value = useMemo<EcosystemContextValue>(() => ({
    records,
    count,
    loading,
    error,
    refreshEcosystemRecords,
  }), [records, count, loading, error, refreshEcosystemRecords]);

  return <EcosystemContext.Provider value={value}>{children}</EcosystemContext.Provider>;
}

export function useEcosystems() {
  const context = useContext(EcosystemContext);
  if (!context) throw new Error("useEcosystems must be used within an EcosystemProvider");
  return context;
}
