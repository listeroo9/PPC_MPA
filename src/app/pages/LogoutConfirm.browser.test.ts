import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { REFRESH_TOKEN_STORAGE_KEY } from "../api/tokenStore.ts";

/**
 * Logout confirmation (real Chromium, MOCKED authentication: refresh, me and logout are fulfilled by the test; nothing talks to a backend).
 * Covers the account menu, the mobile drawer and the public-map menu, Cancel/Escape/backdrop, the confirm path, duplicate clicks,
 * a failing logout request, keyboard focus, dark/light themes with axe, and that a forced (expired) session never shows the dialog.
 */

const TITLE = "Are you sure you want to log out?";
const DESCRIPTION = "You will need to sign in again to access your account.";

interface MockState {
  logoutCalls: number;
  logoutDelayMs: number;
  logoutStatus: number;
  /** When true, token refresh and the approvals list answer 401: the session has expired. */
  expired: boolean;
}

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

async function withApp(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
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

async function open(browser: Browser, base: string, path: string, options: { theme?: "dark" | "light"; width?: number; height?: number; touch?: boolean; state?: Partial<MockState> } = {}) {
  const state: MockState = { logoutCalls: 0, logoutDelayMs: 0, logoutStatus: 200, expired: false, ...options.state };
  const touch = Boolean(options.touch);
  const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: options.height ?? 800 }, hasTouch: touch, isMobile: touch });
  await context.addInitScript((theme) => { try { localStorage.setItem("mpa-theme", theme); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "logout-test-refresh");
  const page = await context.newPage();
  await page.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (url.pathname.endsWith("/auth/logout/")) {
      state.logoutCalls += 1;
      if (state.logoutDelayMs) await new Promise((done) => setTimeout(done, state.logoutDelayMs));
      return json(state.logoutStatus, state.logoutStatus === 200 ? {} : { detail: "Server error." });
    }
    if (url.pathname.endsWith("/auth/refresh/")) return state.expired ? json(401, { detail: "expired" }) : json(200, { access: "logout-test-access", refresh: "logout-test-refresh" });
    if (state.expired) return json(401, { detail: "Token expired." }); // any authenticated call now fails: the session has expired
    if (url.pathname.endsWith("/auth/me/")) return json(200, { id: "user-1", email: "logout.user@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false });
    if (url.pathname.endsWith("/notifications/")) return json(200, { count: 0, next: null, previous: null, results: [], unread_count: 0, unreadCount: 0 });
    if (url.pathname.endsWith("/approvals/")) return state.expired ? json(401, { detail: "expired" }) : json(200, { count: 0, next: null, previous: null, results: [] });
    if (/\/(mpas|ordinances|ecosystems)\/$/.test(url.pathname) || url.pathname.includes("/public/")) return json(200, { count: 0, next: null, previous: null, results: [] });
    return json(404, { detail: "Not found." });
  });
  await page.goto(`${base}${path}`);
  return { page, context, state };
}

const dialogOf = (page: Page) => page.getByRole("alertdialog", { name: TITLE });
const accountButton = (page: Page) => page.getByRole("button", { name: /Account:/ });
const storedRefresh = (page: Page) => page.evaluate((key) => sessionStorage.getItem(key), REFRESH_TOKEN_STORAGE_KEY);

async function openFromAccountMenu(page: Page) {
  await accountButton(page).click();
  await page.getByRole("menuitem", { name: /Log out/ }).click();
  const dialog = dialogOf(page);
  await dialog.waitFor();
  await page.waitForFunction(() => document.getAnimations().length === 0);
  return dialog;
}

/** The page is usable again: no dialog left, body not locked, and a real (unforced) click reaches the account button. */
async function assertStillSignedInAndInteractive(page: Page, label: string) {
  await dialogOf(page).waitFor({ state: "detached" });
  await page.waitForFunction(() => document.body.style.pointerEvents !== "none");
  assert.match(page.url(), /\/dashboard/, `${label}: still on the authenticated page`);
  assert.equal(await storedRefresh(page), "logout-test-refresh", `${label}: the session token is untouched`);
  await accountButton(page).click({ timeout: 5_000 });
  await page.getByRole("menuitem", { name: /Log out/ }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("menuitem", { name: /Log out/ }).waitFor({ state: "detached" });
}

test("Log out opens the confirmation (no request yet) with the required wording, order and colours", { timeout: 150_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    for (const theme of ["dark", "light"] as const) {
      const { page, context, state } = await open(browser, base, "/dashboard", { theme });
      await accountButton(page).waitFor();
      const dialog = await openFromAccountMenu(page);
      assert.equal(state.logoutCalls, 0, `${theme}: opening the dialog does not log out`);
      assert.equal(await dialog.getByRole("heading", { name: TITLE }).count() + await dialog.getByText(TITLE, { exact: true }).count() >= 1, true);
      assert.equal(await dialog.getByText(DESCRIPTION, { exact: true }).count(), 1);
      const buttons = await dialog.getByRole("button").allInnerTexts();
      assert.deepEqual(buttons.map((text) => text.trim()), ["Cancel", "Log Out"], `${theme}: Cancel on the left, Log Out on the right`);
      const [cancelBox, logoutBox] = await Promise.all([dialog.getByRole("button", { name: "Cancel" }).boundingBox(), dialog.getByRole("button", { name: "Log Out" }).boundingBox()]);
      assert.ok(cancelBox && logoutBox && cancelBox.x < logoutBox.x, `${theme}: Cancel is to the left of Log Out`);
      const colours = await page.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        const buttons = [...document.querySelectorAll('[role="alertdialog"] button')] as HTMLElement[];
        const probe = document.createElement("div");
        probe.style.color = root.getPropertyValue("--danger-solid").trim();
        document.body.appendChild(probe);
        const danger = getComputedStyle(probe).color;
        probe.remove();
        const style = (el: HTMLElement) => ({ bg: getComputedStyle(el).backgroundColor, fg: getComputedStyle(el).color });
        return { cancel: style(buttons[0]), logout: style(buttons[1]), danger };
      });
      assert.equal(colours.logout.bg, colours.danger, `${theme}: Log Out uses the danger-solid red`);
      assert.equal(colours.logout.fg, "rgb(255, 255, 255)", `${theme}: Log Out text is white`);
      assert.notEqual(colours.cancel.bg, colours.danger, `${theme}: Cancel is not red`);
      assert.notEqual(colours.cancel.fg, colours.cancel.bg, `${theme}: Cancel text is readable against its own background`);
      assert.deepEqual(await scanAccessibility(page, { include: '[role="alertdialog"]' }), [], `${theme}: axe finds nothing serious in the dialog`);
      await context.close();
    }
  });
});

