import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";

import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Directional paginated lists on the real screens (mocked API with response timing under test control).
 *  - Users: a READ-MOSTLY list (short cache, neighbour prefetch).
 *  - Notifications: a CONSERVATIVE list (no cache reuse, no prefetch, keep-previous only).
 *  - Field Incidents: the pager must stay mounted while a page loads.
 * Direction, keep-previous rows, no scroll jump, cached reuse, invalidation, latest-request-wins, aborts, reduced motion, accessibility.
 */

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

async function withBrowser(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    await fn({ browser, base });
  } finally {
    await browser?.close();
    await vite.close();
  }
}

const TOTAL = 60;
const SIZE = 25;
const pad = (n: number) => String(n).padStart(2, "0");
const user = (n: number) => ({ userId: `user-${pad(n)}`, email: `user${pad(n)}@example.test`, displayName: `User ${pad(n)}`, emailVerified: true, emailVerifiedAt: "2026-10-01T00:00:00Z", role: n % 5 === 0 ? "admin" : "staff", status: "active", lastLoginAt: null, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z" });
const notification = (n: number) => ({ id: `n-${pad(n)}`, userId: "user-1", type: "approval_submitted", title: `Notification ${pad(n)}`, message: "A Staff member submitted a request for review.", rejectionReason: null, read: true, createdAt: "2026-11-09T01:00:00Z", readAt: null, requestId: null, mpaId: null, mpaName: null, ordinanceId: null, ordinanceNumber: null, spatialComponentId: null, boundaryVersionId: null, entityId: `ap-${n}` });
const incident = (n: number) => ({
  incident_id: `inc-${pad(n)}`, mpa_id: null, mpa_name: "Reef MPA", reported_by_id: "u-2", reported_by_name: "Field Staff", violation_type: `Incident ${pad(n)}`, severity: "High", priority: "HIGH", status: "Open", review_status: "approved",
  reviewed_by_id: null, reviewed_by_name: null, reviewed_at: null, review_feedback: null, suspects: null, evidence_description: null, location_description: null, raw_location_text: null, latitude: null, longitude: null, notes: null,
  occurred_at: "2026-11-01T00:00:00Z", report_source: null, source_description: null, location_certainty: null, incident_narrative: null, immediate_action: null, immediate_response_required: false,
  reported_at: "2026-11-02T00:00:00Z", created_at: "2026-11-02T00:00:00Z", updated_at: "2026-11-02T00:00:00Z", analysis: null,
});

interface Logged { method: string; path: string; page: number; search: string; at: number }

/** A mocked API. `hold(path, page)` makes responses for that page wait until `release(path, page)`. */
async function openScreen(browser: Browser, base: string, path: string, options: { reducedMotion?: boolean; width?: number; height?: number; holdFromStart?: Array<[string, number]> } = {}) {
  const context: BrowserContext = await browser.newContext({ viewport: { width: options.width ?? 1366, height: options.height ?? 768 }, reducedMotion: options.reducedMotion ? "reduce" : "no-preference" });
  await seedAuthenticatedSession(context, "pagination-refresh");
  const page = await context.newPage();
  const log: Logged[] = [];
  const failed: string[] = [];
  const held = new Map<string, { promise: Promise<void>; release: () => void }>();
  const key = (p: string, n: number) => `${p}:${n}`;
  const hold = (p: string, n: number) => { let release: () => void = () => undefined; const promise = new Promise<void>((r) => { release = r; }); held.set(key(p, n), { promise, release }); };
  const release = (p: string, n: number) => held.get(key(p, n))?.release();
  page.on("requestfailed", (request) => failed.push(new URL(request.url()).pathname + new URL(request.url()).search));
  const slice = (items: unknown[], n: number) => ({ count: items.length, next: n * SIZE < items.length ? "next" : null, previous: n > 1 ? "previous" : null, results: items.slice((n - 1) * SIZE, n * SIZE) });
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const n = Number(url.searchParams.get("page") ?? "1");
    const entry: Logged = { method: route.request().method(), path: url.pathname, page: n, search: url.searchParams.get("search") ?? "", at: Date.now() };
    log.push(entry);
    let status = 200;
    let body: unknown = { detail: "Not found." };
    const name = url.pathname.replace("/api/v1", "");
    const gate = held.get(key(name, n));
    if (gate && entry.method === "GET") await gate.promise;
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "pagination-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/auth/users/") && entry.method === "GET") body = slice(Array.from({ length: TOTAL }, (_, i) => user(i + 1)).filter((u) => !entry.search || u.displayName.toLowerCase().includes(entry.search.toLowerCase())), n);
    else if (url.pathname.match(/\/auth\/users\/[^/]+\/$/) && entry.method === "PATCH") body = { ...user(1), displayName: "User 01 renamed" };
    else if (url.pathname.endsWith("/notifications/")) body = { ...slice(Array.from({ length: TOTAL }, (_, i) => notification(i + 1)), n), unread_count: 0, unreadCount: 0 };
    else if (url.pathname.endsWith("/incidents/")) body = slice(Array.from({ length: TOTAL }, (_, i) => incident(i + 1)), n);
    else if (url.pathname.endsWith("/approvals/") || url.pathname.endsWith("/mpas/")) body = { count: 0, next: null, previous: null, results: [] };
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  for (const [name, n] of options.holdFromStart ?? []) hold(name, n);
  await page.goto(`${base}${path}`);
  await page.locator("main").waitFor();
  return { page, context, log, failed, hold, release };
}

