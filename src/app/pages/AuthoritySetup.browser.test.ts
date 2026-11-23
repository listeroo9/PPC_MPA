import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Protected Authority enrollment card on the Profile page. The API is mocked (no real backend, secrets or accounts):
 * success, wrong code / password, throttling, unavailable service, expired enrollment, who sees the card, phone layout, and
 * that no code or secret reaches browser storage.
 */

const SECRET = "JBSWY3DPEHPK3PXP";
const PASSWORD = "Correct-horse-1";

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

interface Mock {
  role?: "Admin" | "Staff";
  authority?: "none" | "pending" | "active";
  status?: { pending: boolean };
  challenge?: { status: number; headers?: Record<string, string> };
  begin?: { status: number };
  confirm?: { status: number };
}

async function open(browser: Browser, base: string, mock: Mock, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport });
  await seedAuthenticatedSession(context, "authority-test-refresh");
  const page = await context.newPage();
  const state = { authority: mock.authority ?? "pending", calls: [] as string[], bodies: {} as Record<string, unknown> };
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api\/v1/, "");
    let status = 200;
    let headers: Record<string, string> = {};
    let body: unknown = { detail: "Not found." };
    state.calls.push(`${route.request().method()} ${path}`);
    const post = route.request().postData();
    if (post) state.bodies[path] = JSON.parse(post);
    if (path === "/auth/refresh/") body = { access: "a", refresh: "authority-test-refresh" };
    else if (path === "/auth/me/") body = { id: "u1", email: "admin@example.test", name: "Test Admin", role: mock.role ?? "Admin", status: "active", mustChangePassword: false, authority: state.authority };
    else if (path === "/notifications/") body = { count: 0, next: null, previous: null, results: [], unread_count: 0, unreadCount: 0 };
    else if (path === "/auth/authority/enrollment/") body = { pending: mock.status?.pending ?? true, deadline: "2030-01-01T00:00:00Z" };
    else if (path === "/auth/authority/enrollment/challenge/") {
      status = mock.challenge?.status ?? 201;
      headers = { "Access-Control-Expose-Headers": "Retry-After", ...(mock.challenge?.headers ?? {}) };
      body = status < 300 ? { challengeId: "c-1", expiresAt: "2030-01-01T00:10:00Z", resendAvailableAt: "2030-01-01T00:01:00Z" } : { detail: "Enrollment could not be completed." };
    } else if (path === "/auth/authority/enrollment/begin/") {
      status = mock.begin?.status ?? 200;
      body = status < 300 ? { secret: SECRET, otpauthUri: `otpauth://totp/PPC:admin?secret=${SECRET}` } : { detail: "Enrollment could not be completed." };
    } else if (path === "/auth/authority/enrollment/confirm/") {
      status = mock.confirm?.status ?? 200;
      if (status < 300) state.authority = "active";
      body = status < 300 ? { active: true } : { detail: "Enrollment could not be completed." };
    } else status = 404;
    await route.fulfill({ status, headers, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/profile`);
  await page.locator("header").first().waitFor();
  return { page, context, state };
}

const card = (page: Page) => page.locator("[data-authority-setup]");

async function toEmailStep(page: Page) {
  await page.getByLabel("Your password").fill(PASSWORD);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("6-digit code from your email").waitFor();
}

async function toAuthenticatorStep(page: Page) {
  await toEmailStep(page);
  await page.getByLabel("6-digit code from your email").fill("123456");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("6 digits from your authenticator app").waitFor();
}

test("an Admin with a waiting enrollment completes setup in three steps", { timeout: 120_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, state } = await open(browser, base, {});
    await card(page).waitFor();
    await page.getByLabel("Your password").waitFor();
    assert.match(await card(page).innerText(), /Step 1 of 3/);

    await toEmailStep(page);
    assert.match(await card(page).innerText(), /Step 2 of 3/);
    assert.deepEqual(state.bodies["/auth/authority/enrollment/challenge/"], { current_password: PASSWORD });

    await page.getByLabel("6-digit code from your email").fill("123456");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabel("6 digits from your authenticator app").waitFor();
    assert.match(await card(page).innerText(), /Step 3 of 3/);
    assert.equal((await page.locator("[data-setup-key]").innerText()).replace(/\s/g, ""), SECRET);
    assert.equal(await page.getByRole("link", { name: "Open in authenticator app" }).getAttribute("href"), `otpauth://totp/PPC:admin?secret=${SECRET}`);
    assert.deepEqual(state.bodies["/auth/authority/enrollment/begin/"], { current_password: PASSWORD, challenge_id: "c-1", email_code: "123456" });

    // Neither the secret, the codes nor the password may be in browser storage at any point.
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    for (const sensitive of [SECRET, PASSWORD, "123456"]) assert.ok(!stored.includes(sensitive), `${sensitive} must not be stored`);

    await page.getByLabel("6 digits from your authenticator app").fill("654321");
    await page.getByRole("button", { name: "Finish setup" }).click();
    await page.getByText("Protected Authority is active.").waitFor();
    assert.deepEqual(state.bodies["/auth/authority/enrollment/confirm/"], { current_password: PASSWORD, authenticator_code: "654321" });
    assert.equal(await page.locator("[data-setup-key]").count(), 0, "the secret is gone once setup finishes");
    await page.locator("span, div").filter({ hasText: /^Protected Authority$/ }).first().waitFor(); // header badge after the profile refresh
    await context.close();
  });
});

