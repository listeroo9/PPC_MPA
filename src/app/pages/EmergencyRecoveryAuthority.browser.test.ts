import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Emergency Recover Admin dialog + Protected Authority. The API is mocked (no real recovery key, accounts or backend); the mock
 * follows the verified contract: current_password + recovery_key + confirm_target + authority_code, 403 {detail, code}.
 */

const PASSWORD = "Holder-pass-1";
const RECOVERY_KEY = "offline-recovery-key-123";
const GOOD_CODE = "123456";
const TEMP = "Temp-generated-once-9";

function admin(userId: string, displayName: string) {
  return { userId, email: `${userId}@example.test`, displayName, emailVerified: true, emailVerifiedAt: "2026-01-01T00:00:00Z", role: "admin", status: "active", lastLoginAt: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" };
}
const USERS = [admin("me", "Test Holder"), admin("admin-2", "Other Admin")];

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

interface Options { authority: "none" | "active"; unconfigured?: boolean; viewport?: { width: number; height: number } }

async function open(browser: Browser, base: string, options: Options) {
  const context = await browser.newContext({ viewport: options.viewport ?? { width: 1280, height: 900 } });
  await seedAuthenticatedSession(context, "emergency-refresh");
  const page = await context.newPage();
  const posts: Array<Record<string, unknown>> = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^.*\/api\/v1/, "");
    let status = 200;
    let body: unknown = { detail: "Not found." };
    if (path === "/auth/refresh/") body = { access: "a", refresh: "emergency-refresh" };
    else if (path === "/auth/me/") body = { id: "me", email: "me@example.test", name: "Test Holder", role: "Admin", status: "active", mustChangePassword: false, authority: options.authority };
    else if (path === "/notifications/") body = { count: 0, next: null, previous: null, results: [], unread_count: 0, unreadCount: 0 };
    else if (path === "/auth/users/") body = { count: USERS.length, next: null, previous: null, results: USERS };
    else if (/emergency-recover\/$/.test(path)) {
      const payload = JSON.parse(request.postData() ?? "{}") as Record<string, unknown>;
      posts.push(payload);
      if (options.unconfigured) { status = 400; body = { detail: "Emergency recovery is unavailable." }; }
      else if (options.authority !== "active") { status = 403; body = { detail: "This action requires Protected Authority verification.", code: "protected_authority_required" }; }
      else if (payload.authority_code !== GOOD_CODE || payload.current_password !== PASSWORD) { status = 403; body = { detail: "Protected Authority verification failed.", code: "protected_authority_verification_failed" }; }
      else if (payload.recovery_key !== RECOVERY_KEY) { status = 400; body = { detail: "Emergency recovery credentials are invalid." }; }
      else body = { detail: "Emergency recovery completed. The target account remains suspended.", target: { ...USERS[1], status: "suspended" }, temporary_password: TEMP };
    } else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/user-management`);
  await page.getByText("Other Admin").first().waitFor();
  return { page, context, posts };
}

const dialog = (page: Page) => page.getByRole("dialog");
const passwordField = (page: Page) => dialog(page).getByLabel(/^Current Admin password/);
const keyField = (page: Page) => dialog(page).getByLabel(/^Emergency Recovery Key/);
const codeField = (page: Page) => dialog(page).getByLabel(/^6-digit authenticator code/);
const submit = (page: Page) => dialog(page).getByRole("button", { name: "Suspend and recover Admin" });

async function openRecovery(page: Page) {
  await page.getByRole("button", { name: "More actions for Other Admin" }).click();
  await page.getByRole("menuitem", { name: "Emergency recover Admin" }).click();
  await dialog(page).waitFor();
}
async function fillAll(page: Page, code = GOOD_CODE, key = RECOVERY_KEY) {
  await passwordField(page).fill(PASSWORD);
  await keyField(page).fill(key);
  await codeField(page).fill(code);
  await dialog(page).getByRole("checkbox").check();
}
const storedText = (page: Page) => page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));

test("a holder recovers an Admin with password, recovery key, authenticator code and confirmation; fields are cleared afterwards", { timeout: 180_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, posts } = await open(browser, base, { authority: "active" });
    await openRecovery(page);
    assert.equal(await dialog(page).getByLabel(/^Your password/).count(), 0, "the dialog keeps its single existing password field");
    assert.equal(await submit(page).isDisabled(), true, "disabled until confirmed");

    // wrong code first: clear message, everything sensitive cleared, dialog stays open
    await fillAll(page, "000000");
    await submit(page).click();
    await dialog(page).getByRole("alert").filter({ hasText: "wasn't accepted" }).waitFor();
    assert.equal(await passwordField(page).inputValue(), "");
    assert.equal(await keyField(page).inputValue(), "");
    assert.equal(await codeField(page).inputValue(), "");
    assert.equal(await dialog(page).getByRole("checkbox").isChecked(), false);

    await fillAll(page);
    await submit(page).click();
    await page.getByText("Temporary password generated").waitFor();
    assert.deepEqual(posts.at(-1), { current_password: PASSWORD, recovery_key: RECOVERY_KEY, confirm_target: true, authority_code: GOOD_CODE });
    assert.ok((await dialog(page).innerText()).includes(TEMP), "the one-time result still appears");

    await dialog(page).getByRole("checkbox").check();
    await dialog(page).getByRole("button", { name: "Done" }).click();
    await dialog(page).waitFor({ state: "hidden" });
    await openRecovery(page);
    assert.equal(await passwordField(page).inputValue(), "", "reopening shows empty credentials");
    assert.equal(await codeField(page).inputValue(), "");

    const stored = await storedText(page);
    for (const sensitive of [PASSWORD, RECOVERY_KEY, GOOD_CODE, TEMP]) assert.ok(!stored.includes(sensitive), `${sensitive} must not be in browser storage`);
    await context.close();
  });
});

test("an ordinary Admin cannot perform emergency recovery and nothing is sent", { timeout: 120_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, posts } = await open(browser, base, { authority: "none" });
    await openRecovery(page);
    await dialog(page).locator("[data-authority-notice]").waitFor();
    assert.match(await dialog(page).innerText(), /Protected Authority required/);
    assert.equal(await codeField(page).count(), 0);
    await passwordField(page).fill(PASSWORD);
    await keyField(page).fill(RECOVERY_KEY);
    await dialog(page).getByRole("checkbox").check();
    assert.equal(await submit(page).isDisabled(), true, "even fully filled and confirmed, an ordinary Admin cannot submit");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Continue Editing" }).or(page.getByRole("button", { name: "Discard" })).first().click().catch(() => undefined);
    assert.equal(posts.length, 0);
    await context.close();
  });
});

test("a missing recovery key is explained, cancelling asks before discarding and sends nothing", { timeout: 180_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    let s = await open(browser, base, { authority: "active", unconfigured: true });
    await openRecovery(s.page);
    await fillAll(s.page);
    await submit(s.page).click();
    await dialog(s.page).getByRole("alert").filter({ hasText: "no usable recovery key is configured" }).waitFor();
    assert.equal(await passwordField(s.page).inputValue(), "", "failure clears the credentials");
    await s.context.close();

    s = await open(browser, base, { authority: "active" });
    await openRecovery(s.page);
    await passwordField(s.page).fill(PASSWORD);
    await codeField(s.page).fill(GOOD_CODE);
    await dialog(s.page).getByRole("button", { name: "Cancel" }).click();
    await s.page.getByRole("button", { name: "Discard" }).click();
    await dialog(s.page).waitFor({ state: "hidden" });
    await openRecovery(s.page);
    assert.equal(await passwordField(s.page).inputValue(), "");
    assert.equal(await codeField(s.page).inputValue(), "");
    assert.equal(s.posts.length, 0, "cancelling sends nothing");
    await s.context.close();
  });
});

test("the emergency dialog fits a phone", { timeout: 120_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, { authority: "active", viewport: { width: 390, height: 844 } });
    await openRecovery(page);
    await codeField(page).waitFor();
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
    const box = await dialog(page).boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 391);
    await context.close();
  });
});
