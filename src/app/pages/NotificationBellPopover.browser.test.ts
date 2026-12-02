import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * The header bell preview, with a mocked, stateful notification API: it opens without navigating or marking anything read, shows the five most
 * recent notifications from the existing shared state, keeps the badge and the full page in step through the existing read calls, reports a
 * failed read truthfully, and opens a Staff member's approval decision as that request's details on the Notifications page.
 */

const request = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  approval_request_id: id, request_type: "mpa", action: "create", status, requester_id: "staff-1", requester_name: "Test Staff",
  reviewer_id: "admin-1", reviewer_name: "Test Admin", target_mpa_id: null, target_mpa_name: null, target_spatial_component_id: null,
  target_component_name: null, target_boundary_version_id: null, target_boundary: null, target_ordinance_id: null, target_ordinance_number: null,
  proposal_label: "Sabang Reef Fish Sanctuary (new MPA)", result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null,
  result_ordinance_id: null, reason: null, rejection_reason: null, decision_note: "Matches the ordinance.", submitted_at: "2026-11-10T00:00:00Z",
  reviewed_at: "2026-11-11T00:00:00Z", ...extra,
});
const REQUESTS = [request("req-mpa-approved", "approved")];
const notification = (id: string, type: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, userId: "staff-1", type, title, message: `${title}: a longer message that explains what happened to the request in a sentence or two so it wraps.`,
  rejectionReason: null, read: false, createdAt: "2026-11-11T01:00:00Z", readAt: null, requestId: null, mpaId: null, mpaName: null, ordinanceId: null,
  ordinanceNumber: null, spatialComponentId: null, boundaryVersionId: null, entityId: null, ...extra,
});

interface Options { role?: "Staff" | "Admin"; width?: number; theme?: "dark" | "light"; path?: string; failList?: boolean; failReadAll?: boolean; empty?: boolean }

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn(browser, `http://127.0.0.1:${address.port}`); } finally { await browser.close(); await vite.close(); }
}

async function open(browser: Browser, base: string, options: Options = {}) {
  const role = options.role ?? "Staff";
  const width = options.width ?? 1280;
  const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: width < 1000 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "bell-refresh");
  const page = await context.newPage();
  const items = options.empty ? [] : [
    notification("n-mpa", "approval_approved", "MPA request approved", { requestId: "req-mpa-approved" }),
    notification("n-gone", "approval_approved", "Removed request approved", { requestId: "req-gone" }),
    notification("n-incident", "field_incident_approved", "Incident report approved", { entityId: "inc-1" }),
    notification("n-plain", "system_notice", "Plain notice"),
    notification("n-read", "system_notice", "Already read notice", { read: true }),
    notification("n-six", "system_notice", "Sixth notification"),
  ];
  const log = { lists: 0, reads: [] as string[], readAll: 0 };
  await page.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    const unread = () => items.filter((item) => !item.read).length;
    let response: unknown = { detail: "Not found." };
    let status = 200;
    if (p.endsWith("/auth/refresh/")) response = { access: "a", refresh: "bell-refresh" };
    else if (p.endsWith("/auth/me/")) response = { id: role === "Staff" ? "staff-1" : "admin-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/read-all/") && method === "POST") {
      log.readAll += 1;
      if (options.failReadAll) { status = 500; response = { detail: "internal failure" }; } else { items.forEach((item) => { item.read = true; }); response = { unreadCount: 0 }; }
    } else if (/\/notifications\/[^/]+\/read\/$/.test(p) && method === "POST") {
      const id = p.split("/").at(-3)!;
      log.reads.push(id);
      const item = items.find((candidate) => candidate.id === id);
      if (item) item.read = true;
      response = { notification: item, unreadCount: unread() };
    } else if (p.endsWith("/notifications/unread-count/")) response = { unreadCount: unread() };
    else if (p.endsWith("/notifications/")) {
      log.lists += 1;
      if (options.failList) { status = 503; response = { detail: "unavailable" }; } else response = { ...list(items), unreadCount: unread(), unread_count: unread() };
    } else if (p === "/api/v1/approvals/") response = list(REQUESTS);
    else if (/^\/api\/v1\/approvals\/[^/]+\/$/.test(p)) {
      const found = REQUESTS.find((item) => item.approval_request_id === p.split("/")[4]);
      if (found) response = { ...found, proposed_payload: {}, previous_snapshot: null, approved_snapshot: null }; else status = 404;
    } else if (p === "/api/v1/mpas/" || p === "/api/v1/ordinances/" || p.endsWith("/incidents/")) response = list([]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(response) });
  });
  await page.goto(`${base}${options.path ?? "/dashboard/ordinances"}`);
  await page.locator("#app-main h1").first().waitFor();
  await page.waitForTimeout(800);
  return { page, context, log };
}

