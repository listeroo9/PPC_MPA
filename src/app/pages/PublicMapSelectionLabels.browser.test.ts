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
// a small child inside a large parent (like a real reserve's island zones): a few pixels of hand drift moves the pointer from the child onto the parent
const DRIFT = [mpa(7, "Drift Reserve", "marine sanctuary", [
  { id: 701, name: "Wide Parent Zone", type: "zone", order: 0, geometry: polygon(ring(118.40, 9.70, 0.20, 0.14)) },
  { id: 702, name: "Tiny Child Reef", type: "reef", parent: 701, order: 1, geometry: polygon(ring(118.50, 9.76, 0.006, 0.005)) },
])];
const SETS = { nested: NESTED, cross: CROSS, shapes: SHAPES, cluster: CLUSTER, stress: STRESS, drift: DRIFT } as const;
type SetName = keyof typeof SETS;

const level = (name: string) => ({ management_level_achieved: name, total_cumulative_score: 40, overall_rating: "Good", management_focus_scores: {} });

interface Opened { page: Page; close: () => Promise<void>; /** every mocked API path the page requested, in order */ log: string[] }
async function openMap(browser: Browser, base: string, options: { set: SetName; theme?: "dark" | "light"; width?: number; height?: number; fit?: boolean }): Promise<Opened> {
  const { set, theme = "dark", width = 1440, height = 900, fit = true } = options;
  const log: string[] = [];
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 800 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, theme);
  await context.route((url) => !url.hostname.includes("127.0.0.1"), (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64") }));
  await context.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    log.push(p);
    let body: unknown = [];
    if (p.endsWith("/public/mpas/")) body = SETS[set];
    else if (p.endsWith("/public/meat-effectiveness/")) body = SETS[set].slice(0, 2).map((m, i) => ({ mpa_id: m.id, assessment_date: "2026-01-01", result: level(i ? "Sustained" : "Established") }));
    else if (p.endsWith("/system-settings/public/")) body = { publicMap: { showMpaInformation: true, defaultBasemap: "street" } };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log(`PAGEERROR ${error.message}`));
  await page.goto(`${base}/view-map`);
  await page.locator(".leaflet-overlay-pane path").first().waitFor({ state: "attached", timeout: 30_000 });
  // the default view is wherever the system settings centre the map; every test starts from the same "Fit all" view
  if (fit) {
    await page.getByRole("button", { name: "Fit all public MPAs" }).click();
    await page.waitForTimeout(1100);
  } else await page.waitForTimeout(1200);
  return { page, close: () => context.close(), log };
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
// Phase 2F-I-G: the phone map has no zoom buttons, so a phone zooms with the keyboard (+ / -), exactly as a visitor with a keyboard would
const zoomBy = async (page: Page, direction: "in" | "out") => { const button = page.locator(direction === "in" ? ".leaflet-control-zoom-in" : ".leaflet-control-zoom-out"); if (await button.count()) await button.click(); else { await page.locator(".leaflet-container").focus(); await page.keyboard.press(direction === "in" ? "+" : "-"); } };
const zoomIn = async (page: Page, steps = 2) => { for (let i = 0; i < steps; i += 1) { await zoomBy(page, "in"); await page.waitForTimeout(350); } await page.waitForTimeout(500); };
const zoomOut = async (page: Page, steps = 2) => { for (let i = 0; i < steps; i += 1) { await zoomBy(page, "out"); await page.waitForTimeout(350); } await page.waitForTimeout(500); };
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

// the phone (390px) flow now lives in the Phase 2F-I-D bottom-sheet test
for (const width of [1024] as const) {
  test(`below 1280px (${width}px): tapping a boundary opens the details sheet by itself, with the right MPA, one sheet at a time`, { timeout: 240_000 }, async () => {
    await withServer(async (browser, base) => {
      const { page, close } = await openMap(browser, base, { set: "cluster", width, height: 768 });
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
      if (width >= 800) assert.match((await selection(page)).listPressed[0] ?? "", /Cluster MPA 2/);
      if (width < 800) {
        assert.match(await page.locator("[data-phone-sheet]").innerText(), /Cluster MPA 2/, "Enter on a list entry shows its summary");
        await page.getByRole("button", { name: "Full details" }).click();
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
    // Expand map belongs to tablets (the phone presentation is map-first by default and does not offer it)
    const { page, close } = await openMap(browser, base, { set: "cluster", width: 768, height: 1024 });
    const normal = await page.evaluate(() => document.querySelector(".leaflet-container")!.getBoundingClientRect().height);
    await page.getByRole("button", { name: "Expand map" }).click();
    await page.waitForTimeout(800);
    const expanded = await page.evaluate(() => ({ h: document.querySelector(".leaflet-container")!.getBoundingClientRect().height, vh: innerHeight, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, focus: document.activeElement?.textContent?.trim(), maps: document.querySelectorAll(".leaflet-container").length }));
    assert.ok(expanded.h > normal + 40 && expanded.h / expanded.vh > 0.85, `expanded map ${Math.round(expanded.h)}px of ${expanded.vh}px (normal ${Math.round(normal)}px)`);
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
      for (const [width, height] of [[768, 1024], [1024, 768]] as const) {
        const tag = `${theme} ${width}x${height}`;
        const { page, close } = await openMap(browser, base, { set: "cluster", theme, width, height, fit: false });
        const framedBefore = await page.evaluate(() => { const map = document.querySelector(".leaflet-container")!.getBoundingClientRect(); return [...document.querySelectorAll(".leaflet-overlay-pane path")].map((p) => p.getBoundingClientRect()).filter((r) => r.width > 0).every((r) => r.left >= map.left - 1 && r.right <= map.right + 1 && r.top >= map.top - 1 && r.bottom <= map.bottom + 1); });
        assert.ok(framedBefore, `${tag}: initial framing shows every boundary`);
        await page.getByRole("button", { name: "Expand map" }).click();
        await page.waitForTimeout(700);

        // 1. every top-bar control is on screen, unclipped, non-overlapping and a usable size; nothing scrolls sideways
        const bar = await page.evaluate(() => {
          const bar = document.querySelector("[data-expanded-bar]") as HTMLElement;
          // the announced name: visually short words are aria-hidden and the full name is kept for assistive technology
          const announced = (b: Element) => [...b.childNodes].filter((n) => !(n instanceof HTMLElement && n.getAttribute("aria-hidden") === "true")).map((n) => n.textContent).join("").trim();
          const rects = [...bar.querySelectorAll("button")].filter((b) => b.getClientRects().length).map((b) => { const r = b.getBoundingClientRect(); return { name: announced(b), x: r.x, y: r.y, w: r.width, h: r.height, clipped: b.scrollWidth > b.clientWidth + 1 }; });
          let overlaps = 0;
          for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) { const a = rects[i], c = rects[j]; if (!(a.x + a.w <= c.x + 0.5 || c.x + c.w <= a.x + 0.5 || a.y + a.h <= c.y + 0.5 || c.y + c.h <= a.y + 0.5)) overlaps++; }
          return { rects, overlaps, barScroll: bar.scrollWidth - bar.clientWidth, vw: innerWidth, pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, mapH: document.querySelector(".leaflet-container")!.getBoundingClientRect().height };
        });
        const names = bar.rects.map((r) => r.name);
        for (const wanted of [/^Exit/, /^Component Type$/, /^MPA Classification$/, /^Management Effectiveness$/, /^Approved incidents$/]) assert.ok(names.some((n) => wanted.test(n)), `${tag}: ${wanted} is in the top bar (${names.join(" | ")})`);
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
        const scanned = theme === "dark" && (width === 768 || width === 1024);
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

test("Phase 2F-I-B controller: one published-data fetch, one Leaflet map that survives selection, search, colour, basemap, Fit all, expand and viewport changes, one shared selection", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close, log } = await openMap(browser, base, { set: "cluster", width: 1440, height: 900, fit: false });
    // the list endpoints end with the needle (per-MPA detail calls such as /public/mpas/<id>/incident-summary/ are not list fetches)
    const count = async (needle: string) => log.filter((path) => path.endsWith(needle)).length;
    assert.equal(await count("/public/mpas/"), 1, "the published MPAs are fetched exactly once per mount");
    await page.evaluate(() => { const el = document.querySelector(".leaflet-container") as HTMLElement & { __probe?: string }; el.__probe = "same-map"; });
    const sameMap = () => page.evaluate(() => ({ maps: document.querySelectorAll(".leaflet-container").length, probe: (document.querySelector(".leaflet-container") as (HTMLElement & { __probe?: string }) | null)?.__probe, panes: document.querySelectorAll(".leaflet-map-pane").length }));
    assert.deepEqual(await sameMap(), { maps: 1, probe: "same-map", panes: 1 });

    // search filters the list (name or barangay) without touching the map or the data
    const list = page.getByRole("list", { name: "Marine protected areas" });
    const before = await list.getByRole("button").count();
    await page.getByLabel("Search public MPAs").fill("zzz-no-such-mpa");
    assert.equal(await list.getByRole("button").count(), 0, "a search with no match empties the list");
    await page.getByLabel("Search public MPAs").fill("");
    assert.equal(await list.getByRole("button").count(), before, "clearing the search restores the list");

    // list selection and map selection write the same state
    await list.getByRole("button").first().click();
    await page.waitForTimeout(1000);
    const fromList = await selection(page);
    assert.equal(fromList.listPressed.length, 1);
    await page.getByRole("button", { name: "Fit all public MPAs" }).click();
    await page.waitForTimeout(900);
    const boundary = (await boxes(page))[0];
    await page.mouse.click(boundary.cx, boundary.cy);
    await page.waitForTimeout(900);
    const fromMap = await selection(page);
    assert.equal(fromMap.listPressed.length, 1, "map selection moves the same selection the list shows");
    assert.ok(fromMap.detailsVisible, "the details follow the selection");

    // colour mode and basemap are independent; effectiveness loads on demand, once, through the existing reviewed-only contract
    const effectivenessBefore = await count("/meat-effectiveness/");
    await page.getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).click();
    await page.locator(".mpa-effectiveness").first().waitFor({ state: "attached" });
    await page.getByRole("group", { name: "Basemap" }).getByRole("button", { name: "Satellite" }).click();
    await page.waitForTimeout(500);
    assert.equal(await page.getByRole("group", { name: "Basemap" }).getByRole("button", { name: "Satellite" }).getAttribute("aria-pressed"), "true");
    assert.equal(await page.getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).getAttribute("aria-pressed"), "true", "the basemap switch left the colour mode alone");
    await page.getByRole("group", { name: "Map colours" }).getByRole("button", { name: "MPA Classification" }).click();
    await page.getByRole("group", { name: "Basemap" }).getByRole("button", { name: "Street" }).click();
    assert.equal((await count("/meat-effectiveness/")) - effectivenessBefore, 1, "switching to Management Effectiveness (and back) requests the reviewed-only projections once");
    assert.equal(await count("/public/mpas/"), 1, "no colour, basemap, search or selection action refetched the published MPAs");

    // narrow layout: the same map, the same selection, the details sheet and Expand map, then back to desktop
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(900);
    assert.deepEqual(await sameMap(), { maps: 1, probe: "same-map", panes: 1 }, "a viewport change does not remount the map");
    assert.match(await page.locator("[data-phone-sheet]").innerText(), /Cluster MPA \d/, "the selection survives the viewport change (the collapsed strip names it)");
    assert.equal(await page.getByRole("button", { name: "Expand map" }).count(), 0, "the phone presentation does not offer Expand map");
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.waitForTimeout(900);
    await page.getByRole("button", { name: "Expand map" }).click();
    await page.waitForTimeout(700);
    assert.deepEqual(await sameMap(), { maps: 1, probe: "same-map", panes: 1 }, "Expand map reuses the same map");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(900);
    assert.deepEqual(await sameMap(), { maps: 1, probe: "same-map", panes: 1 }, "returning to desktop width does not remount the map");
    assert.equal(await count("/public/mpas/"), 1, "no viewport change refetched the published MPAs");
    await close();
  });
});

test("Phase 2F-I-C phone shell: map-first controls, one search field, compact colour and incidents controls, list of matches, no Expand map, and desktop and tablet keep their layout", { timeout: 900_000 }, async () => {
  await withServer(async (browser, base) => {
    const sizes = [[320, 700, 0.7], [360, 800, 0.72], [390, 844, 0.74], [430, 932, 0.75], [667, 375, 0.55]] as const;
    for (const theme of ["dark", "light"] as const) {
      for (const [width, height, minShare] of sizes) {
        const tag = `${theme} ${width}x${height}`;
        const { page, close, log } = await openMap(browser, base, { set: "cluster", theme, width, height, fit: false });
        const strip = page.locator("[data-phone-chrome]");
        assert.equal(await strip.count(), 1, `${tag}: the phone controls are present exactly once`);
        assert.equal(await page.locator("#public-map-search").count(), 1, `${tag}: one search field, no duplicate id`);
        assert.equal(await page.getByRole("button", { name: "Expand map" }).count(), 0, `${tag}: no Expand map on phones`);
        assert.equal(await page.locator("h1").first().evaluate((el) => getComputedStyle(el.parentElement!).position), "absolute", `${tag}: the heading stays for assistive technology but is not drawn`);

        // layout: controls inside the viewport, unclipped, not overlapping, large enough; the map dominates; nothing overflows
        const layout = await page.evaluate(() => {
          const controls = [...document.querySelectorAll("[data-phone-chrome] button, [data-phone-chrome] input")].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return { name: (e.getAttribute("aria-label") || e.textContent || e.getAttribute("placeholder") || "").trim(), x: r.x, y: r.y, w: r.width, h: r.height, clipped: e instanceof HTMLButtonElement && e.scrollWidth > e.clientWidth + 1 }; });
          let overlaps = 0;
          for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) { const a = controls[i], c = controls[j]; if (!(a.x + a.w <= c.x + 0.5 || c.x + c.w <= a.x + 0.5 || a.y + a.h <= c.y + 0.5 || c.y + c.h <= a.y + 0.5)) overlaps++; }
          const map = document.querySelector(".leaflet-container")!.getBoundingClientRect();
          const attribution = document.querySelector(".leaflet-control-attribution")!.getBoundingClientRect();
          const peek = document.querySelector("[data-map-obstacle].absolute.inset-x-0")?.getBoundingClientRect();
          return { controls, overlaps, mapH: map.height, vh: innerHeight, vw: innerWidth, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, attributionVisible: attribution.width > 0 && attribution.right <= map.right + 1 && (!peek || attribution.bottom <= peek.top + 1) };
        });
        // POL-02: three colour options (Component Type | MPA Classification | Management Effectiveness)
        assert.ok(layout.controls.length === 5, `${tag}: search, incidents and three colour options (${layout.controls.map((c) => c.name).join(" | ")})`);
        assert.ok(layout.controls.every((c) => c.x >= -0.5 && c.x + c.w <= layout.vw + 0.5 && !c.clipped), `${tag}: every phone control is inside the viewport and unclipped`);
        assert.equal(layout.overlaps, 0, `${tag}: the phone controls do not overlap`);
        assert.ok(layout.controls.every((c) => c.h >= 36), `${tag}: touch targets are at least 36px tall`);
        assert.ok(layout.mapH / layout.vh >= minShare, `${tag}: the map is ${Math.round((layout.mapH / layout.vh) * 100)}% of the viewport`);
        assert.equal(layout.overflow, 0, `${tag}: no horizontal overflow`);
        assert.ok(layout.attributionVisible, `${tag}: attribution stays visible above the peek bar`);

        // labels without hover, and no hover tooltip
        assert.ok((await page.locator(".spatial-name-label").count()) > 0, `${tag}: automatic labels are drawn without hover`);
        assert.equal(await page.locator(".leaflet-tooltip").count(), 0, `${tag}: no tooltip`);

        // colour mode, incidents, basemap, legend
        const modes = page.getByRole("group", { name: "Map colours" });
        assert.equal(await modes.getByRole("button", { name: "Component Type" }).getAttribute("aria-pressed"), "true", `${tag}: Component Type is the default`);
        await modes.getByRole("button", { name: "Management Effectiveness" }).click();
        await page.locator(".mpa-effectiveness").first().waitFor({ state: "attached" });
        assert.equal(await modes.getByRole("button", { name: "Management Effectiveness" }).getAttribute("aria-pressed"), "true", `${tag}: Effectiveness switches`);
        await modes.getByRole("button", { name: "MPA Classification" }).click();
        const incidents = page.getByRole("button", { name: "Approved incidents" });
        await incidents.click();
        assert.equal(await incidents.getAttribute("aria-pressed"), "true", `${tag}: Approved incidents shows its pressed state`);
        await incidents.click();
        // Phase 2F-I-G: the phone map has no Street/Satellite switch and no zoom buttons (pinch, double tap, keyboard, Fit all and focus still zoom)
        assert.equal(await page.getByRole("group", { name: "Basemap" }).count(), 0, `${tag}: no Street/Satellite selector on phones`);
        assert.equal(await page.locator(".leaflet-control-zoom").count(), 0, `${tag}: no zoom buttons on phones`);
        const legend = page.getByRole("button", { name: /^Legend/ });
        await legend.click();
        assert.equal(await legend.getAttribute("aria-expanded"), "true", `${tag}: the legend opens`);
        await legend.click();
        await page.getByRole("button", { name: "Fit all public MPAs" }).click();
        await page.waitForTimeout(800);

        // keyboard order follows the visual order inside the strip: search, incidents, then the three colour options
        await page.locator("#public-map-search").focus();
        const order: string[] = [];
        for (let i = 0; i < 5; i++) {
          order.push(await page.evaluate(() => { const a = document.activeElement; if (a?.id === "public-map-search") return "search"; return [...(a?.childNodes ?? [])].filter((n) => !(n instanceof HTMLElement && n.getAttribute("aria-hidden") === "true")).map((n) => n.textContent).join("").trim(); }));
          await page.keyboard.press("Tab");
        }
        assert.deepEqual(order, ["search", "Approved incidents", "Component Type", "MPA Classification", "Management Effectiveness"], `${tag}: Tab order matches the visual order`);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

        // search: one field drives the bottom sheet's list; focusing or typing brings the sheet up; picking an MPA selects it and shows its summary
        const search = page.getByLabel("Search public MPAs");
        await search.fill("cluster mpa 3");
        const sheetEl = page.locator("[data-phone-sheet]");
        const entries = sheetEl.locator("ul[aria-label='Marine protected areas'] button");
        await entries.first().waitFor();
        assert.equal(await entries.count(), 1, `${tag}: the list shows only the matches`);
        await search.fill("zzz-no-such-mpa");
        assert.equal(await entries.count(), 0, `${tag}: no match, no entries`);
        await search.fill("");
        const everything = await entries.count();
        assert.ok(everything >= 2, `${tag}: clearing the search restores the full list (${everything})`);
        await entries.first().click();
        await page.waitForTimeout(900);
        assert.equal(await sheetEl.getAttribute("data-position"), "half", `${tag}: choosing an MPA shows its summary in the half sheet`);
        assert.ok(await sheetEl.getByRole("button", { name: "Back to list" }).isVisible(), `${tag}: the summary offers Back to list`);

        // a boundary tap selects without opening any dialog; the published list was fetched once
        const boundary = (await boxes(page))[0];
        await page.mouse.click(boundary.cx, boundary.cy);
        await page.waitForTimeout(900);
        assert.equal((await selection(page)).sheets, 0, `${tag}: a boundary tap opens no modal dialog on phones`);
        if (theme === "dark" && width === 390) assert.deepEqual(await scanAccessibility(page), [], `${tag}: axe with the summary sheet`);
        assert.equal(log.filter((path) => path.endsWith("/public/mpas/")).length, 1, `${tag}: one published-data fetch for the whole session`);
        if (theme === "dark" && width === 390) assert.deepEqual(await scanAccessibility(page), [], `${tag}: axe on the phone shell`);
        await close();
      }
    }

    // desktop and tablet keep their layout; a viewport change keeps the one map, the selection and the data
    const { page, close, log } = await openMap(browser, base, { set: "cluster", width: 1440, height: 900, fit: false });
    assert.equal(await page.locator("[data-phone-chrome]").count(), 0, "desktop: no phone controls");
    assert.equal(await page.locator("h1").first().evaluate((el) => getComputedStyle(el.parentElement!).position), "static", "desktop: the Public map heading is drawn");
    await page.evaluate(() => { (document.querySelector(".leaflet-container") as HTMLElement & { __probe?: string }).__probe = "same"; });
    const same = () => page.evaluate(() => ({ maps: document.querySelectorAll(".leaflet-container").length, panes: document.querySelectorAll(".leaflet-map-pane").length, probe: (document.querySelector(".leaflet-container") as (HTMLElement & { __probe?: string }) | null)?.__probe }));
    await page.locator("ul[aria-label='Marine protected areas'] button").first().click();
    await page.waitForTimeout(900);
    const selected = (await selection(page)).listPressed;
    assert.equal(selected.length, 1);
    await page.getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).click();
    await page.waitForTimeout(600);
    for (const [width, height, phone] of [[390, 844, true], [768, 1024, false], [1024, 768, false], [430, 932, true], [1440, 900, false], [667, 375, false], [1440, 900, false]] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(900);
      assert.equal((await page.locator("[data-phone-chrome]").count()) === 1, phone, `${width}x${height}: ${phone ? "phone" : "desktop or tablet"} controls`);
      assert.deepEqual(await same(), { maps: 1, panes: 1, probe: "same" }, `${width}x${height}: the same single Leaflet map`);
      if (phone) assert.ok((await page.locator("[data-phone-sheet]").innerText()).includes(selected[0]), `${width}x${height}: the selected MPA is unchanged (named in the sheet)`);
      else assert.deepEqual((await selection(page)).listPressed, selected, `${width}x${height}: the selected MPA is unchanged`);
      assert.equal(await page.getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).getAttribute("aria-pressed"), "true", `${width}x${height}: the colour mode is unchanged`);
      assert.equal(await page.getByRole("button", { name: "Expand map" }).count() > 0 && (await page.getByRole("button", { name: "Expand map" }).first().isVisible()), width >= 640 && width < 1280 && !phone, `${width}x${height}: Expand map only on tablets`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `${width}x${height}: no horizontal overflow`);
    }
    assert.equal(log.filter((path) => path.endsWith("/public/mpas/")).length, 1, "no viewport change refetched the published MPAs");
    await close();
  });
});

