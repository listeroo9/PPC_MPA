import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";

/** The editorial Landing: structure, About anchor, reveal, glass, typography, responsive and accessibility. The API is mocked. */

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn({ browser, base: `http://127.0.0.1:${address.port}` }); } finally { await browser.close(); await vite.close(); }
}

const ring = (west: number) => [[west, 9.7], [west + 0.015, 9.7], [west + 0.015, 9.715], [west, 9.715], [west, 9.7]];
const MPAS = [{
  id: "p-a", name: "Alpha Reserve", mpa_type: "locally-managed", barangay: "Barangay 1", status: "active", date_established: "2001-02-03", public_description: null, public_history: null,
  area_ha: 12.3, geometry: { type: "Polygon", coordinates: [ring(118.7)] },
  spatial_components: [0, 1].map((i) => ({ id: `c${i}`, name: `Zone ${i}`, component_type: "reserve", parent_component_id: null, display_order: i, geometry: { type: "Polygon", coordinates: [ring(118.7 + i * 0.02)] } })),
}];

const SIZES = [
  { name: "1366", width: 1366, height: 768, touch: false },
  { name: "1280", width: 1280, height: 720, touch: false },
  { name: "768", width: 768, height: 1024, touch: true },
  { name: "390", width: 390, height: 844, touch: true },
  { name: "360", width: 360, height: 740, touch: true },
];

async function open(browser: Browser, base: string, path: string, size = SIZES[0], options: { reducedMotion?: boolean; mpas?: "ok" | "fail" } = {}): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch, reducedMotion: options.reducedMotion ? "reduce" : "no-preference" });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "no-preference" }] });
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = {};
    if (/\/auth\/(refresh|me)\/$/.test(url.pathname)) { status = 401; body = { detail: "No session." }; }
    else if (url.pathname === "/api/v1/public/mpas/") { if (options.mpas === "fail") { status = 503; body = { detail: "down" }; } else body = MPAS; }
    else if (/\/public\/(meat-effectiveness|incidents)\/$/.test(url.pathname)) body = [];
    else if (/\/public\/mpas\/[^/]+\/incidents\//.test(url.pathname)) body = { mpa_id: "x", active_count: 0, total_approved_count: 0, incidents: [] };
    else if (!url.pathname.endsWith("/system-settings/public/")) status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  await page.locator("h1, [data-slot=dialog-title]").first().waitFor();
  return { page, context };
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const revealState = (page: Page, selector: string) => page.locator(selector).first().evaluate((element) => element.getAttribute("data-reveal"));

test("structure: hero, About, five concepts, map, effectiveness, researchers, where to start and a footer; no About dialog; sound headings and landmarks", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "/");
    assert.equal(await page.getByRole("dialog").count(), 0, "no About dialog");
    assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);
    const headings = await page.evaluate(() => [...document.querySelectorAll("h1,h2,h3")].map((h) => `${h.tagName.toLowerCase()}:${(h.textContent ?? "").trim()}`));
    for (const expected of [
      "h2:A shared record of Puerto Princesa's marine protected areas", "h2:Understand protected waters", "h3:Where each protected area is, and what it covers", "h3:One area, organised into zones",
      "h3:The rules that apply", "h3:Mangrove, seagrass and coral reef", "h3:Responsible activity in and around protected areas", "h2:See the boundaries for yourself",
      "h2:How well an area is managed, and what has been reported", "h2:Request access to the data", "h2:Where to start",
    ]) assert.ok(headings.includes(expected), `heading present: ${expected}\n${headings.join("\n")}`);
    // the five concepts stay
    for (const label of ["MPA information", "Management zones", "Legal basis", "Marine ecosystems", "Conservation guidance"]) assert.ok((await page.getByText(label, { exact: true }).count()) >= 1, `concept: ${label}`);
    // no skipped heading level
    const levels = await page.evaluate(() => [...document.querySelectorAll("h1,h2,h3,h4")].map((h) => Number(h.tagName[1])));
    levels.reduce((previous, level) => { assert.ok(level <= previous + 1, `heading level jumps from ${previous} to ${level}`); return level; }, 1);
    // landmarks: one banner, one main, one contentinfo (the footer is outside main)
    assert.equal(await page.getByRole("banner").count(), 1);
    assert.equal(await page.getByRole("main").count(), 1);
    assert.equal(await page.getByRole("contentinfo").count(), 1);
    assert.equal(await page.locator("main footer").count(), 0, "the footer is not inside main");
    const footer = page.getByRole("contentinfo");
    await footer.getByText("Puerto Princesa MPA Management System").waitFor();
    await footer.getByText("Puerto Princesa City Environment and Natural Resources Office").waitFor();
    for (const name of ["About", "Public map", "Researcher Portal", "Management login"]) await footer.getByRole("link", { name }).waitFor();
    assert.ok((await footer.getByRole("link", { name: /@/ }).count()) === 1, "the configured contact email is linked");
    // the three ways in appear in the hero and once more in "Where to start"
    const start = page.locator("section[aria-labelledby=start-title]");
    for (const name of ["Explore the map", "Researcher Portal", "Management login"]) assert.equal(await start.getByRole("link", { name }).count(), 1, `where to start: ${name}`);
    assert.equal(await page.getByRole("link", { name: "Open the Public Map" }).count(), 1, "the map section has one clear call to action");
    // the content boundary: no invented figures anywhere in the editorial sections
    const text = await page.locator("main").innerText();
    assert.equal(/\b\d{2,}\s*(species|hectares|ha\b|MPAs|protected areas|%)/i.test(text), false, "no statistics are shown");
    await context.close();
  });
});

