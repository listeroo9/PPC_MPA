import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { scanAccessibility } from "../test-utils/axe.ts";

/**
 * The Boundary Components cards on the Public Map and the authenticated View Map show the calculated GIS area of the boundary each map
 * draws: the server's PostGIS value for exactly that geometry (hectares, three decimals), matching the MPA Record modal. Reproduction case
 * "Site 4": 6.238 ha calculated vs 6.400 ha declared. A component with no drawable boundary, or a payload without a server value (an older
 * backend), keeps "Calculated area not available": no client estimate and never the declared area instead.
 *
 * Run: node --test --experimental-strip-types src/app/pages/ComponentCalculatedArea.browser.test.ts
 */

const SITE_4 = { type: "MultiPolygon", coordinates: [[[
  [118.726639, 9.652833], [118.726361, 9.653417], [118.725778, 9.654083], [118.723917, 9.654444],
  [118.723639, 9.654222], [118.72375, 9.653556], [118.724083, 9.653222], [118.723778, 9.652611],
  [118.724056, 9.652278], [118.724389, 9.652139], [118.72475, 9.651528], [118.725667, 9.652361],
  [118.726639, 9.652833],
]]] };
const MPA_ID = "00000000-0000-4000-8000-0000000000b1";
const SITE_4_ID = "00000000-0000-4000-8000-0000000000c4";
const MISSING_ID = "00000000-0000-4000-8000-0000000000c9";
const MPA_NAME = "Turtle Bay and Binunsalian Bay Marine Sanctuary";
/** PostGIS ST_Area(geography)/10000 of SITE_4 (src/app/test-fixtures/areaReference.json, "real: Site 4"). */
const SITE_4_POSTGIS_HA = 6.238390139769391;

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn(browser, `http://127.0.0.1:${address.port}`); } finally { await browser.close(); await vite.close(); }
}

const cardTexts = async (page: Page) => {
  const cards = page.locator("[aria-label='Boundary component list'] button[data-component-id]");
  await cards.first().waitFor({ timeout: 30_000 });
  return Object.fromEntries(await cards.evaluateAll((elements) => elements.map((element) => [
    (element as HTMLElement).dataset.componentId ?? "",
    (element.textContent ?? "").replace(/\s+/g, " ").trim(),
  ])));
};

const tilesOff = (url: URL) => url.hostname !== "127.0.0.1";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

test("Public Map: a published component shows its server-calculated area (Site 4: 6.238 ha); a payload without one stays 'not available'", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.route(tilesOff, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    await context.route("**/api/v1/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      let body: unknown = [];
      if (p.endsWith("/public/mpas/")) body = [{
        id: MPA_ID, name: MPA_NAME, mpa_type: "marine sanctuary", barangay: "Binduyan", status: "active", date_established: null,
        public_description: null, public_history: null, area_ha: 6.25, geometry: SITE_4,
        spatial_components: [
          { id: SITE_4_ID, name: "Site 4", component_type: "sanctuary", parent_component_id: null, display_order: 0, geometry: SITE_4, calculated_area_ha: SITE_4_POSTGIS_HA },
          { id: MISSING_ID, name: "Older payload", component_type: "sanctuary", parent_component_id: null, display_order: 1, geometry: SITE_4 },
        ],
      }];
      else if (p.endsWith("/system-settings/public/")) body = { publicMap: { showMpaInformation: true, defaultBasemap: "street" } };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    const page = await context.newPage();
    await page.goto(`${base}/view-map`);
    await page.locator(".leaflet-overlay-pane path").first().waitFor({ state: "attached", timeout: 30_000 });
    await page.locator("ul[aria-label='Marine protected areas'] button").first().click();
    const cards = await cardTexts(page);
    assert.match(cards[SITE_4_ID], /Calculated area: 6\.238 ha/);
    assert.doesNotMatch(cards[SITE_4_ID], /not available/);
    assert.match(cards[MISSING_ID], /Calculated area not available/, "no silent client estimate when the server value is missing");
    assert.doesNotMatch(cards[MISSING_ID], /6\.2(38|64)/);
    await context.close();
  });
});

test("A3 Public Map: a single-component MPA shows the same calculated area on its card and in its header", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.route(tilesOff, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    await context.route("**/api/v1/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      let body: unknown = [];
      // As the backend: area_ha is the PostGIS extent of the one published geometry, and the component carries the same measurement.
      if (p.endsWith("/public/mpas/")) body = [{
        id: MPA_ID, name: MPA_NAME, mpa_type: "marine sanctuary", barangay: "Binduyan", status: "active", date_established: null,
        public_description: null, public_history: null, area_ha: SITE_4_POSTGIS_HA, geometry: SITE_4,
        spatial_components: [{ id: SITE_4_ID, name: "Site 4", component_type: "sanctuary", parent_component_id: null, display_order: 0, geometry: SITE_4, calculated_area_ha: SITE_4_POSTGIS_HA }],
      }];
      else if (p.endsWith("/system-settings/public/")) body = { publicMap: { showMpaInformation: true, defaultBasemap: "street" } };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    const page = await context.newPage();
    await page.goto(`${base}/view-map`);
    await page.locator(".leaflet-overlay-pane path").first().waitFor({ state: "attached", timeout: 30_000 });
    await page.locator("ul[aria-label='Marine protected areas'] button").first().click();
    const cards = await cardTexts(page);
    const header = (await page.locator("[data-selected-mpa-header]").first().innerText()).replace(/\s+/g, " ");
    assert.match(cards[SITE_4_ID], /Calculated area: 6\.238 ha/);
    assert.match(header, /6\.238 ha/, "the header shows the same calculated whole-MPA area as the card");
    assert.doesNotMatch(header, /6\.264/);
    await context.close();
  });
});

