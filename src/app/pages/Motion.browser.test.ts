import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * UI-8 motion checks (Playwright, own Vite server, mocked API). Grows with each motion milestone:
 *  M0: the default control transition no longer overrides component utilities; motion tokens resolve in the browser.
 *  M1: dialogs, sheets and menus stay within the duration budget, never block interaction and still restore focus.
 * UI8_SHOTS=<dir> writes settled-state screenshots for review.
 */

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,accept,content-type", "access-control-allow-methods": "GET,POST,OPTIONS" };
const SHOTS = process.env.UI8_SHOTS;
const BUDGET_MS = 260;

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

async function publicPage(browser: Browser, base: string, path: string, options: { width?: number; height?: number; reducedMotion?: "reduce" | "no-preference"; touch?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: options.height ?? 800 }, reducedMotion: options.reducedMotion, hasTouch: options.touch });
  const page = await context.newPage();
  await page.route("**/api/v1/**", (route) => route.fulfill({ status: 404, headers: { ...CORS, "content-type": "application/json" }, body: "{}" }));
  await page.goto(`${base}${path}`);
  await page.locator("main, #root > *").first().waitFor();
  return { page, context };
}

const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }); } };

/** "0.15s, 0.15s" -> [150, 150] */
const toMs = (value: string) => value.split(",").map((part) => Math.round(parseFloat(part) * (part.trim().endsWith("ms") ? 1 : 1000)));

test("M0: motion tokens resolve in the browser and the default control transition is token-driven", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await publicPage(browser, base, "/login");
    const tokens = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return Object.fromEntries(["--motion-instant", "--motion-fast", "--motion-base", "--motion-overlay", "--motion-exit"].map((name) => [name, style.getPropertyValue(name).trim()]));
    });
    assert.deepEqual(tokens, { "--motion-instant": "100ms", "--motion-fast": "150ms", "--motion-base": "200ms", "--motion-overlay": "240ms", "--motion-exit": "150ms" });

    // A plain link has no utility of its own, so it gets the base-layer default. (Back to Home is a Button now; the brand link is the plain one.)
    const link = page.locator('a[href="/"]:not([data-slot="button"])').first();
    const linkStyle = await link.evaluate((element) => { const s = getComputedStyle(element); return { property: s.transitionProperty, duration: s.transitionDuration }; });
    assert.match(linkStyle.property, /color/);
    assert.deepEqual([...new Set(toMs(linkStyle.duration))], [150], "default control duration comes from --motion-fast");

    // Buttons and inputs get focus-ring (box-shadow) and border feedback from the shared utility, at the same token duration.
    for (const selector of ["form button[type=submit]", "#email", "#password"]) {
      const info = await page.locator(selector).first().evaluate((element) => { const s = getComputedStyle(element); return { property: s.transitionProperty, duration: s.transitionDuration }; });
      assert.match(info.property, /box-shadow/, `${selector} eases its focus ring`);
      assert.match(info.property, /color/, `${selector} eases colour`);
      // fields use --motion-fast throughout; buttons add the instant token (100ms) for the press itself
      const durations = [...new Set(toMs(info.duration))].sort((a, b) => b - a);
      assert.deepEqual(durations, selector.startsWith("form button") ? [150, 100] : [150], `${selector} uses the motion tokens`);
    }
    const input = await page.locator("#email").evaluate((element) => getComputedStyle(element).transitionProperty);
    assert.match(input, /border-color/, "inputs ease their border on focus");
    await context.close();
  });
});

test("M0: reduced motion leaves no transition or animation time or delay on controls", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await publicPage(browser, base, "/login", { reducedMotion: "reduce" });
    const result = await page.evaluate(() => Array.from(document.querySelectorAll("button, a, input")).map((element) => {
      const s = getComputedStyle(element);
      return [s.transitionDuration, s.transitionDelay, s.animationDuration, s.animationDelay].map((value) => Math.max(...value.split(",").map((part) => parseFloat(part))));
    }));
    assert.ok(result.length > 0);
    for (const [transition, transitionDelay, animation, animationDelay] of result) {
      assert.ok(transition <= 0.001 && animation <= 0.001, "durations are neutralised");
      assert.equal(transitionDelay, 0, "no transition delay");
      assert.equal(animationDelay, 0, "no animation delay");
    }
    await context.close();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// M1: overlays (dialog, sheet, menu)
// ---------------------------------------------------------------------------------------------------------------------

type Recorded = Record<string, { name: string; duration: number; easing: string; pointerEvents: string }>;

/**
 * Records, synchronously on every state change, the animation the browser resolved for each Radix layer matching `selector`.
 * Reading the computed style inside the mutation callback is deterministic (no race with a 150-240ms animation).
 */
async function recordLayer(page: Page, selector: string) {
  await page.evaluate((sel) => {
    const store: Record<string, { name: string; duration: number; easing: string; pointerEvents: string }> = {};
    (window as unknown as { __motion: typeof store }).__motion = store;
    const scan = () => {
      for (const element of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
        const state = element.getAttribute("data-state") ?? "none";
        if (store[state] && store[state].duration > 0) continue; // a layer can resolve its animation one frame after it mounts (Popper positioning)
        const style = getComputedStyle(element);
        store[state] = { name: style.animationName, duration: Math.max(...style.animationDuration.split(",").map((part) => parseFloat(part))) * 1000, easing: style.animationTimingFunction, pointerEvents: style.pointerEvents };
      }
    };
    new MutationObserver(() => { scan(); requestAnimationFrame(scan); }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state"] });
  }, selector);
}
const recorded = (page: Page) => page.evaluate(() => (window as unknown as { __motion: Recorded }).__motion);

const authenticatedShell = async (browser: Browser, base: string, path: string, options: { width?: number; height?: number; touch?: boolean; reducedMotion?: "reduce" } = {}) => {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1366, height: options.height ?? 768 }, hasTouch: options.touch, reducedMotion: options.reducedMotion });
  await seedAuthenticatedSession(context, "motion-refresh");
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = { detail: "Not found." };
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "motion-access", refresh: "motion-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "motion@example.test", name: "Motion Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/notifications/")) body = { count: 0, next: null, previous: null, results: [], unread_count: 0, unreadCount: 0 };
    else if (url.pathname.endsWith("/approvals/") || url.pathname.endsWith("/mpas/")) body = { count: 0, next: null, previous: null, results: [] };
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  await page.locator("header").first().waitFor();
  await page.locator("main").first().waitFor();
  return { page, context };
};

test("M1: a dialog enters in the overlay budget, exits faster, never blocks input, and returns focus", { timeout: 180_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await publicPage(browser, base, "/login");
    await recordLayer(page, "[data-slot=dialog-content], [data-slot=dialog-overlay]");
    const opener = page.getByRole("button", { name: /Terms and Conditions/ }).first();
    await opener.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    // No interaction delay: the dialog is already interactive and Escape works mid-animation.
    assert.equal(await dialog.evaluate((element) => getComputedStyle(element).pointerEvents !== "none"), true, "pointer events are never disabled during the enter");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const started = Date.now();
    await page.waitForFunction((id) => document.activeElement?.textContent?.includes("Terms and Conditions") && document.activeElement.tagName === "BUTTON", undefined, { timeout: 5_000 });
    assert.ok(Date.now() - started < 600, "focus returns to the opener promptly after the exit");

    const layers = await recorded(page);
    assert.ok(layers.open && layers.closed, "both states were observed");
    assert.ok(layers.open.duration > 0 && layers.open.duration <= BUDGET_MS, `enter is within the ${BUDGET_MS}ms budget (${layers.open.duration}ms)`);
    assert.ok(layers.closed.duration > 0 && layers.closed.duration <= layers.open.duration, `exit is not slower than enter (${layers.closed.duration}ms)`);
    assert.notEqual(layers.open.pointerEvents, "none");
    await context.close();
  });
});

test("M1: a phone sheet opens in 240ms and closes in 150ms, Escape works immediately, and nothing overflows", { timeout: 180_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await publicPage(browser, base, "/view-map", { width: 390, height: 844, touch: true });
    await recordLayer(page, "[data-slot=sheet-content]");
    const trigger = page.getByRole("button", { name: "Open menu" });
    await trigger.waitFor();
    await trigger.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog");
    await sheet.waitFor();
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "no horizontal overflow while the sheet is open");
    await page.keyboard.press("Escape"); // immediately, mid-animation
    await sheet.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open menu", undefined, { timeout: 5_000 });
    const layers = await recorded(page);
    assert.equal(Math.round(layers.open.duration), 240, `sheet enter uses --motion-overlay (${layers.open.duration}ms; it used to be 500ms)`);
    assert.equal(Math.round(layers.closed.duration), 150, `sheet exit uses --motion-exit (${layers.closed.duration}ms; it used to be 300ms)`);
    assert.match(layers.open.easing, /cubic-bezier\(0\.2, 0, 0, 1\)/, "enter eases out");
    assert.match(layers.closed.easing, /cubic-bezier\(0\.4, 0, 1, 1\)/, "exit eases in");
    await context.close();
  });
});

test("M1: the authenticated drawer and account menu stay within budget and restore focus", { timeout: 180_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    // account menu (desktop)
    const desktop = await authenticatedShell(browser, base, "/dashboard");
    await recordLayer(desktop.page, "[data-slot=dropdown-menu-content]");
    const account = desktop.page.getByRole("button", { name: /Account:/ });
    await account.click();
    await desktop.page.getByRole("menu").waitFor();
    await shot(desktop.page, "m1-account-menu-1366");
    await desktop.page.keyboard.press("Escape");
    await desktop.page.getByRole("menu").waitFor({ state: "hidden" });
    await desktop.page.waitForFunction(() => document.activeElement?.textContent?.includes("Account:"), undefined, { timeout: 5_000 });
    const menu = await recorded(desktop.page);
    assert.ok(menu.open.duration <= BUDGET_MS && menu.open.duration > 0, `menu enter ${menu.open.duration}ms`);
    assert.ok(menu.closed.duration <= menu.open.duration, `menu exit ${menu.closed.duration}ms`);
    await desktop.context.close();

    // mobile drawer
    const phone = await authenticatedShell(browser, base, "/dashboard", { width: 390, height: 844, touch: true });
    await recordLayer(phone.page, "[data-slot=sheet-content]");
    const trigger = phone.page.getByRole("button", { name: "Open navigation menu" });
    await trigger.click();
    await phone.page.getByRole("dialog").waitFor();
    await phone.page.waitForTimeout(300); // settle for the screenshot only
    await shot(phone.page, "m1-drawer-390");
    await phone.page.keyboard.press("Escape");
    await phone.page.getByRole("dialog").waitFor({ state: "hidden" });
    await phone.page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open navigation menu", undefined, { timeout: 5_000 });
    const drawer = await recorded(phone.page);
    assert.equal(Math.round(drawer.open.duration), 240);
    assert.equal(Math.round(drawer.closed.duration), 150);
    await phone.context.close();
  });
});