interface Snap { phases: string[]; directions: Array<string | null>; inert: boolean[]; ariaHidden: Array<string | null>; exitX: string; enterX: string; skeletonRows: number; navIsOriginal: boolean; texts: string[]; docOverflowX: number; mainOverflowX: number; mainScrollTop: number }
/** Records the paged region + pager on every DOM change (synchronously, so a 160-240ms slide cannot race the test). */
const record = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __snaps: unknown[]; __mo?: MutationObserver };
  w.__snaps = [];
  w.__mo?.disconnect();
  (document.querySelector('nav[aria-label="Pagination"]') as HTMLElement | null)?.setAttribute("data-original-pager", "");
  const take = () => {
    const stages = [...document.querySelectorAll("[data-page-key]")] as HTMLElement[];
    const main = document.querySelector("#app-main") as HTMLElement | null;
    const nav = document.querySelector('nav[aria-label="Pagination"]');
    w.__snaps.push({
      phases: stages.map((el) => `${el.getAttribute("data-page-key")}|${el.getAttribute("data-stage-phase")}`),
      directions: stages.map((el) => el.getAttribute("data-paged-direction")),
      inert: stages.map((el) => el.hasAttribute("inert")),
      ariaHidden: stages.map((el) => el.getAttribute("aria-hidden")),
      exitX: stages[0] ? getComputedStyle(stages[0]).getPropertyValue("--stage-exit-x").trim() : "",
      enterX: stages[0] ? getComputedStyle(stages[0]).getPropertyValue("--stage-enter-x").trim() : "",
      skeletonRows: document.querySelectorAll('tbody tr[aria-hidden="true"]').length,
      navIsOriginal: !!nav?.hasAttribute("data-original-pager"),
      texts: stages.map((el) => el.innerText.slice(0, 600)),
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      mainOverflowX: main ? main.scrollWidth - main.clientWidth : 0,
      mainScrollTop: main?.scrollTop ?? 0,
    });
  };
  const mo = new MutationObserver(take);
  mo.observe(document.getElementById("root")!, { subtree: true, childList: true, attributes: true });
  w.__mo = mo;
  take();
});
const snaps = (page: Page) => page.evaluate(() => (window as unknown as { __snaps: unknown[] }).__snaps) as Promise<Snap[]>;
const idle = (page: Page) => page.waitForFunction(() => { const stages = document.querySelectorAll("[data-page-key]"); return stages.length >= 1 && [...stages].every((el) => el.getAttribute("data-stage-phase") === "idle"); });
const nav = (page: Page) => page.getByRole("navigation", { name: "Pagination" });
const firstRow = (page: Page) => page.locator("tbody tr:not([aria-hidden=true]) td").first().innerText();

