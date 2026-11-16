import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import "../test-utils/publicWelcomeOff.ts";

import { scanAccessibility } from "../test-utils/axe.ts";
import { biggestJump, clamp01, perceivedWindow, worstDeviation } from "../test-utils/playback.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * The animated Light <-> Dark transition (components/ds/ThemeVeil, lib/theme.tsx `requestTheme`): direction of the icon and the labels, when the
 * theme is applied (behind an opaque layer, so the wrong theme is never seen), the total duration, one transition at a time, nothing underneath
 * is remounted or reset, reduced motion, accessibility. PRES_SHOTS=<dir> writes mid-transition and final screenshots for review.
 * Mid-points are read deterministically: the animations of the veil are paused at a chosen time and the computed transform is read in the same task.
 */

const SHOTS = process.env.PRES_SHOTS;

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
  try { await fn({ browser, base: `http://127.0.0.1:${address.port}` }); } finally { await browser.close(); await vite.close(); }
}

const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
const row = (n: number) => ({ id: `x${n}`, timestamp: "2026-11-01T10:00:00Z", user: "a@b.test", role: n % 2 ? "admin" : "staff", action: `Updated MPA record ${n}`, target: `Reef ${n}`, mpaId: null, mpaName: null, details: "Changed the lifecycle status.", status: "success", ipAddress: "10.0.0.1", device: "Desktop", browser: "Chrome", severity: "info", module: "MPA System" });

interface Options { theme: "dark" | "light"; auth?: boolean; width?: number; height?: number; reducedMotion?: boolean }
async function open(browser: Browser, base: string, path: string, options: Options): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1366, height: options.height ?? 800 }, reducedMotion: options.reducedMotion ? "reduce" : "no-preference" });
  if (options.auth) await seedAuthenticatedSession(context, "veil-refresh");
  await context.addInitScript((value) => { try { if (!sessionStorage.getItem("__theme_seeded")) { localStorage.setItem("mpa-theme", value); sessionStorage.setItem("__theme_seeded", "1"); } } catch { /* ignore */ } }, options.theme);
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = list([]);
    if (url.pathname.endsWith("/auth/refresh/")) { if (options.auth) body = { access: "a", refresh: "veil-refresh" }; else { status = 401; body = { detail: "No session." }; } }
    else if (url.pathname.endsWith("/auth/me/")) { if (options.auth) body = { id: "u", email: "a@b.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false }; else { status = 401; body = { detail: "No session." }; } }
    else if (url.pathname.includes("system-settings")) body = {};
    else if (/audit-logs/.test(url.pathname)) body = list(Array.from({ length: 25 }, (_, i) => row(i + 1)));
    else if (url.pathname === "/api/v1/public/mpas/") body = [];
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  return { context, page };
}

const theme = (page: Page) => page.evaluate(() => document.documentElement.getAttribute("data-theme"));
const veilGone = (page: Page) => page.waitForFunction(() => !document.querySelector("[data-theme-veil]"));
const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }); } };

/**
 * Pause every veil animation at each of `times` (ms from the start of the veil, increasing) and read what the eye would see, ALL IN ONE TASK: no
 * animation event, timer or frame can interleave, so a slow machine cannot stretch the sampling past the veil's own 2s (or its 3s safety net).
 */
const sampleMany = (page: Page, times: number[]) => page.evaluate((list) => {
  const veil = document.querySelector<HTMLElement>("[data-theme-veil]")!;
  const angle = (element: Element) => { const m = new DOMMatrixReadOnly(getComputedStyle(element).transform); return Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI * 10) / 10; };
  const shift = (element: Element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
  const out = veil.querySelector("[data-veil-icon=out]")!;
  const inn = veil.querySelector("[data-veil-icon=in]")!;
  const labelOut = veil.querySelector("[data-veil-label=out]")!;
  const labelIn = veil.querySelector("[data-veil-label=in]")!;
  const animations = veil.getAnimations({ subtree: true });
  for (const animation of animations) animation.pause();
  return list.map((time) => {
    for (const animation of animations) animation.currentTime = time;
    return {
      from: veil.dataset.from, to: veil.dataset.to,
      iconOutAngle: angle(out), iconInAngle: angle(inn), iconOutOpacity: Number(getComputedStyle(out).opacity), iconInOpacity: Number(getComputedStyle(inn).opacity),
      labelOutText: labelOut.textContent, labelInText: labelIn.textContent, labelOutShift: shift(labelOut), labelInShift: shift(labelIn), labelOutOpacity: Number(getComputedStyle(labelOut).opacity), labelInOpacity: Number(getComputedStyle(labelIn).opacity),
      veilBg: getComputedStyle(veil).backgroundColor, veilOpacity: Number(getComputedStyle(veil).opacity),
    };
  });
}, times);
type Sample = Awaited<ReturnType<typeof sampleMany>>[number];
/** One frame at one time, paused (for the screenshots a person looks at: PRES_SHOTS only, one pause per picture). */
const sampleAt = async (page: Page, ms: number): Promise<Sample> => (await sampleMany(page, [ms]))[0]!;

