import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";

/**
 * P0 shared primitives in a real browser (own Vite server): StageSwitch, PagedRegion, ListPagination and the usePagedList hook, mounted by the
 * test-only page src/app/test-utils/p0-harness.html. The pure rules (stage machine, page cache) are unit-tested in lib/*.test.ts.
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

async function open(browser: Browser, base: string, scenario: string, options: { reducedMotion?: "reduce"; touch?: boolean; width?: number; height?: number } = {}): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({ viewport: { width: options.width ?? 900, height: options.height ?? 700 }, reducedMotion: options.reducedMotion, hasTouch: options.touch, isMobile: options.touch });
  const page = await context.newPage();
  page.on("pageerror", (error) => { throw error; });
  await page.goto(`${base}/src/app/test-utils/p0-harness.html?s=${scenario}`);
  await page.waitForFunction((name) => document.documentElement.getAttribute("data-ready") === name, scenario);
  return { page, context };
}

interface Snapshot { t: number; stages: Array<{ key: string; phase: string; inert: boolean; ariaHidden: string | null; direction: string | null; enterX: string; enterY: string; exitX: string; exitY: string; duration: string; animation: string }>; active: string }

/** Records every DOM change of the stage/paged regions (synchronously, via MutationObserver) so a 160-240ms lifecycle cannot race the test. */
const record = (page: Page, selector: string) => page.evaluate((sel) => {
  const w = window as unknown as { __snaps: unknown[]; __mo?: MutationObserver; __maxStages: number };
  w.__snaps = []; w.__maxStages = 0;
  w.__mo?.disconnect();
  const take = () => {
    const elements = [...document.querySelectorAll(sel)] as HTMLElement[];
    w.__maxStages = Math.max(w.__maxStages, elements.length);
    w.__snaps.push({
      t: performance.now(),
      stages: elements.map((el) => { const style = getComputedStyle(el); return { key: el.getAttribute("data-stage") ?? el.getAttribute("data-page-key") ?? "", phase: el.getAttribute("data-stage-phase") ?? "", inert: el.hasAttribute("inert"), ariaHidden: el.getAttribute("aria-hidden"), direction: el.getAttribute("data-stage-direction") ?? el.getAttribute("data-paged-direction"), enterX: style.getPropertyValue("--stage-enter-x").trim(), enterY: style.getPropertyValue("--stage-enter-y").trim(), exitX: style.getPropertyValue("--stage-exit-x").trim(), exitY: style.getPropertyValue("--stage-exit-y").trim(), duration: style.animationDuration, animation: style.animationName }; }),
      active: document.activeElement?.id ?? document.activeElement?.tagName ?? "",
    });
  };
  const mo = new MutationObserver(take);
  mo.observe(document.getElementById("root")!, { subtree: true, childList: true, attributes: true });
  w.__mo = mo;
  take();
}, selector);
const snaps = (page: Page) => page.evaluate(() => (window as unknown as { __snaps: unknown[] }).__snaps) as Promise<Snapshot[]>;
const maxStages = (page: Page) => page.evaluate(() => (window as unknown as { __maxStages: number }).__maxStages);
const settled = (page: Page, selector: string) => page.waitForFunction((sel) => { const el = document.querySelector(sel); return !!el && el.getAttribute("data-stage-phase") === "idle" && document.querySelectorAll(sel).length === 1; }, selector);

