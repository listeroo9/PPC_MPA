import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * UI-4 data screens (Admin): responsive layout without page overflow, axe, table semantics, record cards on phones and
 * the full-screen dialog sheet. The API is mocked with small, safe data.
 */

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

const approval = (index: number) => ({
  approval_request_id: `ap-${index}`, request_type: "mpa", action: "update", status: "pending", requester_id: "u-2", requester_name: "Field Staff",
  reviewer_id: null, reviewer_name: null, target_mpa_id: null, target_mpa_name: `Reef MPA ${index}`, target_spatial_component_id: null, target_component_name: null,
  target_boundary_version_id: null, target_boundary: null, target_ordinance_id: null, result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null,
  result_ordinance_id: null, reason: "Update the lifecycle status after the field visit.", rejection_reason: null, decision_note: null, submitted_at: "2026-11-09T00:00:00Z", reviewed_at: null,
});

const researchRequest = (id: string) => ({
  id, requester_name: `Researcher ${id}`, requester_email: `${id}@example.invalid`, organization: "Example Institute", purpose: `Purpose for ${id}`,
  requested_scopes: ["mpas:read", "spatial:read"], status: "pending", submitted_at: "2026-11-09T00:00:00Z", reviewed_at: null, reviewed_by: null, granted_scopes: null,
  claim_lifetime_days: null, token_lifetime_days: null, admin_note: null, claim: { state: "none", expires_at: null, claimed_at: null, invalidated_at: null, claims_issued: 0 },
  credential: null, claim_email: "none", rejection_email: "none",
});

const researchClient = (id: string, status = "active") => ({
  id, name: `Client ${id}`, organization: "Example Institute", contact_email: "lab@example.invalid", purpose: "Reef study", status, effective_status: status,
  token_prefix: id.padEnd(12, "0").slice(0, 12), scopes: ["mpas:read", "ordinances:read"], created_at: "2026-11-01T00:00:00Z", created_by: { id: "admin-b", display_name: "Admin B" },
  expires_at: null, last_used_at: null, revoked_at: null, revoked_by: null, revocation_reason: null, rotated_from_client_id: null, rotated_to_client_id: null,
});

const auditEntry = (n: number) => ({
  id: `log-${n}`, timestamp: `2026-11-0${n}T10:00:00Z`, user: "admin@example.test", role: "admin", action: `Updated MPA record ${n}`, target: `Reef MPA ${n}`, mpaId: null, mpaName: null,
  details: "Changed the lifecycle status.", status: n % 2 ? "success" : "failed", ipAddress: "10.0.0.9", device: "Desktop", browser: "Chrome", severity: "info", module: "MPA System",
});

const notification = (n: number) => ({
  id: `n-${n}`, userId: "user-1", type: "approval_submitted", title: `Approval request ${n}`, message: "A Staff member submitted a request for review.", rejectionReason: null,
  read: n === 2, createdAt: "2026-11-09T01:00:00Z", readAt: null, requestId: null, mpaId: null, mpaName: null, ordinanceId: null, ordinanceNumber: null, spatialComponentId: null,
  boundaryVersionId: null, entityId: `ap-${n}`,
});

async function openScreen(browser: Browser, base: string, path: string, size: { width: number; height: number }, touch = false) {
  const context = await browser.newContext({ viewport: size, hasTouch: touch });
  await seedAuthenticatedSession(context, "data-screens-refresh");
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = { detail: "Not found." };
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "data-screens-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/notifications/")) body = { ...list([notification(1), notification(2), notification(3)]), unread_count: 2, unreadCount: 2 };
    else if (url.pathname.endsWith("/approvals/")) body = list([approval(0), approval(1), approval(2)]);
    else if (url.pathname.endsWith("/mpas/")) body = list([]);
    else if (url.pathname.endsWith("/audit-logs/")) body = list([auditEntry(1), auditEntry(2), auditEntry(3)]);
    else if (url.pathname.includes("/admin/research-access-requests/")) {
      const id = url.pathname.split("/").filter(Boolean).pop()!;
      body = /^req\d$/.test(id) && !url.pathname.endsWith("/research-access-requests/") ? researchRequest(id) : list([researchRequest("req1"), researchRequest("req2")]);
    } else if (url.pathname.includes("/admin/research-api-clients/")) body = list([researchClient("cli1"), researchClient("cli2", "revoked")]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  await page.locator("main").waitFor();
  return { page, context };
}

