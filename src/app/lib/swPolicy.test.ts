import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { renderServiceWorker } from "../../../scripts/vitePwaBuild.ts";

/**
 * Runs the REAL worker source (src/sw/sw.template.js, rendered exactly as the build renders it) in a node:vm sandbox with stubbed worker globals,
 * and asserts the caching policy: what may be cached, and everything that must be left to the network untouched.
 */

const ORIGIN = "https://mpa.example";
const ALLOWLIST = ["/assets/index-AAAAAAAA.js", "/assets/index-BBBBBBBB.css", "/assets/Dark_Mode-CCCCCCCC.jpg", "/icons/icon-192.png"];
const template = readFileSync(resolve(process.cwd(), "src/sw/sw.template.js"), "utf8");

type Handler = (event: any) => void;
interface Harness {
  handlers: Record<string, Handler>;
  store: Map<string, Map<string, any>>;
  fetched: string[];
  setFetch: (fn: (request: any) => Promise<any>) => void;
  skipWaitingCalls: number;
}

function response(options: { status?: number; type?: string; contentType?: string; cacheControl?: string; ok?: boolean } = {}) {
  const headers = new Headers();
  if (options.contentType) headers.set("content-type", options.contentType);
  if (options.cacheControl) headers.set("cache-control", options.cacheControl);
  const status = options.status ?? 200;
  const self = { status, type: options.type ?? "basic", ok: options.ok ?? (status >= 200 && status < 300), headers, clone: () => self };
  return self;
}

function request(path: string, init: { method?: string; mode?: string; destination?: string; headers?: Record<string, string>; origin?: string } = {}) {
  return {
    url: `${init.origin ?? ORIGIN}${path}`,
    method: init.method ?? "GET",
    mode: init.mode ?? "no-cors",
    destination: init.destination ?? "script",
    headers: new Headers(init.headers ?? {}),
  };
}

function load(buildId = "0123456789abcdef", allowlist: string[] = ALLOWLIST): Harness {
  const handlers: Record<string, Handler> = {};
  const store = new Map<string, Map<string, any>>();
  const fetched: string[] = [];
  let fetchImpl: (request: any) => Promise<any> = async () => response({ contentType: "application/javascript" });
  const harness: Harness = { handlers, store, fetched, setFetch: (fn) => { fetchImpl = fn; }, skipWaitingCalls: 0 };
  const cacheFor = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    const entries = store.get(name)!;
    return {
      match: async (req: any) => entries.get(typeof req === "string" ? req : req.url),
      put: async (req: any, res: any) => { entries.set(typeof req === "string" ? req : req.url, res); },
      keys: async () => [...entries.keys()].map((url) => ({ url })),
      delete: async (req: any) => entries.delete(typeof req === "string" ? req : req.url),
    };
  };
  const sandbox: Record<string, unknown> = {
    URL, Headers, Set, Promise, JSON, Error, Boolean, Object, Array, RegExp, Request: class { url: string; constructor(url: string) { this.url = url.startsWith("http") ? url : ORIGIN + url; } },
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type: string, handler: Handler) => { handlers[type] = handler; },
      skipWaiting: () => { harness.skipWaitingCalls += 1; },
    },
    caches: {
      open: async (name: string) => cacheFor(name),
      keys: async () => [...store.keys()],
      delete: async (name: string) => store.delete(name),
    },
    fetch: async (req: any) => { fetched.push(typeof req === "string" ? req : req.url); return fetchImpl(req); },
  };
  vm.runInNewContext(renderServiceWorker(template, buildId, allowlist), sandbox);
  return harness;
}

async function dispatchFetch(h: Harness, req: any): Promise<{ handled: boolean; response?: any }> {
  let promise: Promise<any> | undefined;
  h.handlers.fetch({ request: req, respondWith: (p: Promise<any>) => { promise = p; } });
  return promise ? { handled: true, response: await promise } : { handled: false };
}

const allCachedUrls = (h: Harness) => [...h.store.entries()].filter(([name]) => name.startsWith("mpa-static")).flatMap(([, entries]) => [...entries.keys()]);