test("M1: with reduced motion dialogs and sheets still open and close, with no animation time", { timeout: 180_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await publicPage(browser, base, "/login", { reducedMotion: "reduce" });
    await recordLayer(page, "[data-slot=dialog-content], [data-slot=dialog-overlay]");
    const opener = page.getByRole("button", { name: /Terms and Conditions/ }).first();
    await opener.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await shot(page, "m1-dialog-terms-1280");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const layers = await recorded(page);
    assert.ok(layers.open.duration <= 0.01 && layers.closed.duration <= 0.01, `reduced motion collapses enter/exit (${layers.open.duration}/${layers.closed.duration}ms)`);
    assert.equal(await dialog.count(), 0, "the dialog really unmounted");
    await page.waitForFunction(() => document.activeElement?.tagName === "BUTTON" && document.activeElement.textContent?.includes("Terms and Conditions"), undefined, { timeout: 5_000 });

    const sheetPage = await publicPage(browser, base, "/view-map", { width: 390, height: 844, touch: true, reducedMotion: "reduce" });
    await recordLayer(sheetPage.page, "[data-slot=sheet-content]");
    await sheetPage.page.getByRole("button", { name: "Open menu" }).click();
    await sheetPage.page.getByRole("dialog").waitFor();
    await shot(sheetPage.page, "m1-sheet-public-390");
    await sheetPage.page.keyboard.press("Escape");
    await sheetPage.page.getByRole("dialog").waitFor({ state: "hidden" });
    const sheet = await recorded(sheetPage.page);
    assert.ok(sheet.open.duration <= 0.01 && sheet.closed.duration <= 0.01, "sheet animation time is neutralised");
    await context.close();
    await sheetPage.context.close();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// M2: control feedback (buttons, fields, checkbox/switch utilities, tabs)
// ---------------------------------------------------------------------------------------------------------------------

const computed = (page: Page, selector: string, props: string[]) => page.locator(selector).first().evaluate((element, names) => {
  const style = getComputedStyle(element);
  return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
}, props);

test("M2: Button presses to 0.98 only while enabled, never shifts neighbours, and reduced motion applies it instantly", { timeout: 180_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await publicPage(browser, base, "/login");
    const submit = "form button[type=submit]";
    const transition = await computed(page, submit, ["transition-property", "transition-duration"]);
    assert.match(transition["transition-property"], /\bscale\b/, "buttons transition the scale property (Tailwind v4 scale-* uses `scale`, not `transform`)");
    assert.match(transition["transition-property"], /box-shadow/);
    assert.match(transition["transition-duration"], /0\.1s/, "the press itself runs on the instant token (100ms)");

    // disabled (as it is while a sign-in is checked or sent; set directly here, the rule is about any disabled button): pressing does nothing visible
    await page.locator(submit).first().evaluate((element) => { (element as HTMLButtonElement).disabled = true; });
    assert.equal(await page.locator(submit).first().isDisabled(), true);
    const box = (await page.locator(submit).first().boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(250);
    assert.equal((await computed(page, submit, ["scale"])).scale, "none", "a disabled button does not press-scale");
    await page.mouse.up();

    // enabled: scale resolves to 0.98 while pressed, neighbours keep their layout, and it releases
    await page.locator(submit).first().evaluate((element) => { (element as HTMLButtonElement).disabled = false; });
    assert.equal(await page.locator(submit).first().isEnabled(), true);
    const neighbours = ["#login-agreement", "#password", "form"];
    const layout = async () => Promise.all([...neighbours.map((selector) => page.locator(selector).first().boundingBox()), page.locator(submit).first().evaluate((element) => [(element as HTMLElement).offsetWidth, (element as HTMLElement).offsetHeight])]);
    const before = JSON.stringify(await layout());
    const enabledBox = (await page.locator(submit).first().boundingBox())!;
    await page.mouse.move(enabledBox.x + enabledBox.width / 2, enabledBox.y + enabledBox.height / 2);
    await page.mouse.down();
    await page.waitForFunction((selector) => getComputedStyle(document.querySelector(selector)!).scale === "0.98", submit, { timeout: 5_000 });
    await shot(page, "m2-button-pressed-login-1280");
    const during = JSON.parse(await (async () => JSON.stringify(await layout()))());
    const beforeParsed = JSON.parse(before);
    for (let i = 0; i < neighbours.length; i += 1) assert.deepEqual(during[i], beforeParsed[i], `pressing does not move ${neighbours[i]}`);
    assert.deepEqual(during[neighbours.length], beforeParsed[neighbours.length], "the button's layout size is unchanged (scale is visual only)");
    await page.mouse.move(2, 2); // release away from the button so it does not submit
    await page.mouse.up();
    await page.waitForFunction((selector) => getComputedStyle(document.querySelector(selector)!).scale === "none", submit, { timeout: 5_000 });
    await context.close();

    // reduced motion: the pressed state is applied with no travel time
    const reduced = await publicPage(browser, base, "/login", { reducedMotion: "reduce" });
    const reducedDuration = await computed(reduced.page, submit, ["transition-duration"]);
    assert.ok(Math.max(...reducedDuration["transition-duration"].split(",").map((part) => parseFloat(part))) <= 0.001, "press transition time is neutralised");
    await reduced.context.close();
  });
});

test("M2: text fields ease border and focus ring, and the motion utilities collapse under reduced motion", { timeout: 180_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await publicPage(browser, base, "/researchers/request");
    for (const selector of ["#rr-name", "#rr-purpose"]) {
      const info = await computed(page, selector, ["transition-property", "transition-duration"]);
      assert.match(info["transition-property"], /border-color/, `${selector} eases its border`);
      assert.match(info["transition-property"], /box-shadow/, `${selector} eases its focus ring`);
      assert.deepEqual([...new Set(toMs(info["transition-duration"]))], [150]);
    }
    // layout properties are never part of a control transition
    for (const selector of ["#rr-name", "#rr-purpose"]) {
      const property = (await computed(page, selector, ["transition-property"]))["transition-property"];
      assert.equal(/width|height|padding|margin/.test(property), false, `${selector} does not animate layout`);
    }
    // Utilities used by Checkbox (check mark), spinners and selected rows: finite, within budget, and collapsed under reduced motion.
    const probe = async (target: Page) => target.evaluate(() => {
      const results: Record<string, { duration: number; iterations: string }> = {};
      for (const name of ["motion-pop", "motion-fade-in", "motion-enter-up"]) {
        const element = document.createElement("span");
        element.className = name;
        document.body.appendChild(element);
        const style = getComputedStyle(element);
        results[name] = { duration: parseFloat(style.animationDuration), iterations: style.animationIterationCount };
        element.remove();
      }
      return results;
    });
    const normal = await probe(page);
    assert.equal(normal["motion-pop"].duration, 0.15);
    assert.ok(normal["motion-fade-in"].duration <= 0.26 && normal["motion-enter-up"].duration <= 0.2, "the data reveal is 240ms and the small-surface entry stays at 200ms");
    for (const result of Object.values(normal)) assert.equal(result.iterations, "1", "motion utilities never loop");
    await context.close();
    const reduced = await publicPage(browser, base, "/researchers/request", { reducedMotion: "reduce" });
    for (const [name, result] of Object.entries(await probe(reduced.page))) assert.ok(result.duration <= 0.001, `${name} collapses under reduced motion`);
    await reduced.context.close();
  });
});

test("M2: tabs switch instantly and keyboard navigation works while the panel fades", { timeout: 180_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await seedAuthenticatedSession(context, "motion-refresh");
    const page = await context.newPage();
    await page.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      let status = 200;
      let body: unknown = { detail: "Not found." };
      if (url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "motion-refresh" };
      else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-2", email: "staff@example.test", name: "Motion Staff", role: "Staff", status: "active", mustChangePassword: false };
      else if (url.pathname.endsWith("/notifications/") || url.pathname.endsWith("/approvals/") || url.pathname.endsWith("/mpas/")) body = { count: 0, next: null, previous: null, results: [], unread_count: 0, unreadCount: 0 };
      else status = 404;
      await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    });
    await page.goto(`${base}/dashboard/notifications`);
    const tabs = page.getByRole("tab");
    await tabs.first().waitFor({ timeout: 30_000 });
    assert.ok((await tabs.count()) >= 3);
    // click: the new tab is selected and its panel is active in the very next frame, with no wait
    await tabs.nth(1).click();
    assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true", "aria-selected updates immediately");
    assert.equal(await page.getByRole("tabpanel").getAttribute("data-state"), "active", "the new panel is active immediately");
    // keyboard: arrows move focus and selection without waiting for any fade
    // (Radix moves roving focus in a 0ms timeout, so wait on the observable state, not on time.)
    const selected = async (index: number, message: string) => {
      const started = Date.now();
      await page.waitForFunction((i) => document.querySelectorAll("[role=tab]")[i]?.getAttribute("aria-selected") === "true", index, { timeout: 2_000 });
      assert.ok(Date.now() - started < 500, message);
    };
    await tabs.nth(1).focus();
    await page.keyboard.press("ArrowRight");
    await selected(2, "ArrowRight selects the next tab without waiting for the fade");
    await page.keyboard.press("ArrowLeft");
    await selected(1, "ArrowLeft selects the previous tab immediately");
    await page.keyboard.press("ArrowLeft");
    await selected(0, "repeated navigation is never throttled by the fade");
    // the panel animation is opacity only and short
    const panel = await computed(page, "[role=tabpanel]", ["animation-duration", "animation-name"]);
    assert.ok(parseFloat(panel["animation-duration"]) <= 0.1, "panel fade is 100ms or less");
    await shot(page, "m2-tabs-1280");
    await context.close();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// M3: state transitions (route fade, loading -> content, opt-in alerts, header indicators)
// ---------------------------------------------------------------------------------------------------------------------

interface ShellOptions { role?: "Admin" | "Staff"; width?: number; height?: number; touch?: boolean; reducedMotion?: "reduce"; approvals?: number; holdIncidents?: boolean }

/** Authenticated shell with a mocked API. `holdIncidents` keeps the incident read pending until `release()` is called. */
async function shellWith(browser: Browser, base: string, path: string, options: ShellOptions = {}) {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1366, height: options.height ?? 768 }, hasTouch: options.touch, reducedMotion: options.reducedMotion });
  await seedAuthenticatedSession(context, "motion-refresh");
  const page = await context.newPage();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
  let holdIncidents = options.holdIncidents ?? false;
  const approval = (index: number) => ({ approval_request_id: `ap-${index}`, request_type: "mpa", action: "update", status: "pending", requester_id: "u-2", requester_name: "Field Staff", reviewer_id: null, reviewer_name: null, target_mpa_id: null, target_mpa_name: `Reef ${index}`, target_spatial_component_id: null, target_component_name: null, target_boundary_version_id: null, target_boundary: null, target_ordinance_id: null, result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null, result_ordinance_id: null, reason: null, rejection_reason: null, decision_note: null, submitted_at: "2026-11-09T00:00:00Z", reviewed_at: null });
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = { detail: "Not found." };
    const role = options.role ?? "Admin";
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "motion-access", refresh: "motion-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "motion@example.test", name: `Motion ${role}`, role, status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/notifications/")) body = { count: 0, next: null, previous: null, results: [], unread_count: 2, unreadCount: 2 };
    else if (url.pathname.endsWith("/approvals/")) { const results = Array.from({ length: options.approvals ?? 0 }, (_, index) => approval(index)); body = { count: results.length, next: null, previous: null, results }; }
    else if (url.pathname.endsWith("/mpas/")) body = { count: 0, next: null, previous: null, results: [] };
    else if (url.pathname.endsWith("/incidents/")) {
      if (holdIncidents) await gate;
      body = { count: 0, next: null, previous: null, results: [] };
    } else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  await page.locator("header").first().waitFor();
  await page.locator("main").first().waitFor();
  return { page, context, release: () => { holdIncidents = false; release(); } };
}

/** What the running route-content animation looks like right now. */
const routeAnimation = (page: Page) => page.evaluate(() => {
  const wrapper = document.querySelector("[data-route-content]") as HTMLElement | null;
  if (!wrapper) return null;
  const animations = wrapper.getAnimations().filter((animation) => (animation as CSSAnimation).animationName);
  const first = animations[0] as CSSAnimation | undefined;
  const keyframes = first ? (first.effect as KeyframeEffect).getKeyframes().flatMap((frame) => Object.keys(frame)).filter((key) => !["offset", "easing", "composite", "computedOffset"].includes(key)) : [];
  const style = getComputedStyle(wrapper);
  return {
    key: wrapper.getAttribute("data-route-content"),
    count: animations.length,
    name: first?.animationName ?? "none",
    properties: [...new Set(keyframes)],
    duration: first ? Number((first.effect as KeyframeEffect).getComputedTiming().duration) : 0,
    transform: style.transform,
    pointerEvents: style.pointerEvents,
    visibility: style.visibility,
  };
});

/**
 * Records, synchronously, the whole close -> open lifecycle of the next page change: when the outgoing page starts closing (and what
 * the browser resolved for it, including its direction and `inert`), when the new page mounts (and what it resolved), where the persistent
 * shell is, and when focus lands. Timestamps are performance.now(), so nothing here races a 180-380ms animation.
 */
