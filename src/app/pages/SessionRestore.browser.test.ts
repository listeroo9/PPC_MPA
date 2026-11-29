import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { REFRESH_TOKEN_STORAGE_KEY, WELCOME_SEEN_STORAGE_KEY } from "../api/tokenStore.ts";
import { scanAccessibility } from "../test-utils/axe.ts";

/**
 * Restoring a saved session on page load (AuthContext + ProtectedRoute) when the server is temporarily unreachable, failing or
 * throttling. MOCKED API: every failure here (503, 429, refused connection) is simulated with page.route; the live-backend
 * checks of the same behaviour are run separately. The refresh token is seeded ONCE (not on every load, unlike
 * test-utils/authSession.ts) so a test can see whether a reload cleared it.
 *
 *   node --test --experimental-strip-types src/app/pages/SessionRestore.browser.test.ts
 */

type RefreshMode = "ok" | 401 | 429 | 503 | "network";
type MeMode = "ok" | 503 | "inactive";

interface MockApi { refreshMode: RefreshMode; meMode: MeMode; refreshCalls: number[]; meCalls: number; issued: number }

const SEEDED = "seeded-refresh";
const UNAVAILABLE = "We can’t reach the server right now.";
const MAIN_NAV = 'nav[aria-label="Main navigation"]';

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

async function openApp(browser: Browser, base: string, initial: Partial<MockApi>, options: { width?: number; theme?: "light" | "dark" } = {}) {
  const api: MockApi = { refreshMode: "ok", meMode: "ok", refreshCalls: [], meCalls: 0, issued: 0, ...initial };
  const context: BrowserContext = await browser.newContext({ viewport: { width: options.width ?? 1280, height: 800 } });
  await context.addInitScript(({ welcomeKey, theme }) => {
    try {
      sessionStorage.setItem(welcomeKey, "1");
      if (theme) localStorage.setItem("mpa-theme", theme);
    } catch { /* ignore */ }
  }, { welcomeKey: WELCOME_SEEN_STORAGE_KEY, theme: options.theme ?? null });
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      route.fulfill({ status, contentType: "application/json", headers, body: JSON.stringify(body) });
    if (url.pathname.endsWith("/auth/refresh/")) {
      api.refreshCalls.push(Date.now());
      if (api.refreshMode === "network") return route.abort("connectionrefused");
      if (api.refreshMode === 503) return json(503, { detail: "Service temporarily unavailable." });
      // cross-origin, so Retry-After is readable only when exposed, exactly as the backend does (CORS_EXPOSE_HEADERS)
      if (api.refreshMode === 429) return json(429, { detail: "Request was throttled." }, { "retry-after": "3", "access-control-expose-headers": "Retry-After" });
      if (api.refreshMode === 401) return json(401, { detail: "Invalid refresh token." });
      api.issued += 1;
      return json(200, { access: `access-${api.issued}`, refresh: `refresh-${api.issued}` });
    }
    if (url.pathname.endsWith("/auth/me/")) {
      api.meCalls += 1;
      if (api.meMode === 503) return json(503, { detail: "Service temporarily unavailable." });
      return json(200, { id: "user-1", email: "staff@example.test", name: "Test Staff", role: "Staff", status: api.meMode === "inactive" ? "inactive" : "active", mustChangePassword: false });
    }
    if (url.pathname.endsWith("/notifications/")) return json(200, { count: 0, next: null, previous: null, results: [], unread_count: 0, unreadCount: 0 });
    if (url.pathname.endsWith("/mpas/") || url.pathname.endsWith("/approvals/")) return json(200, { count: 0, next: null, previous: null, results: [] });
    return json(404, { detail: "Not found." });
  });
  // seed the saved session once (same-tab state), then open the protected screen
  await page.goto(`${base}/`);
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: REFRESH_TOKEN_STORAGE_KEY, value: SEEDED });
  await page.goto(`${base}/dashboard`);
  return { page, context, api };
}

const storedRefresh = (page: Page) => page.evaluate((key) => localStorage.getItem(key), REFRESH_TOKEN_STORAGE_KEY);
const path = (page: Page) => page.evaluate(() => location.pathname);
async function assertNoProtectedContent(page: Page) {
  assert.equal(await page.locator("#app-main").count(), 0, "the dashboard shell must not render");
  assert.equal(await page.locator(MAIN_NAV).count(), 0, "the dashboard navigation must not render");
}

let vite: ViteDevServer;
let base: string;
let browser: Browser;

test.before(async () => {
  ({ vite, base } = await startServer());
  browser = await chromium.launch({ headless: true });
  // warm the module graph so the first test does not pay for a cold Vite transform
  const { context } = await openApp(browser, base, {});
  await context.close();
});
test.after(async () => {
  await browser?.close();
  await vite?.close();
});

test("normal same-tab restore: reload keeps the session and opens the dashboard", async () => {
  const { page, context } = await openApp(browser, base, {});
  try {
    await page.locator(MAIN_NAV).waitFor();
    await page.reload();
    await page.locator(MAIN_NAV).waitFor();
    assert.equal(await path(page), "/dashboard");
    assert.equal(await storedRefresh(page), "refresh-2");
  } finally { await context.close(); }
});

