import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";

import AxeBuilder from "@axe-core/playwright";
import { biggestJump, clamp01, firstCrossing, perceivedWindow, worstDeviation } from "../test-utils/playback.ts";

/**
 * The one-time PUBLIC Landing welcome: the shared four-second startup scene (components/StartupScene) with the configured system name and the quote.
 * Covered here: the exact 4,000ms timeline (by the animations and by the clock), background-first sequencing with everything else invisible, the
 * logo / identity / quote only in their own phases, paused mid-animation frames (with screenshots), a stable identity under slow or failed settings,
 * no layout or scrollbar shift, lifecycle (once per tab), early dismissal and its cleanup, reduced motion, phones, accessibility.
 * This suite deliberately does NOT import test-utils/publicWelcomeOff, so it sees the real behaviour. PRES_SHOTS=<dir> writes screenshots.
 */

const SHOTS = process.env.PRES_SHOTS;
const NAME = "Coastal Test Marine Management System";
const DEFAULT_NAME = "Puerto Princesa MPA Management System";
const QUOTE = "For Better Marine";

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
  // A cold Vite dev server re-optimises its dependencies a few seconds after the first page load and RELOADS the page (a dev-server artefact that
  // production never does). A reload mid-welcome is, correctly, a second page load in the same tab, so warm the server up first with a visitor whose
  // welcome is already seen; the suites then run against a settled server.
  const warm = await browser.newContext();
  await warm.addInitScript((key) => { try { sessionStorage.setItem(key, "1"); } catch { /* ignore */ } }, "mpa_public_welcome_seen");
  const warmPage = await warm.newPage();
  await warmPage.route("**/api/v1/**", (route) => route.fulfill({ status: 401, contentType: "application/json", body: "{}" }));
  for (const path of ["/", "/login", "/researchers"]) {
    await warmPage.goto(`http://127.0.0.1:${address.port}${path}`);
    await warmPage.waitForLoadState("networkidle");
    await warmPage.waitForTimeout(1_500);
  }
  await warm.close();
  try { await fn({ browser, base: `http://127.0.0.1:${address.port}` }); } finally { await browser.close(); await vite.close(); }
}

interface Options { width?: number; height?: number; touch?: boolean; reducedMotion?: boolean; settingsDelay?: number; settingsFail?: boolean; theme?: "dark" | "light"; name?: string; seen?: boolean; record?: boolean; autoEnter?: boolean }
async function open(browser: Browser, base: string, path = "/", options: Options = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1366, height: options.height ?? 800 }, hasTouch: options.touch, isMobile: options.touch, reducedMotion: options.reducedMotion ? "reduce" : "no-preference" });
  if (options.theme) await context.addInitScript((value) => { try { if (!sessionStorage.getItem("__theme_seeded")) { localStorage.setItem("mpa-theme", value); sessionStorage.setItem("__theme_seeded", "1"); } } catch { /* ignore */ } }, options.theme);
  if (options.seen) await context.addInitScript((key) => { try { sessionStorage.setItem(key, "1"); } catch { /* ignore */ } }, "mpa_public_welcome_seen");
  if (options.record) {
    // A recorder INSIDE the page: everything the scene does is timestamped by the browser itself, so nothing races a poll from outside.
    await context.addInitScript((autoEnter) => {
      const w = window as unknown as { __scene: { appearedAt?: number; removedAt?: number; phases: Array<{ phase: string; at: number }>; names: Array<{ text: string; opacity: number; at: number }>; frames: Array<{ at: number; up: boolean; cw: number; iw: number; sw: number; rect: number[] | null; overflow: string; lock: string | null; sc: number; lg: number; id: number; qu: number }>; snapshot?: Record<string, unknown> } };
      w.__scene = { phases: [], names: [], frames: [] };
      const note = () => {
        const scene = document.querySelector<HTMLElement>("[data-startup-scene]");
        const now = performance.now();
        if (scene && w.__scene.appearedAt === undefined) {
          w.__scene.appearedAt = now;
          // (a moment later: the scene's key handler is registered by an effect that runs after the first paint)
          if (autoEnter) setTimeout(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })), 60);
          const name = scene.querySelector<HTMLElement>("[data-startup-name]");
          const logo = scene.querySelector<HTMLElement>("[data-startup-logo]");
          const quote = scene.querySelector<HTMLElement>("[data-startup-quote]");
          w.__scene.snapshot = {
            animations: document.getAnimations().filter((animation) => animation instanceof CSSAnimation && /^boot-/.test(animation.animationName)).length,
            logoOpacity: logo ? getComputedStyle(logo).opacity : null, nameOpacity: name ? getComputedStyle(name).opacity : null,
            nameTransform: name ? getComputedStyle(name).transform : null, logoTransform: logo ? getComputedStyle(logo).transform : null,
            quoteOpacity: quote ? getComputedStyle(quote).opacity : null,
          };
        }
        if (scene) {
          const phase = scene.dataset.bootPhase ?? "";
          if (w.__scene.phases[w.__scene.phases.length - 1]?.phase !== phase) w.__scene.phases.push({ phase, at: now });
          const name = scene.querySelector<HTMLElement>("[data-startup-name]");
          const identity = scene.querySelector<HTMLElement>("[data-startup-identity]");
          if (name && identity) w.__scene.names.push({ text: name.textContent ?? "", opacity: Number(getComputedStyle(identity).opacity), at: now });
        } else if (w.__scene.appearedAt !== undefined && w.__scene.removedAt === undefined) {
          w.__scene.removedAt = now;
        }
      };
      new MutationObserver(note).observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
      // layout samples every frame: the hero heading's rectangle, the usable width and the scrollbar/lock state
      // Layout position, not painted position: offset* ignores transforms, so the Landing's own entrance settle (a transform) is not mistaken for a shift.
      const layoutBox = (element: Element | null): number[] | null => {
        if (!(element instanceof HTMLElement)) return null;
        let left = 0, top = 0;
        for (let node: HTMLElement | null = element; node; node = node.offsetParent as HTMLElement | null) { left += node.offsetLeft; top += node.offsetTop; }
        return [left, top, element.offsetWidth, element.offsetHeight];
      };
      const sceneOpacities = () => {
        const opacity = (element: Element | null) => (element ? Number(getComputedStyle(element).opacity) : Number.NaN);
        return { sc: opacity(document.querySelector("[data-startup-scene]")), lg: opacity(document.querySelector("[data-startup-logo]")), id: opacity(document.querySelector("[data-startup-identity]")), qu: opacity(document.querySelector("[data-startup-quote]")) };
      };
      const frame = () => {
        const title = document.querySelector("#landing-title");
        const r = layoutBox(title) ? { left: layoutBox(title)![0]!, top: layoutBox(title)![1]!, width: layoutBox(title)![2]!, height: layoutBox(title)![3]! } : undefined;
        w.__scene.frames.push({ at: performance.now(), up: !!document.querySelector("[data-startup-scene]"), cw: document.querySelector("#home")?.getBoundingClientRect().width ?? 0, iw: innerWidth, sw: document.documentElement.scrollWidth, rect: r ? [r.left, r.top, r.width, r.height] : null, overflow: getComputedStyle(document.documentElement).overflowY, lock: document.documentElement.getAttribute("data-boot-lock"), ...sceneOpacities() });
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }, options.autoEnter ?? false);
  }
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "no-preference" }] });
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = { count: 0, next: null, previous: null, results: [] };
    if (url.pathname.endsWith("/auth/refresh/") || url.pathname.endsWith("/auth/me/")) { status = 401; body = { detail: "No session." }; }
    else if (url.pathname.endsWith("/system-settings/public/")) {
      if (options.settingsDelay) await new Promise((done) => setTimeout(done, options.settingsDelay));
      if (options.settingsFail) { status = 500; body = { detail: "down" }; } else body = { systemInformation: { name: options.name ?? NAME } };
    } else if (url.pathname === "/api/v1/public/mpas/") body = [];
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  // the welcome runs from the moment the page mounts, so do not wait for the load event (a cold dev server can take seconds)
  await page.goto(`${base}${path}`, { waitUntil: "commit" });
  return { context, page };
}

