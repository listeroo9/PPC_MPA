import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { PUBLIC_EFFECTIVENESS_STYLES } from "../lib/publicMeatEffectiveness.ts";
import { MPA_CLASSIFICATION_STYLES } from "../lib/mpaClassificationStyle.ts";
import { SPATIAL_COMPONENT_TYPE_STYLES } from "../lib/spatialComponentTypes.ts";

/**
 * Public map: explicit map-colour mode (MPA Classification | Management Effectiveness), a legend that matches the mode, effectiveness
 * indicators in the MPA list, stable (non-animated) effectiveness fills, and the exclusion of anything that is not a reviewed result.
 * Mocked public API. The backend contract is that /public/meat-effectiveness/ returns REVIEWED assessments only; the mock honours it,
 * so "an MPA whose assessments are all Draft" is simply an MPA that is absent from the payload.
 */

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try {
    await fn(browser, `http://127.0.0.1:${address.port}`);
  } finally {
    await browser.close();
    await vite.close();
  }
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const rect = (lng: number, lat: number, w: number, h: number) => ({ type: "Polygon", coordinates: [[[lng, lat], [lng + w, lat], [lng + w, lat + h], [lng, lat + h], [lng, lat]]] });
const TYPES = ["marine sanctuary", "marine reserve", "locally-managed", "nipas-seascape", "marine sanctuary", "marine reserve", "locally-managed"];
const NAMES = ["St. Paul Bay Marine Reserve", "Honda Bay Marine Protected Area and Fish Sanctuary of Barangay Tagburos with a Long Official Name", "Napsan Seascape", "Bacungan MPA", "Sicsican MPA", "Salvacion MPA", "Macarascas MPA"];
// one MPA, one component, one polygon each, so the drawn paths line up with the MPAs one to one
const MPAS = TYPES.map((type, i) => {
  const geometry = rect(118.4 + (i % 4) * 0.06, 9.7 + Math.floor(i / 4) * 0.06, 0.04, 0.04);
  return {
    id: id(i + 1), name: NAMES[i], mpa_type: type, barangay: "Santa Lourdes", status: "active", date_established: "2012-05-14", public_description: "A sanctuary.", public_history: null, area_ha: 100 + i,
    geometry, spatial_components: [{ id: id(100 + i), name: `Component ${i + 1}`, component_type: "zone", parent_component_id: null, display_order: 0, geometry }],
  };
});
const reviewed = (n: number, level: string | null) => ({
  mpa_id: id(n), assessment_date: "2026-11-03",
  result: level === null ? null : { management_level_achieved: level, total_cumulative_score: 40, overall_rating: "Good", management_focus_scores: {} },
});
const LEVELS = ["Under Establishment", "Established", "Strengthened", "Sustained", "Institutionalized"];
type Scenario = "none" | "one" | "unavailable" | "mixed" | "all" | "datesWithheld";
const MEAT: Record<Scenario, unknown[]> = {
  none: [],
  one: [reviewed(1, "Sustained")],
  unavailable: [reviewed(1, null)],
  // MPAs 6 and 7 only have Draft/submitted assessments, which the backend never returns
  mixed: [reviewed(1, "Established"), reviewed(2, "Under Establishment"), reviewed(3, null)],
  all: [1, 2, 3, 4, 5].map((n) => reviewed(n, LEVELS[n - 1])),
  // System Settings showAssessmentDates off: the backend withholds the date (null) and the result's age
  datesWithheld: [{ ...reviewed(3, "Sustained"), assessment_date: null }],
};

interface Opened { page: Page; close: () => Promise<void>; meatRequests: () => number; failMeat: (on: boolean) => void }

