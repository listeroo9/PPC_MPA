// Phase D1 runner: real Chromium (persistent profile, so a browser RESTART is real) against a static site whose rule
// `/api/*` -> `https://<echo>/api/*` forwards to echo.mjs. Synthetic values only.
//
//   node deploy/rewrite-compat/run-compat.mjs --site https://<static>.onrender.com --echo https://<echo>.onrender.com [--slow] [--out file.json]
//   Local harness self-test (NOT Render evidence):  node deploy/rewrite-compat/echo.mjs  (PORT=8790)  then
//   node deploy/rewrite-compat/run-compat.mjs --site http://localhost:8790 --echo http://localhost:8790
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : fallback; };
const SITE = (arg("site") || "").replace(/\/+$/, "");
const ECHO = (arg("echo") || "").replace(/\/+$/, "");
const SLOW = process.argv.includes("--slow");
const OUT = arg("out", "compat-results.json");
if (!SITE || !ECHO) { console.error("usage: --site <static origin> --echo <echo origin> [--slow] [--out file]"); process.exit(2); }
const require = createRequire(new URL("../../package.json", import.meta.url)); // Playwright from the main repo's node_modules
const { chromium } = require("playwright");

const results = [];
const record = (id, title, verdict, evidence) => { results.push({ id, title, verdict, evidence }); console.log(`${verdict.padEnd(4)} ${id} ${title}`); };
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const p90 = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * 0.9))]; };
const siteHost = new URL(SITE).hostname;

// wake both services (free instances spin down)
for (const origin of [ECHO, SITE]) {
  for (let i = 0; i < 40; i += 1) { try { const r = await fetch(`${origin}/api/compat/echo/wake`); if (r.ok) break; } catch {} await sleep(3000); }
}

const profile = mkdtempSync(join(tmpdir(), "rewrite-compat-"));
let ctx = await chromium.launchPersistentContext(profile, { headless: true });
let page = ctx.pages()[0] || await ctx.newPage();
await page.goto(`${SITE}/`);
const inPage = (pg, fn, a) => pg.evaluate(fn, a);
const browserFetch = (pg, path, init = {}) => inPage(pg, async ({ path, init }) => {
  const t = performance.now();
  const r = await fetch(path, init);
  const text = await r.text();
  let body = null; try { body = JSON.parse(text); } catch {}
  return { status: r.status, redirected: r.redirected, url: r.url, ms: Math.round(performance.now() - t), headers: Object.fromEntries(r.headers.entries()), body };
}, { path, init });
// The whole jar filtered by host: ctx.cookies(url) would also filter by PATH and miss cookies scoped to /api/compat/.
const siteJar = async () => (await ctx.cookies()).filter((c) => c.domain === siteHost || c.domain === `.${siteHost}`);
const cookieNames = async () => (await siteJar()).map((c) => c.name).sort();

