import assert from "node:assert/strict";
import { createServer as createHttpServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import test, { after, before } from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { build } from "vite";
import { REFRESH_TOKEN_STORAGE_KEY, WELCOME_SEEN_STORAGE_KEY } from "../api/tokenStore.ts";
import { PUBLIC_WELCOME_STORAGE_KEY } from "../lib/publicWelcome.ts";

/**
 * PWA two-build update regression (Playwright Chromium, production builds, localhost = secure context).
 *
 *   node --test --experimental-strip-types src/app/pages/Pwa.update.browser.test.ts
 *
 * It builds the real app twice (Build A, then Build B with a genuinely different application asset: a test-only plugin appends a different marker to
 * main.tsx and Reports.tsx), serves each from a small host that behaves like a static host (SPA fallback, no-cache sw.js / version.json, immutable
 * /assets/, a deployment REPLACES the previous build's files), mocks the (cross-origin) API, and drives real tabs through the update.
 * Builds go to a temp directory; the project's dist/ is not touched.
 */

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,accept,content-type", "access-control-allow-methods": "GET,POST,OPTIONS" };
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

let work = "";
let browser: Browser;
let host: Host;
const dirs = { A: "", B: "" };
const SESSION = { [REFRESH_TOKEN_STORAGE_KEY]: "pwa-refresh", [WELCOME_SEEN_STORAGE_KEY]: "1", [PUBLIC_WELCOME_STORAGE_KEY]: "1" };

interface Host { origin: string; setRoot: (root: string) => void; close: () => Promise<void> }

function startHost(initialRoot: string): Promise<Host> {
  let root = initialRoot;
  const server: Server = createHttpServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    const file = resolve(root, `.${path}`);
    const inside = file === root || file.startsWith(root + sep);
    const exists = inside && existsSync(file) && statSync(file).isFile();
    if (exists) {
      const headers: Record<string, string> = { "content-type": MIME[extname(file)] ?? "application/octet-stream" };
      headers["cache-control"] = path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
      res.writeHead(200, headers);
      res.end(readFileSync(file));
    } else if (path.startsWith("/assets/")) {
      res.writeHead(404, { "content-type": "text/plain" }); // a deployment removed the previous build's file
      res.end("not found");
    } else {
      res.writeHead(200, { "content-type": MIME[".html"], "cache-control": "no-cache" }); // SPA fallback
      res.end(readFileSync(join(root, "index.html")));
    }
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    done({ origin: `http://127.0.0.1:${address.port}`, setRoot: (next) => { root = next; }, close: () => new Promise((closed) => server.close(() => closed())) });
  }));
}

async function buildApp(outDir: string, marker: string) {
  // The production API-URL guard needs a configured value; pin a loopback one so this test never depends on (or reads) the developer's .env.local.
  const previous = process.env.VITE_API_BASE_URL;
  process.env.VITE_API_BASE_URL = "http://127.0.0.1:8000/api/v1";
  try {
    await runBuild(outDir, marker);
  } finally {
    if (previous === undefined) delete process.env.VITE_API_BASE_URL;
    else process.env.VITE_API_BASE_URL = previous;
  }
}

async function runBuild(outDir: string, marker: string) {
  await build({
    configFile: resolve(process.cwd(), "vite.config.ts"),
    logLevel: "error",
    build: { outDir, emptyOutDir: true },
    plugins: [{
      name: `pwa-test-marker-${marker}`,
      enforce: "pre",
      transform(code, id) {
        const file = id.split("?")[0].replace(/\\/g, "/");
        if (file.endsWith("/src/main.tsx")) return { code: `${code}\nwindow.__BUILD_MARK__ = ${JSON.stringify(marker)};\n`, map: null };
        if (file.endsWith("/src/app/pages/Reports.tsx")) return { code: `${code}\n;(globalThis as Record<string, unknown>).__REPORTS_MARK__ = ${JSON.stringify(marker)};\n`, map: null };
        return null;
      },
    }],
  });
}

before(async () => {
  work = mkdtempSync(join(tmpdir(), "mpa-pwa-"));
  dirs.A = join(work, "A");
  dirs.B = join(work, "B");
  await buildApp(dirs.A, "A");
  await buildApp(dirs.B, "B");
  host = await startHost(dirs.A);
  browser = await chromium.launch({ headless: true });
}, { timeout: 600_000 });