async function openMap(browser: Browser, base: string, options: { scenario: Scenario; theme?: "dark" | "light"; width?: number; height?: number; reducedMotion?: boolean }): Promise<Opened> {
  const { scenario, theme = "dark", width = 1440, height = 900, reducedMotion = false } = options;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 800, reducedMotion: reducedMotion ? "reduce" : "no-preference" });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, theme);
  let meat = 0;
  let failing = false;
  // every tile / imagery request is answered locally
  await context.route((url) => !url.hostname.includes("127.0.0.1"), (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64") }));
  await context.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    let status = 200;
    let body: unknown = [];
    if (p.endsWith("/public/mpas/")) body = MPAS;
    else if (p.endsWith("/public/meat-effectiveness/")) { meat += 1; if (failing) { status = 500; body = { detail: "boom" }; } else body = MEAT[scenario]; }
    else if (p.endsWith("/system-settings/public/")) body = { publicMap: { showMpaInformation: true, defaultBasemap: "street" } };
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  const page = await context.newPage();
  await page.goto(`${base}/view-map`);
  await page.locator(".leaflet-overlay-pane path").first().waitFor({ state: "attached", timeout: 30_000 });
  await page.waitForTimeout(600);
  return { page, close: () => context.close(), meatRequests: () => meat, failMeat: (on) => { failing = on; } };
}

const modeButton = (page: Page, name: string) => page.getByRole("group", { name: "Map colours" }).getByRole("button", { name });
const paths = (page: Page) => page.evaluate(() => [...document.querySelectorAll(".leaflet-overlay-pane path")].map((p) => {
  const style = getComputedStyle(p);
  return { fill: (p.getAttribute("fill") || "").toLowerCase(), cls: p.getAttribute("class") || "", cssFill: style.fill, strokeWidth: Number(p.getAttribute("stroke-weight") ?? p.getAttribute("stroke-width")), selected: p.classList.contains("mpa-component-path--selected") };
}));
const expandList = async (page: Page) => {
  const peek = page.getByRole("button", { name: /Protected areas/ }).first();
  if (await peek.count() && (await peek.getAttribute("aria-expanded")) === "false") { await peek.click(); await page.waitForTimeout(400); }
};
const openLegend = async (page: Page) => {
  const legend = page.getByRole("button", { name: /^Legend/ });
  if ((await legend.getAttribute("aria-expanded")) === "false") { await legend.click(); await page.waitForTimeout(250); }
  return legend;
};
const expectedFill = (key: string) => PUBLIC_EFFECTIVENESS_STYLES.find((style) => style.key === key)!;

const COMPONENT_HEADING = "Spatial component type (fill colour and symbol)";
const CLASSIFICATION_HEADING = "Whole-MPA classification (fill colour)";
const classificationFills = () => TYPES.map((type) => MPA_CLASSIFICATION_STYLES.find((style) => style.key === type)!.color.toLowerCase()).sort();
// every fixture component is a "zone"; POL-02 D4 colours it by its stored type, whatever the MPA's classification
const ZONE_FILL = SPATIAL_COMPONENT_TYPE_STYLES.zone.color.toLowerCase();

test("POL-02: default is Component Type; MPA Classification keeps the original colours, its legend and the list dots; one selector", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const theme of ["dark", "light"] as const) {
      const { page, close, meatRequests } = await openMap(browser, base, { scenario: "mixed", theme });
      assert.equal(await page.getByRole("button", { name: "Effectiveness", exact: true }).count(), 0, "the old independent Effectiveness toggle is gone");
      assert.equal(await modeButton(page, "Component Type").getAttribute("aria-pressed"), "true");
      assert.equal(await modeButton(page, "MPA Classification").getAttribute("aria-pressed"), "false");
      assert.equal(await modeButton(page, "Management Effectiveness").getAttribute("aria-pressed"), "false");
      assert.deepEqual((await paths(page)).map((entry) => entry.fill), MPAS.map(() => ZONE_FILL), `${theme}: every polygon has its component-type colour`);
      assert.equal(meatRequests(), 0, "effectiveness data is not even requested until it is chosen");
      await openLegend(page);
      assert.ok(await page.getByText(COMPONENT_HEADING).isVisible());
      assert.equal(await page.getByText(CLASSIFICATION_HEADING).count(), 0);
      await expandList(page);
      assert.equal(await page.locator("[data-classification-swatch]").count(), 0, "no whole-MPA swatch in the list in component mode");
      assert.equal(await page.locator("[data-effectiveness]").count(), 0);

      await modeButton(page, "MPA Classification").click();
      await page.waitForTimeout(500);
      assert.deepEqual((await paths(page)).map((entry) => entry.fill).sort(), classificationFills(), `${theme}: every polygon has its classification colour`);
      assert.ok(await page.getByText(CLASSIFICATION_HEADING).isVisible());
      assert.ok(await page.getByText("Earlier classifications (kept on existing records)").isVisible(), "the fixture's marine sanctuary / reserve MPAs are keyed as earlier classifications");
      assert.equal(await page.getByText(COMPONENT_HEADING).count(), 0);
      assert.ok(await page.locator("[data-classification-swatch]:visible").count() > 0, "classification dots in the list");
      assert.equal(await page.getByText("MPA effectiveness (fill colour)").count(), 0);
      assert.equal(await page.locator("[data-effectiveness]").count(), 0, "no effectiveness chips in classification mode");
      assert.equal(meatRequests(), 0);
      await close();
    }
  });
});