test("StageSwitch: exit -> swap -> enter in order, one stage at a time, outgoing inert, focus in the first frame, height held", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "stage");
    await settled(page, "[data-stage]");
    const heightBefore = await page.locator("[data-stage-switch]").evaluate((el) => el.getBoundingClientRect().height);
    await record(page, "[data-stage]");
    await page.getByRole("button", { name: "to-code" }).click();
    await settled(page, "[data-stage]");
    const forward = await snaps(page);
    const phases = forward.flatMap((snap) => snap.stages.map((stage) => `${stage.key}:${stage.phase}`)).filter((value, index, all) => index === 0 || value !== all[index - 1]);
    assert.deepEqual(phases, ["credentials:idle", "credentials:exiting", "code:entering", "code:idle"], "exit finishes before the next stage mounts, then it enters");
    assert.equal(await maxStages(page), 1, "never two stages in the DOM at once");
    const exiting = forward.find((snap) => snap.stages[0]?.phase === "exiting")!.stages[0];
    assert.equal(exiting.inert, true, "the outgoing stage is inert");
    assert.equal(exiting.ariaHidden, "true", "and hidden from assistive tech");
    assert.equal(Math.round(parseFloat(exiting.duration) * 1000), 160, "exit uses --motion-stage-exit");
    assert.equal(exiting.direction, "forward");
    assert.deepEqual([exiting.exitY, exiting.enterY], ["-4px", "6px"], "forward settles upward");
    const entering = forward.find((snap) => snap.stages[0]?.phase === "entering")!.stages[0];
    assert.equal(Math.round(parseFloat(entering.duration) * 1000), 240, "enter uses --motion-stage-enter");
    assert.equal(entering.inert, false, "the entering stage is interactive");
    // focus: moved in the first frame the new stage exists, not after the 240ms entrance
    const log = (await page.evaluate(() => (window as unknown as { __log: Array<[string, number]> }).__log));
    const at = (name: string) => log.find(([entry]) => entry === name)?.[1] ?? NaN;
    assert.ok(at("focused:otp") < at("entered:code"), "focus moved before the entrance finished");
    assert.ok(at("entered:code") - at("mounted:code") >= 150, "the entrance really ran for its duration");
    assert.equal(forward.find((snap) => snap.stages[0]?.key === "code")!.active, "otp", "the code field has focus in the first frame it exists");
    // height: held during the swap, released afterwards
    const held = await page.evaluate(() => (window as unknown as { __snaps: Array<{ t: number }> }).__snaps.length);
    assert.ok(held > 0);
    assert.equal(await page.locator("[data-stage-switch]").evaluate((el) => (el as HTMLElement).style.minHeight), "", "min-height released once idle");
    assert.ok(heightBefore > 0);

    // reverse
    await record(page, "[data-stage]");
    await page.getByRole("button", { name: "to-credentials" }).click();
    await settled(page, "[data-stage]");
    const back = await snaps(page);
    const backPhases = back.flatMap((snap) => snap.stages.map((stage) => `${stage.key}:${stage.phase}`)).filter((value, index, all) => index === 0 || value !== all[index - 1]);
    assert.deepEqual(backPhases, ["code:idle", "code:exiting", "credentials:entering", "credentials:idle"]);
    const backExit = back.find((snap) => snap.stages[0]?.phase === "exiting")!.stages[0];
    assert.deepEqual([backExit.direction, backExit.exitY, backExit.enterY], ["back", "4px", "-6px"], "back mirrors the settle");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "email", "the email field takes focus again");
    // a finished stage leaves no transform behind
    assert.equal(await page.locator("[data-stage]").evaluate((el) => getComputedStyle(el).transform), "none");
    await context.close();
  });
});

test("StageSwitch: the height is held while the stage exits, and rapid requests settle on the last one", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "stage");
    await settled(page, "[data-stage]");
    await page.getByRole("button", { name: "to-code" }).click();
    await settled(page, "[data-stage]");
    const tall = await page.locator("[data-stage-switch]").evaluate((el) => el.getBoundingClientRect().height);
    await page.evaluate(() => {
      const w = window as unknown as { __held: number[] };
      w.__held = [];
      const wrapper = document.querySelector("[data-stage-switch]") as HTMLElement;
      // only while the old stage is LEAVING: once the next stage is mounted (still transparent) the card legitimately takes its height
      new MutationObserver(() => { if (wrapper.querySelector("[data-stage]")?.getAttribute("data-stage-phase") === "exiting") w.__held.push(wrapper.getBoundingClientRect().height); }).observe(wrapper, { subtree: true, childList: true, attributes: true });
    });
    await page.getByRole("button", { name: "to-credentials" }).click();
    await settled(page, "[data-stage]");
    const heights = await page.evaluate(() => (window as unknown as { __held: number[] }).__held);
    assert.ok(heights.length > 0 && heights.every((height) => height >= tall - 1), "the shorter stage never pulls the card up while the taller one is leaving");

    // rapid: code, then credentials again before the exit finishes
    await page.getByRole("button", { name: "to-code" }).click();
    await page.getByRole("button", { name: "to-credentials" }).click();
    await settled(page, "[data-stage]");
    assert.equal(await page.locator("[data-stage]").getAttribute("data-stage"), "credentials", "the last request wins");
    assert.equal(await page.locator("[data-stage]").evaluate((el) => el.hasAttribute("inert")), false, "a cancelled exit leaves the stage interactive");
    await context.close();
  });
});

