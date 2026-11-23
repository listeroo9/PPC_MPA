import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, getApiErrorMessage } from "../api/errors.ts";
import {
  getBoundaryVersion as fetchBoundaryVersion,
  getComponent as fetchComponent,
  getCurrentBoundary,
  listBoundaryVersions,
  listMpaComponents,
  mapBoundaryDetail,
  mapSpatialComponent,
  type BoundaryDetailDto,
  type BoundaryHistoryDto,
  type SpatialComponentDetailDto,
} from "../api/spatial.ts";
import type { MPA, MpaBoundaryVersion, MpaSpatialComponent } from "../data/mockData.ts";
import { projectMpaWithSpatialData, selectAdminDisplayBoundaryVersion } from "../lib/operationalSpatial.ts";
import { useAuth } from "./AuthContext";
import { useMpa } from "./MpaContext";

type KeyedState<T> = Record<string, T>;

interface SpatialContextValue {
  spatialMpas: MPA[];
  adminSpatialMpas: MPA[];
  componentsByMpaId: KeyedState<MpaSpatialComponent[]>;
  componentLoading: KeyedState<boolean>;
  componentErrors: KeyedState<string>;
  currentBoundaries: KeyedState<MpaBoundaryVersion | null>;
  boundaryLoading: KeyedState<boolean>;
  boundaryErrors: KeyedState<string>;
  boundaryHistory: KeyedState<BoundaryHistoryDto[]>;
  historyLoading: KeyedState<boolean>;
  historyErrors: KeyedState<string>;
  adminDisplayBoundaries: KeyedState<MpaBoundaryVersion | null>;
  adminDisplayBoundaryErrors: KeyedState<string>;
  componentDetails: KeyedState<SpatialComponentDetailDto>;
  detailLoading: KeyedState<boolean>;
  detailErrors: KeyedState<string>;
  refreshComponents: (mpaId: string, signal?: AbortSignal) => Promise<boolean>;
  refreshBoundary: (componentId: string, signal?: AbortSignal) => Promise<MpaBoundaryVersion | null>;
  getBoundaryHistory: (componentId: string, signal?: AbortSignal) => Promise<BoundaryHistoryDto[]>;
  getComponentDetail: (componentId: string, signal?: AbortSignal) => Promise<SpatialComponentDetailDto>;
  getBoundaryDetail: (versionId: string, signal?: AbortSignal) => Promise<MpaBoundaryVersion>;
  invalidateSpatial: (mpaId: string) => void;
  /** Asks the provider to load every MPA's components and current boundaries. Idempotent; see useSpatialDemand. */
  requestSpatialLoad: () => void;
}

const SpatialContext = createContext<SpatialContextValue | undefined>(undefined);

function isMissingCurrentBoundary(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

async function forEachLimited<T>(
  items: T[],
  concurrency: number,
  signal: AbortSignal,
  action: (item: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!signal.aborted) {
      const index = nextIndex++;
      if (index >= items.length) return;
      await action(items[index]);
    }
  });
  await Promise.all(workers);
}