/** The two directions are mirror images: the sign of the turn and the side the labels use come from `spin`. */
const DIRECTIONS = [
  { from: "dark", to: "light", fromBg: "rgb(7, 21, 33)", toBg: "rgb(228, 239, 245)", outLabel: "Dark mode", inLabel: "Light mode", spin: 1, word: "CLOCKWISE", out: "RIGHT", inn: "LEFT" },
  { from: "light", to: "dark", fromBg: "rgb(228, 239, 245)", toBg: "rgb(7, 21, 33)", outLabel: "Light mode", inLabel: "Dark mode", spin: -1, word: "COUNTER-CLOCKWISE", out: "LEFT", inn: "RIGHT" },
] as const;

for (const d of DIRECTIONS) {
  test(`${d.from} -> ${d.to}: three phases (0-500 enter, 500-1500 one coordinated transformation, 1500-2000 exit); the icon turns ${d.word}; '${d.outLabel}' leaves ${d.out} and '${d.inLabel}' arrives from the ${d.inn}`, { timeout: 180_000 }, async () => {
    await withServer(async ({ browser, base }) => {
      const { context, page } = await open(browser, base, "/login", { theme: d.from });
      await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
      await page.waitForFunction(() => document.getAnimations().length === 0);
      await page.getByTestId("theme-toggle").click();
      await page.waitForSelector("[data-theme-veil]");
      const label = `${d.from}->${d.to}`;
      // All the frames are read in ONE task (times only increase; rewinding a finished animation is not what a viewer sees).
      const [t0, a250, a499, b750, b1000, b1250, c1500, c1750] = await sampleMany(page, [0, 250, 499, 750, 1000, 1250, 1500, 1750]) as [Sample, Sample, Sample, Sample, Sample, Sample, Sample, Sample];
      if (SHOTS) for (const ms of [250, 750, 1000, 1250, 1500, 1750]) { await sampleAt(page, ms); await shot(page, `veil-${d.from}-to-${d.to}-${String(ms).padStart(4, "0")}`); }
      assert.deepEqual([t0.from, t0.to], [d.from, d.to]);
      assert.equal(t0.veilBg, d.fromBg, `${label}: it starts on the ${d.from} canvas`);
      assert.equal(t0.veilOpacity, 0, `${label}: invisible at 0ms`);
      assert.deepEqual([t0.labelOutText, t0.labelInText], [d.outLabel, d.inLabel]);

      // PHASE A (0-500ms): the layer fades in; the icon and the label stay exactly as they were
      assert.ok(a250.veilOpacity > 0.2 && a250.veilOpacity < 0.95, `${label}: half way in at 250ms (${a250.veilOpacity})`);
      assert.deepEqual([a250.iconOutAngle, a250.iconOutOpacity, a250.iconInOpacity, a250.labelOutShift, a250.labelOutOpacity, a250.labelInOpacity], [0, 1, 0, 0, 1, 0], `${label}: the current icon and label are at rest, the destination ones are invisible, during the entrance`);
      assert.equal(a250.veilBg, d.fromBg, `${label}: still the ${d.from} canvas`);
      assert.ok(a499.veilOpacity > 0.99, `${label}: the layer is opaque before the theme is applied (${a499.veilOpacity})`);
      assert.deepEqual([a499.iconOutAngle, a499.iconInOpacity, a499.labelOutShift, a499.labelInOpacity], [0, 0, 0, 0], `${label}: still at rest at the end of the entrance`);

      // PHASE B (500-1500ms): the icon turns, the labels pass each other, the colour moves: all on the same clock
      assert.ok(d.spin * b750.iconOutAngle > 0 && d.spin * b1000.iconOutAngle > d.spin * b750.iconOutAngle && d.spin * b1250.iconOutAngle > d.spin * b1000.iconOutAngle, `${label}: the outgoing icon turns ${d.word} and keeps turning (${b750.iconOutAngle}, ${b1000.iconOutAngle}, ${b1250.iconOutAngle})`);
      assert.ok(d.spin * b1000.iconOutAngle < 90, `${label}: a quarter turn at most`);
      assert.ok(d.spin * b750.iconInAngle < 0 && d.spin * b1250.iconInAngle > d.spin * b750.iconInAngle, `${label}: the incoming icon arrives turning the same way (${b750.iconInAngle} -> ${b1250.iconInAngle})`);
      assert.ok(b1000.iconOutOpacity < 1 && b1000.iconOutOpacity > 0 && b1000.iconInOpacity > 0 && b1000.iconInOpacity < 1, `${label}: the icons cross-fade, so the replacement is perceptible at the midpoint (${b1000.iconOutOpacity} / ${b1000.iconInOpacity})`);
      assert.ok(d.spin * b1000.labelOutShift > 8, `${label}: '${d.outLabel}' travels ${d.out} (${b1000.labelOutShift})`);
      assert.ok(d.spin * b1000.labelInShift < -8, `${label}: '${d.inLabel}' arrives from the ${d.inn} (${b1000.labelInShift})`);
      assert.ok(d.spin * b1250.labelOutShift > d.spin * b1000.labelOutShift && d.spin * b1250.labelInShift > d.spin * b1000.labelInShift, `${label}: both labels keep moving the same way`);
      assert.notEqual(b1000.veilBg, d.fromBg, `${label}: the colour is on its way`);
      assert.notEqual(b1000.veilBg, d.toBg, `${label}: ...and has not arrived at the midpoint`);

      // the destination is fully settled at 1500ms and stays settled while the layer leaves (PHASE C, 1500-2000ms)
      assert.deepEqual([c1500.iconInAngle, c1500.iconInOpacity, c1500.iconOutOpacity, c1500.labelInShift, c1500.veilOpacity], [0, 1, 0, 0, 1], `${label}: destination icon and label settled at 1500ms, layer still fully opaque`);
      assert.equal(c1500.veilBg, d.toBg, `${label}: on the ${d.to} canvas`);
      assert.deepEqual([c1750.iconInAngle, c1750.iconInOpacity, c1750.labelInShift], [0, 1, 0], `${label}: the destination holds still while the layer fades`);
      assert.ok(c1750.veilOpacity > 0.05 && c1750.veilOpacity < 0.95, `${label}: half way out at 1750ms (${c1750.veilOpacity})`);
      await page.waitForFunction((to) => document.documentElement.getAttribute("data-theme") === to, d.to, { timeout: 5_000 }); // (applied on the veil's animationend, delivered at the next frame)
      assert.equal(await theme(page), d.to, `${label}: the page underneath is already ${d.to}`);
      await page.evaluate(() => { for (const animation of document.querySelector("[data-theme-veil]")!.getAnimations({ subtree: true })) animation.play(); });
      await veilGone(page);
      assert.equal(await theme(page), d.to);
      await shot(page, `veil-${d.from}-to-${d.to}-final`);
      await context.close();
    });
  });
}

