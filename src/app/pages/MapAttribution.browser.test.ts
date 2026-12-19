import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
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

/**
 * MOBILE-01 (D): on the public phone map the map credit stays fully visible, readable and uncovered in every sheet and Legend state, at small
 * phone sizes with enlarged text (100 / 150 / 200%), in both themes, for OpenStreetMap and for the satellite imagery. The OSM tile usage policy
 * says: "Do not hide attribution beneath UI, behind toggles, or off-screen." Map controls stay reachable (hit-tested at their centres, 44px or
 * larger) and nothing scrolls sideways. In the full state the details dialog covers the map, so the map (and its credit) is hidden, not covered.
 * Tiles and the API are answered locally. Run: node --test --experimental-strip-types src/app/pages/MapAttribution.browser.test.ts
 */
const PHONE_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const box = (lng: number, lat: number, w: number, h: number) => ({ type: "Polygon", coordinates: [[[lng, lat], [lng + w, lat], [lng + w, lat + h], [lng, lat + h], [lng, lat]]] });
const SITE_4_GEOMETRY = { type: "MultiPolygon", coordinates: [[[
  [118.726639, 9.652833], [118.726361, 9.653417], [118.725778, 9.654083], [118.723917, 9.654444], [118.723639, 9.654222], [118.72375, 9.653556],
  [118.724083, 9.653222], [118.723778, 9.652611], [118.724056, 9.652278], [118.724389, 9.652139], [118.72475, 9.651528], [118.725667, 9.652361], [118.726639, 9.652833],
]]] };
const PHONE_FIXTURE = [{
  id: "00000000-0000-4000-8000-0000000000d1", name: "Turtle Bay and Binunsalian Bay Marine Sanctuary", mpa_type: "marine sanctuary", barangay: "Binduyan", status: "active",
  date_established: null, public_description: null, public_history: null, area_ha: 31.2931, declared_area_ha: "91.5000", geometry: SITE_4_GEOMETRY,
  spatial_components: [
    { id: "00000000-0000-4000-8000-0000000000d2", name: "Site 1", component_type: "sanctuary", parent_component_id: null, display_order: 0, geometry: box(118.7275, 9.6515, 0.004, 0.003), calculated_area_ha: 14.2551, declared_area_ha: "14.0000" },
    { id: "00000000-0000-4000-8000-0000000000d3", name: "Site 2", component_type: "sanctuary", parent_component_id: null, display_order: 1, geometry: box(118.7195, 9.6525, 0.003, 0.0025), calculated_area_ha: 8.1934, declared_area_ha: null },
    { id: "00000000-0000-4000-8000-0000000000d4", name: "Site 4", component_type: "sanctuary", parent_component_id: null, display_order: 3, geometry: SITE_4_GEOMETRY, calculated_area_ha: 6.238390139769391, declared_area_ha: "6.4000" },
  ],
}];