const bell = (page: Page) => page.locator("header").getByRole("button", { name: /^Notifications/ });
const preview = (page: Page) => page.getByRole("dialog", { name: "Notifications preview" });

test("opens on the page without navigating or reading anything; five most recent; closes by bell, outside click and Escape (focus back on the bell)", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, log } = await open(browser, base);
    assert.equal(await bell(page).getAttribute("aria-label"), "Notifications: 5 unread");
    const lists = log.lists;
    await bell(page).click();
    await preview(page).waitFor();
    assert.ok(page.url().endsWith("/dashboard/ordinances"), "no navigation");
    assert.equal(log.lists, lists, "opening sends no request (the shared state is reused)");
    assert.deepEqual(log.reads, [], "opening marks nothing read");
    const rows = preview(page).getByRole("list", { name: "Recent notifications" }).getByRole("listitem");
    assert.equal(await rows.count(), 5, "five most recent");
    assert.equal(await preview(page).getByText("Sixth notification").count(), 0);
    assert.equal(await preview(page).getByText("New").count(), 4, "four unread are marked New, the read one is not");
    assert.match(await preview(page).innerText(), /5 unread/);
    // toggles with the bell
    await bell(page).click();
    await preview(page).waitFor({ state: "detached" });
    // outside click
    await bell(page).click();
    await preview(page).waitFor();
    await page.mouse.click(400, 600);
    await preview(page).waitFor({ state: "detached" });
    // Escape returns focus to the bell
    await bell(page).focus();
    await page.keyboard.press("Enter");
    await preview(page).waitFor();
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
    await page.keyboard.press("Escape");
    await preview(page).waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("Notifications"));
    assert.ok(page.url().endsWith("/dashboard/ordinances"));
    await context.close();
  });
});

test("Mark all as read updates the badge, the preview and the full page together; View more opens the full page", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, log } = await open(browser, base);
    await bell(page).click();
    await preview(page).getByRole("button", { name: "Mark all as read" }).click();
    await page.waitForFunction(() => document.querySelector("header button[aria-label^='Notifications']")?.getAttribute("aria-label") === "Notifications");
    assert.equal(log.readAll, 1);
    assert.match(await preview(page).innerText(), /0 unread/);
    assert.equal(await preview(page).getByText("New").count(), 0);
    assert.equal(await preview(page).getByRole("button", { name: "Mark all as read" }).isDisabled(), true);
    await preview(page).getByRole("button", { name: "View more" }).click();
    await page.waitForURL("**/dashboard/notifications");
    await preview(page).waitFor({ state: "detached" });
    await page.getByRole("heading", { level: 1, name: "Notifications" }).waitFor();
    assert.equal(await page.getByText("0 unread").count() > 0, true, "the full page agrees");
    await context.close();
  });
});

test("a failed Mark all is reported and not shown as done", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, { failReadAll: true });
    await bell(page).click();
    await preview(page).getByRole("button", { name: "Mark all as read" }).click();
    const alert = preview(page).getByRole("alert");
    await alert.waitFor();
    assert.match(await alert.innerText(), /could not be marked as read/);
    assert.equal(await preview(page).getByText("New").count(), 4, "still unread");
    assert.notEqual(await bell(page).getAttribute("aria-label"), "Notifications", "the bell does not claim everything is read");
    await context.close();
  });
});