after(async () => {
  await browser?.close();
  await host?.close();
  if (work) rmSync(work, { recursive: true, force: true });
});

const versionOf = (dir: string) => (JSON.parse(readFileSync(join(dir, "version.json"), "utf8")) as { buildId: string }).buildId;
const allowlistOf = (dir: string): string[] => JSON.parse(/const ASSET_ALLOWLIST = (\[.*\]);/.exec(readFileSync(join(dir, "sw.js"), "utf8"))![1]);

async function openContext(options: { serviceWorkers?: "allow" | "block" } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: options.serviceWorkers ?? "allow" });
  const apiCalls: string[] = [];
  await context.route("**/api/v1/**", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") { await route.fulfill({ status: 204, headers: CORS }); return; }
    const url = new URL(request.url());
    apiCalls.push(`${request.method()} ${url.pathname}`);
    let status = 200;
    let body: unknown = { detail: "Not found." };
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "pwa-access", refresh: "pwa-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "pwa@example.test", name: "PWA Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/notifications/")) body = { count: 0, next: null, previous: null, results: [], unread_count: 0, unreadCount: 0 };
    else if (url.pathname.endsWith("/approvals/") || url.pathname.endsWith("/mpas/")) body = { count: 0, next: null, previous: null, results: [] };
    else status = 404;
    await route.fulfill({ status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(body) });
  });
  return { context, apiCalls };
}

/** Opens a tab on the current host build with an authenticated-looking session set ONCE (not on every load), so a reload proves what it preserves. */
async function openTab(context: BrowserContext, path = "/dashboard") {
  const page = await context.newPage();
  const loads = { count: 0 };
  page.on("load", () => { loads.count += 1; });
  await page.goto(`${host.origin}/offline.html`); // same-origin static page: lets us seed sessionStorage before the app starts
  await page.evaluate((seed) => { for (const [key, value] of Object.entries(seed)) sessionStorage.setItem(key, value); }, SESSION);
  await page.goto(`${host.origin}${path}`);
  await page.locator("header").first().waitFor();
  await page.locator("main").first().waitFor();
  await page.evaluate(async () => { await navigator.serviceWorker?.ready; });
  return { page, loads };
}

/** First load installs the worker but does not control the page (no clients.claim); one reload puts the page under the worker. */
async function controlled(page: Page, loads: { count: number }) {
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await page.reload();
    await page.locator("header").first().waitFor();
  }
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  return loads;
}

const sessionSnapshot = (page: Page) => page.evaluate(() => Object.fromEntries(Object.keys(sessionStorage).sort().map((key) => [key, sessionStorage.getItem(key)])));
const loadedBuild = (page: Page) => page.evaluate(() => document.querySelector('meta[name="mpa-build"]')?.getAttribute("content"));
const mark = (page: Page) => page.evaluate(() => (window as unknown as { __BUILD_MARK__?: string }).__BUILD_MARK__);
const checkNow = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
const cachedRequests = (page: Page) => page.evaluate(async () => {
  const result: Record<string, string[]> = {};
  for (const name of await caches.keys()) result[name] = (await (await caches.open(name)).keys()).map((request) => new URL(request.url).pathname);
  return result;
});
const controllerBuild = (page: Page) => page.evaluate(() => new Promise<string>((done) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = (event) => done(event.data.buildId);
  navigator.serviceWorker.controller!.postMessage({ type: "GET_VERSION" }, [channel.port2]);
}));

function assertCachesAreSafe(cached: Record<string, string[]>, allowed: string[], label: string) {
  for (const [name, paths] of Object.entries(cached)) {
    assert.match(name, /^mpa-(static-v1|shell-[0-9a-f]{16})$/, `${label}: unexpected cache ${name}`);
    for (const path of paths) {
      const ok = name.startsWith("mpa-shell-") ? path === "/offline.html" : allowed.includes(path);
      assert.ok(ok, `${label}: ${path} must not be in ${name}`);
      // Hashed static code chunks are named after their module (incidents-<hash>.js, researchClients-<hash>.js): their NAME is not a private URL.
      if (!path.startsWith("/assets/")) assert.doesNotMatch(path, /\/api\/|\/auth|\/research|\/incidents|\/approvals|\/users|\/audit|token|otp/i, `${label}: private-looking URL cached`);
    }
  }
}

