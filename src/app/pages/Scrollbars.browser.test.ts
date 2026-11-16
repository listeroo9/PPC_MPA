import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Theme-aware scrollbars: every scroll region (public dialogs, the authenticated page, the sidebar) shows the themed, 12px scrollbar on a fine
 * pointer; touch and forced-colours modes keep the platform's; scrolling and keyboard scrolling still work; nothing changes the layout.
 * Thickness is measured as offsetWidth - clientWidth (the browser's own layout), never by pixel colour.
 */

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] }) // headless Chromium hides scrollbars by default; these tests need the real ones;
  try { await fn({ browser, base: `http://127.0.0.1:${address.port}` }); } finally { await browser.close(); await vite.close(); }
}

const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
const audit = (n: number) => ({ id: `log-${n}`, timestamp: "2026-11-01T10:00:00Z", user: "admin@example.test", role: "admin", action: `Updated MPA record ${n}`, target: `Reef ${n}`, mpaId: null, mpaName: null, details: "Changed the lifecycle status.", status: "success", ipAddress: "10.0.0.9", device: "Desktop", browser: "Chrome", severity: "info", module: "MPA System" });

async function openContext(browser: Browser, options: { touch?: boolean; forcedColors?: boolean; authenticated?: boolean; width?: number; height?: number } = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1366, height: options.height ?? 768 }, hasTouch: options.touch, isMobile: options.touch, forcedColors: options.forcedColors ? "active" : "none" });
  if (options.authenticated) await seedAuthenticatedSession(context, "scrollbar-refresh");
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = list([]);
    if (url.pathname.endsWith("/system-settings/public/")) body = {};
    else if (options.authenticated && url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "scrollbar-refresh" };
    else if (options.authenticated && url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (options.authenticated && url.pathname.endsWith("/audit-logs/")) body = list(Array.from({ length: 25 }, (_, i) => audit(i + 1)));
    else if (!options.authenticated || !url.pathname.includes("/api/v1/")) { status = 401; body = { detail: "No session." }; }
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  return { context, page };
}

/** Thickness of the vertical scrollbar of an element, as laid out by the browser. */
const thickness = (page: Page, selector: string) => page.locator(selector).first().evaluate((element) => (element as HTMLElement).offsetWidth - (element as HTMLElement).clientWidth);
const TERMS_BODY = "[data-slot=dialog-content] [class*='scrollbar-gutter']";

async function openTerms(page: Page, base: string) {
  await page.goto(`${base}/login`);
  await page.getByRole("button", { name: /Terms/ }).first().click();
  await page.locator(TERMS_BODY).first().waitFor();
  await page.waitForTimeout(400);
}

test("public policy dialogs: the Terms and Privacy scroll regions use the themed 12px scrollbar, scroll with wheel and keyboard, and keep their dimensions", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await openContext(browser);
    await openTerms(page, base);
    const tokens = await page.evaluate(() => { const s = getComputedStyle(document.documentElement); return ["--scrollbar-size", "--scrollbar-track", "--scrollbar-thumb", "--scrollbar-thumb-hover"].map((name) => s.getPropertyValue(name).trim()); });
    assert.deepEqual(tokens, ["12px", "transparent", "#587487", "#7390a3"], "the semantic tokens carry the values");
    for (const name of ["Terms", "Privacy"]) {
      if (name === "Privacy") {
        await page.keyboard.press("Escape");
        await page.locator("[data-slot=dialog-content]").waitFor({ state: "detached" });
        await page.getByRole("button", { name: /Privacy/ }).first().click();
        await page.locator(TERMS_BODY).first().waitFor();
        await page.waitForTimeout(400);
      }
      const region = page.locator(TERMS_BODY).first();
      const scrollable = await region.evaluate((element) => element.scrollHeight > element.clientHeight);
      assert.ok(scrollable, `${name}: the policy text scrolls inside the dialog`);
      assert.equal(await thickness(page, TERMS_BODY), 12, `${name}: a 12px themed scrollbar (the platform default is wider)`);
      const box = await page.locator("[data-slot=dialog-content]").boundingBox();
      // wheel
      await region.hover();
      await page.mouse.wheel(0, 400);
      await page.waitForFunction((selector) => (document.querySelector(selector) as HTMLElement).scrollTop > 0, TERMS_BODY);
      // keyboard: the region is a focusable labelled region
      await region.evaluate((element) => { (element as HTMLElement).scrollTop = 0; (element as HTMLElement).focus(); });
      await page.keyboard.press("PageDown");
      await page.waitForFunction((selector) => (document.querySelector(selector) as HTMLElement).scrollTop > 0, TERMS_BODY);
      const after = await page.locator("[data-slot=dialog-content]").boundingBox();
      assert.deepEqual([Math.round(after!.width), Math.round(after!.height)], [Math.round(box!.width), Math.round(box!.height)], `${name}: scrolling never changes the dialog's size`);
    }
    await context.close();
  });
});

test("touch keeps the platform's scrollbars and forced colours keep the system's: the custom size does not apply", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const touch = await openContext(browser, { touch: true, width: 390, height: 844 });
    await openTerms(touch.page, base);
    assert.notEqual(await thickness(touch.page, TERMS_BODY), 12, "touch: platform (overlay) scrollbar");
    await touch.context.close();
    const forced = await openContext(browser, { forcedColors: true });
    await openTerms(forced.page, base);
    assert.notEqual(await thickness(forced.page, TERMS_BODY), 12, "forced colours: the system scrollbar");
    assert.ok(await forced.page.locator(TERMS_BODY).first().evaluate((element) => element.scrollHeight > element.clientHeight), "and it still scrolls");
    await forced.context.close();
  });
});

test("authenticated shell: the page scroller and the sidebar are themed and still scroll; main stays the only page scroller", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await openContext(browser, { authenticated: true });
    await page.goto(`${base}/dashboard/audit-logs`);
    await page.locator("main#app-main").waitFor();
    await page.getByText("Updated MPA record 1", { exact: true }).first().waitFor();
    await page.waitForTimeout(800);
    assert.equal(await thickness(page, "main#app-main"), 12, "main: themed scrollbar");
    const sidebar = await page.locator("div.overflow-y-auto.overscroll-contain").first().evaluate((element) => ({ scrolls: element.scrollHeight > element.clientHeight, thickness: (element as HTMLElement).offsetWidth - (element as HTMLElement).clientWidth }));
    if (sidebar.scrolls) assert.equal(sidebar.thickness, 12, "the sidebar navigation scroller is themed too");
    const main = page.locator("main#app-main");
    await main.evaluate((element) => { element.scrollTop = 0; });
    await page.mouse.move(700, 400);
    await page.mouse.wheel(0, 500);
    await page.waitForFunction(() => (document.querySelector("main#app-main") as HTMLElement).scrollTop > 0);
    await main.evaluate((element) => { element.scrollTop = 0; element.focus(); });
    await page.keyboard.press("PageDown");
    await page.waitForFunction(() => (document.querySelector("main#app-main") as HTMLElement).scrollTop > 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), "the document does not scroll: main is the only page scroller");
    await context.close();
  });
});