test("timing: exactly 2,000ms by the animations themselves (500 + 1000 + 500) and by the clock; the theme is applied only once the layer is opaque, never earlier; persisted", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const from of ["dark", "light"] as const) {
      const { context, page } = await open(browser, base, "/login", { theme: from });
      await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
      await page.waitForFunction(() => document.getAnimations().length === 0);
      await page.evaluate(() => {
        const w = window as unknown as { __veil: { added?: number; removed?: number; opacityAtSwitch?: number; switchedAt?: number; veilCount: number; timings?: Array<{ name: string; target: string; delay: number; duration: number; end: number }> } };
        w.__veil = { veilCount: 0 };
        new MutationObserver((records) => {
          for (const record of records) {
            for (const node of record.addedNodes) if (node instanceof HTMLElement && node.hasAttribute("data-theme-veil")) {
              w.__veil.added = performance.now();
              w.__veil.veilCount = Math.max(w.__veil.veilCount, document.querySelectorAll("[data-theme-veil]").length);
              w.__veil.timings = node.getAnimations({ subtree: true }).map((animation) => {
                const timing = (animation.effect as KeyframeEffect).getComputedTiming();
                const target = (animation.effect as KeyframeEffect).target as HTMLElement;
                return { name: (animation as CSSAnimation).animationName, target: target.dataset.veilIcon ?? target.dataset.veilLabel ?? "layer", delay: Number(timing.delay), duration: Number(timing.duration), end: Number(timing.endTime) };
              });
            }
            for (const node of record.removedNodes) if (node instanceof HTMLElement && node.hasAttribute("data-theme-veil")) w.__veil.removed = performance.now();
          }
        }).observe(document.body, { childList: true, subtree: true });
        new MutationObserver(() => {
          const veil = document.querySelector("[data-theme-veil]");
          w.__veil.switchedAt = performance.now();
          w.__veil.opacityAtSwitch = veil ? Number(getComputedStyle(veil).opacity) : -1;
        }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      });
      await page.getByTestId("theme-toggle").click();
      await veilGone(page);
      const log = await page.evaluate(() => (window as unknown as { __veil: { added: number; removed: number; opacityAtSwitch: number; switchedAt: number; veilCount: number; timings: Array<{ name: string; target: string; delay: number; duration: number; end: number }> } }).__veil);
      const by = (name: string, target?: string) => log.timings.find((entry) => entry.name === name && (target === undefined || entry.target === target))!;
      assert.deepEqual([by("theme-veil-in").delay, by("theme-veil-in").duration], [0, 500], `${from}: phase A is 0-500ms`);
      for (const [name, target] of [["theme-veil-tone", "layer"], ["theme-veil-icon-out", "out"], ["theme-veil-icon-in", "in"], ["theme-veil-label-out", "out"], ["theme-veil-label-in", "in"]] as const) {
        const entry = by(name, target);
        assert.deepEqual([entry.delay, entry.duration, entry.end], [500, 1000, 1500], `${from}: ${name} is phase B exactly (500-1500ms)`);
      }
      assert.deepEqual([by("theme-veil-out").delay, by("theme-veil-out").duration, by("theme-veil-out").end], [1500, 500, 2000], `${from}: phase C is 1500-2000ms and ends the whole sequence at 2,000ms`);
      const total = log.removed - log.added;
      assert.ok(total >= 1_990 && total <= 2_250, `${from}: removed at about 2,000ms by the clock too (measured ${Math.round(total)}ms)`);
      assert.ok(log.opacityAtSwitch >= 0.99, `${from}: the theme is applied only once the layer is opaque (opacity ${log.opacityAtSwitch})`);
      assert.ok(log.switchedAt - log.added >= 480 && log.switchedAt - log.added < 700, `${from}: ...at the end of the entrance, not before (${Math.round(log.switchedAt - log.added)}ms)`);
      assert.equal(log.veilCount, 1, "one layer");
      assert.equal(await theme(page), from === "dark" ? "light" : "dark");
      assert.equal(await page.evaluate(() => localStorage.getItem("mpa-theme")), from === "dark" ? "light" : "dark", "persisted");
      await context.close();
    }
  });
});

