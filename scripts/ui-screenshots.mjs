#!/usr/bin/env node
/**
 * UI validation harness (UI-0). Screenshots routes at several viewports and optionally runs axe-core, for manual
 * before/after review of design changes. Read-only: it only loads pages.
 *
 *   node scripts/ui-screenshots.mjs --base http://127.0.0.1:5174 --out ./shots --preset researcher
 *   node scripts/ui-screenshots.mjs --base http://127.0.0.1:5174 --out ./shots --preset admin --admin-refresh ./admin_session.txt --axe
 *
 * Options
 *   --base URL            running Vite dev server (the app must be able to reach its API for admin/public data)
 *   --out DIR             output directory (PNG files + axe.json)
 *   --preset NAME         public | researcher | admin | all   (default: researcher)
 *   --viewports LIST      comma separated widths (default 360,768,1366,1440); heights follow a device table
 *   --admin-refresh FILE  file whose FIRST line is an Admin refresh token (admin preset only; read, never printed)
 *   --axe                 also run axe-core (WCAG A/AA, serious+critical) and write axe.json
 *   --full                full-page screenshots (default: viewport only)
 */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(new URL("../package.json", import.meta.url));
const { chromium } = require("playwright");

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback; };

const base = (option("base", "http://127.0.0.1:5174")).replace(/\/+$/, "");
const out = option("out", "./ui-shots");
const preset = option("preset", "researcher");
const widths = option("viewports", "360,768,1366,1440").split(",").map(Number);
const HEIGHTS = { 360: 800, 390: 844, 768: 1024, 1024: 768, 1280: 720, 1366: 768, 1440: 900, 1920: 1080 };

const ROUTES = {
  public: ["/", "/login", "/view-map"],
  researcher: ["/researchers", "/researchers/request", "/researchers/data", "/research/claim"],
  admin: ["/dashboard", "/dashboard/map", "/dashboard/ecosystem", "/dashboard/effectiveness", "/dashboard/ordinances", "/dashboard/admin-approvals",
    "/dashboard/research-data-requests", "/dashboard/research-api-access", "/dashboard/notifications", "/dashboard/system-settings", "/dashboard/profile"],
};
const presets = preset === "all" ? ["public", "researcher", "admin"] : [preset];

let refreshToken = null;
if (presets.includes("admin")) {
  const file = option("admin-refresh", null);
  if (!file) throw new Error("--admin-refresh FILE is required for the admin preset");
  refreshToken = readFileSync(file, "utf8").split("\n")[0].trim();
}

mkdirSync(out, { recursive: true });
const slug = (route) => (route === "/" ? "home" : route.replace(/^\//, "").replace(/[^a-z0-9]+/gi, "-"));
const results = [];
let AxeBuilder = null;
if (flag("axe")) AxeBuilder = require("@axe-core/playwright").default ?? require("@axe-core/playwright").AxeBuilder;

const browser = await chromium.launch({ headless: true });
try {
  for (const name of presets) {
    for (const width of widths) {
      const context = await browser.newContext({ viewport: { width, height: HEIGHTS[width] ?? 800 }, deviceScaleFactor: 1 });
      if (name === "admin") await context.addInitScript((token) => { try { sessionStorage.setItem("mpa_auth_refresh", token); } catch {} }, refreshToken);
      const page = await context.newPage();
      let started = false;
      for (const route of ROUTES[name]) {
        const file = `${name}-${slug(route)}-${width}.png`;
        try {
          if (name === "admin" && started) {
            // The Admin refresh token rotates on first use, so after the first load we navigate inside the SPA.
            await page.evaluate((target) => { history.pushState({}, "", target); window.dispatchEvent(new PopStateEvent("popstate")); }, route);
          } else {
            await page.goto(`${base}${route}`, { waitUntil: "domcontentloaded", timeout: 30000 });
            if (name === "admin") started = true;
          }
          await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
          await page.waitForTimeout(600);
          await page.screenshot({ path: join(out, file), fullPage: flag("full") });
          const entry = { preset: name, route, width, file, url: page.url().replace(base, "") };
          if (AxeBuilder) {
            const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
            entry.axe = violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length }));
          }
          results.push(entry);
          console.log(`ok   ${file}${entry.axe ? `  axe: ${entry.axe.map((v) => `${v.id}x${v.nodes}`).join(", ") || "none"}` : ""}${entry.url !== route ? `  (landed on ${entry.url})` : ""}`);
        } catch (error) {
          results.push({ preset: name, route, width, file, error: String(error).split("\n")[0] });
          console.log(`FAIL ${file}  ${String(error).split("\n")[0]}`);
        }
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}
writeFileSync(join(out, "axe.json"), JSON.stringify(results, null, 2));
console.log(`wrote ${results.length} entries to ${join(out, "axe.json")}`);