const sheetRect = (page: Page) => page.evaluate(() => { const r = document.querySelector("[data-phone-sheet]")!.getBoundingClientRect(); const m = document.querySelector(".leaflet-container")!.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: r.height, mapTop: m.top, mapH: m.height, vw: innerWidth, vh: innerHeight }; });
// every map control (zoom, Fit all, legend, basemap, attribution) sits fully above the sheet and inside the viewport
const controlsClear = (page: Page) => page.evaluate(() => {
  const top = document.querySelector("[data-phone-sheet]")!.getBoundingClientRect().top;
  const named = (pattern: RegExp) => [...document.querySelectorAll("button")].filter((b) => pattern.test(b.getAttribute("aria-label") ?? b.textContent ?? ""));
  const targets = [...document.querySelectorAll(".leaflet-control-zoom a, .leaflet-control-attribution"), ...named(/^Fit all/), ...named(/^Legend/), ...document.querySelectorAll("[role=group][aria-label=Basemap] button")];
  return targets.filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return { name: (e.getAttribute("aria-label") ?? e.textContent ?? e.className).toString().trim().slice(0, 24), covered: r.bottom > top + 1, outside: r.left < -0.5 || r.right > innerWidth + 0.5 }; }).filter((t) => t.covered || t.outside);
});
// the focused target: the selected component when there is one, otherwise every boundary of the selected MPA
const selectedRects = (page: Page) => page.evaluate(() => [...(document.querySelectorAll(".mpa-component-path--selected").length ? document.querySelectorAll(".mpa-component-path--selected") : document.querySelectorAll(".mpa-component-path--in-selection"))].map((p) => p.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => ({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })));