try {
  // 1. wildcard path + query
  {
    const path = "/api/compat/echo/a/b/c.d/?x=1&y=two%20words&slash=%2F&multi=1&multi=2&empty=";
    const r = await browserFetch(page, path);
    const ok = r.status === 200 && !r.redirected && r.body?.path === "/api/compat/echo/a/b/c.d/" && r.body?.rawQuery === path.slice(path.indexOf("?")) && new URL(r.url).origin === SITE;
    record("1", "wildcard path and query forwarding", ok ? "PASS" : "FAIL", { requested: path, echoedPath: r.body?.path, echoedQuery: r.body?.rawQuery, redirected: r.redirected, finalUrl: r.url });
  }
  // 2. methods + JSON bodies
  {
    const rows = [];
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      const payload = method === "GET" ? undefined : JSON.stringify({ method, nonce: randomBytes(6).toString("hex"), nested: { list: [1, 2, 3], text: "ñ ✓" } });
      const r = await browserFetch(page, "/api/compat/echo/methods", { method, headers: payload ? { "Content-Type": "application/json" } : {}, body: payload });
      rows.push({ method, status: r.status, echoedMethod: r.body?.method, bodyIntact: payload ? r.body?.bodySha256 === sha(Buffer.from(payload)) : r.body?.bodyBytes === 0, contentType: r.body?.headers?.["content-type"] ?? null });
    }
    record("2", "GET/POST/PUT/PATCH/DELETE + JSON bodies", rows.every((x) => x.status === 200 && x.echoedMethod === x.method && x.bodyIntact) ? "PASS" : "FAIL", rows);
  }
  // 3. Authorization, custom header, Origin
  {
    const r = await browserFetch(page, "/api/compat/echo/headers", { method: "POST", headers: { Authorization: "Bearer synthetic-compat-token", "X-PPC-Auth": "1", "Content-Type": "application/json" }, body: "{}" });
    const h = r.body?.headers || {};
    const ok = h.authorization === "Bearer synthetic-compat-token" && h["x-ppc-auth"] === "1" && h.origin === SITE;
    record("3", "Authorization, custom X-PPC-Auth and Origin forwarded", ok ? "PASS" : "FAIL", { authorization: h.authorization ?? null, xPpcAuth: h["x-ppc-auth"] ?? null, origin: h.origin ?? null, expectedOrigin: SITE });
  }
  // 4. Set-Cookie delivery + browser acceptance (first-party, HttpOnly, Secure, SameSite=Strict, host-only, path-scoped)
  {
    let setCookieCount = null;
    const listener = async (resp) => { if (resp.url().endsWith("/api/compat/cookie/set")) setCookieCount = (await resp.headersArray()).filter((x) => x.name.toLowerCase() === "set-cookie").length; };
    page.on("response", listener);
    const r = await browserFetch(page, "/api/compat/cookie/set", { method: "POST", headers: { "X-PPC-Auth": "1" } });
    await sleep(300); page.off("response", listener);
    const jar = await siteJar();
    const want = ["__Secure-compat_refresh", "__Secure-compat_session"];
    const found = want.map((n) => jar.find((c) => c.name === n) || null);
    const attrsOk = found.every((c) => c && c.httpOnly && c.secure && c.sameSite === "Strict" && c.path === "/api/compat/" && c.domain === siteHost);
    const docCookie = await inPage(page, () => document.cookie);
    const echo = await browserFetch(page, "/api/compat/echo/after-set");
    const sent = echo.body?.headers?.cookie || "";
    const ok = r.status === 200 && setCookieCount === 2 && attrsOk && !docCookie.includes("compat") && want.every((n) => sent.includes(n));
    record("4", "Set-Cookie delivered; first-party HttpOnly/Secure/SameSite=Strict cookie accepted and sent back", ok ? "PASS" : "FAIL", {
      status: r.status, setCookieHeadersSeenByBrowser: setCookieCount,
      cookies: found.map((c) => c && { name: c.name, domain: c.domain, path: c.path, httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite, persistent: c.expires > 0 }),
      visibleToJavaScript: docCookie.includes("compat"), cookieHeaderOnNextRequest: sent ? sent.replace(/=synthetic-[0-9a-f]+/g, "=<synthetic>") : null,
    });
  }
  // 5. persistence: reload, new tab, tab closed, browser restart
  {
    await page.reload();
    const afterReload = (await browserFetch(page, "/api/compat/echo/reload")).body?.headers?.cookie || "";
    const tab = await ctx.newPage(); await tab.goto(`${SITE}/`); await page.close(); page = tab;
    const afterNewTab = (await browserFetch(page, "/api/compat/echo/newtab")).body?.headers?.cookie || "";
    await ctx.close();
    ctx = await chromium.launchPersistentContext(profile, { headless: true });
    page = ctx.pages()[0] || await ctx.newPage(); await page.goto(`${SITE}/`);
    const afterRestart = (await browserFetch(page, "/api/compat/echo/restart")).body?.headers?.cookie || "";
    const has = (s, n) => s.includes(n);
    const ok = has(afterReload, "compat_refresh") && has(afterNewTab, "compat_refresh") && has(afterRestart, "compat_refresh");
    record("5", "persistent cookie survives reload, tab closure and browser restart", ok ? "PASS" : "FAIL", {
      reload: { persistent: has(afterReload, "compat_refresh"), session: has(afterReload, "compat_session") },
      newTabAfterOriginalClosed: { persistent: has(afterNewTab, "compat_refresh"), session: has(afterNewTab, "compat_session") },
      browserRestart: { persistent: has(afterRestart, "compat_refresh"), session: has(afterRestart, "compat_session"), note: "a session cookie (no Max-Age) is expected to be gone after a restart" },
    });
  }
  // 6. clearing through the rewritten endpoint
  {
    const r = await browserFetch(page, "/api/compat/cookie/clear", { method: "POST", headers: { "X-PPC-Auth": "1" } });
    const left = (await cookieNames()).filter((n) => n.includes("compat"));
    const sent = (await browserFetch(page, "/api/compat/echo/after-clear")).body?.headers?.cookie || "";
    record("6", "cookie cleared via rewritten endpoint (Max-Age=0)", r.status === 200 && left.length === 0 && !sent.includes("compat") ? "PASS" : "FAIL", { status: r.status, cookiesLeftInJar: left, cookieHeaderAfterClear: sent || null });
  }
  // 7. status codes, Retry-After, Cache-Control, redirects
  {
    const rows = [];
    for (const code of [200, 201, 204, 400, 401, 403, 404, 409, 413, 429, 500, 502, 503]) {
      const r = await browserFetch(page, `/api/compat/status/${code}`);
      rows.push({ code, got: r.status, retryAfter: r.headers["retry-after"] ?? null, cacheControl: r.headers["cache-control"] ?? null });
    }
    const statusOk = rows.every((x) => x.got === x.code);
    const retryOk = rows.filter((x) => x.code === 429 || x.code === 503).every((x) => x.retryAfter === "7");
    const ccOk = rows.filter((x) => x.code !== 204).every((x) => (x.cacheControl || "").includes("no-store"));
    // redirects: raw Location as delivered through the proxy (Node, no follow)
    const rel = await fetch(`${SITE}/api/compat/status/302?to=/api/compat/echo/redirected`, { redirect: "manual" });
    const abs = await fetch(`${SITE}/api/compat/status/302?to=${encodeURIComponent(`${ECHO}/api/compat/echo/redirected`)}`, { redirect: "manual" });
    record("7", "status codes, Retry-After and Cache-Control preserved", statusOk && retryOk && ccOk ? "PASS" : "FAIL", {
      rows, redirectLocation: { relative: rel.headers.get("location"), absoluteToUpstream: abs.headers.get("location"), note: "absolute upstream Locations would leave the site origin; Django APPEND_SLASH uses relative paths" },
    });
  }
  // 8. CDN caching of proxied responses (Node: no browser HTTP cache involved)
  {
    const rows = {};
    for (const mode of ["no-store", "private", "none", "public"]) {
      const ns = []; const hdrs = [];
      for (let i = 0; i < 3; i += 1) {
        const r = await fetch(`${SITE}/api/compat/cache/${mode}`);
        ns.push((await r.json()).n);
        hdrs.push(Object.fromEntries([...r.headers.entries()].filter(([k]) => /cache|age|cf-|x-render|via|server/i.test(k))));
        await sleep(800);
      }
      rows[mode] = { counters: ns, servedFromCache: new Set(ns).size < ns.length, cacheHeaders: hdrs };
    }
    const ok = !rows["no-store"].servedFromCache && !rows.private.servedFromCache;
    record("8", "no-store / private responses never served from CDN cache", ok ? "PASS" : "FAIL", { ...rows, note: "'public' is the control: if it IS cached, the CDN caches when allowed, so the no-store result is meaningful; 'none' shows default behaviour without Cache-Control" });
  }
  // 9. Host and proxy headers (via rewrite vs direct)
  {
    const pick = (h) => Object.fromEntries(Object.entries(h || {}).filter(([k]) => /^(host|origin|referer|x-forwarded-|forwarded|true-client-ip|cf-connecting-ip|cf-ray|x-real-ip|via|rndr-id|x-request-start|cdn-loop)/.test(k)));
    const spoof = { "X-Forwarded-For": "203.0.113.9", "X-Forwarded-Host": "evil.example" };
    const viaSite = await (await fetch(`${SITE}/api/compat/echo/fwd`, { headers: spoof })).json();
    const direct = await (await fetch(`${ECHO}/api/compat/echo/fwd`, { headers: spoof })).json();
    const viaBrowser = (await browserFetch(page, "/api/compat/echo/fwd-browser")).body;
    record("9", "Host and proxy headers as received upstream", "INFO", { viaRewrite: { ...pick(viaSite.headers), remoteAddress: viaSite.remoteAddress }, direct: { ...pick(direct.headers), remoteAddress: direct.remoteAddress }, viaRewriteFromBrowser: pick(viaBrowser?.headers), spoofSent: spoof });
  }
  // 10. latency + body-size limits (+ optional proxy timeout)
  {
    const lat = async (origin) => { const xs = []; for (let i = 0; i < 15; i += 1) { const t = performance.now(); await (await fetch(`${origin}/api/compat/echo/lat`)).text(); xs.push(Math.round(performance.now() - t)); } return { median: median(xs), p90: p90(xs), samples: xs }; };
    const latency = { direct: await lat(ECHO), viaRewrite: await lat(SITE) };
    const browserMs = []; for (let i = 0; i < 10; i += 1) browserMs.push((await browserFetch(page, "/api/compat/echo/lat-browser")).ms);
    latency.viaRewriteFromBrowser = { median: median(browserMs), p90: p90(browserMs) };
    const sizes = [];
    for (const [label, bytes] of [["1 MiB", 1 << 20], ["2 MiB (Django API_MAX_REQUEST_BYTES)", 2 * (1 << 20)], ["2 MiB + 1", 2 * (1 << 20) + 1], ["8 MiB", 8 * (1 << 20)]]) {
      const buf = randomBytes(bytes);
      try {
        const r = await fetch(`${SITE}/api/compat/size`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: buf });
        const j = await r.json().catch(() => null);
        sizes.push({ label, bytes, status: r.status, intact: j?.bodySha256 === sha(buf) });
      } catch (e) { sizes.push({ label, bytes, error: String(e).slice(0, 120) }); }
    }
    const timeouts = [];
    if (SLOW) for (const ms of [30_000, 60_000, 100_000]) {
      const t = performance.now();
      try { const r = await fetch(`${SITE}/api/compat/delay/${ms}`); timeouts.push({ delayMs: ms, status: r.status, tookMs: Math.round(performance.now() - t) }); }
      catch (e) { timeouts.push({ delayMs: ms, error: String(e).slice(0, 120), tookMs: Math.round(performance.now() - t) }); }
    }
    const bodyOk = sizes.filter((s) => s.bytes <= 2 * (1 << 20)).every((s) => s.status === 200 && s.intact);
    record("10", "latency and request-body size up to Django's 2 MiB limit", bodyOk ? "PASS" : "FAIL", { latency, sizes, timeouts: SLOW ? timeouts : "run with --slow to measure proxy timeouts" });
  }
} finally {
  await ctx.close().catch(() => {});
  rmSync(profile, { recursive: true, force: true });
}
writeFileSync(OUT, JSON.stringify({ site: SITE, echo: ECHO, ranAt: new Date().toISOString(), results }, null, 2));
const fails = results.filter((r) => r.verdict === "FAIL").length;
console.log(`\n${results.length} checks, ${fails} FAIL. Evidence: ${OUT}`);
process.exit(fails ? 1 : 0);
