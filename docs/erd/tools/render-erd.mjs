import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
const root = process.argv[2], prevDir = process.argv[3], only = process.argv[4] ? new RegExp(process.argv[4]) : null;
const src = process.env.ERD_SRC || join(root, "docs/erd"), out = join(src, "rendered");
const { chromium } = createRequire(join(root, "package.json"))("playwright");
for (const d of ["", "png", "png-google-docs"]) mkdirSync(join(out, d), { recursive: true });
mkdirSync(prevDir, { recursive: true });
const browser = await chromium.launch();
const open = async (scale) => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1200 }, deviceScaleFactor: scale });
  await page.setContent(`<!doctype html><html><body style="background:#fff;margin:0"><div id="out"></div><script src="https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js"></script></body></html>`);
  await page.waitForFunction(() => window.mermaid !== undefined, null, { timeout: 60000 });
  await page.evaluate(() => window.mermaid.initialize({ startOnLoad: false, securityLevel: "strict", maxTextSize: 2000000, maxEdges: 5000 }));
  return page;
};
const draw = (page, text, id) => page.evaluate(async ({ text, id }) => {
  await window.mermaid.parse(text);
  const { svg } = await window.mermaid.render(id, text);
  const holder = document.getElementById("out");
  holder.innerHTML = svg;
  const el = holder.querySelector("svg"), box = el.viewBox.baseVal;
  el.style.width = `${box.width}px`; el.style.maxWidth = "none"; el.style.height = `${box.height}px`;
  const ents = holder.querySelectorAll("g.er.entityBox, g[id^='entity-']").length;
  const rels = holder.querySelectorAll("path.er.relationshipLine, path.relationshipLine").length;
  return { svg: holder.innerHTML.replace(/<br>/g, "<br/>").replace(/&nbsp;/g, "&#160;"), w: box.width, h: box.height, ents, rels };
}, { text, id });
const files = readdirSync(src).filter((f) => f.endsWith(".mmd") && (!only || only.test(f))).sort();
for (const f of files) {
  const base = f.replace(/\.mmd$/, ""), text = readFileSync(join(src, f), "utf8"), id = "d" + base.replace(/[^a-z0-9]/gi, "");
  const p1 = await open(1);
  const r = await draw(p1, text, id);
  writeFileSync(join(out, base + ".svg"), r.svg);
  await p1.setViewportSize({ width: Math.ceil(r.w), height: 1200 });
  await p1.locator("#out svg").screenshot({ path: join(prevDir, base + ".png") });
  await p1.close();
  const big = Math.min(4, 16000 / r.w, 16000 / r.h, Math.sqrt(150e6 / (r.w * r.h)));
  const pb = await open(big); await draw(pb, text, id);
  await pb.setViewportSize({ width: Math.ceil(r.w), height: 1200 });
  await pb.locator("#out svg").screenshot({ path: join(out, "png", base + ".png") }); await pb.close();
  const gd = Math.min(4, Math.sqrt(23.95e6 / (r.w * r.h)));
  const pg = await open(gd); await draw(pg, text, id);
  await pg.setViewportSize({ width: Math.ceil(r.w), height: 1200 });
  await pg.locator("#out svg").screenshot({ path: join(out, "png-google-docs", base + ".png") }); await pg.close();
  console.log(`${base} svg=${Math.round(r.w)}x${Math.round(r.h)} entities=${r.ents} lines=${r.rels} pngScale=${big.toFixed(2)} gdocsScale=${gd.toFixed(3)}`);
}
await browser.close();
