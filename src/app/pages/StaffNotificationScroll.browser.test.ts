import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Real Chromium, mocked API. Opening a decision notification must show Request Details right over the Notification Center: the page must
 * not scroll to Request tracking (and back), focus must return to the Open button, and Request tracking's own View details still works.
 */

const request = (id: string, requestType: string, action: string, status: string, extra: Record<string, unknown> = {}) => ({
  approval_request_id: id, request_type: requestType, action, status, requester_id: "staff-1", requester_name: "Test Staff", reviewer_id: "admin-1",
  reviewer_name: "Test Admin", target_mpa_id: null, target_mpa_name: null, target_spatial_component_id: null, target_component_name: null,
  target_boundary_version_id: null, target_boundary: null, target_ordinance_id: null, target_ordinance_number: null, proposal_label: null,
  result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null, result_ordinance_id: null, reason: "Because.",
  rejection_reason: null, decision_note: null, submitted_at: "2026-11-10T00:00:00Z", reviewed_at: "2026-11-11T00:00:00Z", ...extra,
});
const REQUESTS = [
  request("req-approved", "mpa", "create", "approved", { proposal_label: "Approved Reef (new MPA)", decision_note: "Looks right." }),
  request("req-rejected", "ordinance", "update", "rejected", { target_ordinance_id: "o-1", target_ordinance_number: "100", rejection_reason: "Cite the page." }),
  request("req-pending", "mpa", "update", "pending", { target_mpa_name: "Pending Reef", reviewer_id: null, reviewer_name: null, reviewed_at: null }),
];
const notification = (id: string, type: string, title: string, requestId: string | null) => ({
  id, userId: "staff-1", type, title, message: `${title} message`, rejectionReason: null, read: false, createdAt: "2026-11-11T01:00:00Z", readAt: null,
  requestId, mpaId: null, mpaName: null, ordinanceId: null, ordinanceNumber: null, spatialComponentId: null, boundaryVersionId: null, entityId: null,
});
const NOTIFICATIONS = [
  ...Array.from({ length: 6 }, (_, index) => notification(`n-filler-${index}`, "field_incident_approved", `Incident update ${index + 1}`, null)),
  notification("n-approved", "approval_approved", "MPA request approved", "req-approved"),
  notification("n-rejected", "approval_rejected", "Ordinance request rejected", "req-rejected"),
  ...Array.from({ length: 4 }, (_, index) => notification(`n-tail-${index}`, "field_incident_approved", `Later incident ${index + 1}`, null)),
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

async function openCenter(browser: Browser, serverBase: string, size: { width: number; height: number }) {
  const context = await browser.newContext({ viewport: size, hasTouch: size.width < 1024 });
  await context.addInitScript(() => { try { localStorage.setItem("mpa-theme", "dark"); } catch { /* ignore */ } });
  await seedAuthenticatedSession(context, "scroll-refresh");
  const page = await context.newPage();
  const reads: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let body: unknown = { detail: "Not found." };
    const detailId = /^\/api\/v1\/approvals\/([^/]+)\/$/.exec(p)?.[1];
    if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh: "scroll-refresh" };
    else if (p.endsWith("/auth/me/")) body = { id: "staff-1", email: "user@example.test", name: "Test Staff", role: "Staff", status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/unread-count/")) body = { unreadCount: 12 };
    else if (p.endsWith("/notifications/")) body = { ...list(NOTIFICATIONS), unreadCount: 12 };
    else if (/\/notifications\/[^/]+\/read\/$/.test(p) && method === "POST") { const id = p.split("/").at(-3)!; reads.push(id); body = { notification: { ...NOTIFICATIONS.find((item) => item.id === id), read: true }, unreadCount: 11 }; }
    else if (p === "/api/v1/approvals/") body = list(REQUESTS);
    else if (detailId) {
      const found = REQUESTS.find((item) => item.approval_request_id === detailId);
      if (found) body = { ...found, proposed_payload: {}, previous_snapshot: null, approved_snapshot: null };
      else status = 404;
    } else if (p === "/api/v1/mpas/") body = list([]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${serverBase}/dashboard/notifications`);
  await page.getByRole("heading", { name: "MPA request approved" }).waitFor();
  await page.getByRole("heading", { name: "Request tracking" }).waitFor();
  return { page, context, reads };
}

/** Every scroll position that can move: the window and any scrolled container (the shell scrolls inside `main`). */
async function scrollState(page: Page) {
  return page.evaluate(() => {
    const scrollers = [document.scrollingElement, ...document.querySelectorAll("main, [data-shell], [data-slot='scroll-area-viewport']")]
      .filter((element): element is Element => Boolean(element));
    const positions = Object.fromEntries(scrollers.map((element, index) => [`${element.tagName.toLowerCase()}#${index}`, Math.round(element.scrollTop)]));
    const row = document.getElementById("request-req-approved");
    return { positions, total: Object.values(positions).reduce((sum, value) => sum + value, 0), trackingTop: row ? Math.round(row.getBoundingClientRect().top) : null };
  });
}