async function recordRouteEntry(page: Page, initialKey: string | null | undefined) {
  await page.evaluate((initial) => {
    const rects = () => {
      const shell = ["header", 'nav[aria-label="Main navigation"]'].map((selector) => document.querySelector(selector));
      return JSON.stringify(shell.map((element) => {
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return [rect.x, rect.y, rect.width, rect.height].map((value) => Math.round(value * 10) / 10);
      }));
    };
    const store: Record<string, any> = { shellBefore: rects(), exits: 0, pathBefore: location.pathname };
    (window as unknown as { __route: typeof store }).__route = store;
    const ignored = ["offset", "easing", "composite", "computedOffset"];
    const leafAncestors = (from: Element | null) => {
      const offenders: string[] = [];
      for (let node: HTMLElement | null = from?.parentElement ?? null; node && node !== document.documentElement; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.transform !== "none" || style.scale !== "none" || style.translate !== "none") offenders.push(node.tagName);
      }
      return offenders;
    };
    // closing phase: the outgoing wrapper receives the closing class
    new MutationObserver(() => {
      for (const element of Array.from(document.querySelectorAll<HTMLElement>("[data-route-content]"))) {
        const closing = Array.from(element.classList).find((name) => name.startsWith("motion-page-exit"));
        if (!closing || (element as any).__recordedBy === store) continue; // earlier recorders keep their own stores
        (element as any).__recordedBy = store;
        store.exits += 1;
        const style = getComputedStyle(element);
        const map = element.querySelector(".leaflet-container");
        store.exit = {
          t: performance.now(),
          key: element.getAttribute("data-route-content"),
          category: element.getAttribute("data-route-motion"),
          className: closing,
          direction: element.getAttribute("data-exit-direction"),
          exitX: style.getPropertyValue("--page-exit-x").trim(),
          exitY: style.getPropertyValue("--page-exit-y").trim(),
          inert: element.hasAttribute("inert"),
          name: style.animationName,
          duration: parseFloat(style.animationDuration) * 1000,
          pointerEvents: style.pointerEvents,
          pathname: location.pathname,
          mapAncestorTransforms: map ? leafAncestors(map) : null,
        };
        // the lifecycle signal (not a wall-clock guess): when the closing animation itself ended
        const exitRecord = store.exit;
        element.addEventListener("animationend", (event) => { if (event.target === element && event.animationName.startsWith("motion-page-exit") && exitRecord.endedAt === undefined) exitRecord.endedAt = performance.now(); });
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"] });
    // opening phase: a new wrapper mounts
    const read = () => {
      const wrapper = document.querySelector("[data-route-content]") as HTMLElement | null;
      if (!wrapper || wrapper.getAttribute("data-route-content") === initial || store.entry) return;
      const animation = wrapper.getAnimations().find((item) => (item as CSSAnimation).animationName);
      const effect = animation?.effect as KeyframeEffect | undefined;
      const style = getComputedStyle(wrapper);
      const map = wrapper.querySelector(".leaflet-container");
      store.entry = {
        t: performance.now(),
        key: wrapper.getAttribute("data-route-content"),
        category: wrapper.getAttribute("data-route-motion"),
        direction: wrapper.getAttribute("data-route-direction"),
        enterX: style.getPropertyValue("--page-enter-x").trim(),
        enterY: style.getPropertyValue("--page-enter-y").trim(),
        inert: wrapper.hasAttribute("inert"),
        name: animation ? (animation as CSSAnimation).animationName : "none",
        duration: effect ? Number(effect.getComputedTiming().duration) : 0,
        properties: effect ? [...new Set(effect.getKeyframes().flatMap((frame) => Object.keys(frame)).filter((key) => !ignored.includes(key)))].sort() : [],
        easing: style.animationTimingFunction,
        transform: style.transform,
        pointerEvents: style.pointerEvents,
        visibility: style.visibility,
        pathname: location.pathname,
        shell: rects(),
        mapAncestorTransforms: map ? leafAncestors(map) : null,
      };
      requestAnimationFrame(() => {
        const heading = wrapper.querySelector("h1");
        const running = wrapper.getAnimations().some((item) => item.playState === "running");
        if (heading) {
          const rect = heading.getBoundingClientRect();
          store.hit = { running, ok: document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest("h1") === heading };
        }
      });
    };
    new MutationObserver(read).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-route-content"] });
    document.addEventListener("focusin", (event) => {
      const target = event.target as HTMLElement;
      if (!["H1", "MAIN"].includes(target.tagName) || store.focus) return; // pages without a heading focus <main>
      const wrapper = document.querySelector("[data-route-content]") as HTMLElement | null;
      const animation = wrapper?.getAnimations()[0];
      store.focus = { t: performance.now(), key: wrapper?.getAttribute("data-route-content") ?? null, state: animation?.playState ?? "none", time: Number(animation?.currentTime ?? -1), inCurrentWrapper: Boolean(wrapper?.contains(target)) };
    });
  }, initialKey);
}

const routeRecord = async (page: Page) => {
  await page.waitForFunction(() => Boolean((window as unknown as { __route: { entry?: unknown } }).__route.entry), undefined, { timeout: 10_000 });
  return page.evaluate(() => (window as unknown as { __route: Record<string, any> }).__route);
};

/** matrix(a, b, c, d, e, f) -> { scale: a, x: e, y: f } */
const matrixOf = (transform: string) => {
  if (transform === "none") return { scale: 1, x: 0, y: 0 };
  const parts = /matrix\(([^)]+)\)/.exec(transform)![1].split(",").map(Number);
  return { scale: parts[0], x: parts[4], y: parts[5] };
};

const settleAnimations = (page: Page) => page.evaluate(async () => { await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))); });
const navLink = (page: Page, path: string) => page.locator(`nav[aria-label="Main navigation"] a[href="${path}"]`);
const px = (value: string) => Number.parseFloat(value || "0");

test("M3 close -> open (sidebar-down): the page closes upward, the route swaps after it, the new page rises from below; shell stationary", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await shellWith(browser, base, "/dashboard");
    await page.locator("[data-route-content]").waitFor();
    // a direct load has no outgoing page: calm fade + settle, and NO travel (never pretends the user came from somewhere)
    const loadInfo = await page.locator("[data-route-content]").evaluate((element) => ({ name: getComputedStyle(element).animationName, direction: element.getAttribute("data-route-direction"), x: getComputedStyle(element).getPropertyValue("--page-enter-x").trim(), y: getComputedStyle(element).getPropertyValue("--page-enter-y").trim() }));
    assert.equal(loadInfo.name, "motion-page-enter", "a hard load opens the page");
    assert.equal(loadInfo.direction, "initial");
    assert.deepEqual([loadInfo.x, loadInfo.y], ["", ""], "no slide on a direct load");
    const initial = await routeAnimation(page);
    await settleAnimations(page);
    await recordRouteEntry(page, initial?.key);
    const before = await page.locator("main").evaluate((element) => element.scrollWidth <= element.clientWidth);
    await navLink(page, "/dashboard/notifications").click();
    // immediate acknowledgement: the chosen item looks selected at once while the real route (and aria-current) has not changed yet
    const acknowledged = await page.evaluate(() => {
      const link = document.querySelector('nav[aria-label="Main navigation"] a[href="/dashboard/notifications"]') as HTMLElement;
      const current = document.querySelector('nav[aria-label="Main navigation"] a[aria-current="page"]') as HTMLElement | null;
      return { chosenSelected: link.getAttribute("data-nav-selected") === "true", path: location.pathname, current: current?.getAttribute("href") };
    });
    assert.equal(acknowledged.chosenSelected, true, "the clicked sidebar item is selected immediately");
    assert.equal(acknowledged.path, "/dashboard", "while the page is still closing");
    assert.equal(acknowledged.current, "/dashboard", "aria-current follows the real route until the page has swapped");
    const record = await routeRecord(page);
    const { exit, entry } = record;

    // phase A: the outgoing page closed first (upward), inert, while the URL still showed the old page
    assert.ok(exit, "the current page received the closing phase");
    assert.equal(exit.pathname, "/dashboard", "the route had not changed yet when the page started to close");
    assert.equal(exit.className, "motion-page-exit");
    assert.equal(exit.direction, "sidebar-down");
    assert.equal(exit.exitY, "-10px", "moving down the sidebar, the old page leaves upward");
    assert.equal(exit.inert, true, "the closing page is inert: no usable focus, not read");
    assert.equal(Math.round(exit.duration), 180, "closing is 180ms");
    assert.equal(exit.pointerEvents, "none", "a closing page cannot be clicked twice");
    // phase B: the route changed after the close, and the new page rose from below
    assert.equal(entry.pathname, "/dashboard/notifications");
    const swapDelay = entry.t - exit.t;
    assert.ok(swapDelay >= 140 && swapDelay <= 450, `the swap waited for the close (${Math.round(swapDelay)}ms), and not longer than needed`);
    assert.equal(entry.category, "enter");
    assert.equal(entry.direction, "sidebar-down");
    assert.equal(entry.name, "motion-page-enter");
    assert.deepEqual(entry.properties, ["opacity", "transform"], "only opacity and transform animate");
    assert.equal(Math.round(entry.duration), 380, "opening is 380ms");
    assert.equal(entry.inert, false, "the new page is never inert");
    assert.match(entry.easing, /cubic-bezier\(0\.4, 0\.1, 0\.3, 1\)/, "opening uses the page-specific easing");
    const start = matrixOf(entry.transform);
    assert.ok(start.y >= 18 && start.y <= 24, `the new page starts below and rises (${start.y}px)`);
    assert.ok(Math.abs(start.x) < 0.5, "a vertical move has no horizontal travel");
    assert.ok(start.scale >= 0.985 && start.scale <= 1, `settle scale starts within 0.985-1 (${start.scale})`);
    assert.ok(Math.round(exit.duration) + Math.round(entry.duration) <= 600, "close + open stays within 600ms");
    assert.equal(entry.shell, record.shellBefore, "the header and sidebar do not move while the pages change");

    // focus lifecycle: nothing is focused in the page that is going away; the destination heading takes focus once it exists
    await page.waitForFunction(() => Boolean((window as unknown as { __route: { focus?: unknown } }).__route.focus), undefined, { timeout: 5_000 });
    const after = await page.evaluate(() => (window as unknown as { __route: Record<string, any> }).__route);
    // the heading takes focus in the same task that commits the page, while this recorder sees the mount a microtask later, so a timestamp
    // comparison is scheduling-dependent; the lifecycle fact is which page existed when focus moved: the new one, never the one that closed
    assert.equal(after.focus.key, entry.key, "focus moved only after the destination existed (the wrapper at focus time is the new page)");
    assert.equal(after.focus.inCurrentWrapper, true, "and it landed inside the new page, never the page that closed");
    if (after.hit) assert.equal(after.hit.ok, true, "the new content is hit-testable while it opens");
    await page.getByRole("button", { name: "Refresh", exact: true }).first().click({ force: true, timeout: 5_000 });

    await settleAnimations(page);
    const settled = await page.evaluate(async () => {
      const wrapper = document.querySelector("[data-route-content]") as HTMLElement;
      const heading = wrapper.querySelector("h1") as HTMLElement;
      const first = heading.getBoundingClientRect();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const second = heading.getBoundingClientRect();
      return { transform: getComputedStyle(wrapper).transform, opacity: getComputedStyle(wrapper).opacity, stable: first.x === second.x && first.y === second.y, overflow: document.documentElement.scrollWidth - window.innerWidth, wrappers: document.querySelectorAll("[data-route-content]").length, closing: wrapper.className.includes("motion-page-exit"), inert: wrapper.hasAttribute("inert") };
    });
    assert.equal(settled.transform, "none", "no lingering transform");
    assert.equal(settled.opacity, "1");
    assert.equal(settled.stable, true, "the heading is stationary once the page has opened");
    assert.equal(settled.wrappers, 1, "only one page surface exists after the transition");
    assert.equal(settled.closing || settled.inert, false, "the closing state never leaks onto the new page");
    assert.ok(settled.overflow <= 0, "no horizontal overflow");
    assert.equal(await page.locator("main").evaluate((element) => element.scrollWidth <= element.clientWidth), before);
    await shot(page, "m3-book-notifications-1366");
    await context.close();
  });
});

test("M3 direction mirror (sidebar-up): moving up the sidebar the page closes downward and the new page descends from above", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await shellWith(browser, base, "/dashboard/ordinances");
    await settleAnimations(page);
    await recordRouteEntry(page, (await routeAnimation(page))?.key);
    await navLink(page, "/dashboard/notifications").click();
    const { exit, entry } = await routeRecord(page);
    assert.equal(exit.direction, "sidebar-up");
    assert.equal(exit.exitY, "10px", "the old page leaves downward");
    assert.equal(entry.direction, "sidebar-up");
    const start = matrixOf(entry.transform);
    assert.ok(start.y <= -18 && start.y >= -24, `the new page starts above and descends (${start.y}px)`);
    assert.ok(Math.abs(start.x) < 0.5);
    await context.close();
  });
});