test("About: the header link goes to #about with focus on its heading (smooth, or instant with reduced motion); from another public page it navigates to /#about", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const reducedMotion of [false, true]) {
      const { page, context } = await open(browser, base, "/", SIZES[0], { reducedMotion });
      assert.equal(await revealState(page, "#about"), reducedMotion ? null : "pending", "About starts below the hero, so it is a reveal candidate (never hidden under reduced motion)");
      await page.getByRole("banner").getByRole("link", { name: "About" }).click();
      await page.waitForFunction(() => document.activeElement?.id === "about-title");
      if (reducedMotion) {
        const top = await page.locator("#about").evaluate((element) => Math.round(element.getBoundingClientRect().top));
        assert.ok(top <= 80, `reduced motion: the section is already at the top, no smooth scroll (${top}px)`);
      }
      await page.waitForFunction(() => Math.abs(document.getElementById("about")!.getBoundingClientRect().top) < 90, undefined, { timeout: 5000 });
      assert.equal(new URL(page.url()).hash, "#about");
      assert.notEqual(await revealState(page, "#about"), "pending", "the anchor target is never left hidden");
      assert.ok(await page.locator("#about-title").isVisible());
      await context.close();
    }
    // from another public page
    const { page, context } = await open(browser, base, "/view-map");
    await page.getByRole("banner").getByRole("link", { name: "About" }).click();
    await page.waitForURL("**/#about");
    await page.waitForFunction(() => document.activeElement?.id === "about-title");
    assert.notEqual(await revealState(page, "#about"), "pending", "arriving by /#about shows the section");
    assert.ok(await page.locator("#about-title").evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }), "and it is on screen");
    await context.close();
    // a direct visit to /#about
    const direct = await open(browser, base, "/#about");
    await direct.page.waitForFunction(() => document.activeElement?.id === "about-title");
    assert.notEqual(await revealState(direct.page, "#about"), "pending");
    await direct.context.close();
  });
});

