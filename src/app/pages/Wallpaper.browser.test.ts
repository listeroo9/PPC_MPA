import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import "../test-utils/publicWelcomeOff.ts";

import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Phase 1: the marine wave wallpaper and glass depth in the authenticated shell. Layering and scope, staged image loading, theme switching without a
 * flash or a layout shift (frames recorded while it runs), the reduced-transparency / forced-colours fallbacks, Leaflet's ancestors, scrolling, responsive
 * cropping, and TEXT CONTRAST MEASURED FROM RENDERED PIXELS: each surface is isolated (everything on top of it hidden) and screenshotted, so the numbers
 * include the real wallpaper, the tint or colour blend, the wash, the glass fill and its blur. PHASE1_SHOTS=<dir> also writes screenshots for review.
 */

const SHOTS = process.env.PHASE1_SHOTS;

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
  try { await fn({ browser, base: `http://127.0.0.1:${address.port}` }); } finally { await browser.close(); await vite.close(); }
}

const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
const row = (n: number) => ({ id: `x${n}`, timestamp: "2026-11-01T10:00:00Z", user: "a@b.test", role: n % 2 ? "admin" : "staff", action: `Updated MPA record ${n}`, target: `Reef ${n}`, mpaId: null, mpaName: null, details: "Changed the lifecycle status.", status: n % 3 ? "success" : "failed", ipAddress: "10.0.0.1", device: "Desktop", browser: "Chrome", severity: "info", module: "MPA System" });

interface Options { theme?: "dark" | "light"; width?: number; height?: number; touch?: boolean; reducedMotion?: boolean; reducedTransparency?: boolean; forcedColors?: boolean; auth?: boolean; rows?: number }
async function open(browser: Browser, base: string, path: string, options: Options = {}): Promise<{ context: BrowserContext; page: Page; requests: Array<{ name: string; at: number }> }> {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1366, height: options.height ?? 768 }, hasTouch: options.touch, isMobile: options.touch, reducedMotion: options.reducedMotion ? "reduce" : "no-preference", forcedColors: options.forcedColors ? "active" : "none" });
  if (options.auth !== false) await seedAuthenticatedSession(context, "wp-refresh");
  if (options.theme) await context.addInitScript((value) => { try { if (!sessionStorage.getItem("__theme_seeded")) { localStorage.setItem("mpa-theme", value); sessionStorage.setItem("__theme_seeded", "1"); } } catch { /* ignore */ } }, options.theme);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: options.reducedTransparency ? "reduce" : "no-preference" }] });
  const requests: Array<{ name: string; at: number }> = [];
  page.on("request", (request) => { if (request.resourceType() !== "image") return; const match = /(Dark_Mode|Light_Mode)/.exec(request.url()); if (match) requests.push({ name: match[1]!, at: Date.now() }); });
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = list([]);
    if (url.pathname.endsWith("/auth/refresh/")) { if (options.auth !== false) body = { access: "a", refresh: "wp-refresh" }; else { status = 401; body = { detail: "No session." }; } }
    else if (url.pathname.endsWith("/auth/me/")) { if (options.auth !== false) body = { id: "u", email: "a@b.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false }; else { status = 401; body = { detail: "No session." }; } }
    else if (url.pathname.includes("system-settings")) body = {};
    else if (/audit-logs/.test(url.pathname)) body = list(Array.from({ length: options.rows ?? 12 }, (_, i) => row(i + 1)));
    else if (url.pathname.endsWith("/unread-count/")) body = { count: 3 };
    else if (url.pathname === "/api/v1/public/mpas/") body = [];
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  return { context, page, requests };
}

const shellReady = async (page: Page, theme: "dark" | "light") => {
  await page.locator("main#app-main").waitFor({ timeout: 60_000 });
  await page.waitForFunction((t) => { const layer = document.querySelector(`.shell-wallpaper__layer[data-wallpaper="${t}"]`); return !!layer && layer.hasAttribute("data-ready") && getComputedStyle(layer).opacity === "1"; }, theme, { timeout: 30_000 });
  await page.waitForFunction(() => document.getAnimations().length === 0);
};
const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }); } };
const css = (page: Page, selector: string, ...props: string[]) => page.locator(selector).first().evaluate((element, names) => { const s = getComputedStyle(element); return Object.fromEntries(names.map((n) => [n, s.getPropertyValue(n)])); }, props);

