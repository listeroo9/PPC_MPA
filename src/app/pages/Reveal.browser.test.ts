import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";

import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * One-time scroll reveal. The primitive is exercised on the test-only harness page (window scroll and a `data-scroll-root` container), then on
 * two migrated pages: the public Researcher Portal (window scroll) and the authenticated System Settings (scrolls inside main#app-main).
 */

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

type Open = { reducedMotion?: boolean; noObserver?: boolean; query?: string; hash?: string; width?: number; height?: number };
async function harness(browser: Browser, base: string, options: Open = {}) {
  const context: BrowserContext = await browser.newContext({ viewport: { width: options.width ?? 900, height: options.height ?? 700 }, reducedMotion: options.reducedMotion ? "reduce" : "no-preference" });
  if (options.noObserver) await context.addInitScript(() => { delete (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver; });
  const page = await context.newPage();
  page.on("pageerror", (error) => { throw error; });
  await page.goto(`${base}/src/app/test-utils/p0-harness.html?s=reveal${options.query ?? ""}${options.hash ?? ""}`);
  await page.waitForFunction(() => document.documentElement.getAttribute("data-ready") === "reveal");
  return { page, context };
}

const stateOf = (page: Page, id: string) => page.evaluate((target) => document.getElementById(target)!.getAttribute("data-reveal"), id);
const look = (page: Page, id: string) => page.evaluate((target) => { const el = document.getElementById(target)!; const s = getComputedStyle(el); return { opacity: Number(s.opacity), transform: s.transform, duration: s.transitionDuration }; }, id);
const scrollWindowTo = (page: Page, id: string, offset = 450) => page.evaluate(({ target, shift }) => window.scrollTo(0, document.getElementById(target)!.getBoundingClientRect().top + window.scrollY - shift), { target: id, shift: offset });
const scrollInnerTo = (page: Page, id: string, offset = 400) => page.evaluate(({ target, shift }) => { const scroller = document.getElementById("scroller")!; scroller.scrollTop = document.getElementById(target)!.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - shift; }, { target: id, shift: offset });
const revealed = (page: Page, id: string) => page.waitForFunction((target) => ["done", "shown"].includes(document.getElementById(target)!.getAttribute("data-reveal") ?? ""), id);

test("reveal once: only below-the-fold sections start hidden, each reveals as it nears the screen with opacity + a 14px rise, and never replays", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await harness(browser, base);
    assert.equal(await stateOf(page, "above"), null, "a section already on screen is never hidden or revealed (the page entry owns it)");
    for (const id of ["s1", "s2", "s3"]) {
      assert.equal(await stateOf(page, id), "pending", `${id} starts pending`);
      const hidden = await look(page, id);
      assert.deepEqual([hidden.opacity, hidden.transform], [0, "matrix(1, 0, 0, 1, 0, 14)"], `${id}: transparent and 14px low (transform + opacity only, no scale)`);
    }
    assert.equal(await page.evaluate(() => (window as unknown as { __revealObservers: () => number }).__revealObservers()), 1, "one shared observer for every section of this scroll root");
    const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);

    // scroll s1 into view: it reveals, with the transition; the others stay hidden
    await page.evaluate(() => { const w = window as unknown as { __samples: Array<[number, number]>; __run: boolean }; w.__samples = []; w.__run = true; const el = document.getElementById("s1")!; const tick = () => { const s = getComputedStyle(el); w.__samples.push([Number(s.opacity), new DOMMatrix(s.transform).m42]); if (w.__run) requestAnimationFrame(tick); }; tick(); });
    await scrollWindowTo(page, "s1");
    await revealed(page, "s1");
    await page.waitForTimeout(600);
    const samples = await page.evaluate(() => { (window as unknown as { __run: boolean }).__run = false; return (window as unknown as { __samples: Array<[number, number]> }).__samples; });
    assert.ok(samples.some(([opacity]) => opacity > 0.05 && opacity < 0.95), "it really fades in (not a snap)");
    assert.ok(samples.every(([opacity], index) => index === 0 || opacity >= samples[index - 1][0] - 0.001), "opacity only rises");
    assert.ok(samples.every(([, y], index) => index === 0 || y <= samples[index - 1][1] + 0.001), "and it only rises upward to its place");
    const after = await look(page, "s1");
    assert.deepEqual([after.opacity, after.transform], [1, "none"], "it ends fully visible with no transform left");
    assert.equal(Math.round(parseFloat(after.duration) * 1000), 360, "over --motion-scroll");
    assert.equal(await stateOf(page, "s2"), "pending", "other sections wait for their own turn");
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), scrollHeight, "revealing changes no layout (the page height is identical)");

    // away and back: it stays visible and does not replay
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await scrollWindowTo(page, "s1");
    const replay = await page.evaluate(() => new Promise<number[]>((resolveSamples) => { const el = document.getElementById("s1")!; const seen: number[] = []; const start = performance.now(); const tick = () => { seen.push(Number(getComputedStyle(el).opacity)); if (performance.now() - start < 500) requestAnimationFrame(tick); else resolveSamples(seen); }; tick(); }));
    assert.ok(replay.every((opacity) => opacity === 1), "scrolling away and back never replays the reveal");
    assert.equal(await stateOf(page, "s1"), "done");

    // a fresh visit reveals again (a new navigation: a reload would restore the scroll position, which is on screen and so correctly visible)
    await page.goto(`${base}/src/app/test-utils/p0-harness.html?s=reveal`);
    await page.waitForFunction(() => document.documentElement.getAttribute("data-ready") === "reveal");
    assert.equal(await stateOf(page, "s1"), "pending", "a new page visit starts fresh: nothing is remembered");
    assert.equal(await page.evaluate(() => [...Object.keys(sessionStorage), ...Object.keys(localStorage)].filter((key) => key !== "mpa_public_welcome_seen").length), 0, "nothing is persisted (the public welcome's own once-per-tab flag is the one deliberate exception)");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 0, "no horizontal overflow");
    // hidden is not removed: assistive technology still sees the heading
    assert.equal(await page.getByRole("heading", { name: "One" }).count(), 1, "pending content stays in the accessibility tree");
    await context.close();
  });
});