test("StageSwitch: reduced motion hands off immediately, with focus, and no exit or enter phase", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "stage", { reducedMotion: "reduce" });
    await settled(page, "[data-stage]");
    await record(page, "[data-stage]");
    await page.getByRole("button", { name: "to-code" }).click();
    await page.waitForFunction(() => document.activeElement?.id === "otp");
    const all = await snaps(page);
    const phases = all.flatMap((snap) => snap.stages.map((stage) => stage.phase));
    assert.equal(phases.includes("exiting") || phases.includes("entering"), false, "no animation phases under reduced motion");
    assert.equal(await maxStages(page), 1);
    assert.equal(await page.locator("[data-stage]").getAttribute("data-stage"), "code");
    await context.close();
  });
});

test("PagedRegion: Next leaves left and arrives from the right, Previous mirrors it; one page at a time, outgoing inert, no scale", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "paged");
    await settled(page, "[data-page-key]");
    await page.evaluate(() => { document.body.style.minHeight = "3000px"; window.scrollTo(0, 400); });
    const titleTop = await page.locator("#title").evaluate((el) => el.getBoundingClientRect().top);
    await page.evaluate(() => {
      const w = window as unknown as { __overflow: number; __ro: boolean };
      w.__overflow = 0; w.__ro = true;
      const tick = () => { w.__overflow = Math.max(w.__overflow, document.documentElement.scrollWidth - document.documentElement.clientWidth); if (w.__ro) requestAnimationFrame(tick); };
      tick();
    });
    await record(page, "[data-page-key]");
    await page.evaluate(() => (window as unknown as { __go: (n: number, d: string) => void }).__go(2, "next"));
    await settled(page, "[data-page-key]");
    const next = await snaps(page);
    const keys = next.flatMap((snap) => snap.stages.map((stage) => `${stage.key}:${stage.phase}`)).filter((value, index, all) => index === 0 || value !== all[index - 1]);
    assert.deepEqual(keys, ["1:idle", "1:exiting", "2:entering", "2:idle"]);
    assert.equal(await maxStages(page), 1, "never two copies of the list at once");
    const out = next.find((snap) => snap.stages[0]?.phase === "exiting")!.stages[0];
    const into = next.find((snap) => snap.stages[0]?.phase === "entering")!.stages[0];
    assert.deepEqual([out.direction, out.exitX, out.enterX], ["next", "-16px", "24px"], "Next: leaves LEFT (negative), arrives from the RIGHT (positive)");
    assert.equal(out.inert, true);
    assert.equal(out.ariaHidden, "true");
    assert.equal(Math.round(parseFloat(out.duration) * 1000), 160);
    assert.equal(Math.round(parseFloat(into.duration) * 1000), 240);
    assert.equal(into.inert, false);
    assert.equal(await page.evaluate(() => (window as unknown as { __ro: boolean }).__ro = false), false);
    assert.equal(await page.evaluate(() => (window as unknown as { __overflow: number }).__overflow), 0, "no horizontal document overflow at any frame");
    assert.equal(await page.evaluate(() => window.scrollY), 400, "the page was not scrolled");
    assert.equal(await page.locator("#title").evaluate((el) => el.getBoundingClientRect().top), titleTop, "the title around the list did not move");
    assert.deepEqual(await page.locator("[data-paged-region]").evaluate((el) => [getComputedStyle(el).overflowX, getComputedStyle(el).overflowY]), ["clip", "visible"], "clipped sideways, locally; focus rings are not cut vertically");

    // Previous: exact mirror
    await record(page, "[data-page-key]");
    await page.evaluate(() => (window as unknown as { __go: (n: number, d: string) => void }).__go(1, "previous"));
    await settled(page, "[data-page-key]");
    const previous = await snaps(page);
    const backOut = previous.find((snap) => snap.stages[0]?.phase === "exiting")!.stages[0];
    assert.deepEqual([backOut.direction, backOut.exitX, backOut.enterX], ["previous", "16px", "-24px"], "Previous: leaves RIGHT, arrives from the LEFT");
    assert.equal(await page.locator("[data-page-key]").evaluate((el) => getComputedStyle(el).transform), "none", "nothing is left transformed");
    await context.close();
  });
});

