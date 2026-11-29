import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium, type BrowserContext } from "playwright";
import { buildPreview, startPreview, type PreviewOptions } from "../../../scripts/pwaPreview.ts";

/**
 * Phase 2D-C: the production PWA served by the REAL preview workflow (scripts/pwaPreview.ts -> vite preview with the /api proxy).
 * Builds go to a temp folder, the port is a free one, the API is mocked in the browser (the proxy target is a closed port, so no
 * Django server is ever contacted) and every browser profile is disposable.
 */

const root = process.cwd();
const freePort = () => new Promise<number>((done) => {
  const server = createNetServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    server.close(() => done(typeof address === "object" && address ? address.port : 0));
  });
});
const marker = (name: string) => ({
  name: `pwa-preview-marker-${name}`,
  enforce: "pre" as const,
  transform(code: string, id: string) {
    return id.split("?")[0].replace(/\\/g, "/").endsWith("/src/main.tsx") ? { code: `${code}\nwindow.__BUILD_MARK__ = ${JSON.stringify(name)};\n`, map: null } : null;
  },
});

async function mockApi(context: BrowserContext, seen: string[]) {
  await context.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    seen.push(url.pathname);
    const body = url.pathname.endsWith("/public/mpas/") ? { count: 0, next: null, previous: null, results: [] } : { detail: "Not found." };
    await route.fulfill({ status: url.pathname.endsWith("/public/mpas/") ? 200 : 404, contentType: "application/json", headers: { "cache-control": "no-store" }, body: JSON.stringify(body) });
  });
}