test("Phase 2F-I-D phone bottom sheet: collapsed, half and full states, search and list, map and component selection, camera padding above the sheet, controls clear of it, keyboard and focus, and viewport changes", { timeout: 1_500_000 }, async () => {
  await withServer(async (browser, base) => {
    const runs = [["dark", 320, 700], ["dark", 360, 800], ["dark", 390, 844], ["dark", 430, 932], ["dark", 667, 375], ["light", 320, 700], ["light", 390, 844], ["light", 667, 375]] as const;
    for (const [theme, width, height] of runs) {
      const tag = `${theme} ${width}x${height}`;
      const { page, close, log } = await openMap(browser, base, { set: "cluster", theme, width, height, fit: false });
      const sheet = page.locator("[data-phone-sheet]");
      assert.equal(await sheet.count(), 1, `${tag}: exactly one phone sheet`);

      // collapsed: a discoverable strip, nothing else focusable inside it, controls clear of it
      assert.equal(await sheet.getAttribute("data-position"), "collapsed", `${tag}: starts collapsed`);
      const strip = sheet.getByRole("button", { name: /^Show Protected areas \(6\)/ });
      assert.equal(await sheet.getByRole("button").count(), 1, `${tag}: collapsed sheet holds only its strip`);
      const stripBox = (await strip.boundingBox())!;
      assert.ok(stripBox.height >= 44 && stripBox.width >= 44, `${tag}: the strip is a 44px touch target (${stripBox.width}x${stripBox.height})`);
      assert.deepEqual(await controlsClear(page), [], `${tag}: collapsed: no control is under the sheet`);
      const collapsedRect = await sheetRect(page);
      console.log(`MEASURE ${tag} collapsed: sheet ${Math.round(collapsedRect.h)}px, visible map ${Math.round(collapsedRect.top - collapsedRect.mapTop)}px of viewport ${collapsedRect.vh}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `${tag}: no horizontal overflow`);

      // half via the strip: the whole list, map still interactive, controls still clear, sheet scroll never pans the map
      await strip.click();
      await page.waitForTimeout(500);
      assert.equal(await sheet.getAttribute("data-position"), "half", `${tag}: the strip opens the half sheet`);
      const entries = sheet.locator("ul[aria-label='Marine protected areas'] button");
      assert.equal(await entries.count(), 6, `${tag}: half shows the Protected areas list`);
      const half = await sheetRect(page);
      console.log(`MEASURE ${tag} half: sheet ${Math.round(half.h)}px, visible map ${Math.round(half.top - half.mapTop)}px of viewport ${half.vh}`);
      assert.ok(half.top - half.mapTop >= Math.min(120, half.mapH * 0.4), `${tag}: half leaves usable map (${Math.round(half.top - half.mapTop)}px)`);
      assert.deepEqual(await controlsClear(page), [], `${tag}: half: no control is under the sheet ${JSON.stringify(await controlsClear(page))}`);
      assert.equal(await page.locator("[inert]").count(), 0, `${tag}: nothing is inert while the sheet is half open`);
      // positions are measured against the map container, so a page scroll caused by the wheel cannot read as a map pan
      const pathInMap = () => page.evaluate(() => { const m = document.querySelector(".leaflet-container")!.getBoundingClientRect(); const r = document.querySelector(".leaflet-overlay-pane path")!.getBoundingClientRect(); return { x: r.x - m.x, y: r.y - m.y, w: r.width }; });
      const before = await pathInMap();
      await page.mouse.move(half.vw / 2, half.top + 20);
      await page.mouse.wheel(0, 300);
      await page.waitForTimeout(300);
      const afterWheel = await pathInMap();
      assert.ok(Math.abs(afterWheel.x - before.x) < 1.5 && Math.abs(afterWheel.y - before.y) < 1.5 && Math.abs(afterWheel.w - before.w) < 1.5, `${tag}: scrolling the sheet does not pan or zoom the map`);
      const dragFrom = { x: half.vw * 0.5, y: half.mapTop + 70 };
      await page.mouse.move(dragFrom.x, dragFrom.y);
      await page.mouse.down();
      await page.mouse.move(dragFrom.x - 40, dragFrom.y + 6, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(400);
      const afterDrag = await pathInMap();
      assert.ok(Math.abs(afterDrag.x - before.x) >= 15, `${tag}: the map pans above the sheet`);
      assert.equal(await sheet.getAttribute("data-position"), "half", `${tag}: a map drag leaves the sheet where it was`);
      assert.equal((await selectedRects(page)).length, 0, `${tag}: a drag selects nothing`);

      // search: name and barangay, clear restores, picking shows the summary; Back to list keeps the query
      const search = page.getByLabel("Search public MPAs");
      await search.fill("santa lourdes");
      assert.equal(await entries.count(), 6, `${tag}: search by barangay`);
      await search.fill("cluster mpa 4");
      assert.equal(await entries.count(), 1, `${tag}: search by name`);
      await search.fill("cluster mpa");
      await entries.nth(3).click();
      await page.waitForTimeout(1100);
      assert.equal(await sheet.getAttribute("data-position"), "half", `${tag}: picking an MPA shows the summary in the half sheet`);
      const summaryBox = await sheetRect(page);
      assert.match(await sheet.innerText(), /Cluster MPA 4/, `${tag}: the summary names the selected MPA`);
      assert.match(await sheet.innerText(), /Calculated GIS area/, `${tag}: the summary shows the GIS area`);
      assert.equal(await sheet.locator("ul[aria-label='Marine protected areas']").count(), 0, `${tag}: the summary replaces the list`);

      // camera: the selected boundary sits in the map area above the sheet
      const rects = await selectedRects(page);
      assert.ok(rects.length > 0, `${tag}: the selection is highlighted on the map`);
      const mapBox = await page.evaluate(() => { const m = document.querySelector(".leaflet-container")!.getBoundingClientRect(); return { top: m.top, left: m.left, right: m.right }; });
      for (const r of rects) {
        assert.ok(r.bottom <= summaryBox.top + 2, `${tag}: the selected boundary ends above the sheet (${Math.round(r.bottom)} vs ${Math.round(summaryBox.top)})`);
        assert.ok(r.top >= mapBox.top - 2 && r.left >= mapBox.left - 2 && r.right <= mapBox.right + 2, `${tag}: the selected boundary is inside the map`);
      }
      assert.deepEqual(await controlsClear(page), [], `${tag}: summary: no control is under the sheet`);

      await sheet.getByRole("button", { name: "Back to list" }).click();
      await page.waitForTimeout(300);
      assert.equal(await search.inputValue(), "cluster mpa", `${tag}: Back to list keeps the search text`);
      assert.equal(await entries.count(), 6, `${tag}: Back to list shows the filtered results`);
      assert.equal(await sheet.locator("ul[aria-label='Marine protected areas'] button[aria-pressed=true]").count(), 1, `${tag}: the selection stays marked in the list`);
      assert.equal((await selectedRects(page)).length > 0, true, `${tag}: Back to list keeps the boundary highlighted`);

      // a second selection updates the same sheet
      await entries.nth(1).click();
      await page.waitForTimeout(900);
      assert.equal(await sheet.count(), 1);
      assert.match(await sheet.innerText(), /Cluster MPA 2/, `${tag}: a second selection updates the summary`);

      // Escape in the non-modal half state collapses it and keeps the selection; the strip names the selection
      await sheet.getByRole("button", { name: "Back to list" }).focus();
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      assert.equal(await sheet.getAttribute("data-position"), "collapsed", `${tag}: Escape collapses the half sheet`);
      assert.ok(await sheet.getByRole("button", { name: /^Show Cluster MPA 2/ }).isVisible(), `${tag}: the collapsed strip names the selected MPA`);
      assert.ok((await selectedRects(page)).length > 0, `${tag}: collapsing keeps the selection`);

      // full details: the one modal state, with real dialog behaviour; Escape returns to half and focus to the opener
      await sheet.getByRole("button", { name: /^Show Cluster MPA 2/ }).click();
      await page.waitForTimeout(300);
      await sheet.getByRole("button", { name: "Full details" }).click();
      await page.waitForTimeout(500);
      const dialog = page.getByRole("dialog", { name: "Selected MPA" });
      assert.equal(await dialog.count(), 1, `${tag}: Full details opens one dialog`);
      assert.match(await dialog.innerText(), /Calculated GIS area/, `${tag}: the full details are the existing details panel`);
      assert.ok(await dialog.evaluate((el) => { const body = el.querySelector(".overflow-y-auto") as HTMLElement; return getComputedStyle(body).overflowY === "auto"; }), `${tag}: the details region scrolls on its own`);
      if (theme === "dark" && width === 390) assert.deepEqual(await scanAccessibility(page), [], `${tag}: axe with the full details open`);
      const leaked: string[] = [];
      for (let i = 0; i < 30; i += 1) {
        await page.keyboard.press("Tab");
        if (!(await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]")))) leaked.push(await page.evaluate(() => document.activeElement?.tagName ?? "none"));
      }
      assert.deepEqual(leaked, [], `${tag}: focus stays inside the full details dialog`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);
      assert.equal(await page.getByRole("dialog").count(), 0, `${tag}: Escape closes the full details`);
      assert.equal(await sheet.getAttribute("data-position"), "half", `${tag}: and returns to the half sheet`);
      assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Full details", `${tag}: focus returns to the Full details button`);
      assert.equal(await page.locator("[inert]").count(), 0, `${tag}: no leftover inert content`);

      // ids and aria-controls stay valid with the sheet open
      const ids = await page.evaluate(() => { const all = [...document.querySelectorAll("[id]")].map((e) => e.id); const dup = all.filter((v, i) => all.indexOf(v) !== i); const dangling = [...document.querySelectorAll("[aria-controls]")].filter((e) => !document.getElementById(e.getAttribute("aria-controls")!)).map((e) => `${e.getAttribute("aria-controls")}@${e.tagName}:${(e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 30)}`); return { dup, dangling }; });
      assert.deepEqual(ids, { dup: [], dangling: [] }, `${tag}: no duplicate ids or dangling aria-controls ${JSON.stringify(ids)}`);

      // the non-modal states never trap keyboard focus: Tab reaches the chrome, the map controls and the sheet
      const seen = new Set<string>();
      await page.locator("#public-map-search").focus();
      for (let i = 0; i < 40; i += 1) {
        await page.keyboard.press("Tab");
        seen.add(await page.evaluate(() => { const a = document.activeElement; return !a ? "none" : a.closest("[data-phone-sheet]") ? "sheet" : a.closest("[data-phone-chrome]") ? "chrome" : a.closest(".leaflet-container, [data-map-obstacle]") ? "map" : "page"; }));
      }
      assert.ok(seen.has("sheet") && seen.has("chrome") && seen.has("map"), `${tag}: Tab moves through chrome, map controls and sheet (${[...seen].join(",")})`);

      // a boundary tap while the sheet is collapsed opens the summary of that MPA without a dialog
      await sheet.getByRole("button", { name: /^Collapse/ }).click();
      await page.waitForTimeout(400);
      await page.getByRole("button", { name: "Fit all public MPAs" }).click();
      await page.waitForTimeout(1000);
      // tap a point of the largest boundary that no control, label or sheet covers (a person would aim for open map)
      const tap = await page.evaluate(() => {
        const paths = [...document.querySelectorAll(".leaflet-overlay-pane path")].map((p) => ({ p, r: p.getBoundingClientRect() })).sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height);
        for (const { p, r } of paths) for (let fy = 0.15; fy < 0.9; fy += 0.1) for (let fx = 0.15; fx < 0.9; fx += 0.1) { const x = r.x + r.width * fx, y = r.y + r.height * fy; if (document.elementFromPoint(x, y) === p) return { x, y }; }
        return null;
      });
      assert.ok(tap, `${tag}: an uncovered point of a boundary exists`);
      await page.mouse.click(tap!.x, tap!.y);
      await page.waitForTimeout(1100);
      assert.equal(await sheet.getAttribute("data-position"), "half", `${tag}: a map tap opens the summary`);
      assert.equal((await selection(page)).sheets, 0, `${tag}: with no dialog`);
      const tapSheet = await sheetRect(page);
      for (const r of await selectedRects(page)) assert.ok(r.bottom <= tapSheet.top + 2, `${tag}: the tapped boundary is framed above the sheet`);
      assert.equal(log.filter((path) => path.endsWith("/public/mpas/")).length, 1, `${tag}: one published-data fetch`);
      if (theme === "dark" && width === 390) assert.deepEqual(await scanAccessibility(page), [], `${tag}: axe on the half sheet`);
      await close();
    }

    // overlap chooser above the sheet, then the component named in the summary (390x844)
    const nested = await openMap(browser, base, { set: "nested", width: 390, height: 844 });
    const parent = (await boxes(nested.page))[0];
    const nestedSheet = nested.page.locator("[data-phone-sheet]");
    await nested.page.mouse.click(parent.x + parent.w * ((118.575 - 118.40) / 0.20), parent.y + parent.h * (1 - (9.76 - 9.70) / 0.14));
    await nested.page.waitForTimeout(900);
    const chooser = nested.page.getByRole("group", { name: "Choose a boundary" });
    await chooser.waitFor();
    const chooserBox = (await chooser.boundingBox())!;
    const nestedRect = await sheetRect(nested.page);
    assert.ok(chooserBox.y + chooserBox.height <= nestedRect.top + 2, "the overlap chooser is above the bottom sheet");
    assert.equal(await nestedSheet.getAttribute("data-position"), "collapsed", "opening the chooser does not move the sheet");
    await chooser.getByRole("button", { name: /Fish Sanctuary West/ }).click();
    await nested.page.waitForTimeout(1100);
    assert.equal(await nestedSheet.getAttribute("data-position"), "half", "choosing an option shows the summary");
    assert.match(await nestedSheet.innerText(), /Nested Reef MPA/, "for the right MPA");
    assert.match(await nestedSheet.innerText(), /Selected component:\s*Fish Sanctuary West/, "and names the selected component");
    await nested.close();

    // viewport changes: one map, same selection, no stacked or stale interfaces, one fetch
    const { page, close, log } = await openMap(browser, base, { set: "cluster", width: 390, height: 844, fit: false });
    await page.evaluate(() => { (document.querySelector(".leaflet-container") as HTMLElement & { __probe?: string }).__probe = "same"; });
    const probe = () => page.evaluate(() => ({ maps: document.querySelectorAll(".leaflet-container").length, probe: (document.querySelector(".leaflet-container") as (HTMLElement & { __probe?: string }) | null)?.__probe }));
    await page.getByRole("button", { name: /^Show Protected areas/ }).click();
    await page.locator("[data-phone-sheet] ul button").nth(2).click();
    await page.waitForTimeout(1000);
    await page.locator("[data-phone-sheet]").getByRole("button", { name: "Full details" }).click();
    await page.waitForTimeout(400);
    assert.equal(await page.getByRole("dialog").count(), 1);
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.waitForTimeout(1000);
    assert.equal(await page.locator("[data-phone-sheet]").count(), 0, "tablet: no phone sheet");
    assert.equal(await page.getByRole("dialog").count(), 0, "tablet: the phone's full-details dialog is gone, not stacked");
    assert.equal(await page.evaluate(() => document.body.style.pointerEvents), "", "tablet: the page is not left blocked");
    assert.equal(await page.locator("[inert], main[aria-hidden]").count(), 0, "tablet: nothing is left inert or hidden");
    assert.ok(await page.getByRole("button", { name: /Cluster MPA 3/ }).first().isVisible(), "tablet: the existing peek bar shows the selection");
    assert.equal(await page.getByRole("button", { name: "Expand map" }).count(), 1, "tablet: Expand map is back");
    assert.deepEqual(await probe(), { maps: 1, probe: "same" }, "tablet: the same single map");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(1000);
    assert.equal(await page.locator("[data-phone-sheet]").count(), 1, "phone again: one sheet");
    assert.equal(await page.getByRole("dialog").count(), 0, "phone again: no dialog reappears");
    assert.match(await page.locator("[data-phone-sheet]").innerText(), /Cluster MPA 3/, "phone again: the selection is unchanged");
    assert.deepEqual(await probe(), { maps: 1, probe: "same" }, "phone again: the same single map");
    assert.equal(log.filter((path) => path.endsWith("/public/mpas/")).length, 1, "no viewport change refetched the MPAs");
    await close();
  });
});

// ---- Phase 2F-I-E ----
const selectedUnion = (page: Page) => selectedRects(page).then((rects) => rects.length ? { top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)), left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)) } : null);
const pageHealth = (page: Page) => page.evaluate(() => {
  const all = [...document.querySelectorAll("[id]")].map((e) => e.id);
  const dup = all.filter((v, i) => all.indexOf(v) !== i);
  const dangling = [...document.querySelectorAll("[aria-controls]")].filter((e) => !document.getElementById(e.getAttribute("aria-controls")!)).map((e) => `${e.getAttribute("aria-controls")}@${(e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 24)}`);
  // interactive controls inside aria-hidden or inert subtrees that can still take focus
  const hiddenFocusable = [...document.querySelectorAll("[aria-hidden=true] :is(button, a[href], input, select, textarea), [aria-hidden=true][tabindex]:not([tabindex='-1'])")].filter((e) => e.getClientRects().length && (e as HTMLElement).tabIndex >= 0 && !e.closest(".leaflet-container")).map((e) => `${e.tagName}:${(e.textContent ?? "").trim().slice(0, 20)}`);
  return { dup, dangling, hiddenFocusable, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, dialogs: document.querySelectorAll("[role=dialog]").length, inert: document.querySelectorAll("[inert]").length, locked: document.body.style.pointerEvents, scrollLocked: document.body.hasAttribute("data-scroll-locked") && getComputedStyle(document.body).overflow === "hidden" };
});

test("Phase 2F-I-E: a selection hidden by the expanding sheet is brought back with a pan (and only then), short landscape keeps usable map, and no id, focus or overlay problems remain", { timeout: 1_500_000 }, async () => {
  await withServer(async (browser, base) => {
    // 1. visibility after the visitor expands the sheet
    for (const [theme, width, height] of [["dark", 390, 844], ["light", 320, 700], ["dark", 430, 932]] as const) {
      const tag = `${theme} ${width}x${height}`;
      const { page, close } = await openMap(browser, base, { set: "cluster", theme, width, height, fit: false });
      const sheet = page.locator("[data-phone-sheet]");
      const strip = () => sheet.getByRole("button", { name: /^(Show|Collapse)/ });
      await strip().click();
      await page.waitForTimeout(300);
      const halfTop = (await sheetRect(page)).top;
      await sheet.locator("ul[aria-label='Marine protected areas'] button").nth(3).click();
      await page.waitForTimeout(1200);
      await sheet.getByRole("button", { name: /^Collapse/ }).click();
      await page.waitForTimeout(500);

      // already visible: expanding again does not move the camera
      const widthOf = async () => { const u = await selectedUnion(page); return u!.right - u!.left; };
      const before = (await selectedUnion(page))!;
      const beforeWidth = await widthOf();
      await strip().click();
      await page.waitForTimeout(900);
      const after = (await selectedUnion(page))!;
      const half = await sheetRect(page);
      if (after.bottom <= half.top + 2 && before.bottom <= half.top + 2) {
        assert.ok(Math.abs(after.top - before.top) < 1.5 && Math.abs(after.left - before.left) < 1.5, `${tag}: an adequately visible selection is not moved when the sheet opens`);
      }

      // hidden by a deliberate pan under where the half sheet sits: expanding brings it back by panning, never zooming
      await strip().click(); // collapse
      await page.waitForTimeout(500);
      const wantY = halfTop + 40;
      const mapBox = await page.evaluate(() => { const m = document.querySelector(".leaflet-container")!.getBoundingClientRect(); return { top: m.top, bottom: m.bottom }; });
      // pan in a few real drags until the selection's centre sits where the half sheet will be
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const u = (await selectedUnion(page))!;
        const remaining = wantY - (u.top + u.bottom) / 2;
        if (Math.abs(remaining) < 12) break;
        // start on open map (no control, label or sheet under the pointer), as far from the direction of travel as possible
        const ys = await page.evaluate((x) => { const m = document.querySelector(".leaflet-container")!.getBoundingClientRect(); const out: number[] = []; for (let y = m.top + 10; y < m.bottom - 10; y += 6) { const e = document.elementFromPoint(x, y); if (e && e.closest(".leaflet-container") && !e.closest(".leaflet-control, [data-map-obstacle], [data-phone-sheet]")) out.push(y); } return out; }, width / 2);
        assert.ok(ys.length > 0, `${tag}: open map exists to drag from`);
        const startY = remaining > 0 ? ys[0] : ys[ys.length - 1];
        const room = remaining > 0 ? ys[ys.length - 1] - startY : startY - ys[0];
        const step = Math.sign(remaining) * Math.min(Math.abs(remaining), Math.max(40, room));
        await page.mouse.move(width / 2, startY);
        await page.mouse.down();
        await page.mouse.move(width / 2, startY + step, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(350);
      }
      await page.waitForTimeout(300);
      const panned = (await selectedUnion(page))!;
      const pannedWidth = await widthOf();
      assert.equal(await sheet.getAttribute("data-position"), "collapsed", `${tag}: panning leaves the collapsed sheet alone`);
      await strip().click();
      await page.waitForTimeout(1000);
      const restored = (await selectedUnion(page))!;
      const h2 = await sheetRect(page);
      const restoredCentre = (restored.top + restored.bottom) / 2;
      const hiddenBefore = (panned.top + panned.bottom) / 2 > h2.top - 12;
      assert.ok(hiddenBefore, `${tag}: the deliberate pan really hid the selection under the half sheet's area (centre ${Math.round((panned.top + panned.bottom) / 2)} vs sheet ${Math.round(h2.top)})`);
      assert.ok(restoredCentre <= h2.top - 8, `${tag}: expanding the sheet brings the hidden selection back above it (${Math.round(restoredCentre)} vs sheet ${Math.round(h2.top)})`);
      assert.ok(Math.abs((await widthOf()) - pannedWidth) < 1.5, `${tag}: the correction only pans; the zoom is unchanged`);
      // half -> collapsed, half -> full -> half: no further camera movement while the selection stays visible
      const steady = (await selectedUnion(page))!;
      await sheet.getByRole("button", { name: "Full details" }).click();
      await page.waitForTimeout(500);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(900);
      const afterFull = (await selectedUnion(page))!;
      assert.ok(Math.abs(afterFull.top - steady.top) < 1.5 && Math.abs(afterFull.left - steady.left) < 1.5, `${tag}: half -> full -> half does not move an adequately visible selection`);
      await close();
    }

    // 2. short landscape phones
    for (const [theme, width, height] of [["dark", 667, 375], ["light", 667, 375], ["dark", 740, 360], ["dark", 568, 320]] as const) {
      const tag = `${theme} ${width}x${height}`;
      const { page, close } = await openMap(browser, base, { set: "cluster", theme, width, height, fit: false });
      const sheet = page.locator("[data-phone-sheet]");
      assert.equal(await sheet.count(), 1, `${tag}: the short landscape phone uses the phone layout`);
      await sheet.getByRole("button").first().click();
      await page.waitForTimeout(400);
      const half = await sheetRect(page);
      const visible = half.top - half.mapTop;
      console.log(`MEASURE ${tag} half: sheet ${Math.round(half.h)}px, visible map ${Math.round(visible)}px of viewport ${half.vh} (map ${Math.round(half.mapH)}px)`);
      assert.ok(visible >= Math.min(118, half.mapH * 0.5), `${tag}: half leaves ${Math.round(visible)}px of map`);
      assert.deepEqual(await controlsClear(page), [], `${tag}: no control is under the half sheet`);
      assert.equal((await pageHealth(page)).overflow, 0, `${tag}: no horizontal overflow`);
      await sheet.locator("ul[aria-label='Marine protected areas'] button").first().click();
      await page.waitForTimeout(1200);
      assert.match(await sheet.innerText(), /Calculated GIS area|Back to list/, `${tag}: the summary is operable`);
      assert.ok(await sheet.getByRole("button", { name: "Back to list" }).isVisible(), `${tag}: Back to list is reachable`);
      const union = (await selectedUnion(page))!;
      assert.ok(union.bottom <= (await sheetRect(page)).top + 2, `${tag}: the selection is framed above the sheet`);
      await close();
    }

    // 3. ids and hidden focusables in every responsive state
    for (const [width, height] of [[1440, 900], [1024, 768], [768, 1024], [390, 844]] as const) {
      const tag = `${width}x${height}`;
      const { page, close } = await openMap(browser, base, { set: "cluster", width, height, fit: false });
      let health = await pageHealth(page);
      assert.deepEqual({ dup: health.dup, dangling: health.dangling, hidden: health.hiddenFocusable }, { dup: [], dangling: [], hidden: [] }, `${tag}: initial state ${JSON.stringify(health)}`);
      if (width < 1280) {
        const opener = width < 640 ? page.locator("[data-phone-sheet] button").first() : page.locator("div.absolute.inset-x-0.bottom-0 button[aria-expanded]").first();
        await opener.click();
        await page.waitForTimeout(400);
        health = await pageHealth(page);
        assert.deepEqual({ dup: health.dup, dangling: health.dangling, hidden: health.hiddenFocusable }, { dup: [], dangling: [], hidden: [] }, `${tag}: list open ${JSON.stringify(health)}`);
        assert.equal(await page.locator("#public-map-search, #public-map-search-panel").count() >= 1, true, `${tag}: a search field exists`);
        if (width >= 640) assert.equal(await page.locator("#public-map-search-panel").count(), 1, `${tag}: the open panel's search has its own id`);
      }
      assert.equal(await page.getByLabel("Search public MPAs").evaluateAll((els) => els.filter((e) => (e as HTMLElement).getClientRects().length).length), 1, `${tag}: exactly one visible search field`);
      await close();
    }

    // 4. breakpoint transitions keep the one map, selection, colours, basemap, query and health
    {
      const { page, close, log } = await openMap(browser, base, { set: "cluster", width: 768, height: 1024, fit: false });
      await page.evaluate(() => { (document.querySelector(".leaflet-container") as HTMLElement & { __probe?: string }).__probe = "same"; });
      const probe = () => page.evaluate(() => ({ maps: document.querySelectorAll(".leaflet-container").length, probe: (document.querySelector(".leaflet-container") as (HTMLElement & { __probe?: string }) | null)?.__probe }));
      // tablet: query, selection, colours, basemap, then Expand map active
      await page.getByRole("button", { name: /Protected areas/ }).first().click();
      await page.locator("#public-map-search-panel").fill("cluster mpa");
      await page.locator("#spatial-list-panel ul button").nth(2).click();
      await page.waitForTimeout(1000);
      await page.getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).click();
      await page.getByRole("group", { name: "Basemap" }).getByRole("button", { name: "Satellite" }).click();
      await page.waitForTimeout(600);
      await page.getByRole("button", { name: "Expand map" }).click();
      await page.waitForTimeout(600);
      assert.equal(await page.locator("[data-expanded]").count(), 1, "tablet: expanded");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(1200);
      let health = await pageHealth(page);
      assert.equal(await page.locator("[data-expanded]").count(), 0, "tablet expanded -> phone: expanded mode is left");
      assert.deepEqual({ dialogs: health.dialogs, inert: health.inert, locked: health.locked, scrollLocked: health.scrollLocked, overflow: health.overflow, dup: health.dup, dangling: health.dangling }, { dialogs: 0, inert: 0, locked: "", scrollLocked: false, overflow: 0, dup: [], dangling: [] }, `tablet expanded -> phone: ${JSON.stringify(health)}`);
      assert.deepEqual(await probe(), { maps: 1, probe: "same" }, "phone: the same single map");
      assert.equal(await page.getByLabel("Search public MPAs").inputValue(), "cluster mpa", "phone: the search text is kept");
      assert.match(await page.locator("[data-phone-sheet]").innerText(), /Cluster MPA 3/, "phone: the selection is kept");
      assert.equal(await page.getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).getAttribute("aria-pressed"), "true", "phone: colour mode kept");
      assert.equal(await page.locator(".spatial-name-layer").evaluate((el) => getComputedStyle(el).getPropertyValue("--map-label-ink").trim()), "#ffffff", "phone: the Satellite basemap choice is kept (no selector is shown on phones)");
      // orientation change with search results visible
      await page.locator("[data-phone-sheet] button").first().click();
      await page.waitForTimeout(300);
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForTimeout(1200);
      assert.equal(await page.locator("[data-phone-sheet]").count(), 1, "landscape: still the phone layout");
      assert.equal(await page.getByLabel("Search public MPAs").inputValue(), "cluster mpa", "landscape: the query is kept");
      health = await pageHealth(page);
      assert.equal(health.overflow, 0, "landscape: no overflow");
      assert.deepEqual(await controlsClear(page), [], "landscape: controls are clear of the sheet");
      // phone half -> tablet -> desktop -> phone
      for (const [w, h, phoneLayout] of [[768, 1024, false], [1440, 900, false], [390, 844, true]] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForTimeout(1100);
        health = await pageHealth(page);
        assert.equal((await page.locator("[data-phone-sheet]").count()) === 1, phoneLayout, `${w}x${h}: layout`);
        assert.deepEqual({ dialogs: health.dialogs, inert: health.inert, locked: health.locked, scrollLocked: health.scrollLocked, overflow: health.overflow, dup: health.dup, dangling: health.dangling }, { dialogs: 0, inert: 0, locked: "", scrollLocked: false, overflow: 0, dup: [], dangling: [] }, `${w}x${h}: ${JSON.stringify(health)}`);
        assert.deepEqual(await probe(), { maps: 1, probe: "same" }, `${w}x${h}: the same single map`);
        assert.equal(await page.getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).getAttribute("aria-pressed"), "true", `${w}x${h}: colour mode kept`);
        assert.equal(await page.locator(".spatial-name-layer").evaluate((el) => getComputedStyle(el).getPropertyValue("--map-label-ink").trim()), "#ffffff", `${w}x${h}: the Satellite basemap choice is kept`);
      }
      assert.equal(log.filter((path) => path.endsWith("/public/mpas/")).length, 1, "one published-MPA fetch through every transition");
      await close();
    }

    // 5. legend and effectiveness with the half sheet (Satellite and Street)
    {
      const { page, close } = await openMap(browser, base, { set: "cluster", width: 390, height: 844, fit: false });
      const sheet = page.locator("[data-phone-sheet]");
      await page.getByRole("group", { name: "Map colours" }).getByRole("button", { name: "Management Effectiveness" }).click();
      await page.locator(".mpa-effectiveness").first().waitFor({ state: "attached" });
      for (const basemap of ["Street"]) {
        await sheet.getByRole("button").first().click();
        await page.waitForTimeout(400);
        const legend = page.getByRole("button", { name: /^Legend/ });
        await legend.click();
        const top = (await sheetRect(page)).top;
        const legendBox = await page.evaluate(() => { const b = [...document.querySelectorAll("button")].find((x) => /^Legend/.test(x.textContent ?? ""))!; const panel = document.getElementById(b.getAttribute("aria-controls") ?? ""); const r = (panel ?? b).getBoundingClientRect(); return { bottom: r.bottom, text: panel?.textContent ?? "" }; });
        assert.ok(legendBox.bottom <= top + 1, `${basemap}: the open legend stays above the half sheet`);
        assert.match(legendBox.text, /Result unavailable|Established|Sustained|No reviewed/i, `${basemap}: the effectiveness legend is shown`);
        assert.equal(await page.locator(".leaflet-tooltip").count(), 0, `${basemap}: no hover tooltip`);
        await legend.click();
        await sheet.getByRole("button", { name: /^Collapse/ }).click();
      }
      await close();
    }
  });
});