/** Every check in one pass: the credit (on screen, inside the map, uncovered, clear of every control and the sheet), controls, overflow. */
const inspect = (page: Page) => page.evaluate(() => {
  const credit = document.querySelector(".leaflet-control-attribution");
  const frame = document.querySelector("[data-map-frame]")!.getBoundingClientRect();
  const header = document.querySelector("header[data-shell]")?.getBoundingClientRect().bottom ?? 0;
  const c = credit?.getBoundingClientRect();
  let uncovered = false;
  if (c) {
    uncovered = true;
    for (let x = c.left + 3; x < c.right - 2; x += 5) for (let y = c.top + 3; y < c.bottom - 2; y += 4) {
      if (!document.elementFromPoint(x, y)?.closest(".leaflet-control-attribution")) uncovered = false;
    }
  }
  // the sheet's own box, plus the map's controls (buttons inside the sheet are bounded by it; rows scrolled out of its body are clipped)
  const rects = [...document.querySelectorAll("[data-map-obstacle] button, [data-phone-sheet]")]
    .filter((el) => (el as HTMLElement).checkVisibility() && (el.matches("[data-phone-sheet]") || !el.closest("[data-phone-sheet]"))).map((el) => el.getBoundingClientRect());
  const clashes = c ? rects.filter((r) => r.left < c.right - 0.5 && c.left < r.right - 0.5 && r.top < c.bottom - 0.5 && c.top < r.bottom - 0.5).length : -1;
  const controls = [...document.querySelectorAll("[data-map-obstacle] button, [data-phone-sheet] button, [data-phone-chrome] button, [data-phone-chrome] input")]
    .filter((el) => (el as HTMLElement).checkVisibility() && getComputedStyle(el).clipPath === "none").map((el) => {
      const r = el.getBoundingClientRect();
      const clip = el.closest("[data-phone-sheet] .overflow-y-auto")?.getBoundingClientRect();
      const top = Math.max(r.top, clip ? clip.top : -Infinity, header, 0), bottom = Math.min(r.bottom, clip ? clip.bottom : Infinity, innerHeight);
      const shown = bottom - top >= 22;
      const hit = shown ? document.elementFromPoint(r.left + r.width / 2, (top + bottom) / 2) : null;
      return { name: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30), w: r.width, h: r.height, reachable: !shown || hit === el || el.contains(hit) };
    });
  const squeezed = [...document.querySelectorAll("[data-map-obstacle]")].filter((el) => (el as HTMLElement).checkVisibility()
    && [...el.querySelectorAll("button")].some((b) => b.getBoundingClientRect().right > el.getBoundingClientRect().right + 1)).length;
  const entries = document.querySelector("[aria-label='Legend entries']")?.getBoundingClientRect();
  return {
    text: credit?.textContent ?? "", osmLink: credit?.querySelector("a[href='https://www.openstreetmap.org/copyright']") ? true : false,
    onScreen: !!c && c.top >= header - 0.5 && c.bottom <= innerHeight + 0.5, insideMap: !!c && c.left >= frame.left - 0.5 && c.right <= frame.right + 0.5 && c.bottom <= frame.bottom + 0.5,
    uncovered, clashes, small: controls.filter((t) => t.w < 44 || t.h < 44).map((t) => t.name), blocked: controls.filter((t) => !t.reachable).map((t) => t.name), squeezed,
    overflow: document.documentElement.scrollWidth > innerWidth,
    legend: entries ? { aboveCredit: !c || entries.bottom <= c.top + 0.5, insideMap: entries.right <= frame.right + 0.5 && entries.left >= frame.left - 0.5, height: entries.height } : null,
    lead: (document.querySelector("[data-phone-lead]")?.textContent ?? "").replace(/\s+/g, " ").trim(),
    dialog: !!document.querySelector("[role=dialog]"),
  };
});

const PHONE_CASES: Array<{ width: number; height: number; text: number; basemap: "street" | "satellite" }> = [
  { width: 320, height: 568, text: 1, basemap: "street" }, { width: 320, height: 568, text: 1.5, basemap: "street" }, { width: 320, height: 568, text: 2, basemap: "street" },
  { width: 360, height: 740, text: 1.5, basemap: "street" }, { width: 360, height: 740, text: 2, basemap: "street" },
  { width: 390, height: 844, text: 1.5, basemap: "street" }, { width: 390, height: 844, text: 2, basemap: "street" },
  { width: 320, height: 568, text: 1.5, basemap: "satellite" }, { width: 320, height: 568, text: 2, basemap: "satellite" },
];

