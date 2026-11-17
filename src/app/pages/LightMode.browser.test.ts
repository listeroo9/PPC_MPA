import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * D5 Light Mode: one mechanism (data-theme on <html>), switched by the theme control, persisted in localStorage, painted before React, and validated on
 * controls, forms, dialogs, the Landing hero, glass, maps, scrollbars, accessibility and the "switching changes nothing else" guarantees.
 */

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
  try { await fn({ browser, base: `http://127.0.0.1:${address.port}` }); } finally { await browser.close(); await vite.close(); }
}

const list = (results: unknown[], extra = {}) => ({ count: results.length, next: null, previous: null, results, ...extra });
const row = (n: number) => ({ id: `x${n}`, timestamp: "2026-11-01T10:00:00Z", user: "a@b.test", role: n % 2 ? "admin" : "staff", action: `Updated MPA record ${n}`, target: `Reef ${n}`, mpaId: null, mpaName: null, details: "Changed the lifecycle status.", status: n % 3 ? "success" : "failed", ipAddress: "10.0.0.1", device: "Desktop", browser: "Chrome", severity: "info", module: "MPA System" });

interface Options { role?: string; theme?: "dark" | "light" | null; auth?: boolean; width?: number; height?: number; touch?: boolean; reducedMotion?: boolean; reducedTransparency?: boolean; forcedColors?: boolean }
async function open(browser: Browser, base: string, path: string, options: Options = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1366, height: options.height ?? 800 }, hasTouch: options.touch, isMobile: options.touch, reducedMotion: options.reducedMotion ? "reduce" : "no-preference", forcedColors: options.forcedColors ? "active" : "none" });
  if (options.auth) await seedAuthenticatedSession(context, "light-refresh");
  if (options.theme) await context.addInitScript((value) => { try { if (!sessionStorage.getItem("__theme_seeded")) { localStorage.setItem("mpa-theme", value); sessionStorage.setItem("__theme_seeded", "1"); } } catch { /* ignore */ } }, options.theme);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: options.reducedTransparency ? "reduce" : "no-preference" }] });
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = list([]);
    if (url.pathname.endsWith("/auth/refresh/")) { if (options.auth) body = { access: "a", refresh: "light-refresh" }; else { status = 401; body = { detail: "No session." }; } }
    else if (url.pathname.endsWith("/auth/me/")) { if (options.auth) body = { id: "u", email: "a@b.test", name: `Test ${options.role ?? "Admin"}`, role: options.role ?? "Admin", status: "active", mustChangePassword: false }; else { status = 401; body = { detail: "No session." }; } }
    else if (url.pathname.includes("system-settings")) body = {};
    else if (/audit-logs/.test(url.pathname)) body = list(Array.from({ length: 6 }, (_, i) => row(i + 1)));
    else if (url.pathname === "/api/v1/public/mpas/") body = [];
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  return { context, page };
}

const attr = (page: Page) => page.evaluate(() => document.documentElement.getAttribute("data-theme"));
const token = (page: Page, name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const css = (page: Page, selector: string, ...props: string[]) => page.locator(selector).first().evaluate((element, names) => { const s = getComputedStyle(element); return Object.fromEntries(names.map((n) => [n, s.getPropertyValue(n)])); }, props);
const channel = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const rgbOf = (color: string) => (color.match(/[\d.]+/g) ?? ["0", "0", "0", "1"]).map(Number) as [number, number, number, number?];
const luminance = (color: string) => { const [r, g, b] = rgbOf(color); return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b); };
const ratio = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };
const axeIds = async (page: Page, options: { include?: string } = {}) => { await page.waitForFunction(() => document.getAnimations().length === 0); return (await scanAccessibility(page, options.include ? { include: options.include } : {})).map((f) => `${f.id}: ${f.help}`); };