test("reveal: the hero never reveals; each lower composition is one unit that reveals once; reduced motion shows everything", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "/");
    assert.equal(await page.locator("section[aria-labelledby=landing-title] [data-reveal], section[aria-labelledby=landing-title].motion-reveal").count(), 0, "the hero is owned by the route entrance");
    const units = await page.locator(".motion-reveal").count();
    assert.equal(units, 9, "about, four compositions, map, effectiveness, researchers, where to start");
    assert.equal(await page.locator(".motion-reveal .motion-reveal").count(), 0, "units are never nested");
    assert.equal(await page.locator("#about").evaluate((e) => e.getAttribute("data-reveal")), "pending");
    // opacity only for the map drawing
    assert.equal(await page.locator("section[aria-labelledby=map-title]").evaluate((e) => getComputedStyle(e).getPropertyValue("--reveal-distance").trim()), "0px");
    // scroll each unit into view in turn: it reveals, and stays revealed after scrolling away and back
    const ids = await page.locator(".motion-reveal").evaluateAll((all) => all.map((e, i) => { e.setAttribute("data-test-unit", String(i)); return i; }));
    for (const i of ids) {
      await page.locator(`[data-test-unit="${i}"]`).evaluate((e) => e.scrollIntoView({ block: "center" }));
      await page.waitForFunction((index) => document.querySelector(`[data-test-unit="${index}"]`)?.getAttribute("data-reveal") === "done", i, { timeout: 5000 });
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('[data-test-unit="0"]').evaluate((e) => e.scrollIntoView({ block: "center" }));
    assert.equal(await revealState(page, '[data-test-unit="0"]'), "done", "once only");
    assert.ok((await overflow(page)) <= 0);
    await context.close();

    const reduced = await open(browser, base, "/", SIZES[0], { reducedMotion: true });
    assert.equal(await reduced.page.locator(".motion-reveal[data-reveal=pending]").count(), 0, "reduced motion: nothing is hidden");
    await reduced.context.close();
    // a fresh visit hides them again
    const again = await open(browser, base, "/");
    assert.equal(await revealState(again.page, "#about"), "pending");
    await again.context.close();
  });
});

test("glass: the researcher callout, nothing else; opaque under reduced transparency", { timeout: 100_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "/");
    assert.equal(await page.locator(".glass-soft, .glass-strong, .glass-overlay").count(), 1);
    assert.equal(await page.locator("aside.glass-strong").count(), 0, "the restricted-access card is gone");
    assert.equal(await page.locator("section[aria-labelledby=researchers-title] .glass-soft").count(), 1);
    assert.equal(await page.locator("section:not([aria-labelledby=researchers-title]) .glass-soft, [id=about] [class*=glass-], [aria-labelledby=understand-title] [class*=glass-]").count(), 0);
    await context.close();
    const reduced = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const reducedPage = await reduced.newPage();
    const cdp = await reduced.newCDPSession(reducedPage);
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
    await reducedPage.route("**/api/v1/**", (route) => route.fulfill({ status: 401, contentType: "application/json", body: "{}" }));
    await reducedPage.goto(`${base}/`);
    await reducedPage.locator("section[aria-labelledby=researchers-title] .glass-soft").waitFor();
    assert.equal(await reducedPage.locator("section[aria-labelledby=researchers-title] .glass-soft").evaluate((e) => getComputedStyle(e).backdropFilter), "none");
    await reduced.close();
  });
});

test("typography: the display serif is used only for Landing headings and pull quotes; body, UI and navigation stay Source Sans", { timeout: 100_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "/");
    await page.evaluate(() => document.fonts.ready);
    const serif = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((e) => /Source Serif 4/.test(getComputedStyle(e).fontFamily) && e.childNodes.length > 0 && [...e.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? "").trim()))
      .map((e) => `${e.tagName.toLowerCase()}${e.classList.contains("font-display") || e.closest("h1,h2,h3") ? "" : "!"}`));
    assert.ok(serif.length > 10, "the editorial headings use the serif");
    assert.deepEqual([...new Set(serif)].filter((entry) => !/^(h1|h2|h3|p|span)$/.test(entry)), [], "only headings and the pull quote");
    assert.equal(await page.locator("p.font-display").count(), 1, "exactly one pull quote");
    for (const selector of ["main p:not(.font-display)", "button, a.inline-flex", "header", "footer", "li"]) {
      const families = await page.locator(selector).evaluateAll((all) => [...new Set(all.map((e) => getComputedStyle(e).fontFamily.split(",")[0]!.trim()))]);
      assert.deepEqual(families, ["\"Source Sans 3 Variable\""], `${selector} stays Source Sans`);
    }
    assert.ok(await page.evaluate(() => document.fonts.check("600 24px 'Source Serif 4 Variable'")), "the self-hosted serif loads");
    await context.close();
  });
});

