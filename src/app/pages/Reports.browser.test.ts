import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Download, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { extractPdfText } from "../test-utils/pdfExtract.ts";

/**
 * Analytics & Reports with a mocked API: reviewed MEAT results come from the authenticated assessment list (every page, the
 * backend `result`), the effectiveness section counts backend levels and ratings, the compact monitoring table pages five MPAs at a
 * time with a Details dialog, ordinance numbers carry one "Ordinance No." prefix, and CSV, PDF and print include every MPA in scope.
 */

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const LONG_TITLE = "An Ordinance Declaring the Chicken Island Marine Sanctuary as a Protected Area, Providing Rules for its Management, Penalties for Violations and Appropriating Funds Therefor";

const mpaIds = Array.from({ length: 8 }, (_, index) => `00000000-0000-4000-8000-00000000000${index + 1}`);
const NAMES = ["Chicken Island Marine Sanctuary", "Reef Two Reserve", "Reef Three Park", "Bay Four Sanctuary", "Cove Five Sanctuary", "Isle Six Reserve", "Point Seven Park", "Shoal Eight Sanctuary"];
const mpa = (index: number) => ({
  id: mpaIds[index], name: NAMES[index], short_name: null, municipality: "Puerto Princesa City", province: "Palawan", mpa_type: "marine sanctuary",
  // Shoal Eight Sanctuary has no officially recorded MPA declared area (only its component's boundary has one).
  sitio: null, barangay: `Barangay ${index + 1}`, declared_area_ha: index === 7 ? null : "10.2500", status: "active",
  // the first MPA has no recorded date established (its reviewed assessment has no backend result)
  date_established: index === 0 ? null : "2004-06-15", archived: false, archived_at: null, component_count: 0, location_description: null,
  public_description: null, public_history: null, archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null,
  calculated_extent: calculatedExtent(index),
});
/** As the backend: the PostGIS union of the current boundaries of active top-level components, with the versions it measured
 *  (Reef Three Park: no components, complete at 0; Bay Four Sanctuary: a component without a current boundary, incomplete). */
function calculatedExtent(index: number) {
  if (index === 2) return { area_ha: 0, complete: true, boundary_version_ids: [] };
  if (index === 3) return { area_ha: null, complete: false, boundary_version_ids: [] };
  // Distinctive server values (never what a client calculation of these squares would give), so every output can be traced to them.
  return { area_ha: Number((1000 + index + 0.123456).toFixed(6)), complete: true, boundary_version_ids: [index === 0 ? "bv-c0-core" : `bv-c${index}-main`] };
}
const ordinanceId = (index: number) => `10000000-0000-4000-8000-00000000000${index + 1}`;
const ordinance = (index: number) => ({
  ordinance_id: ordinanceId(index), ordinance_number: index === 0 ? "Ordinance No. 340" : `${12 + index}`, title: index === 0 ? LONG_TITLE : `Ordinance for ${NAMES[index]}`,
  issuing_body: "City Council", legal_status: "active", lifecycle_status: "active", date_enacted: null, effectivity_date: null,
});
const resolution = (index: number) => ({ state: "current", current_ordinance_id: ordinanceId(index), latest_amendment_context: null, candidate_ordinance_ids: [ordinanceId(index)] });
const meatResult = (level: string, rating: string, total: number) => ({ management_level_achieved: level, overall_rating: rating, total_cumulative_score: total, level_scores: {}, thresholds_satisfied: {}, age_years: 20, management_focus_scores: {} });
const assessment = (id: string, mpaIndex: number, date: string, status: string, result: unknown, lifecycle = "active") => ({
  assessment_id: id, mpa_id: mpaIds[mpaIndex], mpa_name: NAMES[mpaIndex], assessment_date: date, submitted_by_id: "staff-1", submitted_by_name: "Field Staff",
  status, evaluator_name: mpaIndex === 0 ? "Ace Barona" : "Evaluator", evaluator_organization: null, evaluator_role: null, notes: null, admin_feedback: null,
  reviewed_by_id: status === "reviewed" ? "admin-1" : null, reviewed_by_name: status === "reviewed" ? "Admin" : null, reviewed_at: status === "reviewed" ? `${date}T05:00:00Z` : null,
  returned_by_id: null, returned_by_name: null, returned_at: null, created_at: `${date}T00:00:00Z`, updated_at: `${date}T05:00:00Z`, responses: [], result,
  lifecycle_status: lifecycle, lifecycle_changed_at: lifecycle === "inactive" ? `${date}T06:00:00Z` : null, lifecycle_changed_by_id: lifecycle === "inactive" ? "admin-1" : null,
  lifecycle_changed_by_name: lifecycle === "inactive" ? "Admin" : null, lifecycle_reason: lifecycle === "inactive" ? "Created for system testing" : null,
});
const ASSESSMENTS = [
  assessment("r-m1", 0, "2026-01-12", "reviewed", null),
  assessment("r-m2-2025", 1, "2025-03-10", "reviewed", meatResult("Established", "Good", 30)),
  assessment("r-m2-2026", 1, "2026-02-01", "reviewed", meatResult("Sustained", "Very Good", 52)),
  assessment("d-m2", 1, "2026-05-01", "draft", meatResult("Institutionalized", "Excellent", 70)),
  assessment("r-m3-2025", 2, "2025-08-20", "reviewed", meatResult("Strengthened", "Good", 35)),
  // Deactivated by an Admin: the newest reviewed record of MPA 3, and it must never surface anywhere in Analytics & Reports.
  assessment("x-m3-inactive", 2, "2026-03-01", "reviewed", meatResult("Institutionalized", "Excellent", 99), "inactive"),
];

