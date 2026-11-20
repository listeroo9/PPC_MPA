import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";

/**
 * Researcher Portal on phones: no horizontal overflow in portrait, landscape and at 200%/400% zoom-equivalent widths,
 * and the shell honours the safe-area tokens (simulated by overriding --safe-* because headless Chromium has no notch).
 */

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,accept,content-type", "access-control-allow-methods": "GET,POST,OPTIONS" };

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

const ROUTES = ["/researchers", "/researchers/request", "/researchers/data", "/researchers/request-status", "/researchers/api-guide", "/research/claim"];
const VIEWPORTS = [
  { name: "portrait 390x844", width: 390, height: 844 },
  { name: "small phone 320x568 (400% zoom of 1280)", width: 320, height: 568 },
  { name: "200% zoom of 1280 (640x360)", width: 640, height: 360 },
  { name: "landscape 844x390", width: 844, height: 390 },
  { name: "landscape 667x375", width: 667, height: 375 },
];

test("Researcher routes reflow without horizontal scroll in portrait, landscape and zoomed widths", { timeout: 180_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    for (const viewport of VIEWPORTS) {
      const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
      const page = await context.newPage();
      await page.route("**/api/v1/**", (route) => route.fulfill({ status: 404, headers: { ...CORS, "content-type": "application/json" }, body: "{}" }));
      for (const route of ROUTES) {
        await page.goto(`${base}${route}`);
        await page.locator("main").waitFor();
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 0, `${viewport.name} ${route}: horizontal overflow of ${overflow}px`);
      }
      await context.close();
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("the shell keeps header, content and footer inside simulated notch / home-indicator insets, and is unchanged without them", { timeout: 120_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    // Landscape phone with a 47px top, 34px bottom and 44px side cutout/indicator.
    const context = await browser.newContext({ viewport: { width: 844, height: 390 } });
    const page = await context.newPage();
    await page.route("**/api/v1/**", (route) => route.fulfill({ status: 404, headers: { ...CORS, "content-type": "application/json" }, body: "{}" }));
    await page.goto(`${base}/researchers`);
    await page.locator("main").waitFor();

    // the page plays its opening phase on load; measure the settled layout, not a frame in the middle of it
    await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
    const measure = () => page.evaluate(() => {
      const box = (selector: string) => { const r = document.querySelector(selector)!.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height }; };
      const brand = document.querySelector("header a")!.getBoundingClientRect();
      const footerText = document.querySelector("footer div")!.getBoundingClientRect();
      return { header: box("header"), main: box("main"), footer: box("footer"), brandLeft: brand.left, brandTop: brand.top, footerTextBottom: footerText.bottom, width: window.innerWidth };
    });

    const before = await measure();
    assert.equal(before.header.left, 0);
    assert.equal(before.header.right, before.width, "header spans the full width");

    await page.evaluate(() => {
      const root = document.documentElement.style;
      root.setProperty("--safe-top", "47px"); root.setProperty("--safe-right", "44px"); root.setProperty("--safe-bottom", "34px"); root.setProperty("--safe-left", "44px");
    });
    const after = await measure();
    assert.equal(after.header.left, 0, "header background still bleeds to the left edge");
    assert.equal(after.header.right, after.width, "and the right edge");
    assert.equal(Math.round(after.header.height - before.header.height), 47, "header grows by the top inset");
    assert.ok(after.brandLeft >= 44, `brand clears the left inset (${after.brandLeft})`);
    assert.ok(after.brandTop >= 47, `brand sits below the top inset (${after.brandTop})`);
    assert.ok(after.main.left >= 44 && after.main.right <= after.width - 44, "content stays inside the side insets");
    assert.ok(after.footer.bottom - after.footerTextBottom >= 34, "footer text clears the home indicator");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, "insets do not cause horizontal scroll");
    await context.close();
  } finally {
    await browser?.close();
    await vite.close();
  }
});