test("responsive and accessible at 1366, 1280, 768, 390 and 360: no overflow or overlap, usable targets, pictograms load, axe-clean", { timeout: 600_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const size of SIZES) {
      const { page, context } = await open(browser, base, "/", size);
      assert.ok((await overflow(page)) <= 0, `${size.name}: no horizontal overflow`);
      // sections follow one another without overlapping
      await page.evaluate(() => document.documentElement.setAttribute("data-reveal-all", "")); // un-hide and un-shift every pending unit before measuring
      const boxes = await page.locator("main > section").evaluateAll((all) => all.map((e) => { const r = e.getBoundingClientRect(); return [r.top + window.scrollY, r.bottom + window.scrollY]; }));
      boxes.reduce((previousBottom, [top, bottom]) => { assert.ok(top >= previousBottom - 1, `${size.name}: sections overlap`); return bottom!; }, 0);
      // targets
      if (size.touch) for (const target of ["section[aria-labelledby=start-title] a", "a:has-text('Open the Public Map')", "a:has-text('Go to the Researcher Portal')", "footer a"]) {
        for (const box of await page.locator(target).evaluateAll((all) => all.map((e) => e.getBoundingClientRect().height))) assert.ok(box >= 43.5, `${size.name}: ${target} is ${box}px tall`);
      }
      // pictograms load (lazy) once the strip is reached
      await page.locator("img[loading=lazy]").first().scrollIntoViewIfNeeded();
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>("img[loading=lazy]")].every((img) => img.complete && img.naturalWidth > 0), undefined, { timeout: 15_000 });
      // the h1 does not eat the first screen on phones
      const h1 = await page.getByRole("heading", { level: 1 }).evaluate((e) => e.getBoundingClientRect().height);
      assert.ok(h1 <= size.height * 0.36, `${size.name}: h1 is ${h1}px of a ${size.height}px viewport`);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(500);
      assert.deepEqual((await scanAccessibility(page, {})).map((f) => `${f.id}: ${f.help}`), [], `${size.name}: accessibility`);
      await context.close();
    }
  });
});

test("keyboard: every link in the editorial sections is reachable with Tab and shows a focus ring; the page works when the public boundaries cannot be loaded", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, "/", SIZES[0], { mpas: "fail" });
    await page.locator("section[aria-labelledby=map-title] svg[role=img]").waitFor({ state: "attached" });
    assert.match(await page.locator("section[aria-labelledby=map-title] figcaption").innerText(), /schematic/i, "falls back to the schematic and says so");
    const reached = new Set<string>();
    for (let i = 0; i < 40; i += 1) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => { const e = document.activeElement as HTMLElement; const s = getComputedStyle(e); return { text: (e.textContent ?? "").trim().slice(0, 40), ring: s.outlineStyle !== "none" || s.boxShadow !== "none" }; });
      if (info.text) reached.add(info.text);
      if (!info.text.startsWith("Skip to main content")) assert.ok(info.ring, `a focus indicator is drawn on "${info.text}"`);
    }
    for (const name of ["Open the Public Map", "Go to the Researcher Portal", "Management login"]) assert.ok([...reached].some((text) => text.includes(name)), `Tab reaches "${name}"\n${[...reached].join(" | ")}`);
    await context.close();
    const ok = await open(browser, base, "/");
    await ok.page.waitForFunction(() => /Published boundaries/.test(document.querySelector("section[aria-labelledby=map-title] figcaption")?.textContent ?? ""), undefined, { timeout: 8000 });
    await ok.context.close();
  });
});