test("Users (read-mostly): Next leaves left and arrives from the right, Previous mirrors it; keeps rows, no skeleton, no scroll jump, pager stays, neighbour prefetched and cached pages reused", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context, log } = await openScreen(browser, base, "/dashboard/user-management");
    await page.getByText("User 01").first().waitFor();
    await idle(page);
    // read-mostly policy: the next page is prefetched without any click
    await page.waitForFunction(() => performance.now() > 0);
    await expect2(() => log.some((entry) => entry.path.endsWith("/auth/users/") && entry.page === 2), "page 2 is prefetched");
    assert.equal(log.filter((entry) => entry.path.endsWith("/auth/users/") && entry.page === 1).length, 1, "page 1 was requested once");
    assert.match(await nav(page).getByRole("status").innerText(), /Showing 1–25 of 60/);
    // scrolled to the bottom so the pager is already in view: Playwright then does not scroll to click it, and any change of position is the app's
    await page.evaluate(() => { const main = document.querySelector("#app-main") as HTMLElement; main.scrollTop = main.scrollHeight; });
    const scrolled = await page.evaluate(() => (document.querySelector("#app-main") as HTMLElement).scrollTop);
    assert.ok(scrolled > 0, "the page is scrolled before paging (so a jump would be visible)");
    const countBefore = log.length;

    await record(page);
    await nav(page).getByRole("button", { name: "Next" }).click();
    await page.getByText("User 26").first().waitFor();
    await idle(page);
    const forward = await snaps(page);
    const sequence = forward.flatMap((snap) => snap.phases).filter((value, index, list) => index === 0 || value !== list[index - 1]);
    assert.deepEqual(sequence.map((value) => value.split("|").pop()), ["idle", "exiting", "entering", "idle"], "the current page leaves, then the next arrives");
    const leaving = forward.find((snap) => snap.phases[0]?.endsWith("exiting"))!;
    const arriving = forward.find((snap) => snap.phases[0]?.endsWith("entering"))!;
    assert.deepEqual([leaving.directions[0], leaving.exitX, arriving.enterX], ["next", "-16px", "24px"], "Next: leaves LEFT, arrives from the RIGHT");
    assert.deepEqual([leaving.inert[0], leaving.ariaHidden[0]], [true, "true"], "the leaving rows are inert and hidden from assistive tech");
    assert.equal(Math.max(...forward.map((snap) => snap.phases.length)), 1, "never two interactive row sets");
    assert.ok(leaving.texts[0].includes("User 01"), "the leaving page still shows page 1's rows");
    assert.equal(Math.max(...forward.map((snap) => snap.skeletonRows)), 0, "no skeleton rows replace the table");
    assert.ok(forward.every((snap) => snap.navIsOriginal), "the pager is the same mounted element throughout");
    assert.ok(forward.every((snap) => snap.docOverflowX <= 0 && snap.mainOverflowX <= 0), "no horizontal overflow at any frame");
    assert.ok(forward.every((snap) => snap.mainScrollTop === scrolled), "the page scroll position never moved");
    assert.equal(log.slice(countBefore).filter((entry) => entry.path.endsWith("/auth/users/") && entry.page === 2).length, 0, "the prefetched page 2 was reused: no second request");
    assert.match(await nav(page).getByRole("status").innerText(), /Showing 26–50 of 60/);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Next", "focus stays on the control that was pressed");
    assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), "H1", "the page-start focus/scroll is not called");

    // Previous: the exact mirror, served from the cache
    const before = log.length;
    await record(page);
    await nav(page).getByRole("button", { name: "Previous" }).click();
    await page.getByText("User 01").first().waitFor();
    await idle(page);
    const back = await snaps(page);
    const backLeaving = back.find((snap) => snap.phases[0]?.endsWith("exiting"))!;
    const backArriving = back.find((snap) => snap.phases[0]?.endsWith("entering"))!;
    assert.deepEqual([backLeaving.directions[0], backLeaving.exitX, backArriving.enterX], ["previous", "16px", "-24px"], "Previous: leaves RIGHT, arrives from the LEFT");
    assert.equal(log.slice(before).filter((entry) => entry.path.endsWith("/auth/users/") && entry.page === 1).length, 0, "page 1 came from the cache");

    // end of the list: the pressed Next becomes unavailable and focus moves logically instead of dropping to <body>
    await nav(page).getByRole("button", { name: "Next" }).click();
    await page.getByText("User 26").first().waitFor();
    await idle(page);
    await nav(page).getByRole("button", { name: "Next" }).click();
    await page.getByText("User 51").first().waitFor();
    await idle(page);
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Pagination");
    assert.equal(await nav(page).getByRole("button", { name: "Next" }).isDisabled(), true);
    assert.match(await nav(page).getByRole("status").innerText(), /Showing 51–60 of 60/);
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), [], "accessibility");
    await context.close();
  });
});

