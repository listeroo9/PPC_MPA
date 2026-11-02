import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { getApiErrorMessage } from "../api/errors.ts";
import { getMpa, listAllMpas, mapBackendMpa } from "../api/mpas.ts";
import {
  listNotifications,
  markAllNotificationsRead as markAllNotificationsReadRequest,
  markNotificationRead as markNotificationReadRequest,
  type Notification,
} from "../api/notifications.ts";
import type { MPA, Ordinance } from "../data/mockData";
import type { ImportedOrdinanceData } from "../lib/ordinanceImport";
import type { OrdinanceProjectionOptions } from "../lib/ordinanceMpaSync";
import type { DeletionCheckResult } from "../lib/deletionDependencyChecks";
import { useAuth } from "./AuthContext";
import { toast } from "sonner";

export type MpaRequestAction = "create" | "update" | "delete";
export type MpaRequestStatus = "pending" | "approved" | "rejected";

export interface MpaBoundaryRequest {
  id: string;
  action: MpaRequestAction;
  mpa: MPA;
  previousMpa?: MPA;
  status: MpaRequestStatus;
  submittedBy: string;
  submittedByName: string;
  submittedAt: string;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  rejectionReason?: string;
  boundaryRevision?: {
    componentId: string;
    versionId: string;
    previousCurrentVersionId?: string;
  };
}

interface MpaContextType {
  allMpas: MPA[];
  publicMpas: MPA[];
  draftMpas: MPA[];
  activeMpas: MPA[];
  isLoadingMpas: boolean;
  mpaError: string | null;
  mpaCount: number;
  mpaWritesEnabled: boolean;
  boundaryRequests: MpaBoundaryRequest[];
  notifications: Notification[];
  unreadNotificationCount: number;
  notificationLoading: boolean;
  notificationError: string | null;
  refreshNotifications: (signal?: AbortSignal) => Promise<boolean>;
  refreshMpas: (signal?: AbortSignal) => Promise<boolean>;
  getMpaById: (id: string, signal?: AbortSignal) => Promise<MPA>;
  searchMpas: (query: string, signal?: AbortSignal) => Promise<MPA[]>;
  getEditorMpas: (userId: string, isStaff: boolean) => MPA[];
  publishMpa: (mpa: MPA) => void;
  publishOrdinanceImport: (data: ImportedOrdinanceData) => void;
  updateMpaInStore: (mpa: MPA) => void;
  updateLinkedOrdinance: (ordinance: Ordinance, options?: OrdinanceProjectionOptions) => void;
  deleteOrdinanceRecord: (ordinance: Ordinance, remainingOrdinances: Ordinance[]) => boolean;
  retireOrdinance: (ordinanceId: string, reason?: string) => boolean;
  reactivateOrdinance: (ordinanceId: string) => boolean;
  archiveMpa: (mpaId: string, reason?: string) => boolean;
  reactivateMpa: (mpaId: string) => boolean;
  removeMpaFromStore: (mpaId: string) => boolean;
  submitBoundaryRequest: (
    action: MpaRequestAction,
    mpa: MPA,
    previousMpa?: MPA,
    boundaryRevision?: MpaBoundaryRequest["boundaryRevision"],
  ) => void;
  approveBoundaryRequest: (
    requestId: string,
    reviewerId: string,
    reviewerName: string,
    verificationNote?: string,
  ) => boolean;
  verifyBoundaryVersion: (
    mpaId: string,
    componentId: string,
    versionId: string,
    reviewerId: string,
    reviewerName: string,
    verificationNote?: string,
  ) => boolean;
  rejectBoundaryRequest: (
    requestId: string,
    reviewerId: string,
    reviewerName: string,
    reason: string,
  ) => void;
  getPendingMpaRequestsCount: () => number;
  markNotificationRead: (notificationId: string) => Promise<boolean>;
  markNotificationsRead: () => Promise<boolean>;
  saveStaffDraft: (mpa: MPA) => void;
  executeMPADeletion: (mpaId: string) => boolean;
  getMpaDeletionCheck: (mpaId: string) => DeletionCheckResult;
}

