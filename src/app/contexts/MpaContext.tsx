import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
import { mockMPAs, type MPA, type Ordinance, normalizeOrdinance } from "../data/mockData";
import { getApiErrorMessage } from "../api/errors.ts";
import { getMpa, listAllMpas, mapBackendMpa } from "../api/mpas.ts";
import {
  listNotifications,
  markAllNotificationsRead as markAllNotificationsReadRequest,
  markNotificationRead as markNotificationReadRequest,
  type Notification,
} from "../api/notifications.ts";
import { useAuth } from "./AuthContext";
import { logAuditEvent } from "../services/auditLogger";
import type { ImportedOrdinanceData } from "../lib/ordinanceImport";
import {
  clearOrdinanceProjection,
  syncOrdinanceForMpa,
  updateOrdinanceProjection,
  type OrdinanceProjectionOptions,
} from "../lib/ordinanceMpaSync";
import {
  loadOrdinanceRelationships,
  removeRelationshipsForOrdinances,
  saveOrdinanceRelationships,
} from "../lib/ordinanceRelationships";
import {
  ensureInitialBoundaryVersions,
  promotePendingBoundaryVersion,
  rejectPendingBoundaryVersion,
  verifyCurrentBoundaryVersion,
  withCurrentGeometryProjection,
} from "../lib/mpaBoundaryVersions";
import { analyzeBoundaryVerificationReadiness } from "../lib/boundaryVerification";
import {
  checkMpaDeletionFromStorage,
  checkOrdinanceDeletionDependencies,
  type DeletionCheckResult,
} from "../lib/deletionDependencyChecks";
import {
  canAdministerOrdinanceLifecycle,
  reactivateOrdinanceRecord,
  retireOrdinanceRecord,
} from "../lib/ordinanceLifecycle";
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

const MPA_STORE_KEY = "mpa_geometry_store";
const MPA_DRAFT_KEY = "mpa_draft_store";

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
  refreshFromStorage: () => void;
}

const MpaContext = createContext<MpaContextType | undefined>(undefined);

function blockLegacyApproval(message: string): boolean {
  toast.error(message);
  return false;
}

function loadStore(): MPA[] {
  const stored = localStorage.getItem(MPA_STORE_KEY);
  if (stored) {
    try {
      const parsed = JSON.parse(stored) as MPA[];
      return parsed.map((mpa) => mpa.spatialComponents?.length
        ? withCurrentGeometryProjection(mpa, mpa.spatialComponents)
        : mpa);
    } catch {
      return [...mockMPAs];
    }
  }
  return [...mockMPAs];
}

function loadPending(): MpaBoundaryRequest[] {
  return [];
}

function loadDrafts(): MPA[] {
  const stored = localStorage.getItem(MPA_DRAFT_KEY);
  if (stored) {
    try {
      return JSON.parse(stored) as MPA[];
    } catch {
      return [];
    }
  }
  return [];
}

function loadOrdinances(): Ordinance[] {
  const stored = localStorage.getItem('mpa_ordinances');
  if (stored) {
    try {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) {
        return parsed.map(normalizeOrdinance);
      }
    } catch {
      return [];
    }
  }
  return [];
}

function persistOrdinances(ordinances: Ordinance[]) {
  localStorage.setItem('mpa_ordinances', JSON.stringify(ordinances));
  window.dispatchEvent(new Event('ordinance-updated'));
}

function reviewedLegalContent(data?: ImportedOrdinanceData): Pick<Ordinance, "sections" | "prohibitedActivities" | "conditionalActivities" | "penalties"> {
  if (!data) return {};
  return {
    sections: data.sections.map((section) => ({ id: `section-${section.number}`, number: String(section.number), title: section.heading, content: section.text, section: section.section })),
    prohibitedActivities: data.prohibitedActivities.map((item, index) => ({ id: `prohibited-${index}`, text: item.description || item.name, section: item.section, icon: item.icon })),
    conditionalActivities: data.conditionalActivities.map((item, index) => ({ id: `conditional-${index}`, text: item.description || item.name, section: item.section })),
    penalties: data.penalties.map((item, index) => {
      let description = item.offense;
      if (item.amount !== undefined) description += `: ${item.currency || "PHP"} ${item.amount.toLocaleString()}`;
      if (item.additionalConsequences?.length) {
        const extra = item.additionalConsequences.join("; ");
        if (!description.includes(extra)) description += ` — ${extra}`;
      } else if (item.originalText && item.originalText.trim().length > description.length + 5) {
        const original = item.originalText.trim().replace(/\s+/g, " ");
        if (!description.toLowerCase().includes(original.toLowerCase())) description += ` — ${original}`;
      }
      return { id: `penalty-${index}`, text: description, section: item.section };
    }),
  };
}

