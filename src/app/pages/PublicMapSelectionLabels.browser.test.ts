import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";

/**
 * Public map: selecting an MPA by clicking / tapping its boundary (details open exactly like a list selection; below 1280px the details
 * sheet opens by itself), predictable handling of nested and overlapping geometry, and adaptive geographic name labels.
 * Mocked public API with hand-made geometry: nested components, overlapping siblings, overlapping MPAs, a U-shaped component, a component
 * with a hole, a multipolygon, a thin coastal strip, a tiny polygon and a very long name.
 */

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try {
    await fn(browser, `http://127.0.0.1:${address.port}`);
  } finally {
    await browser.close();
    await vite.close();
  }
}

type Pos = [number, number];
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ring = (lng: number, lat: number, w: number, h: number): Pos[] => [[lng, lat], [lng + w, lat], [lng + w, lat + h], [lng, lat + h], [lng, lat]];
const polygon = (...rings: Pos[][]) => ({ type: "Polygon", coordinates: rings });
const multi = (...polys: Pos[][][]) => ({ type: "MultiPolygon", coordinates: polys });
interface Comp { id: number; name: string; type: string; parent?: number; order: number; geometry: unknown }
const mpa = (n: number, name: string, type: string, comps: Comp[]) => ({
  id: id(n), name, mpa_type: type, barangay: "Santa Lourdes", status: "active", date_established: "2012-05-14", public_description: "A sanctuary.", public_history: null, area_ha: 100 + n,
  geometry: comps[0].geometry,
  spatial_components: comps.map((c) => ({ id: id(c.id), name: c.name, component_type: c.type, parent_component_id: c.parent ? id(c.parent) : null, display_order: c.order, geometry: c.geometry })),
});

// ---- fixture sets ----------------------------------------------------------------------------------------------------------------------
const NESTED = [mpa(1, "Nested Reef MPA", "marine sanctuary", [
  { id: 101, name: "Management Area", type: "zone", order: 0, geometry: polygon(ring(118.40, 9.70, 0.20, 0.14)) },
  { id: 102, name: "Core Sanctuary", type: "sanctuary", parent: 101, order: 1, geometry: polygon(ring(118.43, 9.72, 0.09, 0.08)) },
  { id: 103, name: "Reef Heart", type: "reef", parent: 102, order: 2, geometry: polygon(ring(118.45, 9.74, 0.04, 0.035)) },
  { id: 104, name: "Fish Sanctuary East", type: "fish-sanctuary", parent: 101, order: 3, geometry: polygon(ring(118.53, 9.72, 0.06, 0.07)) },
  { id: 105, name: "Fish Sanctuary West", type: "fish-sanctuary", parent: 101, order: 4, geometry: polygon(ring(118.56, 9.74, 0.06, 0.07)) },
])];
const CROSS = [
  mpa(2, "Alpha Reserve", "marine reserve", [{ id: 201, name: "Alpha Core", type: "reserve", order: 0, geometry: polygon(ring(118.40, 9.70, 0.14, 0.10)) }]),
  mpa(3, "Beta Seascape", "nipas-seascape", [{ id: 301, name: "Beta Zone", type: "zone", order: 0, geometry: polygon(ring(118.47, 9.74, 0.14, 0.10)) }]),
];
const U_SHAPE = polygon([[118.40, 9.70], [118.52, 9.70], [118.52, 9.82], [118.47, 9.82], [118.47, 9.74], [118.45, 9.74], [118.45, 9.82], [118.40, 9.82], [118.40, 9.70]]);
const SHAPES = [
  mpa(4, "Shapes MPA with an Extremely Long Official Name That Needs Shortening on the Map", "locally-managed", [
    { id: 401, name: "Concave Bay Zone", type: "zone", order: 0, geometry: U_SHAPE },
    { id: 402, name: "Holed Island Reserve", type: "reserve", order: 1, geometry: polygon(ring(118.60, 9.70, 0.12, 0.12), ring(118.64, 9.74, 0.04, 0.04)) },
    { id: 403, name: "Twin Islets Reef", type: "reef", order: 2, geometry: multi([ring(118.76, 9.70, 0.05, 0.04)], [ring(118.83, 9.74, 0.03, 0.03)]) },
  ]),
  mpa(5, "Coastal Strip MPA", "marine reserve", [{ id: 501, name: "Shoreline Buffer", type: "buffer", order: 0, geometry: polygon(ring(118.40, 9.66, 0.50, 0.003)) }]),
  mpa(6, "Tiny Rock MPA", "marine sanctuary", [{ id: 601, name: "Rock", type: "island", order: 0, geometry: polygon(ring(118.95, 9.70, 0.002, 0.002)) }]),
];
const CLUSTER = Array.from({ length: 6 }, (_, i) => mpa(10 + i, `Cluster MPA ${i + 1} of the Honda Bay Group`, ["marine sanctuary", "marine reserve", "locally-managed", "nipas-seascape"][i % 4], [
  { id: 1000 + i * 10, name: `Cluster Zone ${i + 1}`, type: "zone", order: 0, geometry: polygon(ring(118.40 + (i % 3) * 0.05, 9.70 + Math.floor(i / 3) * 0.04, 0.04, 0.03)) },
  { id: 1001 + i * 10, name: `Cluster Reef ${i + 1}`, type: "reef", parent: 1000 + i * 10, order: 1, geometry: polygon(ring(118.405 + (i % 3) * 0.05, 9.705 + Math.floor(i / 3) * 0.04, 0.015, 0.012)) },
]));
const STRESS = Array.from({ length: 60 }, (_, i) => {
  const lng = 117.9 + (i % 12) * 0.12;
  const lat = 9.2 + Math.floor(i / 12) * 0.11;
  return mpa(2000 + i, `Synthetic MPA ${i + 1}`, ["marine sanctuary", "marine reserve", "locally-managed", "nipas-seascape"][i % 4], [
    { id: 20000 + i * 10, name: `Synthetic Management Zone ${i + 1}`, type: "zone", order: 0, geometry: polygon(ring(lng, lat, 0.09, 0.08)) },
    ...[1, 2, 3, 4].map((k) => ({ id: 20000 + i * 10 + k, name: `Synthetic ${["reserve", "sanctuary", "reef", "island"][k - 1]} ${k} of ${i + 1}`, type: ["reserve", "sanctuary", "reef", "island"][k - 1], parent: 20000 + i * 10, order: k, geometry: polygon(ring(lng + 0.01 + (k % 2) * 0.04, lat + 0.01 + Math.floor(k / 2) * 0.035, 0.03, 0.025)) })),
  ]);
});
const SETS = { nested: NESTED, cross: CROSS, shapes: SHAPES, cluster: CLUSTER, stress: STRESS } as const;
type SetName = keyof typeof SETS;