test("reload during a refresh 503 keeps the saved session, shows no protected content, and Try again recovers", async () => {
  const { page, context, api } = await openApp(browser, base, { refreshMode: 503 });
  try {
    await page.getByText(UNAVAILABLE).waitFor();
    assert.equal(await storedRefresh(page), SEEDED);
    await assertNoProtectedContent(page);
    await page.getByText("Your sign-in information is still saved in this browser. The system will attempt to restore your session when the connection becomes available.", { exact: true }).waitFor();
    assert.equal(await page.getByText("saved in this tab").count(), 0);
    // a reload while the server is still failing: still kept, still no dashboard
    await page.reload();
    await page.getByText(UNAVAILABLE).waitFor();
    assert.equal(await storedRefresh(page), SEEDED);
    assert.equal(await path(page), "/dashboard");
    await assertNoProtectedContent(page);
    assert.equal(api.refreshCalls.length, 2, "one refresh per load, no burst");
    api.refreshMode = "ok";
    await page.getByRole("button", { name: "Try again" }).click();
    await page.locator(MAIN_NAV).waitFor();
    assert.equal(await path(page), "/dashboard");
    assert.equal(await storedRefresh(page), "refresh-1");
  } finally { await context.close(); }
});

test("a refused connection keeps the session and the automatic retry recovers without user action", async () => {
  const { page, context, api } = await openApp(browser, base, { refreshMode: "network" });
  try {
    await page.getByText(UNAVAILABLE).waitFor();
    assert.equal(await storedRefresh(page), SEEDED);
    await assertNoProtectedContent(page);
    api.refreshMode = "ok";
    await page.locator(MAIN_NAV).waitFor({ timeout: 9_000 }); // first automatic retry is scheduled at 5s
    const gap = api.refreshCalls[1] - api.refreshCalls[0];
    assert.equal(api.refreshCalls.length, 2);
    assert.ok(gap >= 4_500, `automatic retry waited ${gap}ms`);
    assert.equal(await storedRefresh(page), "refresh-1");
  } finally { await context.close(); }
});

test("refresh succeeds but the account check fails: the NEW token is kept and the retry does not rotate again", async () => {
  const { page, context, api } = await openApp(browser, base, { meMode: 503 });
  try {
    await page.getByText(UNAVAILABLE).waitFor();
    assert.equal(await storedRefresh(page), "refresh-1", "the rotated refresh token is preserved");
    await assertNoProtectedContent(page);
    api.meMode = "ok";
    await page.getByRole("button", { name: "Try again" }).click();
    await page.locator(MAIN_NAV).waitFor();
    assert.equal(api.refreshCalls.length, 1, "the retry repeated only the account check");
    assert.ok(api.meCalls >= 2);
    assert.equal(await storedRefresh(page), "refresh-1");
  } finally { await context.close(); }
});

test("a throttled refresh (429 + Retry-After) is not retried before the server-requested wait", async () => {
  const { page, context, api } = await openApp(browser, base, { refreshMode: 429 });
  try {
    await page.getByText("The server is busy right now.").waitFor();
    assert.equal(await storedRefresh(page), SEEDED);
    await page.getByRole("button", { name: "Try again" }).click();
    await page.waitForTimeout(1_500);
    assert.equal(api.refreshCalls.length, 1, "Try again inside the Retry-After window waits instead of calling");
    api.refreshMode = "ok";
    await page.locator(MAIN_NAV).waitFor({ timeout: 6_000 });
    const gap = api.refreshCalls[1] - api.refreshCalls[0];
    assert.ok(gap >= 2_800, `retried after ${gap}ms`);
  } finally { await context.close(); }
});

test("definitive failures still end the session: refused refresh and inactive account go to sign-in", async (t) => {
  for (const [name, initial] of [["refresh 401", { refreshMode: 401 }], ["inactive account", { meMode: "inactive" }]] as const) {
    await t.test(name, async () => {
      const { page, context } = await openApp(browser, base, initial);
      try {
        await page.waitForURL(/\/login$/);
        assert.equal(await storedRefresh(page), null);
        assert.equal(await page.getByText(UNAVAILABLE).count(), 0);
      } finally { await context.close(); }
    });
  }
});

test("Sign in again drops the saved session on this device and opens sign-in", async () => {
  const { page, context, api } = await openApp(browser, base, { refreshMode: 503 });
  try {
    await page.getByText(UNAVAILABLE).waitFor();
    await page.getByRole("button", { name: "Sign in again" }).click();
    await page.waitForURL(/\/login$/);
    assert.equal(await storedRefresh(page), null);
    const calls = api.refreshCalls.length;
    await page.waitForTimeout(6_000); // past the first automatic retry: it was cancelled
    assert.equal(api.refreshCalls.length, calls);
  } finally { await context.close(); }
});

test("the unavailable screen is accessible in Dark and Light and fits a phone width", async (t) => {
  for (const theme of ["dark", "light"] as const) {
    await t.test(theme, async () => {
      const { page, context } = await openApp(browser, base, { refreshMode: 503 }, { width: 360, theme });
      try {
        await page.getByText(UNAVAILABLE).waitFor();
        await page.waitForTimeout(300); // the alert's entry motion
        assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-theme")), theme);
        const findings = await scanAccessibility(page);
        assert.deepEqual(findings, [], JSON.stringify(findings, null, 2));
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 0, `horizontal overflow ${overflow}px`);
      } finally { await context.close(); }
    });
  }
});