test("preview workflow: manifest, worker, installability, offline fallback, no API caching, and a user-confirmed update", { timeout: 600_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), "mpa-pwa-preview-test-"));
  const options: PreviewOptions = { host: "127.0.0.1", port: await freePort(), apiTarget: `http://127.0.0.1:${await freePort()}`, build: true, outDir: join(work, "dist") };
  const base = `http://${options.host}:${options.port}`;
  const browser = await chromium.launch({ headless: true });
  let server = null as Awaited<ReturnType<typeof startPreview>> | null;
  try {
    await buildPreview(options, root, [marker("A")]);
    server = await startPreview(options, root);
    const context = await browser.newContext({ serviceWorkers: "allow" });
    const apiSeen: string[] = [];
    await mockApi(context, apiSeen);
    const page = await context.newPage();
    await page.goto(`${base}/view-map`, { waitUntil: "load" });

    // Manifest, icons and the compiled same-origin API base.
    const cdp = await context.newCDPSession(page);
    const manifest = await cdp.send("Page.getAppManifest");
    assert.deepEqual(manifest.errors, []);
    const parsed = JSON.parse(manifest.data!) as { display: string; start_url: string; scope: string; icons: Array<{ src: string; purpose: string }> };
    assert.deepEqual([parsed.display, parsed.start_url, parsed.scope], ["standalone", "/", "/"]);
    for (const icon of parsed.icons) assert.equal((await page.request.get(`${base}${icon.src}`)).headers()["content-type"], "image/png", icon.src);

    // Worker registers, activates and controls the page after a reload.
    const worker = await page.evaluate(async () => { const reg = await navigator.serviceWorker.ready; return { scope: reg.scope, state: reg.active?.state }; });
    assert.deepEqual(worker, { scope: `${base}/`, state: "activated" });
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), true);
    assert.deepEqual((await cdp.send("Page.getInstallabilityErrors")).installabilityErrors, [], "installable in Chromium");
    assert.ok(apiSeen.some((path) => path === "/api/v1/public/mpas/"), "the app calls the API on the preview's own origin");

    // No API response (or anything outside the allowlisted static files) is ever cached.
    const cached = await page.evaluate(async () => {
      const paths: string[] = [];
      for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) paths.push(new URL(request.url).pathname);
      return paths;
    });
    assert.ok(cached.length > 0);
    assert.deepEqual(cached.filter((path) => !path.startsWith("/assets/") && !path.startsWith("/icons/") && path !== "/offline.html"), [], "only static build files are cached");

    // Offline navigation shows the static offline page; back online the app loads again.
    await context.setOffline(true);
    await page.goto(`${base}/researchers`, { waitUntil: "load" });
    assert.equal(await page.title(), "Offline | PPC MPA");
    // offline.html reloads itself on the browser "online" event, so going back online starts its own navigation to /researchers.
    // Wait for that recovery instead of racing it with a second page.goto (which Chromium aborts with net::ERR_ABORTED).
    await context.setOffline(false);
    await page.waitForFunction(() => document.title !== "Offline | PPC MPA", undefined, { timeout: 60_000 });
    await page.waitForLoadState("load");
    assert.match(await page.title(), /Research Data Portal/);
    const buildA = await page.evaluate(() => document.querySelector('meta[name="mpa-build"]')?.getAttribute("content"));

    // A new preview build (B) on the same origin: the open tab prompts and reloads only on the user's confirmation.
    await server.close();
    server = null;
    await buildPreview(options, root, [marker("B")]);
    server = await startPreview(options, root);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.getByText("A new version is available.").waitFor({ timeout: 60_000 });
    assert.equal(await page.evaluate(() => (window as unknown as { __BUILD_MARK__?: string }).__BUILD_MARK__), "A", "no automatic reload");
    await page.getByRole("button", { name: "Reload" }).click();
    await page.waitForFunction(() => (window as unknown as { __BUILD_MARK__?: string }).__BUILD_MARK__ === "B", undefined, { timeout: 60_000 });
    const buildB = await page.evaluate(() => document.querySelector('meta[name="mpa-build"]')?.getAttribute("content"));
    assert.notEqual(buildB, buildA, "the confirmed reload runs the new build");
    await context.close();
  } finally {
    await server?.close();
    await browser.close();
    rmSync(work, { recursive: true, force: true });
  }
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const publicMpa = (n: number, name: string, lng: number) => {
  const geometry = { type: "Polygon", coordinates: [[[lng, 9.7], [lng + 0.04, 9.7], [lng + 0.04, 9.74], [lng, 9.74], [lng, 9.7]]] };
  return {
    id: uuid(n), name, mpa_type: "marine sanctuary", barangay: "Bacungan", status: "active", date_established: null, public_description: null, public_history: null, area_ha: 100, geometry,
    spatial_components: [{ id: uuid(100 + n), name: "Core", component_type: "zone", parent_component_id: null, display_order: 0, geometry }],
  };
};
const legal = (name: string) => ({
  state: "current", amendment: null,
  ordinance: {
    number: name, title: name, issuing_body: "City Council", legal_status: "active", date_enacted: null, effectivity_date: null, dates: [],
    rules: [{ id: uuid(201), type: "prohibited", label: "Fishing", description: `Rule of ${name}.`, icon_key: "no_fishing.png", scope_type: "entire_mpa", component_id: null, component_name: null, penalty_amount: null, penalty_currency: null }],
  },
});