test("fail-safes: reduced motion, no IntersectionObserver and print all leave everything visible", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    for (const options of [{ reducedMotion: true }, { noObserver: true }] as const) {
      const { page, context } = await harness(browser, base, options);
      for (const id of ["above", "s1", "s2", "s3"]) {
        assert.equal(await stateOf(page, id), null, `${JSON.stringify(options)}: ${id} is never marked`);
        const view = await look(page, id);
        assert.deepEqual([view.opacity, view.transform], [1, "none"], `${JSON.stringify(options)}: ${id} is visible with no transform`);
      }
      await context.close();
    }
    // print: a pending section is forced visible
    const { page, context } = await harness(browser, base);
    assert.equal(await stateOf(page, "s3"), "pending");
    await page.emulateMedia({ media: "print" });
    const printed = await look(page, "s3");
    assert.deepEqual([printed.opacity, printed.transform], [1, "none"], "print shows every section, untransformed");
    await page.emulateMedia({ media: "screen" });
    // the test/axe hook
    await page.evaluate(() => document.documentElement.setAttribute("data-reveal-all", ""));
    assert.equal((await look(page, "s3")).opacity, 1);
    await context.close();

    // reduced motion switched on while the page is open: nothing stays hidden
    const live = await harness(browser, base);
    assert.equal(await stateOf(live.page, "s2"), "pending");
    await live.page.emulateMedia({ reducedMotion: "reduce" });
    await live.page.waitForFunction(() => document.getElementById("s2")!.getAttribute("data-reveal") === "shown");
    assert.equal((await look(live.page, "s2")).opacity, 1);
    await live.context.close();
  });
});

test("focus is never inside hidden content: focusing a pending section shows it instantly", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await harness(browser, base);
    assert.equal(await stateOf(page, "s2"), "pending");
    const result = await page.evaluate(() => {
      const button = document.getElementById("s2-btn") as HTMLButtonElement;
      button.focus({ preventScroll: true });
      const section = document.getElementById("s2")!;
      const style = getComputedStyle(section);
      return { focused: document.activeElement === button, state: section.getAttribute("data-reveal"), opacity: Number(style.opacity), transform: style.transform };
    });
    assert.deepEqual(result, { focused: true, state: "shown", opacity: 1, transform: "none" }, "visible at once, in the same task as the focus");
    // and by keyboard: Tab from the section before it reaches a button that is then visible
    await page.reload();
    await page.waitForFunction(() => document.documentElement.getAttribute("data-ready") === "reveal");
    await page.locator("#to-s3").focus();
    for (let step = 0; step < 4; step++) {
      await page.keyboard.press("Tab");
      const active = await page.evaluate(() => { const el = document.activeElement as HTMLElement; const holder = el.closest(".motion-reveal"); return { id: el.id, opacity: holder ? Number(getComputedStyle(holder).opacity) : 1 }; });
      assert.equal(active.opacity, 1, `Tab stop "${active.id}" is never inside invisible content`);
      if (active.id === "s2-btn") break;
    }
    await context.close();
  });
});

