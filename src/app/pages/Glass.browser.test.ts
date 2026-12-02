import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";

/** G: the glass system on the real surfaces. The API is mocked; nothing is written. */

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn({ browser, base: `http://127.0.0.1:${address.port}` }); } finally { await browser.close(); await vite.close(); }
}

const ring = (west: number) => [[west, 9.7], [west + 0.015, 9.7], [west + 0.015, 9.715], [west, 9.715], [west, 9.7]];
const MPAS = [{ id: "p-a", name: "Alpha Reserve", mpa_type: "locally-managed", barangay: "Barangay 1", status: "active", date_established: "2001-02-03", public_description: null, public_history: null, area_ha: 12.3, geometry: { type: "Polygon", coordinates: [ring(118.7)] }, spatial_components: [] }];

const SIZES = [
  { name: "1366", width: 1366, height: 768, touch: false },
  { name: "1280", width: 1280, height: 720, touch: false },
  { name: "390", width: 390, height: 844, touch: true },
  { name: "360", width: 360, height: 740, touch: true },
];

async function open(browser: Browser, base: string, path: string, size: (typeof SIZES)[number], options: { reducedTransparency?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = {};
    if (/\/auth\/(refresh|me)\/$/.test(url.pathname)) { status = 401; body = { detail: "No session." }; }
    else if (url.pathname === "/api/v1/public/mpas/") body = MPAS;
    else if (/\/public\/(meat-effectiveness|incidents)\/$/.test(url.pathname)) body = [];
    else if (/\/public\/mpas\/[^/]+\/incidents\//.test(url.pathname)) body = { mpa_id: "x", active_count: 0, total_approved_count: 0, incidents: [] };
    else if (!url.pathname.endsWith("/system-settings/public/")) status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  // This machine's Chromium reports prefers-reduced-transparency: reduce by default, so state the preference explicitly either way.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: options.reducedTransparency ? "reduce" : "no-preference" }] });
  await page.goto(`${base}${path}`);
  return { page, context };
}

interface Look { backdrop: string; alpha: number }
const look = (page: Page, selector: string): Promise<Look> => page.locator(selector).first().evaluate((element) => {
  const style = getComputedStyle(element);
  const match = /rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/.exec(style.backgroundColor)!;
  return { backdrop: style.backdropFilter, alpha: match[4] === undefined ? 1 : Number(match[4]) };
});
const blurPx = (backdrop: string) => Number(/blur\((\d+(?:\.\d+)?)px\)/.exec(backdrop)?.[1] ?? 0);
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const axeIds = async (page: Page) => { await page.waitForTimeout(450); return (await scanAccessibility(page, {})).map((finding) => finding.id); };
const CARD = "#glass-strong-probe";
/** No page uses the `glass-strong` card at present: its contract is measured on a probe placed over the Landing hero. */
const probeCard = async (page: Page) => {
  await page.locator("#landing-title").waitFor();
  await page.evaluate(() => {
    const card = document.createElement("div");
    card.id = "glass-strong-probe";
    card.className = "glass-strong rounded-lg p-6";
    card.textContent = "Probe";
    document.querySelector("#landing-title")!.parentElement!.appendChild(card);
  });
  await page.locator(CARD).waitFor();
};

test("strong glass over the landing hero: strong glass on desktop, near-opaque without blur on touch, never overflowing, axe-clean", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const size of SIZES) {
      const { page, context } = await open(browser, base, "/", size);
      await probeCard(page);
      const card = await look(page, CARD);
      if (size.touch) {
        assert.equal(blurPx(card.backdrop), 0, `${size.name}: no blur on touch`);
        assert.ok(card.alpha >= 0.94, `${size.name}: ${card.alpha} fill on touch`);
      } else {
        assert.equal(blurPx(card.backdrop), 8, `${size.name}: strong blur`);
        assert.ok(Math.abs(card.alpha - 0.88) < 0.01, `${size.name}: fill ${card.alpha}`);
      }
      assert.ok((await overflow(page)) <= 0, `${size.name}: no horizontal overflow`);
      const box = await page.locator(CARD).boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= size.width, `${size.name}: the card sits inside the viewport`);
      await page.keyboard.press("Tab");
      const login = page.getByRole("banner").getByRole(size.width >= 768 ? "link" : "button", { name: size.width >= 768 ? "Admin & Staff Login" : "Open menu" });
      await login.focus();
      const ring = await login.evaluate((element) => { const s = getComputedStyle(element); return `${s.outlineStyle}|${s.boxShadow}`; });
      assert.notEqual(ring, "none|none", `${size.name}: the focus ring of the login control is drawn on the header`);
      assert.deepEqual(await axeIds(page), [], `${size.name}: accessibility`);
      await context.close();
    }
  });
});