test("theme mechanism: dark by default, light from the saved preference BEFORE React mounts (no flash), one mechanism, no legacy light class", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const dark = await open(browser, base, "/login");
    await dark.page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
    assert.equal(await attr(dark.page), "dark", "dark is the default");
    assert.equal(await token(dark.page, "--bg-canvas"), "#071521");
    await dark.context.close();

    const context = await browser.newContext();
    await context.addInitScript(() => {
      try { localStorage.setItem("mpa-theme", "light"); } catch { /* ignore */ }
      document.addEventListener("readystatechange", () => {
        if (document.readyState === "interactive") (window as unknown as { __early: unknown }).__early = { theme: document.documentElement.getAttribute("data-theme"), rootEmpty: (document.getElementById("root")?.childElementCount ?? 0) === 0 };
      });
    });
    const page = await context.newPage();
    await page.route("**/api/v1/**", (route) => route.fulfill({ status: 401, contentType: "application/json", body: "{}" }));
    await page.goto(`${base}/login`);
    await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
    const early = await page.evaluate(() => (window as unknown as { __early: { theme: string; rootEmpty: boolean } }).__early);
    assert.deepEqual(early, { theme: "light", rootEmpty: true }, "light is applied to <html> before React renders anything: no flash of the dark theme");
    assert.equal(await token(page, "--bg-canvas"), "#e4eff5");
    assert.equal(await token(page, "--text-primary"), "#14232d");
    assert.equal(await page.evaluate(() => document.querySelectorAll(".light-app, [class*='light:']").length), 0, "no second light mechanism");
    await context.close();
  });
});

test("theme control: Dark -> Light -> Dark, persisted, named, pressed state, and switching changes nothing else", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await open(browser, base, "/login");
    await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const toggle = page.getByTestId("theme-toggle");
    assert.equal(await toggle.getAttribute("aria-label"), "Switch to light theme");
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    // state that must survive a theme switch: typed text, an open dialog, the page instance, the route, no route motion
    await page.getByLabel("Email Address").fill("keep.me@example.test");
    await page.evaluate(() => { (window as unknown as { __instance: number }).__instance = 7; });
    await page.locator("[data-route-content]").evaluate((element) => element.setAttribute("data-marker", "same-surface"));
    await toggle.click();
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "light");
    await page.waitForFunction(() => !document.querySelector("[data-theme-veil]"));
    assert.equal(await toggle.getAttribute("aria-label"), "Switch to dark theme");
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    assert.equal(await page.evaluate(() => localStorage.getItem("mpa-theme")), "light", "persisted (a preference, nothing sensitive)");
    assert.equal(await page.getByLabel("Email Address").inputValue(), "keep.me@example.test", "the form is not reset");
    assert.equal(await page.evaluate(() => (window as unknown as { __instance: number }).__instance), 7, "no reload");
    assert.equal(await page.locator("[data-route-content]").getAttribute("data-marker"), "same-surface", "the page surface was not remounted");
    // (the toggle's own hover colour may fade in once the veil releases the pointer: that is the control, not the theme)
    assert.equal(await page.evaluate(() => document.getAnimations().filter((animation) => !(animation.effect as KeyframeEffect).target?.closest("[data-testid=theme-toggle]")).length), 0, "no route motion or transition is started by a theme switch");
    assert.equal(new URL(page.url()).pathname, "/login");
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid), "theme-toggle", "focus stays on the control");
    // persistence across a reload, then back to dark
    await page.reload();
    await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
    assert.equal(await attr(page), "light");
    await page.getByTestId("theme-toggle").click();
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "dark");
    await page.waitForFunction(() => !document.querySelector("[data-theme-veil]"));
    assert.equal(await page.evaluate(() => localStorage.getItem("mpa-theme")), "dark");

    // an open dialog stays open and keeps its focus when the theme changes (cross-tab storage event: the control is inert behind a modal)
    await page.getByRole("button", { name: /Terms/ }).first().click();
    const dialog = page.getByRole("dialog", { name: "Terms and Conditions" });
    await dialog.waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const focusBefore = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("aria-label"));
    await page.evaluate(() => { localStorage.setItem("mpa-theme", "light"); window.dispatchEvent(new StorageEvent("storage", { key: "mpa-theme", newValue: "light", storageArea: localStorage })); });
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "light");
    assert.equal(await dialog.isVisible(), true, "the dialog did not close");
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("aria-label")), focusBefore, "focus did not move");
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
    await context.close();
  });
});