test("Cancel, Escape and the backdrop keep the session and return focus; focus starts on Cancel and stays inside", { timeout: 150_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, state } = await open(browser, base, "/dashboard");
    await accountButton(page).waitFor();

    // Cancel
    let dialog = await openFromAccountMenu(page);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Cancel", "initial focus is on Cancel, the safe choice");
    for (let index = 0; index < 6; index += 1) await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[role="alertdialog"]')), true, "Tab never leaves the dialog");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialogOf(page).waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement !== document.body);
    assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /Test Admin/, "focus returned to the account control that opened the menu");
    await assertStillSignedInAndInteractive(page, "Cancel");

    // Escape
    dialog = await openFromAccountMenu(page);
    await page.keyboard.press("Escape");
    await assertStillSignedInAndInteractive(page, "Escape");

    // Backdrop: an alert dialog (Radix default, as DiscardChangesDialog) ignores outside clicks, so a stray click can neither log out nor dismiss it.
    dialog = await openFromAccountMenu(page);
    await page.mouse.click(5, 5);
    await page.waitForTimeout(400);
    assert.equal(await dialogOf(page).count(), 1, "an outside click leaves the confirmation open");
    assert.equal(state.logoutCalls, 0, "an outside click never logs out");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await assertStillSignedInAndInteractive(page, "Cancel after a backdrop click");

    // Focus returns to a sensible, connected control
    assert.equal(state.logoutCalls, 0, "none of the dismissals sent a logout request");
    await context.close();
  });
});

test("confirming logs out exactly once through the existing logout and lands on the login page", { timeout: 150_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, state } = await open(browser, base, "/dashboard");
    await accountButton(page).waitFor();
    const dialog = await openFromAccountMenu(page);
    await dialog.getByRole("button", { name: "Log Out" }).click();
    await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
    assert.equal(state.logoutCalls, 1, "exactly one logout request");
    assert.equal(await storedRefresh(page), null, "tokens are cleared");
    assert.match(new URL(page.url()).pathname, /^\/login/);
    assert.equal(await page.getByRole("alertdialog").count(), 0);
    await context.close();
  });
});

test("double clicks and repeated Enter cannot send a second logout; the buttons are disabled while it runs", { timeout: 150_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, state } = await open(browser, base, "/dashboard", { state: { logoutDelayMs: 1_000 } });
    await accountButton(page).waitFor();
    const dialog = await openFromAccountMenu(page);
    const confirm = dialog.getByRole("button", { name: "Log Out" });
    await confirm.dblclick();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Cancel" }).waitFor();
    assert.equal(await confirm.isDisabled(), true, "Log Out is disabled while the request runs");
    assert.equal(await dialog.getByRole("button", { name: "Cancel" }).isDisabled(), true, "Cancel is disabled while the request runs");
    await page.keyboard.press("Escape");
    assert.equal(await dialogOf(page).count(), 1, "Escape is ignored while the logout is running");
    await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
    assert.equal(state.logoutCalls, 1, "one request despite the repeated input");
    await context.close();
  });
});