test("Staff approval decision: marks it read, opens that request's details on the Notifications page once; Back returns; a gone request says so safely", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, log } = await open(browser, base);
    await bell(page).click();
    await preview(page).getByRole("button", { name: /MPA request approved/ }).click();
    const details = page.getByRole("dialog", { name: "Request details" });
    await details.waitFor();
    await page.waitForURL((url) => url.pathname === "/dashboard/notifications" && !url.search.includes("request="));
    assert.deepEqual(log.reads, ["n-mpa"], "the opened notification was marked read");
    assert.match(await details.innerText(), /Sabang Reef Fish Sanctuary/);
    await details.getByRole("button", { name: "Close" }).last().click();
    await details.waitFor({ state: "detached" });
    await page.waitForTimeout(600);
    assert.equal(await details.count(), 0, "closing does not reopen it");
    await page.goBack();
    await page.waitForURL("**/dashboard/ordinances");
    // the shell moves focus to the new page's heading after a route change (focus leaving an open preview closes it, as it should): wait for it
    await page.waitForFunction(() => document.activeElement?.tagName === "H1");
    // a request the backend does not return (gone, or someone else's): one safe message, nothing else opens
    await bell(page).click();
    await preview(page).getByRole("button", { name: /Removed request approved/ }).click();
    await details.waitFor();
    await details.getByText("This request is no longer available, or it does not belong to your account.").waitFor();
    await context.close();
  });
});

test("a URL request id is only a hint: an Admin gets no dialog, and a Staff id the backend refuses shows only the safe message", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const admin = await open(browser, base, { role: "Admin", path: "/dashboard/notifications?request=req-mpa-approved" });
    await admin.page.waitForURL((url) => !url.search.includes("request="));
    await admin.page.waitForTimeout(600);
    assert.equal(await admin.page.getByRole("dialog", { name: "Request details" }).count(), 0, "Admins review in Admin Approvals");
    await admin.context.close();
    const staff = await open(browser, base, { path: "/dashboard/notifications?request=someone-elses" });
    const details = staff.page.getByRole("dialog", { name: "Request details" });
    await details.getByText("This request is no longer available, or it does not belong to your account.").waitFor();
    assert.equal(await details.getByText("Sabang Reef").count(), 0);
    await staff.context.close();
  });
});

test("other notifications keep their destinations; empty and failed lists are truthful", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, log } = await open(browser, base);
    await bell(page).click();
    await preview(page).getByRole("button", { name: /Incident report approved/ }).click();
    await page.waitForURL((url) => url.pathname === "/dashboard/field-incidents" && url.search.includes("incidentId=inc-1"));
    assert.deepEqual(log.reads, ["n-incident"]);
    await context.close();
    const empty = await open(browser, base, { empty: true });
    await bell(empty.page).click();
    await preview(empty.page).getByText("No notifications yet.").waitFor();
    await empty.context.close();
    const failed = await open(browser, base, { failList: true });
    await bell(failed.page).click();
    await preview(failed.page).getByText("Notifications could not be loaded.").waitFor();
    assert.equal(await preview(failed.page).getByRole("button", { name: "Retry" }).count(), 1);
    await failed.context.close();
  });
});

test("fits a phone and both themes, stays inside the viewport and passes axe while open", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, theme] of [[390, "light"], [1280, "dark"], [1280, "light"]] as const) {
      const { page, context } = await open(browser, base, { width, theme });
      await bell(page).click();
      await preview(page).waitFor();
      await page.waitForTimeout(400);
      const box = (await preview(page).boundingBox())!;
      assert.ok(box.x >= 0 && box.x + box.width <= width + 0.5 && box.y >= 0 && box.y + box.height <= 844 + 0.5, `${width} ${theme}: inside the viewport ${JSON.stringify(box)}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, `${width}: no horizontal overflow`);
      assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => finding.id), [], `${width} ${theme}: axe`);
      await context.close();
    }
  });
});
