import assert from "node:assert/strict";
import test from "node:test";

import { PagedListStore, type PageRequest, type PageResult } from "./pagedListStore.ts";

/** A fetch whose responses the test releases by hand, recording every request and its AbortSignal. */
function harness(options: { ignoreAbort?: boolean; pages?: number } = {}) {
  const calls: Array<{ page: number; signal: AbortSignal; resolve: (result?: PageResult<string>) => void; reject: (error: unknown) => void }> = [];
  const pages = options.pages ?? 5;
  const result = (page: number): PageResult<string> => ({ count: pages * 2, next: page < pages ? `?page=${page + 1}` : null, previous: page > 1 ? `?page=${page - 1}` : null, results: [`row-${page}-a`, `row-${page}-b`] });
  const fetchPage = (request: PageRequest) => new Promise<PageResult<string>>((resolve, reject) => {
    const call = { page: request.page, signal: request.signal, resolve: (value?: PageResult<string>) => resolve(value ?? result(request.page)), reject };
    calls.push(call);
    if (!options.ignoreAbort) request.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });
  return { calls, fetchPage, result };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const rows = (store: PagedListStore<string>) => store.getSnapshot().data?.results[0] ?? null;

test("first fetch: connecting loads the requested page; nothing is fetched before connect", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2 });
  assert.equal(h.calls.length, 0);
  store.connect();
  assert.deepEqual([h.calls.length, h.calls[0].page, store.getSnapshot().loading, store.getSnapshot().data], [1, 1, true, null]);
  h.calls[0].resolve();
  await tick();
  const s = store.getSnapshot();
  assert.deepEqual([s.loading, s.dataPage, s.count, s.hasNext, s.hasPrevious, rows(store)], [false, 1, 10, true, false, "row-1-a"]);
});

test("cache hit: a visited page is shown at once with no second request", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2 });
  store.connect(); h.calls[0].resolve(); await tick();
  store.next(); h.calls[1].resolve(); await tick();
  assert.equal(rows(store), "row-2-a");
  store.previous();
  assert.deepEqual([rows(store), store.getSnapshot().loading, h.calls.length], ["row-1-a", false, 2], "page 1 came from the cache");
});

test("TTL: an expired entry is refetched, and the old rows stay visible meanwhile", async () => {
  let now = 1_000;
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2, ttlMs: 5_000, now: () => now });
  store.connect(); h.calls[0].resolve(); await tick();
  store.next(); h.calls[1].resolve(); await tick();
  now += 4_000; store.previous();
  assert.equal(h.calls.length, 2, "still fresh (4s < 5s): served from the cache");
  store.next(); // page 2 fetched at t=1000, now 5000 -> exactly the ttl: still fresh
  now += 2_000; store.previous(); // page 1 fetched at t=1000, now 7000 -> expired
  assert.equal(h.calls.length, 3, "expired: a new request");
  const s = store.getSnapshot();
  assert.deepEqual([s.loading, s.stale, rows(store)], [true, true, "row-2-a"], "the previous rows are kept while it loads");
  h.calls[2].resolve(); await tick();
  assert.deepEqual([store.getSnapshot().stale, rows(store)], [false, "row-1-a"]);
});

test("ttlMs 0 never reuses an entry", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2, ttlMs: 0 });
  store.connect(); h.calls[0].resolve(); await tick();
  store.next(); h.calls[1].resolve(); await tick();
  store.previous();
  assert.equal(h.calls.length, 3);
});

test("keep previous: while the next page loads the current rows stay (stale), then swap", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2 });
  store.connect(); h.calls[0].resolve(); await tick();
  store.next();
  const loading = store.getSnapshot();
  assert.deepEqual([loading.page, loading.dataPage, loading.loading, loading.stale, rows(store)], [2, 1, true, true, "row-1-a"]);
  h.calls[1].resolve(); await tick();
  const done = store.getSnapshot();
  assert.deepEqual([done.dataPage, done.loading, done.stale, rows(store)], [2, false, false, "row-2-a"]);
});

test("invalidate: every cached page is dropped, what is shown stays and is marked stale", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2 });
  store.connect(); h.calls[0].resolve(); await tick();
  store.next(); h.calls[1].resolve(); await tick();
  store.invalidate();
  assert.deepEqual([rows(store), store.getSnapshot().stale], ["row-2-a", true]);
  store.previous();
  assert.equal(h.calls.length, 3, "page 1 is no longer served from the cache");
});

test("invalidate while a request is in flight re-issues it (its answer may predate the change)", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2 });
  store.connect();
  store.invalidate();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[0].signal.aborted, true);
  h.calls[1].resolve(); await tick();
  assert.equal(rows(store), "row-1-a");
});

test("reload refetches the current page even if it is fresh, keeping the rows until the new ones arrive", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2 });
  store.connect(); h.calls[0].resolve(); await tick();
  store.reload();
  assert.deepEqual([h.calls.length, store.getSnapshot().loading, store.getSnapshot().stale, rows(store)], [2, true, true, "row-1-a"]);
  h.calls[1].resolve({ count: 10, next: "?page=2", previous: null, results: ["changed"] }); await tick();
  assert.deepEqual([rows(store), store.getSnapshot().stale], ["changed", false]);
});

test("query key change: the cache is dropped, the page resets to 1 and other filters' rows are cleared", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2, queryKey: "status=active" });
  store.connect(); h.calls[0].resolve(); await tick();
  store.next(); h.calls[1].resolve(); await tick();
  store.setQuery("status=revoked");
  const s = store.getSnapshot();
  assert.deepEqual([s.page, s.data, s.queryKey, s.loading], [1, null, "status=revoked", true]);
  h.calls[2].resolve(); await tick();
  store.setQuery("status=active");
  assert.equal(h.calls.length, 4, "the earlier filter's pages were not reused");
  store.setQuery("status=active");
  assert.equal(h.calls.length, 4, "the same key is a no-op");
});