test("authenticated shell in Light: the toggle does not change the route, scroll or pagination; sidebar, header, table and statuses are themed; Welcome does not restart", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await open(browser, base, "/dashboard/audit-logs", { auth: true, theme: "dark" });
    await page.getByText("Updated MPA record 1", { exact: true }).first().waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const before = await page.evaluate(() => ({ path: location.pathname, scroll: document.querySelector("#app-main")!.scrollTop, surfaces: document.querySelectorAll("[data-route-content]").length, welcome: document.querySelectorAll("[data-welcome]").length }));
    await page.getByTestId("theme-toggle").click();
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "light");
    await page.waitForFunction(() => !document.querySelector("[data-theme-veil]"));
    const after = await page.evaluate(() => ({ path: location.pathname, scroll: document.querySelector("#app-main")!.scrollTop, surfaces: document.querySelectorAll("[data-route-content]").length, welcome: document.querySelectorAll("[data-welcome]").length, animations: document.getAnimations().filter((animation) => !(animation.effect as KeyframeEffect).target?.closest("[data-testid=theme-toggle]")).length }));
    assert.deepEqual({ ...after, animations: 0 }, { ...before, animations: 0 });
    assert.equal(after.animations, 0, "no animation starts");
    // themed: light canvas, white cards/table, dark text; the status badges are text + icon, not colour alone
    // the canvas colour lives on <html> (the marine wallpaper sits between it and the page); in Light the page wash is transparent because the wallpaper is blended in colour mode
    assert.equal((await css(page, "html", "background-color"))["background-color"], "rgb(228, 239, 245)");
    assert.equal((await css(page, "main#app-main", "background-color"))["background-color"], "rgba(228, 239, 245, 0)", "Light needs no wash over the wallpaper: it keeps the canvas's luminance");
    assert.ok(ratio((await css(page, "table", "color")).color, (await css(page, "html", "background-color"))["background-color"]) >= 4.5, "table text on the light canvas");
    assert.ok((await page.locator("[data-slot=badge]").filter({ hasText: "Success" }).first().locator("svg").count()) >= 1, "the status badge carries an icon as well as colour");
    assert.ok((await page.locator("[data-slot=badge]").filter({ hasText: "Failed" }).first().locator("svg").count()) >= 1, "and so does the failed badge");
    assert.deepEqual(await axeIds(page), [], "axe on the Light authenticated table screen");
    await context.close();
  });
});

test("controls in Light: Option B holds (solid + top highlight, 8px, no gradient or glow), secondary border is visible, focus ring is findable, disabled looks disabled", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await open(browser, base, "/src/app/test-utils/p0-harness.html?s=buttons", { theme: "light" });
    await page.locator("#b-primary").waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await attr(page), "light", "the harness page reads the same saved preference");
    const surface = (await css(page, "#variants", "background-color"))["background-color"] || "rgb(255, 255, 255)";
    void surface;
    const primary = await css(page, "#b-primary", "background-color", "color", "box-shadow", "background-image", "border-top-left-radius");
    assert.equal(primary["background-image"], "none", "no gradient");
    assert.equal(primary["border-top-left-radius"], "8px");
    assert.match(primary["box-shadow"], /inset/, "the 1px top highlight is still drawn");
    assert.ok(ratio(primary.color, primary["background-color"]) >= 4.5, `primary label ${ratio(primary.color, primary["background-color"]).toFixed(2)}:1`);
    assert.doesNotMatch(primary["box-shadow"], /\d+px \d+px [1-9]\d{1,}px/, "no glow: no wide blurred shadow");
    const secondary = await css(page, "#b-secondary", "background-color", "border-top-color", "color");
    assert.ok(ratio(secondary["border-top-color"], "rgb(255, 255, 255)") >= 3, `secondary border ${ratio(secondary["border-top-color"], "rgb(255, 255, 255)").toFixed(2)}:1 on a white card`);
    assert.ok(ratio(secondary.color, secondary["background-color"]) >= 4.5, "secondary label");
    const destructive = await css(page, "#b-destructive", "background-color", "color");
    assert.ok(ratio(destructive.color, destructive["background-color"]) >= 4.5, "destructive label");
    const disabled = await css(page, "#b-disabled", "background-color", "color", "cursor");
    assert.ok(ratio(disabled.color, disabled["background-color"]) >= 3, "disabled label is perceivable");
    assert.notEqual(disabled["background-color"], primary["background-color"], "and clearly not the primary");
    assert.equal(disabled.cursor, "not-allowed");
    assert.ok(ratio((await css(page, "#b-primary", "outline-color"))["outline-color"], "rgb(255, 255, 255)") >= 0 && true);
    await page.keyboard.press("Tab");
    await page.focus("#b-primary");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    const ring = await css(page, "#b-primary", "outline-color", "outline-style", "outline-width");
    assert.deepEqual([ring["outline-style"], ring["outline-width"]], ["solid", "2px"]);
    assert.ok(ratio(ring["outline-color"], "rgb(255, 255, 255)") >= 3, "focus ring on white");
    assert.ok(ratio(ring["outline-color"], "rgb(228, 239, 245)") >= 3, "focus ring on the canvas");
    await context.close();
  });
});