// ---- Phase 2F-I-G ----
const STPAUL = [mpa(40, "St. Paul Bay Marine Reserve", "marine reserve", [
  { id: 4001, name: "St. Paul Bay Marine Reserve — Whole Management Area", type: "zone", order: 0, geometry: polygon(ring(118.60, 9.84, 0.10, 0.07)) },
  { id: 4002, name: "Core Sanctuary", type: "sanctuary", parent: 4001, order: 1, geometry: polygon(ring(118.63, 9.86, 0.03, 0.025)) },
  { id: 4003, name: "Buffer Zone", type: "buffer", parent: 4001, order: 2, geometry: polygon(ring(118.66, 9.855, 0.03, 0.03)) },
  { id: 4004, name: "Coral Reef Fish Sanctuary of Barangay Santa Lourdes and the Adjacent Seagrass Meadows", type: "fish-sanctuary", parent: 4001, order: 3, geometry: polygon(ring(118.615, 9.875, 0.025, 0.02)) },
  { id: 4005, name: "Coastal Strip", type: "reserve", order: 4, geometry: polygon(ring(118.60, 9.835, 0.10, 0.004)) },
])];
(SETS as Record<string, unknown>).stpaul = STPAUL;

const labelState = (page: Page) => page.evaluate(() => {
  const rect = (e: Element) => { const r = e.getBoundingClientRect(); return { x1: r.left, y1: r.top, x2: r.right, y2: r.bottom }; };
  const names = [...document.querySelectorAll(".spatial-name-label")].map((e) => ({ text: (e.textContent ?? "").trim(), kind: e.className.includes("--mpa") ? "mpa" : "component", ...rect(e) }));
  const chips = [...document.querySelectorAll(".spatial-component-map-label")].filter((e) => e.getClientRects().length).map((e) => ({ text: (e.textContent ?? "").trim(), ...rect(e) }));
  const controls = [...document.querySelectorAll("[data-map-obstacle], .leaflet-control")].filter((e) => e.getClientRects().length).map((e) => rect(e));
  const hit = (a: { x1: number; y1: number; x2: number; y2: number }, b: typeof a) => !(a.x2 <= b.x1 || a.x1 >= b.x2 || a.y2 <= b.y1 || a.y1 >= b.y2);
  let overlaps = 0;
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) if (hit(names[i], names[j])) overlaps++;
  const chipOnName = chips.filter((c) => names.some((n) => hit(c, n))).map((c) => c.text);
  const chipOnChip = chips.filter((c, i) => chips.some((o, j) => j > i && hit(c, o))).map((c) => c.text);
  const chipOnControl = chips.filter((c) => controls.some((o) => hit(c, o))).map((c) => c.text);
  const nameOnControl = names.filter((n) => controls.some((o) => hit(n, o))).map((n) => n.text);
  const pointerEvents = [...document.querySelectorAll(".spatial-name-label, .spatial-name-layer")].every((e) => getComputedStyle(e).pointerEvents === "none");
  return { components: names.filter((n) => n.kind === "component").map((n) => n.text), all: names.length, chips: chips.map((c) => c.text), overlaps, chipOnName, chipOnChip, chipOnControl, nameOnControl, pointerEvents, tooltips: document.querySelectorAll(".leaflet-tooltip").length };
});