const scene = (page: Page) => page.locator("[data-startup-scene]");
const gone = (page: Page, timeout = 10_000) => page.waitForFunction(() => !document.querySelector("[data-startup-scene]"), undefined, { timeout });
const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }); } };
type Recorded = { appearedAt: number; removedAt: number; phases: Array<{ phase: string; at: number }>; names: Array<{ text: string; opacity: number; at: number }>; frames: Array<{ at: number; up: boolean; cw: number; iw: number; sw: number; rect: number[] | null; overflow: string; lock: string | null; sc: number; lg: number; id: number; qu: number }>; snapshot: Record<string, unknown> };
const recorded = (page: Page) => page.evaluate(() => (window as unknown as { __scene: unknown }).__scene) as Promise<Recorded>;
const removed = (page: Page, timeout = 15_000) => page.waitForFunction(() => (window as unknown as { __scene: { removedAt?: number } }).__scene.removedAt !== undefined, undefined, { timeout });
/** The RGB of a few pixels of a screenshot (decoded in a scratch page: no image library is needed). */
const pixelsOf = async (page: Page, png: Buffer, points: Array<[number, number]>) => {
  const scratch = await page.context().newPage();
  try {
    return await scratch.evaluate(async ({ base64, spots }) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      return spots.map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data.slice(0, 3)));
    }, { base64: png.toString("base64"), spots: points });
  } finally { await scratch.close(); }
};
const allAnimationsRunning = (page: Page) => page.waitForFunction(() => (document.querySelector("[data-startup-scene]")?.getAnimations({ subtree: true }).length ?? 0) >= 5);

/** Pause every animation of the scene at `ms` from its start and read what a viewer would see (one task: nothing moves in between). Times only increase. */
const sceneAt = (page: Page, ms: number) => page.evaluate((time) => {
  const root = document.querySelector<HTMLElement>("[data-startup-scene]")!;
  for (const animation of root.getAnimations({ subtree: true })) { animation.pause(); animation.currentTime = time; }
  const opacity = (selector: string | null) => Number(getComputedStyle(selector ? root.querySelector(selector)! : root).opacity);
  return { scene: opacity(null), logo: opacity("[data-startup-logo]"), identity: opacity("[data-startup-identity]"), quote: opacity("[data-startup-quote]") };
}, ms);
const resume = (page: Page) => page.evaluate(() => { for (const animation of document.querySelector("[data-startup-scene]")?.getAnimations({ subtree: true }) ?? []) animation.play(); });