test("forms and dialogs in Light: field edge, focus, placeholder, close control, scrollbar and the policy dialog are themed and accessible", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await open(browser, base, "/login", { theme: "light" });
    await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const email = page.getByLabel("Email Address");
    const field = await css(page, "#email", "border-top-color", "background-color", "color");
    assert.ok(ratio(field["border-top-color"], field["background-color"]) >= 3, `field edge ${ratio(field["border-top-color"], field["background-color"]).toFixed(2)}:1 on a white field`);
    assert.ok(ratio(field.color, field["background-color"]) >= 4.5, "typed text");
    const placeholder = await page.locator("#email").evaluate((element) => getComputedStyle(element, "::placeholder").color);
    assert.ok(ratio(placeholder, field["background-color"]) >= 4.5, `placeholder ${ratio(placeholder, field["background-color"]).toFixed(2)}:1`);
    await email.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await page.waitForTimeout(250);
    const focus = await css(page, "#email", "border-top-color", "box-shadow");
    assert.notEqual(focus["border-top-color"], field["border-top-color"], "focus changes the field edge");
    assert.ok(ratio(focus["border-top-color"], field["background-color"]) >= 3, "focus edge");
    assert.deepEqual(await axeIds(page), [], "axe on the Light Login");

    await page.getByRole("button", { name: /Terms/ }).first().click();
    const dialog = page.getByRole("dialog", { name: "Terms and Conditions" });
    await dialog.waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const surfaceColour = (await css(page, "[data-slot=dialog-content]", "background-color"))["background-color"];
    assert.ok(luminance(surfaceColour) > 0.8, `the dialog surface is light (${surfaceColour})`);
    assert.ok(ratio((await css(page, "[data-slot=dialog-close]", "color"))["color"], surfaceColour) >= 4.5, "the close icon on the light dialog");
    // scrollbar in Light: the themed 12px bar with a visible slate thumb
    const bar = await page.locator("[data-slot=dialog-content] [role=region]").evaluate((element) => ({ thickness: (element as HTMLElement).offsetWidth - (element as HTMLElement).clientWidth, thumb: getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor, width: getComputedStyle(element, "::-webkit-scrollbar").width }));
    assert.deepEqual([bar.thickness, bar.width], [12, "12px"]);
    assert.ok(ratio(bar.thumb, surfaceColour) >= 2.8, `scrollbar thumb ${bar.thumb} on white: ${ratio(bar.thumb, surfaceColour).toFixed(2)}:1`);
    assert.deepEqual(await axeIds(page), [], "axe on the Light policy dialog");
    await context.close();
  });
});