test("M3 hierarchy (forward / back) on map pages: horizontal direction, opacity only around the map, and no transform above Leaflet", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await shellWith(browser, base, "/dashboard/map");
    await page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    await settleAnimations(page);
    const ancestors = () => page.locator(".leaflet-container").evaluate((element) => {
      const offenders: string[] = [];
      for (let node: HTMLElement | null = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.transform !== "none" || style.scale !== "none" || style.translate !== "none") offenders.push(`${node.tagName}.${node.className.toString().slice(0, 40)}`);
      }
      return offenders;
    });
    await recordRouteEntry(page, (await routeAnimation(page))?.key);
    // D2: the page CHROME (title/actions/alerts) carries the direction; the map frame is a sibling, never inside it. Sample both phases.
    await page.evaluate(() => {
      const w = window as unknown as { __chrome: Array<{ phase: string; name: string; enterX: string; exitX: string; insideMap: boolean; hasMapAncestorTransform: boolean }> };
      w.__chrome = [];
      const take = () => {
        const chrome = document.querySelector("[data-page-chrome]") as HTMLElement | null;
        if (!chrome) return;
        const style = getComputedStyle(chrome);
        const surface = chrome.closest("[data-route-content]") as HTMLElement | null;
        const map = document.querySelector(".leaflet-container");
        let offender = false;
        for (let node: HTMLElement | null = map?.parentElement ?? null; node && node !== document.documentElement; node = node.parentElement) { const s = getComputedStyle(node); if (s.transform !== "none" || s.scale !== "none" || s.translate !== "none") offender = true; }
        w.__chrome.push({ phase: surface?.className.includes("motion-page-exit") ? "exit" : "enter", name: style.animationName, enterX: style.getPropertyValue("--page-enter-x").trim(), exitX: style.getPropertyValue("--page-exit-x").trim(), insideMap: !!chrome.querySelector(".leaflet-container"), hasMapAncestorTransform: offender });
      };
      new MutationObserver(take).observe(document.getElementById("root")!, { subtree: true, childList: true, attributes: true });
    });
    await page.getByRole("link", { name: "Edit map" }).click();
    const forward = await routeRecord(page);
    assert.equal(forward.exit.direction, "forward", "drilling into the editor is forward");
    assert.equal(forward.exit.className, "motion-page-exit-fade", "a map page closes with opacity only");
    assert.deepEqual(forward.exit.mapAncestorTransforms, [], "no transform above Leaflet while the page closes");
    assert.equal(forward.exit.exitX, "-12px", "forward: the old page leaves to the left");
    assert.equal(forward.entry.direction, "forward");
    assert.equal(forward.entry.category, "fade");
    assert.deepEqual(forward.entry.properties, ["opacity"], "opacity only on the map page wrapper");
    assert.equal(forward.entry.enterX, "24px", "forward: the new page arrives from the right");
    assert.equal(forward.entry.transform, "none");
    await page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    assert.deepEqual(await ancestors(), [], "no transform/scale/translate above the map (editor)");
    const chromeFrames = await page.evaluate(() => (window as unknown as { __chrome: Array<{ phase: string; name: string; enterX: string; exitX: string; insideMap: boolean; hasMapAncestorTransform: boolean }> }).__chrome);
    assert.ok(chromeFrames.some((frame) => frame.phase === "exit" && frame.name === "motion-page-exit" && frame.exitX === "-12px"), "forward: the old page's chrome leaves left while the map only fades");
    assert.ok(chromeFrames.some((frame) => frame.phase === "enter" && frame.name === "motion-page-enter" && frame.enterX === "24px"), "forward: the new page's chrome arrives from the right");
    assert.equal(chromeFrames.some((frame) => frame.insideMap), false, "the map is never inside the moving chrome");
    assert.equal(chromeFrames.some((frame) => frame.hasMapAncestorTransform), false, "no transform above Leaflet at any observed moment");
    await settleAnimations(page);

    await recordRouteEntry(page, forward.entry.key);
    await page.getByRole("link", { name: "View Map" }).first().click();
    const back = await routeRecord(page);
    assert.equal(back.exit.direction, "back", "returning to the parent is back");
    assert.equal(back.exit.exitX, "12px", "back: the old page leaves to the right");
    assert.equal(back.entry.direction, "back");
    assert.equal(back.entry.enterX, "-24px", "back: the new page arrives from the left");
    await page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    assert.deepEqual(await ancestors(), [], "no transform above the map (view map)");
    await context.close();
  });
});

test("M3 map page entry from the sidebar: opacity only in both phases, no transform on any Leaflet ancestor", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await shellWith(browser, base, "/dashboard/notifications");
    const initial = await routeAnimation(page);
    await settleAnimations(page);
    await recordRouteEntry(page, initial?.key);
    await navLink(page, "/dashboard/map").click();
    const { entry, exit, shellBefore } = await routeRecord(page);
    assert.equal(exit.className, "motion-page-exit", "an ordinary page closes with its normal category");
    assert.equal(entry.category, "fade", "map pages open with the opacity-only category");
    assert.equal(entry.direction, "sidebar-down");
    assert.equal(entry.name, "motion-fade-in");
    assert.deepEqual(entry.properties, ["opacity"], "opacity only");
    assert.equal(Math.round(entry.duration), 380);
    assert.equal(entry.transform, "none", "no transform on the map page wrapper");
    assert.equal(entry.shell, shellBefore, "the shell does not move");
    await page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    const ancestors = () => page.locator(".leaflet-container").evaluate((element) => {
      const offenders: string[] = [];
      for (let node: HTMLElement | null = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.transform !== "none" || style.scale !== "none" || style.translate !== "none") offenders.push(`${node.tagName}.${node.className.toString().slice(0, 40)}`);
      }
      return offenders;
    });
    assert.deepEqual(await ancestors(), [], "no transform/scale/translate on any ancestor of the map");
    await settleAnimations(page);
    assert.deepEqual(await ancestors(), []);

    // leaving the map page: its closing phase is opacity only (a page containing a map never gets a transform), then an ordinary page opens
    await recordRouteEntry(page, entry.key);
    await navLink(page, "/dashboard/ordinances").click();
    const leaving = await routeRecord(page);
    assert.equal(leaving.exit.className, "motion-page-exit-fade", "the closing phase of a map page is opacity only");
    assert.deepEqual(leaving.exit.mapAncestorTransforms, [], "no transform on a Leaflet ancestor while the page closes");
    assert.equal(leaving.entry.category, "enter");
    await context.close();
  });
});

test("M3 close -> open: repeated clicks never stack transitions, the last target wins, choosing the current page cancels, and Back during the close cancels it", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await shellWith(browser, base, "/dashboard");
    await settleAnimations(page);
    const first = await routeAnimation(page);

    // two different targets clicked back to back: one closing phase, the last intent wins
    await recordRouteEntry(page, first?.key);
    await page.evaluate(() => {
      (document.querySelector('nav[aria-label="Main navigation"] a[href="/dashboard/notifications"]') as HTMLElement).click();
      (document.querySelector('nav[aria-label="Main navigation"] a[href="/dashboard/ordinances"]') as HTMLElement).click();
    });
    await page.waitForFunction(() => location.pathname === "/dashboard/ordinances", undefined, { timeout: 10_000 });
    await settleAnimations(page);
    const stacked = await page.evaluate(() => ({ exits: (window as unknown as { __route: { exits: number } }).__route.exits, wrappers: document.querySelectorAll("[data-route-content]").length, heading: document.querySelector("h1")?.textContent }));
    assert.equal(stacked.exits, 1, "only one closing phase ran");
    assert.equal(stacked.wrappers, 1, "no stacked page surfaces");
    assert.match(stacked.heading ?? "", /Ordinances/i, "the last clicked destination won");

    // choosing the page that is already visible while another navigation waits: the pending one is cancelled and the page comes back
    await settleAnimations(page);
    await page.evaluate(() => {
      (document.querySelector('nav[aria-label="Main navigation"] a[href="/dashboard/notifications"]') as HTMLElement).click();
      (document.querySelector('nav[aria-label="Main navigation"] a[href="/dashboard/ordinances"]') as HTMLElement).click();
    });
    await page.waitForTimeout(700); // long enough for the cancelled navigation to have fired if it were going to
    const changedMind = await page.evaluate(() => {
      const wrapper = document.querySelector("[data-route-content]") as HTMLElement;
      const selected = Array.from(document.querySelectorAll('nav[aria-label="Main navigation"] a')).filter((link) => link.getAttribute("data-nav-selected") === "true").map((link) => link.getAttribute("href"));
      return { path: location.pathname, closing: wrapper.className.includes("motion-page-exit"), inert: wrapper.hasAttribute("inert"), opacity: getComputedStyle(wrapper).opacity, selected };
    });
    assert.deepEqual(changedMind, { path: "/dashboard/ordinances", closing: false, inert: false, opacity: "1", selected: ["/dashboard/ordinances"] }, "the pending navigation was cancelled, the page is restored and the sidebar highlight returned");

    // Back/Forward (D4) play the same closing phase as a click, then restore real pages
    await recordRouteEntry(page, (await routeAnimation(page))?.key);
    await page.goBack();
    await page.waitForFunction(() => location.pathname === "/dashboard", undefined, { timeout: 10_000 });
    const back = await page.evaluate(() => ({ exits: (window as unknown as { __route: { exits: number } }).__route.exits }));
    assert.equal(back.exits, 1, "browser Back plays the same single closing phase as a click");
    await settleAnimations(page);
    await page.goForward();
    await page.waitForFunction(() => location.pathname === "/dashboard/ordinances", undefined, { timeout: 10_000 });
    assert.equal(await page.locator("[data-route-content]").count(), 1);

    // Back pressed while the page is closing: the pending navigation is dropped and the page comes back
    await settleAnimations(page);
    await page.evaluate(() => {
      (document.querySelector('nav[aria-label="Main navigation"] a[href="/dashboard/notifications"]') as HTMLElement).click();
      window.history.back();
    });
    await page.waitForFunction(() => location.pathname === "/dashboard", undefined, { timeout: 10_000 });
    // history is authoritative (D4): the page closes (180ms), the destination opens (380ms). Wait for that to be DONE, then give the dropped click time to
    // fire if it were going to (a fixed 600ms was shorter than close + open on a loaded machine and caught the opening mid-fade).
    await page.waitForFunction(() => document.querySelector("[data-route-content]")?.getAttribute("data-route-content") === "/dashboard" && document.querySelectorAll("[data-route-content]").length === 1, undefined, { timeout: 10_000 });
    await settleAnimations(page);
    await page.waitForTimeout(500);
    const cancelled = await page.evaluate(() => {
      const wrapper = document.querySelector("[data-route-content]") as HTMLElement;
      return { path: location.pathname, closing: wrapper.className.includes("motion-page-exit"), inert: wrapper.hasAttribute("inert"), opacity: getComputedStyle(wrapper).opacity, wrappers: document.querySelectorAll("[data-route-content]").length };
    });
    assert.deepEqual(cancelled, { path: "/dashboard", closing: false, inert: false, opacity: "1", wrappers: 1 }, "Back wins: no stale navigation, and the visible page is neither left closed nor inert");
    await context.close();
  });
});