test("the exact 4,000ms timeline: root background 0-1s, logo 1-2s, identity 2-2.6s, quote 2.4-3s, everything out together 3-4s; the phases arrive in order on schedule and it is gone at 4s", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await open(browser, base, "/", { record: true });
    await scene(page).waitFor();
    await allAnimationsRunning(page);
    // the animations themselves (what the browser was told to do)
    const timings = await page.evaluate(() => [...document.querySelector("[data-startup-scene]")!.getAnimations({ subtree: true })].map((animation) => {
      const t = (animation.effect as KeyframeEffect).getComputedTiming();
      const target = (animation.effect as KeyframeEffect).target as HTMLElement;
      const part = target.dataset.bootPart ?? (target.hasAttribute("data-startup-logo") ? "logo" : "scene");
      return { name: (animation as CSSAnimation).animationName, part, delay: Number(t.delay), duration: Number(t.duration), end: Number(t.endTime), fill: t.fill };
    }));
    const get = (name: string, part: string) => timings.find((entry) => entry.name === name && entry.part === part);
    assert.deepEqual([get("boot-in", "scene")?.delay, get("boot-in", "scene")?.duration], [0, 1000], "phase 1: the background fades in over 0-1s");
    assert.deepEqual([get("boot-logo", "logo")?.delay, get("boot-logo", "logo")?.end], [1000, 2000], "phase 2: the logo fades in over 1-2s");
    assert.deepEqual([get("boot-rise", "identity")?.delay, get("boot-rise", "identity")?.end], [2000, 2600], "phase 3: the identity enters 2.0-2.6s");
    assert.deepEqual([get("boot-rise", "quote")?.delay, get("boot-rise", "quote")?.end], [2400, 3000], "phase 3: the quote follows, finished by 3s");
    assert.deepEqual([get("boot-out", "scene")?.delay, get("boot-out", "scene")?.duration, get("boot-out", "scene")?.end], [3000, 1000, 4000], "phase 4: everything fades out together over 3-4s");
    assert.equal(get("boot-logo", "logo")?.fill, "backwards", "invisible until its phase");
    // ...and what actually happened
    await removed(page);
    const log = await recorded(page);
    const at = (phase: string) => log.phases.find((entry) => entry.phase === phase)!.at - log.appearedAt;
    assert.deepEqual(log.phases.map((entry) => entry.phase), ["background", "logo", "identity", "exit"], "the phases arrive in order, once each");
    assert.ok(Math.abs(at("logo") - 1000) < 200, `the logo phase begins at about 1.0s (${Math.round(at("logo"))}ms)`);
    assert.ok(Math.abs(at("identity") - 2000) < 200, `the identity phase begins at about 2.0s (${Math.round(at("identity"))}ms)`);
    assert.ok(Math.abs(at("exit") - 3000) < 200, `the exit begins at about 3.0s (${Math.round(at("exit"))}ms)`);
    const total = log.removedAt - log.appearedAt;
    assert.ok(total >= 3_950 && total <= 4_300, `it is gone at about 4.0s (measured ${Math.round(total)}ms)`);
    await context.close();
  });
});

test("background first: for the whole first second only the background is visible; the logo appears only in its phase, the identity and the quote only in theirs, and everything leaves together (paused frames, screenshots)", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["dark", "light"] as const) {
      const { context, page } = await open(browser, base, "/", { theme, settingsDelay: 150 });
      await scene(page).waitFor();
      await allAnimationsRunning(page);
      const l = `${theme}`;
      const f0 = await sceneAt(page, 0);
      assert.deepEqual(f0, { scene: 0, logo: 0, identity: 0, quote: 0 }, `${l}: nothing at 0ms`);
      const f500 = await sceneAt(page, 500);
      await shot(page, `welcome-${theme}-0500`);
      assert.ok(f500.scene > 0.2 && f500.scene < 0.95, `${l}: the background is half way in at 500ms (${f500.scene})`);
      assert.deepEqual([f500.logo, f500.identity, f500.quote], [0, 0, 0], `${l}: logo, identity and quote are completely invisible during phase 1`);
      const f990 = await sceneAt(page, 990);
      assert.ok(f990.scene > 0.98, `${l}: the background is in by 1s`);
      assert.deepEqual([f990.logo, f990.identity, f990.quote], [0, 0, 0], `${l}: still only the background at the end of phase 1`);
      const f1500 = await sceneAt(page, 1500);
      await shot(page, `welcome-${theme}-1500`);
      assert.ok(f1500.logo > 0.2 && f1500.logo < 0.95, `${l}: the logo is half way in at 1.5s (${f1500.logo})`);
      assert.deepEqual([f1500.identity, f1500.quote], [0, 0], `${l}: identity and quote still invisible during phase 2`);
      const f2000 = await sceneAt(page, 2000);
      assert.ok(f2000.logo > 0.99 && f2000.identity === 0 && f2000.quote === 0, `${l}: the logo is complete at 2s, the identity has not started`);
      const f2300 = await sceneAt(page, 2300);
      await shot(page, `welcome-${theme}-2300`);
      assert.ok(f2300.identity > 0.1 && f2300.identity < 0.95 && f2300.quote === 0, `${l}: the name is arriving, the quote has not started (${f2300.identity}, ${f2300.quote})`);
      const f2700 = await sceneAt(page, 2700);
      await shot(page, `welcome-${theme}-2700`);
      assert.ok(f2700.identity > 0.99 && f2700.quote > 0.1 && f2700.quote < 0.95, `${l}: the name is in, the quote is arriving (${f2700.identity}, ${f2700.quote})`);
      const f3000 = await sceneAt(page, 3000);
      await shot(page, `welcome-${theme}-3000`);
      assert.ok(f3000.scene > 0.99 && f3000.logo > 0.99 && f3000.identity > 0.99 && f3000.quote > 0.99, `${l}: everything is complete and still at 3s (${JSON.stringify(f3000)})`);
      const f3500 = await sceneAt(page, 3500);
      await shot(page, `welcome-${theme}-3500`);
      assert.ok(f3500.scene > 0.05 && f3500.scene < 0.95, `${l}: the whole scene is half way out at 3.5s (${f3500.scene})`);
      assert.ok(f3500.logo > 0.99 && f3500.identity > 0.99 && f3500.quote > 0.99, `${l}: ...and its parts leave WITH it (the scene fades, not the parts separately)`);
      const f3990 = await sceneAt(page, 3990);
      assert.ok(f3990.scene < 0.05, `${l}: gone by 4s`);
      await resume(page);
      await gone(page);
      assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-theme")), theme, `${l}: the destination page keeps its theme`);
      await context.close();
    }
  });
});

