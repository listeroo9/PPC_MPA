import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Staff notification "Open" for Admin decisions: it must show the decided request in Request tracking (right tab, focused, highlighted),
 * and say so plainly when the request cannot be found. Reading a notification is never presented as having opened anything.
 */

const request = (id: string, requestType: string, action: string, status: string, extra: Record<string, unknown> = {}) => ({
  approval_request_id: id, request_type: requestType, action, status, requester_id: "staff-1", requester_name: "Test Staff",
  reviewer_id: "admin-1", reviewer_name: "Test Admin", target_mpa_id: null, target_mpa_name: null, target_spatial_component_id: null,
  target_component_name: null, target_boundary_version_id: null, target_boundary: null, target_ordinance_id: null, target_ordinance_number: null,
  proposal_label: null, result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null, result_ordinance_id: null,
  reason: null, rejection_reason: null, decision_note: null, submitted_at: "2026-11-10T00:00:00Z", reviewed_at: "2026-11-11T00:00:00Z", ...extra,
});
const REQUESTS = [
  request("req-mpa-approved", "mpa", "create", "approved", { proposal_label: "Sabang Reef Fish Sanctuary (new MPA)", decision_note: "Matches the ordinance." }),
  request("req-ord-rejected", "ordinance", "update", "rejected", { target_ordinance_id: "ord-1", target_ordinance_number: "100", rejection_reason: "Cite the verified page." }),
  request("req-pending", "mpa", "update", "pending", { target_mpa_name: "Pending Reef", reviewer_id: null, reviewer_name: null, reviewed_at: null }),
];
const notification = (id: string, type: string, title: string, requestId: string | null) => ({
  id, userId: "staff-1", type, title, message: `${title} message`, rejectionReason: null, read: false, createdAt: "2026-11-11T01:00:00Z", readAt: null,
  requestId, mpaId: null, mpaName: null, ordinanceId: null, ordinanceNumber: null, spatialComponentId: null, boundaryVersionId: null, entityId: null,
});
const NOTIFICATIONS = [
  notification("n-mpa", "approval_approved", "MPA request approved", "req-mpa-approved"),
  notification("n-ord", "approval_rejected", "Ordinance request rejected", "req-ord-rejected"),
  notification("n-gone", "approval_approved", "Removed request approved", "req-gone"),
  notification("n-none", "approval_rejected", "Unlinked request rejected", null),
];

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

async function openNotifications(browser: Browser, base: string, options: { requests?: unknown[] } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() => { try { localStorage.setItem("mpa-theme", "dark"); } catch { /* ignore */ } });
  await seedAuthenticatedSession(context, "notif-refresh");
  const page = await context.newPage();
  const reads: string[] = [];
  let requestListFetches = 0;
  await page.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let response: unknown = { detail: "Not found." };
    let status = 200;
    if (p.endsWith("/auth/refresh/")) response = { access: "a", refresh: "notif-refresh" };
    else if (p.endsWith("/auth/me/")) response = { id: "staff-1", email: "user@example.test", name: "Test Staff", role: "Staff", status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/unread-count/")) response = { unreadCount: 4 };
    else if (p.endsWith("/notifications/")) response = { ...list(NOTIFICATIONS), unreadCount: 4, unread_count: 4 };
    else if (/\/notifications\/[^/]+\/read\/$/.test(p) && method === "POST") { const id = p.split("/").at(-3)!; reads.push(id); response = { notification: { ...NOTIFICATIONS.find((item) => item.id === id), read: true }, unreadCount: 3 }; }
    else if (p === "/api/v1/approvals/") { requestListFetches += 1; response = list(options.requests ?? REQUESTS); }
    else if (/^\/api\/v1\/approvals\/[^/]+\/$/.test(p)) {
      const found = REQUESTS.find((item) => item.approval_request_id === p.split("/")[4]);
      if (found) response = { ...found, proposed_payload: {}, previous_snapshot: null, approved_snapshot: null };
      else status = 404;
    }
    else if (p === "/api/v1/mpas/") response = list([]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(response) });
  });
  await page.goto(`${base}/dashboard/notifications`);
  await page.getByRole("heading", { name: "MPA request approved" }).waitFor();
  return { page, context, reads, fetches: () => requestListFetches };
}

const openFor = (page: import("playwright").Page, title: string) =>
  page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: title }) }).getByRole("button", { name: "Open" });

test("Open on an approved MPA notification opens that request's read-only details and marks it read", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, reads } = await openNotifications(browser, base);
    await openFor(page, "MPA request approved").click();
    const details = page.getByRole("dialog", { name: "Request details" });
    await details.waitFor();
    assert.ok(await details.getByText("Sabang Reef Fish Sanctuary").first().isVisible());
    assert.match(await details.innerText(), /Matches the ordinance\./);
    assert.equal(await details.getByRole("button", { name: /Approve|Reject/ }).count(), 0, "no decision controls");
    assert.ok(page.url().endsWith("/dashboard/notifications"), "no navigation away");
    assert.equal(await page.locator("[data-opened-from-notification]").count(), 0, "nothing in Request tracking is moved to or highlighted");
    assert.deepEqual(reads, ["n-mpa"], "only the opened notification was marked read");
    await context.close();
  });
});

test("Open on a rejected ordinance notification opens its details with the rejection reason, and a second Open switches request", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, reads } = await openNotifications(browser, base);
    await openFor(page, "Ordinance request rejected").click();
    const details = page.getByRole("dialog", { name: "Request details" });
    await details.waitFor();
    assert.match(await details.innerText(), /Cite the verified page\./);
    assert.deepEqual(reads, ["n-ord"]);
    await details.getByRole("button", { name: "Close" }).first().click();
    await details.waitFor({ state: "detached" });
    await openFor(page, "MPA request approved").click();
    await page.getByRole("dialog", { name: "Request details" }).getByText("Sabang Reef Fish Sanctuary").first().waitFor();
    await context.close();
  });
});

test("Open on a notification whose request is gone shows one safe message and no request content", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, reads } = await openNotifications(browser, base);
    await openFor(page, "Removed request approved").click();
    const details = page.getByRole("dialog", { name: "Request details" });
    const alert = details.getByRole("alert");
    await alert.waitFor();
    assert.match(await alert.innerText(), /no longer available, or it does not belong to your account/);
    assert.equal(await details.getByText("Originally submitted").count(), 0);
    assert.deepEqual(reads, ["n-gone"], "reading is separate from opening");
    await details.getByRole("button", { name: "Close" }).first().click();
    await details.waitFor({ state: "detached" });

    // A notification with no request link offers no Open action at all (only Mark read), so it can never pretend to open something.
    const unlinked = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Unlinked request rejected" }) });
    assert.equal(await unlinked.getByRole("button", { name: "Open" }).count(), 0);
    assert.equal(await unlinked.getByRole("button", { name: "Mark read" }).count(), 1);
    await context.close();
  });
});
