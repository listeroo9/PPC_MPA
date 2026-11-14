import { useEffect, useRef, useSyncExternalStore } from "react";

import { PagedListStore, type PagedListConfig, type PagedListSnapshot } from "./pagedListStore.ts";

export type { PageRequest, PageResult, PagedListConfig, PagedListSnapshot } from "./pagedListStore.ts";

export interface UsePagedList<T> extends PagedListSnapshot<T> {
  setPage: (page: number) => void;
  next: () => void;
  previous: () => void;
  /** Drop every cached page (a mutation/status change may have made them wrong). Refetches only a request that was in flight. */
  invalidate: () => void;
  /** Invalidate and refetch the current page; the old rows stay visible until the new ones arrive. */
  reload: () => void;
}

/**
 * Shared server-pagination hook. The caller supplies the fetch (`fetchPage`) and a `queryKey` that serialises filters/search/ordering; the hook owns
 * the current page, a TTL page cache, request cancellation, last-request-wins and keep-previous-data. Prefetch is opt-in per list.
 * See `pagedListStore.ts` for the rules (the cache is never authoritative: filters, mutations and explicit reloads invalidate it).
 *
 * `fetchPage` may change identity every render; the latest one is always used. Pass `signal` to the API call so superseded pages are cancelled.
 */
export function usePagedList<T>(config: PagedListConfig<T>): UsePagedList<T> {
  const storeRef = useRef<PagedListStore<T> | null>(null);
  if (storeRef.current === null) storeRef.current = new PagedListStore(config);
  const store = storeRef.current;
  store.configure({ fetchPage: config.fetchPage, ttlMs: config.ttlMs, prefetch: config.prefetch, keepPreviousOnQueryChange: config.keepPreviousOnQueryChange, now: config.now });

  // StrictMode mounts, unmounts and mounts again: connect/disconnect is idempotent and an unmount aborts everything in flight
  useEffect(() => store.connect(), [store]);
  const queryKey = config.queryKey ?? "";
  useEffect(() => { store.setQuery(queryKey); }, [store, queryKey]);

  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { ...snapshot, setPage: store.setPage, next: store.next, previous: store.previous, invalidate: store.invalidate, reload: store.reload };
}

/** Props for `<ListPagination>` from a paged list: the range describes the rows on screen; the pending page is the one being fetched. */
export function pagerProps<T>(list: UsePagedList<T>) {
  return {
    count: list.count,
    page: list.dataPage ?? list.page,
    pageSize: list.pageSize,
    hasPrevious: list.hasPrevious,
    hasNext: list.hasNext,
    loading: list.loading,
    pendingPage: list.loading ? list.page : undefined,
    onPageChange: list.setPage,
  };
}

export type PagedSlide = "next" | "previous" | "none";

/** Slide direction between two displayed pages of the SAME query: a higher page is Next, a lower one Previous, anything else (first load, filter change) does not slide. */
export function slideBetween(previous: { key: string; page: number | null } | null, next: { key: string; page: number | null }): PagedSlide {
  if (!previous || previous.key !== next.key || previous.page === null || next.page === null || previous.page === next.page) return "none";
  return next.page > previous.page ? "next" : "previous";
}

/**
 * What `<PagedRegion>` / `<DataTable paged>` need: a key for the page whose data is shown, and the direction it changed in. The key includes
 * the query, so changing a filter swaps the rows without a slide, and the page number moves the paper only within one query.
 */
export function usePagedView<T>(list: UsePagedList<T>): { pageKey: string; direction: PagedSlide } {
  const current = { key: list.queryKey, page: list.dataPage };
  const previous = useRef<{ key: string; page: number | null } | null>(null);
  const direction = slideBetween(previous.current, current);
  useEffect(() => { previous.current = current; });
  return { pageKey: `${list.queryKey}|${list.dataPage ?? "none"}`, direction };
}