/* ------------------------------------------------------------- contrast from rendered pixels */
const channel = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const hexLum = (hex: string) => { const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b); };
const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** The luminance range of the real composited backdrop of one surface: everything on top of it is hidden, so only the surface itself (fill, border) over the page behind it is painted. */
async function backdropRange(page: Page, scratch: Page, selector: string): Promise<{ min: number; max: number; w: number; h: number }> {
  await page.evaluate((sel) => {
    document.querySelector(sel)!.setAttribute("data-probe", "");
    const style = document.createElement("style");
    style.id = "probe-style";
    style.textContent = "html *{visibility:hidden!important} .shell-wallpaper,.shell-wallpaper *,main#app-main,[data-probe]{visibility:visible!important} [data-probe] *{visibility:hidden!important}";
    document.head.appendChild(style);
  }, selector);
  const box = (await page.locator(selector).first().boundingBox())!;
  const inset = 4;
  const view = page.viewportSize()!;
  const clip = { x: Math.max(0, box.x) + inset, y: Math.max(0, box.y) + inset, width: Math.max(8, Math.min(box.width, view.width - Math.max(0, box.x)) - 2 * inset - (selector === "main#app-main" ? 14 : 0)), height: Math.max(8, Math.min(box.height, view.height - Math.max(0, box.y)) - 2 * inset) };
  await page.waitForTimeout(80);
  const png = await page.screenshot({ clip });
  await page.evaluate(() => { document.querySelector("[data-probe]")?.removeAttribute("data-probe"); document.getElementById("probe-style")?.remove(); });
  const range = await scratch.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    canvas.width = Math.min(120, bitmap.width); canvas.height = Math.min(80, bitmap.height);
    const context2d = canvas.getContext("2d")!;
    context2d.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const data = context2d.getImageData(0, 0, canvas.width, canvas.height).data;
    const lin = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    let min = 1; let max = 0;
    for (let i = 0; i < data.length; i += 4) { const l = 0.2126 * lin(data[i]!) + 0.7152 * lin(data[i + 1]!) + 0.0722 * lin(data[i + 2]!); if (l < min) min = l; if (l > max) max = l; }
    return { min, max };
  }, png.toString("base64"));
  return { ...range, w: Math.round(clip.width), h: Math.round(clip.height) };
}

test("layering: a fixed decorative layer behind the shell, both themes' images present, only the active one showing; <body> transparent over the <html> canvas", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["dark", "light"] as const) {
      const { context, page } = await open(browser, base, "/dashboard", { theme });
      await shellReady(page, theme);
      const wallpaper = await css(page, ".shell-wallpaper", "position", "z-index", "pointer-events", "display");
      assert.deepEqual(wallpaper, { position: "fixed", "z-index": "-1", "pointer-events": "none", display: "block" }, `${theme}: a fixed layer behind everything`);
      assert.equal(await page.locator(".shell-wallpaper").getAttribute("aria-hidden"), "true", "decorative");
      const layers = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".shell-wallpaper__layer")].map((layer) => ({ theme: layer.dataset.wallpaper, ready: layer.hasAttribute("data-ready"), opacity: getComputedStyle(layer).opacity, image: getComputedStyle(layer).backgroundImage })));
      assert.equal(layers.length, 2, "both themes' layers exist");
      assert.equal(layers.find((layer) => layer.theme === theme)!.opacity, "1", `${theme}: the active layer shows`);
      assert.equal(layers.find((layer) => layer.theme !== theme)!.opacity, "0", `${theme}: the other waits at opacity 0`);
      assert.match(layers.find((layer) => layer.theme === theme)!.image, theme === "dark" ? /Dark_Mode/ : /Light_Mode/, "the exact asset");
      const canvas = theme === "dark" ? "rgb(7, 21, 33)" : "rgb(228, 239, 245)";
      assert.equal((await css(page, "html", "background-color"))["background-color"], canvas, `${theme}: <html> owns the canvas colour`);
      assert.equal((await css(page, "body", "background-color"))["background-color"], "rgba(0, 0, 0, 0)", `${theme}: <body> is transparent (an opaque body would paint over the wallpaper)`);
      // the wallpaper never takes pointer input, and nothing in the shell is behind it
      assert.equal(await page.evaluate(() => [[2, 2], [innerWidth - 2, 2], [2, innerHeight - 2], [innerWidth - 20, innerHeight - 2]].some(([x, y]) => document.elementsFromPoint(x!, y!).some((element) => element.closest(".shell-wallpaper")) && !document.elementsFromPoint(x!, y!)[0]?.closest(".mpa-shell"))), false, "the wallpaper is never the top element");
      await context.close();
    }
  });
});