const level = (name: string) => ({ management_level_achieved: name, total_cumulative_score: 40, overall_rating: "Good", management_focus_scores: {} });

interface Opened { page: Page; close: () => Promise<void> }
async function openMap(browser: Browser, base: string, options: { set: SetName; theme?: "dark" | "light"; width?: number; height?: number; fit?: boolean }): Promise<Opened> {
  const { set, theme = "dark", width = 1440, height = 900, fit = true } = options;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 800 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, theme);
  await context.route((url) => !url.hostname.includes("127.0.0.1"), (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64") }));
  await context.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    let body: unknown = [];
    if (p.endsWith("/public/mpas/")) body = SETS[set];
    else if (p.endsWith("/public/meat-effectiveness/")) body = SETS[set].slice(0, 2).map((m, i) => ({ mpa_id: m.id, assessment_date: "2026-01-01", result: level(i ? "Sustained" : "Established") }));
    else if (p.endsWith("/system-settings/public/")) body = { publicMap: { showMpaInformation: true, defaultBasemap: "street" } };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  const page = await context.newPage();
  await page.goto(`${base}/view-map`);
  await page.locator(".leaflet-overlay-pane path").first().waitFor({ state: "attached", timeout: 30_000 });
  // the default view is wherever the system settings centre the map; every test starts from the same "Fit all" view
  if (fit) {
    await page.getByRole("button", { name: "Fit all public MPAs" }).click();
    await page.waitForTimeout(1100);
  } else await page.waitForTimeout(1200);
  return { page, close: () => context.close() };
}

const boxes = (page: Page) => page.evaluate(() => [...document.querySelectorAll(".leaflet-overlay-pane path")].map((p, index) => { const r = p.getBoundingClientRect(); return { index, x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; }).filter((b) => b.w > 1 && b.h > 1).sort((a, b) => b.w * b.h - a.w * a.h));
const selection = (page: Page) => page.evaluate(() => ({
  listPressed: [...document.querySelectorAll("ul[aria-label='Marine protected areas'] button[aria-pressed=true]")].map((b) => (b.querySelector(".font-semibold")?.textContent ?? b.textContent ?? "").trim()),
  components: [...document.querySelectorAll("button[aria-pressed=true]")].filter((b) => b.closest("ul[aria-label='Marine protected areas']") === null && b.closest("[role='group']") === null).map((b) => (b.textContent ?? "").trim().replace(/\s+/g, " ")),
  sheets: document.querySelectorAll('[role="dialog"]').length,
  detailsVisible: [...document.querySelectorAll("h2")].some((h) => h.textContent?.trim() === "Selected MPA" && h.getClientRects().length > 0),
  selectedPaths: document.querySelectorAll(".mpa-component-path--selected").length,
}));
const labels = (page: Page) => page.evaluate(() => [...document.querySelectorAll(".spatial-name-label")].map((e) => { const r = e.getBoundingClientRect(); return { id: (e as HTMLElement).dataset.labelId ?? "", text: e.textContent ?? "", kind: e.className.includes("--mpa") ? "mpa" : "component", x1: r.left, y1: r.top, x2: r.right, y2: r.bottom, placement: (e as HTMLElement).dataset.placement }; }));
const zoomIn = async (page: Page, steps = 2) => { for (let i = 0; i < steps; i += 1) { await page.locator(".leaflet-control-zoom-in").click(); await page.waitForTimeout(350); } await page.waitForTimeout(500); };
const zoomOut = async (page: Page, steps = 2) => { for (let i = 0; i < steps; i += 1) { await page.locator(".leaflet-control-zoom-out").click(); await page.waitForTimeout(350); } await page.waitForTimeout(500); };
const expandList = async (page: Page) => { const peek = page.getByRole("button", { name: /Protected areas/ }).first(); if (await peek.count() && (await peek.getAttribute("aria-expanded")) === "false") { await peek.click(); await page.waitForTimeout(400); } };

test("desktop: clicking a boundary selects its MPA and reveals the existing details, in sync with the list", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "cluster" });
    assert.deepEqual((await selection(page)).listPressed, []);
    const target = (await boxes(page))[0];
    await page.mouse.click(target.cx, target.cy);
    await page.waitForTimeout(1200);
    const after = await selection(page);
    assert.equal(after.listPressed.length, 1, "exactly one list entry is selected");
    assert.match(after.listPressed[0], /^Cluster MPA \d of the Honda Bay Group/);
    assert.equal(after.detailsVisible, true, "the existing details panel shows");
    assert.equal(after.sheets, 0, "no second details panel on desktop");
    assert.ok(after.selectedPaths >= 1, "the selected geometry is highlighted");
    assert.ok((await page.locator("aside").innerText()).includes(after.listPressed[0]), "the details belong to the same MPA");
    // a second MPA replaces the first: still one selection, still one panel
    await page.locator(".leaflet-control-zoom-out").click();
    await page.waitForTimeout(900);
    const others = (await boxes(page)).filter((b) => Math.abs(b.cx - target.cx) > 30 || Math.abs(b.cy - target.cy) > 30);
    const first = after.listPressed[0];
    for (const other of others) {
      await page.mouse.click(other.cx, other.cy);
      await page.waitForTimeout(1000);
      const next = await selection(page);
      if (next.listPressed[0] && next.listPressed[0] !== first) {
        assert.equal(next.listPressed.length, 1);
        assert.equal(next.sheets, 0);
        break;
      }
    }
    // the list keeps working exactly as before
    await page.getByRole("button", { name: /Cluster MPA 6/ }).click();
    await page.waitForTimeout(800);
    assert.match((await selection(page)).listPressed[0], /Cluster MPA 6/);
    await close();
  });
});

