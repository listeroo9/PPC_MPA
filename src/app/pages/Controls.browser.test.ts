import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";

/**
 * The shared control language (C phase): Button variants/sizes/states, the hit-area on touch, the shared CloseButton in Dialog and Sheet, and the
 * NavButton (Login's Back to Home). Measured in the browser, never by pixel colour.
 */

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn({ browser, base: `http://127.0.0.1:${address.port}` }); } finally { await browser.close(); await vite.close(); }
}

type Options = { touch?: boolean; reducedMotion?: boolean; width?: number; height?: number };
async function newContext(browser: Browser, options: Options = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1366, height: options.height ?? 768 }, hasTouch: options.touch, isMobile: options.touch, reducedMotion: options.reducedMotion ? "reduce" : "no-preference" });
  const page = await context.newPage();
  await page.route("**/api/v1/**", (route) => route.fulfill({ status: route.request().url().includes("system-settings") ? 200 : 401, contentType: "application/json", body: JSON.stringify(route.request().url().includes("system-settings") ? {} : { detail: "No session." }) }));
  return { context, page };
}
async function harness(browser: Browser, base: string, options: Options = {}) {
  const { context, page } = await newContext(browser, options);
  await page.goto(`${base}/src/app/test-utils/p0-harness.html?s=buttons`);
  await page.locator("#b-primary").waitFor();
  await page.evaluate(() => document.fonts.ready); // the web font swaps in late and changes text widths
  return { context, page };
}
const style = (page: Page, selector: string, ...props: string[]) => page.locator(selector).evaluate((element, names) => { const s = getComputedStyle(element); return Object.fromEntries(names.map((name) => [name, s.getPropertyValue(name)])); }, props);
/** Tab (keyboard modality, so :focus-visible applies) until the element with this id is focused. */
async function tabTo(page: Page, id: string) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < 20; i += 1) {
    await page.keyboard.press("Tab");
    if (await page.evaluate((target) => document.activeElement?.id === target, id)) return;
  }
  assert.fail(`Tab never reached #${id}`);
}
const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!;
const luminance = (rgb: string) => { const [r, g, b] = (/\d+/g.exec.bind(/\d+/g) && rgb.match(/\d+/g))!.slice(0, 3).map((v) => { const c = Number(v) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };

test("buttons: radius, variants, sizes, depth and the focus ring come from the shared tokens", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await harness(browser, base);
    // radius: 8px by default, 6px for the compact size
    assert.equal((await style(page, "#b-primary", "border-top-left-radius"))["border-top-left-radius"], "8px");
    assert.equal((await style(page, "#s-sm", "border-top-left-radius"))["border-top-left-radius"], "6px");
    // heights on a fine pointer: sm 32, default 36, lg 44, icon 36 square
    assert.deepEqual([(await box(page, "#s-sm")).height, (await box(page, "#s-default")).height, (await box(page, "#s-lg")).height], [32, 36, 44]);
    assert.deepEqual([(await box(page, "#s-icon")).width, (await box(page, "#s-icon")).height], [36, 36]);
    // secondary is a visible raised control: a border and a fill that differ from the surface; outline is the same control
    const secondary = await style(page, "#b-secondary", "background-color", "border-top-width", "border-top-color");
    const outline = await style(page, "#b-outline", "background-color", "border-top-width", "border-top-color");
    assert.deepEqual(outline, secondary, "outline is an alias of secondary");
    assert.equal(secondary["border-top-width"], "1px");
    assert.notEqual(secondary["background-color"], (await style(page, "body", "background-color"))["background-color"]);
    // primary carries the top highlight + one short shadow; secondary one short shadow; ghost has none
    assert.match((await style(page, "#b-primary", "box-shadow"))["box-shadow"], /inset/, "primary has the 1px top highlight");
    assert.equal((await style(page, "#b-ghost", "box-shadow"))["box-shadow"], "none");
    // the secondary is never brighter than the primary
    assert.ok(luminance(secondary["background-color"]) < luminance((await style(page, "#b-primary", "background-color"))["background-color"]));
    // hover changes the fill of secondary (tonal lift)
    await page.hover("#b-secondary");
    await page.waitForTimeout(250);
    assert.notEqual((await style(page, "#b-secondary", "background-color"))["background-color"], secondary["background-color"], "secondary lifts on hover");
    // keyboard focus: a 2px outline (not a ring that clips), on every variant
    for (const id of ["b-primary", "b-secondary", "b-ghost", "b-destructive"]) {
      await tabTo(page, id);
      const outlineStyle = await style(page, `#${id}`, "outline-style", "outline-width");
      assert.deepEqual([outlineStyle["outline-style"], outlineStyle["outline-width"]], ["solid", "2px"], `#${id}: a visible 2px focus outline`);
    }
    // destructive: a token fill, white text, an icon beside the verb (meaning is not colour alone)
    assert.equal(await page.locator("#b-destructive svg").count(), 1);
    // disabled: no press, no pointer, quieter, still readable; cursor says why
    const disabled = await style(page, "#b-disabled", "cursor", "opacity", "box-shadow");
    assert.equal(disabled.cursor, "not-allowed");
    assert.equal(disabled["box-shadow"].replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px,? ?/g, "").trim() === "" || disabled["box-shadow"] === "none", true, "a disabled button has no depth");
    await page.hover("#b-disabled");
    await page.mouse.down();
    assert.equal((await style(page, "#b-disabled", "scale")).scale, "none", "a disabled button never presses");
    await page.mouse.up();
    // press: the enabled button scales to .98 while held
    await page.hover("#b-primary");
    await page.mouse.down();
    await page.waitForTimeout(150);
    assert.equal(Number((await style(page, "#b-primary", "scale")).scale), 0.98, "press feedback");
    await page.mouse.up();
    await context.close();
  });
});