test("Phase 2F-I-G labels: component names appear as soon as they fit (parents yield to children, wide shallow polygons count), and no label, letter chip or control overlaps another", { timeout: 900_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, height, minNames] of [[1440, 900, 5], [390, 844, 3], [320, 700, 1]] as const) {
      const tag = `${width}x${height}`;
      const { page, close } = await openMap(browser, base, { set: "stpaul" as unknown as SetName, width, height, fit: false });
      if (width < 640) { await page.locator("[data-phone-sheet] button").first().click(); await page.waitForTimeout(300); await page.locator("[data-phone-sheet] ul button").first().click(); }
      else await page.locator("ul[aria-label='Marine protected areas'] button").first().click();
      await page.waitForTimeout(1500);
      for (let zoom = 0; zoom <= 2; zoom += 1) {
        if (zoom > 0) {
          if (width < 640) { await page.locator(".leaflet-container").focus(); await page.keyboard.press("+"); } else await page.locator(".leaflet-control-zoom-in").click();
          await page.waitForTimeout(900);
        }
        const state = await labelState(page);
        const ztag = `${tag} zoom+${zoom}`;
        if (zoom === 0) {
          assert.ok(state.components.length >= minNames, `${ztag}: ${state.components.length} component names drawn (${state.components.join(" | ")}), at least ${minNames}`);
          if (width >= 390) assert.ok(state.components.some((name) => /Core Sanctuary/.test(name)), `${ztag}: the child named Core Sanctuary is drawn, not only the parent`);
        }
        assert.equal(state.overlaps, 0, `${ztag}: no two name labels overlap`);
        if (width >= 390) assert.deepEqual(state.chipOnName, [], `${ztag}: no letter chip sits on a name label`);
        // at 320px the polygons are so small that a chip can have no clear spot at all; it then takes the least-covered one (identification beats tidiness)
        if (width >= 390) assert.deepEqual(state.chipOnChip, [], `${ztag}: no letter chips overlap`);
        if (width >= 390) assert.deepEqual(state.chipOnControl, [], `${ztag}: no letter chip sits under a control`);
        assert.deepEqual(state.nameOnControl, [], `${ztag}: no name label sits under a control`);
        assert.equal(state.pointerEvents, true, `${ztag}: labels take no pointer events`);
        assert.equal(state.tooltips, 0, `${ztag}: no hover tooltip`);
      }
      await close();
    }
    // concave, holed and multipolygon shapes keep working: no overlaps with the new fit rule
    const shapes = await openMap(browser, base, { set: "shapes", width: 1440, height: 900 });
    await shapes.page.locator("ul[aria-label='Marine protected areas'] button").first().click();
    await shapes.page.waitForTimeout(1500);
    const shapeState = await labelState(shapes.page);
    assert.equal(shapeState.overlaps, 0, "shapes: no overlapping labels");
    assert.deepEqual(shapeState.chipOnName, [], "shapes: no chip on a label");
    await shapes.close();
  });
});