/** Polls a node-side condition (the request log) without racing the page. */
async function expect2(condition: () => boolean, message: string, timeoutMs = 8_000) {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) assert.fail(message);
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
}

test("Users: a filter change and a mutation drop the cache; a new search starts at page 1 without a slide", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context, log } = await openScreen(browser, base, "/dashboard/user-management");
    await page.getByText("User 01").first().waitFor();
    await expect2(() => log.some((entry) => entry.path.endsWith("/auth/users/") && entry.page === 2), "page 2 prefetched");
    await nav(page).getByRole("button", { name: "Next" }).click();
    await page.getByText("User 26").first().waitFor();
    await idle(page);

    // search: a different query -> page 1, a fresh request that carries the search, and no horizontal slide
    await record(page);
    const beforeSearch = log.length;
    await page.getByLabel("Search users").fill("User 3");
    await page.getByText("User 30").first().waitFor();
    await idle(page);
    const searched = log.slice(beforeSearch).filter((entry) => entry.path.endsWith("/auth/users/") && entry.search === "User 3");
    assert.ok(searched.length > 0 && searched.every((entry) => entry.page === 1 || entry.page === 2), "the search is sent to the server, starting at page 1");
    assert.ok(searched.some((entry) => entry.page === 1), "page 1 of the new query was requested (the old query's cache was not reused)");
    // (the direction attribute stays on an idle region after an earlier slide, so only frames that are mid-change count)
    const slid = (await snaps(page)).filter((snap) => snap.phases.some((phase) => !phase.endsWith("|idle"))).flatMap((snap) => snap.directions).filter(Boolean);
    assert.equal(slid.includes("next") || slid.includes("previous"), false, "a filter change swaps the rows without a paper slide");
    await page.getByLabel("Search users").fill("");
    await page.getByText("User 01").first().waitFor();
    await idle(page);

    // mutation: saving an edit reloads the current page even though it is cached
    const beforeEdit = log.length;
    await page.getByRole("button", { name: "More actions for User 01" }).click();
    await page.getByRole("menuitem", { name: /Edit/ }).click();
    const dialog = page.getByRole("dialog", { name: "Edit account" });
    await dialog.waitFor();
    await page.waitForFunction(() => Boolean(document.activeElement?.closest("[role=dialog]")));
    await dialog.getByLabel(/Display name/).fill("User 01 renamed");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await dialog.waitFor({ state: "detached" });
    await expect2(() => log.slice(beforeEdit).some((entry) => entry.method === "PATCH") && log.slice(beforeEdit).some((entry) => entry.method === "GET" && entry.path.endsWith("/auth/users/") && entry.page === 1 && entry.search === ""), "the list is reloaded after the mutation");
    await context.close();
  });
});

test("Notifications (conservative): no prefetch, no cache reuse; the rows stay while the next page loads, with a loading acknowledgement, then it slides", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context, log, hold, release } = await openScreen(browser, base, "/dashboard/notifications");
    await page.getByText("Notification 01").first().waitFor();
    await page.waitForTimeout(1_500);
    assert.equal(log.filter((entry) => entry.path.endsWith("/notifications/") && entry.page === 2).length, 0, "nothing is prefetched for a status-sensitive list");
    hold("/notifications/", 2);
    await record(page);
    await page.getByRole("button", { name: "Next" }).click();
    // while the request is pending: acknowledged at once, the old rows stay, no skeleton, the pager is the same element
    await page.locator("[data-pagination-loading]").waitFor();
    assert.match(await nav(page).getByRole("status").innerText(), /Loading page 2…/);
    assert.equal(await nav(page).getAttribute("aria-busy"), "true");
    assert.equal(await page.getByText("Notification 01").first().isVisible(), true, "the current rows remain readable");
    assert.equal(await page.getByRole("status", { name: "Loading notifications" }).count(), 0, "no blank/skeleton replacement");
    assert.equal(await nav(page).getByRole("button", { name: "Next" }).isEnabled(), true, "controls stay available while waiting");
    release("/notifications/", 2);
    await page.getByText("Notification 26").first().waitFor();
    await idle(page);
    const snapshots = await snaps(page);
    assert.ok(snapshots.every((snap) => snap.navIsOriginal), "the pager stayed mounted");
    assert.equal(snapshots.find((snap) => snap.phases[0]?.endsWith("exiting"))?.directions[0], "next", "the slide happens once the data has arrived");
    // going back refetches (no cache reuse for this list)
    const before = log.length;
    await page.getByRole("button", { name: "Previous" }).click();
    await page.getByText("Notification 01").first().waitFor();
    await idle(page);
    assert.ok(log.slice(before).some((entry) => entry.path.endsWith("/notifications/") && entry.page === 1), "page 1 was requested again: stale status data is not reused");
    await context.close();
  });
});