test("authenticated View Map (Staff): current-version area shown; a component without a drawable boundary stays 'not available'", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await seedAuthenticatedSession(context, "component-area-refresh");
    await context.route(tilesOff, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    const mpa = {
      id: MPA_ID, name: MPA_NAME, short_name: null, municipality: "Puerto Princesa City", province: "Palawan", mpa_type: "marine sanctuary", sitio: null,
      barangay: "Binduyan", declared_area_ha: null, status: "active", date_established: null, archived: false, archived_at: null,
      component_count: 2, location_description: null, public_description: null, public_history: null, archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null,
    };
    const component = (id: string, name: string, order: number) => ({
      component_id: id, mpa_id: MPA_ID, name, component_type: "sanctuary", parent_component_id: null, display_order: order,
      status: "active", retired_at: null, retirement_reason: null, establishing_ordinance: null,
    });
    await context.route("**/api/v1/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
      let status = 200;
      let body: unknown = list([]);
      if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh: "component-area-refresh" };
      else if (p.endsWith("/auth/me/")) body = { id: "user-1", email: "user@example.test", name: "Test Staff", role: "Staff", status: "active", mustChangePassword: false };
      else if (p.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
      else if (p === "/api/v1/mpas/") body = list([mpa]);
      else if (p === `/api/v1/mpas/${MPA_ID}/`) body = mpa;
      else if (p === `/api/v1/mpas/${MPA_ID}/components/`) body = list([component(SITE_4_ID, "Site 4", 0), component(MISSING_ID, "Unmapped Zone", 1)]);
      else if (p === `/api/v1/components/${SITE_4_ID}/current-boundary/`) body = {
        boundary_version_id: "00000000-0000-4000-8000-0000000000d4", spatial_component_id: SITE_4_ID, status: "current", verification_status: "verified",
        effective_date: null, source_ordinance: null, declared_area_ha: "6.4000", reviewer_id: null, reviewer_name: null, reviewed_at: null,
        verification_note: null, source_checked: true, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", geometry: SITE_4,
        calculated_area_ha: SITE_4_POSTGIS_HA,
      };
      else if (/\/(current-boundary|boundaries)\/$/.test(p)) { status = 404; body = { detail: "Not found." }; }
      else if (p.includes("system-settings")) body = {};
      await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    });
    const page = await context.newPage();
    await page.goto(`${base}/dashboard/map`);
    await page.locator("main").waitFor();
    await page.getByRole("button", { name: new RegExp(MPA_NAME) }).first().click({ timeout: 30_000 });
    const cards = await cardTexts(page);
    assert.match(cards[SITE_4_ID], /Calculated area: 6\.238 ha · Declared: 6\.400 ha/);
    assert.match(cards[MISSING_ID], /Calculated area not available/);
    assert.doesNotMatch(cards[MISSING_ID], /Calculated area: /);
    assert.doesNotMatch(cards[MISSING_ID], /6\.400|0\.000/, "no declared or fabricated zero area in place of the calculated one");
    await context.close();
  });
});

/** An earlier (historical) Site 4 version with its own, different geometry and its own server value. */
const HISTORICAL = {
  boundary_version_id: "00000000-0000-4000-8000-0000000000e4", spatial_component_id: SITE_4_ID, status: "historical", verification_status: "verified",
  effective_date: null, source_ordinance: null, declared_area_ha: "6.4000", reviewer_id: null, reviewer_name: null, reviewed_at: null,
  verification_note: null, source_checked: true, created_by_id: "admin-1", created_at: "2025-01-01T00:00:00Z", updated_at: "2025-01-01T00:00:00Z",
};
const HISTORICAL_DETAIL = {
  ...HISTORICAL, calculated_area_ha: 1.2345678,
  geometry: { type: "MultiPolygon", coordinates: [[[[118.724, 9.652], [118.725, 9.652], [118.725, 9.653], [118.724, 9.653], [118.724, 9.652]]]] },
};