// --- spatial components (loaded through the shared spatial context) ---------------------------------------------------
const square = (x: number, y: number, size: number) => [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]];
const ordinanceRef = (index: number) => ({ ordinance_id: ordinanceId(index), ordinance_number: ordinance(index).ordinance_number, title: ordinance(index).title });
const componentDto = (mpaIndex: number, key: string, name: string, extra: Record<string, unknown> = {}) => ({
  component_id: `c${mpaIndex}-${key}`, mpa_id: mpaIds[mpaIndex], name, component_type: "reserve", parent_component_id: null, display_order: 0, status: "active",
  retired_at: null, retirement_reason: null, establishing_ordinance: null, zone_name: null, site_name: null, boundary_description: null,
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", ...extra,
});
/** Chicken Island: a top-level zone (recorded source) with a nested zone (no recorded source); Reef Three Park: no components;
 *  Bay Four Sanctuary: one component without a current boundary; the others: one component each, with its recorded source. */
function componentsFor(mpaIndex: number) {
  if (mpaIndex === 0) {
    return [
      componentDto(0, "core", "Chicken Island Core Zone", { establishing_ordinance: ordinanceRef(0) }),
      componentDto(0, "reef", "Chicken Reef Nested Zone", { parent_component_id: "c0-core", display_order: 1, component_type: "sanctuary" }),
    ];
  }
  if (mpaIndex === 2) return [];
  return [componentDto(mpaIndex, "main", `${NAMES[mpaIndex]} Area`, { establishing_ordinance: ordinanceRef(mpaIndex) })];
}
function boundaryFor(componentId: string) {
  if (componentId === "c3-main") return null; // no current boundary
  const [mpaPart] = componentId.split("-");
  const mpaIndex = Number(mpaPart.slice(1));
  const nested = componentId === "c0-reef";
  return {
    boundary_version_id: `bv-${componentId}`, spatial_component_id: componentId, status: "current", verification_status: "verified", effective_date: null,
    source_ordinance: nested ? null : ordinanceRef(mpaIndex), declared_area_ha: componentId === "c7-main" ? "4.0000" : null, reviewer_id: null, reviewer_name: null, reviewed_at: null,
    verification_note: null, source_checked: null, created_by_id: "admin-1", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    geometry: { type: "MultiPolygon", coordinates: [nested ? square(118.705 + mpaIndex, 9.705, 0.004) : square(118.7 + mpaIndex, 9.7, 0.02)] },
  };
}

interface MockState {
  meatFailures: number; mpaCount: number; meatRequests: string[]; assessments: unknown[]; holdFirstMeat: boolean; releaseFirstMeat?: () => void;
  spatialRequests: string[]; spatialFailIndex: number; extraComponentForReefThree: boolean;
}

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn(browser, `http://127.0.0.1:${address.port}`); } finally { await browser.close(); await vite.close(); }
}