test("public ordinance responses never enter Cache Storage or survive offline, pictograms still do, and protected API responses stay uncached", { timeout: 300_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), "mpa-pwa-ordinance-test-"));
  const options: PreviewOptions = { host: "127.0.0.1", port: await freePort(), apiTarget: `http://127.0.0.1:${await freePort()}`, build: true, outDir: join(work, "dist") };
  const base = `http://${options.host}:${options.port}`;
  const browser = await chromium.launch({ headless: true });
  let server = null as Awaited<ReturnType<typeof startPreview>> | null;
  try {
    await buildPreview(options, root, []);
    server = await startPreview(options, root);
    const context = await browser.newContext({ serviceWorkers: "allow", viewport: { width: 1440, height: 900 } });
    let offline = false;
    const asked: string[] = [];
    await context.route((url) => url.hostname !== "127.0.0.1", (route) => route.abort());
    await context.route("**/api/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (offline) return route.abort("internetdisconnected");
      if (path.endsWith("/ordinance/")) asked.push(path);
      const body = path.endsWith("/public/mpas/") ? [publicMpa(1, "Alpha Reserve", 118.4), publicMpa(2, "Bravo Reserve", 118.5)]
        : path === `/api/v1/public/mpas/${uuid(1)}/ordinance/` ? legal("ORD-ALPHA")
        : path === `/api/v1/public/mpas/${uuid(2)}/ordinance/` ? legal("ORD-BRAVO")
        : path.endsWith("/system-settings/public/") ? { publicMap: { showMpaInformation: true, showOrdinanceInformation: true, defaultBasemap: "street" } } : [];
      // The most permissive headers on purpose: the worker must refuse because of WHAT the request is, not only because of its headers.
      await route.fulfill({ status: 200, contentType: "application/json", headers: { "cache-control": "public, max-age=3600" }, body: JSON.stringify(body) });
    });
    const page = await context.newPage();
    const pick = (name: string) => page.locator("ul[aria-label='Marine protected areas'] button").filter({ hasText: name }).first().click();
    await page.goto(`${base}/view-map`, { waitUntil: "load" });
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await page.reload({ waitUntil: "load" });
    assert.equal(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), true);
    await pick("Alpha Reserve");
    await page.getByText("Rule of ORD-ALPHA.").waitFor();
    const icon = await page.locator("li").filter({ hasText: "Rule of ORD-ALPHA." }).locator("img").first().getAttribute("src");
    assert.match(icon!, /^\/assets\/no_fishing-.+\.png$/);
    await page.waitForFunction((src) => [...document.images].some((img) => img.src.endsWith(src!) && img.naturalWidth > 0), icon);

    // A direct read through the worker, and a protected operational read, are not stored either.
    await page.evaluate(async (path) => {
      await fetch(path);
      await fetch("/api/v1/ordinances/", { headers: { Authorization: "Bearer test" } });
      await fetch("/api/v1/mpas/");
    }, `/api/v1/public/mpas/${uuid(1)}/ordinance/`);
    const stored = () => page.evaluate(async () => {
      const entries: Array<{ path: string; text: string }> = [];
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          const response = await cache.match(request);
          entries.push({ path: new URL(request.url).pathname, text: /json|javascript|html/.test(response!.headers.get("content-type") ?? "") ? await response!.text() : "" });
        }
      }
      return entries;
    });
    await page.waitForFunction(async (src) => Boolean(await caches.match(src!)), icon);
    const entries = await stored();
    assert.deepEqual(entries.filter((entry) => entry.path.startsWith("/api/")).map((entry) => entry.path), []);
    assert.equal(entries.some((entry) => entry.text.includes("ORD-ALPHA")), false, "no legal content in any cached body");
    assert.ok(entries.some((entry) => entry.path === icon), "the activity pictogram is cached as a static asset");
    assert.ok(entries.some((entry) => /^\/assets\/.+\.js$/.test(entry.path)), "script caching still works");

    // Offline: the pictogram comes from the cache; the ordinance, even the one read before, does not.
    offline = true;
    await context.setOffline(true);
    assert.equal(await page.evaluate(async (src) => (await new Promise<boolean>((done) => { const img = new Image(); img.onload = () => done(true); img.onerror = () => done(false); img.src = src!; })), icon), true);
    const before = asked.length;
    for (const name of ["Bravo Reserve", "Alpha Reserve"]) {
      await pick(name);
      await page.getByText("Legal information is temporarily unavailable.").first().waitFor();
      assert.equal(await page.getByText(/Rule of ORD-/).count(), 0, `${name}: no earlier ordinance is served offline`);
    }
    assert.equal(asked.length, before);
    assert.equal(await page.evaluate((path) => fetch(path).then(() => "served", () => "failed"), `/api/v1/public/mpas/${uuid(1)}/ordinance/`), "failed");
    assert.equal(await page.evaluate((path) => caches.match(path).then((hit) => hit === undefined), `/api/v1/public/mpas/${uuid(1)}/ordinance/`), true);
    await context.close();
  } finally {
    await server?.close();
    await browser.close();
    rmSync(work, { recursive: true, force: true });
  }
});