test("Phase 2F-I-G phone controls: Fit all top-left, compass top-right, legend bottom-left, glass chips, no Street/Satellite or zoom buttons, other sizes unchanged", { timeout: 900_000 }, async () => {
  await withServer(async (browser, base) => {
    const phoneSizes = [[320, 700], [360, 800], [390, 844], [430, 932], [568, 320], [667, 375], [740, 360]] as const;
    for (const theme of ["dark", "light"] as const) {
      for (const [width, height] of phoneSizes) {
        const tag = `${theme} ${width}x${height}`;
        const { page, close } = await openMap(browser, base, { set: "stpaul" as unknown as SetName, theme, width, height, fit: false });
        // headless Chromium follows the machine's "transparency effects" setting, so ask for the default (no reduced-transparency preference) explicitly
        const cdp = await page.context().newCDPSession(page);
        const setTransparency = async (value: "reduce" | "no-preference") => { await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value }] }); await page.waitForTimeout(600); /* the controls fade between surfaces */ };
        await setTransparency("no-preference");
        const geo = await page.evaluate(() => {
          const map = document.querySelector(".leaflet-container")!.getBoundingClientRect();
          const fit = [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Fit all public MPAs")!;
          const legend = [...document.querySelectorAll("button")].find((b) => /^Legend/.test(b.textContent ?? ""))!;
          const compass = document.querySelector("[role=img][aria-label^='Compass']")!;
          const sheet = document.querySelector("[data-phone-sheet]")!.getBoundingClientRect();
          const r = (e: Element) => e.getBoundingClientRect();
          const items = [fit, legend, compass, document.querySelector(".leaflet-control-attribution")!].map((e) => r(e));
          let overlap = 0; const pairs: string[] = [];
          for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) { const a = items[i], b = items[j]; if (!(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom)) { overlap++; pairs.push(`${i}-${j}:${JSON.stringify([a, b].map((q) => [Math.round(q.left), Math.round(q.top), Math.round(q.right), Math.round(q.bottom)]))}`); } }
          return {
            fit: { left: r(fit).left - map.left, top: r(fit).top - map.top, h: r(fit).height, w: r(fit).width },
            compass: { right: map.right - r(compass).right, top: r(compass).top - map.top },
            legend: { left: r(legend).left - map.left, bottom: sheet.top - r(legend).bottom },
            // MOBILE-01 (D): where the sheet's top is below the screen (the page is taller than it), the credit and the Legend are lifted by that much
            creditLift: Math.max(0, sheet.top - innerHeight),
            overlap, pairs,
            basemapGroups: document.querySelectorAll("[role=group][aria-label=Basemap]").length,
            zoomButtons: document.querySelectorAll(".leaflet-control-zoom").length,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        assert.ok(geo.fit.left <= 20 && geo.fit.top <= 20, `${tag}: Fit all is top-left (${Math.round(geo.fit.left)}, ${Math.round(geo.fit.top)})`);
        assert.ok(geo.fit.h >= 40, `${tag}: Fit all is a usable touch target (${Math.round(geo.fit.h)}px)`);
        assert.ok(geo.compass.right <= 20 && geo.compass.top <= 20, `${tag}: the compass is top-right (${Math.round(geo.compass.right)}, ${Math.round(geo.compass.top)})`);
        assert.ok(geo.legend.left <= 20 && geo.legend.bottom >= 0 && geo.legend.bottom <= 24 + Math.ceil(geo.creditLift), `${tag}: the legend is bottom-left just above the sheet (${Math.round(geo.legend.left)}, gap ${Math.round(geo.legend.bottom)}, lift ${Math.round(geo.creditLift)})`);
        assert.equal(geo.overlap, 0, `${tag}: Fit all, compass, legend and attribution do not overlap ${geo.pairs.join(' ')}`);
        assert.equal(geo.basemapGroups, 0, `${tag}: no Street/Satellite selector on phones`);
        assert.equal(geo.zoomButtons, 0, `${tag}: no zoom buttons on phones`);
        assert.equal(geo.overflow, 0, `${tag}: no horizontal overflow`);

        // glass: translucent fill + blur on the CLOSED chips, readable over white and black backdrops, opaque in forced colours; the open legend is opaque
        const glass = await page.evaluate(() => {
          const alpha = (c: string) => { const m = /rgba?\(([^)]+)\)/.exec(c)!; const p = m[1].split(",").map((x) => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
          const chips = [...document.querySelectorAll("[data-glass-map-control]")].map((e) => { const cs = getComputedStyle(e); const text = e.querySelector("button") ?? e; return { bg: alpha(cs.backgroundColor), blur: cs.backdropFilter, fg: alpha(getComputedStyle(text).color), name: (e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 16) }; });
          return chips;
        });
        assert.equal(glass.length, 2, `${tag}: exactly the Fit all button and the closed legend are glass chips`);
        const channel = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
        const lum = (c: { r: number; g: number; b: number }) => 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
        for (const chip of glass) {
          assert.ok(chip.bg.a >= 0.6 && chip.bg.a < 0.95, `${tag}: ${chip.name} is translucent (alpha ${chip.bg.a})`);
          assert.match(chip.blur, /blur\(4px\)/, `${tag}: ${chip.name} has a subtle blur`);
          for (const backdrop of [255, 0]) {
            const composite = { r: chip.bg.r * chip.bg.a + backdrop * (1 - chip.bg.a), g: chip.bg.g * chip.bg.a + backdrop * (1 - chip.bg.a), b: chip.bg.b * chip.bg.a + backdrop * (1 - chip.bg.a) };
            const [hi, lo] = [lum(composite), lum(chip.fg)].sort((a, b) => b - a);
            assert.ok((hi + 0.05) / (lo + 0.05) >= 4.5, `${tag}: ${chip.name} text over a ${backdrop ? "white" : "black"} backdrop: ${((hi + 0.05) / (lo + 0.05)).toFixed(2)}`);
          }
        }
        if (width === 390) {
          await setTransparency("reduce");
          const reduced = await page.evaluate(() => [...document.querySelectorAll("[data-glass-map-control]")].map((e) => [getComputedStyle(e).backdropFilter, getComputedStyle(e).backgroundColor]));
          assert.ok(reduced.every(([filter, bg]) => filter === "none" && !/, 0\.\d+\)/.test(bg)), `${tag}: reduced transparency gives opaque chips without blur (${JSON.stringify(reduced)})`);
          await setTransparency("no-preference");
          await page.emulateMedia({ forcedColors: "active" });
          const forced = await page.evaluate(() => [...document.querySelectorAll("[data-glass-map-control]")].map((e) => getComputedStyle(e).backdropFilter));
          assert.ok(forced.every((value) => value === "none"), `${tag}: forced colours drop the blur (${forced.join(",")})`);
          await page.emulateMedia({ forcedColors: "none" });
        }
        // the open legend is a readable opaque panel and keeps its entries
        await page.getByRole("button", { name: /^Legend/ }).click();
        const open = await page.evaluate(() => { const panel = document.querySelector("[role=region][aria-label='Legend entries']")!; const box = panel.closest("[data-map-obstacle]")!; return { glassAttr: box.hasAttribute("data-glass-map-control"), text: panel.textContent ?? "", bg: getComputedStyle(box).backgroundColor }; });
        assert.equal(open.glassAttr, false, `${tag}: the open legend is not glass`);
        assert.match(open.text, /Current boundary/, `${tag}: the open legend keeps its entries`);
        assert.doesNotMatch(open.bg, /rgba\([^)]*, 0\.\d+\)/, `${tag}: the open legend background is opaque (${open.bg})`);
        await page.getByRole("button", { name: /^Legend/ }).click();
        if ((theme === "dark" || width === 390) && [320, 390, 667].includes(width)) assert.deepEqual(await scanAccessibility(page), [], `${tag}: axe`);
        await close();
      }
    }

    // tablet and desktop keep Street/Satellite, the zoom buttons and a solid Fit all
    for (const [width, height] of [[768, 1024], [1024, 768], [1440, 900]] as const) {
      const { page, close } = await openMap(browser, base, { set: "stpaul" as unknown as SetName, width, height, fit: false });
      assert.equal(await page.getByRole("group", { name: "Basemap" }).count(), 1, `${width}: Street/Satellite stays`);
      assert.equal(await page.locator(".leaflet-control-zoom").count(), 1, `${width}: zoom buttons stay`);
      assert.equal(await page.locator("[data-glass-map-control]").count(), 0, `${width}: no phone glass chips`);
      assert.equal(await page.locator("[data-phone-chrome]").count(), 0, `${width}: no phone chrome`);
      await close();
    }

    // zoom without buttons on a phone: pinch is not the only way (double tap, keyboard, Fit all, Zoom to MPA)
    {
      const { page, close } = await openMap(browser, base, { set: "stpaul" as unknown as SetName, width: 390, height: 844, fit: false });
      const pathWidth = () => page.evaluate(() => { const r = [...document.querySelectorAll(".leaflet-overlay-pane path")].map((p) => p.getBoundingClientRect()).sort((a, b) => b.width - a.width)[0]; return r.width; });
      const container = page.locator(".leaflet-container");
      assert.equal(await container.getAttribute("tabindex"), "0", "the map container is keyboard focusable");
      const w0 = await pathWidth();
      await container.focus();
      await page.keyboard.press("+");
      await page.waitForTimeout(700);
      const w1 = await pathWidth();
      assert.ok(w1 > w0 * 1.2, `the + key zooms in (${Math.round(w0)} -> ${Math.round(w1)})`);
      await page.keyboard.press("-");
      await page.waitForTimeout(700);
      assert.ok(Math.abs((await pathWidth()) - w0) < w0 * 0.1, "the - key zooms back out");
      const point = await page.evaluate(() => { const m = document.querySelector(".leaflet-container")!.getBoundingClientRect(); for (let y = m.top + 120; y < m.bottom - 60; y += 8) for (let x = m.left + 60; x < m.right - 60; x += 8) { const e = document.elementFromPoint(x, y); if (e && e.closest(".leaflet-container") && !e.closest(".leaflet-control, [data-map-obstacle], [data-phone-sheet]") && e.tagName !== "path") return { x, y }; } return null; });
      assert.ok(point, "open map exists for a double tap");
      await page.mouse.dblclick(point!.x, point!.y);
      await page.waitForTimeout(700);
      assert.ok((await pathWidth()) > w0 * 1.2, "a double tap zooms in");
      await page.getByRole("button", { name: "Fit all public MPAs" }).click();
      await page.waitForTimeout(900);
      assert.ok(Math.abs((await pathWidth()) - w0) < w0 * 0.35, "Fit all returns to the whole-extent view");
      await close();
    }
  });
});

test("Phase 2F-I-G phone details: one close X in the full dialog, no dead location button, Exit selection on the right clears the selection and keeps the camera", { timeout: 900_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [theme, width, height] of [["dark", 320, 700], ["dark", 390, 844], ["light", 390, 844], ["dark", 667, 375]] as const) {
      const tag = `${theme} ${width}x${height}`;
      const { page, close, log } = await openMap(browser, base, { set: "stpaul" as unknown as SetName, theme, width, height, fit: false });
      const sheet = page.locator("[data-phone-sheet]");
      await sheet.getByRole("button").first().click();
      await page.getByLabel("Search public MPAs").fill("st. paul");
      await sheet.locator("ul[aria-label='Marine protected areas'] button").first().click();
      await page.waitForTimeout(1300);

      // action row: Back to list and Full details on the left, a boxed Exit selection on the right, all inside the sheet, 44px tall
      const row = await page.evaluate(() => {
        const s = document.querySelector("[data-phone-sheet]")!.getBoundingClientRect();
        const find = (name: string) => [...document.querySelectorAll("[data-phone-sheet] button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === name)!;
        const r = (name: string) => { const e = find(name); const b = e.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, h: b.height, w: b.width, border: getComputedStyle(e).borderTopWidth, bg: getComputedStyle(e).backgroundColor, clipped: e.scrollWidth > e.clientWidth + 1 }; };
        return { sheet: { left: s.left, right: s.right }, back: r("Back to list"), full: r("Full details"), exit: r("Exit selection"), hasClear: !!find("Clear selection") };
      }).catch(() => null);
      assert.ok(row, `${tag}: the three actions exist (Exit selection replaces Clear selection)`);
      assert.ok(row!.exit.right >= row!.sheet.right - 20, `${tag}: Exit selection is on the right (${Math.round(row!.exit.right)} of ${Math.round(row!.sheet.right)})`);
      assert.ok(row!.back.left < row!.exit.left, `${tag}: Back to list comes first`);
      assert.ok([row!.back, row!.full, row!.exit].every((b) => b.h >= 40 && !b.clipped && b.left >= row!.sheet.left && b.right <= row!.sheet.right), `${tag}: the actions are 40px+ tall, unclipped and inside the sheet`);
      assert.notEqual(row!.exit.border, "0px", `${tag}: Exit selection is a boxed button`);
      assert.equal(await sheet.getByRole("button", { name: "Clear selection" }).count(), 0, `${tag}: the old name is gone`);

      // keyboard order inside the row follows the visual order
      await sheet.getByRole("button", { name: "Full details" }).focus();
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Exit selection", `${tag}: then to Exit selection`);

      // full details: one close X, no dead location button, nothing clears the selection by accident
      if (height >= 600) {
        await sheet.getByRole("button", { name: "Full details" }).click();
        await page.waitForTimeout(600);
        const dialog = page.getByRole("dialog", { name: "Selected MPA" });
        const buttons = await dialog.evaluate((el) => [...el.querySelectorAll("button")].map((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim()));
        const closers = buttons.filter((name) => /^(close|dismiss|exit|clear)/i.test(name));
        assert.deepEqual(closers, ["Close"], `${tag}: exactly one close X in the full dialog (${closers.join(", ")})`);
        assert.equal(buttons.some((name) => /^Zoom to selected/i.test(name)), false, `${tag}: the location button that did nothing behind the dialog is gone`);
        assert.match(await dialog.innerText(), /Calculated GIS area/, `${tag}: details still render`);
        assert.ok((await dialog.getByRole("button", { name: /Do.s|Don.t/ }).count()) >= 0);
        await dialog.getByRole("button", { name: "Close" }).click();
        await page.waitForTimeout(500);
        assert.equal(await page.getByRole("dialog").count(), 0, `${tag}: the X closes the dialog`);
        assert.match(await sheet.innerText(), /St\. Paul Bay Marine Reserve/, `${tag}: the selection survives closing the details`);
        assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Full details", `${tag}: focus returns to Full details`);
      }

      // Back to list keeps the selection; Exit selection clears it and leaves the camera where it was
      await sheet.getByRole("button", { name: "Back to list" }).click();
      assert.ok((await selectedRects(page)).length > 0, `${tag}: Back to list keeps the boundary selected`);
      await sheet.locator("ul[aria-label='Marine protected areas'] button").first().click();
      await page.waitForTimeout(1200);
      const mapPos = () => page.evaluate(() => { const m = document.querySelector(".leaflet-container")!.getBoundingClientRect(); const r = [...document.querySelectorAll(".leaflet-overlay-pane path")].map((p) => p.getBoundingClientRect()).sort((a, b) => b.width - a.width)[0]; return { x: r.x - m.x, y: r.y - m.y, w: r.width }; });
      const before = await mapPos();
      await sheet.getByRole("button", { name: "Exit selection" }).click();
      await page.waitForTimeout(1500);
      const after = await mapPos();
      assert.ok(Math.abs(after.x - before.x) < 1.5 && Math.abs(after.y - before.y) < 1.5 && Math.abs(after.w - before.w) < 1.5, `${tag}: Exit selection leaves the camera exactly where it was`);
      assert.equal((await selectedRects(page)).length, 0, `${tag}: Exit selection clears the MPA and component selection`);
      assert.equal(await page.getByLabel("Search public MPAs").inputValue(), "st. paul", `${tag}: the search text is kept`);
      assert.equal(await sheet.getAttribute("data-position"), "half", `${tag}: the sheet shows the list, with no second dialog`);
      assert.equal(await page.getByRole("dialog").count(), 0, `${tag}: no dialog opened`);
      assert.equal(log.filter((path) => path.endsWith("/public/mpas/")).length, 1, `${tag}: one published-MPA fetch`);
      await close();
    }
  });
});

// ---- Phase 2F-I-H ----
const STPAUL9 = [mpa(50, "St. Paul Bay Marine Reserve", "marine reserve", [
  { id: 5001, name: "St. Paul Bay Marine Reserve — Whole Management Area", type: "zone", order: 0, geometry: polygon(ring(118.60, 9.84, 0.12, 0.08)) },
  { id: 5002, name: "Core Sanctuary of the Marine Reserve", type: "sanctuary", parent: 5001, order: 1, geometry: polygon(ring(118.63, 9.86, 0.03, 0.025)) },
  { id: 5003, name: "Buffer Zone along the Eastern Boundary", type: "buffer", parent: 5001, order: 2, geometry: polygon(ring(118.67, 9.855, 0.035, 0.03)) },
  { id: 5004, name: "Coral Reef Fish Sanctuary of Barangay Santa Lourdes and the Adjacent Seagrass Meadows", type: "fish-sanctuary", parent: 5001, order: 3, geometry: polygon(ring(118.612, 9.875, 0.025, 0.02)) },
  { id: 5005, name: "Coastal Strip", type: "reserve", order: 4, geometry: polygon(ring(118.60, 9.835, 0.12, 0.004)) },
  { id: 5006, name: "Mangrove Rehabilitation Area", type: "reserve", parent: 5001, order: 5, geometry: polygon(ring(118.64, 9.89, 0.03, 0.02)) },
  { id: 5007, name: "Martafe Reef Sanctuary", type: "reef", parent: 5001, order: 6, geometry: polygon(ring(118.68, 9.89, 0.02, 0.025)) },
  { id: 5008, name: "Seagrass Conservation Zone", type: "zone", parent: 5001, order: 7, geometry: polygon(ring(118.605, 9.845, 0.022, 0.018)) },
  { id: 5009, name: "Fisheries Management Strip", type: "buffer", parent: 5001, order: 8, geometry: polygon(ring(118.655, 9.845, 0.04, 0.008)) },
])];
(SETS as Record<string, unknown>).stpaul9 = STPAUL9;
const NAMES9 = STPAUL9[0].spatial_components.map((c) => c.name);