/** One MPA, one component (Site 4), its current version measured by the server, as the operational API returns them. */
async function routeOperational(context: import("playwright").BrowserContext, role: "Admin" | "Staff", refresh: string, { serverArea = true, historical = false } = {}) {
  const VERSION_ID = "00000000-0000-4000-8000-0000000000d4";
  const mpa = {
    id: MPA_ID, name: MPA_NAME, short_name: null, municipality: "Puerto Princesa City", province: "Palawan", mpa_type: "marine sanctuary", sitio: null,
    barangay: "Binduyan", declared_area_ha: "6.4000", status: "active", date_established: null, archived: false, archived_at: null,
    component_count: 1, location_description: null, public_description: null, public_history: null, archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null,
    calculated_extent: { area_ha: SITE_4_POSTGIS_HA, complete: true, boundary_version_ids: [VERSION_ID] },
  };
  const history = {
    boundary_version_id: VERSION_ID, spatial_component_id: SITE_4_ID, status: "current", verification_status: "verified",
    effective_date: null, source_ordinance: null, declared_area_ha: "6.4000", reviewer_id: null, reviewer_name: null, reviewed_at: null,
    verification_note: null, source_checked: true, created_by_id: "admin-1", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  };
  // serverArea: false = an older backend (no calculated_area_ha): saved geometry then reads "Not available", never an estimate.
  const detail = serverArea ? { ...history, geometry: SITE_4, calculated_area_ha: SITE_4_POSTGIS_HA } : { ...history, geometry: SITE_4 };
  await context.route(tilesOff, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  await context.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let body: unknown = list([]);
    if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh };
    else if (p.endsWith("/auth/me/")) body = { id: role === "Admin" ? "admin-1" : "staff-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/mpas/") body = list([mpa]);
    else if (p === `/api/v1/mpas/${MPA_ID}/`) body = mpa;
    else if (p === `/api/v1/mpas/${MPA_ID}/components/`) body = list([{
      component_id: SITE_4_ID, mpa_id: MPA_ID, name: "Site 4", component_type: "sanctuary", parent_component_id: null, display_order: 0,
      status: "active", retired_at: null, retirement_reason: null, establishing_ordinance: null,
    }]);
    else if (p === `/api/v1/components/${SITE_4_ID}/current-boundary/` || p === `/api/v1/boundaries/${VERSION_ID}/`) body = detail;
    else if (p === `/api/v1/components/${SITE_4_ID}/boundaries/`) body = list(historical ? [history, HISTORICAL] : [history]);
    else if (historical && p === `/api/v1/boundaries/${HISTORICAL.boundary_version_id}/`) body = HISTORICAL_DETAIL;
    else if (/\/(current-boundary|boundaries)\/$/.test(p)) { status = 404; body = { detail: "Not found." }; }
    else if (p.includes("system-settings")) body = {};
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
}

test("R4 authenticated View Map header: the server's current extent, labelled as the calculated current GIS area", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await seedAuthenticatedSession(context, "component-area-header");
    await routeOperational(context, "Staff", "component-area-header");
    const page = await context.newPage();
    await page.goto(`${base}/dashboard/map`);
    await page.locator("main").waitFor();
    await page.getByRole("button", { name: new RegExp(MPA_NAME) }).first().click({ timeout: 30_000 });
    const header = page.locator("[data-selected-mpa-header]").first();
    await header.getByText("6.238 ha", { exact: false }).waitFor({ timeout: 30_000 });
    const text = (await header.innerText()).replace(/\s+/g, " ");
    assert.match(text, /6\.238 ha Calculated current GIS area/);
    assert.match(text, /Declared legal area 6\.400 ha/, "declared area stays separate");
    const cards = await cardTexts(page);
    assert.match(cards[SITE_4_ID], /Calculated area: 6\.238 ha · Declared: 6\.400 ha/, "card and header agree for a single-component MPA");
    await context.close();
  });
});

test("R4 + A7 Admin Map Editor and MPA Record: server areas for saved geometry; an unsaved edit is a labelled estimate", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await seedAuthenticatedSession(context, "component-area-editor");
    await routeOperational(context, "Admin", "component-area-editor");
    const page = await context.newPage();
    await page.goto(`${base}/dashboard/map/edit`);
    await page.locator("main").waitFor();
    await page.getByRole("button", { name: new RegExp(MPA_NAME) }).first().click({ timeout: 30_000 });
    // The Map Editor selection panel: the server's current extent, never a Turf or client figure.
    const header = page.locator("[data-selected-mpa-header]").first();
    await header.getByText("6.238 ha", { exact: false }).waitFor({ timeout: 30_000 });
    assert.match((await header.innerText()).replace(/\s+/g, " "), /6\.238 ha Calculated current GIS area/);
    // The legacy "Spatial Components & Boundary History" card is not rendered for backend records (its list carries no versions);
    // each version's own area is shown in the MPA Record (below) and covered per version by componentCalculatedArea.test.ts.
    assert.equal(await page.getByText("Spatial Components & Boundary History", { exact: true }).count(), 0);

    await page.getByRole("button", { name: "Open MPA record" }).click();
    const dialog = page.getByTestId("mpa-record-dialog");
    await dialog.getByText(/Calculated Recorded Boundary Area: 6\.238 ha/).waitFor({ timeout: 30_000 });
    const viewText = (await dialog.innerText()).replace(/\s+/g, " ");
    assert.match(viewText, /Calculated Recorded Boundary Area: 6\.238 ha Declared Component Area: 6\.400 ha/);
    assert.match(viewText, /Calculated current GIS area 6\.238 ha Declared Total MPA Area \(hectares\) 6\.400 ha/);
    assert.doesNotMatch(viewText, /6\.264|Estimated/, "saved geometry is never estimated");

    await dialog.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    assert.match((await dialog.innerText()).replace(/\s+/g, " "), /Calculated boundary area: 6\.238 ha/, "an unchanged saved boundary keeps its server value");
    const core = dialog.getByRole("article", { name: /^Boundary component/ }).first();
    await core.getByRole("checkbox", { name: /spatial edits as a correction/ }).click();
    await core.getByLabel("Point 3 longitude").fill("118.7262");
    await dialog.getByText(/Estimated boundary area \(not saved\): \d+\.\d{3} ha/).waitFor({ timeout: 30_000 });
    const edited = (await dialog.innerText()).replace(/\s+/g, " ");
    assert.doesNotMatch(edited, /Calculated boundary area: 6\.238 ha/, "the stale server value is dropped once the geometry changes");
    assert.match(edited, /Calculated current GIS area \(read-only\) 6\.238 ha/, "the saved current extent is unchanged until the edit is saved");
    await context.close();
  });
});

