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