test("an allowlisted hashed asset is fetched once, cached, then served from the cache", async () => {
  const h = load();
  h.setFetch(async () => response({ contentType: "application/javascript" }));
  const first = await dispatchFetch(h, request("/assets/index-AAAAAAAA.js"));
  assert.equal(first.handled, true);
  assert.deepEqual(allCachedUrls(h), [`${ORIGIN}/assets/index-AAAAAAAA.js`]);
  const networkCalls = h.fetched.length;
  const second = await dispatchFetch(h, request("/assets/index-AAAAAAAA.js"));
  assert.equal(second.handled, true);
  assert.equal(h.fetched.length, networkCalls, "second request is a cache hit");
});

test("anything that is not an exact allowlisted same-origin GET is left to the network, uncached", async () => {
  const h = load();
  const untouched: Array<[string, any]> = [
    ["a file under /assets/ that is not in this build's list", request("/assets/secret-ZZZZZZZZ.json", { destination: "" })],
    ["an allowlisted name with a query string", request("/assets/index-AAAAAAAA.js?token=abc")],
    ["a same-prefix different path", request("/assets/index-AAAAAAAA.js.map")],
    ["a same file name in another directory", request("/private/index-AAAAAAAA.js")],
    ["a non-GET request", request("/assets/index-AAAAAAAA.js", { method: "POST" })],
    ["a request carrying Authorization", request("/assets/index-AAAAAAAA.js", { headers: { authorization: "Bearer x" } })],
    ["a Range request", request("/assets/index-AAAAAAAA.js", { headers: { range: "bytes=0-10" } })],
    ["an allowlisted path fetched as data (fetch/XHR)", request("/assets/index-AAAAAAAA.js", { destination: "" })],
    ["a cross-origin API call", request("/api/v1/auth/login/", { origin: "https://api.example", destination: "" })],
    ["a cross-origin tile", request("/12/1/2.png", { origin: "https://tile.openstreetmap.org", destination: "image" })],
    ["a cross-origin file that shares an allowlisted path", request("/assets/index-AAAAAAAA.js", { origin: "https://evil.example" })],
    ["a same-origin API-style path", request("/api/v1/mpas/", { destination: "" })],
    ["research claim page data", request("/research/claim", { destination: "" })],
  ];
  for (const [label, req] of untouched) {
    const result = await dispatchFetch(h, req);
    assert.equal(result.handled, false, label);
  }
  assert.equal(h.fetched.length, 0, "no request was issued by the worker");
  assert.deepEqual(allCachedUrls(h), []);
});

test("unsuitable responses are served but never stored", async () => {
  const cases: Array<[string, ReturnType<typeof response>]> = [
    ["HTML 200 from a host SPA fallback", response({ contentType: "text/html; charset=utf-8" })],
    ["404", response({ status: 404, contentType: "application/javascript" })],
    ["500", response({ status: 500, contentType: "application/javascript" })],
    ["opaque / cross-origin type", response({ type: "opaque", contentType: "application/javascript" })],
    ["Cache-Control: no-store", response({ contentType: "application/javascript", cacheControl: "no-store" })],
    ["Cache-Control: private", response({ contentType: "application/javascript", cacheControl: "private, max-age=60" })],
    ["wrong content type for the extension", response({ contentType: "application/json" })],
    ["no content type", response({})],
  ];
  for (const [label, res] of cases) {
    const h = load();
    h.setFetch(async () => res);
    const result = await dispatchFetch(h, request("/assets/index-AAAAAAAA.js"));
    assert.equal(result.handled, true, label);
    assert.deepEqual(allCachedUrls(h), [], label);
  }
});

test("image and style allowlisted assets are cached with their own content types", async () => {
  const h = load();
  h.setFetch(async () => response({ contentType: "image/jpeg" }));
  await dispatchFetch(h, request("/assets/Dark_Mode-CCCCCCCC.jpg", { destination: "image" }));
  h.setFetch(async () => response({ contentType: "text/css" }));
  await dispatchFetch(h, request("/assets/index-BBBBBBBB.css", { destination: "style" }));
  assert.deepEqual(allCachedUrls(h).sort(), [`${ORIGIN}/assets/Dark_Mode-CCCCCCCC.jpg`, `${ORIGIN}/assets/index-BBBBBBBB.css`]);
});