test("M3 close -> open (public): book model for forward/back, a layer drop for Landing -> Researcher Portal, neutral for lateral; Landing and the public map are opacity-only", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    type Expect = { exitClass: string; entryCategory: string; path: string; direction: string; exitX?: string; exitY?: string; enterX?: string; enterY?: string };
    const step = async (page: Page, action: () => Promise<void>, expectation: Expect) => {
      await settleAnimations(page);
      const current = (await routeAnimation(page))?.key;
      await recordRouteEntry(page, current);
      await action();
      const { exit, entry } = await routeRecord(page);
      const label = `${expectation.direction} -> ${expectation.path}`;
      assert.equal(exit?.className, expectation.exitClass, `${label}: closing category`);
      assert.equal(exit?.direction, expectation.direction, `${label}: closing direction`);
      assert.equal(entry.direction, expectation.direction, `${label}: opening direction`);
      assert.equal(exit?.pathname === entry.pathname, false, `${label}: the route changed after the close`);
      assert.equal(entry.pathname, expectation.path);
      assert.equal(entry.category, expectation.entryCategory, `${label}: opening category`);
      assert.equal(Math.round(exit.duration), 180);
      assert.equal(Math.round(entry.duration), 380);
      // the route swaps only after the closing animation has ended: compare with the animation's own animationend, not a wall-clock gap
      assert.ok(exit.endedAt !== undefined, `${label}: the closing animation ran to its end`);
      assert.ok(entry.t >= exit.endedAt, `${label}: the page closed before the next opened (entry ${Math.round(entry.t - exit.t)}ms after the close began, the close ended at ${Math.round(exit.endedAt - exit.t)}ms)`);
      // distances come from the semantic direction (CSS variables), so the signs below are the whole story
      if (expectation.exitX !== undefined) assert.equal(exit.exitX, expectation.exitX, `${label}: closing x`);
      if (expectation.exitY !== undefined) assert.equal(exit.exitY, expectation.exitY, `${label}: closing y`);
      if (expectation.enterX !== undefined) assert.equal(entry.enterX, expectation.enterX, `${label}: opening x`);
      if (expectation.enterY !== undefined) assert.equal(entry.enterY, expectation.enterY, `${label}: opening y`);
      await settleAnimations(page);
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, `${label}: no overflow`);
      return entry;
    };
    const clickHref = (page: Page, href: string) => page.evaluate((target) => { (document.querySelector(`a[href="${target}"]`) as HTMLElement).click(); }, href);
    const { page, context } = await publicPage(browser, base, "/");
    await page.getByRole("heading", { level: 1 }).waitFor();
    // direct load: the opening phase only, no travel (Landing: opacity-only surface, the hero group fades and settles; the media is not transformed)
    const landing = await page.locator("[data-route-content]").evaluate((element) => ({ name: getComputedStyle(element).animationName, direction: element.getAttribute("data-route-direction"), x: getComputedStyle(element).getPropertyValue("--page-enter-x").trim(), y: getComputedStyle(element).getPropertyValue("--page-enter-y").trim() }));
    assert.equal(landing.name, "motion-fade-in", "Landing's surface is opacity-only (it holds a media background)");
    assert.equal(landing.direction, "initial");
    assert.deepEqual([landing.x, landing.y], ["", ""], "nothing on Landing slides on a hard load");
    assert.equal(await page.locator(".motion-page-enter").first().evaluate((element) => getComputedStyle(element).animationName), "motion-page-enter", "the hero content group opens with the page transition");
    assert.equal(await page.locator("[data-hero-media]").evaluate((element) => { let node: HTMLElement | null = element as HTMLElement; while (node && node.tagName !== "BODY") { if (getComputedStyle(node).transform !== "none") return false; node = node.parentElement; } return true; }), true, "the hero media background has no transformed ancestor");
    await shot(page, "m3-book-landing-1280");

    // Landing <-> Login: a book. Forward pulls the current page LEFT and the next page arrives from the RIGHT; back is the mirror.
    await step(page, () => page.getByRole("banner").getByRole("link", { name: "Admin & Staff Login" }).click(), { exitClass: "motion-page-exit-fade", entryCategory: "enter", path: "/login", direction: "forward", exitX: "-12px", enterX: "24px" });
    await step(page, () => page.getByRole("link", { name: /Back to Home/ }).first().click(), { exitClass: "motion-page-exit", entryCategory: "fade", path: "/", direction: "back", exitX: "12px", enterX: "-24px" });

    // Landing -> Researcher Portal: a layer drops in from above (28-40px); Landing only fades and recedes
    const drop = await step(page, () => page.getByRole("link", { name: "Researcher Portal" }).first().click(), { exitClass: "motion-page-exit-fade", entryCategory: "enter", path: "/researchers", direction: "layer-down", exitX: "", exitY: "", enterX: "", enterY: "-36px" });
    assert.equal(drop.transform === "none" || matrixOf(drop.transform).y < 0, true, "the portal starts above its resting place");
    // Researcher Portal -> Landing: the layer lifts away upward, Landing is revealed beneath with no sideways travel
    await step(page, () => clickHref(page, "/"), { exitClass: "motion-page-exit", entryCategory: "fade", path: "/", direction: "layer-up", exitX: "", exitY: "-28px", enterX: "", enterY: "" });
    await step(page, () => page.getByRole("link", { name: "Researcher Portal" }).first().click(), { exitClass: "motion-page-exit-fade", entryCategory: "enter", path: "/researchers", direction: "layer-down", enterY: "-36px" });

    // inside the Researcher section: the book model (NOT the layer drop); lateral siblings are neutral
    await step(page, () => clickHref(page, "/researchers/request"), { exitClass: "motion-page-exit", entryCategory: "enter", path: "/researchers/request", direction: "forward", exitX: "-12px", enterX: "24px", enterY: "" });
    await step(page, () => clickHref(page, "/researchers/data"), { exitClass: "motion-page-exit", entryCategory: "enter", path: "/researchers/data", direction: "neutral", exitX: "", enterX: "", enterY: "" });
    await step(page, () => clickHref(page, "/researchers"), { exitClass: "motion-page-exit", entryCategory: "enter", path: "/researchers", direction: "back", exitX: "12px", enterX: "-24px", enterY: "" });
    await step(page, () => clickHref(page, "/"), { exitClass: "motion-page-exit", entryCategory: "fade", path: "/", direction: "layer-up", exitY: "-28px" });

    // Landing <-> Public Map: forward/back around a map: the map wrapper is opacity only and never carries a transform
    const toMap = await step(page, () => page.getByRole("link", { name: "Explore the map" }).first().click(), { exitClass: "motion-page-exit-fade", entryCategory: "fade", path: "/view-map", direction: "forward", exitX: "-12px", enterX: "24px" });
    assert.equal(toMap.transform, "none", "the public map wrapper has no transform");
    await page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    assert.deepEqual(await page.locator(".leaflet-container").evaluate((element) => { const offenders: string[] = []; for (let node: HTMLElement | null = element.parentElement; node && node !== document.documentElement; node = node.parentElement) { const style = getComputedStyle(node); if (style.transform !== "none" || style.scale !== "none" || style.translate !== "none") offenders.push(node.tagName); } return offenders; }), [], "no transformed ancestor above the public map");
    await settleAnimations(page);
    // map state (query) changes never replay the page transition
    await page.evaluate(() => { window.history.pushState({}, "", "/view-map?mpa=1"); window.dispatchEvent(new PopStateEvent("popstate")); });
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.querySelector("[data-route-content]")!.getAnimations().length), 0, "a query change on the public map does not replay the page transition");
    const backFromMap = await step(page, () => page.getByRole("link", { name: /Home/ }).first().click(), { exitClass: "motion-page-exit-fade", entryCategory: "fade", path: "/", direction: "back", exitX: "12px", enterX: "-24px" });
    assert.equal(backFromMap.transform, "none");
    await context.close();
  });
});

test("M3 direct loads are fade-only on every surface: no layer drop, no book direction, no vertical travel, no closing phase", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    for (const path of ["/", "/login", "/researchers", "/researchers/request", "/view-map"]) {
      const { page, context } = await publicPage(browser, base, path);
      await recordRouteEntry(page, null);
      const info = await page.locator("[data-route-content]").evaluate((element) => {
        const style = getComputedStyle(element);
        return { direction: element.getAttribute("data-route-direction"), enterX: style.getPropertyValue("--page-enter-x").trim(), enterY: style.getPropertyValue("--page-enter-y").trim(), exits: element.className.includes("motion-page-exit") };
      });
      assert.deepEqual(info, { direction: "initial", enterX: "", enterY: "", exits: false }, `${path}: a direct load has no direction and no closing phase`);
      await context.close();
    }
    // the authenticated shell too (session restored on a direct URL), and the sidebar signs are untouched
    const shell = await shellWith(browser, base, "/dashboard/ordinances");
    const restored = await shell.page.locator("[data-route-content]").evaluate((element) => ({ direction: element.getAttribute("data-route-direction"), enterY: getComputedStyle(element).getPropertyValue("--page-enter-y").trim() }));
    assert.deepEqual(restored, { direction: "initial", enterY: "" });
    await settleAnimations(shell.page);
    await recordRouteEntry(shell.page, (await routeAnimation(shell.page))?.key);
    await navLink(shell.page, "/dashboard/admin-approvals").click();
    const down = await routeRecord(shell.page);
    assert.equal(down.entry.direction, "sidebar-down");
    assert.equal(down.entry.enterY, "22px", "vertical grammar is unchanged: lower destination rises from below");
    assert.equal(down.exit.exitY, "-10px");
    await shell.context.close();
  });
});

test("M3 link-buttons (Button asChild renders <a>) get the same press feedback as buttons", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await publicPage(browser, base, "/");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await settleAnimations(page);
    const link = page.getByRole("link", { name: "Researcher Portal" }).first();
    const box = (await link.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForFunction(() => { const element = Array.from(document.querySelectorAll("a")).find((anchor) => anchor.textContent?.includes("Researcher Portal")); return element ? getComputedStyle(element).scale === "0.98" : false; }, undefined, { timeout: 5_000 });
    await page.mouse.move(2, 2); // release away so the link is not followed
    await page.mouse.up();
    await context.close();
  });
});

test("M3 close -> open under reduced motion: no closing phase, no wait, no slide or scale, on every surface", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    // authenticated
    const shell = await shellWith(browser, base, "/dashboard", { reducedMotion: "reduce" });
    await recordRouteEntry(shell.page, (await routeAnimation(shell.page))?.key);
    // time from the click REACHING THE PAGE (not from the test starting the click: Playwright's actionability checks and a loaded machine add hundreds of ms
    // that have nothing to do with the app) to the new page being mounted. A closing phase would add at least its 180ms animation.
    await shell.page.evaluate(() => document.addEventListener("click", () => { (window as unknown as { __clickAt: number }).__clickAt = performance.now(); }, { capture: true, once: true }));
    await navLink(shell.page, "/dashboard/notifications").click();
    const record = await routeRecord(shell.page);
    const clickAt = await shell.page.evaluate(() => (window as unknown as { __clickAt: number }).__clickAt);
    assert.equal(record.exits, 0, "no closing phase under reduced motion");
    assert.equal(await shell.page.locator("[inert], [class*='motion-page-exit']").count(), 0, "nothing was left inert or closing");
    assert.ok(record.entry.t - clickAt < 150, `navigation did not wait for an invisible transition (${Math.round(record.entry.t - clickAt)}ms from the click reaching the page)`);
    const wrapper = await shell.page.locator("[data-route-content]").evaluate((element) => { const style = getComputedStyle(element); return { animationName: style.animationName, transform: style.transform, translate: style.translate, scale: style.scale, opacity: style.opacity }; });
    assert.deepEqual(wrapper, { animationName: "none", transform: "none", translate: "none", scale: "none", opacity: "1" });
    assert.equal(record.entry.direction, "sidebar-down", "the direction metadata still exists, with no visual effect");
    await shell.context.close();
    // public
    const publicSite = await publicPage(browser, base, "/", { reducedMotion: "reduce" });
    await publicSite.page.getByRole("heading", { level: 1 }).waitFor();
    await recordRouteEntry(publicSite.page, (await routeAnimation(publicSite.page))?.key);
    await publicSite.page.getByRole("banner").getByRole("link", { name: "Admin & Staff Login" }).click();
    const publicRecord = await routeRecord(publicSite.page);
    assert.equal(publicRecord.exits, 0);
    assert.equal(await publicSite.page.locator("[data-route-content]").evaluate((element) => getComputedStyle(element).animationName), "none");
    await publicSite.context.close();
  });
});

test("M3 route key: detail routes and query changes never remount or replay, other pages do; map pages stay stable", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await shellWith(browser, base, "/dashboard/research-data-requests");
    const wrapper = page.locator("[data-route-content]");
    await wrapper.waitFor();
    await settleAnimations(page); // the hard load plays its opening phase; nothing after it should replay
    await page.evaluate(() => { (document.querySelector("[data-route-content]") as HTMLElement).dataset.marker = "same-node"; });
    const go = (path: string) => page.evaluate((target) => { window.history.pushState({}, "", target); window.dispatchEvent(new PopStateEvent("popstate")); }, path);
    // list -> detail (:requestId): same logical page, same wrapper node, no fade
    await go("/dashboard/research-data-requests/abc-123");
    await page.waitForFunction(() => location.pathname.endsWith("abc-123"));
    await page.waitForTimeout(100);
    assert.equal(await page.locator("[data-route-content]").getAttribute("data-marker"), "same-node", "a detail route does not remount the page");
    assert.equal((await routeAnimation(page))?.count, 0, "and does not replay the fade");
    // query-string changes (filters, internal selection) never replay it either
    await go("/dashboard/research-data-requests/abc-123?status=pending");
    await page.waitForTimeout(100);
    assert.equal(await page.locator("[data-route-content]").getAttribute("data-marker"), "same-node");
    // another page replaces it and fades
    await go("/dashboard/notifications");
    await page.waitForFunction(() => location.pathname.endsWith("notifications") && document.querySelector("[data-route-content]")?.getAttribute("data-marker") === null); // history moves close the page first (D4), then swap it
    assert.equal(await page.locator("[data-route-content]").getAttribute("data-marker"), null, "a different page gets a fresh wrapper");
    assert.equal(await page.locator("[data-route-content]").evaluate((element) => getComputedStyle(element).animationName), "motion-page-enter", "a different page enters");

    // Map Editor and View Map: the wrapper never carries a transform, the map renders, and selection-style query changes do not replay the fade
    await go("/dashboard/map");
    await page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    const map = await routeAnimation(page);
    assert.equal(map?.transform, "none");
    assert.ok((await page.locator("[data-route-content] .leaflet-container").count()) > 0, "the map lives inside the wrapper");
    await page.evaluate(async () => { await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))); });
    await go("/dashboard/map?mpa=selected-1");
    await page.waitForTimeout(100);
    assert.equal((await routeAnimation(page))?.count, 0, "selection/query changes on the map never replay the fade");
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);
    await context.close();
  });
});

test("M3 loading -> content: loading shows at once, content is not delayed, one finite fade on the container, no row animation, no replay on refetch", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context, release } = await shellWith(browser, base, "/dashboard/field-incidents", { role: "Staff", holdIncidents: true });
    // while the read is pending the skeleton is already on screen (nothing waits for animation)
    await page.locator("tbody").first().waitFor();
    assert.ok((await page.locator("tbody [class*='animate-pulse']").count()) > 0, "skeleton rows render immediately");
    assert.equal((await page.locator("tbody").first().evaluate((element) => element.getAnimations().length)), 0, "the loading body has no reveal animation");
    // Record the reveal synchronously when its class lands (a finished fade is no longer listed, so reading later would race it).
    await page.evaluate(() => {
      const store: { reveals: Array<{ iterations: number; duration: number; rows: number[]; properties: string[] }> } = { reveals: [] };
      (window as unknown as { __reveal: typeof store }).__reveal = store;
      new MutationObserver(() => {
        const body = document.querySelector("tbody");
        if (!body || !body.className.includes("motion-fade-in") || store.reveals.length > 0) return;
        const animation = body.getAnimations({ subtree: false }).find((item) => (item as CSSAnimation).animationName === "motion-fade-in");
        const effect = animation?.effect as KeyframeEffect | undefined;
        if (!effect) return;
        store.reveals.push({
          iterations: Number(effect.getComputedTiming().iterations),
          duration: Number(effect.getComputedTiming().duration),
          rows: Array.from(body.querySelectorAll("tr")).map((row) => row.getAnimations({ subtree: false }).length),
          properties: [...new Set(effect.getKeyframes().flatMap((frame) => Object.keys(frame)).filter((key) => !["offset", "easing", "composite", "computedOffset"].includes(key)))],
        });
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
    });
    release();
    await page.getByText("No incidents match this view.").waitFor({ timeout: 10_000 });
    await page.waitForFunction(() => (window as unknown as { __reveal: { reveals: unknown[] } }).__reveal.reveals.length > 0, undefined, { timeout: 5_000 });
    const [body] = (await page.evaluate(() => (window as unknown as { __reveal: { reveals: Array<{ iterations: number; duration: number; rows: number[]; properties: string[] }> } }).__reveal.reveals));
    assert.equal(body.iterations, 1, "the loaded container fades in once (finite)");
    assert.ok(body.duration >= 220 && body.duration <= 260, `data reveal is ${body.duration}ms (220-260ms)`);
    assert.deepEqual(body.properties, ["opacity"], "opacity only");
    assert.ok(body.rows.every((count) => count === 0), "individual rows are never animated");
    // refetch (Refresh) keeps the content and must not replay the reveal
    await page.evaluate(async () => { await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))); });
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await page.waitForTimeout(400);
    const replay = await page.locator("tbody").first().evaluate((element) => element.getAnimations({ subtree: false }).filter((animation) => (animation as CSSAnimation).animationName === "motion-fade-in").length);
    assert.equal(replay, 0, "a refetch never replays the reveal");
    await context.close();
  });
});

