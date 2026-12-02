import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { scanAccessibility } from "../test-utils/axe.ts";

/**
 * The authenticated map's selected-MPA summary shows the backend's latest reviewed MEAT result (the public latest-reviewed
 * projection, the same for Staff and Admin): level, rating, total score and date; a reviewed assessment without a result stays
 * "not calculable"; absence, loading and failure read differently. One request serves every selected MPA.
 */

const ids = ["00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000a2", "00000000-0000-4000-8000-0000000000a3"];
const NAMES = ["Chicken Island Marine Sanctuary", "Reef Two Reserve", "Bay Three Park"];
const mpa = (index: number) => ({
  id: ids[index], name: NAMES[index], short_name: null, municipality: "Puerto Princesa City", province: "Palawan", mpa_type: "marine sanctuary", sitio: null,
  barangay: `Barangay ${index + 1}`, declared_area_ha: "10.2500", status: "active", date_established: index === 0 ? null : "2004-06-15", archived: false, archived_at: null,
  component_count: 0, location_description: null, public_description: null, public_history: null, archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null,
});
const PUBLIC_MEAT = [
  { mpa_id: ids[0], assessment_date: "2026-01-12", result: null },
  { mpa_id: ids[1], assessment_date: "2026-02-01", result: { management_level_achieved: "Sustained", overall_rating: "Very Good", total_cumulative_score: 52, management_focus_scores: {} } },
];

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn(browser, `http://127.0.0.1:${address.port}`); } finally { await browser.close(); await vite.close(); }
}

async function open(browser: Browser, base: string, role: "Staff" | "Admin", options: { meatFails?: boolean; theme?: "dark" | "light"; datesWithheld?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript((theme) => { try { localStorage.setItem("mpa-theme", theme); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "map-meat-refresh");
  const page = await context.newPage();
  const state = { meatRequests: 0, authenticatedMeatRequests: 0 };
  await page.route((url) => url.hostname !== "127.0.0.1", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let body: unknown = list([]);
    if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh: "map-meat-refresh" };
    else if (p.endsWith("/auth/me/")) body = { id: "user-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/mpas/") body = list(ids.map((_, index) => mpa(index)));
    else if (/^\/api\/v1\/mpas\/[^/]+\/$/.test(p)) body = mpa(ids.indexOf(p.split("/")[4]));
    else if (p === "/api/v1/public/meat-effectiveness/") {
      state.meatRequests += 1;
      if (options.meatFails) { status = 503; body = { detail: "Service unavailable" }; } else body = options.datesWithheld ? PUBLIC_MEAT.map((row) => ({ ...row, assessment_date: null })) : PUBLIC_MEAT;
    } else if (p.startsWith("/api/v1/meat-assessments/")) state.authenticatedMeatRequests += 1;
    else if (/\/(current-boundary|boundaries)\/$/.test(p)) { status = 404; body = { detail: "Not found." }; }
    else if (p.includes("system-settings")) body = {};
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/map`);
  await page.locator("main").waitFor();
  await page.getByRole("button", { name: new RegExp(NAMES[1]) }).first().waitFor({ timeout: 30_000 });
  return { page, context, state };
}

const summary = (page: Page) => page.getByTestId("map-effectiveness-summary");
async function select(page: Page, name: string) {
  await page.getByRole("button", { name: new RegExp(name) }).first().click();
  await page.waitForFunction((expected) => Boolean(document.querySelector('[data-testid="map-effectiveness-summary"]')) && document.body.innerText.includes(expected), name, { timeout: 30_000 });
}
const summaryText = async (page: Page) => {
  await page.waitForFunction(() => !document.querySelector('[data-testid="map-effectiveness-summary"] [role="status"]'), null, { timeout: 30_000 });
  return (await summary(page).innerText()).replace(/\s+/g, " ").trim();
};

test("Staff: the backend's latest reviewed result, not calculable kept, absence stated; one request for every selected MPA", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, state } = await open(browser, base, "Staff");
    await select(page, NAMES[1]);
    assert.match(await summaryText(page), /Sustained · Very Good Total score 52 · reviewed assessment of 2026-02-01/);
    assert.doesNotMatch(await summaryText(page), /%/);
    await select(page, NAMES[0]);
    assert.match(await summaryText(page), /Reviewed 2026-01-12 — not calculable: establishment date not recorded/);
    await select(page, NAMES[2]);
    assert.match(await summaryText(page), /No published reviewed assessment\. The map shows reviewed results only for publicly listed MPAs\./);
    assert.equal(state.meatRequests, 1, "one request serves every selected MPA");
    assert.equal(state.authenticatedMeatRequests, 0, "Staff use the public reviewed projection, not the own-submissions list");
    assert.deepEqual(await scanAccessibility(page, { include: '[data-testid="map-effectiveness-summary"]' }), [], "dark theme: no axe findings in the summary");
    await context.close();
  });
});

test("Admin, light theme: a failed load reads as unavailable, never as no assessment", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, "Admin", { meatFails: true, theme: "light" });
    await select(page, NAMES[1]);
    await page.waitForFunction(() => document.querySelector('[data-testid="map-effectiveness-summary"]')?.textContent?.includes("Unavailable") ?? false, null, { timeout: 30_000 });
    assert.doesNotMatch(await summary(page).innerText(), /No published reviewed assessment/);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
    assert.deepEqual(await scanAccessibility(page, { include: '[data-testid="map-effectiveness-summary"]' }), [], "light theme: no axe findings in the summary");
    await context.close();
  });
});

test("withheld public assessment dates (showAssessmentDates off): the result shows without a date or placeholder", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, "Staff", { datesWithheld: true });
    await select(page, NAMES[1]);
    const calculable = await summaryText(page);
    assert.match(calculable, /Sustained · Very Good Total score 52 \(MEAT 2011, backend result\)/);
    await select(page, NAMES[0]);
    const notCalculable = await summaryText(page);
    assert.match(notCalculable, /Reviewed — not calculable: establishment date not recorded/);
    for (const text of [calculable, notCalculable]) assert.doesNotMatch(text, /reviewed assessment of|null|undefined|Invalid Date/);
    await context.close();
  });
});