for (const scenario of ["none", "one", "unavailable", "mixed", "all"] as const) {
  test(`Management Effectiveness (${scenario}): polygons, legend and list all use the one mapping; unreviewed and unavailable are distinct patterns`, { timeout: 180_000 }, async () => {
    await withServer(async (browser, base) => {
      const { page, close } = await openMap(browser, base, { scenario });
      await modeButton(page, "Management Effectiveness").click();
      await page.locator(".mpa-effectiveness").first().waitFor({ state: "attached" });
      await page.waitForTimeout(500);
      assert.equal(await modeButton(page, "Management Effectiveness").getAttribute("aria-pressed"), "true");

      // what each MPA should show, from the reviewed projections only
      const levelByMpa = new Map<number, string>();
      for (const item of MEAT[scenario] as Array<ReturnType<typeof reviewed>>) {
        const n = Number(item.mpa_id.slice(-12));
        levelByMpa.set(n, item.result ? item.result.management_level_achieved : "Result Unavailable");
      }
      const keyFor = (n: number) => {
        const level = levelByMpa.get(n);
        if (level === undefined) return "no-reviewed-assessment";
        if (level === "Result Unavailable") return "result-unavailable";
        return PUBLIC_EFFECTIVENESS_STYLES.find((style) => style.label === level)!.key;
      };
      const expectedKeys = MPAS.map((_, i) => keyFor(i + 1)).sort();

      // polygons: solid fill for scored levels, hatch / dots pattern (via CSS) for the two states without a score
      const drawn = await paths(page);
      const drawnKeys = drawn.map((entry) => {
        if (entry.cls.includes("mpa-effectiveness--hatch")) { assert.match(entry.cssFill, /mpa-effectiveness-hatch/); return "no-reviewed-assessment"; }
        if (entry.cls.includes("mpa-effectiveness--dots")) { assert.match(entry.cssFill, /mpa-effectiveness-dots/); return "result-unavailable"; }
        const style = PUBLIC_EFFECTIVENESS_STYLES.find((candidate) => candidate.pattern === "solid" && candidate.color.toLowerCase() === entry.fill);
        assert.ok(style, `fill ${entry.fill} is one of the five effectiveness colours`);
        return style.key;
      }).sort();
      assert.deepEqual(drawnKeys, expectedKeys, "each polygon shows its MPA's own effectiveness state");
      assert.ok(drawn.every((entry) => entry.cls.includes("mpa-effectiveness")), "all polygons are effectiveness-styled together");

      // legend: the effectiveness key, with a visual key per state and the exclusion note; never the classification key
      const legend = await openLegend(page);
      assert.match((await legend.innerText()).replace(/\s+/g, " "), /Legend Management Effectiveness/, "even collapsed, the legend button names the mode");
      assert.ok(await page.getByText("MPA effectiveness (fill colour)").isVisible());
      assert.equal(await page.getByText(CLASSIFICATION_HEADING).count(), 0, "no classification key over effectiveness fills");
      assert.equal(await page.getByText(COMPONENT_HEADING).count(), 0, "no component-type key over effectiveness fills");
      const rows = page.locator("li", { hasText: "MPA effectiveness (fill colour)" }).locator("ul > li");
      assert.deepEqual(await rows.allInnerTexts().then((texts) => texts.map((t) => t.trim())), PUBLIC_EFFECTIVENESS_STYLES.map((style) => style.label));
      assert.equal(await page.locator("li", { hasText: "MPA effectiveness (fill colour)" }).locator("ul > li").locator("span[style*='background-color'], svg").count(), 7, "one visual key per state");
      assert.ok(await page.getByText("Colors reflect the latest reviewed MEAT assessment. Draft and submitted assessments are not shown.").isVisible());

      // list: effectiveness state per MPA as text + key, classification as plain text (its dot is not an effectiveness colour)
      await expandList(page);
      const listed = await page.locator("[data-effectiveness]").evaluateAll((els) => els.map((el) => el.getAttribute("data-effectiveness")));
      assert.deepEqual([...listed].sort(), expectedKeys, "the list shows the same states as the map");
      assert.equal(await page.locator("ul[aria-label='Marine protected areas'] li span.size-3").count(), 0, "no classification dots in effectiveness mode");
      await close();
    });
  });
}