/* ---------------------------------------------------------------------------------------------------------------------------------------
 * REAL PLAYBACK. Everything above pauses the animations at chosen times. These tests let the veil RUN and sample every frame from inside the page, so
 * they can see what a paused sample cannot: a state that exists for one painted frame (the old zero-duration guard flashed the veil's end state for
 * one frame at ~510ms), a value that changes before its phase, and how much of each fade a viewer can actually perceive.
 * ------------------------------------------------------------------------------------------------------------------------------------- */
interface VeilRow { t: number; v: number; io: number; ii: number; ioa: number; iia: number; lo: number; li: number; lox: number; lix: number; lum: number; guard: boolean }

/** Start recording the running veil, one row per animation frame (the recorder keeps running; rows only exist while a veil is mounted). */
const startVeilRecorder = (page: Page) => page.evaluate(() => {
  const rows: VeilRow[] = [];
  (window as unknown as { __veilRows: VeilRow[] }).__veilRows = rows;
  const opacity = (element: Element | null) => (element ? Number(getComputedStyle(element).opacity) : Number.NaN);
  const angle = (element: Element | null) => { if (!element) return Number.NaN; const m = new DOMMatrixReadOnly(getComputedStyle(element).transform); return (Math.atan2(m.b, m.a) * 180) / Math.PI; };
  const shift = (element: Element | null) => (element ? new DOMMatrixReadOnly(getComputedStyle(element).transform).m41 : Number.NaN);
  const luminance = (element: Element) => { const [r = 0, g = 0, b = 0] = (getComputedStyle(element).backgroundColor.match(/[\d.]+/g) ?? []).map(Number); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const loop = (timestamp: number) => {
    const veil = document.querySelector("[data-theme-veil]");
    if (veil) {
      const io = veil.querySelector("[data-veil-icon=out]");
      const ii = veil.querySelector("[data-veil-icon=in]");
      const lo = veil.querySelector("[data-veil-label=out]");
      const li = veil.querySelector("[data-veil-label=in]");
      rows.push({
        t: timestamp, v: opacity(veil), io: opacity(io), ii: opacity(ii), ioa: angle(io), iia: angle(ii), lo: opacity(lo), li: opacity(li), lox: shift(lo), lix: shift(li), lum: luminance(veil),
        guard: [...document.querySelectorAll("head style")].some((style) => (style.textContent ?? "").includes("animation-duration:0s")),
      });
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
});
const readVeilRows = async (page: Page): Promise<VeilRow[]> => {
  const rows = await page.evaluate(() => (window as unknown as { __veilRows: VeilRow[] }).__veilRows);
  const t0 = rows[0]!.t;
  return rows.map((row) => ({ ...row, t: row.t - t0 }));
};
const lumOf = (rgb: string) => { const [r = 0, g = 0, b = 0] = (rgb.match(/\d+/g) ?? []).map(Number); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

for (const d of DIRECTIONS) {
  test(`REAL PLAYBACK ${d.from} -> ${d.to}: every frame of the running veil follows the linear 500/1000/500 timeline (no premature change, no one-frame jump to an end state), and each fade is perceptible for most of its time`, { timeout: 180_000 }, async () => {
    await withServer(async ({ browser, base }) => {
      const { context, page } = await open(browser, base, "/login", { theme: d.from });
      await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
      await page.waitForFunction(() => document.getAnimations().length === 0);
      await startVeilRecorder(page);
      await page.getByTestId("theme-toggle").click();
      await page.waitForSelector("[data-theme-veil]");
      await veilGone(page);
      const rows = await readVeilRows(page);
      const label = `${d.from}->${d.to}`;
      assert.ok(rows.length > 40, `${label}: enough frames were recorded (${rows.length})`);
      assert.ok(rows.at(-1)!.t >= 1_850 && rows.at(-1)!.t <= 2_150, `${label}: the veil was on screen for the whole 2,000ms and no longer (last frame ${Math.round(rows.at(-1)!.t)}ms)`);

      // the global zero-duration guard must never be present while the veil is up (it flashed the veil's end state for one painted frame)
      assert.equal(rows.filter((row) => row.guard).length, 0, `${label}: no zero-duration guard style while the veil plays`);

      // every value stays on its LINEAR expected timeline (+- tolerance for one or two frames of start jitter): this is what catches a change before its phase
      const phase = (t: number) => clamp01((t - 500) / 1000);
      const veilExpected = (t: number) => (t < 1_500 ? clamp01(t / 500) : 1 - clamp01((t - 1_500) / 500));
      const fromLum = lumOf(d.fromBg);
      const toLum = lumOf(d.toBg);
      const envelopes: Array<[string, { deviation: number; at: number }, number]> = [
        ["veil opacity", worstDeviation(rows, (r) => r.v, veilExpected), 0.2],
        ["incoming icon opacity", worstDeviation(rows, (r) => r.ii, phase), 0.2],
        ["outgoing icon opacity", worstDeviation(rows, (r) => r.io, (t) => 1 - phase(t)), 0.2],
        ["incoming label opacity", worstDeviation(rows, (r) => r.li, phase), 0.2],
        ["outgoing label opacity", worstDeviation(rows, (r) => r.lo, (t) => 1 - phase(t)), 0.2],
        ["outgoing icon angle", worstDeviation(rows, (r) => r.ioa, (t) => d.spin * 90 * phase(t)), 20],
        ["incoming icon angle", worstDeviation(rows, (r) => r.iia, (t) => -d.spin * 90 * (1 - phase(t))), 20],
        ["outgoing label offset", worstDeviation(rows, (r) => r.lox, (t) => d.spin * 48 * phase(t)), 10],
        ["incoming label offset", worstDeviation(rows, (r) => r.lix, (t) => -d.spin * 48 * (1 - phase(t))), 10],
        ["background colour", worstDeviation(rows, (r) => r.lum, (t) => fromLum + (toLum - fromLum) * phase(t)), 50],
      ];
      for (const [name, { deviation, at }, tolerance] of envelopes) assert.ok(deviation <= tolerance, `${label}: ${name} strays ${deviation.toFixed(2)} from the linear timeline at ${Math.round(at)}ms (allowed ${tolerance})`);

      // no frame-to-frame discontinuity (a frame is ~16ms: a smooth change is tiny; the guard flash was a jump of the full range in one frame)
      const jumps: Array<[string, { jump: number; at: number }, number]> = [
        ["veil opacity", biggestJump(rows, (r) => r.v), 0.35], ["icon-in opacity", biggestJump(rows, (r) => r.ii), 0.35], ["icon-out opacity", biggestJump(rows, (r) => r.io), 0.35],
        ["label-in opacity", biggestJump(rows, (r) => r.li), 0.35], ["icon-out angle", biggestJump(rows, (r) => r.ioa), 25], ["icon-in angle", biggestJump(rows, (r) => r.iia), 25],
        ["label-out offset", biggestJump(rows, (r) => r.lox), 14], ["label-in offset", biggestJump(rows, (r) => r.lix), 14], ["background colour", biggestJump(rows, (r) => r.lum), 60],
      ];
      for (const [name, { jump, at }, bound] of jumps) assert.ok(jump <= bound, `${label}: ${name} jumps ${jump.toFixed(2)} in one frame at ${Math.round(at)}ms (allowed ${bound})`);

      // the monotonic arc: once it leaves its resting value a value never returns to it
      const settled = rows.filter((r) => r.t > 560);
      assert.ok(settled.every((r, i, list) => i === 0 || r.ii >= list[i - 1]!.ii - 0.002), `${label}: the incoming icon only ever becomes more visible after 560ms`);
      assert.ok(settled.every((r, i, list) => i === 0 || r.io <= list[i - 1]!.io + 0.002), `${label}: the outgoing icon only ever fades`);
      assert.ok(rows.filter((r) => r.t > 520 && r.t < 1_480).every((r) => r.v >= 0.97), `${label}: the layer stays opaque (never lets the page show through) from 520ms to 1480ms`);

      // perceived duration: the visible part (10% -> 90%) of each fade is most of its configured time (an ease curve gave ~45%)
      const window = (name: string, value: number, atLeast: number) => assert.ok(value >= atLeast, `${label}: ${name} is perceptible for ${Math.round(value)}ms (needs at least ${atLeast}ms)`);
      window("the layer's fade-in (500ms)", perceivedWindow(rows, (r) => r.v, "up"), 350);
      window("the layer's fade-out (500ms)", perceivedWindow(rows.filter((r) => r.t > 1_400), (r) => r.v, "down"), 350);
      window("the moon/sun crossfade (1,000ms)", perceivedWindow(rows, (r) => r.ii, "up"), 700);
      window("the incoming label (1,000ms)", perceivedWindow(rows, (r) => r.li, "up"), 700);
      await context.close();
    });
  });
}

test("REAL PLAYBACK, painted frames (smoke check): a screencast of what is actually composited shows no flash while the theme is applied (the old guard produced a one-frame jump of ~211 in brightness; normal change is under ~12). Headless delivers only ~20-30 painted frames in the window, so this can miss a one-frame flash: the frame-by-frame recorder and the guard check above are the deterministic detectors; headed runs capture ~60 frames/s", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const from of ["dark", "light"] as const) {
      const { context, page } = await open(browser, base, "/login", { theme: from });
      await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
      await page.waitForFunction(() => document.getAnimations().length === 0);
      const cdp = await context.newCDPSession(page);
      const frames: Array<{ ts: number; data: string }> = [];
      cdp.on("Page.screencastFrame", (event) => { frames.push({ ts: event.metadata.timestamp! * 1000, data: event.data }); void cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => undefined); });
      await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, everyNthFrame: 1 });
      const clickEpoch = await page.evaluate(() => performance.timeOrigin + performance.now());
      await page.getByTestId("theme-toggle").click();
      await veilGone(page);
      await page.waitForTimeout(150);
      await cdp.send("Page.stopScreencast");
      const scratch = await context.newPage();
      const stats = await scratch.evaluate(async (list) => {
        const out: Array<{ ts: number; diff: number }> = [];
        let previous: number[] | null = null;
        for (const frame of list) {
          const bytes = Uint8Array.from(atob(frame.data), (char) => char.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
          const canvas = document.createElement("canvas");
          canvas.width = 32; canvas.height = 32;
          const context2d = canvas.getContext("2d")!;
          context2d.drawImage(bitmap, bitmap.width * 0.4, bitmap.height * 0.3, bitmap.width * 0.2, bitmap.height * 0.4, 0, 0, 32, 32);
          const data = context2d.getImageData(0, 0, 32, 32).data;
          const luminance: number[] = [];
          for (let i = 0; i < data.length; i += 4) luminance.push(0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!);
          let difference = 0;
          if (previous) for (let i = 0; i < luminance.length; i += 1) difference += Math.abs(luminance[i]! - previous[i]!);
          out.push({ ts: frame.ts, diff: previous ? difference / luminance.length : 0 });
          previous = luminance;
        }
        return out;
      }, frames);
      const during = stats.map((entry) => ({ t: Math.round(entry.ts - clickEpoch), diff: entry.diff })).filter((entry) => entry.t > 0 && entry.t < 2_300);
      assert.ok(during.length >= 12, `${from}: enough painted frames were captured (${during.length})`);
      const worst = during.reduce((best, entry) => (entry.diff > best.diff ? entry : best), during[0]!);
      assert.ok(worst.diff < 45, `${from}: no painted frame differs wildly from its neighbour (largest ${worst.diff.toFixed(1)} at ${worst.t}ms; a flash is ~200)`);
      await context.close();
    }
  });
});

