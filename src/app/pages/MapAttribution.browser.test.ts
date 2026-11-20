import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";

/**
 * Phase 2D-E: MpaPolygonPreview shows OpenStreetMap tiles, so it must show the OSM credit. Mounted through a test-only harness page;
 * tile requests are answered locally (a blank PNG), so the test never contacts the real OSM tile servers.
 */
test("MpaPolygonPreview shows a visible, linked OpenStreetMap credit that the map does not cover", { timeout: 180_000 }, async () => {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try {
    for (const theme of ["dark", "light"]) {
      const context = await browser.newContext({ viewport: { width: 420, height: 720 } });
      await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, theme);
      const tiles: string[] = [];
      await context.route("https://*tile.openstreetmap.org/**", (route) => {
        tiles.push(route.request().url());
        return route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64") });
      });
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${address.port}/src/app/test-utils/map-attribution-harness.html`);
      for (const size of ["220", "240"]) {
        const preview = page.locator(`[data-preview="${size}"]`);
        const map = preview.locator(".leaflet-container");
        const credit = preview.locator(".leaflet-control-attribution");
        await credit.waitFor();
        const link = credit.getByRole("link", { name: "OpenStreetMap" });
        assert.equal(await link.getAttribute("href"), "https://www.openstreetmap.org/copyright", `${theme} ${size}: links to the OSM copyright page`);
        assert.match(await credit.innerText(), /OpenStreetMap contributors/, `${theme} ${size}: credit text`);
        const box = (await credit.boundingBox())!;
        const area = (await map.boundingBox())!;
        assert.ok(box.width > 0 && box.height > 0, `${theme} ${size}: visible`);
        assert.ok(box.x >= area.x && box.y >= area.y && box.x + box.width <= area.x + area.width + 0.5 && box.y + box.height <= area.y + area.height + 0.5, `${theme} ${size}: inside the map`);
        // Nothing paints over the credit: the element at its centre is the credit itself (or its link).
        const onTop = await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest(".leaflet-control-attribution")), [box.x + box.width / 2, box.y + box.height / 2]);
        assert.ok(onTop, `${theme} ${size}: not covered`);
        assert.equal(await preview.locator("path.leaflet-interactive").count(), 1, `${theme} ${size}: the polygon still renders`);
      }
      assert.ok(tiles.length > 0 && tiles.every((url) => url.startsWith("https://tile.openstreetmap.org/")), "current OSM tile host, no {s}. subdomains");
      await context.close();
    }
  } finally {
    await browser.close();
    await vite.close();
  }
});