test("public phone map: the map credit stays visible and uncovered in every sheet and Legend state (320-390px, 100-200% text, both themes, street and satellite)", { timeout: 900_000 }, async () => {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try {
    for (const { width, height, text, basemap } of PHONE_CASES) for (const theme of ["dark", "light"]) {
      const tag = `${width}x${height} ${text * 100}% ${theme} ${basemap}`;
      const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
      await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, theme);
      if (text !== 1) await context.addInitScript((scale) => document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = `${scale * 100}%`; }), text);
      await context.route((url) => url.hostname !== "127.0.0.1", (route) => route.fulfill({ status: 200, contentType: "image/png", body: PHONE_PNG }));
      await context.route("**/api/v1/**", async (route) => {
        const p = new URL(route.request().url()).pathname;
        let body: unknown = [];
        if (p.endsWith("/public/mpas/")) body = PHONE_FIXTURE;
        else if (p.endsWith("/incidents/")) body = { mpa_id: p.split("/").at(-3), mpa_name: "x", active_count: 0, resolved_count: 0, total_approved_count: 0, incidents: [] };
        else if (p.endsWith("/system-settings/public/")) body = { publicMap: { showMpaInformation: true, showOrdinanceInformation: true, defaultBasemap: basemap } };
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      });
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${address.port}/view-map`);
      await page.locator(".leaflet-overlay-pane path").first().waitFor({ state: "attached", timeout: 60_000 });
      await page.waitForTimeout(500);
      const sheet = page.locator("[data-phone-sheet]");
      const strip = sheet.locator("button[aria-expanded]").last();
      const legend = page.locator("[data-map-obstacle] button[aria-expanded]").filter({ hasText: "Legend" }).first();
      const settle = () => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      const checkCredit = async (at: string) => {
        const r = await inspect(page);
        if (basemap === "street") {
          assert.match(r.text, /OpenStreetMap contributors/, `${at}: OSM credit text`);
          assert.ok(r.osmLink, `${at}: links to the OSM copyright page`);
        } else assert.match(r.text, /Esri/, `${at}: Esri credit text`);
        assert.ok(r.onScreen, `${at}: credit on screen`);
        assert.ok(r.insideMap, `${at}: credit inside the map`);
        assert.ok(r.uncovered, `${at}: nothing paints over the credit`);
        assert.equal(r.clashes, 0, `${at}: no control or sheet overlaps the credit`);
        assert.deepEqual(r.small, [], `${at}: controls at least 44x44`);
        assert.deepEqual(r.blocked, [], `${at}: every shown control receives its own tap`);
        assert.equal(r.squeezed, 0, `${at}: no map control is squeezed`);
        assert.equal(r.overflow, false, `${at}: no horizontal overflow`);
        return r;
      };
      // Each state is checked where the visitor is (the first check: as the page loads, nothing scrolled), and, independently, where the page is
      // taller than the screen (320x568 at 200% text), scrolled halfway and scrolled to the bottom; the scroll position is then put back.
      const expectClear = async (state: string) => {
        const r = await checkCredit(`${tag}, ${state} (unscrolled)`);
        const startY = await page.evaluate(() => window.scrollY);
        if (await page.evaluate(() => document.documentElement.scrollHeight > innerHeight + 12)) {
          await page.evaluate(() => scrollTo(0, (document.documentElement.scrollHeight - innerHeight) / 2));
          await settle();
          await checkCredit(`${tag}, ${state} (scrolled halfway)`);
          await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
          await settle();
          await checkCredit(`${tag}, ${state} (scrolled to the bottom)`);
          await page.evaluate((y) => scrollTo(0, y), startY);
          await settle();
        }
        return r;
      };
      assert.equal(await page.evaluate(() => window.scrollY), 0, `${tag}: first check is on the page as loaded`);
      const initial = await expectClear("collapsed (initial)");
      // constrained screens (under 34rem tall in the page's rem) drop only Leaflet's optional "Leaflet |" prefix and let the header scroll away
      const constrained = height / (16 * text) < 34;
      assert.equal(/Leaflet/.test(initial.text), !constrained, `${tag}: Leaflet prefix ${constrained ? "dropped" : "kept"}`);
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("header[data-shell]")!).position), constrained ? "relative" : "sticky", `${tag}: header ${constrained ? "scrolls away" : "stays pinned"}`);
      if ((await strip.getAttribute("aria-expanded")) === "false") await strip.click();
      await sheet.locator("ul[aria-label='Marine protected areas'] button", { hasText: "Turtle Bay" }).first().click();
      await sheet.getByText("Whole MPA", { exact: true }).waitFor();
      await page.waitForTimeout(500);
      await expectClear("half sheet, MPA summary");
      await sheet.locator("ul[aria-label='Boundary components'] button", { hasText: "Site 4" }).click();
      await page.waitForTimeout(500);
      const selected = await expectClear("Site 4 selected");
      if (selected.lead) assert.match(selected.lead, /^Selected component: Site 4 ?Calculated 6\.238 ha · Declared 6\.400 ha$/, `${tag}: the selected component's own figures first`);
      await legend.click();
      await page.waitForTimeout(500);
      const open = await expectClear("Legend open");
      assert.ok(open.legend && open.legend.height >= 32, `${tag}: the open Legend shows entries`);
      assert.ok(open.legend!.aboveCredit, `${tag}: the open Legend stops above the credit`);
      assert.ok(open.legend!.insideMap, `${tag}: the open Legend is not cut off at the map edge`);
      await legend.click();
      await page.waitForTimeout(500);
      await expectClear("Legend closed again");
      await strip.click();
      await page.waitForTimeout(400);
      await expectClear("sheet collapsed by the visitor");
      await strip.click();
      await page.waitForTimeout(400);
      await sheet.getByRole("button", { name: /Full details/ }).click();
      await page.getByRole("dialog").waitFor();
      assert.equal((await inspect(page)).dialog, true, `${tag}: full details is a dialog over the map (the map and its credit are hidden, not covered)`);
      await context.close();
    }
  } finally {
    await browser.close();
    await vite.close();
  }
});