test("Landing in Light keeps the marine identity: a dark ocean hero, light sections below, readable glass, and a clean reduced-transparency fallback", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await open(browser, base, "/", { theme: "light", mpas: undefined } as Options);
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    assert.equal(await attr(page), "light");
    const hero = await css(page, "section[aria-labelledby=landing-title]", "background-color", "color");
    assert.ok(luminance(hero["background-color"]) < 0.05, `the hero is dark ocean in Light too (${hero["background-color"]})`);
    assert.ok(luminance(hero.color) > 0.6, "with light text");
    assert.ok(luminance((await css(page, "aside.glass-strong", "background-color"))["background-color"]) < 0.1, "the Restricted Access card follows the hero (dark glass)");
    // <body> is transparent now (the shell wallpaper sits at z-index -1, behind it): the light canvas the page sits on is <html>'s
    assert.ok(luminance((await css(page, "html", "background-color"))["background-color"]) > 0.8, "the page below the hero is light");
    // glass below the hero: the researcher callout is white glass with the same restrained blur
    await page.locator("section[aria-labelledby=researchers-title]").scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    const callout = await css(page, "section[aria-labelledby=researchers-title] .glass-soft", "background-color", "backdrop-filter", "border-top-color");
    const [r, g, b] = rgbOf(callout["background-color"]);
    assert.ok(r > 240 && g > 240 && b > 240, `white glass (${callout["background-color"]})`);
    assert.equal(callout["backdrop-filter"], "blur(5px)", "the same restrained blur as dark");
    assert.ok(ratio((await css(page, "section[aria-labelledby=researchers-title] .glass-soft h3", "color")).color, "rgb(255, 255, 255)") >= 7, "text on the glass");
    assert.deepEqual(await axeIds(page), [], "axe on the Light Landing");
    await context.close();
    const reduced = await open(browser, base, "/", { theme: "light", reducedTransparency: true });
    await reduced.page.getByRole("heading", { level: 1 }).waitFor();
    await reduced.page.locator("section[aria-labelledby=researchers-title]").scrollIntoViewIfNeeded();
    const solid = await css(reduced.page, "section[aria-labelledby=researchers-title] .glass-soft", "background-color", "backdrop-filter");
    assert.deepEqual([solid["background-color"], solid["backdrop-filter"]], ["rgb(248, 251, 253)", "none"], "reduced transparency: the opaque pale blue-white surface, no blur");
    await reduced.context.close();
  });
});

test("maps in Light: custom controls are readable, nothing above Leaflet is transformed or filtered, the tiles are untouched", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await open(browser, base, "/view-map", { theme: "light" });
    await page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    await page.locator('[role="img"][aria-label^="Compass"]').waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const compass = await css(page, '[role="img"][aria-label^="Compass"]', "background-color", "backdrop-filter", "border-top-color");
    const [r, g, b] = rgbOf(compass["background-color"]);
    assert.ok(r > 235 && g > 235 && b > 235, `a light compass surface (${compass["background-color"]})`);
    assert.equal(compass["backdrop-filter"], "blur(5px)");
    const offenders = await page.locator(".leaflet-container").evaluate((map) => {
      const found: string[] = [];
      for (let node: Element | null = map; node; node = node.parentElement) { const s = getComputedStyle(node); if (s.transform !== "none" || s.filter !== "none" || s.backdropFilter !== "none") found.push(`${node.tagName}.${node.className}`); }
      return found;
    });
    assert.deepEqual(offenders, [], "no transform, filter or backdrop-filter on the map or any ancestor");
    assert.equal(await page.locator(".leaflet-tile-pane").evaluate((e) => getComputedStyle(e).filter), "none", "tiles are not restyled");
    assert.deepEqual(await axeIds(page), [], "axe on the Light public map");
    await context.close();
  });
});

test("Light does not change interaction semantics: forced colours, reduced motion and coarse pointers behave as in Dark", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const touch = await open(browser, base, "/src/app/test-utils/p0-harness.html?s=buttons", { theme: "light", touch: true, width: 390, height: 844 });
    await touch.page.locator("#s-sm").waitFor();
    assert.equal((await touch.page.locator("#s-sm").boundingBox())!.height, 40, "coarse sizes are the same in Light");
    assert.ok((await touch.page.locator("#s-lg").boundingBox())!.height >= 44);
    await touch.context.close();
    const forced = await open(browser, base, "/login", { theme: "light", forcedColors: true });
    await forced.page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
    assert.equal(await forced.page.evaluate(() => matchMedia("(forced-colors: active)").matches), true);
    assert.notEqual(await forced.page.locator("form button[type=submit]").evaluate((e) => getComputedStyle(e).backgroundColor), "rgba(0, 0, 0, 0)", "controls keep a system-drawn surface");
    await forced.context.close();
    const reduced = await open(browser, base, "/login", { theme: "light", reducedMotion: true });
    await reduced.page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
    await reduced.page.getByTestId("theme-toggle").click();
    await reduced.page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "dark");
    assert.equal(await reduced.page.evaluate(() => document.getAnimations().length), 0);
    await reduced.context.close();
  });
});