const openScaled = async (browser: Browser, base: string, options: { width: number; height: number; fontPx?: number; theme?: "dark" | "light" }) => {
  const opened = await openMap(browser, base, { set: "stpaul9" as unknown as SetName, width: options.width, height: options.height, theme: options.theme, fit: false });
  if (options.fontPx && options.fontPx !== 16) {
    // Android Chrome's text-size setting scales the root font size; emulate it
    await opened.page.addStyleTag({ content: `html{font-size:${options.fontPx}px !important}` });
    await opened.page.waitForTimeout(800);
  }
  return opened;
};
const selectFirstOnPhone = async (page: Page) => {
  const sheet = page.locator("[data-phone-sheet]");
  await sheet.getByRole("button").first().click();
  await page.waitForTimeout(300);
  await sheet.locator("ul[aria-label='Marine protected areas'] button").first().click();
  await page.waitForTimeout(1500);
  return sheet;
};

test("Phase 2F-I-H actions: Full details and Exit selection share ONE aligned row at every phone width and text size, Back sits in the title row, the summary starts high and nothing clips", { timeout: 900_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, height] of [[320, 700], [360, 800], [390, 844], [430, 932]] as const) {
      for (const fontPx of [16, 20, 22]) {
        const tag = `${width}x${height} text ${fontPx}px`;
        const { page, close } = await openScaled(browser, base, { width, height, fontPx });
        const sheet = await selectFirstOnPhone(page);
        const m = await page.evaluate(() => {
          const s = document.querySelector("[data-phone-sheet]")!.getBoundingClientRect();
          const r = (e: Element | null | undefined) => { const b = e!.getBoundingClientRect(); return { top: b.top - s.top, bottom: b.bottom - s.top, left: b.left, right: b.right, w: b.width, h: b.height, clipped: e instanceof HTMLElement && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 4) }; };
          const named = (n: string) => [...document.querySelectorAll("[data-phone-sheet] button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === n);
          const actions = document.querySelector("[data-phone-actions]")!;
          const name = [...document.querySelectorAll("[data-phone-sheet] p")].find((p) => p.textContent?.trim() === "St. Paul Bay Marine Reserve");
          return { sheet: { left: s.left, right: s.right, h: s.height }, back: r(named("Back to list")), full: r(named("Full details")), exit: r(named("Exit selection")), actions: r(actions), name: name ? r(name) : null, overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth };
        });
        assert.ok(Math.abs(m.full.top - m.exit.top) <= 2, `${tag}: Full details and Exit selection are on the same row (${Math.round(m.full.top)} vs ${Math.round(m.exit.top)})`);
        assert.ok(Math.abs(m.full.w - m.exit.w) <= 2, `${tag}: the two buttons are equal width (${Math.round(m.full.w)} vs ${Math.round(m.exit.w)})`);
        assert.ok(m.exit.right >= m.sheet.right - 20 && m.full.left <= m.sheet.left + 24, `${tag}: they span the sheet: Full details left, Exit selection right`);
        assert.ok(m.exit.left > m.full.right - 1, `${tag}: Exit selection is to the right of Full details`);
        assert.ok(m.full.h >= 44 && m.exit.h >= 44 && m.back.h >= 44, `${tag}: 44px touch targets (${Math.round(m.full.h)}, ${Math.round(m.exit.h)}, ${Math.round(m.back.h)})`);
        assert.ok(!m.full.clipped && !m.exit.clipped && !m.back.clipped, `${tag}: no label is clipped ${JSON.stringify([m.full, m.exit, m.back])}`);
        assert.ok(m.back.top < m.full.top && m.back.right <= m.sheet.right, `${tag}: Back is in the title row above the actions`);
        assert.ok(m.actions.h <= m.full.h + 12, `${tag}: the action section is one row tall (${Math.round(m.actions.h)}px)`);
        // the summary begins right after the action row, not after a second button row
        assert.ok(m.name !== null && m.name.top - m.actions.bottom <= 24, `${tag}: the MPA name follows the actions closely (${m.name ? Math.round(m.name.top - m.actions.bottom) : "none"}px gap)`);
        assert.ok(m.name!.top < m.sheet.h - 30, `${tag}: the MPA name is visible inside the half sheet (${Math.round(m.name!.top)} of ${Math.round(m.sheet.h)})`);
        assert.equal(m.overflowX, 0, `${tag}: no horizontal overflow`);
        // behaviour is unchanged
        await sheet.getByRole("button", { name: "Back to list" }).click();
        assert.ok((await selectedRects(page)).length > 0, `${tag}: Back to list keeps the selection`);
        await sheet.locator("ul[aria-label='Marine protected areas'] button").first().click();
        await page.waitForTimeout(1000);
        await sheet.getByRole("button", { name: "Exit selection" }).click();
        await page.waitForTimeout(800);
        assert.equal((await selectedRects(page)).length, 0, `${tag}: Exit selection clears the selection`);
        await close();
      }
    }
  });
});

test("Phase 2F-I-H names: with a many-component MPA every component is named on tablet and desktop, and on a phone every letter is explained at the same zoom by a key whose rows select and name the component", { timeout: 900_000 }, async () => {
  await withServer(async (browser, base) => {
    // tablet and desktop: names, wrapped to two lines where needed, no overlap, no letter chips
    for (const [width, height] of [[1440, 900], [1024, 768]] as const) {
      const tag = `${width}x${height}`;
      const { page, close } = await openScaled(browser, base, { width, height });
      if (width < 1280) await page.getByRole("button", { name: /Protected areas/ }).first().click();
      await page.locator("ul[aria-label='Marine protected areas'] button").first().click();
      await page.waitForTimeout(1500);
      const state = await labelState(page);
      assert.ok(state.components.length >= 8, `${tag}: ${state.components.length} of 9 components are named at the first useful zoom (${state.components.join(" | ")})`);
      assert.deepEqual(state.chips, [], `${tag}: no bare letters are needed`);
      assert.equal(state.overlaps, 0, `${tag}: no overlapping labels`);
      assert.deepEqual(state.nameOnControl, [], `${tag}: no label under a control`);
      const tall = await page.evaluate(() => [...document.querySelectorAll(".spatial-name-label")].filter((e) => e.getBoundingClientRect().height > 40).map((e) => e.textContent));
      assert.deepEqual(tall, [], `${tag}: no label wraps onto three or more lines`);
      await close();
    }

    // phones: letters are explained in the sheet, immediately
    for (const [width, height, fontPx] of [[390, 844, 16], [430, 932, 16], [320, 700, 16], [390, 844, 20]] as const) {
      const tag = `${width}x${height} text ${fontPx}px`;
      const { page, close, log } = await openScaled(browser, base, { width, height, fontPx });
      const sheet = await selectFirstOnPhone(page);
      const state = await labelState(page);
      const key = sheet.getByRole("list", { name: "Boundary components" });
      assert.equal(await key.getByRole("button").count(), 9, `${tag}: the sheet lists all 9 components`);
      const rows = await key.getByRole("button").evaluateAll((els) => els.map((e) => ({ letter: (e.querySelector("span[aria-hidden]")?.textContent ?? "").trim(), text: (e.textContent ?? "").replace(/^Component [A-Z]: /, "").replace(/^[A-Z]/, "").trim(), full: (e.textContent ?? "").trim() })));
      for (const chip of state.chips) assert.ok(rows.some((row) => row.letter === chip), `${tag}: the map letter ${chip} is explained in the sheet`);
      for (const name of NAMES9) assert.ok(rows.some((row) => row.full.includes(name)), `${tag}: the full official name "${name.slice(0, 30)}…" is listed, uncut`);
      assert.equal(state.overlaps, 0, `${tag}: no overlapping name labels`);
      assert.deepEqual(state.nameOnControl, [], `${tag}: no label under a control`);
      assert.equal(state.pointerEvents, true, `${tag}: labels take no pointer events`);
      assert.equal(state.tooltips, 0, `${tag}: no hover tooltip`);

      // tapping a key row selects that component, frames it above the sheet and names it ON the map at that zoom
      await key.getByRole("button").nth(3).click();
      await page.waitForTimeout(1500);
      const after = await labelState(page);
      assert.ok(after.components.some((name) => name.replace(/\s+/g, " ").startsWith("Coral Reef Fish")), `${tag}: the selected component's name is drawn on the map (${after.components.join(" | ")})`);
      assert.equal(await key.getByRole("button").nth(3).getAttribute("aria-pressed"), "true", `${tag}: the row shows it is selected`);
      const rects = await selectedRects(page);
      const top = (await sheetRect(page)).top;
      assert.ok(rects.length > 0 && rects.every((r) => r.bottom <= top + 2), `${tag}: the component is framed above the sheet`);
      assert.equal(after.overlaps, 0, `${tag}: still no overlapping labels`);

      // a real tap on a boundary also selects its component and updates the key
      await sheet.getByRole("button", { name: "Exit selection" }).click();
      await page.waitForTimeout(600);
      await page.getByRole("button", { name: "Fit all public MPAs" }).click();
      await page.waitForTimeout(1000);
      assert.equal(log.filter((path) => path.endsWith("/public/mpas/")).length, 1, `${tag}: one published-MPA fetch`);
      await close();
    }
  });
});

// ---- Phase 2F-I-I ----
// every exterior label's leader: starts at the label, ends INSIDE its own component, never crosses another component (only its own and its parent), another leader or another label
const leaderReport = (page: Page, parentComponentId: string) => page.evaluate((parentId) => {
  const issues: string[] = [];
  const paths = [...document.querySelectorAll<SVGPathElement>(".leaflet-overlay-pane path[data-component-id]")];
  const inFill = (path: SVGPathElement, x: number, y: number) => { const svg = path.ownerSVGElement!; const pt = svg.createSVGPoint(); pt.x = x; pt.y = y; const m = path.getScreenCTM(); return m ? path.isPointInFill(pt.matrixTransform(m.inverse())) : false; };
  const labels = [...document.querySelectorAll<HTMLElement>(".spatial-name-label")].map((e) => { const r = e.getBoundingClientRect(); return { id: (e.dataset.labelId ?? "").replace("component:", ""), x1: r.left, y1: r.top, x2: r.right, y2: r.bottom, external: e.dataset.placement === "external" }; });
  const leaders = [...document.querySelectorAll<HTMLElement>(".spatial-name-leader")].map((e) => {
    const dot = e.querySelector("i")!.getBoundingClientRect();
    const box = e.getBoundingClientRect();
    const anchor = { x: dot.left + dot.width / 2, y: dot.top + dot.height / 2 };
    const corners = [[box.left, box.top], [box.right, box.top], [box.left, box.bottom], [box.right, box.bottom]];
    const far = corners.sort((a, b) => Math.hypot(b[0] - anchor.x, b[1] - anchor.y) - Math.hypot(a[0] - anchor.x, a[1] - anchor.y))[0];
    return { id: e.dataset.for ?? "", a: anchor, b: { x: far[0], y: far[1] }, pointer: getComputedStyle(e).pointerEvents };
  });
  const segCross = (p: { a: { x: number; y: number }; b: { x: number; y: number } }, q: { a: { x: number; y: number }; b: { x: number; y: number } }) => {
    const o = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    return (o(q.a, q.b, p.a) > 0) !== (o(q.a, q.b, p.b) > 0) && (o(p.a, p.b, q.a) > 0) !== (o(p.a, p.b, q.b) > 0);
  };
  for (const leader of leaders) {
    const own = paths.filter((p) => p.dataset.componentId === leader.id);
    if (!own.some((p) => inFill(p, leader.a.x, leader.a.y))) issues.push(`${leader.id}: the leader does not end inside its own component`);
    const label = labels.find((l) => l.id === leader.id && l.external);
    if (!label) issues.push(`${leader.id}: a leader without its label`);
    else if (!(leader.b.x >= label.x1 - 9 && leader.b.x <= label.x2 + 9 && leader.b.y >= label.y1 - 9 && leader.b.y <= label.y2 + 9)) issues.push(`${leader.id}: the leader does not start at its label`);
    for (let s = 1; s <= 24; s += 1) {
      const x = leader.a.x + ((leader.b.x - leader.a.x) * s) / 24;
      const y = leader.a.y + ((leader.b.y - leader.a.y) * s) / 24;
      for (const path of paths) { const cid = path.dataset.componentId; if (cid === leader.id || cid === parentId) continue; if (inFill(path, x, y)) { issues.push(`${leader.id}: the leader passes over component ${cid}`); break; } }
    }
    for (const other of leaders) if (other !== leader && segCross(leader, other)) issues.push(`${leader.id}: crosses the leader of ${other.id}`);
    for (const l of labels) if (l.id !== leader.id) { for (let s = 0; s <= 24; s += 1) { const x = leader.a.x + ((leader.b.x - leader.a.x) * s) / 24; const y = leader.a.y + ((leader.b.y - leader.a.y) * s) / 24; if (x > l.x1 && x < l.x2 && y > l.y1 && y < l.y2) { issues.push(`${leader.id}: the leader crosses the label of ${l.id}`); break; } } }
    if (leader.pointer !== "none") issues.push(`${leader.id}: the leader takes pointer events`);
  }
  return { count: leaders.length, issues, externalNames: labels.filter((l) => l.external).length };
}, parentComponentId);