export function SpatialProvider({ children }: { children: React.ReactNode }) {
  const { user, isAdmin } = useAuth();
  const { allMpas, isLoadingMpas, mpaError } = useMpa();
  const [componentsByMpaId, setComponentsByMpaId] = useState<KeyedState<MpaSpatialComponent[]>>({});
  const [componentLoading, setComponentLoading] = useState<KeyedState<boolean>>({});
  const [componentErrors, setComponentErrors] = useState<KeyedState<string>>({});
  const [currentBoundaries, setCurrentBoundaries] = useState<KeyedState<MpaBoundaryVersion | null>>({});
  const [boundaryLoading, setBoundaryLoading] = useState<KeyedState<boolean>>({});
  const [boundaryErrors, setBoundaryErrors] = useState<KeyedState<string>>({});
  const [boundaryHistory, setBoundaryHistory] = useState<KeyedState<BoundaryHistoryDto[]>>({});
  const [historyLoading, setHistoryLoading] = useState<KeyedState<boolean>>({});
  const [historyErrors, setHistoryErrors] = useState<KeyedState<string>>({});
  const [adminDisplayBoundaries, setAdminDisplayBoundaries] = useState<KeyedState<MpaBoundaryVersion | null>>({});
  const [adminDisplayBoundaryErrors, setAdminDisplayBoundaryErrors] = useState<KeyedState<string>>({});
  const [componentDetails, setComponentDetails] = useState<KeyedState<SpatialComponentDetailDto>>({});
  const [detailLoading, setDetailLoading] = useState<KeyedState<boolean>>({});
  const [detailErrors, setDetailErrors] = useState<KeyedState<string>>({});
  const componentSequences = useRef(new Map<string, number>());
  const boundarySequences = useRef(new Map<string, number>());
  const historySequences = useRef(new Map<string, number>());
  const adminBoundarySequences = useRef(new Map<string, number>());
  const detailSequences = useRef(new Map<string, number>());
  const componentIdsByMpa = useRef(new Map<string, string[]>());
  // Spatial data (a components request per MPA plus a boundary request per component) is only fetched once a page that draws or
  // lists boundaries asks for it (useSpatialDemand). Other dashboard pages never pay for it. The demand lasts for the login.
  const [spatialDemanded, setSpatialDemanded] = useState(false);
  const requestSpatialLoad = useCallback(() => setSpatialDemanded(true), []);
  useEffect(() => {
    if (!user) setSpatialDemanded(false);
  }, [user]);

  const refreshAdminDisplayBoundary = useCallback(async (componentId: string, signal?: AbortSignal) => {
    const sequence = (adminBoundarySequences.current.get(componentId) ?? 0) + 1;
    adminBoundarySequences.current.set(componentId, sequence);
    try {
      const history = await listBoundaryVersions(componentId, signal);
      let selectedVersion = selectAdminDisplayBoundaryVersion(history);
      if (!selectedVersion) {
        if (!signal?.aborted && adminBoundarySequences.current.get(componentId) === sequence) {
          setAdminDisplayBoundaries((previous) => ({ ...previous, [componentId]: null }));
          setAdminDisplayBoundaryErrors((previous) => {
            const next = { ...previous };
            delete next[componentId];
            return next;
          });
        }
        return null;
      }

      let dto = await fetchBoundaryVersion(selectedVersion.boundary_version_id, signal);
      if (dto.spatial_component_id !== componentId) {
        throw new ApiError("The server returned a boundary for a different component.", {
          code: "INVALID_BOUNDARY_VERSION",
        });
      }
      if (dto.status !== selectedVersion.status) {
        const latestHistory = await listBoundaryVersions(componentId, signal);
        selectedVersion = selectAdminDisplayBoundaryVersion(latestHistory);
        if (!selectedVersion) {
          if (!signal?.aborted && adminBoundarySequences.current.get(componentId) === sequence) {
            setAdminDisplayBoundaries((previous) => ({ ...previous, [componentId]: null }));
            setAdminDisplayBoundaryErrors((previous) => {
              const next = { ...previous };
              delete next[componentId];
              return next;
            });
          }
          return null;
        }
        dto = await fetchBoundaryVersion(selectedVersion.boundary_version_id, signal);
        if (dto.spatial_component_id !== componentId || dto.status !== selectedVersion.status) {
          throw new ApiError("The selected boundary changed while it was being loaded.", {
            code: "STALE_BOUNDARY_VERSION",
          });
        }
      }
      if (!["current", "pending", "draft"].includes(dto.status)) {
        throw new ApiError("The selected boundary is no longer available for Admin map display.", {
          code: "INVALID_BOUNDARY_VERSION_STATUS",
        });
      }
      const boundary = mapBoundaryDetail(dto);
      if (!signal?.aborted && adminBoundarySequences.current.get(componentId) === sequence) {
        setAdminDisplayBoundaries((previous) => ({ ...previous, [componentId]: boundary }));
        setAdminDisplayBoundaryErrors((previous) => {
          const next = { ...previous };
          delete next[componentId];
          return next;
        });
      }
      return boundary;
    } catch (error) {
      if (!signal?.aborted && adminBoundarySequences.current.get(componentId) === sequence) {
        setAdminDisplayBoundaries((previous) => ({ ...previous, [componentId]: null }));
        setAdminDisplayBoundaryErrors((previous) => ({
          ...previous,
          [componentId]: getApiErrorMessage(error),
        }));
      }
      return null;
    }
  }, []);

  const refreshBoundary = useCallback(async (componentId: string, signal?: AbortSignal) => {
    const sequence = (boundarySequences.current.get(componentId) ?? 0) + 1;
    boundarySequences.current.set(componentId, sequence);
    setBoundaryLoading((previous) => ({ ...previous, [componentId]: true }));
    setBoundaryErrors((previous) => {
      const next = { ...previous };
      delete next[componentId];
      return next;
    });
    try {
      const dto = await getCurrentBoundary(componentId, signal);
      const boundary = mapBoundaryDetail(dto);
      if (!signal?.aborted && boundarySequences.current.get(componentId) === sequence) {
        setCurrentBoundaries((previous) => ({ ...previous, [componentId]: boundary }));
        if (isAdmin) {
          setAdminDisplayBoundaries((previous) => ({ ...previous, [componentId]: boundary }));
          setAdminDisplayBoundaryErrors((previous) => {
            const next = { ...previous };
            delete next[componentId];
            return next;
          });
        }
      }
      return boundary;
    } catch (error) {
      if (signal?.aborted || boundarySequences.current.get(componentId) !== sequence) return null;
      if (isMissingCurrentBoundary(error)) {
        setCurrentBoundaries((previous) => ({ ...previous, [componentId]: null }));
        if (isAdmin) await refreshAdminDisplayBoundary(componentId, signal);
        return null;
      }
      setCurrentBoundaries((previous) => ({ ...previous, [componentId]: null }));
      const message = getApiErrorMessage(error);
      setBoundaryErrors((previous) => ({ ...previous, [componentId]: message }));
      if (isAdmin) {
        setAdminDisplayBoundaries((previous) => ({ ...previous, [componentId]: null }));
        setAdminDisplayBoundaryErrors((previous) => ({ ...previous, [componentId]: message }));
      }
      throw error;
    } finally {
      if (!signal?.aborted && boundarySequences.current.get(componentId) === sequence) {
        setBoundaryLoading((previous) => ({ ...previous, [componentId]: false }));
      }
    }
  }, [isAdmin, refreshAdminDisplayBoundary]);

  const refreshComponents = useCallback(async (mpaId: string, signal?: AbortSignal) => {
    const sequence = (componentSequences.current.get(mpaId) ?? 0) + 1;
    componentSequences.current.set(mpaId, sequence);
    setComponentLoading((previous) => ({ ...previous, [mpaId]: true }));
    setComponentErrors((previous) => {
      const next = { ...previous };
      delete next[mpaId];
      return next;
    });
    try {
      const rows = await listMpaComponents(mpaId, { signal });
      if (signal?.aborted || componentSequences.current.get(mpaId) !== sequence) return false;
      const components = rows.map(mapSpatialComponent);
      setComponentsByMpaId((previous) => ({ ...previous, [mpaId]: components }));

      const previousIds = componentIdsByMpa.current.get(mpaId) ?? [];
      componentIdsByMpa.current.set(mpaId, components.map((component) => component.id));
      setCurrentBoundaries((previous) => {
        const next = { ...previous };
        previousIds.forEach((id) => delete next[id]);
        return next;
      });
      setAdminDisplayBoundaries((previous) => {
        const next = { ...previous };
        previousIds.forEach((id) => delete next[id]);
        return next;
      });
      setAdminDisplayBoundaryErrors((previous) => {
        const next = { ...previous };
        previousIds.forEach((id) => delete next[id]);
        return next;
      });

      const activeComponents = components.filter((component) => component.status === "active");
      await forEachLimited(activeComponents, 4, signal ?? new AbortController().signal, async (component) => {
        try {
          await refreshBoundary(component.id, signal);
        } catch {
          // Per-component boundary errors are exposed through boundaryErrors.
        }
      });
      return true;
    } catch (error) {
      if (signal?.aborted || componentSequences.current.get(mpaId) !== sequence) return false;
      setComponentsByMpaId((previous) => ({ ...previous, [mpaId]: [] }));
      setComponentErrors((previous) => ({ ...previous, [mpaId]: getApiErrorMessage(error) }));
      return false;
    } finally {
      if (!signal?.aborted && componentSequences.current.get(mpaId) === sequence) {
        setComponentLoading((previous) => ({ ...previous, [mpaId]: false }));
      }
    }
  }, [refreshBoundary]);

  const getBoundaryHistory = useCallback(async (componentId: string, signal?: AbortSignal) => {
    const sequence = (historySequences.current.get(componentId) ?? 0) + 1;
    historySequences.current.set(componentId, sequence);
    setHistoryLoading((previous) => ({ ...previous, [componentId]: true }));
    setHistoryErrors((previous) => {
      const next = { ...previous };
      delete next[componentId];
      return next;
    });
    try {
      const history = await listBoundaryVersions(componentId, signal);
      if (!signal?.aborted && historySequences.current.get(componentId) === sequence) {
        setBoundaryHistory((previous) => ({ ...previous, [componentId]: history }));
      }
      return history;
    } catch (error) {
      if (signal?.aborted || historySequences.current.get(componentId) !== sequence) return [];
      setHistoryErrors((previous) => ({ ...previous, [componentId]: getApiErrorMessage(error) }));
      throw error;
    } finally {
      if (!signal?.aborted && historySequences.current.get(componentId) === sequence) {
        setHistoryLoading((previous) => ({ ...previous, [componentId]: false }));
      }
    }
  }, []);

  const getComponentDetail = useCallback(async (componentId: string, signal?: AbortSignal) => {
    const sequence = (detailSequences.current.get(componentId) ?? 0) + 1;
    detailSequences.current.set(componentId, sequence);
    setDetailLoading((previous) => ({ ...previous, [componentId]: true }));
    setDetailErrors((previous) => {
      const next = { ...previous };
      delete next[componentId];
      return next;
    });
    try {
      const detail = await fetchComponent(componentId, signal);
      if (!signal?.aborted && detailSequences.current.get(componentId) === sequence) {
        setComponentDetails((previous) => ({ ...previous, [componentId]: detail }));
      }
      return detail;
    } catch (error) {
      if (!signal?.aborted && detailSequences.current.get(componentId) === sequence) {
        setDetailErrors((previous) => ({ ...previous, [componentId]: getApiErrorMessage(error) }));
      }
      throw error;
    } finally {
      if (!signal?.aborted && detailSequences.current.get(componentId) === sequence) {
        setDetailLoading((previous) => ({ ...previous, [componentId]: false }));
      }
    }
  }, []);

  const getBoundaryDetail = useCallback(async (versionId: string, signal?: AbortSignal) => {
    const dto: BoundaryDetailDto = await fetchBoundaryVersion(versionId, signal);
    return mapBoundaryDetail(dto);
  }, []);

  const invalidateSpatial = useCallback((mpaId: string) => {
    const components = componentsByMpaId[mpaId] ?? [];
    componentIdsByMpa.current.delete(mpaId);
    setComponentsByMpaId((previous) => {
      const next = { ...previous };
      delete next[mpaId];
      return next;
    });
    setCurrentBoundaries((previous) => {
      const next = { ...previous };
      components.forEach((component) => delete next[component.id]);
      return next;
    });
    setAdminDisplayBoundaries((previous) => {
      const next = { ...previous };
      components.forEach((component) => delete next[component.id]);
      return next;
    });
    setAdminDisplayBoundaryErrors((previous) => {
      const next = { ...previous };
      components.forEach((component) => delete next[component.id]);
      return next;
    });
    setBoundaryHistory((previous) => {
      const next = { ...previous };
      components.forEach((component) => delete next[component.id]);
      return next;
    });
    componentSequences.current.set(mpaId, (componentSequences.current.get(mpaId) ?? 0) + 1);
  }, [componentsByMpaId]);

  useEffect(() => {
    if (!user || isLoadingMpas || mpaError) {
      setComponentsByMpaId({});
      setComponentLoading({});
      setComponentErrors({});
      setCurrentBoundaries({});
      setAdminDisplayBoundaries({});
      setAdminDisplayBoundaryErrors({});
      setBoundaryLoading({});
      setBoundaryErrors({});
      setBoundaryHistory({});
      setHistoryLoading({});
      setHistoryErrors({});
      setComponentDetails({});
      setDetailLoading({});
      setDetailErrors({});
      componentIdsByMpa.current.clear();
      return;
    }
    if (!spatialDemanded) return;
    const controller = new AbortController();
    const load = async () => {
      for (const mpa of allMpas) {
        if (controller.signal.aborted) return;
        try {
          await refreshComponents(mpa.id, controller.signal);
        } catch {
          // Component-specific errors are shown in the spatial UI.
        }
      }
    };
    void load();
    return () => controller.abort();
  }, [allMpas, isLoadingMpas, mpaError, refreshComponents, spatialDemanded, user]);

  const spatialMpas = useMemo(
    () => allMpas.map((mpa) => projectMpaWithSpatialData(
      mpa,
      componentsByMpaId[mpa.id] ?? [],
      currentBoundaries,
    )),
    [allMpas, componentsByMpaId, currentBoundaries],
  );
  const adminSpatialMpas = useMemo(
    () => isAdmin
      ? allMpas.map((mpa) => projectMpaWithSpatialData(
        mpa,
        componentsByMpaId[mpa.id] ?? [],
        adminDisplayBoundaries,
      ))
      : spatialMpas,
    [adminDisplayBoundaries, allMpas, componentsByMpaId, isAdmin, spatialMpas],
  );

  const value = useMemo<SpatialContextValue>(() => ({
    spatialMpas,
    adminSpatialMpas,
    componentsByMpaId,
    componentLoading,
    componentErrors,
    currentBoundaries,
    boundaryLoading,
    boundaryErrors,
    boundaryHistory,
    historyLoading,
    historyErrors,
    adminDisplayBoundaries,
    adminDisplayBoundaryErrors,
    componentDetails,
    detailLoading,
    detailErrors,
    refreshComponents,
    refreshBoundary,
    getBoundaryHistory,
    getComponentDetail,
    getBoundaryDetail,
    invalidateSpatial,
    requestSpatialLoad,
  }), [
    spatialMpas,
    adminSpatialMpas,
    componentsByMpaId,
    componentLoading,
    componentErrors,
    currentBoundaries,
    boundaryLoading,
    boundaryErrors,
    boundaryHistory,
    historyLoading,
    historyErrors,
    adminDisplayBoundaries,
    adminDisplayBoundaryErrors,
    componentDetails,
    detailLoading,
    detailErrors,
    refreshComponents,
    refreshBoundary,
    getBoundaryHistory,
    getComponentDetail,
    getBoundaryDetail,
    invalidateSpatial,
    requestSpatialLoad,
  ]);

  return <SpatialContext.Provider value={value}>{children}</SpatialContext.Provider>;
}

/** For pages that need MPA components and boundaries (the maps, ordinance spatial details). Triggers the one-time load. */
export function useSpatialDemand() {
  const { requestSpatialLoad } = useSpatial();
  useEffect(() => {
    requestSpatialLoad();
  }, [requestSpatialLoad]);
}

export function useSpatial() {
  const context = useContext(SpatialContext);
  if (!context) throw new Error("useSpatial must be used within a SpatialProvider");
  return context;
}