test("buttons: loading swaps the leading icon for the spinner without changing the width; icon-only buttons keep their name", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await harness(browser, base);
    const before = { icon: (await box(page, "#l-icon")).width, plain: (await box(page, "#l-plain")).width };
    await page.evaluate(() => (window as unknown as { __setLoading: (value: boolean) => void }).__setLoading(true));
    await page.locator("#l-icon[aria-busy=true]").waitFor();
    await page.waitForTimeout(300);
    const after = { icon: (await box(page, "#l-icon")).width, plain: (await box(page, "#l-plain")).width };
    assert.ok(Math.abs(after.icon - before.icon) <= 1, `an icon button does not change width while loading (${before.icon} -> ${after.icon})`);
    assert.equal(await page.locator("#l-icon").isDisabled(), true, "loading disables the button (no duplicate submit)");
    assert.equal(await page.locator("#l-icon > svg").count(), 1, "the original icon is still in the DOM but hidden");
    assert.equal(await page.locator("#l-icon > svg").evaluate((e) => getComputedStyle(e).display), "none");
    assert.equal(await page.locator("#l-icon [aria-hidden=true] svg.animate-spin").count(), 1, "the spinner is shown");
    assert.ok(after.plain > before.plain, "a button with no icon grows by the spinner only (expected)");
    assert.equal(await page.getByRole("button", { name: "Add item" }).count(), 2, "icon-only and labelled buttons are named");
    await context.close();
  });
});

test("touch: dense buttons reach a 44px pressable box without getting taller; larger sizes are 44px outright", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await harness(browser, base, { touch: true, width: 390, height: 844 });
    const sm = await box(page, "#s-sm");
    assert.equal(sm.height, 40, "the visual height of a small button on touch");
    // the pressable box: a point 2px above the top edge and 2px below the bottom edge still hits the button
    const hits = await page.evaluate((r) => [r.y - 1.5, r.y + r.height + 1.5].map((y) => document.elementFromPoint(r.x + r.width / 2, y)?.closest("[data-slot=button]")?.id ?? null), sm);
    assert.deepEqual(hits, ["s-sm", "s-sm"], "the hit-area extends 2px above and below (40px -> 44px)");
    for (const id of ["#s-default", "#s-lg", "#s-icon"]) assert.ok((await box(page, id)).height >= 44, `${id} is at least 44px tall on touch`);
    assert.ok((await box(page, "#s-icon")).width >= 44);
    await context.close();
  });
});

test("reduced motion: no press scale animation and no hover wait", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await harness(browser, base, { reducedMotion: true });
    assert.equal((await style(page, "#b-secondary", "transition-duration"))["transition-duration"].split(",").every((d) => parseFloat(d) <= 0.001), true);
    await context.close();
  });
});

async function openTerms(page: Page, base: string) {
  await page.goto(`${base}/login`);
  await page.getByRole("button", { name: /Terms/ }).first().click();
  await page.locator("[data-slot=dialog-close]").waitFor();
  await page.waitForFunction(() => document.getAnimations().length === 0);
}

