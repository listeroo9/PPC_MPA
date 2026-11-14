/**
 * Server-pagination state for ONE list: the requested page, the page cache, in-flight requests, and the data currently shown.
 * Framework-free (the React hook `usePagedList` is a thin wrapper) so every rule below is unit-tested in plain Node.
 *
 * The cache is a UX optimisation and NEVER authoritative data:
 *  - an entry is only reused while it is younger than `ttlMs`;
 *  - a query/filter change, `invalidate()` and `reload()` drop every entry and abort every request (callers run `reload()` after a mutation or
 *    a status-changing action, and wire their explicit Refresh button to it);
 *  - the response of a request that was superseded, invalidated or disconnected can never overwrite newer state (epoch + sequence guards),
 *    even if the caller's fetch ignores its AbortSignal;
 *  - prefetch is OFF unless the caller opts in per list, and it is silent (a failed prefetch is simply forgotten).
 *
 * "Keep previous": while the requested page is loading, `data` keeps the last page that was shown (`stale: true`), so a table is never blanked
 * between Next and the arrival of the next page.
 */

export interface PageResult<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface PageRequest {
  page: number;
  pageSize: number;
  signal: AbortSignal;
}

export interface PagedListConfig<T> {
  /** The caller's fetch (screen-specific API call). The store never knows about endpoints. */
  fetchPage: (request: PageRequest) => Promise<PageResult<T>>;
  pageSize: number;
  /** Serialised filters/search/ordering. A different key is a different list: cache dropped, page back to 1. */
  queryKey?: string;
  initialPage?: number;
  /** How long a cached page may be reused. Default 30s. `0` disables reuse (keep-previous still applies). */
  ttlMs?: number;
  /** Opt-in neighbour prefetch. Default: none. Only start it for read-mostly lists. */
  prefetch?: { next?: boolean; previous?: boolean };
  /** On a query change keep showing the previous query's rows (marked stale) instead of clearing. Default false: other filters' rows would mislead. */
  keepPreviousOnQueryChange?: boolean;
  now?: () => number;
}

export interface PagedListSnapshot<T> {
  /** The page the UI asked for (the base for the next Previous/Next click). */
  page: number;
  pageSize: number;
  queryKey: string;
  /** The result currently shown (may belong to another page while `page` loads). */
  data: PageResult<T> | null;
  /** The page `data` belongs to. */
  dataPage: number | null;
  /** A request for `page` is in flight. */
  loading: boolean;
  /** `data` is not (yet) the requested page, or was invalidated and is being refreshed. */
  stale: boolean;
  error: unknown | null;
  count: number;
  hasNext: boolean;
  hasPrevious: boolean;
}

interface CacheEntry<T> { result: PageResult<T>; fetchedAt: number }
interface Inflight<T> { controller: AbortController; promise: Promise<PageResult<T>> }

const DEFAULT_TTL_MS = 30_000;

export function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: string }).name === "AbortError";
}

export class PagedListStore<T> {
  private config: Required<Pick<PagedListConfig<T>, "pageSize">> & PagedListConfig<T>;
  private cache = new Map<string, CacheEntry<T>>();
  private inflight = new Map<string, Inflight<T>>();
  private listeners = new Set<() => void>();
  private epoch = 0;
  private sequence = 0;
  private alive = false;
  private snapshot: PagedListSnapshot<T>;

  constructor(config: PagedListConfig<T>) {
    this.config = { ...config };
    this.snapshot = {
      page: Math.max(1, config.initialPage ?? 1),
      pageSize: config.pageSize,
      queryKey: config.queryKey ?? "",
      data: null,
      dataPage: null,
      loading: false,
      stale: false,
      error: null,
      count: 0,
      hasNext: false,
      hasPrevious: false,
    };
  }

  // ---- subscription (useSyncExternalStore) ----
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getSnapshot = () => this.snapshot;

  /** Latest callbacks/options from the caller's render (never invalidates anything). */
  configure(patch: Partial<Pick<PagedListConfig<T>, "fetchPage" | "ttlMs" | "prefetch" | "keepPreviousOnQueryChange" | "now">>) {
    this.config = { ...this.config, ...patch };
  }

  // ---- lifecycle ----
  /** Starts the store (loads the first page if nothing is shown). Returns the disconnect function; React StrictMode connects/disconnects/connects. */
  connect = () => {
    this.alive = true;
    if (!this.snapshot.data && !this.snapshot.loading) this.request(this.snapshot.page, false);
    return () => this.disconnect();
  };

  private disconnect() {
    this.alive = false;
    this.sequence += 1; // an in-flight result may no longer be applied
    this.abortAll();
    if (this.snapshot.loading) this.set({ loading: false });
  }

  // ---- navigation ----
  setPage = (page: number) => {
    const next = Math.max(1, Math.floor(page));
    const s = this.snapshot;
    if (next === s.page && (s.loading || (s.dataPage === next && !s.stale))) return;
    this.set({ page: next });
    if (this.alive) this.request(next, false);
  };
  next = () => this.setPage(this.snapshot.page + 1);
  previous = () => this.setPage(this.snapshot.page - 1);