/** Map Editor "Spatial components & boundary history" panel (BackendSpatialDetails), for both roles. */
async function openEditorPanel(browser: Browser, base: string, role: "Admin" | "Staff", serverArea: boolean, historical = false) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const refresh = `component-area-panel-${role}-${serverArea}`;
  await seedAuthenticatedSession(context, refresh);
  await routeOperational(context, role, refresh, { serverArea, historical });
  const page = await context.newPage();
  await page.goto(`${base}/dashboard/map/edit`);
  await page.locator("main").waitFor();
  await page.getByRole("button", { name: new RegExp(MPA_NAME) }).first().click({ timeout: 30_000 });
  const panel = page.locator("section[aria-label='Backend spatial data']").first();
  await panel.getByText("Spatial components & boundary history", { exact: true }).waitFor({ timeout: 30_000 });
  return { context, page, panel };
}
const textOf = async (locator: import("playwright").Locator) => (await locator.innerText()).replace(/\s+/g, " ");

for (const role of ["Admin", "Staff"] as const) {
  test(`Map Editor panel (${role}): calculated GIS area beside the declared legal area, both to three decimals`, { timeout: 180_000 }, async () => {
    await withServer(async (browser, base) => {
      const { context, panel } = await openEditorPanel(browser, base, role, true);
      // Component tree row: the current boundary's own server value.
      const tree = panel.getByRole("list", { name: "Spatial components" });
      await tree.getByText("Calculated GIS area: 6.238 ha", { exact: true }).waitFor({ timeout: 30_000 });
      assert.match(await textOf(tree), /Calculated GIS area: 6\.238 ha Declared legal area: 6\.400 ha/);
      assert.doesNotMatch(await textOf(panel), /Declared legal area: 6\.4 ha|6\.4000 ha|6\.264/);

      // Current authoritative boundary block and the history row for the same (loaded) version.
      await tree.getByRole("button", { name: /Site 4/ }).first().click();
      const current = panel.getByText("Current authoritative boundary", { exact: false }).locator("xpath=..");
      await current.getByText("Calculated GIS area: 6.238 ha", { exact: true }).waitFor({ timeout: 30_000 });
      assert.match(await textOf(current), /Calculated GIS area: 6\.238 ha Declared legal area: 6\.400 ha/);
      const row = panel.locator("li[data-version-status='current']").first();
      await row.waitFor({ timeout: 30_000 });
      assert.match(await textOf(row), /Calculated GIS area: 6\.238 ha Declared legal area: 6\.400 ha/, "the current version's detail is loaded");

      // Version details: that version's own geometry and server value.
      await row.getByRole("button", { name: "View version details" }).click();
      const details = panel.locator("[aria-live='polite']").filter({ hasText: "Boundary version" }).first();
      await details.getByText("Calculated GIS area: 6.238 ha", { exact: true }).waitFor({ timeout: 30_000 });
      assert.match(await textOf(details), /Calculated GIS area: 6\.238 ha Declared legal area: 6\.400 ha/);
      assert.doesNotMatch(await textOf(panel), /Estimated|not saved/, "saved boundaries are never estimated");
      await context.close();
    });
  });
}

test("Map Editor panel: a saved boundary without a server value reads 'Not available', never an estimate or the declared area", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { context, panel } = await openEditorPanel(browser, base, "Staff", false);
    const tree = panel.getByRole("list", { name: "Spatial components" });
    await tree.getByText("Calculated GIS area: Not available", { exact: true }).waitFor({ timeout: 30_000 });
    assert.match(await textOf(tree), /Calculated GIS area: Not available Declared legal area: 6\.400 ha/);
    await tree.getByRole("button", { name: /Site 4/ }).first().click();
    const row = panel.locator("li[data-version-status='current']").first();
    await row.waitFor({ timeout: 30_000 });
    assert.match(await textOf(row), /Calculated GIS area: Not available/, "loaded, but genuinely unavailable");
    assert.doesNotMatch(await textOf(panel), /6\.238|6\.264|Estimated|open version details to load/);
    await context.close();
  });
});