test("M3 InlineAlert: static by default, finite 150ms entry when opted in, collapsed under reduced motion", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    // default: the shell's "No MPAs are currently available" banner is a plain InlineAlert
    const shell = await shellWith(browser, base, "/dashboard");
    const banner = shell.page.getByText("No MPAs are currently available from the management service.");
    await banner.waitFor();
    const staticInfo = await banner.locator("xpath=ancestor::div[contains(@class,'rounded-lg')][1]").evaluate((element) => ({ name: getComputedStyle(element).animationName, animations: element.getAnimations().length }));
    assert.deepEqual(staticInfo, { name: "none", animations: 0 }, "alerts are static unless they opt in");
    await shell.context.close();

    // opt-in: a failed login raises the error alert with the shared entry
    const attempt = async (reducedMotion?: "reduce") => {
      const { page, context } = await publicPage(browser, base, "/login", { reducedMotion });
      await page.locator("#email").fill("someone@example.org");
      await page.locator("#password").fill("not-a-real-password");
      await page.locator("form button[type=submit]").first().click();
      const alert = page.getByRole("alert").filter({ hasText: /./ }).first();
      await alert.waitFor();
      const info = await alert.evaluate((element) => {
        const style = getComputedStyle(element);
        const rule = Array.from(document.styleSheets).flatMap((sheet) => { try { return Array.from(sheet.cssRules); } catch { return []; } }).find((candidate) => candidate instanceof CSSKeyframesRule && candidate.name === "motion-enter-up") as CSSKeyframesRule | undefined;
        const properties = rule ? [...new Set(Array.from(rule.cssRules).flatMap((frame) => Array.from((frame as CSSKeyframeRule).style)))].sort() : [];
        return { name: style.animationName, computedDuration: style.animationDuration, iterations: style.animationIterationCount, properties };
      });
      await page.evaluate(async () => { await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))); });
      await shot(page, reducedMotion ? "m3-login-error-reduced-1280" : "m3-login-error-1280");
      await context.close();
      return info;
    };
    const normal = await attempt();
    assert.equal(normal.name, "motion-enter-up");
    assert.equal(normal.computedDuration, "0.15s", "entry uses --motion-fast");
    assert.equal(normal.iterations, "1", "once, no loop");
    assert.deepEqual(normal.properties, ["opacity", "transform"], "opacity + a 4px rise only");
    const reduced = await attempt("reduce");
    assert.ok(parseFloat(reduced.computedDuration) <= 0.001, `reduced motion collapses the entry (${reduced.computedDuration})`);
  });
});

test("M3 header indicators pop in when they appear and are never looped", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await shellWith(browser, base, "/dashboard", { approvals: 3 });
    const pill = page.getByRole("link", { name: /Admin approvals/ });
    await pill.waitFor();
    const info = await pill.evaluate((element) => {
      const style = getComputedStyle(element);
      return { name: style.animationName, iterations: style.animationIterationCount, duration: style.animationDuration };
    });
    assert.equal(info.name, "motion-pop");
    assert.equal(info.iterations, "1");
    assert.equal(info.duration, "0.15s");
    await context.close();
  });
});

const ADMIN_WALK = ["/dashboard/notifications", "/dashboard/ordinances", "/dashboard/ecosystem", "/dashboard/effectiveness", "/dashboard/admin-approvals", "/dashboard/reports", "/dashboard/map", "/dashboard/map/edit"];
const STAFF_WALK = ["/dashboard/notifications", "/dashboard/field-incident-log", "/dashboard/field-incidents", "/dashboard/ordinances", "/dashboard/ecosystem", "/dashboard/effectiveness", "/dashboard/map"];

test("M3 click-through: every sidebar step enters immediately (focus lands in the first frames), the shell never moves, map pages stay opacity-only", { timeout: 600_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    for (const [role, walk] of [["Admin", ADMIN_WALK], ["Staff", STAFF_WALK]] as const) {
      const { page, context } = await shellWith(browser, base, "/dashboard", { role });
      const latencies: string[] = [];
      let from = (await routeAnimation(page))?.key;
      for (const path of walk) {
        const link = page.locator(`nav[aria-label="Main navigation"] a[href="${path}"]`);
        const viaNav = (await link.count()) > 0;
        await recordRouteEntry(page, from); // observe first, then navigate, so the entry is never missed
        console.log(`STEP ${role} ${path}`);
        const started = Date.now();
        if (viaNav) await link.click();
        else await page.evaluate((target) => { window.history.pushState({}, "", target); window.dispatchEvent(new PopStateEvent("popstate")); }, path); // Map Editor has no nav item: reach it the way the app does
        const record = await routeRecord(page);
        await page.waitForFunction(() => Boolean((window as unknown as { __route: { focus?: unknown } }).__route.focus), undefined, { timeout: 10_000 });
        const latency = Date.now() - started;
        const done = await page.evaluate(() => (window as unknown as { __route: Record<string, any> }).__route);
        const spatial = path === "/dashboard/map" || path === "/dashboard/map/edit";
        assert.equal(record.entry.category, spatial ? "fade" : "enter", `${role} ${path}: category`);
        assert.deepEqual(record.entry.properties, spatial ? ["opacity"] : ["opacity", "transform"], `${role} ${path}: animated properties`);
        assert.equal(record.entry.shell, record.shellBefore, `${role} ${path}: header and sidebar did not move`);
        assert.ok(done.focus.state === "none" || done.focus.state === "finished" || done.focus.time < record.entry.duration, `${role} ${path}: focus did not wait for the entry`);
        latencies.push(`${path} ${record.entry.duration}ms entry, ${latency}ms click->heading focus`);
        await page.evaluate(async () => { await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))); });
        assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, `${role} ${path}: no overflow`);
        from = record.entry.key;
      }
      console.log(`CLICK-THROUGH ${role}\n  ${latencies.join("\n  ")}`);
      await context.close();
    }
  });
});

test("M3 frames (screenshots only): the page entry at 0%, 40% and 100% of its progress", { timeout: 240_000, skip: !SHOTS }, async () => {
  await withBrowser(async ({ browser, base }) => {
    for (const [path, name] of [["/dashboard/ordinances", "ordinary"], ["/dashboard/map", "map"]] as const) {
      const { page, context } = await shellWith(browser, base, "/dashboard/notifications");
      if (name === "ordinary") {
        // the closing phase, sampled without navigating: add the closing class, pause it, and step through its progress
        await settleAnimations(page);
        for (const progress of [0, 0.5, 1]) {
          await page.evaluate((fraction) => {
            const wrapper = document.querySelector("[data-route-content]") as HTMLElement;
            wrapper.setAttribute("data-exit-direction", "sidebar-down"); // moving down the sidebar: the old page leaves upward
            wrapper.classList.add("motion-page-exit");
            const animation = wrapper.getAnimations().find((item) => (item as CSSAnimation).animationName === "motion-page-exit")!;
            animation.pause();
            animation.currentTime = Number((animation.effect as KeyframeEffect).getComputedTiming().duration) * fraction;
          }, progress);
          await page.waitForTimeout(60);
          await shot(page, `m3-frame-close-${Math.round(progress * 100)}`);
          await page.evaluate(() => { const wrapper = document.querySelector("[data-route-content]") as HTMLElement; wrapper.classList.remove("motion-page-exit"); wrapper.removeAttribute("data-exit-direction"); });
        }
      }
      await page.evaluate(() => {
        // pause the entry the moment it starts so frames can be sampled deterministically
        new MutationObserver(() => {
          const wrapper = document.querySelector("[data-route-content]");
          wrapper?.getAnimations().forEach((animation) => { if (animation.playState === "running") animation.pause(); });
        }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-route-content"] });
      });
      await page.locator(`nav[aria-label="Main navigation"] a[href="${path}"]`).click();
      await page.waitForFunction((target) => location.pathname === target, path, { timeout: 30_000 }); // the old page closes first; sample the NEW page
      await page.locator("[data-route-content] h1, [data-route-content] .leaflet-container").first().waitFor({ timeout: 30_000 });
      for (const progress of [0, 0.4, 1]) {
        await page.evaluate((fraction) => {
          const wrapper = document.querySelector("[data-route-content]");
          wrapper?.getAnimations().forEach((animation) => { animation.currentTime = Number((animation.effect as KeyframeEffect).getComputedTiming().duration) * fraction; });
        }, progress);
        await page.waitForTimeout(60);
        await shot(page, `m3-frame-${name}-${Math.round(progress * 100)}`);
      }
      await context.close();
    }
  });
});

test("M3 public frames (screenshots only): forward, layer drop and layer lift sampled mid-animation", { timeout: 300_000, skip: !SHOTS }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const pauseNewPage = (page: Page) => page.evaluate(() => {
      new MutationObserver(() => {
        document.querySelector("[data-route-content]")?.getAnimations().forEach((animation) => { if (animation.playState === "running") animation.pause(); });
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-route-content"] });
    });
    const sample = async (page: Page, name: string, fraction: number) => {
      await page.evaluate((value) => {
        document.querySelector("[data-route-content]")?.getAnimations().forEach((animation) => { animation.currentTime = Number((animation.effect as KeyframeEffect).getComputedTiming().duration) * value; });
      }, fraction);
      await page.waitForTimeout(60);
      await shot(page, name);
    };
    // Landing -> Login (forward): the Login page arrives from the right
    let { page, context } = await publicPage(browser, base, "/");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await settleAnimations(page);
    await pauseNewPage(page);
    await page.getByRole("banner").getByRole("link", { name: "Admin & Staff Login" }).click();
    await page.waitForFunction(() => document.querySelector("[data-route-content]")?.getAttribute("data-route-content") === "/login"); // the NEW surface, not the one that is leaving
    await sample(page, "m3-frame-forward-open-40", 0.4);
    await context.close();
    // Landing -> Researcher Portal (layer-down): the portal drops in from above
    ({ page, context } = await publicPage(browser, base, "/"));
    await page.getByRole("heading", { level: 1 }).waitFor();
    await settleAnimations(page);
    await pauseNewPage(page);
    await page.getByRole("link", { name: "Researcher Portal" }).first().click();
    await page.waitForFunction(() => document.querySelector("[data-route-content]")?.getAttribute("data-route-content") === "/researchers");
    await sample(page, "m3-frame-layer-down-open-40", 0.4);
    await context.close();
    // Researcher Portal -> Landing (layer-up): the portal lifts away upward (closing phase sampled without navigating)
    ({ page, context } = await publicPage(browser, base, "/researchers"));
    await page.getByRole("heading", { level: 1 }).first().waitFor();
    await settleAnimations(page);
    await page.evaluate(() => {
      const wrapper = document.querySelector("[data-route-content]") as HTMLElement;
      wrapper.setAttribute("data-exit-direction", "layer-up");
      wrapper.classList.add("motion-page-exit");
      const animation = wrapper.getAnimations().find((item) => (item as CSSAnimation).animationName === "motion-page-exit")!;
      animation.pause();
      animation.currentTime = Number((animation.effect as KeyframeEffect).getComputedTiming().duration) * 0.6;
    });
    await page.waitForTimeout(60);
    await shot(page, "m3-frame-layer-up-close-60");
    await context.close();
  });
});

export { BUDGET_MS, shot, toMs };

// ---------------------------------------------------------------------------------------------------------------------
// Transition stage: a sliding / scaling page never adds scrollbars while it moves, and nothing stale remains afterwards
// ---------------------------------------------------------------------------------------------------------------------