test("the static cache is bounded", async () => {
  const names = Array.from({ length: 130 }, (_, i) => `/assets/chunk-${String(i).padStart(8, "0")}.js`);
  const h = load("0123456789abcdef", names);
  h.setFetch(async () => response({ contentType: "text/javascript" }));
  for (const name of names) await dispatchFetch(h, request(name));
  const cached = allCachedUrls(h);
  assert.equal(cached.length, 120);
  assert.ok(!cached.includes(`${ORIGIN}${names[0]}`), "oldest entries are evicted first");
  assert.ok(cached.includes(`${ORIGIN}${names[129]}`));
});

test("navigations are network-only and never stored; a network failure shows the offline page", async () => {
  const h = load();
  const installEvent = { waitUntil: (p: Promise<unknown>) => { installEvent.p = p; }, p: undefined as Promise<unknown> | undefined };
  h.setFetch(async () => response({ contentType: "text/html; charset=utf-8" }));
  h.handlers.install(installEvent);
  await installEvent.p;
  assert.deepEqual([...h.store.keys()], ["mpa-shell-0123456789abcdef"]);
  assert.deepEqual([...h.store.get("mpa-shell-0123456789abcdef")!.keys()], ["/offline.html"]);

  const nav = request("/dashboard/mpas", { mode: "navigate", destination: "document" });
  const online = response({ contentType: "text/html" });
  h.setFetch(async () => online);
  const ok = await dispatchFetch(h, nav);
  assert.equal(ok.response, online, "online navigations pass straight through");
  assert.equal([...h.store.get("mpa-shell-0123456789abcdef")!.keys()].length, 1, "the page that was navigated to is not stored");

  h.setFetch(async () => { throw new TypeError("Failed to fetch"); });
  const offline = await dispatchFetch(h, nav);
  assert.equal(offline.handled, true);
  assert.equal(offline.response.headers.get("content-type"), "text/html; charset=utf-8");
  assert.deepEqual(allCachedUrls(h), []);
});

test("install does not skip waiting; activate removes only superseded offline-page caches; update waits for the user's message", async () => {
  const h = load("1111111111111111");
  h.store.set("mpa-shell-0000000000000000", new Map());
  h.store.set("mpa-shell-1111111111111111", new Map());
  h.store.set("mpa-static-v1", new Map([["https://mpa.example/assets/index-AAAAAAAA.js", {}]]));
  h.store.set("someone-elses-cache", new Map());
  const installEvent = { waitUntil: (p: Promise<unknown>) => { installEvent.p = p; }, p: undefined as Promise<unknown> | undefined };
  h.setFetch(async () => response({ contentType: "text/html" }));
  h.handlers.install(installEvent);
  await installEvent.p;
  assert.equal(h.skipWaitingCalls, 0, "install never skips waiting");
  const activateEvent = { waitUntil: (p: Promise<unknown>) => { activateEvent.p = p; }, p: undefined as Promise<unknown> | undefined };
  h.handlers.activate(activateEvent);
  await activateEvent.p;
  assert.deepEqual([...h.store.keys()].sort(), ["mpa-shell-1111111111111111", "mpa-static-v1", "someone-elses-cache"]);

  h.handlers.message({ data: { type: "unknown" } });
  h.handlers.message({ data: null });
  assert.equal(h.skipWaitingCalls, 0);
  h.handlers.message({ data: { type: "SKIP_WAITING" } });
  assert.equal(h.skipWaitingCalls, 1);
});

test("GET_VERSION answers with the baked-in build identifier", async () => {
  const h = load("fedcba9876543210");
  const replies: unknown[] = [];
  h.handlers.message({ data: { type: "GET_VERSION" }, ports: [{ postMessage: (m: unknown) => replies.push(m) }] });
  assert.equal(JSON.stringify(replies), JSON.stringify([{ type: "VERSION", buildId: "fedcba9876543210" }])); // objects built inside the vm have another realm's prototype
});

test("the worker source never touches credentials, storage or request bodies", () => {
  const code = template.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/.*$/gm, ""); // comments may name what the worker avoids
  for (const forbidden of [/sessionStorage/, /localStorage/, /\.json\(\)/, /\.text\(\)/, /\.formData\(\)/, /clients\.claim/, /\bindexedDB\b/, /document\.cookie/]) {
    assert.doesNotMatch(code, forbidden);
  }
  // `skipWaiting` is only reachable from the message handler (the user's confirmation), never at install/activate
  const occurrences = code.match(/skipWaiting\(\)/g) ?? [];
  assert.equal(occurrences.length, 1);
});