test("Map Editor panel: an unloaded version says so; once its details load it shows its own server value, not the current one", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { context, panel } = await openEditorPanel(browser, base, "Admin", true, true);
    await panel.getByRole("list", { name: "Spatial components" }).getByRole("button", { name: /Site 4/ }).first().click();
    const historicalRow = panel.locator("li[data-version-status='historical']").first();
    await historicalRow.waitFor({ timeout: 30_000 });
    assert.match(await textOf(historicalRow), /Calculated GIS area: open version details to load Declared legal area: 6\.400 ha/, "not loaded is not 'Not available'");
    assert.doesNotMatch(await textOf(historicalRow), /6\.238/, "never the current version's value");
    await historicalRow.getByRole("button", { name: "View version details" }).click();
    await historicalRow.getByText("Calculated GIS area: 1.235 ha", { exact: true }).waitFor({ timeout: 30_000 });
    const details = panel.locator("[aria-live='polite']").filter({ hasText: "Boundary version" }).first();
    assert.match(await textOf(details), /Calculated GIS area: 1\.235 ha Declared legal area: 6\.400 ha/);
    assert.match(await textOf(panel.locator("li[data-version-status='current']").first()), /Calculated GIS area: 6\.238 ha/);
    await context.close();
  });
});

test("Public Map: calculated and declared areas side by side (card, header, Overview); no declared value is never fabricated", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.route(tilesOff, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    const OTHER_ID = "00000000-0000-4000-8000-0000000000b2";
    const OTHER_COMPONENT = "00000000-0000-4000-8000-0000000000c7";
    const OTHER_GEOMETRY = { type: "MultiPolygon", coordinates: [[[[118.80, 9.70], [118.81, 9.70], [118.81, 9.71], [118.80, 9.71], [118.80, 9.70]]]] };
    await context.route("**/api/v1/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      let body: unknown = [];
      // As the backend sends them: declared values as recorded decimal strings, beside the PostGIS calculated values.
      if (p.endsWith("/public/mpas/")) body = [
        {
          id: MPA_ID, name: MPA_NAME, mpa_type: "marine sanctuary", barangay: "Binduyan", status: "active", date_established: null,
          public_description: null, public_history: null, area_ha: SITE_4_POSTGIS_HA, declared_area_ha: "91.5000", geometry: SITE_4,
          spatial_components: [{ id: SITE_4_ID, name: "Site 4", component_type: "sanctuary", parent_component_id: null, display_order: 0, geometry: SITE_4, calculated_area_ha: SITE_4_POSTGIS_HA, declared_area_ha: "6.4000" }],
        },
        {
          id: OTHER_ID, name: "Second Reef Sanctuary", mpa_type: "marine sanctuary", barangay: "Binduyan", status: "active", date_established: null,
          public_description: null, public_history: null, area_ha: 121.375, declared_area_ha: null, geometry: OTHER_GEOMETRY,
          spatial_components: [{ id: OTHER_COMPONENT, name: "Reef core", component_type: "sanctuary", parent_component_id: null, display_order: 0, geometry: OTHER_GEOMETRY, calculated_area_ha: 121.375, declared_area_ha: null }],
        },
      ];
      else if (p.endsWith("/system-settings/public/")) body = { publicMap: { showMpaInformation: true, defaultBasemap: "street" } };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    const page = await context.newPage();
    await page.goto(`${base}/view-map`);
    await page.locator(".leaflet-overlay-pane path").first().waitFor({ state: "attached", timeout: 30_000 });

    await page.locator("ul[aria-label='Marine protected areas'] button").filter({ hasText: MPA_NAME }).first().click();
    let cards = await cardTexts(page);
    assert.match(cards[SITE_4_ID], /Calculated area: 6\.238 ha · Declared: 6\.400 ha/);
    const header = (await page.locator("[data-selected-mpa-header]").first().innerText()).replace(/\s+/g, " ");
    assert.match(header, /6\.238 ha/, "the calculated whole-MPA area");
    assert.match(header, /Declared legal area 91\.500 ha/, "the officially recorded whole-MPA declared area");
    const body = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    assert.match(body, /Declared legal area 91\.500 ha Calculated map area: 6\.238 ha/, "Overview keeps both, separately");
    assert.doesNotMatch(body, /97\.7|6\.400 ha Declared legal area 6\.4/, "no derived or substituted declared value");

    await page.locator("ul[aria-label='Marine protected areas'] button").filter({ hasText: "Second Reef Sanctuary" }).first().click();
    await page.locator(`[aria-label='Boundary component list'] button[data-component-id='${OTHER_COMPONENT}']`).waitFor({ timeout: 30_000 });
    cards = await cardTexts(page);
    assert.match(cards[OTHER_COMPONENT], /Calculated area: 121\.375 ha/);
    assert.doesNotMatch(cards[OTHER_COMPONENT], /Declared/, "no declared value recorded: only the calculated area");
    const otherHeader = (await page.locator("[data-selected-mpa-header]").first().innerText()).replace(/\s+/g, " ");
    assert.doesNotMatch(otherHeader, /Declared|Not recorded|0\.000/, "nothing fabricated and no 'Not recorded' line");
    await context.close();
  });
});


