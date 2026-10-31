import React, { createContext, useContext, useState, useEffect } from 'react';
import { useAuth } from './AuthContext';
import { logAuditEvent } from '../services/auditLogger';
import { appendStaffNotification } from '../lib/staffNotifications';
import { normalizeOrdinance, type MPA, type Ordinance, type OrdinanceRelationshipDraft } from '../data/mockData';
import { clearOrdinanceProjection, updateOrdinanceProjection } from '../lib/ordinanceMpaSync';
import { hasDuplicateOrdinanceNumber } from '../lib/ordinanceValidation';
import {
  applyOrdinanceRetirementRequest,
  canAdministerOrdinanceLifecycle,
  isOrdinanceRetirementRequest,
} from '../lib/ordinanceLifecycle';
import { applyApprovedOrdinanceUpdate } from '../lib/ordinanceApproval';
import {
  applyOrdinanceRelationshipChange,
  loadOrdinanceRelationships,
  ORDINANCE_RELATIONSHIPS_STORAGE_KEY,
  ordinanceRelationshipsUpdatedEvent,
  relationshipDeletionBlocker,
} from '../lib/ordinanceRelationships';
import { toast } from 'sonner';

export type RequestAction = 'create' | 'update' | 'delete';
export type RequestStatus = 'pending' | 'approved' | 'rejected';

export interface DataRecord {
  id: string;
  title: string;
  description: string;
  category: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  ordinanceLifecycleAction?: 'retire';
}

export interface PendingRequest {
  id: string;
  action: RequestAction;
  recordId?: string;
  data: Partial<DataRecord>;
  previousData?: DataRecord;
  status: RequestStatus;
  submittedBy: string;
  submittedByName: string;
  submittedAt: string;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  rejectionReason?: string;
  justification?: string;
  approvalNotes?: string;
  ordinanceRelationshipChange?: OrdinanceRelationshipDraft;
}

function notifyRequestDecision(request: PendingRequest, status: 'approved' | 'rejected', rejectionReason?: string) {
  const requestData = request.data as Partial<DataRecord> & Record<string, unknown>;
  const isOrdinance = requestData.category === 'ordinance';
  const ordinanceNumber = typeof requestData.number === 'string' ? requestData.number : undefined;
  const mpaId = typeof requestData.mpaId === 'string' ? requestData.mpaId : undefined;
  const mpaName = typeof requestData.mpaName === 'string' ? requestData.mpaName : undefined;
  const subject = isOrdinance
    ? ordinanceNumber || requestData.title || request.recordId || 'ordinance request'
    : requestData.title || request.recordId || 'data request';
  const statusLabel = status === 'approved' ? 'approved' : 'rejected';

  appendStaffNotification({
    userId: request.submittedBy,
    type: `${isOrdinance ? 'ordinance' : 'data'}-request-${statusLabel}`,
    title: `${isOrdinance ? 'Ordinance' : 'Data'} request ${statusLabel}`,
    message: `Your ${isOrdinance ? 'ordinance' : 'data'} request for "${subject}" was ${statusLabel}.${rejectionReason ? ` Reason: ${rejectionReason}` : ''}`,
    requestId: request.id,
    mpaId,
    mpaName,
    ordinanceNumber,
    rejectionReason,
  });
}

interface DataContextType {
  records: DataRecord[];
  pendingRequests: PendingRequest[];
  submitRequest: (
    action: RequestAction,
    data: Partial<DataRecord>,
    recordId?: string,
    previousData?: DataRecord,
    justification?: string,
    ordinanceRelationshipChange?: OrdinanceRelationshipDraft,
  ) => void;
  approveRequest: (requestId: string, reviewerId: string, reviewerName: string, approvalNotes?: string) => void;
  rejectRequest: (requestId: string, reviewerId: string, reviewerName: string, reason: string) => void;
  getPendingRequestsCount: () => number;
}

const DataContext = createContext<DataContextType | undefined>(undefined);

function blockLegacyApproval(message: string): boolean {
  toast.error(message);
  return false;
}