const bothBuildsExist = () => assert.notEqual(versionOf(dirs.A), versionOf(dirs.B), "Build B really differs from Build A");

test("build integrity: sw.js, version.json, index.html meta and the allowlist agree for each build, and B differs from A", () => {
  bothBuildsExist();
  for (const dir of [dirs.A, dirs.B]) {
    const id = versionOf(dir);
    assert.match(id, /^[0-9a-f]{16}$/);
    assert.ok(readFileSync(join(dir, "sw.js"), "utf8").includes(`const BUILD_ID = "${id}";`), "sw.js carries the build id");
    assert.ok(readFileSync(join(dir, "index.html"), "utf8").includes(`<meta name="mpa-build" content="${id}" />`), "index.html carries the build id");
    const files = readdirSync(join(dir, "assets")).map((name) => `/assets/${name}`);
    const allowed = allowlistOf(dir);
    for (const file of files) assert.ok(allowed.includes(file), `${file} is allowlisted`);
    assert.ok(allowed.every((path) => path.startsWith("/icons/") || files.includes(path)), "allowlist holds only this build's files and icons");
    assert.ok(!existsSync(join(dir, "sw.js.map")));
  }
  assert.notEqual(readFileSync(join(dirs.A, "sw.js"), "utf8"), readFileSync(join(dirs.B, "sw.js"), "utf8"), "sw.js bytes change when application assets change");
});

test("installability and offline launch (Build A)", { timeout: 180_000 }, async () => {
  host.setRoot(dirs.A);
  const { context } = await openContext();
  const { page, loads } = await openTab(context);
  await controlled(page, loads);
  const cdp = await context.newCDPSession(page);
  const manifest = await cdp.send("Page.getAppManifest");
  assert.deepEqual(manifest.errors, [], "manifest parses without errors");
  const installability = await cdp.send("Page.getInstallabilityErrors");
  assert.deepEqual(installability.installabilityErrors, [], "Chromium reports no installability errors");
  assert.equal(await page.evaluate(() => document.querySelector('meta[name="theme-color"]')?.getAttribute("content")), "#071521");
  const cached = await cachedRequests(page);
  assert.ok(Object.values(cached).flat().includes("/offline.html"));

  // the browser/OS chrome colour follows the theme at runtime (another tab changes the preference; this tab reacts through the storage event)
  const themeColor = () => page.evaluate(() => document.querySelector('meta[name="theme-color"]')?.getAttribute("content"));
  const other = await context.newPage();
  await other.goto(`${host.origin}/offline.html`);
  await other.evaluate(() => localStorage.setItem("mpa-theme", "light"));
  await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "light");
  assert.equal(await themeColor(), "#e4eff5", "Light canvas");
  await other.evaluate(() => localStorage.setItem("mpa-theme", "dark"));
  await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "dark");
  assert.equal(await themeColor(), "#071521", "Dark canvas");
  await other.close();

  await context.setOffline(true);
  await page.goto(`${host.origin}/dashboard/mpas`);
  assert.match(await page.locator("h1").innerText(), /offline/i);
  assert.match(await page.locator("main").innerText(), /needs an internet connection/);
  await context.setOffline(false);
  await context.close();
});