// ---- MOBILE-01: the phone summary shows each component's own areas, without opening Full details ------------------------------------------
const phoneRect = (lng: number, lat: number, w: number, h: number) => ({ type: "Polygon", coordinates: [[[lng, lat], [lng + w, lat], [lng + w, lat + h], [lng, lat + h], [lng, lat]]] });
const PHONE_MPAS = [
  {
    id: MPA_ID, name: MPA_NAME, mpa_type: "marine sanctuary", barangay: "Binduyan", status: "active", date_established: null, public_description: null, public_history: null,
    area_ha: 31.2931, declared_area_ha: "91.5000", geometry: SITE_4,
    spatial_components: [
      { id: "00000000-0000-4000-8000-0000000000a1", name: "Site 1", component_type: "sanctuary", parent_component_id: null, display_order: 0, geometry: phoneRect(118.7275, 9.6515, 0.004, 0.003), calculated_area_ha: 14.2551, declared_area_ha: "14.0000" },
      // no recorded declared value (as for legacy geometry, or a version without one): no "Declared" text at all
      { id: "00000000-0000-4000-8000-0000000000a2", name: "Site 2", component_type: "sanctuary", parent_component_id: null, display_order: 1, geometry: phoneRect(118.7195, 9.6525, 0.003, 0.0025), calculated_area_ha: 8.1934, declared_area_ha: null },
      // an older payload without a server value: "not available", never an estimate
      { id: MISSING_ID, name: "Older payload", component_type: "zone", parent_component_id: null, display_order: 2, geometry: phoneRect(118.7225, 9.6475, 0.0025, 0.002) },
      { id: SITE_4_ID, name: "Site 4", component_type: "sanctuary", parent_component_id: null, display_order: 3, geometry: SITE_4, calculated_area_ha: SITE_4_POSTGIS_HA, declared_area_ha: "6.4000" },
    ],
  },
  {
    id: "00000000-0000-4000-8000-0000000000b2", name: "Lacson Reef Fish Sanctuary", mpa_type: "marine sanctuary", barangay: "Lucbuan", status: "active", date_established: null, public_description: null, public_history: null,
    area_ha: 21.829, declared_area_ha: null, geometry: phoneRect(118.76, 9.70, 0.0045, 0.0045),
    spatial_components: [{ id: "00000000-0000-4000-8000-0000000000b3", name: "Lacson Reef", component_type: "sanctuary", parent_component_id: null, display_order: 0, geometry: phoneRect(118.76, 9.70, 0.0045, 0.0045), calculated_area_ha: 21.829, declared_area_ha: null }],
  },
];