test("anchors: the target of a hash is never hidden, whether it is the URL hash, a hash change or an in-page link", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    // the URL already names s2
    const direct = await harness(browser, base, { hash: "#s2" });
    assert.equal(await stateOf(direct.page, "s2"), null, "the section named by the URL hash is left visible");
    assert.equal(await stateOf(direct.page, "s3"), "pending", "the others are unaffected");
    assert.equal((await look(direct.page, "s2")).opacity, 1);
    await direct.context.close();

    const { page, context } = await harness(browser, base);
    await page.evaluate(() => { window.location.hash = "#s3"; });
    await page.waitForFunction(() => document.getElementById("s3")!.getAttribute("data-reveal") === "shown");
    assert.equal((await look(page, "s3")).opacity, 1, "a hash change shows the destination at once");
    await context.close();

    const link = await harness(browser, base);
    assert.equal(await stateOf(link.page, "s3"), "pending");
    await link.page.locator("#to-s3").click();
    assert.equal(await stateOf(link.page, "s3"), "shown", "an in-page link reveals its destination before it scrolls there");
    await link.page.waitForFunction(() => document.getElementById("s3")!.getBoundingClientRect().top < window.innerHeight);
    assert.equal((await look(link.page, "s3")).opacity, 1, "the user lands on visible content");
    await link.context.close();
  });
});

test("scroll roots: a data-scroll-root container reveals by ITS scrolling (not the window's) and gets its own observer", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await harness(browser, base, { query: "&root=inner" });
    assert.equal(await stateOf(page, "above"), null, "on screen inside the container: visible");
    assert.equal(await stateOf(page, "s1"), "pending");
    assert.equal(await page.evaluate(() => (window as unknown as { __revealObservers: () => number }).__revealObservers()), 1, "one observer for the container root");
    // scrolling the WINDOW (the page body) does nothing to content that scrolls inside the container
    await page.evaluate(() => window.scrollTo(0, 400));
    await page.waitForTimeout(250);
    assert.equal(await stateOf(page, "s1"), "pending", "the window scroll does not reveal it");
    await scrollInnerTo(page, "s1", 400);
    await revealed(page, "s1");
    assert.equal(await stateOf(page, "s2"), "pending", "the next one still waits");
    await scrollInnerTo(page, "s2", 400);
    await revealed(page, "s2");
    await page.waitForTimeout(500);
    assert.deepEqual([(await look(page, "s2")).opacity, (await look(page, "s2")).transform], [1, "none"]);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    assert.equal(await page.evaluate(() => { const s = document.getElementById("scroller")!; return s.scrollWidth - s.clientWidth; }), 0, "the container does not overflow sideways");
    await context.close();
  });
});

