/*
 * PPC MPA service worker (template). The build (scripts/vitePwaBuild.ts) fills the two placeholders below and emits the result as /sw.js, so these
 * bytes change with every real deployment and browsers reliably install a new worker.
 *
 * Deliberately minimal and deny-by-default:
 *  - It only ever answers same-origin GET requests. Everything else (the cross-origin API, map tiles, any non-GET, any Authorization header) is
 *    left to the network untouched: no respondWith, no cache read, no cache write.
 *  - It caches ONLY exact static files named in this build's allowlist (hashed /assets/* and /icons/*.png), cache-first, bounded.
 *  - Navigations are network-only. If the network fails, the static offline page is shown; index.html and app data are never stored.
 *  - It never reads request bodies, cookies, tokens or sessionStorage, and never calls clients.claim(). A new worker waits until the user
 *    confirms the update in the page (SKIP_WAITING).
 */
"use strict";

const BUILD_ID = "__BUILD_ID__";
const ASSET_ALLOWLIST = __ASSET_ALLOWLIST__;

const STATIC_CACHE = "mpa-static-v1";
const SHELL_CACHE_PREFIX = "mpa-shell-";
const SHELL_CACHE = SHELL_CACHE_PREFIX + BUILD_ID;
const OFFLINE_URL = "/offline.html";
const MAX_STATIC_ENTRIES = 120;

const ALLOWED = new Set(ASSET_ALLOWLIST);
const DESTINATIONS = new Set(["script", "style", "font", "image"]);
const CONTENT_TYPES = {
  js: /javascript|ecmascript/i,
  mjs: /javascript|ecmascript/i,
  css: /^text\/css/i,
  woff: /font|octet-stream/i,
  woff2: /font|octet-stream/i,
  ttf: /font|octet-stream/i,
  otf: /font|octet-stream/i,
  png: /^image\//i,
  jpg: /^image\//i,
  jpeg: /^image\//i,
  webp: /^image\//i,
  avif: /^image\//i,
  gif: /^image\//i,
  svg: /^image\/svg/i,
};

function extensionOf(pathname) {
  const match = /\.([a-z0-9]+)$/i.exec(pathname);
  return match ? match[1].toLowerCase() : "";
}

/** True only for a same-origin, query-less GET of an exact allowlisted file requested as a script/style/font/image. */
function isCacheableRequest(request, url) {
  return (
    request.method === "GET" &&
    url.origin === self.location.origin &&
    url.search === "" &&
    ALLOWED.has(url.pathname) &&
    DESTINATIONS.has(request.destination) &&
    !request.headers.has("authorization") &&
    !request.headers.has("range")
  );
}

/** A response is stored only if it is a complete, same-origin, 200 file of the expected kind that the server did not mark private. */
function isStorableResponse(response, pathname) {
  if (!response || response.status !== 200 || response.type !== "basic") return false;
  const cacheControl = response.headers.get("cache-control") || "";
  if (/no-store|private/i.test(cacheControl)) return false;
  const contentType = response.headers.get("content-type") || "";
  if (/text\/html/i.test(contentType)) return false; // a host's SPA fallback answering for a missing file
  const expected = CONTENT_TYPES[extensionOf(pathname)];
  return Boolean(expected && expected.test(contentType));
}

async function trimStaticCache(cache) {
  const keys = await cache.keys();
  for (let index = 0; index < keys.length - MAX_STATIC_ENTRIES; index += 1) await cache.delete(keys[index]);
}

async function cacheFirst(request, url) {
  const cache = await caches.open(STATIC_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (isStorableResponse(response, url.pathname)) {
    try {
      await cache.put(request, response.clone());
      await trimStaticCache(cache);
    } catch (error) {
      // quota or a transient storage error: the response is still served from the network
    }
  }
  return response;
}

async function navigate(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const cache = await caches.open(SHELL_CACHE);
    const offline = await cache.match(OFFLINE_URL);
    if (offline) return offline;
    throw error;
  }
}

self.addEventListener("install", (event) => {
  // The one precached file is the static offline page. No skipWaiting: the user decides when to update.
  event.waitUntil(
    (async () => {
      const response = await fetch(new Request(OFFLINE_URL, { cache: "reload", credentials: "omit" }));
      const contentType = response.headers.get("content-type") || "";
      if (!response.ok || !/text\/html/i.test(contentType)) throw new Error("offline page unavailable");
      const cache = await caches.open(SHELL_CACHE);
      await cache.put(OFFLINE_URL, response);
    })(),
  );
});

self.addEventListener("activate", (event) => {
  // Remove only this worker family's superseded offline-page caches. The static cache is keyed by hashed URLs, so old and new builds coexist.
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.startsWith(SHELL_CACHE_PREFIX) && name !== SHELL_CACHE).map((name) => caches.delete(name)));
    })(),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (data.type === "GET_VERSION") {
    const reply = { type: "VERSION", buildId: BUILD_ID };
    if (event.ports && event.ports[0]) event.ports[0].postMessage(reply);
    else if (event.source) event.source.postMessage(reply);
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    event.respondWith(navigate(request));
    return;
  }
  if (isCacheableRequest(request, url)) event.respondWith(cacheFirst(request, url));
});