/** Wait for text that is actually visible (a screen may render a table and a hidden card list). */
async function visibleText(page: Page, text: string) {
  await page.locator(`text=${text} >> visible=true`).first().waitFor();
}

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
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

const SCREENS: Array<{ path: string; ready: (page: Page) => Promise<void> }> = [
  { path: "/dashboard/admin-approvals", ready: async (page) => { await visibleText(page, "Reef MPA 0"); } },
  { path: "/dashboard/research-data-requests", ready: async (page) => { await visibleText(page, "Researcher req1"); } },
  { path: "/dashboard/research-api-access", ready: async (page) => { await visibleText(page, "Client cli1"); } },
  { path: "/dashboard/audit-logs", ready: async (page) => { await visibleText(page, "Updated MPA record 1"); } },
  { path: "/dashboard/notifications", ready: async (page) => { await visibleText(page, "Approval request 1"); } },
];
const SIZES = [{ width: 1440, height: 900 }, { width: 1366, height: 768 }, { width: 1024, height: 768 }, { width: 768, height: 1024 }, { width: 390, height: 844 }, { width: 844, height: 390 }];

test("data screens never overflow the page and have no serious/critical accessibility issues, at desktop, tablet, phone and landscape sizes", { timeout: 480_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const screen of SCREENS) {
      for (const size of SIZES) {
        const { page, context } = await openScreen(browser, base, screen.path, size, size.width < 1024);
        await screen.ready(page);
        await page.waitForTimeout(250);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (overflow > 0) {
          const culprits = await page.evaluate(() => [...document.querySelectorAll("body *")]
            .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1 && getComputedStyle(element).position !== "fixed" && !element.parentElement?.closest("[tabindex='0'][role='region']"))
            .slice(0, 6)
            .map((element) => `${element.tagName.toLowerCase()}.${String(element.getAttribute("class") ?? "").slice(0, 70)} right=${Math.round(element.getBoundingClientRect().right)}`));
          assert.fail(`${screen.path} @ ${size.width}x${size.height}: page overflows by ${overflow}px: ${culprits.join(" | ")}`);
        }
        const mainOverflow = await page.evaluate(() => { const main = document.querySelector("main")!; return main.scrollWidth - main.clientWidth; });
        assert.ok(mainOverflow <= 0, `${screen.path} @ ${size.width}x${size.height}: <main> overflows by ${mainOverflow}px (tables must scroll inside their own region)`);
        if (size.width === 1440 || size.width === 390) {
          const found = await scanAccessibility(page, { include: "main" });
          assert.deepEqual(found.map((finding) => `${finding.id}: ${finding.help}`), [], `${screen.path} @ ${size.width}: accessibility`);
        }
        await context.close();
      }
    }
  });
});

