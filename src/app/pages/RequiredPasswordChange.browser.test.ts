import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { REFRESH_TOKEN_STORAGE_KEY, WELCOME_SEEN_STORAGE_KEY } from "../api/tokenStore.ts";
import { scanAccessibility } from "../test-utils/axe.ts";

/**
 * The required password-change screen: Log out (cancel, confirm, unconfirmed, second tab), no management requests, themes and phone
 * layout. MOCKED API. What the SERVER allows a restricted session is tested in backend/apps/identity/test_restricted_sessions.py;
 * a mocked account response can never prove that.
 *
 *   node --test --experimental-strip-types src/app/pages/RequiredPasswordChange.browser.test.ts
 */

const UNCONFIRMED = "You were logged out on this device, but the server could not confirm session revocation.";
const TOKEN = "header." + Buffer.from(JSON.stringify({ jti: "family1" })).toString("base64url") + ".signature";
let vite: ViteDevServer, base: string, browser: Browser;

interface MockState { logout: 205 | 503; refresh: "ok" | "offline"; calls: string[] }

async function open(options: { theme?: "dark" | "light"; width?: number; height?: number; state?: Partial<MockState> } = {}) {
  const state: MockState = { logout: 205, refresh: "ok", calls: [], ...options.state };
  const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: options.height ?? 800 } });
  await context.addInitScript(({ welcome, theme }) => {
    sessionStorage.setItem(welcome, "1");
    localStorage.setItem("mpa-theme", theme);
  }, { welcome: WELCOME_SEEN_STORAGE_KEY, theme: options.theme ?? "dark" });
  await context.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    state.calls.push(`${route.request().method()} ${path}`);
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/auth/refresh/") return state.refresh === "offline" ? route.abort("connectionrefused") : json(200, { access: "access", refresh: TOKEN });
    if (path === "/auth/me/") return json(200, { id: "u1", email: "staff@example.test", name: "Test Staff", role: "Staff", status: "active", mustChangePassword: true });
    if (path === "/auth/logout/") return state.logout === 205 ? route.fulfill({ status: 205 }) : json(503, { detail: "Unavailable." });
    return json(404, { detail: "Not found." });
  });
  const page = await context.newPage();
  await page.goto(`${base}/login`);
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [REFRESH_TOKEN_STORAGE_KEY, TOKEN] as const);
  await page.goto(`${base}/dashboard`);
  await page.waitForURL("**/password-change");
  await logoutButton(page).waitFor();
  return { context, page, state };
}

const logoutButton = (page: Page) => page.getByRole("button", { name: "Log out", exact: true });
const dialog = (page: Page) => page.getByRole("alertdialog", { name: "Are you sure you want to log out?" });
const stored = (page: Page) => page.evaluate((key) => localStorage.getItem(key), REFRESH_TOKEN_STORAGE_KEY);
const confirm = async (page: Page) => {
  await logoutButton(page).click();
  await dialog(page).getByRole("button", { name: "Log Out", exact: true }).click();
};

test.before(async () => {
  vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  base = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true });
  const { context } = await open(); // warm the module graph
  await context.close();
});
test.after(async () => {
  await browser?.close();
  await vite?.close();
});

test("a restricted session stays on the screen and requests nothing but its own account and public data", async () => {
  const { context, page, state } = await open();
  try {
    for (const path of ["/dashboard", "/dashboard/ordinances", "/dashboard/user-management", "/login", "/"]) {
      await page.goto(`${base}${path}`);
      await page.waitForURL("**/password-change");
      assert.equal(await page.locator("#app-main").count(), 0, `${path}: no dashboard shell`);
    }
    const other = state.calls.filter((call) => !["POST /auth/refresh/", "GET /auth/me/"].includes(call) && !call.includes("/public/"));
    assert.deepEqual(other, []);
  } finally { await context.close(); }
});

test("Cancel and Escape keep the user on the screen, signed in, with focus back on Log out and the typed text kept", async () => {
  const { context, page, state } = await open();
  try {
    await page.locator("#new-password").fill("Typed-text-1!");
    for (const how of ["cancel", "escape"] as const) {
      await logoutButton(page).focus();
      await page.keyboard.press("Enter");
      await dialog(page).waitFor();
      if (how === "cancel") await dialog(page).getByRole("button", { name: "Cancel" }).click();
      else await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.textContent === "Log out");
      assert.equal(new URL(page.url()).pathname, "/password-change");
      assert.equal(await stored(page), TOKEN);
      assert.equal(await page.locator("#new-password").inputValue(), "Typed-text-1!");
    }
    assert.ok(!state.calls.includes("POST /auth/logout/"));
  } finally { await context.close(); }
});

test("Log Out ends the session once, signs out the other tab and shows no warning", async () => {
  const { context, page, state } = await open();
  try {
    const second = await context.newPage();
    await second.goto(`${base}/password-change`);
    await logoutButton(second).waitFor();
    await confirm(page);
    await page.waitForURL("**/login");
    await second.waitForURL("**/login");
    assert.equal(await stored(page), null);
    assert.equal(state.calls.filter((call) => call === "POST /auth/logout/").length, 1);
    assert.equal(await page.getByText(UNCONFIRMED).count(), 0);
  } finally { await context.close(); }
});

test("when the server cannot confirm, the device is signed out and says exactly that", async (t) => {
  for (const [name, change] of [["logout request fails", { logout: 503 }], ["server unreachable", { refresh: "offline" }]] as const) {
    await t.test(name, async () => {
      const { context, page, state } = await open();
      try {
        Object.assign(state, change);
        await confirm(page);
        await page.waitForURL("**/login");
        await page.getByText(UNCONFIRMED).waitFor();
        assert.equal(await stored(page), null);
      } finally { await context.close(); }
    });
  }
});

test("the screen and its dialog are accessible and fit every width in both themes", async (t) => {
  for (const theme of ["dark", "light"] as const) {
    for (const [width, height] of [[320, 640], [375, 812], [768, 1024], [1440, 900]]) {
      await t.test(`${theme} ${width}px`, async () => {
        const { context, page } = await open({ theme, width, height });
        try {
          assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-theme")), theme);
          assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "no horizontal overflow");
          assert.deepEqual(await scanAccessibility(page), []);
          const [button, card] = [await logoutButton(page).boundingBox(), await page.locator("form").boundingBox()];
          assert.ok(button && card && button.y >= card.y + card.height, "below the form, not over it");
          assert.ok(button.height >= 24, "target size");
          await logoutButton(page).click();
          await dialog(page).waitFor();
          assert.deepEqual(await scanAccessibility(page, { include: '[role="alertdialog"]' }), []);
          if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/rpc-${theme}-${width}-dialog.png` });
          await dialog(page).getByRole("button", { name: "Cancel" }).click();
          await dialog(page).waitFor({ state: "detached" });
          if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/rpc-${theme}-${width}.png`, fullPage: true });
        } finally { await context.close(); }
      });
    }
  }
});