// Initial approved data
const INITIAL_RECORDS: DataRecord[] = [
  {
    id: '1',
    title: 'Tubbataha Reefs Natural Park',
    description: 'Marine protected area in the Sulu Sea',
    category: 'Marine Conservation',
    createdBy: '1',
    createdAt: '2024-01-15T08:00:00Z',
    updatedAt: '2024-01-15T08:00:00Z',
  },
  {
    id: '2',
    title: 'Puerto Princesa Subterranean River',
    description: 'Underground river system and UNESCO World Heritage Site',
    category: 'Natural Heritage',
    createdBy: '1',
    createdAt: '2024-02-10T10:30:00Z',
    updatedAt: '2024-02-10T10:30:00Z',
  },
  {
    id: '3',
    title: 'Cleopatra\'s Needle Critical Habitat',
    description: 'Protected area for endemic species',
    category: 'Biodiversity',
    createdBy: '1',
    createdAt: '2024-03-05T14:15:00Z',
    updatedAt: '2024-03-05T14:15:00Z',
  },
];

export function DataProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [records, setRecords] = useState<DataRecord[]>([]);
  const [pendingRequests, setPendingRequests] = useState<PendingRequest[]>([]);

  // Load from localStorage on mount
  useEffect(() => {
    const storedRecords = localStorage.getItem('mpa_records');

    if (storedRecords) {
      setRecords(JSON.parse(storedRecords));
    } else {
      setRecords(INITIAL_RECORDS);
      localStorage.setItem('mpa_records', JSON.stringify(INITIAL_RECORDS));
    }
  }, []);

  const submitRequest = (
    action: RequestAction,
    data: Partial<DataRecord>,
    recordId?: string,
    previousData?: DataRecord,
    justification?: string,
    ordinanceRelationshipChange?: OrdinanceRelationshipDraft,
  ) => {
    if (!user) return;
    if (!blockLegacyApproval('This legacy request workflow is disabled. Use a supported backend approval request instead.')) return;

    const newRequest: PendingRequest = {
      id: `req-${Date.now()}`,
      action,
      recordId,
      data,
      previousData,
      status: 'pending',
      submittedBy: user.id,
      submittedByName: user.name,
      submittedAt: new Date().toISOString(),
      justification,
      ordinanceRelationshipChange,
    };

    const updated = [...pendingRequests, newRequest];
    setPendingRequests(updated);

    const isOrdinance = data.category === 'ordinance';
    const moduleName = isOrdinance ? 'Ordinance System' : 'Reporting System';
    const actionName =
      data.ordinanceLifecycleAction === 'retire'
        ? 'Ordinance Retirement Request Submitted'
        : action === 'create'
        ? isOrdinance
          ? 'Ordinance Creation Request Submitted'
          : 'Incident Report Submitted'
        : action === 'update'
        ? isOrdinance
          ? 'Ordinance Update Request Submitted'
          : 'Incident Report Updated'
        : isOrdinance
        ? 'Ordinance Deletion Request Submitted'
        : 'Data Deletion Requested';

    logAuditEvent({
      user: user.email,
      role: user.role,
      action: actionName,
      target: data.title || recordId || 'Unknown',
      details: `Request ${action} submitted for ${data.title || recordId || 'an item'}`,
      status: 'Success',
      module: moduleName,
    });
  };

  const approveRequest = (requestId: string, reviewerId: string, reviewerName: string, approvalNotes?: string) => {
    const request = pendingRequests.find((r) => r.id === requestId);
    if (!request || request.status !== 'pending') {
      logAuditEvent({
        user: user?.email ?? 'unknown',
        role: user?.role,
        action: 'Request Approval Failed',
        target: requestId,
        details: `Attempted to approve a missing or already processed request ${requestId}`,
        status: 'Failed',
        module: 'Admin Actions',
      });
      return;
    }
    if (!blockLegacyApproval('Local approval decisions are disabled. Approval decisions must be recorded by the backend.')) return;

    // Handle ordinance requests separately
    if (request.data.category === 'ordinance') {
      const previousOrdinanceStore = localStorage.getItem('mpa_ordinances');
      const previousMpaStore = localStorage.getItem('mpa_geometry_store');
      const previousRelationshipStore = localStorage.getItem(ORDINANCE_RELATIONSHIPS_STORAGE_KEY);
      try {
        const storedOrdinances: unknown = JSON.parse(localStorage.getItem('mpa_ordinances') || '[]');
        const ordinances = Array.isArray(storedOrdinances)
          ? storedOrdinances.map(normalizeOrdinance)
          : [];
        let updatedOrdinances = [...ordinances];
        const storedMpas: unknown = JSON.parse(localStorage.getItem('mpa_geometry_store') || '[]');
        let updatedMpas = Array.isArray(storedMpas) ? storedMpas as MPA[] : [];
        let updatedRelationships = loadOrdinanceRelationships();

        const ordinanceData = request.data as Partial<DataRecord> & Record<string, unknown>;
        const incomingNumber = typeof ordinanceData.number === 'string' ? ordinanceData.number : '';
        const duplicate = request.action === 'create'
          ? hasDuplicateOrdinanceNumber(updatedOrdinances, incomingNumber)
          : false;
        if (duplicate) {
          logAuditEvent({ user: user?.email ?? 'unknown', role: user?.role, action: 'Ordinance Approval Failed', target: String(ordinanceData.number), details: `Duplicate ordinance number detected for request ${requestId}`, status: 'Failed', module: 'Admin Actions' });
          return;
        }

        if (isOrdinanceRetirementRequest(request)) {
          if (!canAdministerOrdinanceLifecycle(user?.role)) {
            logAuditEvent({ user: user?.email ?? 'unknown', role: user?.role, action: 'Ordinance Retirement Approval Blocked', target: request.recordId, details: 'Only administrators may approve ordinance retirement requests.', status: 'Failed', module: 'Admin Actions' });
            return;
          }
          const retiredOrdinances = applyOrdinanceRetirementRequest({ ...request, status: 'approved' }, updatedOrdinances);
          if (!retiredOrdinances) {
            logAuditEvent({ user: user?.email ?? 'unknown', role: user?.role, action: 'Ordinance Retirement Approval Failed', target: request.recordId, details: 'The ordinance is missing or is already retired.', status: 'Failed', module: 'Admin Actions' });
            return;
          }
          updatedOrdinances = retiredOrdinances;
        } else if (request.action === 'create') {
          const lifecycleData = request.data as Record<string, any>;
          if (lifecycleData.lifecycleSourceId && (lifecycleData.lifecycleAction === 'amend' || lifecycleData.lifecycleAction === 'replace')) {
            const previousSource = ordinances.find((ordinance) => ordinance.id === lifecycleData.lifecycleSourceId);
            if (previousSource) {
              const updatedSource = {
                ...previousSource,
                isActive: false,
                isAmended: lifecycleData.lifecycleAction === 'amend' || previousSource.isAmended,
                isReplaced: lifecycleData.lifecycleAction === 'replace' || previousSource.isReplaced,
                isRepealed: lifecycleData.lifecycleAction === 'replace' || previousSource.isRepealed,
                amendmentRelationships: [...(previousSource.amendmentRelationships || []), { id: `rel-${Date.now()}`, type: lifecycleData.lifecycleAction === 'amend' ? 'amendedBy' : 'replacedBy', targetNumber: String(lifecycleData.number || ''), targetTitle: String(lifecycleData.title || '') }],
              };
              updatedOrdinances = updatedOrdinances.map((ordinance) => ordinance.id === updatedSource.id ? updatedSource : ordinance);
              updatedMpas = updateOrdinanceProjection(updatedMpas, ordinances, updatedSource, { previousOrdinance: previousSource });
            }
          }
          const createdOrdinance = normalizeOrdinance(request.data);
          updatedOrdinances.push(createdOrdinance);
          updatedMpas = updateOrdinanceProjection(updatedMpas, ordinances, createdOrdinance, { designateSnapshot: true });
        } else if (request.action === 'update' && request.recordId) {
          const updateResult = applyApprovedOrdinanceUpdate(
            { ...request, status: 'approved' },
            normalizeOrdinance(request.data),
            updatedOrdinances,
            updatedMpas,
          );
          if (updateResult) {
            updatedOrdinances = updateResult.ordinances;
            updatedMpas = updateResult.mpas;
          }
        } else if (request.action === 'delete' && request.recordId) {
          const deletedOrdinance = ordinances.find((ordinance) => ordinance.id === request.recordId);
          if (deletedOrdinance) {
            const blocker = relationshipDeletionBlocker(deletedOrdinance.id, updatedRelationships);
            if (blocker) {
              toast.error(blocker);
              logAuditEvent({
                user: user?.email ?? 'unknown',
                role: user?.role,
                action: 'Ordinance Approval Failed',
                target: deletedOrdinance.number,
                details: blocker,
                status: 'Failed',
                module: 'Admin Actions',
              });
              return;
            }
          }
          updatedOrdinances = updatedOrdinances.filter((o: any) => o.id !== request.recordId);
          if (deletedOrdinance) {
            updatedMpas = updatedMpas.map((mpa) => mpa.id === deletedOrdinance.mpaId
              ? clearOrdinanceProjection(mpa, deletedOrdinance, ordinances)
              : mpa);
          }
        }

        if (request.ordinanceRelationshipChange && (request.action === 'create' || request.action === 'update')) {
          const sourceOrdinanceId = request.action === 'create'
            ? String((request.data as Record<string, unknown>).id || '')
            : request.recordId || '';
          const relationshipResult = applyOrdinanceRelationshipChange(
            updatedRelationships,
            updatedOrdinances,
            sourceOrdinanceId,
            request.ordinanceRelationshipChange,
          );
          if (relationshipResult.error) {
            toast.error(relationshipResult.error);
            logAuditEvent({
              user: user?.email ?? 'unknown',
              role: user?.role,
              action: 'Ordinance Approval Failed',
              target: sourceOrdinanceId || requestId,
              details: relationshipResult.error,
              status: 'Failed',
              module: 'Admin Actions',
            });
            return;
          }
          updatedRelationships = relationshipResult.relationships;
        }

        localStorage.setItem('mpa_ordinances', JSON.stringify(updatedOrdinances));
        if (updatedMpas.some((mpa, index) => mpa !== (storedMpas as MPA[] | null)?.[index])) {
          localStorage.setItem('mpa_geometry_store', JSON.stringify(updatedMpas));
        }
        if (request.ordinanceRelationshipChange) {
          localStorage.setItem(ORDINANCE_RELATIONSHIPS_STORAGE_KEY, JSON.stringify(updatedRelationships));
        }
        if (updatedMpas.some((mpa, index) => mpa !== (storedMpas as MPA[] | null)?.[index])) {
          window.dispatchEvent(new Event('mpa-updated'));
        }
        if (request.ordinanceRelationshipChange) {
          window.dispatchEvent(new Event(ordinanceRelationshipsUpdatedEvent));
        }
        try {
          window.dispatchEvent(new Event('ordinance-updated'));
        } catch {
          // ignore event dispatch errors
        }
      } catch (e) {
        console.error('Failed to apply ordinance request:', e);
        try {
          if (previousOrdinanceStore === null) localStorage.removeItem('mpa_ordinances');
          else localStorage.setItem('mpa_ordinances', previousOrdinanceStore);
          if (previousMpaStore === null) localStorage.removeItem('mpa_geometry_store');
          else localStorage.setItem('mpa_geometry_store', previousMpaStore);
          if (previousRelationshipStore === null) localStorage.removeItem(ORDINANCE_RELATIONSHIPS_STORAGE_KEY);
          else localStorage.setItem(ORDINANCE_RELATIONSHIPS_STORAGE_KEY, previousRelationshipStore);
        } catch (rollbackError) {
          console.error('Unable to roll back a failed ordinance approval.', rollbackError);
        }
        toast.error('The ordinance request could not be applied. It remains pending.');
        return;
      }
      if (!blockLegacyApproval('Local approval decisions are disabled. Approval decisions must be recorded by the backend.')) return;

      const targetTitle = request.data.title || request.recordId || 'Unknown';
    const approvedAction =
      isOrdinanceRetirementRequest(request)
        ? 'Ordinance Retirement Request Approved'
        : request.action === 'create'
        ? request.data.category === 'ordinance'
          ? 'Ordinance Creation Request Approved'
          : 'Create Request Approved'
        : request.action === 'update'
        ? request.data.category === 'ordinance'
          ? 'Ordinance Update Request Approved'
          : 'Update Request Approved'
        : request.data.category === 'ordinance'
        ? 'Ordinance Deletion Request Approved'
        : 'Deletion Request Approved';

    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: approvedAction,
      target: targetTitle,
      details: `Approved ${request.action} request for ${targetTitle} by ${reviewerName}`,
      status: 'Success',
      module: 'Admin Actions',
    });

      // Mark request as approved
      const updatedRequests = pendingRequests.map((r) =>
        r.id === requestId
          ? {
              ...r,
              status: 'approved' as RequestStatus,
              reviewedBy: reviewerId,
              reviewedByName: reviewerName,
              reviewedAt: new Date().toISOString(),
              approvalNotes,
            }
          : r
      );

      setPendingRequests(updatedRequests);
      notifyRequestDecision(request, 'approved');
      return;
    }

    // Handle generic records
    let updatedRecords = [...records];

    // Apply the change based on action type
    if (request.action === 'create') {
      const newRecord: DataRecord = {
        id: `rec-${Date.now()}`,
        title: request.data.title || '',
        description: request.data.description || '',
        category: request.data.category || '',
        createdBy: request.submittedBy,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      updatedRecords.push(newRecord);
    } else if (request.action === 'update' && request.recordId) {
      updatedRecords = updatedRecords.map((record) =>
        record.id === request.recordId
          ? { ...record, ...request.data, updatedAt: new Date().toISOString() }
          : record
      );
    } else if (request.action === 'delete' && request.recordId) {
      updatedRecords = updatedRecords.filter((record) => record.id !== request.recordId);
    }

    const targetTitle = request.data.title || request.recordId || 'Unknown';
    const approvedAction =
      request.action === 'create'
        ? 'Creation Request Approved'
        : request.action === 'update'
        ? 'Update Request Approved'
        : 'Deletion Request Approved';

    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: approvedAction,
      target: targetTitle,
      details: `Approved request ${request.action} for ${targetTitle}`,
      status: 'Success',
      module: 'Admin Actions',
    });

    // Update records
    setRecords(updatedRecords);
    localStorage.setItem('mpa_records', JSON.stringify(updatedRecords));

    // Mark request as approved
    const updatedRequests = pendingRequests.map((r) =>
      r.id === requestId
        ? {
            ...r,
            status: 'approved' as RequestStatus,
            reviewedBy: reviewerId,
            reviewedByName: reviewerName,
            reviewedAt: new Date().toISOString(),
            approvalNotes,
          }
        : r
    );

    setPendingRequests(updatedRequests);
    notifyRequestDecision(request, 'approved');
  };

  const rejectRequest = (requestId: string, reviewerId: string, reviewerName: string, reason: string) => {
    const request = pendingRequests.find((r) => r.id === requestId);
    if (request && request.status === 'pending') {
      const targetTitle = request.data.title || request.recordId || 'Unknown';
      const rejectAction =
        isOrdinanceRetirementRequest(request)
          ? 'Ordinance Retirement Request Rejected'
          : request.action === 'create'
          ? 'Creation Request Rejected'
          : request.action === 'update'
          ? 'Update Request Rejected'
          : 'Deletion Request Rejected';

      logAuditEvent({
        user: user?.email ?? 'unknown',
        role: user?.role,
        action: rejectAction,
        target: targetTitle,
        details: `Rejected request ${request.action} by ${reviewerName}. Reason: ${reason}`,
        status: 'Success',
        module: 'Admin Actions',
      });
    }

    if (!request || request.status !== 'pending') return;

    const updatedRequests = pendingRequests.map((r) =>
      r.id === requestId
        ? {
            ...r,
            status: 'rejected' as RequestStatus,
            reviewedBy: reviewerId,
            reviewedByName: reviewerName,
            reviewedAt: new Date().toISOString(),
            rejectionReason: reason,
          }
        : r
    );

    setPendingRequests(updatedRequests);
    notifyRequestDecision(request, 'rejected', reason);
  };

  const getPendingRequestsCount = () => {
    return pendingRequests.filter((r) => r.status === 'pending').length;
  };

  return (
    <DataContext.Provider
      value={{
        records,
        pendingRequests,
        submitRequest,
        approveRequest,
        rejectRequest,
        getPendingRequestsCount,
      }}
    >
      {children}
    </DataContext.Provider>
  );
}

export function useData() {
  const context = useContext(DataContext);
  if (context === undefined) {
    throw new Error('useData must be used within a DataProvider');
  }
  return context;
}