test("close control: a shared, neutral 32px control (44px on touch) in dialogs; hover fills, never red; keyboard focus ring; Escape and click both close", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await newContext(browser);
    await openTerms(page, base);
    const close = page.locator("[data-slot=dialog-close]");
    assert.equal(await close.getAttribute("aria-label"), "Close");
    const rect = await close.boundingBox();
    assert.deepEqual([rect!.width, rect!.height], [32, 32]);
    assert.equal((await style(page, "[data-slot=dialog-close]", "background-color"))["background-color"], "rgba(0, 0, 0, 0)", "quiet at rest");
    await close.hover();
    await page.waitForTimeout(250);
    const hover = await style(page, "[data-slot=dialog-close]", "background-color", "color");
    const [r, g, b] = hover["background-color"].match(/[\d.]+/g)!.map(Number);
    assert.ok(hover["background-color"] !== "rgba(0, 0, 0, 0)" && !(r! > g! + 40 && r! > b! + 40), `hover fills with a neutral tint (${hover["background-color"]})`);
    await page.mouse.move(0, 0);
    await close.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    const focusStyle = await style(page, "[data-slot=dialog-close]", "outline-style", "outline-width");
    assert.deepEqual([focusStyle["outline-style"], focusStyle["outline-width"]], ["solid", "2px"]);
    assert.deepEqual((await scanAccessibility(page, {})).map((f) => f.id), [], "axe on the dialog with the new close control");
    await page.keyboard.press("Escape");
    await page.locator("[data-slot=dialog-content]").waitFor({ state: "detached" });
    await page.getByRole("button", { name: /Privacy/ }).first().click();
    await page.locator("[data-slot=dialog-close]").waitFor();
    await page.locator("[data-slot=dialog-close]").click();
    await page.locator("[data-slot=dialog-content]").waitFor({ state: "detached" });
    await context.close();

    for (const [width, height] of [[390, 844], [360, 740]] as const) {
      const touch = await newContext(browser, { touch: true, width, height });
      await openTerms(touch.page, base);
      const tap = await touch.page.locator("[data-slot=dialog-close]").boundingBox();
      assert.ok(tap!.width >= 44 && tap!.height >= 44, `${width}: the close control is ${tap!.width}x${tap!.height} on touch`);
      assert.ok(tap!.x + tap!.width <= width && tap!.y >= 0, `${width}: inside the screen`);
      await touch.context.close();
    }
  });
});

test("close control in a sheet: the public map's Reporting Info sheet uses the same control", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const touch of [false, true]) {
      const { context, page } = await newContext(browser, touch ? { touch: true, width: 390, height: 844 } : {});
      await page.route("**/api/v1/public/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
      await page.goto(`${base}/view-map`);
      await page.getByRole("button", { name: /Reporting Info/ }).click();
      const close = page.locator("[data-slot=sheet-close]");
      await close.waitFor();
      await page.waitForFunction(() => document.getAnimations().length === 0);
      const rect = await close.boundingBox();
      assert.deepEqual([rect!.width, rect!.height], touch ? [44, 44] : [32, 32], `sheet close (touch ${touch})`);
      await close.click();
      await page.locator("[data-slot=sheet-content]").waitFor({ state: "detached" });
      await context.close();
    }
  });
});

test("Back to Home: a real button surface (not floating text), keyboard reachable, 44px on touch, quieter than the Login button, navigates home", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const [width, height, touch] of [[1366, 768, false], [1280, 720, false], [390, 844, true], [360, 740, true]] as const) {
      const { context, page } = await newContext(browser, { width, height, touch });
      await page.goto(`${base}/login`);
      await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
      await page.waitForFunction(() => document.getAnimations().length === 0); // the page entry scales slightly: measure at rest
      const back = page.getByRole("link", { name: "Back to Home" });
      assert.equal(await back.getAttribute("data-slot"), "button", `${width}: it is a Button`);
      const look = await style(page, "a[data-slot=button]", "border-top-width", "background-color", "border-top-left-radius");
      assert.equal(look["border-top-width"], "1px", `${width}: a visible boundary`);
      assert.notEqual(look["background-color"], "rgba(0, 0, 0, 0)", `${width}: a filled surface`);
      const rect = (await back.boundingBox())!;
      assert.ok(rect.height >= (touch ? 44 : 40), `${width}: ${rect.height}px tall`);
      assert.ok(rect.x >= 0 && rect.x + rect.width <= width, `${width}: inside the viewport`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 0, true, `${width}: no overflow`);
      // quieter than the primary Login button (enable it first: a disabled primary is a flat surface)
      await page.getByLabel(/Email/i).fill("someone@example.test");
      await page.getByLabel(/^Password/i).fill("not-a-real-password");
      await page.getByLabel(/I agree to the/).check();
      await page.waitForFunction(() => !(document.querySelector("form button[type=submit]") as HTMLButtonElement).disabled);
      await page.waitForTimeout(350); // let the colour transition from the disabled look finish
      const primary = await style(page, "form button[type=submit]", "background-color");
      assert.ok(luminance(look["background-color"]) < luminance(primary["background-color"]), `${width}: not brighter than the primary action (${look["background-color"]} vs ${primary["background-color"]})`);
      // keyboard: Tab reaches it (it is after the brand link) and shows the focus outline
      let focused = "";
      for (let i = 0; i < 12 && focused !== "Back to Home"; i += 1) {
        await page.keyboard.press("Tab");
        focused = (await page.evaluate(() => (document.activeElement as HTMLElement).textContent?.trim() ?? "")) ?? "";
      }
      assert.equal(focused, "Back to Home", `${width}: Tab reaches it`);
      assert.equal((await style(page, "a[data-slot=button]", "outline-style"))["outline-style"], "solid");
      assert.deepEqual((await scanAccessibility(page, {})).map((f) => f.id), [], `${width}: axe`);
      await page.keyboard.press("Enter");
      await page.waitForURL(`${base}/`);
      await context.close();
    }
  });
});