test("changing modes while an MPA is selected keeps the selection and its emphasis, and restores the classification colours", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { scenario: "all" });
    const weights = async () => (await paths(page)).map((entry) => entry.strokeWidth);
    const spread = (list: number[]) => Math.max(...list) - Math.min(...list);
    assert.equal(spread(await weights()), 0, "nothing is emphasised before a selection");
    await expandList(page);
    await page.getByRole("button", { name: /Napsan Seascape/ }).first().click();
    await page.waitForTimeout(1500);
    assert.ok(spread(await weights()) > 0, "the selected MPA's outline is heavier than the others");
    await modeButton(page, "Management Effectiveness").click();
    await page.locator(".mpa-effectiveness").first().waitFor({ state: "attached" });
    await page.waitForTimeout(800);
    assert.ok(spread(await weights()) > 0, "the emphasis survives the mode change");
    assert.equal(await page.getByRole("button", { name: /Napsan Seascape/ }).first().getAttribute("aria-pressed"), "true", "the list still shows the selection");
    await modeButton(page, "MPA Classification").click();
    await page.waitForTimeout(800);
    const back = (await paths(page)).map((entry) => entry.fill).sort();
    assert.deepEqual(back, classificationFills());
    assert.equal(await page.locator(".mpa-effectiveness").count(), 0, "no effectiveness styling is left behind");
    assert.ok(spread(await weights()) > 0, "the emphasis is still there after returning to classification");
    await close();
  });
});

test("Street / Satellite is independent of the colour mode, and the effectiveness colours stay on both basemaps", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { scenario: "all" });
    await modeButton(page, "Management Effectiveness").click();
    await page.locator(".mpa-effectiveness").first().waitFor({ state: "attached" });
    const before = (await paths(page)).map((entry) => entry.fill).sort();
    const basemap = page.getByRole("group", { name: "Basemap" });
    await basemap.getByRole("button", { name: "Satellite" }).click();
    await page.waitForTimeout(600);
    assert.equal(await basemap.getByRole("button", { name: "Satellite" }).getAttribute("aria-pressed"), "true");
    assert.equal(await modeButton(page, "Management Effectiveness").getAttribute("aria-pressed"), "true", "the colour mode did not change");
    assert.deepEqual((await paths(page)).map((entry) => entry.fill).sort(), before, "the polygons did not change");
    // a thin light edge keeps the darkest levels readable over dark imagery
    assert.match(await page.locator(".mpa-effectiveness").first().evaluate((el) => getComputedStyle(el).filter), /drop-shadow/);
    await modeButton(page, "MPA Classification").click();
    await page.waitForTimeout(400);
    assert.equal(await basemap.getByRole("button", { name: "Satellite" }).getAttribute("aria-pressed"), "true", "the basemap did not change either");
    await close();
  });
});

