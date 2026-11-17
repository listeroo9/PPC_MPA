import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Scroll ownership: on ordinary authenticated screens `main#app-main` is the ONLY page-level vertical scroller. The document never
 * scrolls (no second scrollbar, nothing out of bounds), no page wrapper adds another vertical scroll region, and the page ends cleanly.
 * Intentional internal scrollers (sheet and dialog bodies, MEAT tabs, the sidebar nav) are kept.
 */

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn({ browser, base: `http://127.0.0.1:${address.port}` }); } finally { await browser.close(); await vite.close(); }
}

const list = (results: unknown[], extra = {}) => ({ count: results.length, next: null, previous: null, results, ...extra });
const notification = (n: number) => ({ id: `n-${n}`, userId: "user-1", type: "approval_submitted", title: `Approval request ${n}`, message: "A Staff member submitted a request for review.", rejectionReason: null, read: n % 2 === 0, createdAt: "2026-11-09T01:00:00Z", readAt: null, requestId: null, mpaId: null, mpaName: null, ordinanceId: null, ordinanceNumber: null, spatialComponentId: null, boundaryVersionId: null, entityId: `ap-${n}` });
const audit = (n: number) => ({ id: `log-${n}`, timestamp: "2026-11-01T10:00:00Z", user: "admin@example.test", role: "admin", action: `Updated MPA record ${n}`, target: `Reef ${n}`, mpaId: null, mpaName: null, details: "Changed the lifecycle status.", status: "success", ipAddress: "10.0.0.9", device: "Desktop", browser: "Chrome", severity: "info", module: "MPA System" });

async function open(browser: Browser, base: string, route: string, size: { width: number; height: number }) {
  const context = await browser.newContext({ viewport: size, hasTouch: size.width < 1000 });
  await seedAuthenticatedSession(context, "scroll-refresh");
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (r) => {
    const url = new URL(r.request().url());
    let body: unknown = list([]);
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "scroll-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/notifications/")) body = list(Array.from({ length: 25 }, (_, i) => notification(i + 1)), { unread_count: 12 });
    else if (url.pathname.endsWith("/audit-logs/")) body = list(Array.from({ length: 25 }, (_, i) => audit(i + 1)));
    else if (url.pathname.includes("system-settings")) body = {};
    await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/${route}`);
  await page.locator("main#app-main").waitFor();
  await page.locator("[data-route-content]").first().waitFor();
  await page.waitForTimeout(1500);
  return { page, context };
}

const ROUTES = [
  "notifications", "audit-logs", "user-management", "effectiveness", "research-data-requests", "research-api-access", "system-settings", "",
  "ordinances", "field-incidents", "admin-approvals", "ecosystem", "reports", "profile", "field-incident-log", "map",
];
const SIZES = [{ width: 1366, height: 768 }, { width: 390, height: 844 }];

/** Vertical scrollers that are really overflowing INSIDE the page (main's descendants), other than dialog and sheet bodies. The sidebar nav is outside main and keeps its own scroll. */
const extraScrollers = (page: Page) => page.evaluate(() => {
  const found: string[] = [];
  for (const element of document.querySelectorAll<HTMLElement>("#app-main *")) {
    if (element.closest("[data-slot=sheet-content], [data-slot=dialog-content], [role=dialog]")) continue;
    const style = getComputedStyle(element);
    if (/(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1 && element.clientHeight > 0 && style.display !== "none") found.push(`${element.tagName.toLowerCase()}.${String(element.getAttribute("class") ?? "").slice(0, 60)} ${element.clientHeight}/${element.scrollHeight}`);
  }
  return found;
});

test("every authenticated screen: the document never scrolls, main is the only vertical scroller, and the page ends cleanly", { timeout: 900_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const size of SIZES) {
      for (const route of ROUTES) {
        const { page, context } = await open(browser, base, route, size);
        const label = `/${route} @ ${size.width}`;
        const doc = await page.evaluate(() => ({ scroll: document.documentElement.scrollHeight, inner: window.innerHeight }));
        assert.ok(doc.scroll <= doc.inner + 1, `${label}: the document is ${doc.scroll}px in a ${doc.inner}px window (a second page scrollbar)`);
        await page.evaluate(() => window.scrollTo(0, 99_999));
        assert.equal(await page.evaluate(() => window.scrollY), 0, `${label}: the window cannot be scrolled out of bounds`);
        assert.deepEqual(await extraScrollers(page), [], `${label}: no other vertical scroll region`);
        const main = await page.evaluate(() => { const m = document.querySelector<HTMLElement>("#app-main")!; m.scrollTop = m.scrollHeight; return { top: m.scrollTop, client: m.clientHeight, height: m.scrollHeight }; });
        assert.ok(Math.abs(main.top + main.client - main.height) <= 1, `${label}: main reaches its real bottom`);
        const stageBottom = await page.evaluate(() => { const stage = document.querySelector<HTMLElement>(".route-stage")!; return stage.getBoundingClientRect().bottom - document.querySelector<HTMLElement>("#app-main")!.getBoundingClientRect().bottom; });
        assert.ok(stageBottom <= 1, `${label}: nothing hangs below the bottom of the scroll area (${stageBottom}px)`);
        await context.close();
      }
    }
  });
});

test("audit logs with many rows: the per-row sr-only text no longer makes the page scroll twice; the detail sheet keeps its own scroll", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const size of SIZES) {
      const { page, context } = await open(browser, base, "audit-logs", size);
      const m = await page.evaluate(() => { const el = document.querySelector<HTMLElement>("#app-main")!; return { client: el.clientHeight, height: el.scrollHeight }; });
      assert.ok(m.height > m.client, `${size.width}: the table is taller than the viewport, so main scrolls`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), `${size.width}: and only main does`);
      await page.getByRole("button", { name: /View audit entry: Updated MPA record 1$/ }).first().click();
      const sheetBody = page.locator("[data-slot=sheet-content] .overflow-y-auto").first();
      await sheetBody.waitFor();
      assert.equal(await sheetBody.evaluate((element) => getComputedStyle(element).overflowY), "auto", `${size.width}: the sheet body is an intentional internal scroller`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), `${size.width}: opening the sheet does not make the document scroll`);
      await context.close();
    }
  });
});

test("the shell is the containing block for absolute content (the root cause), and intentional internal scrollers are still declared", () => {
  const layout = readFileSync(new URL("../layouts/RootLayout.tsx", import.meta.url), "utf8");
  assert.match(layout, /className="mpa-shell relative flex h-dvh/, "the shell is positioned: its overflow-hidden clips absolutely positioned children (sr-only text) instead of letting them extend the document");
  assert.match(layout, /<main id="app-main"[^>]*className="(?:shell-main )?relative [^"]*overflow-y-auto/, "main is the positioned scroll container, so such children scroll with it");
  assert.match(readFileSync(new URL("./ManagementEffectiveness.tsx", import.meta.url), "utf8"), /TabsContent value="results" className="min-h-0 flex-1 overflow-y-auto/, "MEAT keeps its internal scroll");
  assert.match(readFileSync(new URL("../components/ui/dialog.tsx", import.meta.url), "utf8"), /overflow-y-auto/, "dialogs keep their internal scroll");
});