test("rapid toggles: presses during a transition are ignored (never queued or stacked): one layer, the first requested destination, then the control works again", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await open(browser, base, "/login", { theme: "dark" });
    await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const toggle = page.getByTestId("theme-toggle");
    await toggle.focus();
    const peak = await page.evaluate(async () => {
      const button = document.querySelector<HTMLButtonElement>("[data-testid=theme-toggle]")!;
      let most = 0;
      const sample = () => { most = Math.max(most, document.querySelectorAll("[data-theme-veil]").length); };
      (window as unknown as { __firstPress: number }).__firstPress = performance.now();
      for (let i = 0; i < 6; i += 1) { button.click(); sample(); await new Promise((done) => setTimeout(done, 40)); sample(); }
      return most;
    });
    // ...including a press late in the 2s sequence (1.3s in): still ignored, not queued
    const late = await page.evaluate(async () => {
      const button = document.querySelector<HTMLButtonElement>("[data-testid=theme-toggle]")!;
      // timed from the page's own clock (not from this test's round trips): 1.3s after the FIRST press, well inside the 2s sequence
      const first = (window as unknown as { __firstPress: number }).__firstPress;
      while (performance.now() - first < 1_300) await new Promise((done) => setTimeout(done, 20));
      const elapsed = performance.now() - first;
      button.click();
      return { count: document.querySelectorAll("[data-theme-veil]").length, elapsed };
    });
    assert.ok(late.elapsed < 1_900, `the late press really was late inside the sequence, not after it (${Math.round(late.elapsed)}ms)`);
    assert.equal(late.count, 1, "the veil was still up that late, and one more press changed nothing");
    await veilGone(page);
    assert.equal(peak, 1, "never more than one layer");
    assert.equal(await theme(page), "light", "resolves to the FIRST requested destination (the later presses were ignored)");
    assert.equal(await page.evaluate(() => localStorage.getItem("mpa-theme")), "light");
    assert.equal(await page.locator("[data-theme-veil]").count(), 0);
    // keyboard presses on the focused control behave the same, and the control is usable again afterwards
    for (let i = 0; i < 4; i += 1) await page.keyboard.press("Enter");
    await veilGone(page);
    assert.equal(await theme(page), "dark");
    await toggle.click();
    await veilGone(page);
    assert.equal(await theme(page), "light");
    await context.close();
  });
});