test("wrong password, wrong codes, throttling and an unavailable service give clear, recoverable messages", { timeout: 180_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    let s = await open(browser, base, { challenge: { status: 400 } });
    await s.page.getByLabel("Your password").fill("nope");
    await s.page.getByRole("button", { name: "Email me a code" }).click();
    await s.page.getByRole("alert").filter({ hasText: "password isn't right" }).waitFor();
    assert.equal(await s.page.getByLabel("Your password").isVisible(), true, "stays on step 1 so the Admin can retry");
    await s.context.close();

    s = await open(browser, base, { begin: { status: 400 } });
    await toEmailStep(s.page);
    await s.page.getByLabel("6-digit code from your email").fill("000000");
    await s.page.getByRole("button", { name: "Continue" }).click();
    await s.page.getByRole("alert").filter({ hasText: "send a new code" }).waitFor();
    assert.equal(await s.page.getByRole("button", { name: "Send a new code" }).isEnabled(), true);
    await s.context.close();

    s = await open(browser, base, { confirm: { status: 400 } });
    await toAuthenticatorStep(s.page);
    await s.page.getByLabel("6 digits from your authenticator app").fill("111111");
    await s.page.getByRole("button", { name: "Finish setup" }).click();
    await s.page.getByRole("alert").filter({ hasText: "authenticator app" }).waitFor();
    assert.equal(await s.page.locator("[data-setup-key]").count(), 1, "the key stays visible so the Admin can retry without starting over");
    await s.page.getByRole("button", { name: "Start over" }).click();
    await s.page.getByLabel("Your password").waitFor();
    assert.equal(await s.page.locator("[data-setup-key]").count(), 0);
    await s.context.close();

    s = await open(browser, base, { challenge: { status: 429, headers: { "Retry-After": "600" } } });
    await s.page.getByLabel("Your password").fill(PASSWORD);
    await s.page.getByRole("button", { name: "Email me a code" }).click();
    await s.page.getByRole("alert").filter({ hasText: "about 10 minutes" }).waitFor();
    await s.context.close();

    s = await open(browser, base, { challenge: { status: 503 } });
    await s.page.getByLabel("Your password").fill(PASSWORD);
    await s.page.getByRole("button", { name: "Email me a code" }).click();
    await s.page.getByRole("alert").filter({ hasText: "not available right now" }).waitFor();
    await s.context.close();
  });
});

test("an expired or missing enrollment explains what to do and offers no form", { timeout: 120_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, { status: { pending: false } });
    await page.getByText("This setup isn't available").waitFor();
    assert.match(await card(page).innerText(), /expired\. Ask the system owner/);
    assert.equal(await page.getByLabel("Your password").count(), 0);
    await context.close();
  });
});

test("only an Admin with a waiting enrollment sees the card; ordinary Admins, Staff and active holders do not", { timeout: 180_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    for (const mock of [{ role: "Admin", authority: "none" }, { role: "Staff", authority: "none" }, { role: "Staff", authority: "pending" }, { role: "Admin", authority: "active" }] as const) {
      const { page, context, state } = await open(browser, base, mock);
      await page.getByText("Personal Information").waitFor();
      assert.equal(await card(page).count(), 0, `${mock.role}/${mock.authority} sees no setup card`);
      assert.ok(!state.calls.some((call) => call.includes("/authority/")), "no enrollment request is made");
      await context.close();
    }
  });
});

test("the enrollment steps fit a phone with no horizontal scroll", { timeout: 120_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, {}, { width: 390, height: 844 });
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await card(page).waitFor();
    await page.getByLabel("Your password").waitFor();
    assert.ok((await overflow()) <= 0, "password step");
    await toEmailStep(page);
    assert.ok((await overflow()) <= 0, "email-code step");
    await page.getByLabel("6-digit code from your email").fill("123456");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabel("6 digits from your authenticator app").waitFor();
    assert.ok((await overflow()) <= 0, "authenticator step");
    await context.close();
  });
});
