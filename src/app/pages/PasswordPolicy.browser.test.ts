import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Password policy feedback in the three places a NEW password is chosen: Profile (change password), Add User (initial password) and
 * Reset password (temporary password). The API is mocked; the point is what the person sees and that nothing is sent for a password
 * that breaks the rules. Existing-account login is not touched by the policy (covered by the backend tests).
 */

const HINT = /8 to 64 characters with at least one number and one special character/;
const USERS = [
  { userId: "me", email: "me@example.test", displayName: "Test Admin", emailVerified: true, emailVerifiedAt: "2026-01-01T00:00:00Z", role: "admin", status: "active", lastLoginAt: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { userId: "staff-1", email: "staff-1@example.test", displayName: "Field Staff", emailVerified: true, emailVerifiedAt: "2026-01-01T00:00:00Z", role: "staff", status: "active", lastLoginAt: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
];

async function withApp(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    await fn({ browser, base: `http://127.0.0.1:${address.port}` });
  } finally {
    await browser?.close();
    await vite.close();
  }
}

interface Posted { method: string; path: string; body: Record<string, unknown> }

async function open(browser: Browser, base: string, path: string, options: { rejectAs?: string } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await seedAuthenticatedSession(context, "pw-policy-refresh");
  const page = await context.newPage();
  const posted: Posted[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const apiPath = new URL(request.url()).pathname.replace(/^.*\/api\/v1/, "");
    const method = request.method();
    let status = 200;
    let body: unknown = { detail: "Not found." };
    if (apiPath === "/auth/refresh/") body = { access: "a", refresh: "pw-policy-refresh" };
    else if (apiPath === "/auth/me/") body = { id: "me", email: "me@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (apiPath === "/notifications/") body = { count: 0, next: null, previous: null, results: [], unread_count: 0, unreadCount: 0 };
    else if (apiPath === "/auth/users/" && method === "GET") body = { count: USERS.length, next: null, previous: null, results: USERS };
    else if (method === "POST" && (apiPath === "/auth/users/" || apiPath === "/auth/change-password/" || /reset-password\/$/.test(apiPath))) {
      posted.push({ method, path: apiPath, body: JSON.parse(request.postData() ?? "{}") as Record<string, unknown> });
      if (options.rejectAs) { status = 400; body = { detail: [options.rejectAs] }; }
      else if (apiPath === "/auth/users/") { status = 201; body = { ...USERS[1], userId: "new-user", displayName: "New Person", email: "new@example.test" }; }
      else if (apiPath === "/auth/change-password/") body = { id: "me", email: "me@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
      else body = USERS[1];
    } else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  return { page, context, posted };
}

const alertText = (page: Page) => page.getByRole("alert").first().innerText();

test("Profile: change password shows the rules, gives specific feedback and sends nothing for a non-compliant password", { timeout: 120_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, posted } = await open(browser, base, "/dashboard/profile");
    await page.getByLabel(/^New password/).waitFor();
    assert.match(await page.locator("#new-password-hint").innerText(), HINT, "the rules are visible next to the field");
    const fill = async (current: string, next: string) => {
      await page.getByLabel(/^Current password/).fill(current);
      await page.getByLabel(/^New password/).fill(next);
      await page.getByLabel(/^Confirm new password/).fill(next);
      await page.getByRole("button", { name: "Change password" }).click();
    };
    await fill("whatever-old-1!", "abcdefgh!");
    await page.getByRole("alert").filter({ hasText: "at least one number" }).waitFor();
    await fill("whatever-old-1!", "abcdefgh1");
    await page.getByRole("alert").filter({ hasText: "special character" }).waitFor();
    await fill("whatever-old-1!", "a1!" + "x".repeat(62));
    await page.getByRole("alert").filter({ hasText: "64 characters or fewer" }).waitFor();
    assert.equal(posted.length, 0, "no request was sent for any non-compliant password");
    await fill("whatever-old-1!", "Fresh-Start-2026!");
    await page.waitForURL("**/login", { timeout: 15_000 });
    assert.equal(posted.length, 1);
    assert.deepEqual(posted[0].body, { current_password: "whatever-old-1!", new_password: "Fresh-Start-2026!", confirm_new_password: "Fresh-Start-2026!" });
    await context.close();
  });
});

test("Profile: a rejection from the server (for example a common password) is shown in plain words", { timeout: 120_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, posted } = await open(browser, base, "/dashboard/profile", { rejectAs: "This password is too common." });
    await page.getByLabel(/^New password/).waitFor();
    await page.getByLabel(/^Current password/).fill("whatever-old-1!");
    await page.getByLabel(/^New password/).fill("p@ssw0rd");
    await page.getByLabel(/^Confirm new password/).fill("p@ssw0rd");
    await page.getByRole("button", { name: "Change password" }).click();
    await page.getByRole("alert").filter({ hasText: "This password is too common." }).first().waitFor();
    assert.equal(posted.length, 1, "the browser cannot know a password is common; the server decides");
    assert.doesNotMatch(await alertText(page), /HTTP 400|could not be completed/);
    assert.match(page.url(), /\/dashboard\/profile/, "the person stays on the form to choose another password");
    await context.close();
  });
});