test("REAL PLAYBACK: the running welcome follows the linear 4-second timeline frame by frame (background first; logo, identity and quote never early; everything leaves together), each fade is perceptible for most of its time, and there is no discontinuity", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["dark", "light"] as const) {
      const { context, page } = await open(browser, base, "/", { record: true, theme });
      await removed(page);
      const log = await recorded(page);
      const sceneRows = log.frames.filter((frame) => frame.up && !Number.isNaN(frame.sc)).map((frame) => ({ t: frame.at, sc: frame.sc, lg: frame.lg, id: frame.id, qu: frame.qu }));
      assert.ok(sceneRows.length > 90, `${theme}: enough frames were recorded (${sceneRows.length})`);
      // the clock is fitted from the background's own 50% point (it should be 500ms into a 1,000ms linear fade); everything else is then checked against it
      const half = firstCrossing(sceneRows, (r) => r.sc, 0.5, "up")!;
      const rows = sceneRows.map((r) => ({ ...r, t: r.t - (half - 500) }));
      const label = theme;
      const exitHalf = firstCrossing(rows.filter((r) => r.t > 2_500), (r) => r.sc, 0.5, "down")!;
      assert.ok(Math.abs(exitHalf - 3_500) <= 120, `${label}: the exit is half way at 3,500ms on the same clock (${Math.round(exitHalf)}ms): the sequence really is 4 seconds`);
      const lastVisible = rows.filter((r) => r.sc > 0.02).at(-1)!.t;
      assert.ok(lastVisible >= 3_850 && lastVisible <= 4_150, `${label}: the scene is gone at about 4,000ms (last visible frame ${Math.round(lastVisible)}ms)`);

      const background = (t: number) => (t < 3_000 ? clamp01(t / 1_000) : 1 - clamp01((t - 3_000) / 1_000));
      const envelopes: Array<[string, { deviation: number; at: number }, number]> = [
        ["background", worstDeviation(rows, (r) => r.sc, background), 0.15],
        ["logo", worstDeviation(rows, (r) => r.lg, (t) => clamp01((t - 1_000) / 1_000)), 0.15],
        ["system name", worstDeviation(rows, (r) => r.id, (t) => clamp01((t - 2_000) / 600)), 0.15],
        ["quote", worstDeviation(rows, (r) => r.qu, (t) => clamp01((t - 2_400) / 600)), 0.15],
      ];
      for (const [name, { deviation, at }, tolerance] of envelopes) assert.ok(deviation <= tolerance, `${label}: the ${name} strays ${deviation.toFixed(2)} from the linear timeline at ${Math.round(at)}ms (allowed ${tolerance})`);

      // phase discipline on a RUNNING timeline: nothing but the background before its time
      const before = (limit: number, pick: (r: typeof rows[number]) => number) => Math.max(...rows.filter((r) => r.t < limit).map(pick));
      assert.ok(before(900, (r) => r.lg) < 0.05 && before(900, (r) => r.id) < 0.05 && before(900, (r) => r.qu) < 0.05, `${label}: logo, name and quote are completely invisible throughout the background phase`);
      assert.ok(before(1_900, (r) => r.id) < 0.05 && before(1_900, (r) => r.qu) < 0.05, `${label}: name and quote do not appear during the logo phase`);
      assert.ok(before(2_300, (r) => r.qu) < 0.05, `${label}: the quote does not appear before the name`);
      // everything leaves together: while the scene fades, the logo, name and quote stay at full strength inside it (the scene fades, not the parts)
      assert.ok(rows.filter((r) => r.t > 3_050 && r.sc < 0.98).every((r) => r.lg > 0.97 && r.id > 0.97 && r.qu > 0.97), `${label}: the parts leave WITH the scene`);

      const jumps: Array<[string, { jump: number; at: number }]> = [["background", biggestJump(rows, (r) => r.sc)], ["logo", biggestJump(rows, (r) => r.lg)], ["name", biggestJump(rows, (r) => r.id)], ["quote", biggestJump(rows, (r) => r.qu)]];
      for (const [name, { jump, at }] of jumps) assert.ok(jump <= 0.35, `${label}: the ${name} jumps ${jump.toFixed(2)} in one frame at ${Math.round(at)}ms`);

      const window = (name: string, value: number, atLeast: number) => assert.ok(value >= atLeast, `${label}: ${name} is perceptible for ${Math.round(value)}ms (needs at least ${atLeast}ms)`);
      window("the background fade-in (1,000ms)", perceivedWindow(rows, (r) => r.sc, "up"), 700);
      window("the logo fade-in (1,000ms)", perceivedWindow(rows, (r) => r.lg, "up"), 700);
      window("the name (600ms)", perceivedWindow(rows, (r) => r.id, "up"), 420);
      window("the quote (600ms)", perceivedWindow(rows, (r) => r.qu, "up"), 420);
      window("the exit fade (1,000ms)", perceivedWindow(rows.filter((r) => r.t > 2_900), (r) => r.sc, "down"), 700);
      await context.close();
    }
  });
});