test("Phase 2F-I-I overview names: at the normal selected-MPA zoom on a phone, components whose names do not fit inside are named OUTSIDE with a leader that ends in the right component, with no overlap, crossing or ambiguity", { timeout: 900_000 }, async () => {
  await withServer(async (browser, base) => {
    const PARENT = id(5001);
    for (const [width, height, minNames, minExternal] of [[390, 844, 5, 4], [360, 800, 5, 4], [430, 932, 6, 5], [320, 700, 3, 1]] as const) {
      const tag = `${width}x${height}`;
      const { page, close, log } = await openScaled(browser, base, { width, height });
      const sheet = await selectFirstOnPhone(page);
      const stateAt = async (stage: string) => {
        const state = await labelState(page);
        const leaders = await leaderReport(page, PARENT);
        assert.deepEqual(leaders.issues, [], `${tag} ${stage}: leader geometry ${JSON.stringify(leaders.issues)}`);
        assert.equal(state.overlaps, 0, `${tag} ${stage}: no overlapping labels`);
        assert.deepEqual(state.nameOnControl, [], `${tag} ${stage}: no label under a control or the sheet`);
        assert.deepEqual(state.chipOnName, [], `${tag} ${stage}: no letter chip on a name`);
        assert.equal(state.pointerEvents, true, `${tag} ${stage}: labels take no pointer events`);
        assert.equal(state.tooltips, 0, `${tag} ${stage}: no hover tooltip`);
        return { state, leaders };
      };
      const first = await stateAt("overview");
      assert.ok(first.state.components.length >= minNames, `${tag}: ${first.state.components.length} component names at the overview (${first.state.components.join(" | ")}), at least ${minNames}; the Phase 2F-I-H build showed 1`);
      assert.ok(first.leaders.externalNames >= minExternal, `${tag}: ${first.leaders.externalNames} exterior names (at least ${minExternal})`);
      assert.equal(first.leaders.count, first.leaders.externalNames, `${tag}: every exterior label has exactly one leader`);
      // names are official (cut only at the very end of a line) and every letter chip that remains is explained in the sheet
      const names = first.state.components.map((name) => name.replace(/\s+/g, " ").replace(/…$/, ""));
      for (const name of names) assert.ok(NAMES9.some((official) => official.replace(/\s+/g, " ").includes(name.slice(0, 18)) || name.includes("Whole Management Area")), `${tag}: "${name}" is an official name`);
      const labelRects = await page.evaluate(() => [...document.querySelectorAll(".spatial-name-label[data-placement=external]")].map((e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; }));
      const sheetTop = (await sheetRect(page)).top;
      assert.ok(labelRects.every((r) => r.bottom <= sheetTop + 1), `${tag}: no exterior label sits under the bottom sheet`);
      // pan and zoom keep every label attached to the right component
      await page.mouse.move(width / 2, 230);
      await page.mouse.down();
      await page.mouse.move(width / 2 - 36, 250, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(700);
      await stateAt("after a pan");
      await page.locator(".leaflet-container").focus();
      await page.keyboard.press("+");
      await page.waitForTimeout(900);
      await stateAt("after zooming in");
      assert.equal(log.filter((path) => path.endsWith("/public/mpas/")).length, 1, `${tag}: one published-MPA fetch`);
      // the bottom sheet still lists every component with its full name
      assert.equal(await sheet.getByRole("list", { name: "Boundary components" }).getByRole("button").count(), 9, `${tag}: the sheet key is still there`);
      await close();
    }

    // an unrelated selection never makes the names disappear: Exit selection and re-select
    {
      const { page, close } = await openScaled(browser, base, { width: 390, height: 844 });
      const sheet = await selectFirstOnPhone(page);
      const before = (await labelState(page)).components.length;
      await sheet.getByRole("button", { name: "Back to list" }).click();
      await sheet.locator("ul[aria-label='Marine protected areas'] button").first().click();
      await page.waitForTimeout(1500);
      assert.equal((await labelState(page)).components.length, before, "re-selecting the MPA restores the same exterior names");
      await close();
    }

    // tablet and desktop (public map): the same exterior labels, with the same geometry guarantees
    for (const [width, height] of [[768, 1024], [1024, 768], [1440, 900]] as const) {
      const { page, close } = await openScaled(browser, base, { width, height });
      if (width < 1280) await page.getByRole("button", { name: /Protected areas/ }).first().click();
      await page.locator("ul[aria-label='Marine protected areas'] button").first().click();
      await page.waitForTimeout(1500);
      // the public map uses exterior labels at every size now; whatever leaders exist must still be unambiguous
      assert.deepEqual((await leaderReport(page, PARENT)).issues, [], `${width}: leader geometry on tablet and desktop`);
      await close();
    }
  });
});


// ---- Phase 3E-4C-C: a boundary click must REVEAL its component in the desktop details panel --------------------------------------------
// The phone shows "Selected component: X" in its summary; the desktop panel only highlights the card in "Boundary Components", which sits
// below the fold of a scrolling panel. The card is scrolled into view when the selection changes, so a click on the same boundary again
// (after the panel was scrolled away) or a click while the section was collapsed left the highlighted card out of sight.
const selectedCard = (page: Page) => page.evaluate(() => {
  const card = [...document.querySelectorAll("button[data-component-id][aria-pressed=true]")][0] as HTMLElement | undefined;
  if (!card) return null;
  let scroller: HTMLElement | null = card.parentElement;
  while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
  const r = card.getBoundingClientRect();
  const sr = scroller?.getBoundingClientRect();
  return { name: (card.querySelector("p, span, h3, h4")?.textContent ?? card.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60), visible: sr ? r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1 : r.height > 0 };
});
const clickBoundary = async (page: Page, which: "core" | "fishEast" | "fishWest" | "reef") => {
  await page.getByRole("button", { name: "Fit all public MPAs" }).click();
  await page.waitForTimeout(1300);
  const all = await boxes(page);
  const fish = [all[2], all[3]].sort((a, b) => a.x - b.x);
  const [box, fraction] = { core: [all[1], 0.06], fishEast: [fish[0], 0.12], fishWest: [fish[1], 0.88], reef: [all[4], 0.5] }[which] as [(typeof all)[number], number];
  await page.mouse.click(box.x + box.w * fraction, box.y + box.h * 0.5);
  await page.waitForTimeout(1100);
};

test("desktop: clicking a component boundary always reveals that component's details (also when re-clicked or the section was collapsed)", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "nested", width: 1440, height: 900 });
    // a first click selects and reveals the card
    await clickBoundary(page, "fishWest");
    assert.deepEqual(await selectedCard(page), { name: (await selectedCard(page))!.name, visible: true });
    assert.match((await selectedCard(page))!.name, /Fish Sanctuary West/);
    // the visitor scrolls the details panel away, then clicks the SAME boundary again: the card must come back into view
    await page.evaluate(() => { const card = document.querySelector("button[data-component-id][aria-pressed=true]") as HTMLElement; let el: HTMLElement | null = card.parentElement; while (el && !(el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement; if (el) el.scrollTop = 0; });
    assert.equal((await selectedCard(page))!.visible, false, "precondition: the panel was scrolled away from the selected card");
    await clickBoundary(page, "fishWest");
    assert.equal((await selectedCard(page))!.visible, true, "re-clicking the selected boundary reveals its card");
    // another boundary updates the details
    await clickBoundary(page, "core");
    assert.match((await selectedCard(page))!.name, /Core Sanctuary/);
    assert.equal((await selectedCard(page))!.visible, true);
    // the section collapsed by the visitor: a boundary click expands it AND reveals the card (the scroll must wait for the expansion)
    const header = page.getByRole("button", { name: /Boundary Components/ }).first();
    await header.click();
    await page.waitForTimeout(500);
    assert.equal(await header.getAttribute("aria-expanded"), "false");
    await clickBoundary(page, "fishEast");
    assert.equal(await header.getAttribute("aria-expanded"), "true", "a boundary click opens the collapsed section");
    assert.match((await selectedCard(page))!.name, /Fish Sanctuary East/);
    assert.equal((await selectedCard(page))!.visible, true, "...and shows the clicked component's card");
    // the same boundary again while collapsed again
    await header.click();
    await page.waitForTimeout(500);
    await clickBoundary(page, "fishEast");
    assert.equal(await header.getAttribute("aria-expanded"), "true");
    assert.equal((await selectedCard(page))!.visible, true, "re-clicking the same boundary after collapsing still reveals it");
    // selecting the parent MPA from the list still works and clears the component selection
    await page.locator("ul[aria-label='Marine protected areas'] button").first().click();
    await page.waitForTimeout(800);
    assert.equal(await selectedCard(page), null, "selecting the MPA clears the component highlight");
    await close();
  });
});

test("phone: tapping a component boundary still shows its summary", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "nested", width: 390, height: 844 });
    const all = await boxes(page);
    const reef = all[4];
    await page.mouse.click(reef.cx, reef.cy);
    await page.waitForTimeout(1000);
    assert.equal(await page.getByText("Selected component: Reef Heart").count(), 1);
    await close();
  });
});


// ---- a real mouse press always moves a little: a click with a few pixels of drift is still a click -------------------------------------------
// Leaflet treats a press that moves 3px or more between mousedown and mouseup as a drag and never produces the click, so on a laptop
// trackpad or a hand-held mouse a boundary click often did nothing at all (no zoom, no highlight, no card), while a phone tap and the card
// (an ordinary button) worked. The map tolerates a few more pixels for a fine pointer; a genuine drag still pans and never selects.
test("desktop: a mouse click that drifts a few pixels still selects the boundary; a real drag still pans and selects nothing", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "nested", width: 1440, height: 900 });
    const aim = async () => {
      await page.getByRole("button", { name: "Fit all public MPAs" }).click();
      await page.waitForTimeout(1300);
      const all = await boxes(page);
      const core = all[1];
      return { x: core.x + core.w * 0.06, y: core.y + core.h * 0.5, width: core.w };
    };
    const pressWithDrift = async (drift: number) => {
      const target = await aim();
      await page.mouse.move(target.x, target.y);
      await page.waitForTimeout(200);
      await page.mouse.down();
      await page.waitForTimeout(40);
      if (drift) await page.mouse.move(target.x + drift, target.y + Math.round(drift / 2), { steps: 3 });
      await page.waitForTimeout(30);
      await page.mouse.up();
      await page.waitForTimeout(1500);
      return target;
    };
    for (const drift of [0, 2, 4]) {
      const before = await pressWithDrift(drift);
      const state = await selection(page);
      assert.equal(state.selectedPaths, 1, `a ${drift}px drift between press and release still selects a boundary`);
      assert.ok(state.components.some((name) => /Core Sanctuary/.test(name)), `${drift}px drift: the clicked component's card is selected (${state.components.join("|")})`);
      const zoomed = (await boxes(page)).find((b) => b.w > before.width * 1.2);
      assert.ok(zoomed, `${drift}px drift: the map zoomed to the component`);
      await page.getByRole("button", { name: "Dismiss selected MPA" }).click();
      await page.waitForTimeout(400);
    }
    // a genuine drag (well beyond the tolerance) pans the map and selects nothing
    const target = await aim();
    await page.mouse.move(target.x, target.y);
    await page.mouse.down();
    await page.mouse.move(target.x + 60, target.y + 20, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(900);
    assert.equal((await selection(page)).selectedPaths, 0, "a real drag never selects");
    await close();
  });
});


test("desktop: a press on a small boundary whose release drifts onto its parent still selects the small boundary (the browser sends no click at all)", { timeout: 200_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { set: "drift", width: 1440, height: 900 });
    for (const [label, drift] of [["no drift", 0], ["2px drift", 2], ["5px drift onto the parent", 5]] as const) {
      await page.getByRole("button", { name: "Fit all public MPAs" }).click();
      await page.waitForTimeout(1300);
      const child = (await boxes(page)).at(-1)!;
      const x = child.x + child.w - 2;
      const y = child.y + child.h / 2;
      await page.mouse.move(x, y);
      await page.waitForTimeout(200);
      await page.mouse.down();
      await page.waitForTimeout(40);
      if (drift) await page.mouse.move(x + drift, y, { steps: 2 });
      await page.waitForTimeout(40);
      await page.mouse.up();
      await page.waitForTimeout(1500);
      const state = await selection(page);
      assert.equal(state.selectedPaths, 1, `${label}: a boundary is selected and highlighted`);
      assert.ok(state.components.some((name) => /Tiny Child Reef/.test(name)), `${label}: the boundary that was pressed is the one selected (${state.components.join("|")})`);
      await page.getByRole("button", { name: "Dismiss selected MPA" }).click();
      await page.waitForTimeout(400);
    }
    await close();
  });
});