/** Samples the scroll overflow of `selector` ("html" or "#app-main") every animation frame; returns the maxima. */
const watchOverflow = (page: Page, selector: string) => page.evaluate((sel) => {
  const w = window as unknown as { __overflow: { x: number; y: number }; __overflowRun: boolean };
  w.__overflow = { x: 0, y: 0 }; w.__overflowRun = true;
  const target = () => (sel === "html" ? document.documentElement : document.querySelector(sel)) as HTMLElement | null;
  const tick = () => {
    const element = target();
    if (element) {
      w.__overflow.x = Math.max(w.__overflow.x, element.scrollWidth - element.clientWidth);
      // vertical: what the scroller needs beyond what the page's own (untransformed) stage needs. Content that loads in or out changes the stage
      // itself and is legitimate; only the overshoot of a moving page past its stage is a defect.
      const stage = document.querySelector("[data-route-stage]") as HTMLElement | null;
      const stageNeed = stage ? stage.getBoundingClientRect().bottom - element.getBoundingClientRect().top + element.scrollTop : 0;
      const need = sel === "html" ? element.scrollHeight - element.clientHeight : element.scrollHeight - Math.max(element.clientHeight, stageNeed);
      w.__overflow.y = Math.max(w.__overflow.y, need);
    }
    if (w.__overflowRun) requestAnimationFrame(tick);
  };
  tick();
}, selector);
const readOverflow = (page: Page, selector: string) => page.evaluate((sel) => {
  const w = window as unknown as { __overflow: { x: number; y: number }; __overflowRun: boolean };
  w.__overflowRun = false;
  const element = (sel === "html" ? document.documentElement : document.querySelector(sel)) as HTMLElement;
  return { max: w.__overflow, settledX: element.scrollWidth - element.clientWidth, settledY: element.scrollHeight - element.clientHeight, lock: [getComputedStyle(document.documentElement).overflow, getComputedStyle(document.body).overflow, document.body.style.overflow, document.documentElement.style.overflow, document.body.style.position] };
}, selector);

test("transition stage: public page slides and layers never flash a horizontal scrollbar or grow a vertical one, and leave no scroll lock", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      const { page, context } = await publicPage(browser, base, "/", viewport);
      await page.getByRole("heading", { level: 1 }).waitFor();
      await settleAnimations(page);
      let before = await page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight);
      const step = async (label: string, action: () => Promise<void>) => {
        await watchOverflow(page, "html");
        await action();
        await page.waitForTimeout(950);
        await settleAnimations(page);
        const result = await readOverflow(page, "html");
        const legit = Math.max(before, result.settledY);
        assert.equal(result.max.x, 0, `${viewport.width}px ${label}: no horizontal overflow at any frame (peaked at ${result.max.x}px)`);
        assert.ok(result.max.y <= legit, `${viewport.width}px ${label}: the animation never added vertical scroll (peak ${result.max.y}px, real content needs at most ${legit}px)`);
        assert.equal(result.settledX, 0, `${viewport.width}px ${label}: settled with no horizontal overflow`);
        assert.deepEqual(result.lock.filter((value) => value === "hidden" || value === "fixed" || value === "clip"), [], `${viewport.width}px ${label}: no scroll lock left on html/body`);
        before = result.settledY;
      };
      await step("Landing -> Login", async () => {
        if (viewport.width >= 768) { await page.getByRole("banner").getByRole("link", { name: "Admin & Staff Login" }).click(); return; }
        await page.getByRole("button", { name: "Open menu" }).click(); // phones: the login link is in the menu sheet
        await page.getByRole("dialog").getByRole("link", { name: "Admin & Staff Login" }).click();
      });
      assert.equal(before, 0, "Login fits its viewport: no scroll after the slide");
      await step("Login -> Landing", () => page.getByRole("link", { name: /Back to Home/ }).first().click());
      await step("Landing -> Researcher Portal", () => page.getByRole("link", { name: "Researcher Portal" }).first().click());
      await step("Researcher Portal -> Landing", () => page.evaluate(() => (document.querySelector('a[href="/"]') as HTMLElement).click()));
      // the real scroll of a long page is untouched: a hard load of Landing has exactly the scroll the transition ended on
      const hard = await publicPage(browser, base, "/", viewport);
      await hard.page.getByRole("heading", { level: 1 }).waitFor();
      await settleAnimations(hard.page);
      assert.equal(await hard.page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight), before, "settled scroll height matches a direct load");
      await hard.context.close();
      await context.close();
    }
  });
});

test("transition stage: sidebar and hierarchy moves in the authenticated shell never flash a scrollbar in the page scroller", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
      const { page, context } = await shellWith(browser, base, "/dashboard", viewport);
      await settleAnimations(page);
      const walk = viewport.width >= 800 ? ["/dashboard/ordinances", "/dashboard/notifications", "/dashboard/reports", "/dashboard/map", "/dashboard/map/edit", "/dashboard/map"] : [];
      for (const path of walk) {
        await watchOverflow(page, "#app-main");
        if (path === "/dashboard/map/edit") await page.evaluate(() => { const link = document.querySelector('a[href="/dashboard/map/edit"]') as HTMLElement | null; if (link) link.click(); });
        else await navLink(page, path).click();
        await page.waitForFunction((target) => location.pathname === target, path, { timeout: 15_000 });
        await page.waitForTimeout(700);
        await settleAnimations(page);
        const result = await readOverflow(page, "#app-main");
        assert.equal(result.max.x, 0, `${path}: the page scroller never grows a horizontal scrollbar`);
        assert.ok(result.max.y <= 1, `${path}: the slide never adds vertical scroll beyond the page's own stage (overshoot ${result.max.y}px)`);
        assert.deepEqual(result.lock.filter((value) => value === "hidden" || value === "fixed"), [], "no scroll lock on html/body");
      }
      if (viewport.width < 800) {
        // phone: the drawer path opens the destination without an old-page exit; the page scroller is still clean
        await watchOverflow(page, "#app-main");
        await page.getByRole("button", { name: "Open navigation menu" }).click();
        await page.getByRole("dialog").getByRole("link", { name: /Ordinance/ }).first().click();
        await page.waitForFunction(() => location.pathname.includes("ordinances"), undefined, { timeout: 15_000 });
        await page.waitForTimeout(700);
        const result = await readOverflow(page, "#app-main");
        assert.equal(result.max.x, 0, "phone: no horizontal overflow in the page scroller");
      }
      await context.close();
    }
  });
});

test("D2: map-page chrome moves with the direction only; hard loads stay a plain fade; the public site header and the map never move", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    // authenticated map: a hard load has no direction, so the chrome does not animate
    const shell = await shellWith(browser, base, "/dashboard/map");
    await shell.page.locator("[data-page-chrome]").waitFor();
    assert.equal(await shell.page.locator("[data-page-chrome]").evaluate((el) => getComputedStyle(el).animationName), "none", "direct load: no chrome travel");
    assert.equal(await shell.page.locator("[data-page-chrome] .leaflet-container, [data-page-chrome]:has(.leaflet-container)").count(), 0, "the map is not inside the chrome");
    await shell.context.close();

    // public: Landing -> map is forward; the chrome arrives from the right, the site header and the map frame stay put
    const { page, context } = await publicPage(browser, base, "/");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await settleAnimations(page);
    await page.evaluate(() => {
      const w = window as unknown as { __pub: Array<{ name: string; enterX: string; headerTransform: string; mapOffender: boolean }> };
      w.__pub = [];
      new MutationObserver(() => {
        const chrome = document.querySelector("[data-page-chrome]") as HTMLElement | null;
        if (!chrome) return;
        const style = getComputedStyle(chrome);
        const header = document.querySelector("header") as HTMLElement | null;
        const map = document.querySelector(".leaflet-container");
        let offender = false;
        for (let node: HTMLElement | null = map?.parentElement ?? null; node && node !== document.documentElement; node = node.parentElement) { const s = getComputedStyle(node); if (s.transform !== "none" || s.scale !== "none" || s.translate !== "none") offender = true; }
        w.__pub.push({ name: style.animationName, enterX: style.getPropertyValue("--page-enter-x").trim(), headerTransform: header ? getComputedStyle(header).transform : "none", mapOffender: offender });
      }).observe(document.getElementById("root")!, { subtree: true, childList: true, attributes: true });
    });
    await page.getByRole("link", { name: "Explore the map" }).first().click();
    await page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    const frames = await page.evaluate(() => (window as unknown as { __pub: Array<{ name: string; enterX: string; headerTransform: string; mapOffender: boolean }> }).__pub);
    assert.ok(frames.some((frame) => frame.name === "motion-page-enter" && frame.enterX === "24px"), "the public map's chrome arrives from the right");
    assert.equal(frames.some((frame) => frame.headerTransform !== "none"), false, "the public site header never moves");
    assert.equal(frames.some((frame) => frame.mapOffender), false, "no transform above the public map");
    await context.close();
  });
});

test("D3 completion: Portal -> Data is forward, Data -> Request is neutral, Request -> Portal is back; an About anchor on Landing is not a route change; a returning Landing is a fresh visit", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await publicPage(browser, base, "/researchers");
    await page.getByRole("heading", { level: 1 }).waitFor();
    const clickHref = (href: string) => page.evaluate((target) => { (document.querySelector(`a[href="${target}"]`) as HTMLElement).click(); }, href);
    const step = async (href: string, direction: string, path: string, x: { exitX: string; enterX: string }) => {
      await settleAnimations(page);
      await recordRouteEntry(page, (await routeAnimation(page))?.key);
      await clickHref(href);
      const { exit, entry } = await routeRecord(page);
      const label = `-> ${path}`;
      assert.equal(entry.pathname, path);
      assert.equal(exit?.direction, direction, `${label}: closing direction`);
      assert.equal(entry.direction, direction, `${label}: opening direction`);
      assert.equal(exit.exitX, x.exitX, `${label}: closing x`);
      assert.equal(entry.enterX, x.enterX, `${label}: opening x`);
      assert.equal(Math.round(exit.duration), 180);
      assert.equal(Math.round(entry.duration), 380);
    };
    await step("/researchers/data", "forward", "/researchers/data", { exitX: "-12px", enterX: "24px" });
    await step("/researchers/request", "neutral", "/researchers/request", { exitX: "", enterX: "" });
    await step("/researchers", "back", "/researchers", { exitX: "12px", enterX: "-24px" });
    await context.close();

    // Landing: the About anchor is an in-page move (no closing phase, no new route surface); leaving and coming back is a fresh Landing visit
    const landing = await publicPage(browser, base, "/");
    await landing.page.getByRole("heading", { level: 1 }).waitFor();
    await settleAnimations(landing.page);
    const before = await routeAnimation(landing.page);
    await recordRouteEntry(landing.page, before?.key);
    await landing.page.getByRole("banner").getByRole("link", { name: "About" }).click();
    await landing.page.waitForFunction(() => document.activeElement?.id === "about-title");
    await landing.page.waitForTimeout(500);
    const anchor = await landing.page.evaluate(() => ({ exits: (window as unknown as { __route: { exits: number; entry?: unknown } }).__route.exits, entered: Boolean((window as unknown as { __route: { entry?: unknown } }).__route.entry), exiting: document.querySelectorAll("[class*='motion-page-exit']").length, header: Math.round(document.querySelector("header")!.getBoundingClientRect().top) }));
    assert.deepEqual([anchor.exits, anchor.entered, anchor.exiting, anchor.header], [0, false, 0, 0], "an About anchor plays no route transition and the sticky header stays put");
    assert.notEqual(await landing.page.locator("#about").getAttribute("data-reveal"), "pending", "the anchor target is shown");
    await landing.page.getByRole("banner").getByRole("link", { name: "Admin & Staff Login" }).click();
    await landing.page.waitForURL("**/login");
    await landing.page.getByRole("link", { name: /Back to Home/ }).first().click();
    await landing.page.waitForURL(base + "/");
    await landing.page.getByRole("heading", { level: 1 }).waitFor();
    await landing.page.evaluate(() => window.scrollTo(0, 0));
    assert.equal(await landing.page.locator("#about").getAttribute("data-reveal"), "pending", "a returning Landing is a new page visit: its lower sections reveal again");
    await landing.context.close();
  });
});

/** D4: browser Back/Forward as real navigation. Each step records the closing and opening phase the same way the click tests do. */
type HistoryExpect = { direction: string; path: string; exitX?: string; exitY?: string; enterX?: string; enterY?: string; exitClass?: string };
async function historyStep(page: Page, action: () => Promise<unknown>, expectation: HistoryExpect) {
  await settleAnimations(page);
  await recordRouteEntry(page, (await routeAnimation(page))?.key);
  await action();
  const { exit, entry } = await routeRecord(page);
  const label = `${expectation.direction} -> ${expectation.path}`;
  assert.equal(entry.pathname, expectation.path, `${label}: arrived`);
  assert.equal(exit?.direction, expectation.direction, `${label}: closing direction`);
  assert.equal(entry.direction, expectation.direction, `${label}: opening direction`);
  assert.equal(Math.round(exit.duration), 180, `${label}: the same 180ms close as a click`);
  assert.equal(Math.round(entry.duration), 380, `${label}: the same 380ms open as a click`);
  if (expectation.exitClass) assert.equal(exit.className, expectation.exitClass, `${label}: closing category`);
  if (expectation.exitX !== undefined) assert.equal(exit.exitX, expectation.exitX, `${label}: closing x`);
  if (expectation.exitY !== undefined) assert.equal(exit.exitY, expectation.exitY, `${label}: closing y`);
  if (expectation.enterX !== undefined) assert.equal(entry.enterX, expectation.enterX, `${label}: opening x`);
  if (expectation.enterY !== undefined) assert.equal(entry.enterY, expectation.enterY, `${label}: opening y`);
  await settleAnimations(page);
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, `${label}: no horizontal overflow`);
  assert.equal(await page.locator("[data-route-content]").count(), 1, `${label}: exactly one page surface`);
  assert.equal(await page.locator("[data-route-content][inert], [class*='motion-page-exit']").count(), 0, `${label}: nothing is left inert or closing`);
  return { exit, entry };
}