test("content: the real logo, the configured system name, the exact quote in the script stack (Brush Script MT first, bundled Dancing Script, cursive) and a restrained marine canvas", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await open(browser, base, "/", { settingsDelay: 200 });
    await scene(page).waitFor();
    await allAnimationsRunning(page);
    assert.equal(await page.locator("[data-startup-logo]").evaluate((img) => (img as HTMLImageElement).getAttribute("src")?.includes("logo") ?? false), true, "the real project logo");
    assert.equal(await page.locator("[data-startup-logo]").getAttribute("alt"), "", "decorative logo");
    await page.waitForFunction((name) => document.querySelector("header span.truncate")?.textContent?.trim() === name, NAME); // the (delayed) settings have arrived before the scene is jumped ahead
    await sceneAt(page, 2800);
    assert.equal((await page.locator("[data-startup-name]").textContent())?.trim(), NAME, "the configured public system name");
    assert.equal((await page.locator("header span.truncate").first().textContent())?.trim(), NAME, "the same source as the public header");
    assert.equal((await page.locator("[data-startup-quote]").textContent())?.trim(), QUOTE, "the exact quote");
    const style = await page.locator("[data-startup-quote]").evaluate((element) => { const s = getComputedStyle(element); return { family: s.fontFamily, size: parseFloat(s.fontSize) }; });
    assert.match(style.family, /^"?Brush Script MT"?, "?Brush Script Std"?, "?Dancing Script Variable"?, cursive$/, "Brush Script MT first, then the bundled OFL face, then cursive");
    assert.ok(style.size >= 28 && style.size <= 40, "a restrained size");
    // the font that was ACTUALLY used to draw it: Brush Script MT where installed, otherwise the bundled Dancing Script (never a system Comic Sans)
    const cdp = await context.newCDPSession(page);
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument");
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-startup-quote]" });
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
    assert.ok(fonts.length > 0 && fonts.every((font) => /Brush Script|Dancing Script/i.test(font.familyName)), `the quote is drawn in Brush Script MT or Dancing Script (${JSON.stringify(fonts.map((font) => font.familyName))})`);
    // no glass, glow or gradient: a flat marine canvas
    const layer = await scene(page).evaluate((element) => { const s = getComputedStyle(element); return { bg: s.backgroundColor, position: s.position, blur: s.backdropFilter, shadow: s.boxShadow, image: s.backgroundImage }; });
    assert.deepEqual(layer, { bg: "rgb(7, 21, 33)", position: "fixed", blur: "none", shadow: "none", image: "none" });
    await resume(page);
    await gone(page);
    await context.close();
  });
});

test("identity is stable: a response before 2s is used silently, a response after the name has entered never changes it, a failed API shows the default; it never changes while visible", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const cases: Array<{ label: string; options: Options; expected: string }> = [
      { label: "settings arrive during phase 1 (500ms)", options: { settingsDelay: 500 }, expected: NAME },
      { label: "settings arrive during phase 2 (1500ms)", options: { settingsDelay: 1_500 }, expected: NAME },
      { label: "settings arrive AFTER the name has entered (2600ms)", options: { settingsDelay: 2_600 }, expected: DEFAULT_NAME },
      { label: "the settings API fails", options: { settingsFail: true }, expected: DEFAULT_NAME },
    ];
    for (const { label, options, expected } of cases) {
      const { context, page } = await open(browser, base, "/", { ...options, record: true });
      await removed(page);
      const log = await recorded(page);
      const visible = log.names.filter((entry) => entry.opacity > 0.01);
      assert.ok(visible.length > 0, `${label}: the identity was shown`);
      assert.deepEqual([...new Set(visible.map((entry) => entry.text.trim()))], [expected], `${label}: exactly one name was ever visible: ${expected}`);
      if (options.settingsDelay === 2_600) {
        // the late response did arrive and the header shows it: only the scene ignored it
        await page.waitForFunction((name) => document.querySelector("header span.truncate")?.textContent?.trim() === name, NAME);
      }
      await context.close();
    }
  });
});