  /** A different filter/search/ordering: a different list. */
  setQuery = (queryKey: string) => {
    if (queryKey === this.snapshot.queryKey) return;
    this.epoch += 1;
    this.sequence += 1;
    this.cache.clear();
    this.abortAll();
    const keep = this.config.keepPreviousOnQueryChange === true && this.snapshot.data !== null;
    this.set({ queryKey, page: 1, loading: false, error: null, ...(keep ? { stale: true } : this.emptyData()) });
    if (this.alive) this.request(1, false);
  };

  /** Drops every cached page (a mutation or status change may have made them wrong). Does not clear what is shown; refetches the current page only if it was in flight. */
  invalidate = () => {
    const wasLoading = this.snapshot.loading;
    this.epoch += 1;
    this.sequence += 1;
    this.cache.clear();
    this.abortAll();
    this.set({ stale: this.snapshot.data !== null, loading: false });
    if (this.alive && wasLoading) this.request(this.snapshot.page, true);
  };

  /** Invalidate and refetch the current page now (explicit Refresh, or after a mutation). The old rows stay visible until the new ones arrive. */
  reload = () => {
    this.epoch += 1;
    this.sequence += 1;
    this.cache.clear();
    this.abortAll();
    this.set({ stale: this.snapshot.data !== null });
    if (this.alive) this.request(this.snapshot.page, true);
  };

  // ---- internals ----
  private key(page: number) {
    return `${this.snapshot.queryKey}|${this.snapshot.pageSize}|${page}`;
  }

  private now() {
    return (this.config.now ?? Date.now)();
  }

  private fresh(entry: CacheEntry<T>) {
    const ttl = this.config.ttlMs ?? DEFAULT_TTL_MS;
    return ttl > 0 && this.now() - entry.fetchedAt <= ttl;
  }

  private emptyData(): Partial<PagedListSnapshot<T>> {
    return { data: null, dataPage: null, stale: false, count: 0, hasNext: false, hasPrevious: false };
  }

  private set(patch: Partial<PagedListSnapshot<T>>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  private show(page: number, result: PageResult<T>) {
    this.set({ data: result, dataPage: page, loading: false, stale: false, error: null, count: result.count, hasNext: result.next !== null, hasPrevious: result.previous !== null });
    this.prefetchNeighbours(page, result);
  }

  private abortAll() {
    for (const entry of this.inflight.values()) entry.controller.abort();
    this.inflight.clear();
  }

  /** Start (or join) the fetch for a page key. Resolves with the result; never throws for aborts the caller caused. */
  private fetchInto(page: number): Promise<PageResult<T>> {
    const key = this.key(page);
    const epoch = this.epoch;
    const controller = new AbortController();
    const promise = this.config.fetchPage({ page, pageSize: this.snapshot.pageSize, signal: controller.signal }).then((result) => {
      if (this.inflight.get(key)?.controller === controller) this.inflight.delete(key);
      if (this.alive && epoch === this.epoch) this.cache.set(key, { result, fetchedAt: this.now() });
      return result;
    }, (error) => {
      if (this.inflight.get(key)?.controller === controller) this.inflight.delete(key);
      throw error;
    });
    this.inflight.set(key, { controller, promise });
    return promise;
  }

  /** `force` skips the cache read (reload); the cache is already empty then, so it only documents intent. */
  private request(page: number, force: boolean) {
    const key = this.key(page);
    const hit = this.cache.get(key);
    if (!force && hit && this.fresh(hit)) {
      this.sequence += 1;
      this.show(page, hit.result);
      return;
    }
    if (hit && !this.fresh(hit)) this.cache.delete(key);

    const sequence = ++this.sequence;
    const epoch = this.epoch;
    // every request for another page is no longer wanted; an in-flight request for THIS page (e.g. a prefetch) is joined, not duplicated
    for (const [other, entry] of this.inflight) if (other !== key) { entry.controller.abort(); this.inflight.delete(other); }
    this.set({ loading: true, error: null, stale: this.snapshot.data !== null && this.snapshot.dataPage !== page ? true : this.snapshot.stale });

    // an in-flight request for THIS page (e.g. a prefetch) is joined, never duplicated (reload/invalidate already cleared the map)
    const promise = this.inflight.get(key)?.promise ?? this.fetchInto(page);
    promise.then((result) => {
      if (!this.alive || sequence !== this.sequence || epoch !== this.epoch) return;
      this.show(page, result);
    }, (error) => {
      if (isAbortError(error) || !this.alive || sequence !== this.sequence || epoch !== this.epoch) return;
      this.set({ loading: false, error });
    });
  }

  private prefetchNeighbours(page: number, result: PageResult<T>) {
    const policy = this.config.prefetch;
    if (!policy || !this.alive || this.snapshot.loading) return;
    const wanted: number[] = [];
    if (policy.next && result.next !== null) wanted.push(page + 1);
    if (policy.previous && page > 1) wanted.push(page - 1);
    for (const target of wanted) {
      const key = this.key(target);
      const hit = this.cache.get(key);
      if ((hit && this.fresh(hit)) || this.inflight.has(key)) continue;
      this.fetchInto(target).catch(() => undefined); // silent: a failed prefetch is just not cached
    }
  }
}