test("nothing underneath is reset: form text, route, page instance, focus and a11y name/state; an open modal survives a cross-tab theme change; no remount", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await open(browser, base, "/login", { theme: "dark" });
    await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await page.getByLabel("Email Address").fill("keep.me@example.test");
    await page.evaluate(() => { (window as unknown as { __instance: number }).__instance = 9; });
    await page.locator("[data-route-content]").evaluate((element) => element.setAttribute("data-marker", "same-surface"));
    const toggle = page.getByTestId("theme-toggle");
    assert.equal(await toggle.getAttribute("aria-label"), "Switch to light theme");
    await toggle.click();
    // while the layer is up: decorative only
    const veil = page.locator("[data-theme-veil]");
    await veil.waitFor();
    assert.equal(await veil.getAttribute("aria-hidden"), "true", "decorative");
    assert.equal(await veil.getAttribute("role"), null);
    assert.equal(await veil.locator("a, button, input, [tabindex]").count(), 0, "nothing focusable inside");
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid), "theme-toggle", "focus is not taken while the layer is up");
    await veilGone(page);
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid), "theme-toggle", "focus is still on the control afterwards");
    assert.equal(await toggle.getAttribute("aria-label"), "Switch to dark theme");
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    assert.equal(await page.getByLabel("Email Address").inputValue(), "keep.me@example.test", "the form is not reset");
    assert.equal(await page.evaluate(() => (window as unknown as { __instance: number }).__instance), 9, "no reload");
    assert.equal(await page.locator("[data-route-content]").getAttribute("data-marker"), "same-surface", "no remount");
    assert.equal(new URL(page.url()).pathname, "/login");
    // (the toggle's own hover colour may fade in once the layer releases the pointer: that is the control, not the theme)
    assert.equal(await page.evaluate(() => document.getAnimations().filter((animation) => !(animation.effect as KeyframeEffect).target?.closest("[data-testid=theme-toggle]")).length), 0, "no route motion or leftover animation");

    // an open modal stays open with its focus when the theme changes (cross-tab change: the toggle itself is inert behind a modal)
    await page.getByRole("button", { name: /Terms/ }).first().click();
    const dialog = page.getByRole("dialog", { name: "Terms and Conditions" });
    await dialog.waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const focusBefore = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("aria-label"));
    await page.evaluate(() => { localStorage.setItem("mpa-theme", "dark"); window.dispatchEvent(new StorageEvent("storage", { key: "mpa-theme", newValue: "dark", storageArea: localStorage })); });
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "dark");
    assert.equal(await dialog.isVisible(), true);
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("aria-label")), focusBefore);
    await context.close();
  });
});