for (const [width, height, theme] of [[320, 568, "dark"], [390, 844, "light"]] as const) {
  test(`MOBILE-01 phone ${width}x${height} ${theme}: summary rows carry each component's own areas; whole-MPA figures labelled; legend, scroll and touch targets`, { timeout: 180_000 }, async () => {
    await withServer(async (browser, base) => {
      const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
      await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, theme);
      await context.route(tilesOff, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
      await context.route("**/api/v1/**", async (route) => {
        const p = new URL(route.request().url()).pathname;
        let body: unknown = [];
        if (p.endsWith("/public/mpas/")) body = PHONE_MPAS;
        else if (p.endsWith("/incidents/")) body = { mpa_id: p.split("/").at(-3), mpa_name: "x", active_count: 0, resolved_count: 0, total_approved_count: 0, incidents: [] };
        else if (p.endsWith("/system-settings/public/")) body = { publicMap: { showMpaInformation: true, defaultBasemap: "street" } };
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      });
      const page = await context.newPage();
      await page.goto(`${base}/view-map`);
      await page.locator(".leaflet-overlay-pane path").first().waitFor({ state: "attached", timeout: 60_000 });
      const sheet = page.locator("[data-phone-sheet]");
      const choose = async (name: string) => {
        const back = page.getByRole("button", { name: "Back to list" });
        if (await back.count()) await back.click();
        const strip = sheet.locator("button[aria-expanded]").last();
        if ((await strip.getAttribute("aria-expanded")) === "false") await strip.click();
        await sheet.locator("ul[aria-label='Marine protected areas'] button", { hasText: name }).first().click();
        await sheet.getByText("Whole MPA", { exact: true }).waitFor();
      };
      const body = sheet.locator("[id]").filter({ has: page.locator("[data-phone-actions]") }).first();

      await choose("Turtle Bay");
      const rows = sheet.locator("ul[aria-label='Boundary components'] button");
      const rowText = async (name: string) => ((await rows.filter({ hasText: name }).innerText()).replace(/\s+/g, " "));
      assert.match(await rowText("Site 4"), /Calculated 6\.238 ha · Declared 6\.400 ha/, "Site 4's own figures, no Full details needed");
      assert.match(await rowText("Site 1"), /Calculated 14\.255 ha · Declared 14\.000 ha/);
      assert.match(await rowText("Site 2"), /Calculated 8\.193 ha$/, "no declared value recorded: none shown");
      assert.doesNotMatch(await rowText("Site 2"), /Declared|0\.000/);
      assert.match(await rowText("Older payload"), /Calculated area not available/);
      for (const name of ["Site 1", "Site 2", "Older payload", "Site 4"]) assert.doesNotMatch(await rowText(name), /31\.293|91\.500/, `${name}: never the whole-MPA figure`);
      const whole = (await sheet.locator("[data-phone-mpa-areas]").innerText()).replace(/\s+/g, " ");
      assert.match(whole, /Whole MPA Calculated GIS area: 31\.293 ha Declared legal area: 91\.500 ha/);

      // selecting a component: its row is highlighted and on screen; the summary is not scrolled back to the top
      await rows.filter({ hasText: "Site 4" }).click();
      await page.waitForTimeout(400);
      assert.equal(await rows.filter({ hasText: "Site 4" }).getAttribute("aria-pressed"), "true");
      assert.equal(await sheet.getByText("Selected component: Site 4").count(), 1);
      const rowVisible = () => page.evaluate(() => {
        const row = document.querySelector("[data-phone-component-row][aria-pressed=true]")!.getBoundingClientRect();
        const box = document.querySelector("[data-phone-sheet] [data-phone-actions]")!.parentElement!.getBoundingClientRect();
        return row.top >= box.top - 1 && row.bottom <= box.bottom + 1;
      });
      assert.equal(await rowVisible(), true, "the selected row is visible");
      const scrolledTo = await body.evaluate((el) => el.scrollTop);
      await rows.filter({ hasText: "Site 4" }).click();
      await page.waitForTimeout(300);
      assert.equal(await body.evaluate((el) => el.scrollTop), scrolledTo, "re-selecting a visible component does not scroll");

      // touch targets, overflow and the legend while the summary is open
      const small = await page.evaluate(() => [...document.querySelectorAll("[data-phone-sheet] button, [data-phone-chrome] button, [data-phone-chrome] input, header button, [data-map-obstacle] button")]
        .filter((el) => (el as HTMLElement).checkVisibility() && getComputedStyle(el).clipPath === "none")
        .map((el) => { const r = el.getBoundingClientRect(); return { name: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height), top: r.top }; })
        .filter((t) => t.top < innerHeight && (t.w < 44 || t.h < 44)));
      assert.deepEqual(small, [], "every visible phone control is at least 44x44");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no horizontal overflow");
      const legend = page.getByRole("button", { name: /^Legend/ }).first();
      const [legendBox, sheetBox] = [await legend.boundingBox(), await sheet.boundingBox()];
      assert.ok(legendBox && sheetBox && legendBox.y + legendBox.height <= sheetBox.y, "the Legend button sits above the open summary");
      await legend.click({ timeout: 5_000 });
      assert.equal(await legend.getAttribute("aria-expanded"), "true", "the Legend opens while the summary is open");
      await legend.click();
      assert.deepEqual(await scanAccessibility(page, { include: "[data-phone-sheet]" }), [], "axe: no serious or critical issues in the summary");

      // a different MPA starts at the top; a single-component MPA shows its component's own figures
      await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await choose("Lacson");
      assert.equal(await body.evaluate((el) => el.scrollTop), 0, "a different MPA's summary starts at the top");
      const single = (await sheet.locator("section[aria-label='Boundary component']").innerText()).replace(/\s+/g, " ");
      assert.match(single, /Boundary component Lacson Reef Calculated 21\.829 ha$/, "single component: its own calculated area, no declared value recorded");
      assert.doesNotMatch((await sheet.locator("[data-phone-mpa-areas]").innerText()), /Declared/, "no whole-MPA declared value recorded: none shown");
      await context.close();
    });
  });
}

test("MOBILE-01 phone 320x568 at 150% text: Fit all and the Legend share one top row, never overlap, stay above the sheet; the open Legend is readable", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const context = await browser.newContext({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
    await context.addInitScript(() => document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = "150%"; }));
    await context.route(tilesOff, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    await context.route("**/api/v1/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      let body: unknown = [];
      if (p.endsWith("/public/mpas/")) body = PHONE_MPAS;
      else if (p.endsWith("/incidents/")) body = { mpa_id: p.split("/").at(-3), mpa_name: "x", active_count: 0, resolved_count: 0, total_approved_count: 0, incidents: [] };
      else if (p.endsWith("/system-settings/public/")) body = { publicMap: { showMpaInformation: true, defaultBasemap: "street" } };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    const page = await context.newPage();
    await page.goto(`${base}/view-map`);
    await page.locator(".leaflet-overlay-pane path").first().waitFor({ state: "attached", timeout: 60_000 });
    const sheet = page.locator("[data-phone-sheet]");
    await sheet.locator("button[aria-expanded]").last().click();
    await sheet.locator("ul[aria-label='Marine protected areas'] button", { hasText: "Turtle Bay" }).first().click();
    await sheet.getByText("Whole MPA", { exact: true }).waitFor();
    await page.waitForTimeout(600);
    const fit = page.getByRole("button", { name: "Fit all public MPAs" });
    const legend = page.getByRole("button", { name: /^Legend/ });
    const [f, l, s] = [await fit.boundingBox(), await legend.boundingBox(), await sheet.boundingBox()];
    assert.ok(f && l && s);
    assert.ok(f.width >= 44 && f.height >= 44 && l.width >= 44 && l.height >= 44, "both stay 44x44 targets");
    assert.ok(f.x + f.width <= l.x || l.x + l.width <= f.x || f.y + f.height <= l.y || l.y + l.height <= f.y, "Fit all and the Legend do not overlap");
    assert.ok(f.y + f.height <= s.y && l.y + l.height <= s.y, "both sit above the open sheet");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no horizontal overflow");
    await legend.click();
    assert.equal(await legend.getAttribute("aria-expanded"), "true");
    const entries = page.getByRole("region", { name: "Legend entries" });
    const e = await entries.boundingBox();
    assert.ok(e && e.height >= 44, "the open Legend shows its entries");
    const onTop = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest("[aria-label='Legend entries']"), [e.x + e.width / 2, e.y + Math.min(e.height - 4, 30)] as const);
    assert.equal(onTop, true, "the open Legend is drawn above the sheet, not hidden under it");
    await context.close();
  });
});

