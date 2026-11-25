import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";

import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * The browser tab title always matches the rendered route, set by ONE component (components/DocumentTitle) from lib/documentTitle:
 * direct loads, navigation, Back/Forward, Login, the code stage, a successful sign-in, Logout, the mandatory password change, 404 and access denied.
 * Mocked API.
 */

const SYSTEM = "Puerto Princesa MPA Management System";
const title = (page: string | null) => (page ? `${page} · ${SYSTEM}` : SYSTEM);
const future = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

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

interface Session { loggedIn: boolean; role: "Admin" | "Staff"; mustChangePassword: boolean }

async function openContext(browser: Browser, options: { authenticated?: boolean; role?: "Admin" | "Staff"; mustChangePassword?: boolean } = {}) {
  const session: Session = { loggedIn: options.authenticated ?? false, role: options.role ?? "Admin", mustChangePassword: options.mustChangePassword ?? false };
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  if (options.authenticated) await seedAuthenticatedSession(context, "title-refresh");
  await context.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = { count: 0, next: null, previous: null, results: [] };
    if (url.pathname.endsWith("/auth/refresh/")) { if (session.loggedIn) body = { access: "a", refresh: "title-refresh" }; else { status = 401; body = { detail: "No session." }; } }
    else if (url.pathname.endsWith("/auth/me/")) { if (session.loggedIn) body = { id: "user-1", email: "t@example.test", name: "Title User", role: session.role, status: "active", mustChangePassword: session.mustChangePassword }; else { status = 401; body = { detail: "No session." }; } }
    else if (url.pathname.endsWith("/system-settings/public/")) body = {};
    else if (url.pathname.endsWith("/auth/login/")) body = { challenge_id: "chal-1", purpose: "login_mfa", expires_at: future(600), resend_available_at: future(60) };
    else if (url.pathname.endsWith("/auth/login/verify/")) { session.loggedIn = true; body = { access: "a", refresh: "title-refresh" }; }
    else if (url.pathname.endsWith("/auth/logout/")) { session.loggedIn = false; body = {}; }
    else if (url.pathname.endsWith("/notifications/")) body = { count: 0, next: null, previous: null, results: [], unread_count: 0, unreadCount: 0 };
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  return { context, session };
}

const titleIs = (page: Page, expected: string) => page.waitForFunction((value) => document.title === value, expected, { timeout: 15_000 }).catch(async () => { assert.equal(await page.title(), expected); });
const settle = (page: Page) => page.waitForFunction(() => document.getAnimations().length === 0, undefined, { timeout: 15_000 });

test("public routes: every page has its own title on a direct load, including 404 and access denied", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { context } = await openContext(browser);
    const page = await context.newPage();
    for (const [path, expected] of [
      ["/", title(null)],
      ["/login", title("Management Login")],
      ["/view-map", title("Public Map")],
      ["/researchers", title("Research Data Portal")],
      ["/researchers/request", title("Request Research Access")],
      ["/researchers/data", title("Download Research Data")],
      ["/research/claim", title("Claim Research Access")],
      ["/access-denied", title("Access Denied")],
      ["/no-such-page", title("Page Not Found")],
    ] as const) {
      await page.goto(`${base}${path}`);
      await titleIs(page, expected);
      assert.equal(await page.title(), expected, path);
    }
    await context.close();
  });
});

test("public navigation never leaves the previous title behind: Landing -> Login -> Landing -> Portal -> Request, and Back/Forward", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { context } = await openContext(browser);
    const page = await context.newPage();
    await page.goto(`${base}/`);
    await page.getByRole("heading", { level: 1 }).waitFor();
    await titleIs(page, title(null));
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    await titleIs(page, title("Management Login"));
    await page.getByRole("link", { name: /Back to Home/ }).first().click();
    await titleIs(page, title(null));
    await page.getByRole("link", { name: "Researcher Portal" }).first().click();
    await titleIs(page, title("Research Data Portal"));
    await settle(page);
    await page.evaluate(() => (document.querySelector('a[href="/researchers/request"]') as HTMLElement).click());
    await titleIs(page, title("Request Research Access"));
    await settle(page);
    await page.goBack();
    await titleIs(page, title("Research Data Portal"));
    await page.goBack();
    await titleIs(page, title(null));
    await page.goForward();
    await titleIs(page, title("Research Data Portal"));
    await context.close();
  });
});

