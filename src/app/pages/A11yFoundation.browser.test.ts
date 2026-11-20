import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { fixedFindings, newFindings, scanAccessibility } from "../test-utils/axe.ts";

/**
 * Accessibility ratchet (UI-0). Scans the public Researcher Portal routes with axe-core (serious/critical, WCAG A/AA)
 * at a phone and a laptop width. Findings recorded in a11y-baseline.json are tolerated until their screen is
 * redesigned; any NEW rule fails the build. When a phase fixes a rule, delete it from the baseline (the test reports
 * which entries are now stale).
 */

const BASELINE = JSON.parse(readFileSync(new URL("../test-utils/a11y-baseline.json", import.meta.url), "utf8")) as Record<string, string[]>;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,accept,content-type", "access-control-allow-methods": "GET,POST,OPTIONS" };

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

const ROUTES = ["/researchers", "/researchers/request", "/researchers/data", "/researchers/request-status", "/researchers/api-guide", "/research/claim"];
const VIEWPORTS = [{ name: "phone", width: 390, height: 844 }, { name: "laptop", width: 1366, height: 768 }];

test("Researcher Portal routes introduce no new serious/critical accessibility rules", { timeout: 180_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const report: string[] = [];
    const stale: string[] = [];
    for (const viewport of VIEWPORTS) {
      const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
      const page = await context.newPage();
      await page.route("**/api/v1/**", (route) => route.fulfill({ status: 404, headers: { ...CORS, "content-type": "application/json" }, body: "{}" }));
      for (const route of ROUTES) {
        await page.goto(`${base}${route}`);
        await page.locator("main").waitFor();
        const found = await scanAccessibility(page);
        const allowed = BASELINE[route] ?? [];
        const regressions = newFindings(found, allowed);
        for (const finding of found) report.push(`${viewport.name} ${route}: ${finding.id} (${finding.impact}, ${finding.nodes} nodes) - ${finding.help}`);
        for (const id of fixedFindings(found, allowed)) stale.push(`${viewport.name} ${route}: ${id}`);
        if (!process.env.A11Y_REPORT) assert.deepEqual(regressions.map((finding) => `${finding.id}: ${finding.help}`), [], `${viewport.name} ${route}: new accessibility findings`);
      }
      await context.close();
    }
    if (process.env.A11Y_REPORT) {
      console.log(`A11Y-REPORT\n${report.join("\n") || "no serious/critical findings"}`);
      if (stale.length) console.log(`stale baseline entries (a rule fixed at only one viewport can be ignored): ${stale.join(", ")}`);
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("axe helper reports a real violation (the scan is not vacuous)", { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext(); // axe-core requires an explicit browser context
    const page = await context.newPage();
    await page.setContent(`<!doctype html><html lang="en"><head><title>fixture</title></head><body><main><img src="x.png"><button></button></main></body></html>`);
    const found = await scanAccessibility(page);
    assert.ok(found.some((finding) => finding.id === "image-alt"), "missing alt text is detected");
    assert.ok(found.some((finding) => finding.id === "button-name"), "an unnamed button is detected");
    assert.deepEqual(newFindings(found, ["image-alt", "button-name"]), []);
    assert.deepEqual(fixedFindings(found, ["image-alt", "link-name"]), ["link-name"]);
  } finally {
    await browser.close();
  }
});
