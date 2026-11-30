import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { listActivityIcons, type ActivityIconDto } from "../api/activityIcons";
import { getApiErrorMessage } from "../api/errors";
import { useAuth } from "../contexts/AuthContext";
import { customIconId, iconKeyFallbackLabel } from "../lib/activityIconKeys";
import { combineOrdinanceIcons, type OrdinanceIconRecord } from "../lib/ordinanceIconLibrary";

/**
 * The custom icon library in memory only (the server is the authority; nothing is kept in browser storage). One copy is shared by every
 * screen of the tab, so a change made in the library is at once visible in the pickers. Each opening of a dialog asks the server again,
 * which picks up changes made by another Admin; simultaneous requests are joined.
 */
interface LibraryState {
  /** Whose view this is: Admins also receive archived icons, so one account's copy is never shown to another. */
  owner: string | null;
  icons: readonly ActivityIconDto[] | null;
  loading: boolean;
  error: string | null;
}

const EMPTY: LibraryState = { owner: null, icons: null, loading: false, error: null };
let state = EMPTY;
let inFlight: { owner: string; promise: Promise<void> } | null = null;
let version = 0;
const listeners = new Set<() => void>();

function publish(next: LibraryState) {
  state = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function refresh(owner: string): Promise<void> {
  if (inFlight?.owner === owner) return inFlight.promise;
  publish({ owner, icons: state.owner === owner ? state.icons : null, loading: true, error: null });
  const started = version;
  const promise: Promise<void> = listActivityIcons()
    .then((icons) => {
      if (state.owner !== owner) return;
      // A change was applied while this list was on its way: what it says may already be old, so ask once more.
      if (started !== version) {
        if (inFlight?.promise === promise) inFlight = null;
        return refresh(owner);
      }
      publish({ owner, icons, loading: false, error: null });
    })
    .catch((error: unknown) => {
      if (state.owner === owner) publish({ ...state, loading: false, error: getApiErrorMessage(error) });
    })
    .finally(() => { if (inFlight?.promise === promise) inFlight = null; });
  inFlight = { owner, promise };
  return promise;
}

function apply(owner: string, change: (icons: readonly ActivityIconDto[]) => readonly ActivityIconDto[]) {
  version += 1;
  if (state.owner === owner && state.icons) publish({ ...state, icons: change(state.icons) });
}

export function useActivityIcons({ load }: { load: boolean }) {
  const { user } = useAuth();
  const owner = user && !user.mustChangePassword ? `${user.id}:${user.role}` : null;
  const current = useSyncExternalStore(subscribe, () => state);
  const mine = owner !== null && current.owner === owner ? current : EMPTY;

  useEffect(() => {
    if (load && owner) void refresh(owner);
  }, [load, owner]);

  const icons = useMemo(() => combineOrdinanceIcons(mine.icons ?? []), [mine.icons]);
  return {
    icons,
    /** The custom icons have been received at least once. */
    ready: mine.icons !== null,
    loading: mine.loading,
    error: mine.error,
    reload: useCallback(() => (owner ? refresh(owner) : Promise.resolve()), [owner]),
    /** Record the server's answer to a change made here. */
    saved: useCallback((icon: ActivityIconDto) => { if (owner) apply(owner, (list) => [...list.filter((item) => item.id !== icon.id), icon]); }, [owner]),
    removed: useCallback((id: string) => { if (owner) apply(owner, (list) => list.filter((item) => item.id !== id)); }, [owner]),
  };
}

/** A human name for an icon key. Custom names come from the library; until it is known the label stays generic, never the key. */
export function useActivityIconLabel(iconKey?: string | null): string {
  const isCustom = customIconId(iconKey) !== null;
  const current = useSyncExternalStore(subscribe, () => state);
  const { user } = useAuth();
  const owner = user && !user.mustChangePassword ? `${user.id}:${user.role}` : null;
  const known = owner !== null && current.owner === owner;
  const attempted = known && (current.icons !== null || current.loading || current.error !== null);
  useEffect(() => {
    if (isCustom && owner && !attempted) void refresh(owner);
  }, [attempted, isCustom, owner]);
  if (!isCustom) return iconKeyFallbackLabel(iconKey);
  const icon = known ? current.icons?.find((item) => item.iconKey === iconKey?.trim()) : undefined;
  return icon ? `${icon.name}${icon.isActive ? "" : " (archived)"}` : iconKeyFallbackLabel(iconKey);
}

export type { OrdinanceIconRecord };