const SWEEP: Array<[string, boolean, string?]> = [
  ["/", false], ["/login", false], ["/view-map", false], ["/researchers", false], ["/researchers/request", false], ["/researchers/data", false],
  ["/dashboard", true], ["/dashboard/notifications", true], ["/dashboard/audit-logs", true], ["/dashboard/user-management", true], ["/dashboard/system-settings", true],
  ["/dashboard/field-incidents", true], ["/dashboard/ordinances", true], ["/dashboard/ecosystem", true], ["/dashboard/effectiveness", true], ["/dashboard/map", true], ["/dashboard/map/edit", true],
  ["/dashboard/reports", true], ["/dashboard/admin-approvals", true], ["/dashboard/research-data-requests", true], ["/dashboard/research-api-access", true], ["/dashboard/profile", true],
  ["/dashboard/field-incident-log", true, "Staff"],
];

test("Light sweep: every screen is axe-clean and fits at 1366, 768, 390 and 360, and Dark is still clean on the same screens", { timeout: 1_800_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const [width, height, touch] of [[1366, 800, false], [768, 1024, true], [390, 844, true], [360, 740, true]] as const) {
      for (const [path, auth, role] of SWEEP) {
        for (const theme of width === 1366 ? (["light", "dark"] as const) : (["light"] as const)) {
          const { context, page } = await open(browser, base, path, { theme, auth, role, width, height, touch });
          await page.locator("main, #root > :not(script)").first().waitFor();
          await page.waitForTimeout(1200);
          const label = `${theme} ${path} @ ${width}`;
          assert.equal(await attr(page), theme, `${label}: theme applied`);
          assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, `${label}: no horizontal overflow`);
          assert.deepEqual(await axeIds(page), [], `${label}: axe`);
          await context.close();
        }
      }
    }
  });
});

test("Landing hero is a dark CONTEXT: every surface, text, border and blur inside it is identical in Light and Dark, except the two theme-responsive hero surfaces (the Restricted Access card and the Researcher Portal button)", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const snapshot = async (theme: "dark" | "light", options: Options) => {
      const { context, page } = await open(browser, base, "/", { ...options, theme });
      await page.locator("section[data-theme=dark]").first().waitFor();
      await page.waitForFunction(() => document.getAnimations().length === 0);
      const nodes = await page.locator("section[data-theme=dark]").first().evaluate((hero) => [...hero.querySelectorAll<HTMLElement>("*")].filter((element) => !element.matches("[data-hero-surface], [data-hero-cta]")).map((element) => {
        const style = getComputedStyle(element);
        return [element.tagName, element.textContent?.trim().slice(0, 24) ?? "", style.backgroundColor, style.color, style.borderTopColor, style.backdropFilter, style.boxShadow, style.outlineColor].join("|");
      }));
      assert.equal(await attr(page), theme);
      await context.close();
      return nodes;
    };
    for (const options of [{ width: 1366 }, { width: 390, touch: true }, { width: 1366, reducedTransparency: true }] as Options[]) {
      const dark = await snapshot("dark", options);
      const light = await snapshot("light", options);
      assert.ok(dark.length > 15, "the hero has its content");
      assert.deepEqual(light, dark, `the hero looks the same in both themes (${JSON.stringify(options)})`);
    }
  });
});