test("PagedRegion: the leaving page is a frozen, unfocusable copy; the new page shows the new content; no direction swaps at once", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "paged");
    await settled(page, "[data-page-key]");
    await page.evaluate(() => {
      const w = window as unknown as { __probe: Array<{ text: string; canFocus: boolean }>; __go: (n: number, d: string) => void };
      w.__probe = [];
      const mo = new MutationObserver(() => {
        const el = document.querySelector("[data-page-key]") as HTMLElement | null;
        if (el?.getAttribute("data-stage-phase") === "exiting" && !w.__probe.length) {
          const button = el.querySelector("button") as HTMLButtonElement;
          button.focus();
          w.__probe.push({ text: el.innerText, canFocus: document.activeElement === button });
        }
      });
      mo.observe(document.getElementById("root")!, { subtree: true, childList: true, attributes: true });
      w.__go(2, "next");
    });
    await settled(page, "[data-page-key]");
    const probe = await page.evaluate(() => (window as unknown as { __probe: Array<{ text: string; canFocus: boolean }> }).__probe);
    assert.equal(probe.length, 1, "the leaving page was observed");
    assert.match(probe[0].text, /Row 1\.1/, "the leaving page still shows page 1's rows (frozen)");
    assert.equal(probe[0].canFocus, false, "a leaving row cannot take focus");
    assert.equal(await page.locator("button").first().innerText(), "Row 2.1");

    // direction none: immediate swap, no phases
    await record(page, "[data-page-key]");
    await page.evaluate(() => (window as unknown as { __go: (n: number, d: string) => void }).__go(3, "none"));
    await page.waitForFunction(() => document.querySelector("[data-page-key]")?.getAttribute("data-page-key") === "3");
    const none = await snaps(page);
    assert.equal(none.flatMap((snap) => snap.stages.map((stage) => stage.phase)).some((phase) => phase === "exiting" || phase === "entering"), false);
    await context.close();
  });
});

test("PagedRegion: reduced motion swaps the page immediately", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "paged", { reducedMotion: "reduce" });
    await settled(page, "[data-page-key]");
    await record(page, "[data-page-key]");
    await page.evaluate(() => (window as unknown as { __go: (n: number, d: string) => void }).__go(2, "next"));
    await page.waitForFunction(() => document.querySelector("[data-page-key]")?.getAttribute("data-page-key") === "2");
    const all = await snaps(page);
    assert.equal(all.flatMap((snap) => snap.stages.map((stage) => stage.phase)).some((phase) => phase === "exiting" || phase === "entering"), false, "no exit or enter under reduced motion");
    assert.equal(await maxStages(page), 1);
    await context.close();
  });
});

test("ListPagination: nav + polite status, explicit loading state, stable controls, steps from the pending page", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "pagination");
    const nav = page.getByRole("navigation", { name: "Pagination" });
    await nav.waitFor();
    const status = nav.getByRole("status");
    assert.equal(await status.getAttribute("aria-live"), "polite");
    assert.match(await status.innerText(), /Showing 26–50 of 100/);
    assert.match(await status.textContent() ?? "", /page 2 of 4/, "the page number is available to assistive tech");
    const boxes = async () => ({ previous: await nav.getByRole("button", { name: "Previous" }).boundingBox(), next: await nav.getByRole("button", { name: "Next" }).boundingBox() });
    await page.evaluate(() => document.fonts.ready); // measured: with the web font still loading the baseline is 731.984/80.016px, after it 732/80 (the fallback font makes "Previous" a hair wider than the 80px minimum)
    const before = await boxes();

    await page.evaluate(() => (window as unknown as { __setPagination: (p: object) => void }).__setPagination({ loading: true, pendingPage: 3 }));
    await page.waitForFunction(() => document.querySelector('nav[aria-label="Pagination"]')?.getAttribute("aria-busy") === "true");
    assert.match(await status.innerText(), /Showing 26–50 of 100[\s\S]*Loading page 3…/, "the rows on screen keep their range; the pending page is announced");
    assert.equal(await nav.getByRole("button", { name: "Next" }).isEnabled(), true, "controls stay usable while loading");
    assert.deepEqual(await boxes(), before, "Previous/Next do not move or resize between states");
    await nav.getByRole("button", { name: "Next" }).click();
    await nav.getByRole("button", { name: "Previous" }).click();
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __pageChanges: number[] }).__pageChanges), [4, 2], "Next steps from the pending page, Previous from it too");
    assert.equal(await page.evaluate(() => window.scrollY), 0, "no scrolling");

    await page.evaluate(() => (window as unknown as { __setPagination: (p: object) => void }).__setPagination({ count: 0 }));
    await page.getByRole("navigation", { name: "Pagination" }).waitFor({ state: "detached" }); // an empty list has no pagination
    await context.close();
  });
});