test("Notifications: rapid Next presses — the latest requested page wins and the obsolete request is aborted", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context, failed, hold, release } = await openScreen(browser, base, "/dashboard/notifications");
    await page.getByText("Notification 01").first().waitFor();
    hold("/notifications/", 2);
    hold("/notifications/", 3);
    await page.getByRole("button", { name: "Next" }).click();
    await page.locator("[data-pagination-loading]").waitFor();
    await page.getByRole("button", { name: "Next" }).click(); // steps from the pending page: asks for page 3
    await page.waitForFunction(() => /Loading page 3/.test(document.querySelector('nav[aria-label="Pagination"]')?.textContent ?? ""));
    await expect2(() => failed.some((entry) => entry.includes("/notifications/") && entry.includes("page=2")), "the obsolete page-2 request was aborted");
    release("/notifications/", 3);
    await page.getByText("Notification 51").first().waitFor();
    release("/notifications/", 2); // the old answer arrives late (its request was cancelled; nothing may change)
    await page.waitForTimeout(400);
    await idle(page);
    assert.match(await nav(page).getByRole("status").innerText(), /Showing 51–60 of 60/, "the latest page is what stays on screen");
    assert.equal(await page.getByText("Notification 26").count(), 0);
    await context.close();
  });
});

test("Field Incident Management: the pager stays mounted while the next page loads", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    // page 2 is held from the start: this list prefetches it, so the click JOINS that in-flight request (no duplicate) and has to wait for it
    const { page, context, log, release } = await openScreen(browser, base, "/dashboard/field-incidents", { holdFromStart: [["/incidents/", 2]] });
    await page.getByText("Incident 01").first().waitFor();
    await nav(page).evaluate((el) => el.setAttribute("data-original-pager", ""));
    await nav(page).getByRole("button", { name: "Next" }).click();
    await page.locator("[data-pagination-loading]").waitFor();
    assert.equal(await nav(page).evaluate((el) => el.hasAttribute("data-original-pager")), true, "the same pager element, mounted throughout loading (it used to unmount)");
    assert.equal(await page.getByText("Incident 01").first().isVisible(), true, "the rows stay");
    assert.equal(log.filter((entry) => entry.path.endsWith("/incidents/") && entry.page === 2).length, 1, "the click joined the in-flight prefetch instead of duplicating it");
    release("/incidents/", 2);
    await page.getByText("Incident 26").first().waitFor();
    await idle(page);
    assert.equal(await nav(page).evaluate((el) => el.hasAttribute("data-original-pager")), true);
    await context.close();
  });
});

test("reduced motion: pagination swaps the rows at once (no phases, no travel) and still keeps the previous rows while loading", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context, hold, release } = await openScreen(browser, base, "/dashboard/notifications", { reducedMotion: true });
    await page.getByText("Notification 01").first().waitFor();
    hold("/notifications/", 2);
    await record(page);
    await page.getByRole("button", { name: "Next" }).click();
    await page.locator("[data-pagination-loading]").waitFor();
    assert.equal(await page.getByText("Notification 01").first().isVisible(), true, "data continuity still applies");
    release("/notifications/", 2);
    await page.getByText("Notification 26").first().waitFor();
    const all = await snaps(page);
    assert.equal(all.flatMap((snap) => snap.phases).some((value) => value.endsWith("|exiting") || value.endsWith("|entering")), false, "no exit or enter phase");
    assert.equal(Math.max(...all.map((snap) => snap.phases.length)), 1);
    assert.ok(all.every((snap) => snap.docOverflowX <= 0 && snap.mainOverflowX <= 0));
    await context.close();
  });
});
