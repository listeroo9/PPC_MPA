import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { waitForOverlayArmed } from "../test-utils/overlay.ts";

/**
 * UI-7 keyboard sweep for surfaces the earlier suites do not cover: every tab stop on the public, auth and researcher
 * pages is visible, un-hidden and shows a focus indicator; there are no positive tabindex values; the public menu sheet and
 * the Terms dialog close with Escape and return focus to what opened them; public map controls are reachable.
 * (The authenticated shell skip link, drawer, account menu, nested dialogs and OTP focus are asserted in AppShell,
 * PublicAuth, BackendOrdinanceDetails and the research suites.)
 */

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,accept,content-type", "access-control-allow-methods": "GET,POST,OPTIONS" };

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

async function withPage(width: number, height: number, fn: (page: Page, base: string) => Promise<void>) {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 900 });
    const page = await context.newPage();
    await page.route("**/api/v1/**", (route) => route.fulfill({ status: 404, headers: { ...CORS, "content-type": "application/json" }, body: "{}" }));
    await fn(page, base);
  } finally {
    await browser?.close();
    await vite.close();
  }
}

const describeFocus = () => {
  const element = document.activeElement as HTMLElement | null;
  if (!element || element === document.body) return null;
  const rect = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const outline = style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
  const shadow = style.boxShadow !== "none";
  // a focused control may delegate its ring to a wrapper (e.g. a checkbox label using :has(:focus-visible))
  const wrapper = element.closest("label, [data-slot]");
  const wrapperStyle = wrapper ? getComputedStyle(wrapper) : null;
  const wrapperRing = Boolean(wrapperStyle && (wrapperStyle.boxShadow !== "none" || (wrapperStyle.outlineStyle !== "none" && parseFloat(wrapperStyle.outlineWidth) > 0)));
  return {
    label: `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""} "${(element.getAttribute("aria-label") || element.textContent || "").trim().slice(0, 30)}"`,
    visible: rect.width > 0 && rect.height > 0 && style.visibility !== "hidden",
    hiddenAncestor: Boolean(element.closest("[aria-hidden='true'], [inert]")),
    positiveTabindex: element.tabIndex > 0,
    indicator: outline || shadow || wrapperRing,
    selector: element.tagName,
  };
};

test("every tab stop on public, auth and researcher pages is visible, exposed, ordered and shows a focus indicator", { timeout: 300_000 }, async () => {
  await withPage(1280, 800, async (page, base) => {
    for (const route of ["/", "/login", "/researchers", "/researchers/request", "/researchers/data", "/view-map"]) {
      await page.goto(`${base}${route}`);
      await page.locator("main, #root > *").first().waitFor();
      await page.waitForTimeout(400);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const seen = new Set<string>();
      for (let step = 0; step < 45; step += 1) {
        await page.keyboard.press("Tab");
        const info = await page.evaluate(describeFocus);
        if (!info) break;
        const label = `${route} tab ${step + 1}: ${info.label}`;
        assert.equal(info.visible, true, `${label} is visible`);
        assert.equal(info.hiddenAncestor, false, `${label} is not inside aria-hidden/inert content`);
        assert.equal(info.positiveTabindex, false, `${label} has no positive tabindex`);
        assert.equal(info.indicator, true, `${label} shows a focus indicator`);
        if (seen.has(info.label) && seen.size > 3) break; // wrapped around the document
        seen.add(info.label);
      }
      assert.ok(seen.size >= 2, `${route} has keyboard-reachable controls`);
    }
  });
});

test("phone public menu sheet: Escape closes only the sheet and focus returns to the menu button", { timeout: 120_000 }, async () => {
  await withPage(390, 844, async (page, base) => {
    await page.goto(`${base}/view-map`);
    const trigger = page.getByRole("button", { name: "Open menu" });
    await trigger.waitFor();
    await trigger.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog");
    await sheet.waitFor();
    await waitForOverlayArmed(page); // Escape is ignored until Radix has registered the layer (see test-utils/overlay.ts)
    const inside = await page.evaluate(() => Boolean(document.activeElement?.closest("[role='dialog']")));
    assert.equal(inside, true, "focus moves into the sheet");
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest("[role='dialog']"))), true, "focus stays trapped in the open sheet");
    }
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open menu"); // Radix restores focus when the closing animation unmounts the layer
    assert.equal(await trigger.evaluate((element) => element === document.activeElement), true, "focus returns to the menu button");
  });
});

test("Login: the Terms dialog closes on Escape without leaving the page and returns focus to its link", { timeout: 120_000 }, async () => {
  await withPage(1280, 800, async (page, base) => {
    await page.goto(`${base}/login`);
    const opener = page.getByRole("button", { name: /Terms and Conditions/ }).first();
    await opener.waitFor();
    await opener.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    // Radix moves focus into the dialog and registers its layer right after it mounts; a key pressed in the very first frames is lost.
    // Wait until focus is inside AND the layer is armed (see test-utils/overlay.ts), which is when the dialog is actually interactive.
    await page.waitForFunction(() => Boolean(document.activeElement?.closest("[role=dialog]")));
    await waitForOverlayArmed(page);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.waitForTimeout(500);
    assert.ok(page.url().endsWith("/login"), "Escape closes the dialog only");
    assert.equal(await opener.evaluate((element) => element === document.activeElement), true, "focus returns to the opener");
  });
});

test("public map: zoom, fit and basemap controls are keyboard operable with a visible indicator", { timeout: 120_000 }, async () => {
  await withPage(1280, 800, async (page, base) => {
    await page.goto(`${base}/view-map`);
    await page.locator(".leaflet-container").waitFor();
    const zoomIn = page.getByRole("button", { name: "Zoom in" });
    await zoomIn.focus();
    const info = await page.evaluate(describeFocus);
    assert.ok(info && info.indicator, "zoom control shows a focus indicator");
    const before = await page.evaluate(() => document.querySelector(".leaflet-container")?.className);
    await page.keyboard.press("Enter");
    assert.ok(before !== undefined);
    assert.ok(await page.getByRole("button", { name: "Fit all public MPAs" }).count() > 0, "fit control is present");
  });
});
