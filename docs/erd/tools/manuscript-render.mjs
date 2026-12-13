// Convert docs/erd/manuscript/*.svg to 300-dpi PNGs (at the SVG's natural point size) with the project's Playwright Chromium.
// Usage (repository root): node docs/erd/tools/manuscript-render.mjs . [filenameRegex]
import { createRequire } from "node:module";
import { readFileSync, readdirSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
const root = resolve(process.argv[2] || "."), only = process.argv[3] ? new RegExp(process.argv[3]) : null;
const dir = join(root, "docs/erd/manuscript"), out = join(dir, "png");
mkdirSync(out, { recursive: true });
const { chromium } = createRequire(join(root, "package.json"))("playwright");
const SCALE = 300 / 72; // 1 SVG unit = 1 pt -> 300 dpi
const browser = await chromium.launch();
for (const f of readdirSync(dir).filter((f) => f.endsWith(".svg") && (!only || only.test(f))).sort()) {
  const svg = readFileSync(join(dir, f), "utf8");
  const [, w, h] = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/).map(Number);
  const page = await browser.newPage({ viewport: { width: Math.ceil(w), height: Math.ceil(h) }, deviceScaleFactor: SCALE });
  const sized = svg.replace(/width="[\d.]+pt" height="[\d.]+pt"/, `width="${w}" height="${h}"`);
  await page.setContent(`<!doctype html><html><body style="margin:0;background:#fff">${sized}</body></html>`);
  await page.locator("svg").screenshot({ path: join(out, f.replace(/\.svg$/, ".png")) });
  await page.close();
  console.log(f, `${Math.round(w * SCALE)}x${Math.round(h * SCALE)}`);
}
await browser.close();