test("a failing logout request keeps the existing behaviour: toast, local sign-out, login page", { timeout: 150_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, state } = await open(browser, base, "/dashboard", { state: { logoutStatus: 500 } });
    await accountButton(page).waitFor();
    const dialog = await openFromAccountMenu(page);
    await dialog.getByRole("button", { name: "Log Out" }).click();
    await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
    await page.getByText("You were logged out on this device, but the server could not confirm session revocation.").waitFor();
    assert.equal(state.logoutCalls, 1);
    assert.equal(await storedRefresh(page), null, "the session is cleared locally even though the server call failed");
    await context.close();
  });
});

test("phone layout: the drawer's Log out closes the drawer and opens the dialog; Cancel and confirm work; targets are 44px", { timeout: 180_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    for (const theme of ["dark", "light"] as const) {
      const { page, context, state } = await open(browser, base, "/dashboard", { theme, width: 390, height: 844, touch: true });
      const trigger = page.getByRole("button", { name: "Open navigation menu" });
      await trigger.waitFor();
      await trigger.click();
      await page.getByRole("dialog", { name: "Navigation menu" }).waitFor();
      await page.getByTestId("mobile-signout-button").click();
      const dialog = dialogOf(page);
      await dialog.waitFor();
      await page.getByRole("dialog", { name: "Navigation menu" }).waitFor({ state: "detached" });
      await page.waitForFunction(() => document.getAnimations().length === 0);
      assert.equal(state.logoutCalls, 0, `${theme}: nothing was sent yet`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${theme}: no horizontal overflow`);
      const heights = await dialog.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
      assert.ok(heights.every((height) => height >= 44), `${theme}: dialog buttons are at least 44px tall (${heights.join(", ")})`);
      const box = await dialog.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 390, `${theme}: the dialog fits the phone width`);
      assert.deepEqual(await scanAccessibility(page, { include: '[role="alertdialog"]' }), [], `${theme}: axe`);
      assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Cancel");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await dialog.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.body.style.pointerEvents !== "none");
      assert.equal(await storedRefresh(page), "logout-test-refresh", `${theme}: Cancel keeps the session`);
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open navigation menu");
      await trigger.click(); // the page is interactive again
      await page.getByRole("dialog", { name: "Navigation menu" }).waitFor();
      await page.getByTestId("mobile-signout-button").click();
      await dialogOf(page).getByRole("button", { name: "Log Out" }).click();
      await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
      assert.equal(state.logoutCalls, 1, `${theme}: confirming sends exactly one request`);
      await context.close();
    }
  });
});

test("the public map's profile menu asks first too", { timeout: 150_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, state } = await open(browser, base, "/view-map");
    await page.getByRole("button", { name: /Account: Test Admin/ }).click();
    await page.getByRole("menuitem", { name: /Log out/ }).click();
    const dialog = dialogOf(page);
    await dialog.waitFor();
    assert.equal(state.logoutCalls, 0);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.body.style.pointerEvents !== "none");
    assert.equal(await storedRefresh(page), "logout-test-refresh");
    assert.match(new URL(page.url()).pathname, /^\/view-map/);
    await page.getByRole("button", { name: /Account: Test Admin/ }).click();
    await page.getByRole("menuitem", { name: /Log out/ }).click();
    await dialogOf(page).getByRole("button", { name: "Log Out" }).click();
    await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
    assert.equal(state.logoutCalls, 1);
    await context.close();
  });
});

test("a forced sign-out (expired session) never shows the confirmation and sends no logout request", { timeout: 150_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    // 1. Expiry on a protected page
    const first = await open(browser, base, "/dashboard");
    await accountButton(first.page).waitFor();
    first.state.expired = true;
    // The shell refreshes notifications when the tab becomes visible again; that authenticated call now fails with 401.
    await first.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await first.page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
    await first.page.getByText(/Your session expired/).waitFor();
    assert.equal(await first.page.getByRole("alertdialog").count(), 0, "no confirmation for a forced sign-out");
    assert.equal(first.state.logoutCalls, 0, "no logout request: it is a local forced sign-out");
    await first.context.close();

    // 2. Expiry while the confirmation is already open: the dialog goes away with the shell, nothing is sent
    const second = await open(browser, base, "/dashboard");
    await accountButton(second.page).waitFor();
    await openFromAccountMenu(second.page);
    second.state.expired = true;
    await second.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await second.page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
    assert.equal(await second.page.getByRole("alertdialog").count(), 0, "the open confirmation is dismissed by the redirect");
    assert.equal(await second.page.evaluate(() => document.body.style.pointerEvents), "", "the page is not left locked");
    assert.equal(second.state.logoutCalls, 0);
    await second.context.close();
  });
});