test("Researcher Portal (public, window scroll): the two lower sections reveal once, the page entry still owns the page, a new visit reveals again, axe clean", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 600 } });
    const page = await context.newPage();
    await page.route("**/api/v1/**", (route) => route.fulfill({ status: 404, contentType: "application/json", body: "{}" }));
    await page.goto(`${base}/researchers`);
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const state = (id: string) => page.evaluate((target) => document.querySelector(`[aria-labelledby="${target}"]`)!.getAttribute("data-reveal"), id);
    assert.equal(await state("how-it-works"), null, "the first section (on screen at first render) is not a reveal unit");
    assert.equal(await state("privacy"), "pending", "a section far below the fold waits");
    assert.equal(await page.locator("[data-route-content][data-reveal]").count(), 0, "the route surface itself is never a reveal target: route motion is untouched");
    assert.equal(await page.locator(".motion-reveal").count(), 2, "two reveal units on this page");
    await page.evaluate(() => document.fonts.ready); // the web font swaps in late and reflows text (measured: 1468px with the fallback font, 1419px after): take the baseline once it has settled
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.evaluate(() => document.querySelector('[aria-labelledby="privacy"]')!.scrollIntoView({ block: "center" }));
    await page.waitForFunction(() => ["done", "shown"].includes(document.querySelector('[aria-labelledby="privacy"]')!.getAttribute("data-reveal") ?? ""));
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), height, "no scroll-height jump");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, "no horizontal overflow");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => document.querySelector('[aria-labelledby="privacy"]')!.scrollIntoView({ block: "center" }));
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[aria-labelledby="privacy"]')!).opacity), "1", "back again: still visible");
    assert.deepEqual(await scanAccessibility(page), [], "accessibility");
    // a new visit (leave the page from the top and come back): reveals can happen again
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => (document.querySelector('a[href="/researchers/request"]') as HTMLElement).click());
    await page.waitForURL("**/researchers/request");
    await page.waitForFunction(() => document.querySelector("[data-route-content]")?.getAttribute("data-route-content")?.includes("request")); // the portal is really gone
    await page.goBack();
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.waitForTimeout(700);
    assert.equal(await state("privacy"), "pending", "returning to the page is a new visit");
    await context.close();
  });
});

test("System Settings (authenticated): sections reveal by scrolling main#app-main, not the window; keyboard focus and axe stay safe", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 600 } });
    await seedAuthenticatedSession(context, "reveal-refresh");
    const page = await context.newPage();
    await page.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      let status = 200;
      let body: unknown = { count: 0, next: null, previous: null, results: [] };
      if (url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "reveal-refresh" };
      else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "a@example.test", name: "Admin", role: "Admin", status: "active", mustChangePassword: false };
      else if (url.pathname.endsWith("/notifications/")) body = { count: 0, next: null, previous: null, results: [], unread_count: 0, unreadCount: 0 };
      else if (url.pathname.includes("/system-settings")) status = 404;
      await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    });
    await page.goto(`${base}/dashboard/system-settings`);
    await page.getByRole("heading", { level: 1, name: "System Settings" }).waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    assert.equal(await page.locator("#app-main").getAttribute("data-scroll-root"), "", "the app's scroll container is the reveal root");
    const groups = ["system-information", "map-configuration", "public-map", "research-catalog", "management-effectiveness", "system-maintenance"];
    const state = (id: string) => page.evaluate((target) => document.querySelector(`[aria-labelledby="${target}-heading"]`)!.getAttribute("data-reveal"), id);
    assert.equal(await state("system-information"), null, "the first group is on screen at first render");
    assert.equal(await state("system-maintenance"), "pending", "the last group waits");
    assert.equal(await page.locator(".motion-reveal").count(), 6, "six section-level units (Research data catalog added in Phase 2C-E), no fields or rows");
    await page.evaluate(() => window.scrollTo(0, 2000)); // the window is not the scroller here
    await page.waitForTimeout(300);
    assert.equal(await state("system-maintenance"), "pending", "scrolling the window does not reveal anything");
    await page.evaluate(() => document.fonts.ready); // baseline after the web font has settled
    const height = await page.evaluate(() => document.querySelector("#app-main")!.scrollHeight);
    // a section is revealed the next time it is actually seen: scroll to each in turn (a one-frame jump to the bottom does not reveal what it skips)
    for (const id of groups.slice(1)) {
      await page.evaluate((target) => document.querySelector(`[aria-labelledby="${target}-heading"]`)!.scrollIntoView({ block: "center" }), id);
      await page.waitForFunction((target) => ["done", "shown"].includes(document.querySelector(`[aria-labelledby="${target}-heading"]`)!.getAttribute("data-reveal") ?? ""), id);
    }
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => document.querySelector("#app-main")!.scrollHeight), height, "no scroll-height jump in the app scroller");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    assert.equal(await page.evaluate(() => { const main = document.querySelector("#app-main")!; return main.scrollWidth - main.clientWidth; }), 0, "the app scroller does not overflow sideways");
    for (const id of groups) assert.ok(["done", "shown", null].includes(await state(id)), `${id} is not left hidden`);
    assert.deepEqual(await scanAccessibility(page), [], "accessibility");
    await context.close();
  });
});