test("reduced transparency and a browser without backdrop-filter give the opaque surface", { timeout: 100_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "/", SIZES[0], { reducedTransparency: true });
    await probeCard(page);
    const supported = await page.evaluate(() => matchMedia("(prefers-reduced-transparency: reduce)").matches);
    if (supported) {
      const card = await look(page, CARD);
      assert.equal(blurPx(card.backdrop), 0, "reduced transparency removes the blur");
      assert.equal(card.alpha, 1, "and the translucency");
    } else console.log("note: this Chromium does not expose prefers-reduced-transparency; the contract is asserted on the stylesheet (lib/glass.test.ts)");
    await context.close();

    // No backdrop-filter support: delete the @supports block the way a browser without it would ignore it.
    const plain = await open(browser, base, "/", SIZES[0]);
    await probeCard(plain.page);
    const removed = await plain.page.evaluate(() => {
      let count = 0;
      const walk = (rules: CSSRuleList, owner: CSSStyleSheet | CSSGroupingRule) => {
        for (let i = rules.length - 1; i >= 0; i -= 1) {
          const rule = rules[i] as CSSRule & { conditionText?: string; cssRules?: CSSRuleList };
          if (rule instanceof CSSSupportsRule && /backdrop-filter/.test(rule.conditionText)) { owner.deleteRule(i); count += 1; }
          else if (rule.cssRules) walk(rule.cssRules, rule as unknown as CSSGroupingRule);
        }
      };
      for (const sheet of [...document.styleSheets]) { try { walk(sheet.cssRules, sheet); } catch { /* cross-origin */ } }
      return count;
    });
    assert.ok(removed > 0, "the @supports block was found");
    const card = await look(plain.page, CARD);
    assert.equal(blurPx(card.backdrop), 0, "without support there is no blur");
    assert.equal(card.alpha, 1, "and the fallback is a solid surface");
    await plain.context.close();
  });
});

test("researcher portal: only the privacy callout is glass, soft, and readable", { timeout: 100_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const size of [SIZES[0], SIZES[2]]) {
      const { page, context } = await open(browser, base, "/researchers", size);
      await page.getByRole("heading", { name: /Your token and your privacy/ }).waitFor();
      assert.equal(await page.locator(".glass-soft, .glass-strong, .glass-overlay").count(), 1, `${size.name}: exactly one glass surface on the portal`);
      const callout = await look(page, "section[aria-labelledby=privacy]");
      assert.equal(blurPx(callout.backdrop), size.touch ? 0 : 5, `${size.name}: soft blur only on fine pointers`);
      assert.ok((await overflow(page)) <= 0, `${size.name}: no overflow`);
      await page.locator("section[aria-labelledby=privacy]").scrollIntoViewIfNeeded();
      assert.deepEqual(await axeIds(page), [], `${size.name}: accessibility`);
      await context.close();
    }
  });
});

test("public map: compass is soft glass, the map and its ancestors are never filtered, and the map stays interactive", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const size of SIZES) {
      const { page, context } = await open(browser, base, "/view-map", size);
      await page.locator(".leaflet-container").waitFor();
      const compassSelector = '[role="img"][aria-label^="Compass"]';
      await page.locator(compassSelector).waitFor();
      const compass = await look(page, compassSelector);
      assert.equal(blurPx(compass.backdrop), size.touch ? 0 : 5, `${size.name}: compass blur`);
      if (!size.touch) assert.ok(compass.alpha < 1 && compass.alpha >= 0.79, `${size.name}: compass fill ${compass.alpha}`);
      const filtered = await page.locator(".leaflet-container").evaluate((map) => {
        const found: string[] = [];
        for (let node: Element | null = map; node; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.backdropFilter !== "none" || style.filter !== "none") found.push(`${node.tagName}.${node.className}`);
        }
        for (const element of map.querySelectorAll("*")) if (getComputedStyle(element).backdropFilter !== "none") found.push(`inside:${element.className}`);
        return found;
      });
      assert.deepEqual(filtered, [], `${size.name}: nothing above or inside the Leaflet map has a filter`);
      const paneStyle = () => page.evaluate(() => document.querySelector(".leaflet-map-pane")?.getAttribute("style") ?? "");
      const before = await paneStyle();
      const map = await page.locator(".leaflet-container").boundingBox();
      assert.ok(map);
      const cx = map.x + map.width / 2;
      const cy = map.y + map.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx - 80, cy - 40, { steps: 6 });
      await page.mouse.up();
      assert.notEqual(await paneStyle(), before, `${size.name}: dragging still pans the map`);
      assert.ok((await overflow(page)) <= 0, `${size.name}: no overflow`);
      await context.close();
    }
  });
});

test("dialogs: glass-overlay on desktop without disturbing open/close, opaque and unblurred on phones", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const size of [SIZES[0], SIZES[2]]) {
      const { page, context } = await open(browser, base, "/login", size);
      await page.getByRole("button", { name: /Terms/ }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      await page.waitForTimeout(400);
      const surface = await look(page, "[data-slot=dialog-content]");
      assert.equal(blurPx(surface.backdrop), size.touch ? 0 : 4, `${size.name}: dialog blur`);
      assert.ok(surface.alpha >= 0.94, `${size.name}: dialog fill ${surface.alpha}`);
      assert.equal(await dialog.evaluate((element) => getComputedStyle(element).opacity), "1", `${size.name}: fully opaque after the open motion`);
      assert.ok((await overflow(page)) <= 0, `${size.name}: no overflow`);
      assert.deepEqual(await axeIds(page), [], `${size.name}: accessibility`);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await context.close();
    }
  });
});