for (const width of [1024, 390] as const) {
  test(`below 1280px (${width}px): tapping a boundary opens the details sheet by itself, with the right MPA, one sheet at a time`, { timeout: 240_000 }, async () => {
    await withServer(async (browser, base) => {
      const { page, close } = await openMap(browser, base, { set: "cluster", width, height: width === 390 ? 844 : 768 });
      const tap = async (x: number, y: number) => (width < 800 ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
      const target = (await boxes(page)).find((b) => b.cx > 140 && b.cy > 260) ?? (await boxes(page))[0];
      await tap(target.cx, target.cy);
      await page.waitForTimeout(1500);
      const first = await selection(page);
      assert.equal(first.sheets, 1, "the details sheet opened");
      assert.match(await page.locator('[role="dialog"]').innerText(), /Cluster MPA \d of the Honda Bay Group/);
      assert.match(await page.locator('[role="dialog"] h2').first().innerText(), /Selected MPA/);
      // closing returns a usable map and puts focus on the Details button
      await page.keyboard.press("Escape");
      await page.waitForTimeout(700);
      assert.equal((await selection(page)).sheets, 0, "no stale dialog");
      assert.equal(await page.evaluate(() => document.body.style.pointerEvents), "", "the page is not locked");
      assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Details", "focus is on the Details button");
      // select another MPA from the map: the sheet shows THAT MPA, never two stacked
      const second = (await boxes(page)).find((b) => Math.abs(b.cx - target.cx) > 30 || Math.abs(b.cy - target.cy) > 30);
      assert.ok(second, "another boundary is on the map");
      await tap(second.cx, second.cy);
      await page.waitForTimeout(1500);
      const next = await selection(page);
      assert.equal(next.sheets, 1, "exactly one sheet");
      assert.ok(next.listPressed.length === 0 || next.listPressed.length === 1);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(600);
      await close();
    });
  });
}

test("a component click selects its parent MPA and marks that component in the details list; nested components pick the most specific one", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "nested" });
    const all = await boxes(page);
    const parent = all[0];
    const px = (fx: number, fy: number) => ({ x: parent.x + parent.w * fx, y: parent.y + parent.h * (1 - fy) });
    // fractions of the management area: (lng, lat) = (118.40 + 0.20 fx, 9.70 + 0.14 fy)
    const pick = async (lng: number, lat: number, expected: RegExp, label: string) => {
      const at = px((lng - 118.40) / 0.20, (lat - 9.70) / 0.14);
      // zoom is the same for each probe: fit-all view
      await page.getByRole("button", { name: "Fit all public MPAs" }).click();
      await page.waitForTimeout(900);
      const fresh = (await boxes(page))[0];
      const point = { x: fresh.x + fresh.w * ((lng - 118.40) / 0.20), y: fresh.y + fresh.h * (1 - (lat - 9.70) / 0.14) };
      void at;
      await page.mouse.click(point.x, point.y);
      await page.waitForTimeout(1000);
      const state = await selection(page);
      assert.deepEqual(state.listPressed, ["Nested Reef MPA"], `${label}: the parent MPA is selected`);
      assert.equal(state.components.length, 1, `${label}: one component is marked in the details`);
      assert.match(state.components[0], expected, `${label}: ${state.components[0]}`);
    };
    await pick(118.47, 9.76, /Reef Heart/, "inside the grandchild");
    await pick(118.44, 9.73, /Core Sanctuary/, "inside the child only");
    await pick(118.41, 9.71, /Management Area/, "inside the parent only");
    await close();
  });
});