test("no layout or scrollbar shift: the hero never moves while the scene is up, when scrolling is locked, when it is released, or when the scene leaves; scrolling is locked and fully restored", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const [width, height, touch] of [[1366, 700, false], [390, 844, true]] as const) {
      // the reference: the same page with no welcome
      const ref = await open(browser, base, "/", { width, height, touch, seen: true });
      await ref.page.getByRole("heading", { name: "Marine Protected Areas", level: 1 }).waitFor();
      await ref.page.waitForFunction(() => document.getAnimations().length === 0);
      const reference = await ref.page.evaluate(() => {
        let left = 0, top = 0;
        const title = document.querySelector("#landing-title") as HTMLElement;
        for (let node: HTMLElement | null = title; node; node = node.offsetParent as HTMLElement | null) { left += node.offsetLeft; top += node.offsetTop; }
        return { rect: [left, top, title.offsetWidth, title.offsetHeight], cw: document.querySelector("#home")!.getBoundingClientRect().width };
      });
      await ref.context.close();

      const { context, page } = await open(browser, base, "/", { width, height, touch, record: true });
      await scene(page).waitFor();
      // while up: locked, and scrolling does nothing
      await page.waitForFunction(() => document.documentElement.getAttribute("data-boot-lock") !== null);
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), "hidden", `${width}: the page behind is locked`);
      if (!touch) { await page.mouse.move(683, 350); await page.mouse.wheel(0, 600); await page.waitForTimeout(150); }
      await page.keyboard.press("PageDown");
      assert.equal(await page.evaluate(() => window.scrollY), 0, `${width}: the visitor cannot scroll the page behind the scene (wheel and keys)`);
      await removed(page);
      await page.waitForTimeout(400);
      const log = await recorded(page);
      // every frame once the page has settled (its own 380ms entrance is over), until well after the scene left
      const settled = log.frames.filter((frame) => frame.at >= log.appearedAt + 700 && frame.rect);
      assert.ok(settled.length > 100, `${width}: enough frames were sampled (${settled.length})`);
      const wobble = (index: number) => Math.max(...settled.map((frame) => Math.abs(frame.rect![index]! - reference.rect[index]!)));
      const worst = settled.reduce((best, frame) => (Math.abs(frame.rect![0]! - reference.rect[0]!) > Math.abs(best.rect![0]! - reference.rect[0]!) ? frame : best), settled[0]!);
      assert.ok(wobble(0) < 0.5 && wobble(1) < 0.5 && wobble(2) < 0.5 && wobble(3) < 0.5, `${width}: the hero heading's layout position never moved: max deviation left ${wobble(0)}, top ${wobble(1)}, width ${wobble(2)}, height ${wobble(3)} (worst frame ${Math.round(worst.at - log.appearedAt)}ms after the scene appeared, lock ${worst.lock}, up ${worst.up}, rect ${worst.rect?.map((n) => Math.round(n * 10) / 10)} vs ${reference.rect.map((n) => Math.round(n * 10) / 10)}; frames by left/mainWidth/innerWidth/lock: ${JSON.stringify([...new Set(settled.map((frame) => `${frame.rect![0]}/${frame.cw}/${frame.iw}/${frame.lock}`))])})`);
      assert.ok(settled.every((frame) => frame.cw === reference.cw), `${width}: the page's layout width is the same in every frame, locked or not (${[...new Set(settled.map((frame) => frame.cw))]} vs ${reference.cw})`);
      assert.ok(settled.every((frame) => frame.sw <= frame.iw), `${width}: never any horizontal overflow`);
      const states = log.frames.filter((frame) => frame.up).map((frame) => frame.lock).filter((value, index, list) => index === 0 || value !== list[index - 1]);
      assert.deepEqual(states.filter((value) => value !== null), ["on", "tint", "fade"], `${width}: the lock goes on -> tint -> fade as the phases advance`);
      // fully restored
      assert.equal(await page.evaluate(() => document.documentElement.hasAttribute("data-boot-lock")), false, `${width}: no lock attribute left behind`);
      assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), "hidden", `${width}: scrolling works again`);
      await page.evaluate(() => window.scrollBy(0, 300));
      assert.ok(await page.evaluate(() => window.scrollY) > 100, `${width}: and the page really scrolls`);
      await context.close();
    }
  });
});

test("once per tab: no replay on About anchor, Login and back, Researcher Portal and back, history Back/Forward, theme change, hash or query change, reload; a deep link skips it; a new tab shows it again", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await open(browser, base, "/", { record: true });
    await scene(page).waitFor();
    await gone(page);
    const none = async (label: string) => { await page.waitForTimeout(250); assert.equal(await scene(page).count(), 0, `no welcome ${label}`); };
    await page.locator("header a[href='#about']").first().click();
    await none("after the About anchor");
    await page.getByRole("banner").getByRole("link", { name: "Admin & Staff Login" }).click();
    await page.waitForURL("**/login");
    await page.goBack();
    await page.getByRole("heading", { name: "Marine Protected Areas", level: 1 }).waitFor();
    await none("after Landing -> Login -> Back");
    await page.getByRole("link", { name: "Researcher Portal" }).first().click();
    await page.waitForURL("**/researchers");
    await page.goBack();
    await page.getByRole("heading", { name: "Marine Protected Areas", level: 1 }).waitFor();
    await none("after Landing -> Researcher Portal -> Back");
    await page.goForward();
    await page.waitForURL("**/researchers");
    await page.goBack();
    await none("after history Forward and Back");
    await page.getByTestId("theme-toggle").click();
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "light" && !document.querySelector("[data-theme-veil]"));
    await none("after a theme change");
    await page.evaluate(() => { history.pushState({}, "", "/?utm=1#about"); window.dispatchEvent(new PopStateEvent("popstate")); });
    await none("after a query/hash change");
    await page.reload();
    await page.getByRole("heading", { name: "Marine Protected Areas", level: 1 }).waitFor();
    await none("after a reload in the same tab");
    await context.close();

    const deep = await open(browser, base, "/#about");
    await deep.page.getByRole("heading", { name: "Marine Protected Areas", level: 1 }).waitFor();
    assert.equal(await scene(deep.page).count(), 0, "a deep link to a section skips it");
    await deep.context.close();
    const again = await open(browser, base, "/");
    await scene(again.page).waitFor();
    await again.context.close();
  });
});

