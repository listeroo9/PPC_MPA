import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  getOrdinance,
  listOrdinanceRelationships,
  listOrdinanceRules,
  listOrdinances,
  type LegalResolution,
  type OrdinanceDetail,
  type OrdinanceListFilters,
  type OrdinanceRelationship,
  type OrdinanceRule,
  type OrdinanceSummary,
} from "../api/ordinances.ts";
import { ApiError, getApiErrorMessage } from "../api/errors.ts";
import { useAuth } from "./AuthContext";

export interface MpaLegalData {
  ordinances: OrdinanceSummary[];
  resolution: LegalResolution;
}

interface OrdinanceContextValue {
  ordinances: OrdinanceSummary[];
  ordinanceCount: number;
  listLoading: boolean;
  listError: string | null;
  details: Record<string, OrdinanceDetail>;
  detailLoading: Record<string, boolean>;
  detailErrors: Record<string, string>;
  detailNotFound: Record<string, boolean>;
  relationships: Record<string, OrdinanceRelationship[]>;
  relationshipLoading: Record<string, boolean>;
  relationshipErrors: Record<string, string>;
  rules: Record<string, OrdinanceRule[]>;
  ruleLoading: Record<string, boolean>;
  ruleErrors: Record<string, string>;
  mpaLegalData: Record<string, MpaLegalData>;
  resolutionLoading: Record<string, boolean>;
  resolutionErrors: Record<string, string>;
  refreshOrdinances: (filters?: OrdinanceListFilters, signal?: AbortSignal) => Promise<void>;
  refreshOrdinance: (id: string, signal?: AbortSignal) => Promise<OrdinanceDetail>;
  refreshRelationships: (id: string, signal?: AbortSignal) => Promise<OrdinanceRelationship[]>;
  refreshRules: (id: string, componentId?: string | null, signal?: AbortSignal) => Promise<OrdinanceRule[]>;
  refreshMpaLegalData: (mpaId: string, signal?: AbortSignal) => Promise<MpaLegalData>;
}

const OrdinanceContext = createContext<OrdinanceContextValue | undefined>(undefined);

function ruleKey(ordinanceId: string, componentId?: string | null): string {
  return `${ordinanceId}::${componentId || "all"}`;
}

const noLegalResolution = (): LegalResolution => ({
  state: "none",
  currentOrdinanceId: null,
  latestAmendmentContext: null,
  candidateOrdinanceIds: [],
});