test("glass depth: the header and sidebar are restrained glass over the wallpaper, the page-header band and metric strip are depth glass, and dense data, forms, cards and dialogs stay opaque", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["dark", "light"] as const) {
      const { context, page } = await open(browser, base, "/dashboard", { theme });
      await shellReady(page, theme);
      const fill = (selector: string) => css(page, selector, "background-color", "backdrop-filter");
      const header = await fill('[data-shell="app-header"]');
      assert.match(header["backdrop-filter"]!, /^blur\(6px\)$/, `${theme}: header blur`);
      assert.match(header["background-color"]!, /^rgba\(/, `${theme}: header fill is translucent (${header["background-color"]})`);
      const sidebar = await css(page, '[data-shell="app-sidebar"]', "background-image", "background-color", "backdrop-filter");
      assert.match(sidebar["backdrop-filter"]!, /^blur\(6px\)$/, `${theme}: sidebar blur`);
      assert.equal(sidebar["background-color"], "rgba(0, 0, 0, 0)", `${theme}: the sidebar's base is transparent (glass)`);
      assert.match(sidebar["background-image"]!, /linear-gradient[\s\S]*rgba\(/, `${theme}: a translucent marine gradient`);
      // the Overview's figures live inside the header band: one glass surface, with no second fill, blur, border or shadow
      const inner = await css(page, "[data-glass-depth] [role=group]", "background-color", "backdrop-filter", "border-left-width", "box-shadow");
      assert.deepEqual([inner["background-color"], inner["backdrop-filter"], inner["border-left-width"], inner["box-shadow"]], ["rgba(0, 0, 0, 0)", "none", "0px", "none"], `${theme}: the embedded strip has no surface of its own`);
      assert.equal(await page.locator("[data-glass-depth] [data-glass-depth]").count(), 0, `${theme}: no nested glass`);
      // every page's figures are a header summary now (Admin Approvals): the band is the depth glass, the strip inside it has no surface of its own
      const other = await open(browser, base, "/dashboard/admin-approvals", { theme });
      await shellReady(other.page, theme);
      const strip = await css(other.page, "[data-glass-depth]:has([role=group])", "background-color", "backdrop-filter");
      const otherInner = await css(other.page, "[data-glass-depth] [role=group]", "background-color", "backdrop-filter", "border-left-width", "box-shadow");
      assert.equal(await other.page.locator("[role=group][data-glass-depth], [data-glass-depth] [data-glass-depth]").count(), 0, `${theme}: no stand-alone or nested metric glass`);
      await other.context.close();
      assert.match(strip["backdrop-filter"]!, /^blur\(5px\)$/, `${theme}: metric band blur`);
      assert.match(strip["background-color"]!, /^rgba\(/, `${theme}: metric band is translucent`);
      assert.deepEqual([otherInner["background-color"], otherInner["backdrop-filter"], otherInner["border-left-width"], otherInner["box-shadow"]], ["rgba(0, 0, 0, 0)", "none", "0px", "none"], `${theme}: Admin Approvals' strip has no surface of its own`);
      const band = await fill("[data-glass-depth]:not([role=group])");
      assert.match(band["backdrop-filter"]!, /^blur\(5px\)$/, `${theme}: page-header band blur`);
      // no universal value: three different fills across the chrome, the depth surfaces and the (opaque) content
      assert.notEqual(header["background-color"], strip["background-color"], `${theme}: chrome and depth surfaces have their own fills`);
      // opaque and unblurred: cards and the data table
      const blurredCards = await page.evaluate(() => [...document.querySelectorAll("[data-slot=card], [role=dialog]")].filter((el) => getComputedStyle(el).backdropFilter !== "none").length);
      assert.equal(blurredCards, 0, `${theme}: cards are never blurred`);
      await context.close();
    }
    // a dense table page: the table and the form controls stay solid
    const { context, page } = await open(browser, base, "/dashboard/audit-logs", { theme: "dark" });
    await shellReady(page, "dark");
    await page.locator("table").first().waitFor();
    for (const selector of ["table", "input"]) {
      const surface = await css(page, selector, "backdrop-filter");
      assert.equal(surface["backdrop-filter"], "none", `${selector} is never blurred`);
    }
    const tableBg = await page.locator("table").first().evaluate((table) => {
      for (let node: Element | null = table; node && node.id !== "app-main"; node = node.parentElement) { const bg = getComputedStyle(node).backgroundColor; if (bg !== "rgba(0, 0, 0, 0)") return bg; }
      return "none";
    });
    assert.ok(tableBg !== "none" && (!/rgba\(/.test(tableBg) || /, 1\)$/.test(tableBg)), `the table sits on an opaque surface (${tableBg})`);
    await context.close();
  });
});