test("early dismissal: click/tap, Enter, Space and Escape leave at once from wherever the scene is (a quick fade from its current opacity); any other key does not; everything is cleaned up", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const phaseOf = (page: Page) => scene(page).getAttribute("data-boot-phase");
    for (const method of ["click", "Enter", " ", "Escape"] as const) {
      const { context, page } = await open(browser, base, "/", { record: true });
      await scene(page).waitFor();
      await allAnimationsRunning(page);
      await page.waitForFunction(() => Number(getComputedStyle(document.querySelector("[data-startup-scene]")!).opacity) > 0.3);
      const before = await page.evaluate(() => Number(getComputedStyle(document.querySelector("[data-startup-scene]")!).opacity));
      if (method === "click") await scene(page).click({ position: { x: 40, y: 40 } });
      else await page.keyboard.press(method);
      await removed(page);
      const log = await recorded(page);
      assert.ok(log.phases.some((entry) => entry.phase === "dismissed"), `${method}: it went through the dismissal fade`);
      assert.ok(before > 0.3, `${method}: dismissed while the scene was part way in (${before.toFixed(2)})`);
      assert.ok(log.removedAt - log.appearedAt < 2_500, `${method}: gone almost at once, long before the 4s timeline (${Math.round(log.removedAt - log.appearedAt)}ms)`);
      // clean up: nothing lingers
      assert.equal(await page.evaluate(() => document.activeElement?.id), "home", `${method}: focus goes to the start of the page`);
      assert.equal(await page.evaluate(() => !!document.querySelector("#home")?.closest("[inert]")), false, `${method}: the page is interactive again`);
      assert.equal(await page.evaluate(() => document.documentElement.hasAttribute("data-boot-lock")), false, `${method}: no scroll lock left`);
      assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), "hidden", `${method}: the page scrolls again`);
      assert.equal(await page.evaluate(() => document.getAnimations().filter((animation) => /^boot-/.test((animation as CSSAnimation).animationName ?? "")).length), 0, `${method}: no scene animation left running`);
      await context.close();
    }

    // dismissed from the middle of each phase, and during the exit fade itself
    for (const target of ["logo", "identity", "exit"] as const) {
      const { context, page } = await open(browser, base, "/", { record: true });
      await page.waitForFunction((phase) => document.querySelector("[data-startup-scene]")?.getAttribute("data-boot-phase") === phase, target, { timeout: 15_000 });
      await page.keyboard.press("Escape");
      await removed(page);
      assert.equal(await page.evaluate(() => document.documentElement.hasAttribute("data-boot-lock")), false, `${target}: no lock left`);
      assert.equal(await page.evaluate(() => document.activeElement?.id), "home", `${target}: focus`);
      await context.close();
    }

    // keys that must NOT dismiss, held on the layer
    const { context, page } = await open(browser, base, "/", { settingsDelay: 100 });
    await scene(page).waitFor();
    for (const key of ["a", "z", "ArrowDown", "ArrowRight", "Shift", "Control", "F2", "Backspace", "Tab", "Shift+Tab", "PageDown", "Home", "End"]) {
      await page.keyboard.press(key);
      assert.notEqual(await phaseOf(page), "dismissed", `${key} does not dismiss`);
      assert.equal(await page.evaluate(() => !!document.activeElement?.closest("[data-startup-scene]")), true, `${key}: focus never leaves for the inert page`);
    }
    assert.equal(await page.evaluate(() => !!document.querySelector("#home")?.closest("[inert]")), true, "the page stays inert until it has left");
    assert.equal(await page.evaluate(() => window.scrollY), 0, "no key scrolled the page behind the scene");
    await page.keyboard.press("Escape");
    await gone(page);
    await context.close();

    // touch: a tap dismisses
    const touch = await open(browser, base, "/", { width: 390, height: 844, touch: true });
    await scene(touch.page).waitFor();
    await touch.page.touchscreen.tap(195, 420);
    await gone(touch.page, 5_000);
    await touch.context.close();
  });
});

test("reduced motion: no animation, no travel, no scale; the finished scene (logo, name, quote) is shown statically for a short moment and still dismisses at once", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const natural = await open(browser, base, "/", { reducedMotion: true, record: true });
    await removed(natural.page);
    const log = await recorded(natural.page);
    assert.deepEqual(log.snapshot, { animations: 0, logoOpacity: "1", nameOpacity: "1", nameTransform: "none", logoTransform: "none", quoteOpacity: "1" }, "no animation, travel or scale: everything is simply there");
    const total = log.removedAt - log.appearedAt;
    assert.ok(total >= 300 && total < 1_500, `a short static presentation, not 4 seconds (${Math.round(total)}ms)`);
    assert.equal(await natural.page.evaluate(() => document.documentElement.hasAttribute("data-boot-lock")), false, "no lock left");
    await natural.context.close();

    // the static scene is up for only about half a second, so the Enter is sent from inside the page, a moment after the scene appears
    const early = await open(browser, base, "/", { reducedMotion: true, record: true, autoEnter: true });
    await removed(early.page);
    const log2 = await recorded(early.page);
    assert.ok(log2.removedAt - log2.appearedAt < 600, `Enter dismisses at once (${Math.round(log2.removedAt - log2.appearedAt)}ms)`);
    await early.context.close();
  });
});