async function open(browser: Browser, base: string, options: { width?: number; theme?: "dark" | "light"; meatFailures?: number; holdFirstMeat?: boolean; spatialFailIndex?: number } = {}) {
  const width = options.width ?? 1440;
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 1024, acceptDownloads: true });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "reports-refresh");
  const page = await context.newPage();
  const state: MockState = { meatFailures: options.meatFailures ?? 0, mpaCount: 8, meatRequests: [], assessments: [...ASSESSMENTS], holdFirstMeat: options.holdFirstMeat ?? false,
    spatialRequests: [], spatialFailIndex: options.spatialFailIndex ?? -1, extraComponentForReefThree: false };
  await page.route((url) => url.hostname !== "127.0.0.1", (route) => route.abort());
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const list = (results: unknown[], extra: Record<string, unknown> = {}) => ({ count: results.length, next: null, previous: null, results, ...extra });
    let status = 200;
    let body: unknown = list([]);
    if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh: "reports-refresh" };
    else if (p.endsWith("/auth/me/")) body = { id: "admin-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/mpas/") body = list(Array.from({ length: state.mpaCount }, (_, index) => mpa(index)));
    else if (p === "/api/v1/meat-assessments/") {
      state.meatRequests.push(url.search);
      // As the backend: the lifecycle filter is applied server-side (the other filters are left to the client's own checks).
      const lifecycle = url.searchParams.get("lifecycle");
      const snapshot = state.assessments.filter((row) => !lifecycle || (row as { lifecycle_status: string }).lifecycle_status === lifecycle);
      if (state.holdFirstMeat && state.meatRequests.length === 1) {
        // the first load is held (and answered with the data of that moment) until the test releases it
        await new Promise<void>((release) => { state.releaseFirstMeat = release; });
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ count: snapshot.length, next: null, previous: null, results: snapshot }) }).catch(() => undefined);
        return;
      }
      if (state.meatFailures > 0) {
        state.meatFailures -= 1;
        status = 503;
        body = { detail: "Service unavailable" };
      } else {
        // two pages, as the backend paginates; the client asks for page_size 100 and must read both
        const pageNumber = Number(url.searchParams.get("page") ?? "1");
        const pageRows = pageNumber === 1 ? snapshot.slice(0, 3) : snapshot.slice(3);
        body = { count: snapshot.length, next: pageNumber === 1 ? `${url.origin}${p}?page=2&page_size=100` : null, previous: null, results: pageRows };
      }
    } else if (p === "/api/v1/ordinances/") {
      const forMpa = url.searchParams.get("mpa_id");
      const index = forMpa ? mpaIds.indexOf(forMpa) : -1;
      body = list(index >= 0 ? [ordinance(index)] : mpaIds.map((_, i) => ordinance(i)));
    } else if (/^\/api\/v1\/ordinances\/[^/]+\/$/.test(p)) {
      const index = Array.from({ length: 8 }, (_, i) => ordinanceId(i)).indexOf(p.split("/")[4]);
      body = {
        ...ordinance(index), summary: null, source_reference: null, retired_at: null, retirement_reason: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
        date_roles: [], linked_mpas: [{ mpa: { mpa_id: mpaIds[index], name: NAMES[index], status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true }],
        relationship_summary: { incoming: 0, outgoing: 0 }, legal_resolution: { [mpaIds[index]]: resolution(index) },
      };
    } else if (/^\/api\/v1\/mpas\/[^/]+\/components\/$/.test(p)) {
      state.spatialRequests.push(p);
      const index = mpaIds.indexOf(p.split("/")[4]);
      if (index === state.spatialFailIndex) { status = 503; body = { detail: "Service unavailable" }; }
      else body = list(index === 2 && state.extraComponentForReefThree ? [componentDto(2, "new", "Reef Three Park Area", { establishing_ordinance: ordinanceRef(2) })] : componentsFor(index));
    } else if (/^\/api\/v1\/components\/[^/]+\/current-boundary\/$/.test(p)) {
      state.spatialRequests.push(p);
      const boundary = boundaryFor(p.split("/")[4]);
      if (boundary) body = boundary; else { status = 404; body = { detail: "No current boundary." }; }
    } else if (/^\/api\/v1\/components\/[^/]+\/boundaries\/$/.test(p)) {
      state.spatialRequests.push(p);
      body = list([]);
    } else if (p.includes("system-settings")) body = {};
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/reports`);
  await page.getByRole("heading", { name: "Analytics & Reports", level: 1 }).waitFor();
  await page.getByRole("heading", { name: "MPA monitoring" }).waitFor();
  return { page, context, state };
}

const rows = (page: Page) => page.getByTestId("monitoring-row");
const rowFor = (page: Page, name: string) => rows(page).filter({ hasText: name });
const effectivenessOf = async (page: Page, name: string) => (await rowFor(page, name).getByTestId("effectiveness-cell").innerText()).replace(/\s+/g, " ").trim();
const statValue = (page: Page, label: string) => page.getByRole("group", { name: "Report figures" }).or(page.locator("[aria-label='Report figures']")).first().locator("div", { hasText: label }).first().innerText();
async function visibleRowCount(page: Page) {
  return rows(page).evaluateAll((elements) => elements.filter((element) => getComputedStyle(element).display !== "none").length);
}
/** The paged region animates between pages (the leaving page is briefly on screen too); wait for the settled count. */
async function settledRowCount(page: Page, expected: number) {
  await page.waitForFunction((count) => [...document.querySelectorAll('[data-testid="monitoring-row"]')].filter((element) => getComputedStyle(element).display !== "none").length === count, expected, { timeout: 10_000 }).catch(() => undefined);
  return visibleRowCount(page);
}
async function waitForResults(page: Page) {
  await page.waitForFunction(() => document.querySelector('[data-testid="effectiveness-section"]')?.textContent?.includes("Management level achieved") ?? false, null, { timeout: 30_000 });
  await page.waitForFunction(() => !document.body.innerText.includes("Backend legal data loading"), null, { timeout: 30_000 });
  await waitForSpatial(page);
}
/** The spatial components and boundaries of the MPAs in scope have loaded (or failed). */
async function waitForSpatial(page: Page) {
  await page.waitForFunction(() => !document.querySelector('[data-testid="spatial-loading"]'), null, { timeout: 30_000 });
}
const cellText = async (page: Page, name: string, column: number) => (await rowFor(page, name).locator("td").nth(column).innerText()).replace(/\s+/g, " ").trim();
async function selectOption(page: Page, label: string, option: string) {
  await page.getByRole("combobox", { name: label }).first().click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
async function saved(download: Download) {
  const path = await download.path();
  assert.ok(path, "the download was saved");
  return readFileSync(path);
}

test("reviewed MEAT results from every page: backend levels and ratings, not calculable kept, drafts excluded, no percentages", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, state } = await open(browser, base);
    await waitForResults(page);
    assert.equal(state.meatRequests.length, 2, "both pages of the assessment list are read");
    assert.match(state.meatRequests[0], /page_size=100/);
    assert.match(state.meatRequests[0], /status=reviewed/);
    assert.match(state.meatRequests[0], /lifecycle=active/);
    assert.doesNotMatch(await page.locator("main").innerText(), /total score 99|2026-03-01/, "an inactive assessment never appears");
    assert.equal(await effectivenessOf(page, NAMES[0]), "Reviewed 2026-01-12 — not calculable: establishment date not recorded");
    assert.equal(await effectivenessOf(page, NAMES[1]), "Sustained Very Good · total score 52 Assessed 2026-02-01", "the latest reviewed (the newer draft is ignored)");
    assert.equal(await effectivenessOf(page, NAMES[2]), "Strengthened Good · total score 35 Assessed 2025-08-20");
    assert.equal(await effectivenessOf(page, NAMES[3]), "No reviewed assessment in all assessment years");
    const section = page.getByTestId("effectiveness-section");
    const sectionText = await section.innerText();
    assert.match(sectionText, /3\s*MPAs with a reviewed assessment \(4 reviewed assessments in all assessment years\)/);
    assert.match(sectionText, /Sustained\s*1/);
    assert.match(sectionText, /Strengthened\s*1/);
    assert.match(sectionText, /Institutionalized\s*0/, "the draft's level is not counted");
    assert.match(sectionText, /Not calculable\s*1/);
    assert.doesNotMatch(sectionText, /%/, "no percentages");
    assert.doesNotMatch(sectionText, /average across|average score|\d+(\.\d+)? average/i, "no averages are presented");
    assert.match(await page.locator("[aria-label='Report figures']").innerText(), /Reviewed assessments\s*4/);

    // the evaluation-year filter, from real assessment dates
    await selectOption(page, "Assessment year (evaluation date)", "2026");
    await page.waitForFunction(() => document.body.innerText.includes("assessment year 2026"));
    assert.equal(await effectivenessOf(page, NAMES[2]), "No reviewed assessment in assessment year 2026");
    assert.equal(await effectivenessOf(page, NAMES[1]), "Sustained Very Good · total score 52 Assessed 2026-02-01");
    assert.match(await page.locator("[aria-label='Report figures']").innerText(), /Reviewed assessments\s*2/);
    await selectOption(page, "Assessment year (evaluation date)", "2025");
    await page.waitForFunction(() => document.body.innerText.includes("assessment year 2025"));
    assert.equal(await effectivenessOf(page, NAMES[1]), "Established Good · total score 30 Assessed 2025-03-10", "the latest reviewed within the selected year");
    assert.equal(await effectivenessOf(page, NAMES[0]), "No reviewed assessment in assessment year 2025");
    await context.close();
  });
});

test("a failed MEAT load reads as unavailable (never as no assessment), blocks MEAT reports, and Retry recovers", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, { meatFailures: 1 });
    await page.getByTestId("meat-error").waitFor();
    assert.equal(await effectivenessOf(page, NAMES[0]), "Unavailable");
    assert.match(await page.locator("[aria-label='Report figures']").innerText(), /Reviewed assessments\s*Unavailable/);
    assert.doesNotMatch(await page.getByTestId("monitoring-table").innerText(), /No reviewed assessment/);
    // a MEAT report is not generated from missing data; unrelated reports still are (spatial and legal data settled first, so the
    // refusal names MEAT, the dataset under test, rather than one still loading)
    await page.waitForFunction(() => !document.body.innerText.includes("Backend legal data loading"), null, { timeout: 30_000 });
    await waitForSpatial(page);
    await page.getByRole("button", { name: "Export MPA monitoring CSV" }).click();
    await page.getByText(/Reviewed MEAT assessments are unavailable\. Refresh to try again/).waitFor();
    await page.getByRole("tab", { name: "Report Builder" }).click();
    await selectOption(page, "Report type", "Management Effectiveness Report");
    await page.getByRole("button", { name: "Generate report" }).click();
    await page.getByText(/Reviewed MEAT assessments are unavailable\. Refresh to try again before generating this report\./).waitFor();
    assert.equal(await page.getByTestId("effectiveness-report-preview").count(), 0, "no zero-assessment report is generated from a failed load");
    assert.equal(await page.getByRole("button", { name: "Download PDF" }).isDisabled(), true);
    await selectOption(page, "Report type", "Ecosystem Inventory Report");
    await page.getByRole("button", { name: "Generate report" }).click();
    await page.getByRole("heading", { name: "Ecosystem Inventory Report" }).waitFor();
    await page.getByRole("tab", { name: "Analytics" }).click();
    await page.getByTestId("meat-error").getByRole("button", { name: "Retry" }).click();
    await waitForResults(page);
    assert.equal(await page.getByTestId("meat-error").count(), 0);
    assert.match(await effectivenessOf(page, NAMES[1]), /^Sustained/);
    await context.close();
  });
});

test("five MPAs per page: range, boundaries, reset on filter change, clamp after a refreshed list shrinks, no extra requests", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, state } = await open(browser, base);
    await waitForResults(page);
    const pagination = page.getByRole("navigation", { name: "Pagination" });
    assert.equal(await visibleRowCount(page), 5);
    assert.match(await pagination.innerText(), /Showing 1–5 of 8/);
    assert.equal(await pagination.getByRole("button", { name: "Previous" }).isDisabled(), true);
    const requestsBefore = state.meatRequests.length;
    await pagination.getByRole("button", { name: "Next" }).click();
    await page.waitForFunction(() => document.body.innerText.includes("Showing 6–8 of 8"));
    assert.equal(await settledRowCount(page, 3), 3);
    assert.equal(await rowFor(page, NAMES[5]).isVisible(), true);
    assert.equal(await pagination.getByRole("button", { name: "Next" }).isDisabled(), true);
    assert.equal(state.meatRequests.length, requestsBefore, "changing pages makes no request");
    // a filter change returns to page 1
    await selectOption(page, "Assessment year (evaluation date)", "2026");
    await page.waitForFunction(() => document.body.innerText.includes("Showing 1–5 of 8"));
    // page 2 again, then a refresh in which the MPA list shrinks to 4: the page clamps and the filter is kept
    await pagination.getByRole("button", { name: "Next" }).click();
    await page.waitForFunction(() => document.body.innerText.includes("Showing 6–8 of 8"));
    state.mpaCount = 4;
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.waitForFunction(() => document.body.innerText.includes("Showing 1–4 of 4"), null, { timeout: 30_000 });
    assert.equal(await settledRowCount(page, 4), 4);
    assert.match(await page.getByRole("combobox", { name: "Assessment year (evaluation date)" }).first().innerText(), /2026/, "the selected year is kept");
    assert.equal(state.meatRequests.length, requestsBefore + 2, "the refresh reloads every MEAT page once");
    await context.close();
  });
});

test("compact legal basis with one ordinance prefix; the Details dialog shows everything, by keyboard, without raw ids", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base);
    await waitForResults(page);
    const legal = await rowFor(page, NAMES[0]).getByTestId("legal-cell").innerText();
    assert.match(legal, /^Current\s+Ordinance No\. 340/);
    assert.doesNotMatch(await page.locator("body").textContent() ?? "", /Ordinance No\. Ordinance No\./, "the prefix is never doubled, on screen or in print-only text");
    assert.match(await rowFor(page, NAMES[1]).getByTestId("legal-cell").innerText(), /Ordinance No\. 13/, "an unprefixed number gets the prefix once");
    const rowHeights = await rows(page).evaluateAll((elements) => elements.filter((element) => getComputedStyle(element).display !== "none").map((element) => element.getBoundingClientRect().height));
    assert.ok(Math.max(...rowHeights) < 140, `rows stay compact even with a long title (max ${Math.max(...rowHeights)}px)`);

    const details = rowFor(page, NAMES[0]).getByRole("button", { name: `Details: ${NAMES[0]}` });
    await details.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: NAMES[0] });
    await dialog.waitFor();
    const text = await dialog.innerText();
    assert.match(text, new RegExp(LONG_TITLE.slice(0, 60)), "the complete legal title");
    assert.match(text, /Legal history[\s\S]*Ordinance No\. 340 — An Ordinance Declaring[\s\S]*recorded status: active; lifecycle: active/);
    assert.match(text, /Spatial structure and provenance/);
    assert.match(text, /not calculable: establishment date not recorded/);
    assert.doesNotMatch(text, UUID, "no raw identifier is shown");
    assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], "details dialog: axe");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction((label) => document.activeElement?.getAttribute("aria-label") === label, `Details: ${NAMES[0]}`, { timeout: 5_000 });
    await context.close();
  });
});

test("CSV and PDF include every MPA and real MEAT results; the restored effectiveness report keeps every reviewed record", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base);
    await waitForResults(page);
    // the Analytics tab's MPA monitoring CSV: all 8 MPAs, although the table shows 5
    let download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export MPA monitoring CSV" }).click();
    let file = (await download);
    assert.equal(file.suggestedFilename(), "mpa-monitoring.csv");
    let csv = (await saved(file)).toString("utf8");
    const lines = csv.trim().split("\n");
    assert.equal(lines.length, 9, "header + 8 MPAs");
    for (const name of NAMES) assert.match(csv, new RegExp(name));
    assert.match(lines[0], /Latest reviewed MEAT result \(all assessment years\)/);
    assert.match(csv, /Sustained · Very Good · total score 52 · reviewed assessment of 2026-02-01/);
    assert.match(csv, /not calculable: establishment date not recorded/);
    assert.doesNotMatch(csv, /%|Ordinance No\. Ordinance No\./);
    assert.doesNotMatch(csv, UUID);

    // the restored Management Effectiveness Report: every reviewed record, two for the same MPA, no draft
    await page.getByRole("tab", { name: "Report Builder" }).click();
    await selectOption(page, "Report type", "Management Effectiveness Report");
    await page.getByRole("button", { name: "Generate report" }).click();
    const preview = page.getByTestId("effectiveness-report-preview");
    await preview.waitFor();
    assert.equal(await preview.locator("tbody tr").count(), 4);
    assert.match(await preview.innerText(), /Reef Two Reserve\s+2025-03-10[\s\S]*Reef Two Reserve\s+2026-02-01|Reef Two Reserve\s+2026-02-01[\s\S]*Reef Two Reserve\s+2025-03-10/);
    download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export report CSV" }).click();
    file = await download;
    assert.equal(file.suggestedFilename(), "effectiveness-report.csv");
    csv = (await saved(file)).toString("utf8");
    assert.equal(csv.trim().split("\n").length, 5, "header + 4 reviewed assessments");
    assert.match(csv, /"Reef Two Reserve","2025-03-10"[\s\S]*"Established","Good","30"/);
    assert.doesNotMatch(csv, /Institutionalized|2026-05-01/, "the draft is excluded");
    download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download PDF" }).click();
    file = await download;
    // the PDF text is read through the embedded font's ToUnicode map (REPORT-03B); wrapped lines are joined with spaces
    let pdf = extractPdfText(await saved(file)).replace(/\s+/g, " ");
    assert.match(file.suggestedFilename(), /^PPC_MPA_Management_Effectiveness_Report_/);
    assert.match(pdf, /Reviewed assessment register/);
    assert.match(pdf, /Chicken/);
    assert.doesNotMatch(pdf, /\d%\)/);

    // comprehensive PDF: every MPA in scope
    await selectOption(page, "Report type", "Comprehensive MPA Report");
    await page.getByRole("button", { name: "Generate report" }).click();
    await page.getByRole("heading", { name: "Comprehensive MPA Report" }).waitFor();
    download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download PDF" }).click();
    pdf = extractPdfText(await saved(await download)).replace(/\s+/g, " ");
    for (const name of NAMES) assert.ok(pdf.includes(name), `${name} is in the PDF`);
    assert.doesNotMatch(pdf, /Ordinance No\. Ordinance No\./);
    await context.close();
  });
});

test("print shows every MPA as a concise monitoring summary (legal reference by number, linked record count) and hides the screen-only controls", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base);
    await waitForResults(page);
    await page.emulateMedia({ media: "print" });
    assert.equal(await visibleRowCount(page), 8, "every MPA prints, not only the page on screen");
    for (const name of NAMES) assert.equal(await rowFor(page, name).isVisible(), true, `${name} prints`);
    assert.equal(await page.getByRole("navigation", { name: "Pagination" }).isVisible(), false);
    assert.equal(await page.getByRole("button", { name: `Details: ${NAMES[0]}` }).isVisible(), false);
    // REPORT-04C: the printed Analytics table is a monitoring summary; full titles and the legal history stay in Details and the PDFs
    const printed = await rowFor(page, NAMES[0]).getByTestId("legal-cell").innerText();
    assert.match(printed, /^Current\s+Ordinance No\. 340\s+Linked legal records: 1$/, "standing, the governing ordinance by number, and the linked record count");
    assert.doesNotMatch(printed, new RegExp(LONG_TITLE.slice(-40)), "the full title is not repeated in the printed summary");
    assert.doesNotMatch(printed, /Legal history:/);
    assert.equal(await page.getByTestId("print-monitoring-note").isVisible(), true, "the note says where the details are");
    const pdf = await page.pdf({ format: "A4", printBackground: true });
    assert.ok(pdf.byteLength > 10_000, "a print PDF is produced");
    await page.emulateMedia({ media: "screen" });
    assert.equal(await visibleRowCount(page), 5);
    await context.close();
  });
});

test("phone and desktop, Dark and Light: no page overflow, sections full width, axe clean", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, theme] of [[1440, "dark"], [1440, "light"], [390, "dark"], [390, "light"]] as const) {
      const { page, context } = await open(browser, base, { width, theme });
      await waitForResults(page);
      const label = `${width}px ${theme}`;
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `${label}: no page overflow`);
      const [effectiveness, monitoring] = await Promise.all([
        page.getByTestId("effectiveness-section").boundingBox(),
        page.getByRole("heading", { name: "MPA monitoring" }).locator("xpath=ancestor::*[@data-slot='card'][1]").boundingBox(),
      ]);
      assert.ok(effectiveness && monitoring && Math.abs(effectiveness.width - monitoring.width) < 2, `${label}: both sections take the full width`);
      assert.ok(monitoring && effectiveness && monitoring.y > effectiveness.y + effectiveness.height - 1, `${label}: monitoring sits below effectiveness`);
      assert.deepEqual((await scanAccessibility(page, { include: "main" })).map((finding) => `${finding.id}: ${finding.help}`), [], `${label}: axe`);
      await context.close();
    }
  });
});

test("a slower, older MEAT response never replaces the newer one", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, state } = await open(browser, base, { holdFirstMeat: true });
    await page.waitForFunction(() => document.body.innerText.includes("MPA monitoring"));
    while (!state.releaseFirstMeat) await page.waitForTimeout(50);
    // newer data on the server, then a Refresh while the first load is still pending
    state.assessments = [...ASSESSMENTS, assessment("r-m4-2026", 3, "2026-03-03", "reviewed", meatResult("Established", "Fair", 22))];
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.waitForFunction(() => document.body.innerText.includes("5 reviewed assessments in all assessment years"), null, { timeout: 30_000 });
    // the held (older) response arrives late: it is discarded (its request was cancelled)
    state.releaseFirstMeat?.();
    await page.waitForTimeout(1_000);
    assert.match(await page.getByTestId("effectiveness-section").innerText(), /5 reviewed assessments in all assessment years/);
    assert.match(await effectivenessOf(page, NAMES[3]), /^Established Fair · total score 22/);
    await context.close();
  });
});

test("a refresh marks a generated preview as outdated and withholds its PDF until it is generated again", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, state } = await open(browser, base);
    await waitForResults(page);
    await page.getByRole("tab", { name: "Report Builder" }).click();
    await selectOption(page, "Report type", "Management Effectiveness Report");
    await page.getByRole("button", { name: "Generate report" }).first().click();
    const preview = page.getByTestId("effectiveness-report-preview");
    await preview.waitFor();
    assert.equal(await preview.locator("tbody tr").count(), 4);
    // the server's data changes; a refresh brings it in
    state.assessments = [...ASSESSMENTS, assessment("r-m4-2026", 3, "2026-03-03", "reviewed", meatResult("Established", "Fair", 22))];
    await page.getByRole("button", { name: "Refresh" }).click();
    const outdated = page.getByTestId("preview-outdated");
    await outdated.waitFor({ timeout: 30_000 });
    assert.match(await outdated.innerText(), /The report data has been refreshed\. Generate the report again to view the latest information\./);
    assert.equal(await preview.count(), 0, "the earlier preview is not shown as current");
    assert.equal(await page.getByRole("button", { name: "Download PDF" }).isDisabled(), true, "its PDF is withheld");
    assert.match(await page.getByRole("combobox", { name: "Report type" }).innerText(), /Management Effectiveness Report/, "the report type is kept");
    await outdated.getByRole("button", { name: "Generate report" }).click();
    await preview.waitFor();
    assert.equal(await preview.locator("tbody tr").count(), 5, "the new preview shows the refreshed data");
    assert.equal(await page.getByTestId("preview-outdated").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Download PDF" }).isEnabled(), true);
    await context.close();
  });
});

test("spatial data from the shared spatial context: calculated areas, actual component counts and recorded provenance", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, state } = await open(browser, base);
    await waitForResults(page);
    // Chicken Island: a measured area from its current boundaries, its declared area unchanged, the real hierarchy
    assert.match(await cellText(page, NAMES[0], 2), /^Calculated 1,000\.123 ha Declared 10\.250 ha$/, "the server's calculated extent");
    assert.equal(await cellText(page, NAMES[0], 3), "2 active (1 top-level, 1 nested)");
    // an MPA whose components were retrieved and are none; an MPA whose component has no current boundary
    assert.equal(await cellText(page, NAMES[2], 3), "No active components recorded");
    assert.match(await cellText(page, NAMES[2], 2), /^Calculated Not available \(no active components\) Declared 10\.250 ha$/);
    assert.equal(await cellText(page, NAMES[3], 3), "1 active (1 top-level, 0 nested)");
    assert.match(await cellText(page, NAMES[3], 2), /^Calculated Not available Declared/);
    // header total from every MPA in scope (6 measured), not the visible page
    const figures = await page.locator("[aria-label='Report figures']").innerText();
    assert.match(figures, /Calculated area\s*6,023\.741 ha\s*\(partial: 6 of 8 MPAs\)/, "the sum of the six known server extents, labelled partial");
    assert.match(figures, /Not included: 1 MPA with no active components, 1 MPA without a complete set of current boundaries\./);
    assert.match(figures, /Known for 6 of 8 MPAs/);

    // Details: each component, its hierarchy and its recorded sources, kept apart from the legal basis
    await rowFor(page, NAMES[0]).getByRole("button", { name: `Details: ${NAMES[0]}` }).click();
    const dialog = page.getByRole("dialog", { name: NAMES[0] });
    await dialog.waitFor();
    const components = await dialog.getByRole("list", { name: "Spatial components" }).innerText();
    assert.match(components, /Chicken Island Core Zone \(top-level\)\s*Established by: Ordinance No\. 340 — An Ordinance Declaring/);
    assert.match(components, /Current boundary source: Ordinance No\. 340 — /);
    assert.match(components, /Chicken Reef Nested Zone \(nested in Chicken Island Core Zone\)\s*Established by: no establishing source recorded\s*Current boundary source: no source recorded/);
    assert.doesNotMatch(await dialog.innerText(), /Ordinance No\. Ordinance No\.|not loaded on this page/);
    assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], "details dialog: axe");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });

    // spatial records load once: changing the page or the assessment year makes no spatial request
    const requests = state.spatialRequests.length;
    assert.equal(state.spatialRequests.filter((path) => path.endsWith("/components/")).length, 8, "one component request per MPA");
    await page.getByRole("navigation", { name: "Pagination" }).getByRole("button", { name: "Next" }).click();
    await page.waitForFunction(() => document.body.innerText.includes("Showing 6–8 of 8"));
    assert.match(await cellText(page, NAMES[5], 3), /^1 active/, "records beyond the first page have their spatial data");
    await selectOption(page, "Assessment year (evaluation date)", "2026");
    await page.waitForFunction(() => document.body.innerText.includes("assessment year 2026"));
    assert.equal(state.spatialRequests.length, requests, "no spatial request for a page or a year change");

    // CSV and PDF: every MPA's spatial values and provenance, including MPAs not on the visible page
    let download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export MPA monitoring CSV" }).click();
    const csv = (await saved(await download)).toString("utf8");
    const isleSix = csv.split("\n").find((line) => line.startsWith('"Isle Six Reserve"')) ?? "";
    assert.match(isleSix, /"1005\.123456","10\.25","1 active \(1 top-level, 0 nested\)"/, "the server's calculated extent (full precision) and the actual count");
    assert.match(csv, /"Bay Four Sanctuary",[^\n]*"Not available"/, "an incomplete server extent is never replaced by an estimate");
    assert.match(isleSix, /Isle Six Reserve Area \(top-level\): established by Ordinance No\. 17 — Ordinance for Isle Six Reserve; current boundary source: Ordinance No\. 17/);
    assert.match(csv, /"Reef Three Park",[^\n]*"Not available \(no active components\)"[^\n]*"No active components recorded"/);
    // No official whole-MPA declaration: "Not recorded", never the component's 4.0000 presented as the MPA's declared area.
    const shoalEight = csv.split("\n").find((line) => line.startsWith('"Shoal Eight Sanctuary"')) ?? "";
    assert.match(shoalEight, /"1007\.123456","Not recorded","1 active \(1 top-level, 0 nested\)"/);
    assert.doesNotMatch(shoalEight, /"4(\.0+)?"/);
    assert.doesNotMatch(csv, /Ordinance No\. Ordinance No\./);
    await page.getByRole("tab", { name: "Report Builder" }).click();
    await page.getByRole("button", { name: "Generate report" }).click();
    await page.getByRole("heading", { name: "Comprehensive MPA Report" }).waitFor();
    download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download PDF" }).click();
    const pdf = extractPdfText(await saved(await download)).replace(/\s+/g, " ");
    assert.match(pdf, /Spatial components and sources/);
    assert.match(pdf, /Isle Six Reserve/, "a page-2 MPA's components are in the PDF");
    assert.match(pdf, /1,005\.123 ha/, "the PDF shows the server's calculated extent");
    assert.match(pdf, /Shoal Eight Sanctuary Barangay 8 [^|]{0,60}?1,007\.123 ha Not recorded /, "the PDF declared cell for Shoal Eight is Not recorded");
    assert.doesNotMatch(pdf, /(^|[\s(])4\.000 ha/, "no component sum presented as a declared MPA area");
    assert.match(pdf, /Chicken Reef Nested/);
    assert.match(pdf, /no establishing source/);
    await page.getByRole("tab", { name: "Analytics" }).click();

    // print (REPORT-04C): component counts for every MPA, including those beyond the visible page; provenance stays in Details and the PDFs
    await page.emulateMedia({ media: "print" });
    const printed = await rowFor(page, NAMES[5]).innerText();
    assert.match(printed, /1 active\s+1 top-level\s+0 nested/);
    assert.doesNotMatch(printed, /established by/, "no component provenance in the printed summary");
    assert.match(printed, /Calculated\s*1,005\.123 ha/, "print shows the server's calculated extent");
    assert.match(await rowFor(page, NAMES[0]).getByTestId("print-components").innerText(), /^2 active\s+1 top-level\s+1 nested$/);
    await page.emulateMedia({ media: "screen" });

    // a refresh reloads the spatial records (Reef Three Park now has a component)
    state.extraComponentForReefThree = true;
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.waitForFunction((name) => [...document.querySelectorAll('[data-testid="monitoring-row"]')].some((row) => row.textContent?.includes(name) && row.textContent.includes("1 active (1 top-level, 0 nested)")), NAMES[2], { timeout: 30_000 });
    await context.close();
  });
});

test("a failed spatial load reads as unavailable (never as no components), keeps MEAT working, and Retry recovers", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, state } = await open(browser, base, { spatialFailIndex: 1 });
    await page.getByTestId("spatial-error").waitFor({ timeout: 30_000 });
    await waitForResults(page);
    assert.equal(await cellText(page, NAMES[1], 3), "Unavailable");
    assert.match(await cellText(page, NAMES[1], 2), /^Calculated Unavailable/);
    assert.doesNotMatch(await cellText(page, NAMES[1], 3), /No active components|1 active/);
    assert.match(await effectivenessOf(page, NAMES[1]), /^Sustained/, "MEAT is unaffected");
    assert.match(await page.getByTestId("spatial-error").innerText(), /Spatial data is unavailable for Reef Two Reserve/);
    // REPORT-02: a technical spatial failure blocks the exports whose content is spatial (the monitoring CSV, the management and
    // comprehensive reports) and gives no area total; the per-MPA cells read as unavailable (never as zero components)
    assert.match(await page.locator("[aria-label='Report figures']").innerText(), /Calculated area\s*Unavailable/);
    await page.getByRole("button", { name: "Export MPA monitoring CSV" }).click();
    await page.getByTestId("report-error").getByText(/Spatial data could not be loaded for Reef Two Reserve/).waitFor();
    state.spatialFailIndex = -1;
    await page.getByTestId("spatial-error").getByRole("button", { name: "Retry" }).click();
    await page.getByTestId("spatial-error").waitFor({ state: "detached", timeout: 30_000 });
    assert.equal(await cellText(page, NAMES[1], 3), "1 active (1 top-level, 0 nested)");
    // after the retry the export is allowed again
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export MPA monitoring CSV" }).click();
    const csv = (await saved(await download)).toString("utf8");
    assert.match(csv, /"Reef Two Reserve",[^\n]*"1 active \(1 top-level, 0 nested\)"/);
    await context.close();
  });
});