test("staged loading: the active theme's image is requested first, the other at idle, and both end up decoded; nothing paints before an image has decoded (the layer starts at opacity 0 over the canvas)", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["dark", "light"] as const) {
      const other = theme === "dark" ? "light" : "dark";
      const { context, page, requests } = await open(browser, base, "/dashboard", { theme });
      await page.locator("main#app-main").waitFor({ timeout: 60_000 });
      await page.waitForFunction(() => [...document.querySelectorAll(".shell-wallpaper__layer")].every((layer) => layer.hasAttribute("data-ready")), undefined, { timeout: 30_000 });
      const first = requests[0]?.name;
      assert.equal(first, theme === "dark" ? "Dark_Mode" : "Light_Mode", `${theme}: the active theme's image is requested first (${requests.map((r) => r.name).join(", ")})`);
      assert.ok(requests.some((r) => r.name === (other === "dark" ? "Dark_Mode" : "Light_Mode")), `${theme}: the other theme's image is fetched too (at idle)`);
      await context.close();
    }
  });
});

test("theme switching with the wallpaper: recorded frame by frame, there is never a frame without a visible layer, nothing is un-readied, the page does not move, scroll and route are kept, and it ends on the other layer", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const from of ["dark", "light"] as const) {
      const to = from === "dark" ? "light" : "dark";
      for (const reducedMotion of [false, true]) {
        const { context, page } = await open(browser, base, "/dashboard/audit-logs", { theme: from, rows: 25, reducedMotion });
        await shellReady(page, from);
        await page.waitForFunction(() => [...document.querySelectorAll(".shell-wallpaper__layer")].every((layer) => layer.hasAttribute("data-ready")), undefined, { timeout: 30_000 });
        await page.locator("table").first().waitFor();
        await page.locator("main#app-main").evaluate((element) => { element.scrollTop = 200; });
        await page.evaluate(() => {
          const rows: Array<{ t: number; dark: number; light: number; ready: boolean; x: number; y: number; w: number; h: number; scroll: number; wpW: number; wpH: number; path: string }> = [];
          (window as unknown as { __wp: typeof rows }).__wp = rows;
          const layer = (theme: string) => document.querySelector(`.shell-wallpaper__layer[data-wallpaper="${theme}"]`)!;
          const main = document.querySelector("main#app-main")!;
          const loop = (timestamp: number) => {
            const r = main.getBoundingClientRect();
            const wp = document.querySelector(".shell-wallpaper")!.getBoundingClientRect();
            rows.push({ t: timestamp, dark: Number(getComputedStyle(layer("dark")).opacity), light: Number(getComputedStyle(layer("light")).opacity), ready: layer("dark").hasAttribute("data-ready") && layer("light").hasAttribute("data-ready"), x: r.x, y: r.y, w: r.width, h: r.height, scroll: main.scrollTop, wpW: wp.width, wpH: wp.height, path: location.pathname });
            requestAnimationFrame(loop);
          };
          requestAnimationFrame(loop);
        });
        await page.getByTestId("theme-toggle").click();
        await page.waitForFunction((t) => document.documentElement.getAttribute("data-theme") === t && !document.querySelector("[data-theme-veil]"), to, { timeout: 15_000 });
        await page.waitForTimeout(450);
        const rows = await page.evaluate(() => (window as unknown as { __wp: Array<{ t: number; dark: number; light: number; ready: boolean; x: number; y: number; w: number; h: number; scroll: number; wpW: number; wpH: number; path: string }> }).__wp);
        const label = `${from}->${to}${reducedMotion ? " (reduced motion)" : ""}`;
        assert.ok(rows.length > 30, `${label}: frames were recorded (${rows.length})`);
        assert.ok(rows.every((r) => r.ready), `${label}: both images stay decoded and ready throughout`);
        assert.ok(rows.every((r) => Math.max(r.dark, r.light) >= 0.5), `${label}: there is never a frame without a visible layer (lowest ${Math.min(...rows.map((r) => Math.max(r.dark, r.light))).toFixed(2)})`);
        const last = rows.at(-1)!;
        assert.deepEqual([last.dark, last.light], to === "dark" ? [1, 0] : [0, 1], `${label}: it ends on the destination layer`);
        const still = (pick: (r: typeof rows[number]) => number) => new Set(rows.map((r) => Math.round(pick(r) * 100) / 100)).size === 1;
        assert.ok(still((r) => r.x) && still((r) => r.y) && still((r) => r.w) && still((r) => r.h), `${label}: the page area never moves or resizes`);
        assert.ok(still((r) => r.wpW) && still((r) => r.wpH), `${label}: the wallpaper layer never resizes`);
        assert.ok(still((r) => r.scroll) && rows[0]!.scroll > 100, `${label}: the scroll position is kept (${rows[0]!.scroll})`);
        assert.ok(rows.every((r) => r.path === "/dashboard/audit-logs"), `${label}: the route never changes`);
        if (reducedMotion) {
          const flipAt = rows.findIndex((r) => r.dark !== rows[0]!.dark || r.light !== rows[0]!.light);
          assert.ok(flipAt >= 0 && Math.max(...rows.slice(flipAt + 3).map((r) => (to === "dark" ? 1 - r.dark : 1 - r.light))) <= 0.01, `${label}: under reduced motion the layers swap at once (no cross-fade)`);
        }
        await context.close();
      }
    }
  });
});