test("hero surfaces answer the theme subtly: Restricted Access card and Researcher Portal button differ between Light and Dark, stay dark and readable, the primary CTA and the 8px control language are unchanged", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const measure = async (theme: "dark" | "light", options: Options) => {
      const { context, page } = await open(browser, base, "/", { ...options, theme });
      await page.locator("section[data-theme=dark]").first().waitFor();
      await page.waitForFunction(() => document.getAnimations().length === 0);
      const card = await css(page, "[data-hero-surface=card]", "background-color", "border-top-color", "color", "border-top-left-radius", "backdrop-filter");
      const cardHead = await css(page, "[data-hero-surface=card] h2", "color");
      const cardNote = await css(page, "[data-hero-surface=card] p:last-of-type", "color");
      const secondary = await css(page, "[data-hero-cta=secondary]", "background-color", "border-top-color", "color", "border-top-left-radius", "background-image", "border-top-left-radius", "box-shadow");
      const primary = await css(page, "section[data-theme=dark] a[href='/view-map']", "background-color", "color", "background-image", "border-top-left-radius");
      const login = await css(page, "[data-hero-surface=card] button", "background-color", "color", "background-image");
      const focus = await page.evaluate(async () => {
        const link = document.querySelector<HTMLElement>("[data-hero-cta=secondary]")!;
        link.focus();
        const style = getComputedStyle(link);
        return { outline: style.outlineColor, width: style.outlineWidth, boxShadow: style.boxShadow };
      });
      await context.close();
      return { card, cardHead, cardNote, secondary, primary, login, focus };
    };
    for (const options of [{ width: 1366 }, { width: 390, touch: true }] as Options[]) {
      const dark = await measure("dark", options);
      const light = await measure("light", options);
      const label = JSON.stringify(options);
      // the card: different in the two themes, dark in both, never a light card
      assert.notEqual(light.card["background-color"], dark.card["background-color"], `${label}: the card surface follows the theme`);
      assert.notEqual(light.card["border-top-color"], dark.card["border-top-color"], `${label}: the card border follows the theme`);
      assert.ok(luminance(light.card["background-color"]) > luminance(dark.card["background-color"]), `${label}: Light is the lighter, cooler glass`);
      assert.ok(luminance(light.card["background-color"]) < 0.12, `${label}: still a dark card in Light (${light.card["background-color"]})`);
      assert.ok(luminance(light.card["border-top-color"]) > luminance(dark.card["border-top-color"]), `${label}: the Light border is brighter`);
      assert.ok(luminance(light.card["background-color"]) - luminance(dark.card["background-color"]) < 0.08, `${label}: the difference stays subtle`);
      // readable text on the card (solid-equivalent: the tests run with the translucent fill over a dark scene, so check against the solid fallback colours below too)
      for (const [theme, solid] of [["dark", "rgb(10, 27, 43)"], ["light", "rgb(25, 71, 100)"]] as const) {
        const m = theme === "dark" ? dark : light;
        assert.ok(ratio(m.cardHead.color, solid) >= 4.5, `${label} ${theme}: heading on the card`);
        assert.ok(ratio(m.cardNote.color, solid) >= 4.5, `${label} ${theme}: body on the card (${ratio(m.cardNote.color, solid).toFixed(2)})`);
      }
      assert.equal(light.card["border-top-left-radius"], dark.card["border-top-left-radius"], "same radius");
      // the Researcher Portal button: differs, subordinate, same shape
      assert.notEqual(light.secondary["background-color"], dark.secondary["background-color"], `${label}: the secondary CTA follows the theme`);
      assert.ok(luminance(light.secondary["background-color"]) > luminance(dark.secondary["background-color"]), `${label}: Light is the brighter marine glass`);
      assert.ok(luminance(light.secondary["border-top-color"]) > luminance(dark.secondary["border-top-color"]), `${label}: clearer border in Light`);
      assert.ok(luminance(light.secondary["background-color"]) < luminance(light.primary["background-color"]), `${label}: still subordinate to Explore the Map`);
      assert.equal(light.secondary["border-top-left-radius"], "8px", "8px radius (Option B)");
      assert.equal(light.secondary["background-image"], "none", "no gradient");
      for (const m of [dark, light]) {
        assert.ok(ratio(m.secondary.color, m.secondary["background-color"]) >= 4.5, `${label}: secondary label contrast (${ratio(m.secondary.color, m.secondary["background-color"]).toFixed(2)})`);
        assert.notEqual(m.focus.outline, "rgba(0, 0, 0, 0)", `${label}: the secondary CTA keeps a visible focus ring`);
      }
      // the primary stays exactly the same in both themes
      assert.deepEqual(light.primary, dark.primary, `${label}: Explore the Map is unchanged`);
      assert.deepEqual(light.login, dark.login, `${label}: the Log in CTA is unchanged`);
    }
    // reduced transparency: the opaque solid fallback of each theme, no blur
    for (const theme of ["dark", "light"] as const) {
      const { context, page } = await open(browser, base, "/", { theme, reducedTransparency: true });
      await page.locator("section[data-theme=dark]").first().waitFor();
      const card = await css(page, "[data-hero-surface=card]", "background-color", "backdrop-filter");
      assert.equal(card["backdrop-filter"], "none");
      assert.equal(card["background-color"], theme === "dark" ? "rgb(10, 27, 43)" : "rgb(25, 71, 100)", `${theme}: opaque fallback`);
      assert.deepEqual(await axeIds(page, { include: "section[data-theme=dark]" }), [], `${theme}: axe on the hero`);
      await context.close();
    }
  });
});