test("MOBILE-01 (D) short phone screen (320x568, 150% text): one-row strip with a colour menu; the selected component's figures come first; normal text keeps the tabs", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const text of [1.5, 1]) {
      const context = await browser.newContext({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
      if (text !== 1) await context.addInitScript((scale) => document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = `${scale * 100}%`; }), text);
      await context.route(tilesOff, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
      await context.route("**/api/v1/**", async (route) => {
        const p = new URL(route.request().url()).pathname;
        let body: unknown = [];
        if (p.endsWith("/public/mpas/")) body = PHONE_MPAS;
        else if (p.endsWith("/incidents/")) body = { mpa_id: p.split("/").at(-3), mpa_name: "x", active_count: 0, resolved_count: 0, total_approved_count: 0, incidents: [] };
        else if (p.endsWith("/system-settings/public/")) body = { publicMap: { showMpaInformation: true, defaultBasemap: "street" } };
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      });
      const page = await context.newPage();
      await page.goto(`${base}/view-map`);
      await page.locator(".leaflet-overlay-pane path").first().waitFor({ state: "attached", timeout: 60_000 });
      const chrome = page.locator("[data-phone-chrome]");
      if (text === 1) {
        assert.equal(await chrome.getByRole("group", { name: "Map colours" }).count(), 1, "100% text: the three colour tabs stay");
        assert.equal(await chrome.getByRole("button", { name: /^Map colours:/ }).count(), 0);
        await context.close();
        continue;
      }
      const colours = chrome.getByRole("button", { name: "Map colours: Component Type" });
      assert.equal(await chrome.getByRole("group", { name: "Map colours" }).count(), 0, "short screen: no two-row tab group");
      const rows = await chrome.evaluate((el) => new Set([...el.querySelectorAll("button, input")].filter((c) => (c as HTMLElement).checkVisibility()).map((c) => Math.round(c.getBoundingClientRect().top))).size);
      assert.equal(rows, 1, "search, Incidents and colours share one row");
      await colours.click();
      await page.getByRole("menuitemradio", { name: "MPA Classification" }).click();
      await chrome.getByRole("button", { name: "Map colours: MPA Classification" }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 12), true, "the page does not need scrolling (the existing 12px bottom gutter aside)");
      const sheet = page.locator("[data-phone-sheet]");
      await sheet.locator("button[aria-expanded]").last().click();
      await sheet.locator("ul[aria-label='Marine protected areas'] button", { hasText: "Turtle Bay" }).first().click();
      await sheet.getByText("Whole MPA", { exact: true }).waitFor();
      const body = sheet.locator("[id]").filter({ has: page.locator("[data-phone-actions]") }).first();
      await sheet.locator("ul[aria-label='Boundary components'] button", { hasText: "Site 4" }).click();
      await page.waitForTimeout(300);
      const lead = sheet.locator("[data-phone-lead]");
      assert.match((await lead.innerText()).replace(/\s+/g, " "), /^Selected component: Site 4 Calculated 6\.238 ha · Declared 6\.400 ha$/, "the lead names the selected component with its own figures");
      // a component chosen while its row is out of sight (as from the map): the summary returns to its top, where the lead is
      await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await sheet.locator("ul[aria-label='Boundary components'] button", { hasText: "Site 1" }).evaluate((el) => (el as HTMLElement).click());
      await page.waitForTimeout(400);
      assert.equal(await body.evaluate((el) => el.scrollTop), 0, "back to the top of the summary");
      assert.match((await lead.innerText()).replace(/\s+/g, " "), /^Selected component: Site 1 Calculated 14\.255 ha · Declared 14\.000 ha$/);
      const leadShown = await lead.evaluate((el) => { const a = el.getBoundingClientRect(), b = el.parentElement!.getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1; });
      assert.equal(leadShown, true, "the lead is fully visible");
      assert.equal(await page.evaluate(() => scrollY), 0, "only the sheet scrolled, never the page");
      const order = await sheet.evaluate((el) => { const lead = el.querySelector("[data-phone-lead]")!; const actions = el.querySelector("[data-phone-actions]")!; return lead.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING; });
      assert.ok(order, "the selected component's figures come before the action buttons");
      assert.equal(await sheet.getByText(/^Selected component:/).count(), 1, "named once (the lead replaces the summary's own line)");
      await context.close();
    }
  });
});