const openFor = (page: Page, title: string) =>
  page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: title }) }).getByRole("button", { name: "Open" });

const SIZES = [
  ["desktop", { width: 1280, height: 640 }],
  ["phone", { width: 390, height: 760 }],
] as const;

for (const [label, size] of SIZES) {
  test(`${label}: Open shows Request Details over the Notification Center without scrolling, and Close restores scroll and focus`, { timeout: 240_000 }, async () => {
    await withServer(async (browser, serverBase) => {
      const { page, context, reads } = await openCenter(browser, serverBase, size);
      for (const [title, requestId, detailText] of [
        ["MPA request approved", "req-approved", "Looks right."],
        ["Ordinance request rejected", "req-rejected", "Cite the page."],
      ] as const) {
        const open = openFor(page, title);
        await open.scrollIntoViewIfNeeded();
        await page.evaluate(() => window.scrollBy(0, 0));
        const before = await scrollState(page);
        assert.ok(before.total > 0, `${label}: the page is scrolled down to the notification before Open (${JSON.stringify(before.positions)})`);

        await open.click();
        const dialog = page.getByRole("dialog", { name: "Request details" });
        await dialog.waitFor();
        await dialog.getByText(detailText).first().waitFor();
        // Let any scroll the page might start (smooth scrolling, rAF focus) settle before measuring.
        await page.waitForTimeout(700);
        const during = await scrollState(page);
        assert.ok(Math.abs(during.total - before.total) <= 4, `${label} ${requestId}: opening did not scroll the page (before ${before.total}, while open ${during.total})`);
        assert.equal(await page.locator("[data-opened-from-notification='true']").count(), 0, "no request card is highlighted or moved to");

        await dialog.getByRole("button", { name: "Close" }).first().click();
        await dialog.waitFor({ state: "detached" });
        await page.waitForTimeout(700);
        const after = await scrollState(page);
        assert.ok(Math.abs(after.total - before.total) <= 4, `${label} ${requestId}: closing restored the scroll position (before ${before.total}, after ${after.total})`);
        // Focus is back on this notification's Open button, so keyboard users continue where they were.
        assert.equal(await open.evaluate((element) => element === document.activeElement), true, `${label} ${requestId}: focus returned to the Open button`);
        // The page is fully interactive again.
        await page.getByRole("button", { name: "Unread", exact: true }).click();
        assert.equal(await page.getByRole("button", { name: "Unread", exact: true }).getAttribute("aria-pressed"), "true");
        await page.getByRole("button", { name: "All", exact: true }).click();
        await page.getByRole("heading", { name: title }).waitFor();
      }
      assert.deepEqual(reads, ["n-approved", "n-rejected"], "each opened notification was marked read");
      await context.close();
    });
  });

  test(`${label}: Request tracking's own View details still opens the same details`, { timeout: 240_000 }, async () => {
    await withServer(async (browser, serverBase) => {
      const { page, context } = await openCenter(browser, serverBase, size);
      await page.getByRole("tab", { name: /Approved/ }).click();
      await page.getByRole("button", { name: /View details of Approved Reef/ }).click();
      const dialog = page.getByRole("dialog", { name: "Request details" });
      await dialog.waitFor();
      await dialog.getByText("Looks right.").first().waitFor();
      assert.equal(await dialog.getByRole("button", { name: /Approve|Reject/ }).count(), 0);
      await dialog.getByRole("button", { name: "Close" }).first().click();
      await dialog.waitFor({ state: "detached" });
      await page.getByRole("tab", { name: /Rejected/ }).click();
      await page.getByRole("button", { name: /View details of .*100/ }).click();
      await page.getByRole("dialog", { name: "Request details" }).getByText("Cite the page.").first().waitFor();
      await context.close();
    });
  });
}