test("two-build update: Build A tab detects Build B, prompts without reloading, reloads only on confirmation, keeps session and private data out of caches", { timeout: 300_000 }, async () => {
  host.setRoot(dirs.A);
  const { context, apiCalls } = await openContext();
  const { page, loads } = await openTab(context);
  await controlled(page, loads);
  const A = versionOf(dirs.A);
  const B = versionOf(dirs.B);

  // 2: Build A is loaded and its worker registered and in control
  assert.equal(await mark(page), "A");
  assert.equal(await loadedBuild(page), A);
  assert.equal(await controllerBuild(page), A);
  assert.ok(apiCalls.some((call) => call.includes("/auth/")), "the authenticated session really talked to the API");
  const cachedA = await cachedRequests(page);
  assert.ok((cachedA["mpa-static-v1"] ?? []).length > 0, "hashed static assets really are cached (so the safety assertions below are not vacuous)");
  assertCachesAreSafe(cachedA, allowlistOf(dirs.A), "Build A");

  // an in-progress form and a page sentinel: neither may be lost by detection
  await page.evaluate(() => {
    (window as unknown as { __alive: number }).__alive = 1;
    const input = document.createElement("input");
    input.id = "probe";
    input.setAttribute("aria-label", "probe");
    document.body.appendChild(input);
  });
  await page.fill("#probe", "unsaved draft text");
  const sessionBefore = await sessionSnapshot(page);
  assert.equal(sessionBefore[REFRESH_TOKEN_STORAGE_KEY], "pwa-refresh");
  const loadsBefore = loads.count;

  // 3: deploy Build B (a real changed asset) and let the open Build A tab check
  host.setRoot(dirs.B);
  await checkNow(page);

  // 4 + 5: the tab detects it through BOTH the waiting worker and the version file, and prompts without reloading
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.waiting != null, undefined, { timeout: 20_000 });
  const prompt = page.getByText("A new version is available.");
  await prompt.waitFor({ timeout: 20_000 });
  await page.getByRole("button", { name: "Reload" }).waitFor();
  await page.waitForTimeout(1_500); // nothing may reload on its own
  assert.equal(await page.evaluate(() => (window as unknown as { __alive?: number }).__alive), 1, "the page was not reloaded");
  assert.equal(await page.inputValue("#probe"), "unsaved draft text", "unsaved input survived detection");
  assert.equal(loads.count, loadsBefore, "no navigation happened");
  assert.equal(await mark(page), "A");
  assert.deepEqual(await sessionSnapshot(page), sessionBefore, "session storage untouched by detection");
  assertCachesAreSafe(await cachedRequests(page), [...allowlistOf(dirs.A), ...allowlistOf(dirs.B)], "after detection");

  // 6: reload happens only after the user confirms
  await page.getByRole("button", { name: "Reload" }).click();
  await page.waitForFunction(() => (window as unknown as { __BUILD_MARK__?: string }).__BUILD_MARK__ === "B", undefined, { timeout: 30_000 });
  await page.locator("header").first().waitFor();
  assert.equal(loads.count, loadsBefore + 1, "exactly one reload, after the click");
  assert.equal(await page.evaluate(() => (window as unknown as { __alive?: number }).__alive), undefined, "it is a genuinely new page");
  assert.equal(await loadedBuild(page), B);

  // 7: nothing private or unexpected in Cache Storage (after the update too)
  const afterCaches = await cachedRequests(page);
  assertCachesAreSafe(afterCaches, [...allowlistOf(dirs.A), ...allowlistOf(dirs.B)], "after update");
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  assert.equal(await controllerBuild(page), B, "the new worker is in control and reports Build B");
  const swText = await (await context.request.get(`${host.origin}/sw.js`)).text();
  assert.ok(swText.includes(`const BUILD_ID = "${B}";`));
  assert.equal(JSON.stringify(await (await context.request.get(`${host.origin}/version.json`)).json()), JSON.stringify({ buildId: B }));

  // 8: session and welcome behaviour: all three storage entries are exactly as before, the shell is usable (no welcome overlay blocking it)
  assert.deepEqual(await sessionSnapshot(page), sessionBefore, "session and welcome flags preserved across the reload");
  assert.equal(await page.locator("main").first().evaluate((element) => Boolean(element.closest("[inert]"))), false, "the shell is not made inert by a welcome replay");
  assert.equal(await page.getByText("A new version is available.").count(), 0, "prompt is gone after updating");
  await context.close();
});

