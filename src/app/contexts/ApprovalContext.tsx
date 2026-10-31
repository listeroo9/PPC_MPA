import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  approveApprovalRequest,
  getApprovalRequest,
  listApprovalRequests,
  rejectApprovalRequest,
  submitApprovalRequest,
  type ApprovalDecision,
  type ApprovalRequestDetail,
  type ApprovalRequestSummary,
  type ApprovalSubmission,
} from "../api/approvals.ts";
import { getApiErrorMessage } from "../api/errors.ts";
import { getPendingApprovalCount } from "../lib/approvalSelectors.ts";
import { useAuth } from "./AuthContext";
import { useMpa } from "./MpaContext";
import { useSpatial } from "./SpatialContext";

interface ApprovalContextValue {
  requests: ApprovalRequestSummary[];
  pendingCount: number;
  listLoading: boolean;
  listError: string | null;
  detail: ApprovalRequestDetail | null;
  detailLoading: boolean;
  detailError: string | null;
  submitting: boolean;
  decidingRequestId: string | null;
  refreshRequests: (signal?: AbortSignal) => Promise<void>;
  refreshRequest: (id: string, signal?: AbortSignal) => Promise<ApprovalRequestDetail>;
  submitRequest: (submission: ApprovalSubmission) => Promise<ApprovalRequestSummary>;
  approveRequest: (id: string, decision?: ApprovalDecision) => Promise<ApprovalRequestSummary>;
  rejectRequest: (id: string, reason: string) => Promise<ApprovalRequestSummary>;
  clearDetail: () => void;
}

const ApprovalContext = createContext<ApprovalContextValue | undefined>(undefined);

export function ApprovalProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { refreshMpas } = useMpa();
  const { refreshComponents, invalidateSpatial } = useSpatial();
  const [requests, setRequests] = useState<ApprovalRequestSummary[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [detail, setDetail] = useState<ApprovalRequestDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [decidingRequestId, setDecidingRequestId] = useState<string | null>(null);
  const listSequence = useRef(0);
  const detailSequence = useRef(0);

  const refreshRequests = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++listSequence.current;
    if (!user || user.mustChangePassword) {
      setRequests([]);
      setListLoading(false);
      setListError(null);
      return;
    }
    setListLoading(true);
    setListError(null);
    try {
      const response = await listApprovalRequests({}, signal);
      if (signal?.aborted || listSequence.current !== sequence) return;
      setRequests(response.results);
    } catch (error) {
      if (signal?.aborted || listSequence.current !== sequence) return;
      setRequests([]);
      setListError(getApiErrorMessage(error));
    } finally {
      if (!signal?.aborted && listSequence.current === sequence) setListLoading(false);
    }
  }, [user]);

  const refreshRequest = useCallback(async (id: string, signal?: AbortSignal) => {
    const sequence = ++detailSequence.current;
    setDetailLoading(true);
    setDetailError(null);
    try {
      const response = await getApprovalRequest(id, signal);
      if (!signal?.aborted && detailSequence.current === sequence) setDetail(response);
      return response;
    } catch (error) {
      if (!signal?.aborted && detailSequence.current === sequence) {
        setDetail(null);
        setDetailError(getApiErrorMessage(error));
      }
      throw error;
    } finally {
      if (!signal?.aborted && detailSequence.current === sequence) setDetailLoading(false);
    }
  }, []);

  const submitRequest = useCallback(async (submission: ApprovalSubmission) => {
    setSubmitting(true);
    try {
      const created = await submitApprovalRequest(submission);
      await refreshRequests();
      return created;
    } finally {
      setSubmitting(false);
    }
  }, [refreshRequests]);

  const refreshAffectedData = useCallback(async (request: ApprovalRequestSummary) => {
    const mpaId = request.targetMpaId || request.resultMpaId;
    if (!mpaId) return;
    invalidateSpatial(mpaId);
    await refreshMpas();
    await refreshComponents(mpaId);
  }, [invalidateSpatial, refreshComponents, refreshMpas]);

  const approveRequest = useCallback(async (id: string, decision: ApprovalDecision = {}) => {
    setDecidingRequestId(id);
    try {
      const result = await approveApprovalRequest(id, decision);
      await Promise.all([refreshRequests(), refreshAffectedData(result)]);
      if (detail?.id === id) {
        try {
          await refreshRequest(id);
        } catch {
          setDetail(null);
        }
      }
      return result;
    } catch (error) {
      await refreshRequests();
      throw error;
    } finally {
      setDecidingRequestId(null);
    }
  }, [detail?.id, refreshAffectedData, refreshRequest, refreshRequests]);

  const rejectRequest = useCallback(async (id: string, reason: string) => {
    setDecidingRequestId(id);
    try {
      const result = await rejectApprovalRequest(id, reason);
      await refreshRequests();
      if (detail?.id === id) {
        try {
          await refreshRequest(id);
        } catch {
          setDetail(null);
        }
      }
      return result;
    } catch (error) {
      await refreshRequests();
      throw error;
    } finally {
      setDecidingRequestId(null);
    }
  }, [detail?.id, refreshRequest, refreshRequests]);

  const clearDetail = useCallback(() => {
    detailSequence.current += 1;
    setDetail(null);
    setDetailLoading(false);
    setDetailError(null);
  }, []);

  useEffect(() => {
    if (!user || user.mustChangePassword) {
      listSequence.current += 1;
      detailSequence.current += 1;
      setRequests([]);
      setListLoading(false);
      setListError(null);
      setDetail(null);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }
    const controller = new AbortController();
    void refreshRequests(controller.signal);
    return () => controller.abort();
  }, [refreshRequests, user]);

  const value = useMemo<ApprovalContextValue>(() => ({
    requests,
    pendingCount: getPendingApprovalCount(requests),
    listLoading,
    listError,
    detail,
    detailLoading,
    detailError,
    submitting,
    decidingRequestId,
    refreshRequests,
    refreshRequest,
    submitRequest,
    approveRequest,
    rejectRequest,
    clearDetail,
  }), [
    requests, listLoading, listError, detail, detailLoading, detailError, submitting, decidingRequestId,
    refreshRequests, refreshRequest, submitRequest, approveRequest, rejectRequest, clearDetail,
  ]);
  return <ApprovalContext.Provider value={value}>{children}</ApprovalContext.Provider>;
}

export function useApprovals() {
  const context = useContext(ApprovalContext);
  if (!context) throw new Error("useApprovals must be used within an ApprovalProvider");
  return context;
}