test("tables keep real semantics: labelled keyboard-focusable scroll regions, column headers, row actions with names", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const audit = await openScreen(browser, base, "/dashboard/audit-logs", { width: 1280, height: 800 });
    await visibleText(audit.page, "Updated MPA record 1");
    const region = audit.page.getByRole("region", { name: /Recent activity/ });
    assert.equal(await region.getAttribute("tabindex"), "0", "the scroll region is reachable by keyboard");
    const table = audit.page.getByRole("table", { name: "Audit log entries" });
    assert.deepEqual((await table.getByRole("columnheader").allTextContents()).map((text) => text.trim()), ["Timestamp", "User", "Action", "Module", "Target", "Status", "Details"]);
    assert.equal(await table.locator("thead th[scope='col']").count(), 7);
    assert.equal(await table.getByRole("button", { name: /View audit entry: Updated MPA record 1/ }).count(), 1, "each row has a named keyboard path to its details");
    await audit.context.close();

    const clients = await openScreen(browser, base, "/dashboard/research-api-access", { width: 1280, height: 800 });
    await visibleText(clients.page, "Client cli1");
    const row = clients.page.locator('[data-research-client="cli1"]');
    assert.equal(await row.getByRole("button", { name: "View" }).count(), 1, "one primary action is visible");
    assert.equal(await row.getByRole("button", { name: "Rotate" }).count(), 0, "secondary actions are not shown as buttons");
    await row.getByRole("button", { name: "More actions for Client cli1" }).click();
    assert.deepEqual((await clients.page.getByRole("menuitem").allInnerTexts()).map((text) => text.trim()), ["Access logs", "Rotate", "Revoke"]);
    assert.equal(await clients.page.getByRole("separator").count() >= 1, true, "Revoke is separated from the other actions");
    await clients.context.close();
  });
});

test("Research Data Requests: a table on desktop, record cards on phones (never both visible)", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const desktop = await openScreen(browser, base, "/dashboard/research-data-requests", { width: 1440, height: 900 });
    await visibleText(desktop.page, "Researcher req1");
    assert.equal(await desktop.page.getByRole("table", { name: "Research data requests" }).isVisible(), true);
    assert.equal(await desktop.page.locator("[data-research-card]").first().isVisible(), false);
    await desktop.context.close();

    const phone = await openScreen(browser, base, "/dashboard/research-data-requests", { width: 390, height: 844 }, true);
    await visibleText(phone.page, "Researcher req1");
    assert.equal(await phone.page.getByRole("table", { name: "Research data requests" }).isVisible(), false);
    const card = phone.page.locator('[data-research-card="req1"]');
    assert.equal(await card.isVisible(), true);
    const box = (await card.boundingBox())!;
    assert.ok(box.x >= 0 && box.x + box.width <= 390, "the card fits the phone width");
    assert.ok((await card.getByRole("button", { name: "Review" }).boundingBox())!.height >= 32, "its action is a real button");
    await phone.context.close();
  });
});

test("large dialogs: a centred panel on desktop and a full-screen sheet on phones, with the footer always on screen", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const [width, height, fullScreen] of [[1366, 768, false], [390, 844, true]] as const) {
      const { page, context } = await openScreen(browser, base, "/dashboard/research-data-requests/req1", { width, height }, width < 800);
      const dialog = page.getByRole("dialog", { name: /Request from Researcher req1/ });
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Approve…" }).waitFor();
      await page.waitForTimeout(500); // let the open animation finish before measuring
      const rect = (await dialog.boundingBox())!;
      if (fullScreen) {
        assert.ok(rect.x <= 0.5 && Math.abs(rect.width - width) <= 1 && Math.abs(rect.height - height) <= 1, `phone: the dialog fills the screen (${JSON.stringify(rect)})`);
      } else {
        assert.ok(rect.width <= 720 + 1 && rect.x > 0 && rect.y > 0, `desktop: centred and at most 720px wide (${JSON.stringify(rect)})`);
      }
      const footer = (await dialog.getByRole("button", { name: "Approve…" }).boundingBox())!;
      assert.ok(footer.y >= 0 && footer.y + footer.height <= height + 1, `${width}: the primary action stays on screen`);
      assert.ok(rect.y + rect.height <= height + 1, `${width}: the dialog never exceeds the viewport`);
      const found = await scanAccessibility(page, { include: '[role="dialog"]' });
      assert.deepEqual(found.map((finding) => `${finding.id}: ${finding.help}`), [], `${width}: dialog accessibility`);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await context.close();
    }
  });
});