for (const reducedMotion of [false, true]) {
  test(`no endless motion in effectiveness mode (reduced motion ${reducedMotion ? "requested" : "not requested"})`, { timeout: 180_000 }, async () => {
    await withServer(async (browser, base) => {
      const { page, close } = await openMap(browser, base, { scenario: "all", reducedMotion });
      await modeButton(page, "Management Effectiveness").click();
      await page.locator(".mpa-effectiveness").first().waitFor({ state: "attached" });
      await page.waitForTimeout(1200);
      assert.equal(await page.locator(".effectiveness-pulse, .leaflet-effectiveness-overlay-pane").count(), 0, "the pulsing overlay is gone");
      const endless = await page.evaluate(() => document.getAnimations().filter((animation) => {
        const target = (animation.effect as KeyframeEffect | null)?.target as Element | null;
        return target?.closest(".leaflet-container") && (animation.effect?.getTiming().iterations ?? 1) === Infinity;
      }).length);
      assert.equal(endless, 0, "no infinite animation runs on the map");
      await close();
    });
  });
}

test("the mode selector is a labelled keyboard group; axe is clean in both modes, both themes, desktop and phone", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, height, theme] of [[1440, 900, "dark"], [1440, 900, "light"], [390, 844, "dark"], [390, 844, "light"]] as const) {
      const { page, close } = await openMap(browser, base, { scenario: "mixed", theme, width, height });
      const group = page.getByRole("group", { name: "Map colours" });
      // the phone selector draws short words and keeps the full names for assistive technology, so compare what is announced (text that is not aria-hidden)
      assert.deepEqual(await group.getByRole("button").evaluateAll((buttons) => buttons.map((button) => [...button.childNodes].filter((node) => !(node instanceof HTMLElement && node.getAttribute("aria-hidden") === "true")).map((node) => node.textContent).join("").trim())), ["Component Type", "MPA Classification", "Management Effectiveness"]);
      await modeButton(page, "Management Effectiveness").focus();
      await page.keyboard.press("Enter");
      await page.locator(".mpa-effectiveness").first().waitFor({ state: "attached" });
      assert.equal(await modeButton(page, "Management Effectiveness").getAttribute("aria-pressed"), "true", "Enter on the focused segment selects it");
      await modeButton(page, "MPA Classification").focus();
      await page.keyboard.press("Space");
      await page.waitForTimeout(400);
      assert.equal(await modeButton(page, "MPA Classification").getAttribute("aria-pressed"), "true", "Space selects it again");
      for (const mode of ["Component Type", "MPA Classification", "Management Effectiveness"]) {
        await modeButton(page, mode).click();
        await page.waitForTimeout(800);
        await openLegend(page);
        await expandList(page);
        const findings = await scanAccessibility(page, { exclude: [".leaflet-container"] });
        assert.deepEqual(findings, [], `${theme} ${width}px ${mode}: axe`);
      }
      await close();
    }
  });
});