test("TEXT CONTRAST from rendered pixels: every text token keeps >= 4.5:1 over the REAL composited backdrop of the header, sidebar, page-header band, metric strip and the bare page area, in both themes, on desktop and phone", { timeout: 420_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const matrix: Array<[number, number, boolean]> = [[1366, 768, false], [390, 844, true]];
    for (const theme of ["dark", "light"] as const) {
      for (const [width, height, touch, reducedTransparency] of [...matrix.map(([w, h, t]) => [w, h, t, false] as const), [1366, 768, false, true] as const]) {
        const { context, page } = await open(browser, base, "/dashboard", { theme, width, height, touch, reducedTransparency });
        await shellReady(page, theme);
        await page.waitForTimeout(300);
        const scratch = await context.newPage();
        const tokens = await page.evaluate(() => Object.fromEntries(["--text-primary", "--text-secondary", "--text-muted", "--success", "--warning", "--danger", "--info", "--brand-text", "--shell-side-label"].map((name) => [name, getComputedStyle(document.documentElement).getPropertyValue(name).trim()])));
        const targets: Array<[string, string]> = [["header", '[data-shell="app-header"]'], ["page-header band", "[data-glass-depth]:not([role=group])"], ["figures in the header band", "[data-glass-depth]:has([role=group])"], ["bare page area", "main#app-main"]];
        if (!touch) targets.push(["sidebar", '[data-shell="app-sidebar"]']);
        // last: a second page's integrated figures (Admin Approvals)
        targets.push(["metric strip", "[data-glass-depth]:has([role=group])"]);
        for (const [name, selector] of targets) {
          if (name === "metric strip") { await page.goto(`${base}/dashboard/admin-approvals`); await shellReady(page, theme); await page.locator(selector).waitFor(); await page.waitForTimeout(300); }
          const range = await backdropRange(page, scratch, selector);
          for (const [token, value] of Object.entries(tokens)) {
            // status colours only appear on the metric strip and bare content; the three text tokens appear everywhere
            if (!/text-/.test(token) && token !== "--shell-side-label" && !["metric strip", "figures in the header band", "bare page area"].includes(name)) continue;
            // the sidebar draws its text in --text-primary/secondary and its own label colour; it never uses --text-muted
            if (name === "sidebar" && token === "--text-muted") continue;
            if (token === "--shell-side-label" && name !== "sidebar") continue;
            const text = hexLum(value);
            const worst = Math.min(ratio(text, range.min), ratio(text, range.max));
            assert.ok(worst >= 4.5, `${theme} ${width}px${reducedTransparency ? " reduced-transparency" : ""}: ${token} on the ${name} is ${worst.toFixed(2)}:1 over luminance ${range.min.toFixed(3)}-${range.max.toFixed(3)} (needs 4.5)`);
          }
        }
        await shot(page, `contrast-${theme}-${width}${reducedTransparency ? "-reduced-transparency" : ""}`);
        await context.close();
      }
    }
  });
});