export function MpaProvider({ children }: { children: React.ReactNode }) {
  const { user, isLoading: isAuthLoading } = useAuth();
  const notificationUserId = user?.mustChangePassword ? undefined : user?.id;
  const [allMpas, setAllMpas] = useState<MPA[]>([]);
  const [publicMpas, setPublicMpas] = useState<MPA[]>(loadStore);
  const [draftMpas, setDraftMpas] = useState<MPA[]>([]);
  const [isLoadingMpas, setIsLoadingMpas] = useState(false);
  const [mpaError, setMpaError] = useState<string | null>(null);
  const [mpaCount, setMpaCount] = useState(0);
  const mpaRequestSequence = useRef(0);
  const notificationRequestSequence = useRef(0);
  const [boundaryRequests, setBoundaryRequests] = useState<
    MpaBoundaryRequest[]
  >([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0);
  const [notificationLoading, setNotificationLoading] = useState(false);
  const [notificationError, setNotificationError] = useState<string | null>(null);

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
    const dto = await getMpa(id, signal);
    return mapBackendMpa(dto);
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
      const response = await listNotifications(signal);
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

  const refreshFromStorage = useCallback(() => {
    setPublicMpas(loadStore());
    setDraftMpas(loadDrafts());
    setBoundaryRequests(loadPending());
  }, []);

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
    refreshFromStorage();
  }, [refreshFromStorage]);

  useEffect(() => {
    if (isAuthLoading) return;
    if (!notificationUserId) {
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

  useEffect(() => {
    const refreshPublicMpas = () => setPublicMpas(loadStore());
    window.addEventListener("mpa-updated", refreshPublicMpas);
    window.addEventListener("storage", refreshPublicMpas);
    return () => {
      window.removeEventListener("mpa-updated", refreshPublicMpas);
      window.removeEventListener("storage", refreshPublicMpas);
    };
  }, []);

  const activeMpas = allMpas.filter((m) => m.status === "active" && !m.archived && !m.archivedAt);

  const persistStore = (mpas: MPA[]) => {
    localStorage.setItem(MPA_STORE_KEY, JSON.stringify(mpas));
    window.dispatchEvent(new Event("mpa-updated"));
  };

  const persistDrafts = (drafts: MPA[]) => {
    setDraftMpas(drafts);
    localStorage.setItem(MPA_DRAFT_KEY, JSON.stringify(drafts));
  };

  const persistPending = (requests: MpaBoundaryRequest[]) => {
    setBoundaryRequests(requests);
  };

  const getEditorMpas = (userId: string, isStaff: boolean): MPA[] => {
    const active = allMpas.filter((m) => m.status === "active");
    if (!isStaff) return allMpas;

    const staffDrafts = draftMpas;
    const staffPending = boundaryRequests
      .filter(
        (r) =>
          r.status === "pending" &&
          r.submittedBy === userId &&
          (r.action === "create" || r.action === "update"),
      )
      .map((r) => ({ ...r.mpa, status: "review" as const }));

    const merged = new Map<string, MPA>();
    active.forEach((m) => merged.set(m.id, m));
    staffDrafts.forEach((m) => merged.set(m.id, m));
    staffPending.forEach((m) => merged.set(m.id, m));
    return Array.from(merged.values());
  };

  const publishMpa = (mpa: MPA) => {
    const published: MPA = ensureInitialBoundaryVersions({ ...mpa, status: "active" });
    const exists = allMpas.some((m) => m.id === mpa.id);
    const synchronized = syncOrdinanceForMpa(published, loadOrdinances(), !exists);
    const next = exists
      ? allMpas.map((m) => (m.id === mpa.id ? synchronized.mpa : m))
      : [...allMpas, synchronized.mpa];
    persistStore(next);
    persistDrafts(draftMpas.filter((m) => m.id !== published.id));
    persistOrdinances(synchronized.ordinances);

    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: exists ? 'MPA Edited' : 'MPA Created',
      target: published.name,
      mpaId: published.id,
      mpaName: published.name,
      details: exists
        ? `Updated MPA ${published.name}`
        : `Created MPA ${published.name}`,
      status: 'Success',
      module: 'MPA System',
    });
  };

  const publishOrdinanceImport = (data: ImportedOrdinanceData) => {
    const ordinances = loadOrdinances();
    const existing = ordinances.find((ordinance) =>
      data.ordinanceNumber && ordinance.number === data.ordinanceNumber,
    );
    const published: Ordinance = normalizeOrdinance({
      id: existing?.id ?? `ord-import-${Date.now()}`,
      number: data.ordinanceNumber || existing?.number || "Unnumbered ordinance",
      title: data.title || existing?.title || "Imported ordinance",
      dateEnacted: data.dateAdopted || existing?.dateEnacted || new Date().toISOString(),
      location: data.location || existing?.location,
      isActive: true,
      isAmended: Boolean(data.amendmentRelationships?.length),
      isRepealed: false,
      isReplaced: false,
      mpaId: existing?.mpaId,
      summary: data.purpose || existing?.summary || "Published ordinance import",
      importedData: data,
      ...reviewedLegalContent(data),
    });
    const next = existing
      ? ordinances.map((ordinance) => (ordinance.id === existing.id ? published : ordinance))
      : [...ordinances, published];
    persistOrdinances(next);
    logAuditEvent({
      user: user?.email ?? "unknown",
      role: user?.role,
      action: existing ? "Ordinance Import Published" : "Ordinance Import Created",
      target: published.number || published.title,
      details: `${existing ? "Updated" : "Created"} authoritative ordinance import`,
      status: "Success",
      module: "Ordinance System",
    });
  };

  const updateMpaInStore = (mpa: MPA) => {
    const savedMpa = ensureInitialBoundaryVersions(mpa);
    persistStore(allMpas.map((m) => (m.id === savedMpa.id ? savedMpa : m)));
    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: 'Geometry Edited',
      target: savedMpa.name,
      mpaId: savedMpa.id,
      mpaName: savedMpa.name,
      details: `MPA geometry or metadata updated for ${savedMpa.name}`,
      status: 'Success',
      module: 'MPA System',
    });
  };

  const updateLinkedOrdinance = (ordinance: Ordinance, options: OrdinanceProjectionOptions = {}) => {
    const latestMpas = loadStore();
    const updatedMpas = updateOrdinanceProjection(latestMpas, loadOrdinances(), ordinance, options);
    if (updatedMpas.some((mpa, index) => mpa !== latestMpas[index])) {
      persistStore(updatedMpas);
      window.dispatchEvent(new Event("mpa-updated"));
    }
  };

  const deleteOrdinanceRecord = (ordinance: Ordinance, remainingOrdinances: Ordinance[]) => {
    if (!canAdministerOrdinanceLifecycle(user?.role)) {
      logAuditEvent({
        user: user?.email ?? 'unknown',
        role: user?.role,
        action: 'Ordinance Permanent Deletion Blocked',
        target: ordinance.number || ordinance.title,
        details: 'Only admins may permanently delete ordinance records.',
        status: 'Failed',
        module: 'Ordinance System',
      });
      return false;
    }

    const dependencyCheck = checkOrdinanceDeletionDependencies({
      ordinance,
      ordinances: loadOrdinances(),
      relationships: loadOrdinanceRelationships(),
      mpas: loadStore(),
    });

    if (!dependencyCheck.canDeletePermanently) {
      const reason = dependencyCheck.dependencies[0]?.label ?? "This ordinance is still referenced by other legal or spatial records.";
      logAuditEvent({
        user: user?.email ?? 'unknown',
        role: user?.role,
        action: 'Ordinance Permanent Deletion Blocked',
        target: ordinance.number || ordinance.title,
        details: `Permanent deletion blocked: ${reason}`,
        status: 'Failed',
        module: 'Ordinance System',
      });
      return false;
    }

    const latestMpas = loadStore();
    let nextMpas = latestMpas;
    if (ordinance.mpaId) {
      const linkedMpa = latestMpas.find((mpa) => mpa.id === ordinance.mpaId);
      if (linkedMpa) {
        const updatedMpa = clearOrdinanceProjection(linkedMpa, ordinance, loadOrdinances());
        if (updatedMpa !== linkedMpa) {
          nextMpas = latestMpas.map((mpa) => mpa.id === updatedMpa.id ? updatedMpa : mpa);
        }
      }
    }

    const previousMpas = localStorage.getItem(MPA_STORE_KEY);
    const previousOrdinances = localStorage.getItem("mpa_ordinances");
    try {
      if (nextMpas !== latestMpas) {
        localStorage.setItem(MPA_STORE_KEY, JSON.stringify(nextMpas));
      }
      localStorage.setItem("mpa_ordinances", JSON.stringify(remainingOrdinances));
    } catch (error) {
      try {
        if (previousMpas === null) localStorage.removeItem(MPA_STORE_KEY);
        else localStorage.setItem(MPA_STORE_KEY, previousMpas);
        if (previousOrdinances === null) localStorage.removeItem("mpa_ordinances");
        else localStorage.setItem("mpa_ordinances", previousOrdinances);
      } catch (rollbackError) {
        console.error("Unable to roll back a failed ordinance deletion.", rollbackError);
      }
      throw error;
    }

    if (nextMpas !== latestMpas) {
      window.dispatchEvent(new Event("mpa-updated"));
    }
    window.dispatchEvent(new Event("ordinance-updated"));
    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: 'Ordinance Permanently Deleted',
      target: ordinance.number || ordinance.title,
      details: `Permanent deletion of ${ordinance.number || ordinance.title} completed.`,
      status: 'Success',
      module: 'Ordinance System',
    });
    return true;
  };

  const retireOrdinance = (ordinanceId: string, reason = "Retired") => {
    if (!canAdministerOrdinanceLifecycle(user?.role)) {
      logAuditEvent({
        user: user?.email ?? "unknown",
        role: user?.role,
        action: "Ordinance Retirement Blocked",
        target: ordinanceId,
        details: "Only administrators may retire ordinances directly. Staff must submit a retirement request.",
        status: "Failed",
        module: "Ordinance System",
      });
      return false;
    }
    const ordinances = loadOrdinances();
    const target = ordinances.find((item) => item.id === ordinanceId);
    if (!target || target.isRetired) return false;

    const next = ordinances.map((item) => item.id === ordinanceId ? retireOrdinanceRecord(item, reason) : item);
    persistOrdinances(next);
    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: 'Ordinance Retired',
      target: target.number || target.title,
      details: `Retired ordinance ${target.number || target.title}. Reason: ${reason}`,
      status: 'Success',
      module: 'Ordinance System',
    });
    return true;
  };

  const reactivateOrdinance = (ordinanceId: string) => {
    if (user?.role !== "admin") {
      logAuditEvent({
        user: user?.email ?? "unknown",
        role: user?.role,
        action: "Ordinance Reactivation Blocked",
        target: ordinanceId,
        details: "Only administrators may reactivate ordinances.",
        status: "Failed",
        module: "Ordinance System",
      });
      return false;
    }
    const ordinances = loadOrdinances();
    const target = ordinances.find((item) => item.id === ordinanceId);
    if (!target || !target.isRetired) return false;

    const next = ordinances.map((item) => item.id === ordinanceId
      ? reactivateOrdinanceRecord(item)
      : item,
    );
    persistOrdinances(next);
    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: 'Ordinance Reactivated',
      target: target.number || target.title,
      details: `Reactivated ordinance ${target.number || target.title}.`,
      status: 'Success',
      module: 'Ordinance System',
    });
    return true;
  };

  const archiveMpa = (_mpaId: string, _reason = "Archived") => {
    toast.error("Local MPA archive is disabled. Submit an archive request to the backend approval workflow.");
    return false;
  };

  const reactivateMpa = (_mpaId: string) => {
    toast.error("Local MPA reactivation is disabled. Submit a reactivation request to the backend approval workflow.");
    return false;
  };

  const removeMpaFromStore = (mpaId: string) => {
    return executeMPADeletion(mpaId);
  };

  const getMpaDeletionCheck = (mpaId: string): DeletionCheckResult => {
    return checkMpaDeletionFromStorage(mpaId, {
      mpas: loadStore(),
      ordinances: loadOrdinances(),
      relationships: loadOrdinanceRelationships(),
      boundaryRequests: [],
    }, (key) => localStorage.getItem(key));
  };

  const executeMPADeletion = (_mpaId: string) => {
    toast.error("Local MPA deletion is disabled because this operation is not supported by the backend workflow.");
    return false;
  };

  const submitBoundaryRequest = (
    action: MpaRequestAction,
    mpa: MPA,
    previousMpa?: MPA,
    boundaryRevision?: MpaBoundaryRequest["boundaryRevision"],
  ) => {
    if (!user) return;
    if (!blockLegacyApproval("Local boundary approval submission is disabled. The backend requires a persisted boundary-version ID.")) return;

    const previewMpa: MPA = {
      ...mpa,
      status: mpa.status === "active" ? "review" : mpa.status,
    };

    const newRequest: MpaBoundaryRequest = {
      id: `mpa-req-${Date.now()}`,
      action,
      mpa: previewMpa,
      previousMpa,
      status: "pending",
      submittedBy: user.id,
      submittedByName: user.name,
      submittedAt: new Date().toISOString(),
      boundaryRevision,
    };

    persistPending([...boundaryRequests, newRequest]);

    if (boundaryRevision) {
      logAuditEvent({
        user: user.email,
        role: user.role,
        action: "MPA Boundary Verification Submitted",
        target: previewMpa.name,
        mpaId: previewMpa.id,
        mpaName: previewMpa.name,
        details: `Component ${boundaryRevision.componentId}, boundary version ${boundaryRevision.versionId} submitted for Admin review.`,
        status: "Success",
        module: "MPA System",
      });
    }

    if (action === "create" || action === "update") {
      const draft = { ...previewMpa, status: "review" as const };
      const exists = draftMpas.some((m) => m.id === draft.id);
      persistDrafts(
        exists
          ? draftMpas.map((m) => (m.id === draft.id ? draft : m))
          : [...draftMpas, draft],
      );
    }

    const actionName =
      action === 'create'
        ? 'MPA Creation Request Submitted'
        : action === 'update'
        ? 'MPA Update Request Submitted'
        : 'MPA Deletion Request Submitted';

    logAuditEvent({
      user: user.email,
      role: user.role,
      action: actionName,
      target: previewMpa.name,
      mpaId: previewMpa.id,
      mpaName: previewMpa.name,
      details: `${action} boundary request submitted for ${previewMpa.name}`,
      status: 'Success',
      module: 'MPA System',
    });
  };

  const saveStaffDraft = (mpa: MPA) => {
    const draft: MPA = {
      ...mpa,
      status: mpa.status === "active" ? "pending" : mpa.status,
    };
    const exists = draftMpas.some((m) => m.id === mpa.id);
    persistDrafts(
      exists
        ? draftMpas.map((m) => (m.id === mpa.id ? draft : m))
        : [...draftMpas, draft],
    );

    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: exists ? 'MPA Draft Updated' : 'MPA Draft Created',
      target: draft.name,
      details: `${exists ? 'Updated' : 'Created'} draft for ${draft.name}`,
      status: 'Success',
      module: 'MPA System',
    });
  };

  const approveBoundaryRequest = (
    requestId: string,
    reviewerId: string,
    reviewerName: string,
    verificationNote?: string,
  ) => {
    if (user?.role !== "admin" || user.id !== reviewerId) {
      logAuditEvent({
        user: user?.email ?? "unknown",
        role: user?.role,
        action: "MPA Boundary Approval Blocked",
        target: requestId,
        details: "Only an Admin may approve or verify an MPA boundary request.",
        status: "Failed",
        module: "MPA System",
      });
      return false;
    }
    const request = boundaryRequests.find((r) => r.id === requestId);
    if (!request || request.status !== "pending") {
      logAuditEvent({
        user: user?.email ?? 'unknown',
        role: user?.role,
        action: 'MPA Request Approval Failed',
        target: requestId,
        details: `Attempted to approve a missing or already processed MPA request ${requestId}`,
        status: 'Failed',
        module: 'MPA System',
      });
      return false;
    }
    if (!blockLegacyApproval("Local boundary approval decisions are disabled. Decisions must be recorded by the backend.")) return false;
    // The local decision mutation below is intentionally unreachable.

    const latestMpas = loadStore();
    let nextMpas = [...latestMpas];

    if (!request.mpa?.id) {
      rejectBoundaryRequest(requestId, reviewerId, reviewerName, 'The request does not contain a valid MPA ID.');
      return false;
    }

    const targetExists = nextMpas.some((m) => m.id === request.mpa.id);
    if (request.action === "update" && !targetExists) {
      rejectBoundaryRequest(requestId, reviewerId, reviewerName, 'This MPA no longer exists or could not be found. The request cannot be approved.');
      return false;
    }
    if (request.action === "delete" && !targetExists) {
      rejectBoundaryRequest(requestId, reviewerId, reviewerName, 'This MPA no longer exists or could not be found. The delete request cannot be approved.');
      return false;
    }
    if (request.action === "create" && targetExists) {
      rejectBoundaryRequest(requestId, reviewerId, reviewerName, 'This MPA ID already exists. The create request cannot be approved as a duplicate.');
      return false;
    }

    if (request.boundaryRevision) {
      const { componentId, versionId, previousCurrentVersionId } = request.boundaryRevision;
      const requestedComponent = request.mpa.spatialComponents?.find((component) => component.id === componentId);
      const pendingVersion = requestedComponent?.boundaryVersions?.find((version) =>
        version.id === versionId && version.status === "pending",
      );
      const latestMpa = nextMpas.find((mpa) => mpa.id === request.mpa.id);
      const latestComponent = latestMpa?.spatialComponents?.find((component) => component.id === componentId);
      const latestCurrentVersion = latestComponent?.boundaryVersions?.find((version) => version.status === "current");
      const requestedCurrentVersion = requestedComponent?.boundaryVersions?.find((version) =>
        version.id === previousCurrentVersionId && version.status === "current",
      );
      const legacyCurrentStillMatches = Boolean(
        latestComponent
        && !latestComponent.boundaryVersions?.length
        && requestedComponent
        && (requestedCurrentVersion
          ? JSON.stringify(latestComponent.geometry) === JSON.stringify(requestedCurrentVersion.geometry)
            && JSON.stringify(latestComponent.coordinateSource) === JSON.stringify(requestedCurrentVersion.coordinateSource)
          : !previousCurrentVersionId
            && JSON.stringify(latestComponent.geometry) === JSON.stringify(requestedComponent.geometry)
            && JSON.stringify(latestComponent.coordinateSource) === JSON.stringify(requestedComponent.coordinateSource)),
      );
      if (!pendingVersion || !latestMpa || !latestComponent
        || (latestCurrentVersion?.id !== previousCurrentVersionId && !legacyCurrentStillMatches)) {
        rejectBoundaryRequest(requestId, reviewerId, reviewerName, "The component or its current boundary version changed after submission. Submit a new revision against the latest version.");
        return false;
      }
      const existingVersions = latestComponent.boundaryVersions?.length
        ? latestComponent.boundaryVersions
        : legacyCurrentStillMatches && requestedCurrentVersion ? [requestedCurrentVersion] : [];
      const revisionMpa: MPA = {
        ...latestMpa,
        spatialComponents: latestMpa.spatialComponents?.map((component) => component.id !== componentId
          ? component
          : {
            ...component,
            boundaryVersions: [
              ...existingVersions,
              pendingVersion,
            ],
          }),
      };
      const readiness = analyzeBoundaryVerificationReadiness(
        revisionMpa,
        componentId,
        versionId,
        loadOrdinances(),
      );
      if (!readiness.eligible) {
        logAuditEvent({
          user: user?.email ?? "unknown",
          role: user?.role,
          action: "MPA Boundary Verification Blocked",
          target: request.mpa.name,
          mpaId: request.mpa.id,
          mpaName: request.mpa.name,
          details: `Component ${componentId}, boundary version ${versionId}: ${readiness.blockingReasons.join(" ")}`,
          status: "Failed",
          module: "MPA System",
        });
        return false;
      }
      const reviewedAt = new Date().toISOString();
      const published = promotePendingBoundaryVersion(revisionMpa, componentId, versionId, {
        reviewerId,
        reviewerName,
        note: verificationNote,
        reviewedAt,
      });
      const updatedDrafts = loadDrafts().filter((draft) => draft.id !== published.id);
      const previousStore = localStorage.getItem(MPA_STORE_KEY);
      const previousDrafts = localStorage.getItem(MPA_DRAFT_KEY);
      try {
        localStorage.setItem(MPA_STORE_KEY, JSON.stringify(nextMpas.map((mpa) =>
          mpa.id === published.id ? published : mpa,
        )));
        localStorage.setItem(MPA_DRAFT_KEY, JSON.stringify(updatedDrafts));
      } catch (error) {
        try {
          if (previousStore === null) localStorage.removeItem(MPA_STORE_KEY);
          else localStorage.setItem(MPA_STORE_KEY, previousStore);
          if (previousDrafts === null) localStorage.removeItem(MPA_DRAFT_KEY);
          else localStorage.setItem(MPA_DRAFT_KEY, previousDrafts);
        } catch (rollbackError) {
          console.error("Unable to roll back a failed boundary-version approval.", rollbackError);
        }
        throw error;
      }

      setDraftMpas(updatedDrafts);
      window.dispatchEvent(new Event("mpa-updated"));
      logAuditEvent({
        user: user?.email ?? "unknown",
        role: user?.role,
        action: "MPA Boundary Revision Approved",
        target: request.mpa.name,
        mpaId: request.mpa.id,
        mpaName: request.mpa.name,
        details: `Boundary version ${versionId} for component ${componentId} approved and verified by ${reviewerName}${verificationNote?.trim() ? `. Note: ${verificationNote.trim()}` : ""}`,
        status: "Success",
        module: "MPA System",
      });
      return true;
    }

    if (request.action === "create" || request.action === "update") {
      const published: MPA = ensureInitialBoundaryVersions({ ...request.mpa, status: "active" });
      const exists = nextMpas.some((m) => m.id === published.id);
      const synchronized = syncOrdinanceForMpa(published, loadOrdinances(), request.action === "create");
      nextMpas = exists
        ? nextMpas.map((m) => (m.id === published.id ? synchronized.mpa : m))
        : [...nextMpas, synchronized.mpa];
      persistDrafts(draftMpas.filter((m) => m.id !== published.id));
      persistOrdinances(synchronized.ordinances);
    } else if (request.action === "delete") {
      // Use shared deletion routine so ordinances are also removed
      executeMPADeletion(request.mpa.id);
      persistDrafts(draftMpas.filter((m) => m.id !== request.mpa.id));
      // we've already persisted store inside executeMPADeletion
      nextMpas = allMpas.filter((m) => m.id !== request.mpa.id);
    }

    // Only persist store here for non-delete flows (create/update already persisted above)
    if (request.action !== "delete") {
      persistStore(nextMpas);
    }

    const updatedRequests = boundaryRequests.map((r) =>
      r.id === requestId
        ? {
            ...r,
            mpa: request.boundaryRevision
              ? rejectPendingBoundaryVersion(
                request.mpa,
                request.boundaryRevision.componentId,
                request.boundaryRevision.versionId,
              )
              : r.mpa,
            status: "approved" as MpaRequestStatus,
            reviewedBy: reviewerId,
            reviewedByName: reviewerName,
            reviewedAt: new Date().toISOString(),
          }
        : r,
    );
    persistPending(updatedRequests);

    const approvedAction =
      request.action === 'create'
        ? 'MPA Creation Request Approved'
        : request.action === 'update'
        ? 'MPA Update Request Approved'
        : 'MPA Deletion Request Approved';

    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: approvedAction,
      target: request.mpa.name,
      mpaId: request.mpa.id,
      mpaName: request.mpa.name,
      details: `${request.action} request approved by ${reviewerName}`,
      status: 'Success',
      module: 'MPA System',
    });

    return true;
  };

  const verifyBoundaryVersion = (
    mpaId: string,
    componentId: string,
    versionId: string,
    reviewerId: string,
    reviewerName: string,
    verificationNote?: string,
  ) => {
    if (user?.role !== "admin" || user.id !== reviewerId) {
      logAuditEvent({
        user: user?.email ?? "unknown",
        role: user?.role,
        action: "MPA Boundary Verification Blocked",
        target: mpaId,
        details: "Only an Admin may verify a boundary version.",
        status: "Failed",
        module: "MPA System",
      });
      return false;
    }
    if (!blockLegacyApproval("Local boundary verification is disabled. Decisions must be recorded by the backend.")) return false;
    // The local verification mutation below is intentionally unreachable.
    const latestMpas = loadStore();
    const mpa = latestMpas.find((item) => item.id === mpaId);
    if (!mpa) return false;
    const readiness = analyzeBoundaryVerificationReadiness(mpa, componentId, versionId, loadOrdinances());
    if (!readiness.eligible || readiness.version?.status !== "current") {
      logAuditEvent({
        user: user.email,
        role: user.role,
        action: "MPA Boundary Verification Blocked",
        target: mpa.name,
        mpaId,
        mpaName: mpa.name,
        details: `Component ${componentId}, boundary version ${versionId} is not eligible for verification. ${readiness.blockingReasons.join(" ")}`,
        status: "Failed",
        module: "MPA System",
      });
      return false;
    }
    const verifiedMpa = verifyCurrentBoundaryVersion(mpa, componentId, versionId, {
      reviewerId,
      reviewerName,
      note: verificationNote,
    });
    const nextMpas = latestMpas.map((item) => item.id === mpaId ? verifiedMpa : item);
    persistStore(nextMpas);
    window.dispatchEvent(new Event("mpa-updated"));
    logAuditEvent({
      user: user.email,
      role: user.role,
      action: "MPA Boundary Verified",
      target: mpa.name,
      mpaId,
      mpaName: mpa.name,
      details: `Component ${componentId}, boundary version ${versionId} verified by ${reviewerName}${verificationNote?.trim() ? `. Note: ${verificationNote.trim()}` : ""}`,
      status: "Success",
      module: "MPA System",
    });
    return true;
  };

  const rejectBoundaryRequest = (
    requestId: string,
    reviewerId: string,
    reviewerName: string,
    reason: string,
  ) => {
    if (user?.role !== "admin" || user.id !== reviewerId) {
      logAuditEvent({
        user: user?.email ?? "unknown",
        role: user?.role,
        action: "MPA Boundary Rejection Blocked",
        target: requestId,
        details: "Only the signed-in Admin may reject an MPA boundary request.",
        status: "Failed",
        module: "MPA System",
      });
      return;
    }
    const request = boundaryRequests.find((r) => r.id === requestId);
    if (!request || request.status !== "pending") {
      logAuditEvent({
        user: user?.email ?? 'unknown',
        role: user?.role,
        action: 'MPA Request Rejection Failed',
        target: requestId,
        details: `Attempted to reject a missing or already processed MPA request ${requestId}`,
        status: 'Failed',
        module: 'MPA System',
      });
      return;
    }
    if (!blockLegacyApproval("Local boundary rejection decisions are disabled. Decisions must be recorded by the backend.")) return;
    // The local rejection mutation below is intentionally unreachable.

    if (request.action === "create") {
      persistDrafts(draftMpas.filter((m) => m.id !== request.mpa.id));
    } else if (request.action === "update" && request.previousMpa) {
      const rejectedDrafts = draftMpas.map((m) =>
        m.id === request.mpa.id ? { ...request.previousMpa!, status: request.previousMpa!.status } : m,
      );
      persistDrafts(rejectedDrafts);
    }

    const reviewedAt = new Date().toISOString();
    const rejectedRequestMpa = request.boundaryRevision
      ? rejectPendingBoundaryVersion(
        request.mpa,
        request.boundaryRevision.componentId,
        request.boundaryRevision.versionId,
        { reviewerId, reviewerName, note: reason, reviewedAt },
      )
      : request.mpa;
    if (request.boundaryRevision) {
      const { componentId, versionId } = request.boundaryRevision;
      const requestedComponent = request.mpa.spatialComponents?.find((component) => component.id === componentId);
      const requestedCurrentVersion = requestedComponent?.boundaryVersions?.find((version) =>
        version.id === request.boundaryRevision?.previousCurrentVersionId && version.status === "current",
      );
      const rejectedVersion = rejectedRequestMpa.spatialComponents
        ?.find((component) => component.id === componentId)
        ?.boundaryVersions?.find((version) => version.id === versionId);
      if (rejectedVersion) {
        const latestMpas = loadStore();
        const nextMpas = latestMpas.map((mpa) => mpa.id !== request.mpa.id
          ? mpa
          : withCurrentGeometryProjection(mpa, (mpa.spatialComponents || []).map((component) => {
            if (component.id !== componentId) return component;
            let versions = component.boundaryVersions || [];
            if (
              versions.length === 0
              && requestedCurrentVersion
              && JSON.stringify(component.geometry) === JSON.stringify(requestedCurrentVersion.geometry)
              && JSON.stringify(component.coordinateSource) === JSON.stringify(requestedCurrentVersion.coordinateSource)
            ) {
              versions = [requestedCurrentVersion];
            }
            const preservedVersions = versions.some((version) => version.id === versionId)
              ? versions.map((version) => version.id === versionId ? rejectedVersion : version)
              : [...versions, rejectedVersion];
            return { ...component, boundaryVersions: preservedVersions };
          })));
        persistStore(nextMpas);
        window.dispatchEvent(new Event("mpa-updated"));
        logAuditEvent({
          user: user?.email ?? "unknown",
          role: user?.role,
          action: "MPA Boundary Verification Rejected",
          target: request.mpa.name,
          mpaId: request.mpa.id,
          mpaName: request.mpa.name,
          details: `Component ${componentId}, boundary version ${versionId} rejected by ${reviewerName}. Reason: ${reason}`,
          status: "Success",
          module: "MPA System",
        });
      }
    }

    const updatedRequests = boundaryRequests.map((r) =>
      r.id === requestId
        ? {
            ...r,
            mpa: rejectedRequestMpa,
            status: "rejected" as MpaRequestStatus,
            reviewedBy: reviewerId,
            reviewedByName: reviewerName,
            reviewedAt,
            rejectionReason: reason,
          }
        : r,
    );
    persistPending(updatedRequests);

    const rejectedAction =
      request.action === 'create'
        ? 'MPA Creation Request Rejected'
        : request.action === 'update'
        ? 'MPA Update Request Rejected'
        : 'MPA Deletion Request Rejected';

    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: rejectedAction,
      target: request.mpa.name,
      mpaId: request.mpa.id,
      mpaName: request.mpa.name,
      details: `${request.action} request rejected by ${reviewerName}. Reason: ${reason}`,
      status: 'Success',
      module: 'MPA System',
    });

  };

  const getPendingMpaRequestsCount = () =>
    boundaryRequests.filter((r) => r.status === "pending").length;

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
    <MpaContext.Provider
      value={{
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
        publishMpa,
        publishOrdinanceImport,
        updateMpaInStore,
        updateLinkedOrdinance,
        deleteOrdinanceRecord,
        retireOrdinance,
        reactivateOrdinance,
        archiveMpa,
        reactivateMpa,
        removeMpaFromStore,
        submitBoundaryRequest,
        approveBoundaryRequest,
        verifyBoundaryVersion,
        rejectBoundaryRequest,
        getPendingMpaRequestsCount,
        markNotificationRead,
        markNotificationsRead,
        saveStaffDraft,
        executeMPADeletion,
        getMpaDeletionCheck,
        refreshFromStorage,
      }}
    >
      {children}
    </MpaContext.Provider>
  );
}

export function useMpa() {
  const context = useContext(MpaContext);
  if (context === undefined) {
    throw new Error("useMpa must be used within a MpaProvider");
  }
  return context;
}