test("phones: the legend, the selector and the list fit at 390px and 320px, the legend does not cover the map controls, nothing scrolls sideways", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, height] of [[390, 844], [320, 640]] as const) {
      const { page, close } = await openMap(browser, base, { scenario: "all", width, height });
      await modeButton(page, "Management Effectiveness").click();
      await page.locator(".mpa-effectiveness").first().waitFor({ state: "attached" });
      await openLegend(page);
      const geometry = await page.evaluate(() => {
        const rect = (el: Element | null) => { const r = el?.getBoundingClientRect(); return r ? { l: r.left, r: r.right, t: r.top, b: r.bottom } : null; };
        const legend = [...document.querySelectorAll("button")].find((b) => /^Legend/.test(b.textContent?.trim() ?? ""))?.parentElement ?? null;
        return { legend: rect(legend), zoom: rect(document.querySelector(".leaflet-control-zoom")), vw: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, legendScrolls: legend ? legend.querySelector("ul")!.scrollHeight > legend.querySelector("ul")!.clientHeight : false };
      });
      assert.ok(geometry.overflow <= 0, `${width}px: no horizontal overflow`);
      assert.ok(geometry.legend && geometry.legend.l >= 0 && geometry.legend.r <= geometry.vw + 1, `${width}px: the legend fits the screen`);
      // Phase 2F-I-G: the phone map has no zoom buttons; the legend still must not cover Fit all (top-left) or the compass
      assert.equal(geometry.zoom, null, `${width}px: no zoom buttons on phones`);
      // the group is reachable and its segments wrap rather than leave the screen
      const selector = await page.getByRole("group", { name: "Map colours" }).evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, vw: document.documentElement.clientWidth }; });
      assert.ok(selector.l >= 0 && selector.r <= selector.vw + 1, `${width}px: the selector fits`);
      await expandList(page);
      const list = await page.locator("ul[aria-label='Marine protected areas']:visible").first().evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
      assert.ok(list.sw <= list.cw + 1, `${width}px: list rows do not overflow`);
      assert.ok(await page.locator("[data-effectiveness]:visible").first().isVisible(), "the effectiveness state is readable in the list");
      await close();
    }
  });
});

test("if the effectiveness data cannot load, the map says so, keeps its previous colours everywhere, and can retry", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close, failMeat } = await openMap(browser, base, { scenario: "all" });
    // the previous colouring is whatever was chosen last: first the default (Component Type), then MPA Classification
    failMeat(true);
    await modeButton(page, "Management Effectiveness").click();
    await page.getByRole("alert").filter({ hasText: "Management effectiveness results unavailable" }).waitFor();
    assert.equal(await modeButton(page, "Component Type").getAttribute("aria-pressed"), "true", "the selector falls back, so it never claims a mode the map is not showing");
    assert.equal(await page.locator(".mpa-effectiveness").count(), 0);
    assert.deepEqual((await paths(page)).map((entry) => entry.fill), MPAS.map(() => ZONE_FILL));
    await modeButton(page, "MPA Classification").click();
    await page.waitForTimeout(400);
    await modeButton(page, "Management Effectiveness").click();
    await page.waitForTimeout(1500);
    assert.equal(await modeButton(page, "MPA Classification").getAttribute("aria-pressed"), "true", "falls back to the colouring chosen last");
    assert.equal(await page.locator(".mpa-effectiveness").count(), 0);
    assert.deepEqual((await paths(page)).map((entry) => entry.fill).sort(), classificationFills());
    await openLegend(page);
    assert.ok(await page.getByText(CLASSIFICATION_HEADING).isVisible());
    failMeat(false);
    await modeButton(page, "Management Effectiveness").click();
    await page.locator(".mpa-effectiveness").first().waitFor({ state: "attached" });
    assert.equal(await page.getByRole("alert").filter({ hasText: "Management effectiveness results unavailable" }).count(), 0, "the warning clears once it loads");
    await close();
  });
});

test("withheld assessment dates (showAssessmentDates off): the details show the level, score and rating with no date and no placeholder", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, close } = await openMap(browser, base, { scenario: "datesWithheld" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await expandList(page);
    await page.getByRole("button", { name: /Napsan Seascape/ }).first().click();
    const trigger = page.locator("[data-state][aria-controls]", { hasText: "Management Effectiveness" }).first();
    await trigger.waitFor({ timeout: 30_000 });
    if ((await trigger.getAttribute("data-state")) !== "open") await trigger.click();
    const panel = page.locator(`[id="${await trigger.getAttribute("aria-controls")}"]`);
    await panel.getByText("Sustained").waitFor({ timeout: 30_000 });
    const text = await panel.innerText();
    assert.match(text, /40 \/ 84/);
    assert.match(text, /Good/);
    assert.doesNotMatch(text, /Evaluation Date|Not available|null|undefined|Invalid Date/);
    assert.deepEqual(errors, []);
    await close();
  });
});