test("authenticated pages: every route has its sidebar name on a direct load (Admin)", { timeout: 480_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { context } = await openContext(browser, { authenticated: true, role: "Admin" });
    const page = await context.newPage();
    for (const [path, expected] of [
      ["/dashboard", "Management Overview"], ["/dashboard/notifications", "Notifications"], ["/dashboard/map", "View Map"], ["/dashboard/map/edit", "Map Editor"],
      ["/dashboard/field-incidents", "Field Incident Management"], ["/dashboard/ordinances", "Ordinances"], ["/dashboard/ecosystem", "Ecosystem Inventory"],
      ["/dashboard/effectiveness", "Management Effectiveness"], ["/dashboard/admin-approvals", "Admin Approvals"], ["/dashboard/reports", "Analytics & Reports"],
      ["/dashboard/user-management", "User Management"], ["/dashboard/system-settings", "System Settings"], ["/dashboard/audit-logs", "Audit Logs"],
      ["/dashboard/research-data-requests", "Research Data Requests"], ["/dashboard/research-api-access", "Research API Access"],
    ] as const) {
      await page.goto(`${base}${path}`);
      await titleIs(page, title(expected));
      assert.equal(await page.title(), title(expected), path);
    }
    await context.close();
  });
});

test("authenticated navigation, Back/Forward and Logout: the title follows the page and Logout lands on Management Login", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { context } = await openContext(browser, { authenticated: true, role: "Admin" });
    const page = await context.newPage();
    await page.goto(`${base}/dashboard/effectiveness`);
    await titleIs(page, title("Management Effectiveness"));
    const link = (name: string) => page.locator('nav[aria-label="Main navigation"]').getByRole("link", { name, exact: true });
    await link("Notifications").click();
    await titleIs(page, title("Notifications"));
    await settle(page);
    await link("Ordinances").click();
    await titleIs(page, title("Ordinances"));
    await page.goBack();
    await titleIs(page, title("Notifications"));
    await page.goBack();
    await titleIs(page, title("Management Effectiveness"));
    await page.goForward();
    await titleIs(page, title("Notifications"));
    // Logout from a page whose title is NOT the login title: the tab must change to Management Login
    await page.goto(`${base}/dashboard/effectiveness`);
    await titleIs(page, title("Management Effectiveness"));
    await page.getByRole("button", { name: /Account:/ }).click();
    await page.getByRole("menuitem", { name: /Log out/ }).click();
    await page.getByRole("alertdialog", { name: "Are you sure you want to log out?" }).getByRole("button", { name: "Log Out" }).click();
    await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
    await titleIs(page, title("Management Login"));
    assert.equal(await page.title(), title("Management Login"), "the outgoing page's title did not survive the logout");
    await context.close();
  });
});

test("sign-in: the code stage keeps Management Login, a successful sign-in switches to the dashboard title; a required password change has its own title", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    for (const mustChangePassword of [false, true]) {
      const { context } = await openContext(browser, { role: "Staff", mustChangePassword });
      const page = await context.newPage();
      await page.goto(`${base}/login`);
      await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
      await titleIs(page, title("Management Login"));
      await page.getByLabel("Email Address").fill("t@example.test");
      await page.getByLabel("Password", { exact: true }).fill("secret-pass");
      await page.getByLabel(/I agree to the/).check();
      await page.getByRole("button", { name: "Log in", exact: true }).click();
      await page.getByRole("heading", { level: 1, name: "Verify your login" }).waitFor();
      assert.equal(await page.title(), title("Management Login"), "the code stage is still the Management Login page");
      await page.locator("#login-otp").fill("123456");
      await page.getByRole("button", { name: "Verify and Log In" }).click();
      if (mustChangePassword) {
        await page.waitForURL("**/password-change");
        await titleIs(page, title("Change Password"));
      } else {
        await page.waitForURL("**/dashboard");
        await titleIs(page, title("Staff Overview"));
      }
      await context.close();
    }
  });
});

test("access denied: a Staff account opening an Admin-only page lands on Access Denied with that title", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { context } = await openContext(browser, { authenticated: true, role: "Staff" });
    const page = await context.newPage();
    await page.goto(`${base}/dashboard/user-management`);
    await page.waitForURL("**/access-denied");
    await titleIs(page, title("Access Denied"));
    await context.close();
  });
});