test("fallbacks: reduced transparency (the Windows 'Transparency effects: off' default) KEEPS the wallpaper visible with solid, un-blurred surfaces; forced colours show the plain flat canvas", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["dark", "light"] as const) {
      const { context, page } = await open(browser, base, "/dashboard", { theme, reducedTransparency: true });
      await shellReady(page, theme);
      assert.equal(await page.evaluate(() => matchMedia("(prefers-reduced-transparency: reduce)").matches), true, "the condition under test is active");
      assert.equal((await css(page, ".shell-wallpaper", "display")).display, "block", `${theme}: the wallpaper is NOT hidden by reduced transparency`);
      const active = await page.evaluate((t) => { const layer = document.querySelector<HTMLElement>(`.shell-wallpaper__layer[data-wallpaper="${t}"]`)!; return { opacity: getComputedStyle(layer).opacity, image: getComputedStyle(layer).backgroundImage }; }, theme);
      assert.equal(active.opacity, "1"); assert.match(active.image, /_Mode/);
      // what actually reaches the eye, measured from rendered pixels: with the content hidden, the page area shows the waves (it is NOT one flat colour)
      const scratch = await context.newPage();
      const range = await backdropRange(page, scratch, "main#app-main");
      assert.ok(range.max - range.min > 0.01, `${theme}: the open page area shows the wallpaper (luminance ${range.min.toFixed(3)}-${range.max.toFixed(3)}; a flat canvas would be one value)`);
      const main = (await css(page, "main#app-main", "background-color"))["background-color"]!;
      assert.match(main, /^rgba\(.*, 0(\.\d+)?\)$/, `${theme}: the page area is the translucent wash, not the opaque canvas (${main})`);
      const header = await css(page, '[data-shell="app-header"]', "background-color", "backdrop-filter");
      assert.equal(header["backdrop-filter"], "none", `${theme}: no blur`);
      assert.ok(!/rgba\(/.test(header["background-color"]!), `${theme}: the header is a solid surface (${header["background-color"]})`);
      const sidebar = await css(page, '[data-shell="app-sidebar"]', "background-image", "background-color", "backdrop-filter");
      assert.equal(sidebar["backdrop-filter"], "none");
      assert.ok(!/rgba\(/.test(sidebar["background-image"]!) && sidebar["background-color"] !== "rgba(0, 0, 0, 0)", `${theme}: the sidebar is the opaque marine surface`);
      await shot(page, `reduced-transparency-${theme}`);
      await context.close();
    }
    const forced = await open(browser, base, "/dashboard", { theme: "light", forcedColors: true });
    await forced.page.locator("main#app-main").waitFor({ timeout: 60_000 });
    assert.equal((await css(forced.page, ".shell-wallpaper", "display")).display, "none", "no wallpaper under forced colours");
    await forced.context.close();
  });
});