test("an open old tab that needs a removed lazy chunk shows a recoverable message, never auto-reloads, and keeps unsaved input", { timeout: 300_000 }, async () => {
  host.setRoot(dirs.A);
  const { context } = await openContext();
  const { page, loads } = await openTab(context, "/dashboard");
  await controlled(page, loads);
  assert.equal(await mark(page), "A");
  await page.evaluate(() => {
    (window as unknown as { __alive: number }).__alive = 1;
    const input = document.createElement("input");
    input.id = "probe";
    input.setAttribute("aria-label", "probe");
    document.body.appendChild(input);
  });
  await page.fill("#probe", "draft in old tab");
  const loadsBefore = loads.count;

  host.setRoot(dirs.B); // the deployment replaced the files; A's never-loaded Reports chunk is gone and was never in any cache
  const link = page.locator('a[href="/dashboard/reports"]').first();
  await link.waitFor();
  await link.click();

  await page.getByTestId("chunk-error").waitFor({ timeout: 20_000 });
  await page.getByText("This page needs the latest version to continue.").waitFor();
  await page.waitForTimeout(1_500);
  assert.equal(loads.count, loadsBefore, "no automatic reload");
  assert.equal(await page.evaluate(() => (window as unknown as { __alive?: number }).__alive), 1);
  assert.equal(await page.inputValue("#probe"), "draft in old tab", "unsaved input is not discarded");
  assert.equal(await page.locator("header").first().isVisible(), true, "the shell stays usable");

  await page.getByTestId("chunk-error").getByRole("button", { name: "Reload" }).click();
  await page.waitForFunction(() => (window as unknown as { __BUILD_MARK__?: string }).__BUILD_MARK__ === "B", undefined, { timeout: 30_000 });
  await page.locator("header").first().waitFor();
  assert.equal(loads.count, loadsBefore + 1);
  assert.equal((await sessionSnapshot(page))[REFRESH_TOKEN_STORAGE_KEY], "pwa-refresh");
  await context.close();
});

test("two tabs: accepting the update in one tab reloads only that tab; the other keeps its page and keeps its own prompt", { timeout: 300_000 }, async () => {
  host.setRoot(dirs.A);
  const { context } = await openContext();
  const first = await openTab(context);
  await controlled(first.page, first.loads);
  const second = await openTab(context);
  await controlled(second.page, second.loads);
  for (const [index, { page }] of [first, second].entries()) {
    await page.evaluate((n) => { (window as unknown as { __alive: number }).__alive = n; const input = document.createElement("input"); input.id = "probe"; input.setAttribute("aria-label", "probe"); document.body.appendChild(input); }, index + 1);
    await page.fill("#probe", `draft ${index + 1}`);
  }
  const secondLoads = second.loads.count;

  host.setRoot(dirs.B);
  await Promise.all([checkNow(first.page), checkNow(second.page)]);
  for (const { page } of [first, second]) await page.getByText("A new version is available.").waitFor({ timeout: 20_000 });

  await first.page.getByRole("button", { name: "Reload" }).click();
  await first.page.waitForFunction(() => (window as unknown as { __BUILD_MARK__?: string }).__BUILD_MARK__ === "B", undefined, { timeout: 30_000 });

  await second.page.waitForTimeout(2_000);
  assert.equal(second.loads.count, secondLoads, "the other tab did not reload");
  assert.equal(await second.page.evaluate(() => (window as unknown as { __alive?: number }).__alive), 2);
  assert.equal(await second.page.inputValue("#probe"), "draft 2");
  assert.equal(await mark(second.page), "A", "the other tab still runs Build A");
  await second.page.getByText("A new version is available.").waitFor({ timeout: 10_000 });

  await second.page.getByRole("button", { name: "Reload" }).click();
  await second.page.waitForFunction(() => (window as unknown as { __BUILD_MARK__?: string }).__BUILD_MARK__ === "B", undefined, { timeout: 30_000 });
  await context.close();
});

test("without a service worker the version file alone still detects the new build and the user confirms the reload", { timeout: 300_000 }, async () => {
  host.setRoot(dirs.A);
  const { context } = await openContext({ serviceWorkers: "block" });
  const { page, loads } = await (async () => {
    const tab = await context.newPage();
    const counter = { count: 0 };
    tab.on("load", () => { counter.count += 1; });
    await tab.goto(`${host.origin}/offline.html`);
    await tab.evaluate((seed) => { for (const [key, value] of Object.entries(seed)) sessionStorage.setItem(key, value); }, SESSION);
    await tab.goto(`${host.origin}/dashboard`);
    await tab.locator("header").first().waitFor();
    return { page: tab, loads: counter };
  })();
  assert.equal(await mark(page), "A");
  const loadsBefore = loads.count;
  host.setRoot(dirs.B);
  await checkNow(page);
  await page.getByText("A new version is available.").waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1_000);
  assert.equal(loads.count, loadsBefore);
  await page.getByRole("button", { name: "Reload" }).click();
  await page.waitForFunction(() => (window as unknown as { __BUILD_MARK__?: string }).__BUILD_MARK__ === "B", undefined, { timeout: 30_000 });
  await page.waitForLoadState("load");
  await page.locator("header").first().waitFor();
  assert.equal(loads.count, loadsBefore + 1);
  await context.close();
});