test("phones 390 and 360 and desktop 1366, both themes: the layer fills the usable viewport, a long name and the quote stay on screen, no horizontal overflow, the gutter is tinted to match, and the destination page is revealed", { timeout: 360_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const long = "Puerto Princesa Marine Protected Areas Dynamic Management and Spatial Information System";
    for (const [width, height, touch] of [[390, 844, true], [360, 740, true], [1366, 768, false]] as const) {
      for (const theme of ["dark", "light"] as const) {
        const { context, page } = await open(browser, base, "/", { width, height, touch, theme, name: long, settingsDelay: 100 });
        await scene(page).waitFor();
        await allAnimationsRunning(page);
        const label = `${width}x${height} ${theme}`;
        await sceneAt(page, 2900);
        await page.waitForFunction(() => document.documentElement.getAttribute("data-boot-lock") === "tint");
        const geometry = await page.evaluate(() => {
          const rect = (selector: string) => { const r = document.querySelector(selector)!.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
          return { layer: rect("[data-startup-scene]"), logo: rect("[data-startup-logo]"), name: rect("[data-startup-name]"), quote: rect("[data-startup-quote]"), cw: document.querySelector("#home")!.getBoundingClientRect().width, vw: innerWidth, vh: innerHeight, overflow: document.documentElement.scrollWidth - innerWidth, bg: getComputedStyle(document.querySelector("[data-startup-scene]")!).backgroundColor };
        });
        assert.deepEqual([geometry.layer.left, geometry.layer.top, geometry.layer.right, geometry.layer.bottom], [0, 0, geometry.cw, geometry.vh], `${label}: the layer covers exactly the page's layout area (the gutter reserved beside it is tinted to match)`);
        assert.ok(geometry.vw - geometry.cw <= 20, `${label}: the reserved gutter is only a scrollbar wide (${geometry.vw - geometry.cw}px)`);
        for (const key of ["logo", "name", "quote"] as const) assert.ok(geometry[key].left >= 8 && geometry[key].right <= geometry.cw - 8 && geometry[key].top >= 0 && geometry[key].bottom <= geometry.vh, `${label}: the ${key} stays on screen`);
        assert.ok(geometry.name.bottom <= geometry.quote.top && geometry.logo.bottom <= geometry.name.top, `${label}: logo, name and quote are stacked in that order`);
        assert.ok(geometry.overflow <= 0, `${label}: no horizontal overflow`);
        assert.equal(geometry.bg, "rgb(7, 21, 33)", `${label}: the same marine canvas in both themes`);
        // the gutter beside the layer is the scene's colour, not a pale strip (checked on real pixels)
        const gutter = geometry.vw - geometry.cw;
        if (gutter > 0) {
          await page.waitForFunction(() => !document.getAnimations().some((animation) => animation instanceof CSSTransition && (animation.effect as KeyframeEffect).target === document.documentElement));
          const png = await page.screenshot();
          const spots: Array<[number, number]> = [[geometry.vw - 2, 40], [geometry.vw - 6, 300], [geometry.vw - gutter + 1, geometry.vh - 20], [geometry.vw - 3, geometry.vh / 2 | 0]];
          for (const [r, g, b] of await pixelsOf(page, png, spots)) assert.ok(Math.abs(r - 7) <= 3 && Math.abs(g - 21) <= 3 && Math.abs(b - 33) <= 3, `${label}: the gutter beside the layer is the scene's marine colour, not a pale strip (rgb ${r}, ${g}, ${b})`);
        }
        await shot(page, `welcome-${width}-${theme}-2900`);
        await resume(page);
        await gone(page);
        assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-theme")), theme, `${label}: the destination theme is revealed`);
        if (theme === "light" && width === 1366) await shot(page, "welcome-after-light-1366");
        await context.close();
      }
    }
  });
});

test("accessibility: a labelled dialog with the system name, nothing behind it reachable, focus held on it, axe finds nothing with everything visible", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["dark", "light"] as const) {
      const { context, page } = await open(browser, base, "/", { theme, settingsDelay: 150 });
      await scene(page).waitFor();
      await allAnimationsRunning(page);
      await page.waitForFunction((name) => document.querySelector("header span.truncate")?.textContent?.trim() === name, NAME); // the (delayed) settings have arrived before the scene is jumped ahead
      await sceneAt(page, 2900);
      assert.equal(await scene(page).getAttribute("role"), "dialog");
      assert.equal(await scene(page).getAttribute("aria-modal"), "true");
      assert.equal(await scene(page).getAttribute("aria-labelledby"), "startup-scene-name");
      assert.equal((await page.locator("#startup-scene-name").textContent())?.trim(), NAME);
      const reachable = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("a[href], button")].filter((element) => !element.closest("[inert]") && !element.closest("[data-startup-scene]")).length);
      assert.equal(reachable, 0, `${theme}: nothing outside the welcome can take focus`);
      // axe directly (the shared scan helper finishes running animations, which would end the scene mid-scan)
      const found = await new AxeBuilder({ page }).include("[data-startup-scene]").analyze();
      assert.deepEqual(found.violations.map((violation) => `${violation.id}: ${violation.help}`), [], `${theme}: axe`);
      await resume(page);
      await gone(page);
      await context.close();
    }
  });
});