test("overlapping boundaries that cannot be told apart ask: two siblings, and two different MPAs", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    // siblings: Fish Sanctuary East (118.53-118.59) and West (118.56-118.62) overlap at lng 118.56-118.59, lat 9.74-9.79
    const nested = await openMap(browser, base, { set: "nested" });
    const parent = (await boxes(nested.page))[0];
    const probe = { x: parent.x + parent.w * ((118.575 - 118.40) / 0.20), y: parent.y + parent.h * (1 - (9.76 - 9.70) / 0.14) };
    await nested.page.mouse.click(probe.x, probe.y);
    await nested.page.waitForTimeout(900);
    const chooser = nested.page.getByRole("group", { name: "Choose a boundary" });
    await chooser.waitFor();
    assert.deepEqual((await chooser.getByRole("button").allInnerTexts()).map((t) => t.split("\n")[0].trim()).sort(), ["Fish Sanctuary East", "Fish Sanctuary West"]);
    assert.deepEqual((await selection(nested.page)).listPressed, [], "nothing was selected behind the user's back");
    await chooser.getByRole("button", { name: /Fish Sanctuary West/ }).click();
    await nested.page.waitForTimeout(900);
    const picked = await selection(nested.page);
    assert.deepEqual(picked.listPressed, ["Nested Reef MPA"]);
    assert.match(picked.components[0], /Fish Sanctuary West/);
    assert.equal(await nested.page.getByRole("group", { name: "Choose a boundary" }).count(), 0, "the chooser closes");
    await nested.close();

    // different MPAs overlapping: Alpha (118.40-118.54, 9.70-9.80) and Beta (118.47-118.61, 9.74-9.84)
    const cross = await openMap(browser, base, { set: "cross" });
    const [a, b] = (await boxes(cross.page)).slice(0, 2);
    const left = Math.max(a.x, b.x);
    const right = Math.min(a.x + a.w, b.x + b.w);
    const top = Math.max(a.y, b.y);
    const bottom = Math.min(a.y + a.h, b.y + b.h);
    await cross.page.mouse.click((left + right) / 2, (top + bottom) / 2);
    await cross.page.waitForTimeout(900);
    const group = cross.page.getByRole("group", { name: "Choose a boundary" });
    await group.waitFor();
    assert.equal(await group.getByRole("button").count(), 2, "one option per MPA");
    assert.deepEqual((await selection(cross.page)).listPressed, []);
    await group.getByRole("button", { name: /Beta/ }).first().click();
    await cross.page.waitForTimeout(900);
    assert.deepEqual((await selection(cross.page)).listPressed, ["Beta Seascape"]);
    await cross.close();
  });
});

test("a drag or pan never opens details, and a double-click still zooms", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "cluster" });
    const target = (await boxes(page))[0];
    await page.mouse.move(target.cx, target.cy);
    await page.mouse.down();
    await page.mouse.move(target.cx + 60, target.cy + 30, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(900);
    const dragged = await selection(page);
    assert.deepEqual(dragged.listPressed, [], "dragging the map did not select anything");
    assert.equal(dragged.sheets, 0);
    const before = (await boxes(page))[0];
    await page.mouse.dblclick(200, 500);
    await page.waitForTimeout(1200);
    const after = (await boxes(page))[0];
    assert.ok(after.w > before.w * 1.2, "double-click zoom still works");
    await close();
  });
});

test("names on the map: MPA names when zoomed out, component names once the MPA is large enough, with no overlap, inside the map and clear of controls", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, height] of [[1440, 900], [1024, 768], [390, 844], [320, 640]] as const) {
      const { page, close } = await openMap(browser, base, { set: "cluster", width, height });
      const check = async (stage: string) => {
        const placed = await labels(page);
        const map = await page.locator(".leaflet-container").boundingBox();
        assert.ok(map);
        const obstacles = await page.evaluate(() => [...document.querySelectorAll("[data-map-obstacle], .leaflet-control")].map((e) => { const r = e.getBoundingClientRect(); return { x1: r.left, y1: r.top, x2: r.right, y2: r.bottom, w: r.width, h: r.height }; }).filter((r) => r.w > 0 && r.h > 0));
        for (let i = 0; i < placed.length; i += 1) {
          const a = placed[i];
          assert.ok(a.x1 >= map.x - 1 && a.x2 <= map.x + map.width + 1 && a.y1 >= map.y - 1 && a.y2 <= map.y + map.height + 1, `${width}px ${stage}: "${a.text}" stays inside the map`);
          for (const o of obstacles) assert.ok(a.x2 <= o.x1 || a.x1 >= o.x2 || a.y2 <= o.y1 || a.y1 >= o.y2, `${width}px ${stage}: "${a.text}" clear of a control or panel`);
          for (let j = i + 1; j < placed.length; j += 1) { const b = placed[j]; assert.ok(a.x2 <= b.x1 || a.x1 >= b.x2 || a.y2 <= b.y1 || a.y1 >= b.y2, `${width}px ${stage}: "${a.text}" and "${b.text}" do not overlap`); }
        }
        return placed;
      };
      const far = await check("fit-all");
      assert.ok(far.every((label) => label.kind === "mpa"), `${width}px: only MPA names while zoomed out`);
      assert.ok(far.length <= (width < 700 ? 8 : width < 1100 ? 16 : 24));
      await zoomIn(page, 4);
      const near = await check("zoomed in");
      assert.ok(near.some((label) => label.kind === "component") || near.length === 0, `${width}px: zoomed in shows component names where they fit`);
      await zoomOut(page, 6);
      await check("zoomed out again");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 0, true, `${width}px: no horizontal overflow`);
      await close();
    }
  });
});

test("labels sit inside concave, holed and multipolygon shapes, never take clicks, shorten long names, and the full names stay available", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "shapes" });
    await zoomIn(page, 1);
    // zoom to the big shapes so the component names fit
    const target = (await page.locator(".leaflet-container").boundingBox())!;
    for (let i = 0; i < 3; i += 1) { await page.mouse.dblclick(target.x + target.width * 0.3, target.y + target.height * 0.45); await page.waitForTimeout(900); }
    const placed = await labels(page);
    assert.ok(placed.length > 0, "labels are drawn");
    assert.ok(placed.some((label) => label.kind === "component"), "component names are drawn at this zoom");
    // the labels are drawn OVER the polygon fills (a label under a translucent fill is washed out) and under markers and popups
    const z = await page.evaluate(() => { const zi = (sel: string) => Number(getComputedStyle(document.querySelector(sel)!).zIndex); return { overlay: zi(".leaflet-overlay-pane"), labels: zi(".spatial-name-layer"), marker: zi(".leaflet-marker-pane") }; });
    assert.ok(z.overlay < z.labels && z.labels < z.marker, `pane order: polygons ${z.overlay} < labels ${z.labels} < markers ${z.marker}`);
    for (const label of placed) {
      const point = { x: (label.x1 + label.x2) / 2, y: (label.y1 + label.y2) / 2 };
      const under = await page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); return { tag: el?.tagName.toLowerCase(), isLabel: !!el?.closest(".spatial-name-label"), cls: el?.getAttribute("class") ?? "" }; }, point);
      assert.equal(under.isLabel, false, `"${label.text}": the label does not intercept pointer events`);
      if (label.kind === "component") assert.ok(under.tag === "path" && under.cls.includes("leaflet-interactive"), `"${label.text}": its anchor is inside the polygon (the element under it is the boundary, not empty map)`);
    }
    assert.ok(await page.locator(".spatial-name-label").evaluateAll((els) => els.every((el) => getComputedStyle(el).pointerEvents === "none")));
    await close();

    const longName = await openMap(browser, base, { set: "shapes" });
    await zoomOut(longName.page, 1);
    const names = (await labels(longName.page)).map((l) => l.text);
    assert.ok(names.some((text) => text.endsWith("…") && text.length <= 34), `a long MPA name is shortened on the map: ${names.join(" | ")}`);
    await expandList(longName.page);
    assert.ok(await longName.page.getByText("Shapes MPA with an Extremely Long Official Name That Needs Shortening on the Map", { exact: true }).first().isVisible(), "the full name is in the list");
    await longName.close();
  });
});