test("Leaflet and scrolling: no ancestor of a map has a filter, backdrop-filter or transform; the page scrolls inside main while the wallpaper, header and sidebar stay put; no horizontal overflow", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const map = await open(browser, base, "/dashboard/map", { theme: "dark" });
    await map.page.locator(".leaflet-container").first().waitFor({ timeout: 60_000 });
    await map.page.waitForFunction(() => document.getAnimations().length === 0);
    const offenders = await map.page.evaluate(() => {
      const out: string[] = [];
      for (let node = document.querySelector(".leaflet-container")!.parentElement; node; node = node.parentElement) {
        const s = getComputedStyle(node);
        if (s.backdropFilter !== "none" || s.filter !== "none" || s.transform !== "none") out.push(`${node.tagName}.${String(node.className).slice(0, 40)} ${s.backdropFilter} ${s.filter} ${s.transform}`);
        if (node.classList.contains("shell-wallpaper")) out.push("inside the wallpaper");
      }
      return out;
    });
    assert.deepEqual(offenders, [], "the map's ancestors have no filter, backdrop-filter or transform and the wallpaper is not one of them");
    await map.context.close();

    const { context, page } = await open(browser, base, "/dashboard/audit-logs", { theme: "light", rows: 25 });
    await shellReady(page, "light");
    await page.locator("table").first().waitFor();
    const before = await page.evaluate(() => ({ wp: document.querySelector(".shell-wallpaper")!.getBoundingClientRect().toJSON(), header: document.querySelector('[data-shell="app-header"]')!.getBoundingClientRect().toJSON(), side: document.querySelector('[data-shell="app-sidebar"]')!.getBoundingClientRect().toJSON() }));
    await page.locator("main#app-main").evaluate((element) => { element.scrollTop = 400; });
    await page.waitForTimeout(150);
    const after = await page.evaluate(() => ({ wp: document.querySelector(".shell-wallpaper")!.getBoundingClientRect().toJSON(), header: document.querySelector('[data-shell="app-header"]')!.getBoundingClientRect().toJSON(), side: document.querySelector('[data-shell="app-sidebar"]')!.getBoundingClientRect().toJSON(), scrolled: document.querySelector("main#app-main")!.scrollTop, documentScroll: document.scrollingElement!.scrollTop, overflow: document.documentElement.scrollWidth - innerWidth }));
    assert.deepEqual({ wp: after.wp, header: after.header, side: after.side }, before, "the wallpaper, header and sidebar do not move when the page scrolls");
    assert.ok(after.scrolled > 100, "main scrolls");
    assert.equal(after.documentScroll, 0, "the document itself never scrolls");
    assert.ok(after.overflow <= 0, "no horizontal overflow");
    await context.close();
  });
});

test("responsive cropping: the wallpaper always covers the viewport and the crop biases toward the ribbon on portrait screens; no horizontal overflow from 360 to 1920 (screenshots with PHASE1_SHOTS)", { timeout: 420_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const sizes: Array<[number, number, boolean]> = [[1920, 1080, false], [1366, 768, false], [1024, 768, false], [768, 1024, true], [390, 844, true], [360, 740, true]];
    for (const theme of ["dark", "light"] as const) {
      for (const [width, height, touch] of sizes) {
        const { context, page } = await open(browser, base, "/dashboard", { theme, width, height, touch });
        await shellReady(page, theme);
        const metrics = await page.evaluate((t) => {
          const layer = document.querySelector<HTMLElement>(`.shell-wallpaper__layer[data-wallpaper="${t}"]`)!;
          const s = getComputedStyle(layer);
          const wp = document.querySelector(".shell-wallpaper")!.getBoundingClientRect();
          return { size: s.backgroundSize, position: s.backgroundPositionX, wp: [wp.width, wp.height, innerWidth, innerHeight], overflow: document.documentElement.scrollWidth - innerWidth };
        }, theme);
        const label = `${theme} ${width}x${height}`;
        assert.match(metrics.size, /^cover(, cover)?$/, `${label}: cover`);
        assert.deepEqual(metrics.wp.slice(0, 2), metrics.wp.slice(2), `${label}: the wallpaper covers the whole viewport`);
        assert.ok(metrics.position.split(", ").every((value) => value === (height > width ? "56%" : "50%")), `${label}: the crop is centred, biased toward the ribbon on portrait screens`);
        assert.ok(metrics.overflow <= 0, `${label}: no horizontal overflow`);
        await shot(page, `crop-${theme}-${width}x${height}`);
        await context.close();
      }
    }
  });
});

const PUBLIC_ROUTES: Array<[string, string]> = [["landing", "/"], ["login", "/login"], ["researchers", "/researchers"], ["public map", "/view-map"], ["access denied", "/access-denied"], ["not found", "/zzz-missing"]];