test("authenticated app: route, scroll position, pagination state and the Welcome are untouched by the transition; the public welcome does not appear", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const from of ["dark", "light"] as const) {
      const { context, page } = await open(browser, base, "/dashboard/audit-logs", { theme: from, auth: true, height: 500 });
      await page.getByText("Updated MPA record 1", { exact: true }).first().waitFor();
      await page.waitForFunction(() => document.getAnimations().length === 0);
      await page.locator("#app-main").evaluate((element) => { element.scrollTop = 240; });
      const before = await page.evaluate(() => ({ path: location.pathname, scroll: document.querySelector("#app-main")!.scrollTop, surfaces: document.querySelectorAll("[data-route-content]").length, rows: document.querySelectorAll("tbody tr").length, welcome: document.querySelectorAll("[data-welcome], [data-public-welcome]").length, status: document.querySelector("[aria-live=polite]")?.textContent ?? "" }));
      assert.ok(before.scroll > 100, "the page is scrolled");
      await page.getByTestId("theme-toggle").click();
      await veilGone(page);
      const after = await page.evaluate(() => ({ path: location.pathname, scroll: document.querySelector("#app-main")!.scrollTop, surfaces: document.querySelectorAll("[data-route-content]").length, rows: document.querySelectorAll("tbody tr").length, welcome: document.querySelectorAll("[data-welcome], [data-public-welcome]").length, status: document.querySelector("[aria-live=polite]")?.textContent ?? "" }));
      assert.deepEqual(after, before, `${from}: route, scroll, rows, welcome and status are exactly as they were`);
      assert.equal(await theme(page), from === "dark" ? "light" : "dark");
      await context.close();
    }
  });
});