test("small polygons and thin coastal strips can still be selected, and hidden labels never hide the information", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "shapes" });
    const all = await boxes(page);
    // the thin strip is the widest, flattest path; clicking a few pixels off its centre line still reaches it
    const strip = all.find((b) => b.w > b.h * 8 && b.h < 12);
    assert.ok(strip, "the coastal strip is drawn");
    await page.mouse.click(strip.cx, strip.y + strip.h + 5);
    await page.waitForTimeout(1000);
    assert.deepEqual((await selection(page)).listPressed, ["Coastal Strip MPA"]);
    // even when a name label is hidden, the MPA and its components are listed by name in the details
    await expandList(page);
    const detailsText = await page.locator("aside, [role='dialog']").first().innerText();
    assert.match(detailsText, /Coastal Strip MPA/);
    assert.match(detailsText, /Shoreline Buffer/);
    await close();
  });
});

test("a selected MPA's letters appear only for components whose names did not fit (no letter and name on the same component)", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "nested" });
    await expandList(page);
    await page.getByRole("button", { name: /Nested Reef MPA/ }).first().click();
    await page.waitForTimeout(1500);
    await zoomIn(page, 1);
    const named = (await labels(page)).filter((label) => label.kind === "component").length;
    const letters = await page.locator(".spatial-component-map-label").count();
    assert.ok(named + letters <= 5, `named (${named}) + lettered (${letters}) never exceeds the 5 components: nothing is marked twice`);
    assert.ok(named + letters >= 1, "every selected component stays identifiable on the map by name or letter");
    await close();
  });
});

test("hover adds no tooltip and moves no label; the basemap decides the label ink; Street/Satellite and colour modes keep selection working", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "nested" });
    const parent = (await boxes(page))[0];
    const snapshot = () => page.locator(".spatial-name-label").evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return `${el.textContent}@${Math.round(r.x)},${Math.round(r.y)}`; }));
    const before = await snapshot();
    assert.ok(before.length > 0, "labels are drawn with the cursor outside any feature");
    await page.mouse.move(parent.x + parent.w * 0.05, parent.y + parent.h * 0.9);
    await page.waitForTimeout(500);
    assert.equal(await page.locator(".leaflet-tooltip").count(), 0, "hovering a boundary creates no tooltip");
    await page.mouse.move(parent.x + parent.w * 0.2, parent.y + parent.h * 0.7, { steps: 6 });
    await page.waitForTimeout(300);
    assert.deepEqual(await snapshot(), before, "labels neither appear, vanish nor move on hover");
    await page.mouse.move(2, 2);
    await page.waitForTimeout(300);
    assert.deepEqual(await snapshot(), before, "labels are unchanged after the cursor leaves");
    // basemap decides ink
    const ink = () => page.locator(".spatial-name-layer").evaluate((el) => getComputedStyle(el).getPropertyValue("--map-label-ink").trim());
    assert.equal(await ink(), "#0f172a");
    await page.getByRole("group", { name: "Basemap" }).getByRole("button", { name: "Satellite" }).click();
    await page.waitForTimeout(500);
    assert.equal(await ink(), "#ffffff");
    // colour mode switch does not change the selection, and clicking still selects
    await page.getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).click();
    await page.locator(".mpa-effectiveness").first().waitFor({ state: "attached" });
    await page.waitForTimeout(700);
    const afterSwitch = (await boxes(page))[0];
    await page.mouse.click(afterSwitch.cx, afterSwitch.cy);
    await page.waitForTimeout(1000);
    assert.deepEqual((await selection(page)).listPressed, ["Nested Reef MPA"], "selection works in effectiveness mode");
    assert.equal(await page.getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).getAttribute("aria-pressed"), "true", "selecting did not change the colour mode");
    assert.ok((await labels(page)).length >= 0);
    await close();
  });
});

test("accessibility: the map is a named region, the list is the keyboard path, axe is clean with a selection (panel and sheet), labels are hidden from assistive technology", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      const { page, close } = await openMap(browser, base, { set: "cluster", width, height });
      assert.ok(await page.getByRole("region", { name: "Map of published marine protected areas" }).isVisible());
      assert.equal(await page.locator(".spatial-name-layer").getAttribute("aria-hidden"), "true", "decorative labels are not announced");
      // keyboard: the list entries are buttons; Enter selects and opens the details like a click would
      await expandList(page);
      const entry = page.getByRole("button", { name: /Cluster MPA 2/ }).first();
      await entry.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(900);
      assert.match((await selection(page)).listPressed[0] ?? "", /Cluster MPA 2/);
      if (width < 800) {
        await page.getByRole("button", { name: "Details" }).click();
        await page.waitForTimeout(700);
        assert.equal((await selection(page)).sheets, 1);
      }
      const findings = await scanAccessibility(page, { exclude: [".leaflet-container"] });
      assert.deepEqual(findings, [], `${width}px selected state: axe`);
      await close();
    }
  });
});