test("D4 public history: Back and Forward use the book directions; the Portal layer and the neutral lateral beat history; map pages stay opacity-only", { timeout: 400_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await publicPage(browser, base, "/");
    await page.getByRole("heading", { level: 1 }).waitFor();
    const clickHref = (href: string) => page.evaluate((target) => { (document.querySelector(`a[href="${target}"]`) as HTMLElement).click(); }, href);
    const back = () => page.goBack();
    const forward = () => page.goForward();

    // Landing -> Login, then Back (Login leaves RIGHT, Landing arrives from the LEFT) and Forward (Landing leaves LEFT, Login arrives from the RIGHT)
    await historyStep(page, () => page.getByRole("banner").getByRole("link", { name: "Admin & Staff Login" }).click(), { direction: "forward", path: "/login", exitX: "-12px", enterX: "24px" });
    await historyStep(page, back, { direction: "back", path: "/", exitX: "12px", enterX: "-24px" });
    await historyStep(page, forward, { direction: "forward", path: "/login", exitX: "-12px", enterX: "24px" });
    await historyStep(page, back, { direction: "back", path: "/", exitX: "12px", enterX: "-24px" });

    // Landing -> Researcher Portal is the layer; Back is layer-up and Forward is layer-down, never a horizontal history move
    await historyStep(page, () => page.locator("section[aria-labelledby=landing-title]").getByRole("link", { name: "Researcher Portal" }).click(), { direction: "layer-down", path: "/researchers", enterY: "-36px", enterX: "" });
    await historyStep(page, back, { direction: "layer-up", path: "/", exitY: "-28px", exitX: "", enterX: "" });
    await historyStep(page, forward, { direction: "layer-down", path: "/researchers", enterY: "-36px", enterX: "" });

    // inside the Researcher section: semantic back/forward; Request <-> Data is the declared lateral, so it stays neutral through history
    await historyStep(page, () => clickHref("/researchers/request"), { direction: "forward", path: "/researchers/request", exitX: "-12px", enterX: "24px" });
    await historyStep(page, back, { direction: "back", path: "/researchers", exitX: "12px", enterX: "-24px" });
    await historyStep(page, forward, { direction: "forward", path: "/researchers/request", exitX: "-12px", enterX: "24px" });
    await historyStep(page, () => clickHref("/researchers/data"), { direction: "neutral", path: "/researchers/data", exitX: "", enterX: "" });
    await historyStep(page, back, { direction: "neutral", path: "/researchers/request", exitX: "", enterX: "" });
    await historyStep(page, forward, { direction: "neutral", path: "/researchers/data", exitX: "", enterX: "" });
    await context.close();

    // Landing -> Public Map: Back/Forward are the book around a map; the wrapper is opacity-only, chrome carries the direction, no Leaflet ancestor moves
    const map = await publicPage(browser, base, "/");
    await map.page.getByRole("heading", { level: 1 }).waitFor();
    await historyStep(map.page, () => map.page.locator("section[aria-labelledby=landing-title]").getByRole("link", { name: "Explore the map" }).click(), { direction: "forward", path: "/view-map", exitClass: "motion-page-exit-fade", exitX: "-12px", enterX: "24px" });
    await map.page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    const toLanding = await historyStep(map.page, () => map.page.goBack(), { direction: "back", path: "/", exitClass: "motion-page-exit-fade", exitX: "12px", enterX: "-24px" });
    assert.deepEqual(toLanding.exit.mapAncestorTransforms, [], "no transform above Leaflet while the map page closes on Back");
    const toMap = await historyStep(map.page, () => map.page.goForward(), { direction: "forward", path: "/view-map", exitX: "-12px", enterX: "24px" });
    assert.equal(toMap.entry.transform, "none", "the map page wrapper never carries a transform");
    await map.page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    assert.deepEqual(await map.page.locator(".leaflet-container").evaluate((element) => { const offenders: string[] = []; for (let node: HTMLElement | null = element.parentElement; node && node !== document.documentElement; node = node.parentElement) { const s = getComputedStyle(node); if (s.transform !== "none" || s.scale !== "none" || s.translate !== "none") offenders.push(node.tagName); } return offenders; }), [], "no transform above the map after Forward");
    await map.context.close();
  });
});

test("D4 authenticated history: sidebar order and hierarchy keep their vertical / horizontal meaning through Back and Forward; the map stays opacity-only", { timeout: 400_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await shellWith(browser, base, "/dashboard");
    await page.locator("[data-route-content]").waitFor();
    // Dashboard -> Notifications -> Management Effectiveness (each a sidebar step down)
    await historyStep(page, () => navLink(page, "/dashboard/notifications").click(), { direction: "sidebar-down", path: "/dashboard/notifications", enterY: "22px" });
    await historyStep(page, () => navLink(page, "/dashboard/effectiveness").click(), { direction: "sidebar-down", path: "/dashboard/effectiveness", enterY: "22px" });
    // Back keeps the vertical sidebar grammar (up the list), never a horizontal slide
    await historyStep(page, () => page.goBack(), { direction: "sidebar-up", path: "/dashboard/notifications", exitY: "10px", enterY: "-22px", enterX: "", exitX: "" });
    await historyStep(page, () => page.goBack(), { direction: "sidebar-up", path: "/dashboard", enterY: "-22px", enterX: "" });
    await historyStep(page, () => page.goForward(), { direction: "sidebar-down", path: "/dashboard/notifications", exitY: "-10px", enterY: "22px", enterX: "" });
    await context.close();

    // hierarchy: View Map <-> Map Editor stays forward/back through history, map-safe
    const hier = await shellWith(browser, base, "/dashboard/map");
    await hier.page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    await settleAnimations(hier.page);
    await historyStep(hier.page, () => hier.page.getByRole("link", { name: "Edit map" }).click(), { direction: "forward", path: "/dashboard/map/edit", exitClass: "motion-page-exit-fade", exitX: "-12px", enterX: "24px" });
    await hier.page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    const backToView = await historyStep(hier.page, () => hier.page.goBack(), { direction: "back", path: "/dashboard/map", exitClass: "motion-page-exit-fade", exitX: "12px", enterX: "-24px" });
    assert.deepEqual(backToView.exit.mapAncestorTransforms, [], "no transform above Leaflet");
    assert.equal(backToView.entry.transform, "none");
    await hier.page.locator(".leaflet-container").waitFor({ timeout: 30_000 });
    await historyStep(hier.page, () => hier.page.goForward(), { direction: "forward", path: "/dashboard/map/edit", exitX: "-12px", enterX: "24px" });
    assert.equal(await hier.page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), true, "no second page scroller");
    await hier.context.close();
  });
});

test("D4 convergence: rapid Back converges on the final entry without stacking, history beats a click that is still closing, and nothing is left inert", { timeout: 400_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await shellWith(browser, base, "/dashboard");
    await page.locator("[data-route-content]").waitFor();
    for (const path of ["/dashboard/notifications", "/dashboard/ordinances", "/dashboard/effectiveness"]) {
      await settleAnimations(page);
      await navLink(page, path).click();
      await page.waitForFunction((target) => location.pathname === target && document.querySelectorAll("[data-route-content]").length === 1, path);
    }
    await settleAnimations(page);
    const settled = async (expected: string) => {
      await page.waitForFunction((target) => location.pathname === target && document.querySelector("[data-route-content]")?.getAttribute("data-route-content") === target && document.querySelectorAll("[data-route-content]").length === 1, expected, { timeout: 10_000 });
      await settleAnimations(page);
      assert.equal(await page.locator("[data-route-content][inert], [class*='motion-page-exit']").count(), 0, `${expected}: no surface left inert or closing`);
      const selected = await page.evaluate(() => Array.from(document.querySelectorAll('nav[aria-label="Main navigation"] a')).filter((link) => link.getAttribute("data-nav-selected") === "true").map((link) => link.getAttribute("href")));
      assert.deepEqual(selected, [expected], `${expected}: the sidebar highlights where we are, no stale pending target`);
    };
    // two Backs in the same tick: effectiveness -> ordinances -> notifications; only the final page opens, one close at most
    await recordRouteEntry(page, (await routeAnimation(page))?.key);
    await page.evaluate(() => { history.back(); history.back(); });
    await settled("/dashboard/notifications");
    const exits = await page.evaluate(() => (window as unknown as { __route: { exits: number } }).__route.exits);
    assert.ok(exits <= 1, `rapid Back starts at most one closing phase (saw ${exits})`);
    // Forward twice quickly converges on the last entry
    await page.evaluate(() => { history.forward(); history.forward(); });
    await settled("/dashboard/effectiveness");

    // history during a click close: click Admin Approvals, then Back at once. History is authoritative, the click must not win.
    await page.goBack();
    await settled("/dashboard/ordinances");
    await navLink(page, "/dashboard/admin-approvals").click();
    await page.evaluate(() => history.back());
    await page.waitForTimeout(900);
    await settled("/dashboard/notifications");
    assert.equal(new URL(page.url()).pathname, "/dashboard/notifications", "the stale click target never wins afterwards");
    await context.close();
  });
});

test("D4 boundaries: reload and direct loads stay initial, hash navigation is not a route change, reduced motion has no wait", { timeout: 400_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    // reload is not a Back/Forward
    const shell = await shellWith(browser, base, "/dashboard");
    await shell.page.locator("[data-route-content]").waitFor();
    await navLink(shell.page, "/dashboard/notifications").click();
    await shell.page.waitForURL("**/dashboard/notifications");
    await settleAnimations(shell.page);
    await shell.page.goBack();
    await shell.page.waitForURL("**/dashboard");
    await shell.page.reload();
    await shell.page.locator("[data-route-content]").waitFor();
    assert.equal(await shell.page.locator("[data-route-content]").getAttribute("data-route-direction"), "initial", "a reload (even with history behind it) is a plain load");
    assert.equal(await shell.page.locator("[class*='motion-page-exit']").count(), 0);
    await shell.context.close();

    // public: a hash move is not a route change, and Back from it neither animates nor changes the page surface
    const landing = await publicPage(browser, base, "/");
    await landing.page.getByRole("heading", { level: 1 }).waitFor();
    await settleAnimations(landing.page);
    await recordRouteEntry(landing.page, (await routeAnimation(landing.page))?.key);
    await landing.page.getByRole("banner").getByRole("link", { name: "About" }).click();
    await landing.page.waitForFunction(() => document.activeElement?.id === "about-title");
    await landing.page.goBack();
    await landing.page.waitForFunction(() => location.hash === "");
    await landing.page.waitForTimeout(500);
    const hash = await landing.page.evaluate(() => { const store = (window as unknown as { __route: { exits: number; entry?: unknown } }).__route; return { exits: store.exits, entered: Boolean(store.entry), surfaces: document.querySelectorAll("[data-route-content]").length }; });
    assert.deepEqual(hash, { exits: 0, entered: false, surfaces: 1 }, "hash navigation through history plays no route transition");
    await landing.context.close();

    // reduced motion: Back resolves at once, nothing closes, nothing waits
    const reduced = await publicPage(browser, base, "/", { reducedMotion: "reduce" });
    await reduced.page.getByRole("heading", { level: 1 }).waitFor();
    await reduced.page.getByRole("banner").getByRole("link", { name: "Admin & Staff Login" }).click();
    await reduced.page.waitForURL("**/login");
    await reduced.page.getByRole("heading", { level: 1 }).waitFor();
    await recordRouteEntry(reduced.page, (await routeAnimation(reduced.page))?.key);
    const started = Date.now();
    await reduced.page.goBack();
    await reduced.page.waitForFunction(() => location.pathname === "/" && document.querySelector("[data-route-content]")?.getAttribute("data-route-content") === "/");
    assert.ok(Date.now() - started < 600, "no artificial wait under reduced motion");
    const info = await reduced.page.evaluate(() => { const store = (window as unknown as { __route: { exits: number } }).__route; return { exits: store.exits, inert: document.querySelectorAll("[inert]").length }; });
    assert.deepEqual([info.exits, info.inert], [0, 0], "no closing phase and nothing inert");
    assert.equal(await reduced.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 0, true);
    await reduced.context.close();
  });
});