export function OrdinanceProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [ordinances, setOrdinances] = useState<OrdinanceSummary[]>([]);
  const [ordinanceCount, setOrdinanceCount] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, OrdinanceDetail>>({});
  const [detailLoading, setDetailLoading] = useState<Record<string, boolean>>({});
  const [detailErrors, setDetailErrors] = useState<Record<string, string>>({});
  const [detailNotFound, setDetailNotFound] = useState<Record<string, boolean>>({});
  const [relationships, setRelationships] = useState<Record<string, OrdinanceRelationship[]>>({});
  const [relationshipLoading, setRelationshipLoading] = useState<Record<string, boolean>>({});
  const [relationshipErrors, setRelationshipErrors] = useState<Record<string, string>>({});
  const [rules, setRules] = useState<Record<string, OrdinanceRule[]>>({});
  const [ruleLoading, setRuleLoading] = useState<Record<string, boolean>>({});
  const [ruleErrors, setRuleErrors] = useState<Record<string, string>>({});
  const [mpaLegalData, setMpaLegalData] = useState<Record<string, MpaLegalData>>({});
  const [resolutionLoading, setResolutionLoading] = useState<Record<string, boolean>>({});
  const [resolutionErrors, setResolutionErrors] = useState<Record<string, string>>({});
  const listSequence = useRef(0);
  const detailSequences = useRef(new Map<string, number>());
  const relationshipSequences = useRef(new Map<string, number>());
  const ruleSequences = useRef(new Map<string, number>());
  const resolutionSequences = useRef(new Map<string, number>());

  const refreshOrdinances = useCallback(async (filters: OrdinanceListFilters = {}, signal?: AbortSignal) => {
    const sequence = ++listSequence.current;
    if (!user || user.mustChangePassword) {
      setOrdinances([]);
      setOrdinanceCount(0);
      setListLoading(false);
      setListError(null);
      return;
    }
    setListLoading(true);
    setListError(null);
    try {
      const response = await listOrdinances(filters, signal);
      if (signal?.aborted || listSequence.current !== sequence) return;
      setOrdinances(response.results);
      setOrdinanceCount(response.count);
    } catch (error) {
      if (signal?.aborted || listSequence.current !== sequence) return;
      setOrdinances([]);
      setOrdinanceCount(0);
      setListError(getApiErrorMessage(error));
    } finally {
      if (!signal?.aborted && listSequence.current === sequence) setListLoading(false);
    }
  }, [user]);

  const refreshOrdinance = useCallback(async (id: string, signal?: AbortSignal) => {
    const sequence = (detailSequences.current.get(id) ?? 0) + 1;
    detailSequences.current.set(id, sequence);
    setDetailLoading((previous) => ({ ...previous, [id]: true }));
    setDetailErrors((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
    setDetailNotFound((previous) => ({ ...previous, [id]: false }));
    try {
      const detail = await getOrdinance(id, signal);
      if (!signal?.aborted && detailSequences.current.get(id) === sequence) {
        setDetails((previous) => ({ ...previous, [id]: detail }));
      }
      return detail;
    } catch (error) {
      if (!signal?.aborted && detailSequences.current.get(id) === sequence) {
        setDetailErrors((previous) => ({ ...previous, [id]: getApiErrorMessage(error) }));
        setDetailNotFound((previous) => ({ ...previous, [id]: error instanceof ApiError && error.status === 404 }));
      }
      throw error;
    } finally {
      if (!signal?.aborted && detailSequences.current.get(id) === sequence) {
        setDetailLoading((previous) => ({ ...previous, [id]: false }));
      }
    }
  }, []);

  const refreshRelationships = useCallback(async (id: string, signal?: AbortSignal) => {
    const sequence = (relationshipSequences.current.get(id) ?? 0) + 1;
    relationshipSequences.current.set(id, sequence);
    setRelationshipLoading((previous) => ({ ...previous, [id]: true }));
    setRelationshipErrors((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
    try {
      const response = await listOrdinanceRelationships(id, signal);
      if (!signal?.aborted && relationshipSequences.current.get(id) === sequence) {
        setRelationships((previous) => ({ ...previous, [id]: response }));
      }
      return response;
    } catch (error) {
      if (!signal?.aborted && relationshipSequences.current.get(id) === sequence) {
        setRelationshipErrors((previous) => ({ ...previous, [id]: getApiErrorMessage(error) }));
      }
      throw error;
    } finally {
      if (!signal?.aborted && relationshipSequences.current.get(id) === sequence) {
        setRelationshipLoading((previous) => ({ ...previous, [id]: false }));
      }
    }
  }, []);

  const refreshRules = useCallback(async (id: string, componentId?: string | null, signal?: AbortSignal) => {
    const key = ruleKey(id, componentId);
    const sequence = (ruleSequences.current.get(key) ?? 0) + 1;
    ruleSequences.current.set(key, sequence);
    setRuleLoading((previous) => ({ ...previous, [key]: true }));
    setRuleErrors((previous) => {
      const next = { ...previous };
      delete next[key];
      return next;
    });
    try {
      const response = await listOrdinanceRules(id, componentId, signal);
      if (!signal?.aborted && ruleSequences.current.get(key) === sequence) {
        setRules((previous) => ({ ...previous, [key]: response }));
      }
      return response;
    } catch (error) {
      if (!signal?.aborted && ruleSequences.current.get(key) === sequence) {
        setRuleErrors((previous) => ({ ...previous, [key]: getApiErrorMessage(error) }));
      }
      throw error;
    } finally {
      if (!signal?.aborted && ruleSequences.current.get(key) === sequence) {
        setRuleLoading((previous) => ({ ...previous, [key]: false }));
      }
    }
  }, []);

  const refreshMpaLegalData = useCallback(async (mpaId: string, signal?: AbortSignal) => {
    const sequence = (resolutionSequences.current.get(mpaId) ?? 0) + 1;
    resolutionSequences.current.set(mpaId, sequence);
    setResolutionLoading((previous) => ({ ...previous, [mpaId]: true }));
    setResolutionErrors((previous) => {
      const next = { ...previous };
      delete next[mpaId];
      return next;
    });
    try {
      const associationList = await listOrdinances({ mpa_id: mpaId }, signal);
      const resolution = associationList.results.length === 0
        ? noLegalResolution()
        : (await getOrdinance(associationList.results[0].id, signal)).legalResolution[mpaId];
      if (!resolution) {
        throw new ApiError("The ordinance detail response did not include legal resolution for the requested MPA.", {
          code: "MISSING_MPA_LEGAL_RESOLUTION",
        });
      }
      const legalData = { ordinances: associationList.results, resolution };
      if (!signal?.aborted && resolutionSequences.current.get(mpaId) === sequence) {
        setMpaLegalData((previous) => ({ ...previous, [mpaId]: legalData }));
      }
      return legalData;
    } catch (error) {
      if (!signal?.aborted && resolutionSequences.current.get(mpaId) === sequence) {
        setResolutionErrors((previous) => ({ ...previous, [mpaId]: getApiErrorMessage(error) }));
      }
      throw error;
    } finally {
      if (!signal?.aborted && resolutionSequences.current.get(mpaId) === sequence) {
        setResolutionLoading((previous) => ({ ...previous, [mpaId]: false }));
      }
    }
  }, []);

  useEffect(() => {
    if (!user || user.mustChangePassword) {
      listSequence.current += 1;
      detailSequences.current.clear();
      relationshipSequences.current.clear();
      ruleSequences.current.clear();
      resolutionSequences.current.clear();
      setOrdinances([]);
      setOrdinanceCount(0);
      setListLoading(false);
      setListError(null);
      setDetails({});
      setDetailLoading({});
      setDetailErrors({});
      setDetailNotFound({});
      setRelationships({});
      setRelationshipLoading({});
      setRelationshipErrors({});
      setRules({});
      setRuleLoading({});
      setRuleErrors({});
      setMpaLegalData({});
      setResolutionLoading({});
      setResolutionErrors({});
      return;
    }
    const controller = new AbortController();
    void refreshOrdinances({}, controller.signal);
    return () => controller.abort();
  }, [refreshOrdinances, user]);

  const value = useMemo<OrdinanceContextValue>(() => ({
    ordinances,
    ordinanceCount,
    listLoading,
    listError,
    details,
    detailLoading,
    detailErrors,
    detailNotFound,
    relationships,
    relationshipLoading,
    relationshipErrors,
    rules,
    ruleLoading,
    ruleErrors,
    mpaLegalData,
    resolutionLoading,
    resolutionErrors,
    refreshOrdinances,
    refreshOrdinance,
    refreshRelationships,
    refreshRules,
    refreshMpaLegalData,
  }), [
    ordinances, ordinanceCount, listLoading, listError, details, detailLoading, detailErrors, detailNotFound,
    relationships, relationshipLoading, relationshipErrors, rules, ruleLoading, ruleErrors,
    mpaLegalData, resolutionLoading, resolutionErrors, refreshOrdinances, refreshOrdinance,
    refreshRelationships, refreshRules, refreshMpaLegalData,
  ]);
  return <OrdinanceContext.Provider value={value}>{children}</OrdinanceContext.Provider>;
}

export function useOrdinances() {
  const context = useContext(OrdinanceContext);
  if (!context) throw new Error("useOrdinances must be used within an OrdinanceProvider");
  return context;
}

export function ordinanceRuleCacheKey(ordinanceId: string, componentId?: string | null): string {
  return ruleKey(ordinanceId, componentId);
}