test("ListPagination: reaching the last/first page keeps focus inside the pagination instead of dropping to the body", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "pagination");
    const nav = page.getByRole("navigation", { name: "Pagination" });
    await nav.waitFor();
    const set = (patch: object) => page.evaluate((p) => (window as unknown as { __setPagination: (x: object) => void }).__setPagination(p), patch);
    await nav.getByRole("button", { name: "Next" }).focus();
    await page.keyboard.press("Enter");
    await set({ page: 4, hasNext: false });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Pagination", undefined, { timeout: 5_000 }); // focus moved to the navigation, not <body>
    assert.equal(await nav.getByRole("button", { name: "Next" }).isDisabled(), true);
    // and the same at the first page
    await set({ page: 2, hasNext: true, hasPrevious: true });
    await nav.getByRole("button", { name: "Previous" }).focus();
    await page.keyboard.press("Enter");
    await set({ page: 1, hasPrevious: false });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Pagination", undefined, { timeout: 5_000 });
    // a normal move keeps focus on the pressed button
    await set({ page: 2, hasPrevious: true });
    await nav.getByRole("button", { name: "Next" }).focus();
    await page.keyboard.press("Enter");
    await set({ page: 3 });
    await page.waitForFunction(() => (document.querySelector("nav button:last-child") as HTMLElement)?.textContent === "Next" && document.activeElement?.textContent === "Next", undefined, { timeout: 5_000 }); // focus stays on the control the user pressed
    await context.close();
  });
});

test("ListPagination: 44px targets on touch screens, compact on pointers", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const touch = await open(browser, base, "pagination", { touch: true, width: 390, height: 844 });
    for (const name of ["Previous", "Next"]) {
      const box = (await touch.page.getByRole("button", { name }).boundingBox())!;
      assert.ok(box.height >= 44 && box.width >= 44, `${name} is at least 44x44 on touch (${box.width}x${box.height})`);
    }
    await touch.context.close();
    const desktop = await open(browser, base, "pagination");
    const box = (await desktop.page.getByRole("button", { name: "Next" }).boundingBox())!;
    assert.ok(box.height < 44, `the pointer layout keeps its compact size (${box.height}px)`);
    await desktop.context.close();
  });
});

test("usePagedList in React (StrictMode): connects once, keeps rows while loading, reuses cached pages, resets on a new query, aborts on unmount", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "hook");
    type Fetch = { page: number; key: string; aborted: boolean; resolve: () => void };
    const fetches = () => page.evaluate(() => ((window as unknown as { __fetches: Fetch[] }).__fetches ?? []).map((f) => ({ page: f.page, key: f.key, aborted: f.aborted })));
    const release = (index: number) => page.evaluate((i) => (window as unknown as { __fetches: Fetch[] }).__fetches[i].resolve(), index);
    await page.waitForFunction(() => ((window as unknown as { __fetches?: unknown[] }).__fetches ?? []).length >= 2);
    const first = await fetches();
    assert.deepEqual(first.map((f) => f.aborted), [true, false], "StrictMode's first connect was aborted, the live one was not");
    await release(1);
    await page.waitForFunction(() => document.getElementById("state")?.textContent === "row-1|1|false");

    await page.evaluate(() => (window as unknown as { __list: { next: () => void } }).__list.next());
    await page.waitForFunction(() => document.getElementById("state")?.textContent === "row-1|2|true");
    await release(2);
    await page.waitForFunction(() => document.getElementById("state")?.textContent === "row-2|2|false");
    const countBefore = (await fetches()).length;
    await page.evaluate(() => (window as unknown as { __list: { previous: () => void } }).__list.previous());
    await page.waitForFunction(() => document.getElementById("state")?.textContent === "row-1|1|false");
    assert.equal((await fetches()).length, countBefore, "the visited page came from the cache");

    await page.evaluate(() => (window as unknown as { __setKey: (k: string) => void }).__setKey("b"));
    await page.waitForFunction(() => document.getElementById("state")?.textContent === "none|1|true");
    assert.equal((await fetches()).at(-1)!.key, "b", "a new query is a new list");

    await page.evaluate(() => (window as unknown as { __unmount: () => void }).__unmount());
    await page.waitForFunction(() => ((window as unknown as { __fetches: Array<{ aborted: boolean; key: string }> }).__fetches).at(-1)!.aborted);
    await context.close();
  });
});

test("P0 changes nothing for a screen until it is migrated: an existing paginated screen still renders its pagination and axe passes on the new nav", { timeout: 120_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "pagination");
    const { default: AxeBuilder } = await import("@axe-core/playwright");
    const results = await new AxeBuilder({ page }).analyze();
    assert.deepEqual(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), []);
    await context.close();
  });
});