/** The pressable region of an element on touch: the largest box around its centre in which every point still hits the element (or its label). */
async function pressable(page: Page, selector: string) {
  return page.locator(selector).evaluate((element) => {
    const r = element.getBoundingClientRect();
    const owner = (target: Element | null) => Boolean(target && (target === element || element.contains(target) || target.closest("label")?.contains(element) || (element.closest("label") && target.closest("label") === element.closest("label"))));
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    const reach = (dx: number, dy: number) => { let n = 0; for (let step = 1; step <= 40; step += 1) { if (owner(document.elementFromPoint(cx + dx * step, cy + dy * step))) n = step; else break; } return n; };
    return { width: Math.round(reach(1, 0) + reach(-1, 0) + 1), height: Math.round(reach(0, 1) + reach(0, -1) + 1) };
  });
}

test("U touch targets: switches, tabs, the password toggle, checkbox rows and narrow compact buttons are 44px to press on touch, not just to look at", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await newContext(browser, { touch: true, width: 390, height: 844 });
    await page.goto(`${base}/src/app/test-utils/p0-harness.html?s=touch`);
    await page.locator("#t-switch").waitFor();
    await page.evaluate(() => document.fonts.ready);
    const targets: Array<[string, string, number, number]> = [
      ["switch", "#t-switch", 44, 44], ["tab A", "#t-tab-a", 44, 44], ["tab B", "#t-tab-b", 44, 44],
      ["password toggle", "[data-slot=password-input] button", 44, 44], ["checkbox row", "#t-check", 44, 44], ["compact All", "#t-all", 44, 44], ["compact Unread", "#t-unread", 44, 44],
      ["input", "#t-input", 80, 44],
    ];
    for (const [name, selector, minWidth, minHeight] of targets) {
      const size = await pressable(page, selector);
      assert.ok(size.width >= minWidth && size.height >= minHeight, `${name}: pressable ${size.width}x${size.height} (needs ${minWidth}x${minHeight})`);
    }
    // neighbours never steal each other's hit area: the two compact buttons side by side
    const a = await page.locator("#t-all").boundingBox();
    const u = await page.locator("#t-unread").boundingBox();
    const midGap = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-slot=button]")?.id ?? null, { x: (a!.x + a!.width + u!.x) / 2 - 3, y: a!.y + a!.height / 2 });
    assert.ok(midGap === "t-all" || midGap === null, "the first button's extender does not cover the second");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 0, true);
    await context.close();
  });
});

test("U fields: the text-field edge is visible and the focus state is clearly stronger than the resting edge", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await newContext(browser);
    await page.goto(`${base}/src/app/test-utils/p0-harness.html?s=touch`);
    await page.locator("#t-input").waitFor();
    const rest = await style(page, "#t-input", "border-top-color", "border-top-width", "box-shadow");
    assert.equal(rest["border-top-color"], "rgb(106, 133, 151)", "the resting edge is the --field-border token");
    assert.equal(rest["border-top-width"], "1px");
    await page.keyboard.press("Tab"); // focus the first focusable, then move to the input
    await page.focus("#t-input");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => document.activeElement?.id === "t-input");
    await page.waitForTimeout(250);
    const focus = await style(page, "#t-input", "border-top-color", "box-shadow");
    assert.notEqual(focus["border-top-color"], rest["border-top-color"], "focus changes the edge colour");
    assert.match(focus["box-shadow"], /\dpx/, "and adds a 3px ring");
    await context.close();
  });
});