test("User Management: Add User and Reset password enforce the same rules and show the same guidance", { timeout: 150_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, posted } = await open(browser, base, "/dashboard/user-management");
    await page.getByText("Field Staff").first().waitFor();
    const dialog = page.getByRole("dialog");

    // Add User (Staff)
    await page.getByRole("button", { name: "Add User" }).click();
    await dialog.waitFor();
    assert.match(await dialog.locator("#initial-password-hint").innerText(), HINT);
    await dialog.getByLabel(/^Display name/).fill("New Person");
    await dialog.getByLabel(/^Email/).fill("new@example.test");
    for (const [weak, message] of [["abcdefgh!", "at least one number"], ["abcdefgh1", "special character"], ["a1!" + "x".repeat(62), "64 characters or fewer"]] as const) {
      await dialog.getByLabel(/^Initial password/).fill(weak);
      await dialog.getByRole("button", { name: "Create account" }).click();
      await dialog.getByRole("alert").filter({ hasText: message }).waitFor();
    }
    assert.equal(posted.length, 0, "nothing sent for a non-compliant initial password");
    await dialog.getByLabel(/^Initial password/).fill("Fresh-Start-2026!");
    await dialog.getByRole("button", { name: "Create account" }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(posted.length, 1);
    assert.equal(posted[0].body.initial_password, "Fresh-Start-2026!");

    // Reset password (Staff target)
    await page.getByRole("button", { name: "More actions for Field Staff" }).click();
    await page.getByRole("menuitem", { name: "Reset password", exact: true }).click();
    await dialog.waitFor();
    assert.match(await dialog.locator("#temporary-password-hint").innerText(), HINT);
    for (const [weak, message] of [["abcdefgh!", "at least one number"], ["abcdefgh1", "special character"]] as const) {
      await dialog.getByLabel(/^Temporary password/).fill(weak);
      await dialog.getByLabel(/^Confirm temporary password/).fill(weak);
      await dialog.getByRole("button", { name: "Reset password" }).click();
      await dialog.getByRole("alert").filter({ hasText: message }).waitFor();
    }
    assert.equal(posted.length, 1, "nothing sent for a non-compliant temporary password");
    await dialog.getByLabel(/^Temporary password/).fill("Temp-Reset-9!k");
    await dialog.getByLabel(/^Confirm temporary password/).fill("Temp-Reset-9!k");
    await dialog.getByRole("button", { name: "Reset password" }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(posted.length, 2);
    assert.equal(posted[1].body.temporary_password, "Temp-Reset-9!k");
    await context.close();
  });
});

test("the password forms fit a phone without horizontal scroll", { timeout: 120_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await seedAuthenticatedSession(context, "pw-policy-refresh");
    const page = await context.newPage();
    await page.route("**/api/v1/**", async (route) => {
      const apiPath = new URL(route.request().url()).pathname.replace(/^.*\/api\/v1/, "");
      const body = apiPath === "/auth/refresh/" ? { access: "a", refresh: "pw-policy-refresh" }
        : apiPath === "/auth/me/" ? { id: "me", email: "me@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false }
          : apiPath === "/notifications/" ? { count: 0, next: null, previous: null, results: [], unread_count: 0, unreadCount: 0 } : { detail: "Not found." };
      await route.fulfill({ status: body.detail ? 404 : 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    await page.goto(`${base}/dashboard/profile`);
    await page.locator("#new-password-hint").waitFor();
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
    await context.close();
  });
});