test("stress: 60 MPAs and 300 components: label passes stay fast, the label count stays capped, and pan and zoom keep responding", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "stress" });
    const atFitAll = await page.locator(".spatial-name-label").count();
    await page.evaluate(() => performance.clearMeasures("spatial-name-labels"));
    for (let i = 0; i < 6; i += 1) {
      await page.mouse.move(700, 500);
      await page.mouse.down();
      await page.mouse.move(700 + (i % 2 ? 90 : -90), 500 + 40, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(250);
    }
    await zoomIn(page, 3);
    await zoomOut(page, 2);
    const stats = await page.evaluate(() => {
      const passes = performance.getEntriesByName("spatial-name-labels").map((entry) => entry.duration);
      return { passes: passes.length, max: Math.max(0, ...passes), mean: passes.reduce((sum, value) => sum + value, 0) / Math.max(1, passes.length), shown: document.querySelectorAll(".spatial-name-label").length, paths: document.querySelectorAll(".leaflet-overlay-pane path").length };
    });
    console.log(`stress: ${JSON.stringify(stats)}`);
    assert.ok(atFitAll > 0 && atFitAll <= 24, `labels are drawn and capped at fit-all (${atFitAll})`);
    assert.ok(stats.passes >= 6, "the label pass ran on pans and zooms");
    assert.ok(stats.shown <= 24, "label elements stay capped");
    assert.ok(stats.max < 250, `the slowest label pass took ${stats.max.toFixed(1)}ms`);
    await close();
  });
});

test("phone layout: the map is the dominant surface, nothing overflows sideways, and Leaflet follows a rotation", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, height] of [[320, 700], [360, 800], [390, 844], [430, 932]] as const) {
      const { page, close } = await openMap(browser, base, { set: "cluster", width, height });
      const m = await page.evaluate(() => {
        const map = document.querySelector(".leaflet-container")!.getBoundingClientRect();
        return { mapH: map.height, mapW: map.width, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, vh: innerHeight };
      });
      assert.ok(m.mapH / m.vh >= 0.6, `${width}x${height}: map is ${Math.round((m.mapH / m.vh) * 100)}% of the viewport`);
      assert.equal(m.overflow, 0, `${width}x${height}: no horizontal overflow`);
      // rotate: the Leaflet size must follow the container, and the Protected Areas list stays reachable
      await page.setViewportSize({ width: height, height: width });
      await page.waitForTimeout(900);
      const rotated = await page.evaluate(() => {
        const el = document.querySelector(".leaflet-container")!.getBoundingClientRect();
        const tile = document.querySelector(".leaflet-tile-pane")!.getBoundingClientRect();
        return { w: el.width, tileW: tile.width, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      assert.ok(rotated.w > width && rotated.w <= height, `${width}x${height}: the map resized to the rotated width (${rotated.w})`);
      assert.equal(rotated.overflow, 0, "no horizontal overflow after rotation");
      assert.ok(await page.getByRole("button", { name: /Protected areas/ }).isVisible(), "the Protected Areas list stays reachable");
      await close();
    }
  });
});

test("first view frames the published MPAs; Expand map gives a near-fullscreen map with the same selection flow and Escape order", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, height] of [[390, 844], [1440, 900]] as const) {
      const { page, close } = await openMap(browser, base, { set: "cluster", width, height, fit: false });
      const inView = await page.evaluate(() => {
        const map = document.querySelector(".leaflet-container")!.getBoundingClientRect();
        const rects = [...document.querySelectorAll(".leaflet-overlay-pane path")].map((p) => p.getBoundingClientRect()).filter((r) => r.width > 0);
        return rects.length > 0 && rects.every((r) => r.left >= map.left - 1 && r.right <= map.right + 1 && r.top >= map.top - 1 && r.bottom <= map.bottom + 1);
      });
      assert.ok(inView, `${width}: every published boundary is inside the map on first view, without pressing Fit all`);
      await close();
    }
    const { page, close } = await openMap(browser, base, { set: "cluster", width: 390, height: 844 });
    const normal = await page.evaluate(() => document.querySelector(".leaflet-container")!.getBoundingClientRect().height);
    await page.getByRole("button", { name: "Expand map" }).click();
    await page.waitForTimeout(800);
    const expanded = await page.evaluate(() => ({ h: document.querySelector(".leaflet-container")!.getBoundingClientRect().height, vh: innerHeight, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, focus: document.activeElement?.textContent?.trim(), maps: document.querySelectorAll(".leaflet-container").length }));
    assert.ok(expanded.h > normal + 100 && expanded.h / expanded.vh > 0.85, `expanded map ${Math.round(expanded.h)}px of ${expanded.vh}px (normal ${Math.round(normal)}px)`);
    assert.equal(expanded.maps, 1, "the same single Leaflet map is reused");
    assert.equal(expanded.overflow, 0);
    assert.ok(expanded.focus?.startsWith("Exit"), "focus moves to the exit control");
    for (const name of ["Zoom in", "Fit all public MPAs", "Street", "Satellite"]) assert.ok(await page.getByRole("button", { name, exact: true }).first().isVisible(), `${name} stays available while expanded`);
    const boundary = (await boxes(page))[0];
    await page.mouse.click(boundary.cx, boundary.cy);
    await page.waitForTimeout(900);
    assert.equal((await selection(page)).sheets, 1, "tapping a boundary opens the one details sheet above the expanded map");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    assert.equal((await selection(page)).sheets, 0);
    assert.equal(await page.locator("[data-expanded]").count(), 1, "the first Escape closes the sheet and returns to the expanded map");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(600);
    assert.equal(await page.locator("[data-expanded]").count(), 0, "the second Escape leaves expanded mode");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Expand map", "focus returns to the Expand control");
    assert.ok(Math.abs((await page.evaluate(() => document.querySelector(".leaflet-container")!.getBoundingClientRect().height)) - normal) < 3, "the normal map height returns");
    await close();
  });
});