const MpaContext = createContext<MpaContextType | undefined>(undefined);

function unsupportedMutation(): false {
  toast.error("This operation is unavailable until a supported backend workflow is provided.");
  return false;
}

export function MpaProvider({ children }: { children: React.ReactNode }) {
  const { user, isLoading: isAuthLoading } = useAuth();
  const notificationUserId = user?.mustChangePassword ? undefined : user?.id;
  const [allMpas, setAllMpas] = useState<MPA[]>([]);
  const [isLoadingMpas, setIsLoadingMpas] = useState(false);
  const [mpaError, setMpaError] = useState<string | null>(null);
  const [mpaCount, setMpaCount] = useState(0);
  const [boundaryRequests] = useState<MpaBoundaryRequest[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0);
  const [notificationLoading, setNotificationLoading] = useState(false);
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const mpaRequestSequence = useRef(0);
  const notificationRequestSequence = useRef(0);

  const refreshMpas = useCallback(async (signal?: AbortSignal) => {
    const requestSequence = ++mpaRequestSequence.current;
    if (!user || user.mustChangePassword) {
      setAllMpas([]);
      setMpaCount(0);
      setMpaError(null);
      setIsLoadingMpas(false);
      return false;
    }

    setAllMpas([]);
    setMpaCount(0);
    setIsLoadingMpas(true);
    setMpaError(null);
    try {
      const response = await listAllMpas({ signal });
      if (signal?.aborted || requestSequence !== mpaRequestSequence.current) return false;
      setAllMpas(response.results.map(mapBackendMpa));
      setMpaCount(response.count);
      return true;
    } catch (error) {
      if (signal?.aborted || requestSequence !== mpaRequestSequence.current) return false;
      setAllMpas([]);
      setMpaCount(0);
      setMpaError(getApiErrorMessage(error));
      return false;
    } finally {
      if (!signal?.aborted && requestSequence === mpaRequestSequence.current) setIsLoadingMpas(false);
    }
  }, [user]);

  const getMpaById = useCallback(async (id: string, signal?: AbortSignal): Promise<MPA> => {
    return mapBackendMpa(await getMpa(id, signal));
  }, []);

  const searchMpas = useCallback(async (query: string, signal?: AbortSignal): Promise<MPA[]> => {
    const response = await listAllMpas({
      search: query.trim(),
      status: "active",
      lifecycle_status: "active",
      signal,
    });
    return response.results.map(mapBackendMpa);
  }, []);

  const refreshNotifications = useCallback(async (signal?: AbortSignal) => {
    const requestSequence = ++notificationRequestSequence.current;
    if (!notificationUserId) {
      setNotifications([]);
      setUnreadNotificationCount(0);
      setNotificationError(null);
      setNotificationLoading(false);
      return false;
    }
    setNotificationLoading(true);
    setNotificationError(null);
    try {
      const response = await listNotifications({ page: 1, pageSize: 25, signal });
      if (signal?.aborted || requestSequence !== notificationRequestSequence.current) return false;
      setNotifications(response.notifications);
      setUnreadNotificationCount(response.unreadCount);
      return true;
    } catch (error) {
      if (signal?.aborted || requestSequence !== notificationRequestSequence.current) return false;
      setNotificationError(getApiErrorMessage(error));
      return false;
    } finally {
      if (!signal?.aborted && requestSequence === notificationRequestSequence.current) {
        setNotificationLoading(false);
      }
    }
  }, [notificationUserId]);

  useEffect(() => {
    if (isAuthLoading) return;
    if (!user || user.mustChangePassword) {
      setAllMpas([]);
      setMpaCount(0);
      setMpaError(null);
      setIsLoadingMpas(false);
      return;
    }
    const controller = new AbortController();
    void refreshMpas(controller.signal);
    return () => controller.abort();
  }, [isAuthLoading, refreshMpas, user]);

  useEffect(() => {
    if (isAuthLoading || !notificationUserId) {
      setNotifications([]);
      setUnreadNotificationCount(0);
      setNotificationError(null);
      setNotificationLoading(false);
      return;
    }
    setNotifications([]);
    setUnreadNotificationCount(0);
    setNotificationError(null);
    const controller = new AbortController();
    const refreshWhenActive = () => {
      if (document.visibilityState === "visible") void refreshNotifications();
    };
    void refreshNotifications(controller.signal);
    const intervalId = window.setInterval(refreshWhenActive, 30_000);
    window.addEventListener("focus", refreshWhenActive);
    document.addEventListener("visibilitychange", refreshWhenActive);
    return () => {
      controller.abort();
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshWhenActive);
      document.removeEventListener("visibilitychange", refreshWhenActive);
    };
  }, [isAuthLoading, notificationUserId, refreshNotifications]);

  const publicMpas = allMpas.filter((mpa) => mpa.status === "active" && !mpa.archived && !mpa.archivedAt);
  const activeMpas = publicMpas;
  const draftMpas: MPA[] = [];

  const getEditorMpas = (_userId: string, _isStaff: boolean) => activeMpas;
  const getMpaDeletionCheck = (_mpaId: string): DeletionCheckResult => ({
    canDeletePermanently: false,
    dependencies: [{
      type: "backend-workflow",
      label: "Deletion dependencies must be checked by a supported backend workflow.",
      blocking: true,
    }],
  });
  const markNotificationRead = async (notificationId: string) => {
    try {
      await markNotificationReadRequest(notificationId);
      return await refreshNotifications();
    } catch (error) {
      setNotificationError(getApiErrorMessage(error));
      return false;
    }
  };
  const markNotificationsRead = async () => {
    try {
      await markAllNotificationsReadRequest();
      return await refreshNotifications();
    } catch (error) {
      setNotificationError(getApiErrorMessage(error));
      return false;
    }
  };

  return (
    <MpaContext.Provider value={{
      allMpas,
      publicMpas,
      draftMpas,
      activeMpas,
      isLoadingMpas,
      mpaError,
      mpaCount,
      mpaWritesEnabled: false,
      boundaryRequests,
      notifications,
      unreadNotificationCount,
      notificationLoading,
      notificationError,
      refreshNotifications,
      refreshMpas,
      getMpaById,
      searchMpas,
      getEditorMpas,
      publishMpa: () => { unsupportedMutation(); },
      publishOrdinanceImport: () => { unsupportedMutation(); },
      updateMpaInStore: () => { unsupportedMutation(); },
      updateLinkedOrdinance: () => { unsupportedMutation(); },
      deleteOrdinanceRecord: () => unsupportedMutation(),
      retireOrdinance: () => unsupportedMutation(),
      reactivateOrdinance: () => unsupportedMutation(),
      archiveMpa: () => unsupportedMutation(),
      reactivateMpa: () => unsupportedMutation(),
      removeMpaFromStore: () => unsupportedMutation(),
      submitBoundaryRequest: () => { unsupportedMutation(); },
      approveBoundaryRequest: () => unsupportedMutation(),
      verifyBoundaryVersion: () => unsupportedMutation(),
      rejectBoundaryRequest: () => { unsupportedMutation(); },
      getPendingMpaRequestsCount: () => 0,
      markNotificationRead,
      markNotificationsRead,
      saveStaffDraft: () => { unsupportedMutation(); },
      executeMPADeletion: () => unsupportedMutation(),
      getMpaDeletionCheck,
    }}>
      {children}
    </MpaContext.Provider>
  );
}

export function useMpa() {
  const context = useContext(MpaContext);
  if (!context) throw new Error("useMpa must be used within a MpaProvider");
  return context;
}