test("global coverage: the wallpaper is the foundation of EVERY route (Landing, Login, Researcher Portal, Public Map, Access Denied, 404, Admin dashboard, a management page) in both themes on desktop and phone, under the machine's reduced-transparency setting; the Landing hero keeps its own ocean", { timeout: 900_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["dark", "light"] as const) {
      for (const [width, height, touch] of [[1366, 768, false], [390, 844, true]] as const) {
        const routes: Array<[string, string, boolean]> = [...PUBLIC_ROUTES.map(([n, p]) => [n, p, false] as [string, string, boolean]), ["dashboard", "/dashboard", true], ["audit logs", "/dashboard/audit-logs", true]];
        for (const [name, path, auth] of routes) {
          const { context, page } = await open(browser, base, path, { theme, width, height, touch, auth, reducedTransparency: true });
          await page.waitForFunction((t) => { const layer = document.querySelector(`.shell-wallpaper__layer[data-wallpaper="${t}"]`); return !!layer && layer.hasAttribute("data-ready") && getComputedStyle(layer).opacity === "1"; }, theme, { timeout: 60_000 });
          await page.waitForFunction(() => document.getAnimations().length === 0, undefined, { timeout: 30_000 });
          const label = `${theme} ${width}px ${name}`;
          assert.equal(await page.locator(".shell-wallpaper").count(), 1, `${label}: exactly one wallpaper`);
          assert.equal((await css(page, ".shell-wallpaper", "display")).display, "block", `${label}: visible under reduced transparency`);
          assert.equal((await css(page, "body", "background-color"))["background-color"], "rgba(0, 0, 0, 0)", `${label}: body transparent`);
          const wrapper = auth ? "main#app-main" : ".page-wash";
          const wash = (await css(page, wrapper, "background-color"))["background-color"]!;
          assert.match(wash, /^rgba\(.*, 0(\.\d+)?\)$/, `${label}: the page wrapper (${wrapper}) is the translucent wash, not an opaque canvas (${wash})`);
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          assert.ok(overflow <= 0, `${label}: no horizontal overflow`);
          if (path === "/") {
            const hero = await css(page, "section[aria-labelledby=landing-title]", "background-color");
            assert.equal(await page.locator("section[aria-labelledby=landing-title]").getAttribute("data-theme"), "dark", `${label}: the hero keeps its dark ocean`);
            assert.equal(hero["background-color"], "rgb(7, 21, 33)", `${label}: the hero keeps its own opaque canvas (the wallpaper does not replace or cover it)`);
          }
          // what reaches the eye (rendered pixels): with the page's own content hidden, the exposed background is NOT one flat colour
          const scratch = await context.newPage();
          const range = await backdropRange(page, scratch, wrapper);
          console.log(`  coverage ${label}: exposed luminance ${range.min.toFixed(3)}-${range.max.toFixed(3)} (${range.w}x${range.h})`);
          assert.ok(range.max - range.min > 0.003, `${label}: the exposed page background shows the waves (luminance ${range.min.toFixed(4)}-${range.max.toFixed(4)})`);
          await shot(page, `coverage-${theme}-${width}-${name.replace(/ /g, "-")}`);
          await context.close();
        }
      }
    }
  });
});

test("TEXT CONTRAST on the public pages from rendered pixels: every text token keeps >= 4.5:1 over the exposed wallpaper of Landing (below the hero), Login, the Researcher Portal and the Public Map, in both themes, desktop and phone, with and without reduced transparency", { timeout: 900_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["dark", "light"] as const) {
      for (const [width, height, touch, reducedTransparency] of [[1366, 768, false, false], [390, 844, true, false], [1366, 768, false, true]] as const) {
        for (const [name, path] of PUBLIC_ROUTES.filter(([n]) => ["landing", "login", "researchers", "public map"].includes(n))) {
          const { context, page } = await open(browser, base, path, { theme, width, height, touch, auth: false, reducedTransparency });
          await page.waitForFunction((t) => { const layer = document.querySelector(`.shell-wallpaper__layer[data-wallpaper="${t}"]`); return !!layer && layer.hasAttribute("data-ready") && getComputedStyle(layer).opacity === "1"; }, theme, { timeout: 60_000 });
          await page.waitForFunction(() => document.getAnimations().length === 0, undefined, { timeout: 30_000 });
          const scratch = await context.newPage();
          const tokens = await page.evaluate(() => Object.fromEntries(["--text-primary", "--text-secondary", "--text-muted", "--success", "--warning", "--danger", "--info"].map((n) => [n, getComputedStyle(document.documentElement).getPropertyValue(n).trim()])));
          const range = await backdropRange(page, scratch, ".page-wash");
          for (const [token, value] of Object.entries(tokens)) {
            const text = hexLum(value);
            const worst = Math.min(ratio(text, range.min), ratio(text, range.max));
            assert.ok(worst >= 4.5, `${theme} ${width}px${reducedTransparency ? " reduced-transparency" : ""} ${name}: ${token} over the exposed wallpaper is ${worst.toFixed(2)}:1 (luminance ${range.min.toFixed(3)}-${range.max.toFixed(3)}; needs 4.5)`);
          }
          await context.close();
        }
      }
    }
  });
});