test("reduced motion: no layer at all, the theme changes immediately (measured inside the page), nothing animates", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { context, page } = await open(browser, base, "/login", { theme: "dark", reducedMotion: true });
    await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
    await page.evaluate(() => {
      const w = window as unknown as { __rm: { veils: number; clickAt?: number; switchedAt?: number } };
      w.__rm = { veils: 0 };
      document.querySelector("[data-testid=theme-toggle]")!.addEventListener("click", () => { w.__rm.clickAt = performance.now(); }, true);
      new MutationObserver((records) => { for (const record of records) for (const node of record.addedNodes) if (node instanceof HTMLElement && node.hasAttribute("data-theme-veil")) w.__rm.veils += 1; }).observe(document.body, { childList: true, subtree: true });
      new MutationObserver(() => { w.__rm.switchedAt ??= performance.now(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    });
    await page.getByTestId("theme-toggle").click();
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "light");
    await page.waitForTimeout(100);
    const rm = await page.evaluate(() => (window as unknown as { __rm: { veils: number; clickAt: number; switchedAt: number } }).__rm);
    assert.equal(rm.veils, 0, "no layer is ever created");
    assert.ok(rm.switchedAt - rm.clickAt < 100, `the theme switches in the same task as the press, not after an animation (${Math.round(rm.switchedAt - rm.clickAt)}ms)`);
    assert.equal(await page.evaluate(() => document.getAnimations().filter((animation) => !(animation.effect as KeyframeEffect).target?.closest("[data-testid=theme-toggle]")).length), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("mpa-theme")), "light");
    await context.close();
  });
});

test("accessibility: axe is clean while the layer is up (it is hidden from assistive technology) and after it, in both directions", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const from of ["dark", "light"] as const) {
      const { context, page } = await open(browser, base, "/login", { theme: from });
      await page.getByRole("heading", { name: "Management Login", level: 1 }).waitFor();
      await page.waitForFunction(() => document.getAnimations().length === 0);
      await page.getByTestId("theme-toggle").click();
      await page.waitForSelector("[data-theme-veil]");
      assert.deepEqual((await scanAccessibility(page)).map((f) => `${f.id}: ${f.help}`).filter((f) => !f.startsWith("color-contrast")), [], `${from}: axe while the layer is up`);
      await veilGone(page);
      await page.waitForFunction(() => document.getAnimations().length === 0);
      assert.deepEqual((await scanAccessibility(page)).map((f) => `${f.id}: ${f.help}`), [], `${from}: axe afterwards`);
      await context.close();
    }
  });
});