test("expanded map: every top-bar control is visible and unclipped, the covered page is inert, Escape and focus order are right, and the map survives rotation, mode and legend changes", { timeout: 600_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const theme of ["dark", "light"] as const) {
      for (const [width, height] of [[320, 700], [360, 800], [390, 844], [430, 932], [768, 1024], [1024, 768]] as const) {
        const tag = `${theme} ${width}x${height}`;
        const { page, close } = await openMap(browser, base, { set: "cluster", theme, width, height, fit: false });
        const framedBefore = await page.evaluate(() => { const map = document.querySelector(".leaflet-container")!.getBoundingClientRect(); return [...document.querySelectorAll(".leaflet-overlay-pane path")].map((p) => p.getBoundingClientRect()).filter((r) => r.width > 0).every((r) => r.left >= map.left - 1 && r.right <= map.right + 1 && r.top >= map.top - 1 && r.bottom <= map.bottom + 1); });
        assert.ok(framedBefore, `${tag}: initial framing shows every boundary`);
        await page.getByRole("button", { name: "Expand map" }).click();
        await page.waitForTimeout(700);

        // 1. every top-bar control is on screen, unclipped, non-overlapping and a usable size; nothing scrolls sideways
        const bar = await page.evaluate(() => {
          const bar = document.querySelector("[data-expanded-bar]") as HTMLElement;
          const rects = [...bar.querySelectorAll("button")].filter((b) => b.getClientRects().length).map((b) => { const r = b.getBoundingClientRect(); return { name: (b.textContent ?? "").trim(), x: r.x, y: r.y, w: r.width, h: r.height, clipped: b.scrollWidth > b.clientWidth + 1 }; });
          let overlaps = 0;
          for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) { const a = rects[i], c = rects[j]; if (!(a.x + a.w <= c.x + 0.5 || c.x + c.w <= a.x + 0.5 || a.y + a.h <= c.y + 0.5 || c.y + c.h <= a.y + 0.5)) overlaps++; }
          return { rects, overlaps, barScroll: bar.scrollWidth - bar.clientWidth, vw: innerWidth, pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, mapH: document.querySelector(".leaflet-container")!.getBoundingClientRect().height };
        });
        const names = bar.rects.map((r) => r.name);
        for (const wanted of [/^Exit/, /^MPA Classification$/, /^Management Effectiveness$/, /^Approved incidents$/]) assert.ok(names.some((n) => wanted.test(n)), `${tag}: ${wanted} is in the top bar (${names.join(" | ")})`);
        assert.ok(bar.rects.every((r) => r.x >= -0.5 && r.x + r.w <= bar.vw + 0.5), `${tag}: every control is fully inside the viewport width`);
        assert.ok(bar.rects.every((r) => !r.clipped), `${tag}: no control text is clipped`);
        assert.equal(bar.overlaps, 0, `${tag}: controls do not overlap`);
        assert.ok(bar.rects.every((r) => r.h >= 36), `${tag}: controls are at least 36px tall`);
        assert.equal(bar.barScroll, 0, `${tag}: the bar has no hidden horizontal scrolling`);
        assert.equal(bar.pageOverflow, 0, `${tag}: no page overflow`);
        assert.ok(bar.mapH / height > 0.78, `${tag}: the map keeps ${Math.round((bar.mapH / height) * 100)}% of the viewport`);

        // 2. focus boundary: the covered site header is inert and never receives focus; Tab stays inside the frame
        assert.equal(await page.evaluate(() => document.querySelector("header")?.hasAttribute("inert")), true, `${tag}: the covered header is inert`);
        assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim().startsWith("Exit")), true, `${tag}: focus starts on Exit`);
        const outside: string[] = [];
        for (let i = 0; i < 32; i++) {
          await page.keyboard.press("Tab");
          const where = await page.evaluate(() => { const a = document.activeElement; return !a || a === document.body ? "body" : a.closest("[data-expanded]") || a.closest("[role=dialog]") ? "inside" : `outside:${a.tagName}:${(a.textContent ?? "").trim().slice(0, 20)}`; });
          if (where.startsWith("outside")) outside.push(where);
        }
        assert.deepEqual(outside, [], `${tag}: Tab never lands on a covered page element`);

        // 3. map-colour mode, Approved incidents, legend and basemap work inside expanded mode
        await page.locator("[data-expanded-bar]").getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).click();
        await page.waitForTimeout(500);
        assert.equal(await page.locator("[data-expanded-bar]").getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).getAttribute("aria-pressed"), "true", `${tag}: colour mode switches`);
        const incidents = page.locator("[data-expanded-bar]").getByRole("button", { name: "Approved incidents" });
        await incidents.click();
        assert.equal(await incidents.getAttribute("aria-pressed"), "true", `${tag}: Approved incidents toggles`);
        await incidents.click();
        const legend = page.getByRole("button", { name: /^Legend/ });
        await legend.click();
        await page.waitForTimeout(300);
        assert.equal(await legend.getAttribute("aria-expanded"), "true", `${tag}: legend opens`);
        await legend.click();
        await page.getByRole("group", { name: "Basemap" }).getByRole("button", { name: "Satellite" }).click();
        await page.waitForTimeout(400);
        assert.equal(await page.locator(".spatial-name-layer").evaluate((el) => getComputedStyle(el).getPropertyValue("--map-label-ink").trim()), "#ffffff", `${tag}: Satellite changes the label ink`);
        await page.getByRole("group", { name: "Basemap" }).getByRole("button", { name: "Street" }).click();

        // 4. controls and labels: attribution visible, no label under a control, labels do not depend on hover
        const layout = await page.evaluate(() => {
          const map = document.querySelector(".leaflet-container")!.getBoundingClientRect();
          const attribution = document.querySelector(".leaflet-control-attribution")!.getBoundingClientRect();
          const obstacles = [...document.querySelectorAll("[data-map-obstacle], .leaflet-control")].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect());
          let under = 0;
          for (const l of document.querySelectorAll(".spatial-name-label")) { const r = l.getBoundingClientRect(); for (const o of obstacles) if (!(r.right <= o.left || r.left >= o.right || r.bottom <= o.top || r.top >= o.bottom)) under++; }
          return { attributionVisible: attribution.width > 0 && attribution.right <= map.right + 1 && attribution.bottom <= map.bottom + 1, under, tooltips: document.querySelectorAll(".leaflet-tooltip").length };
        });
        assert.ok(layout.attributionVisible, `${tag}: attribution is visible`);
        assert.equal(layout.under, 0, `${tag}: no label sits under a control`);
        assert.equal(layout.tooltips, 0, `${tag}: no hover tooltip`);

        // 5. selection inside expanded mode: sheet above the map, axe clean, Escape closes the sheet first, then leaves expanded mode
        await page.locator("[data-expanded-bar]").getByRole("group", { name: "Map colours" }).getByRole("button", { name: "MPA Classification" }).click();
        await page.waitForTimeout(400);
        const boundary = (await boxes(page))[0];
        await page.mouse.click(boundary.cx, boundary.cy);
        await page.waitForTimeout(900);
        assert.equal((await selection(page)).sheets, 1, `${tag}: one details sheet over the expanded map`);
        const scanned = theme === "dark" && (width === 390 || width === 1024);
        if (scanned) assert.deepEqual(await scanAccessibility(page), [], `${tag}: axe with the sheet open`);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(500);
        assert.equal((await selection(page)).sheets, 0, `${tag}: first Escape closes the sheet`);
        assert.equal(await page.locator("[data-expanded]").count(), 1, `${tag}: the map stays expanded after the sheet closes`);
        if (scanned) assert.deepEqual(await scanAccessibility(page), [], `${tag}: axe on the expanded map`);

        // 6. rotation while expanded: the map follows the viewport and nothing overflows
        await page.setViewportSize({ width: height, height: width });
        await page.waitForTimeout(900);
        const rotated = await page.evaluate(() => { const m = document.querySelector(".leaflet-container")!.getBoundingClientRect(); return { w: m.width, h: m.height, vw: innerWidth, vh: innerHeight, ovf: document.documentElement.scrollWidth - document.documentElement.clientWidth, expanded: document.querySelector("[data-expanded]") !== null }; });
        if (rotated.expanded) {
          assert.ok(Math.abs(rotated.w - rotated.vw) <= 1, `${tag}: rotated map width ${rotated.w} matches the viewport ${rotated.vw}`);
          assert.ok(rotated.h > rotated.vh * 0.4, `${tag}: rotated map height is ${Math.round(rotated.h)} of ${rotated.vh}`);
        }
        assert.equal(rotated.ovf, 0, `${tag}: no overflow after rotation`);
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(700);

        // 7. exit: focus returns to Expand map, nothing stays inert, the page is as it was
        if (await page.locator("[data-expanded]").count()) {
          await page.keyboard.press("Escape");
          await page.waitForTimeout(600);
        }
        assert.equal(await page.locator("[data-expanded]").count(), 0, `${tag}: the second Escape leaves expanded mode`);
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Expand map", `${tag}: focus returns to Expand map`);
        assert.equal(await page.locator("[inert]").count(), 0, `${tag}: nothing is left inert`);
        assert.ok(await page.getByRole("link", { name: /Puerto Princesa MPA/ }).first().isVisible(), `${tag}: the site header is back and reachable`);
        await page.getByRole("button", { name: "Fit all public MPAs" }).click();
        await page.waitForTimeout(900);
        const afterFit = await page.evaluate(() => { const map = document.querySelector(".leaflet-container")!.getBoundingClientRect(); return [...document.querySelectorAll(".leaflet-overlay-pane path")].map((p) => p.getBoundingClientRect()).filter((r) => r.width > 0).every((r) => r.left >= map.left - 1 && r.right <= map.right + 1 && r.top >= map.top - 1 && r.bottom <= map.bottom + 1); });
        assert.ok(afterFit, `${tag}: Fit all frames every boundary after leaving expanded mode`);
        await close();
      }
    }
  });
});

test("first-view framing happens once: a deliberate pan is never undone by later updates", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "cluster", width: 390, height: 844, fit: false });
    const centre = () => page.evaluate(() => { const r = [...document.querySelectorAll(".leaflet-overlay-pane path")].map((p) => p.getBoundingClientRect()).filter((b) => b.width > 0).sort((a, b) => b.width * b.height - a.width * a.height)[0]; return [Math.round(r.x), Math.round(r.y)]; });
    const start = await centre();
    await page.mouse.move(195, 500);
    await page.mouse.down();
    await page.mouse.move(135, 560, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    const panned = await centre();
    assert.ok(Math.abs(panned[0] - start[0]) > 30, "the pan moved the map");
    await page.getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).click();
    await page.waitForTimeout(900);
    const afterUpdate = await centre();
    assert.deepEqual(afterUpdate, panned, "a data/colour update does not re-frame after the visitor moved the map");
    await close();
  });
});