test("keepPreviousOnQueryChange keeps the old rows (stale) until the new list arrives", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2, queryKey: "a", keepPreviousOnQueryChange: true });
  store.connect(); h.calls[0].resolve(); await tick();
  store.setQuery("b");
  assert.deepEqual([rows(store), store.getSnapshot().stale], ["row-1-a", true]);
});

test("stale responses can never overwrite newer state (even when the fetch ignores its signal)", async () => {
  const h = harness({ ignoreAbort: true });
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2 });
  store.connect(); h.calls[0].resolve(); await tick();
  store.setPage(2);
  store.setPage(3);
  assert.deepEqual(h.calls.map((c) => c.page), [1, 2, 3]);
  h.calls[2].resolve(); await tick();
  assert.equal(rows(store), "row-3-a");
  h.calls[1].resolve(); await tick(); // the slow page-2 answer arrives last
  assert.deepEqual([rows(store), store.getSnapshot().dataPage, store.getSnapshot().page], ["row-3-a", 3, 3], "last request wins");
});

test("superseded requests are aborted (AbortController cleanup); abort errors are not reported", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2 });
  store.connect(); h.calls[0].resolve(); await tick();
  store.setPage(2);
  store.setPage(3);
  assert.equal(h.calls[1].signal.aborted, true, "page 2 was superseded by page 3");
  assert.equal(h.calls[2].signal.aborted, false);
  await tick();
  assert.equal(store.getSnapshot().error, null, "the abort is not an error");
  h.calls[2].resolve(); await tick();
  assert.equal(rows(store), "row-3-a");
});

test("disconnect aborts everything in flight and ignores late answers; reconnecting loads again", async () => {
  const h = harness({ ignoreAbort: true });
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2 });
  const disconnect = store.connect();
  disconnect();
  assert.equal(h.calls[0].signal.aborted, true);
  h.calls[0].resolve(); await tick();
  assert.equal(store.getSnapshot().data, null, "a late answer after unmount changes nothing");
  store.connect(); // StrictMode: connect -> disconnect -> connect
  assert.equal(h.calls.length, 2);
});

test("errors are reported, keep the rows already shown, and clear on the next request", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2 });
  store.connect(); h.calls[0].resolve(); await tick();
  store.next();
  h.calls[1].reject(new Error("503"));
  await tick();
  const s = store.getSnapshot();
  assert.deepEqual([(s.error as Error).message, s.loading, rows(store)], ["503", false, "row-1-a"]);
  store.next(); // same requested page, errored, not loading: retry
  assert.equal(h.calls.length, 3);
  assert.equal(store.getSnapshot().error, null);
});

test("prefetch is opt-in: disabled by default nothing but the requested page is fetched", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2 });
  store.connect(); h.calls[0].resolve(); await tick();
  assert.deepEqual(h.calls.map((c) => c.page), [1]);
});

test("prefetch enabled: the next page is fetched after the current one is shown, and Next then needs no request", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2, prefetch: { next: true } });
  store.connect();
  assert.deepEqual(h.calls.map((c) => c.page), [1], "never competes with the page the user is waiting for");
  h.calls[0].resolve(); await tick();
  assert.deepEqual(h.calls.map((c) => c.page), [1, 2], "page 2 prefetched");
  h.calls[1].resolve(); await tick();
  assert.equal(rows(store), "row-1-a", "a prefetch never changes what is shown");
  store.next();
  assert.deepEqual([rows(store), store.getSnapshot().loading], ["row-2-a", false], "served from the prefetched cache");
  assert.equal(h.calls.filter((c) => c.page === 2).length, 1, "page 2 was requested exactly once");
});

test("prefetch of the previous page only when opted in, and never at page 1 / the last page", async () => {
  const h = harness({ pages: 2 });
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2, prefetch: { next: true, previous: true } });
  store.connect(); h.calls[0].resolve(); await tick();
  assert.deepEqual(h.calls.map((c) => c.page), [1, 2], "page 1 has no previous");
  h.calls[1].resolve(); await tick();
  store.next(); await tick();
  assert.deepEqual(h.calls.map((c) => c.page), [1, 2], "the last page has no next, and page 1 is already cached");
});

test("an in-flight prefetch is joined, not duplicated, when the user asks for that page", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2, prefetch: { next: true } });
  store.connect(); h.calls[0].resolve(); await tick();
  store.next(); // page 2 is still being prefetched
  assert.equal(h.calls.filter((c) => c.page === 2).length, 1);
  h.calls[1].resolve(); await tick();
  assert.deepEqual([rows(store), store.getSnapshot().loading], ["row-2-a", false]);
});

test("prefetch is cancelled by invalidate/query change and its answer is never cached afterwards", async () => {
  const h = harness({ ignoreAbort: true });
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2, prefetch: { next: true } });
  store.connect(); h.calls[0].resolve(); await tick();
  store.invalidate();
  assert.equal(h.calls[1].signal.aborted, true);
  h.calls[1].resolve(); await tick(); // late answer from before the invalidation
  store.next();
  assert.equal(h.calls.filter((c) => c.page === 2).length, 2, "the late prefetch answer was not cached; page 2 is fetched again");
});

test("subscribers are notified on every change and can unsubscribe", async () => {
  const h = harness();
  const store = new PagedListStore({ fetchPage: h.fetchPage, pageSize: 2 });
  let notified = 0;
  const unsubscribe = store.subscribe(() => { notified += 1; });
  store.connect();
  assert.ok(notified >= 1);
  const before = notified;
  unsubscribe();
  h.calls[0].resolve(); await tick();
  assert.equal(notified, before);
});
