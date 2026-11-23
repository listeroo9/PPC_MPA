import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (url: URL) => readFileSync(url, "utf8").replace(/\r\n/g, "\n");
const GLASS = read(new URL("../../styles/glass.css", import.meta.url));
const css = GLASS.replace(/\/\*[\s\S]*?\*\//g, "");
const THEME = read(new URL("../../styles/theme.css", import.meta.url));

const hex = (name: string) => {
  const value = new RegExp(String.raw`--${name}:\s*(#[0-9a-fA-F]{6})`).exec(THEME)![1];
  return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
};
const channel = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const luminance = ([r, g, b]: number[]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a: number[], b: number[]) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const token = (name: string) => /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(new RegExp(String.raw`--${name}:\s*(rgba\([^)]*\))`).exec(css)![1])!;

test("exactly three variants, each with a blur token in range and an opaque fallback token", () => {
  const variants = [...css.matchAll(/^\s*\.(glass-[a-z]+) \{/gm)].map((m) => m[1]);
  assert.deepEqual(variants, ["glass-soft", "glass-strong", "glass-overlay"]);
  const blur = (name: string) => Number(new RegExp(String.raw`--glass-${name}-blur:\s*(\d+)px`).exec(css)![1]);
  assert.ok(blur("soft") >= 4 && blur("soft") <= 6, `soft ${blur("soft")}px`);
  assert.ok(blur("strong") >= 6 && blur("strong") <= 8, `strong ${blur("strong")}px`);
  assert.ok(blur("overlay") <= 6, `overlay ${blur("overlay")}px`);
  for (const name of ["soft", "strong", "overlay"]) {
    assert.ok(blur(name) <= 10, "hard upper limit is 10px");
    assert.match(css, new RegExp(String.raw`--glass-${name}-solid:\s*#[0-9a-fA-F]{6}`), `${name} has an opaque fallback colour`);
    assert.match(css, new RegExp(String.raw`--glass-${name}-fill:\s*rgba\(`));
  }
  assert.equal(/blur\(\s*(1[1-9]|[2-9]\d)px/.test(css), false, "no literal blur over 10px");
  assert.equal(/glow|neon|gradient|drop-shadow/.test(css), false, "no glow, neon or gradient");
});

test("the base declaration is the solid surface; translucency and blur exist only inside @supports (backdrop-filter)", () => {
  const supportsAt = css.indexOf("@supports");
  assert.ok(supportsAt > 0);
  const beforeSupports = css.slice(css.indexOf("@layer components"), supportsAt);
  assert.match(beforeSupports, /background-color:\s*var\(--glass-solid\)/, "without backdrop-filter the surface is the opaque colour");
  assert.equal(/backdrop-filter|var\(--glass-fill\)/.test(beforeSupports.replace(/--glass-fill:\s*var\(--glass-[a-z]+-fill\);/g, "")), false, "no blur or translucent fill outside @supports");
  const supportsBlock = css.slice(supportsAt, css.indexOf("/* 3."));
  assert.match(supportsBlock, /backdrop-filter:\s*blur\(var\(--glass-blur\)\)/);
  assert.match(supportsBlock, /background-color:\s*var\(--glass-fill\)/);
});

test("reduced transparency, forced colours, coarse pointers and maps inside the surface all fall back to opaque or near-opaque without blur", () => {
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\), \(forced-colors: active\)\s*\{[^@]*background-color:\s*var\(--glass-solid\);[^@]*backdrop-filter:\s*none/);
  assert.match(css, /@media \(pointer: coarse\), \(max-width: 639px\)\s*\{[^@]*background-color:\s*var\(--glass-lite\);[^@]*backdrop-filter:\s*none/);
  assert.match(css, /:has\(\.leaflet-container\)\s*\{[^}]*background-color:\s*var\(--glass-solid\);[^}]*backdrop-filter:\s*none/);
  for (const name of ["soft", "strong", "overlay"]) {
    const alpha = Number(/rgba\(\d+, \d+, \d+, ([\d.]+)\)/.exec(new RegExp(String.raw`--glass-${name}-lite:\s*(rgba\([^)]*\))`).exec(css)![1])![1]);
    assert.ok(alpha >= 0.94, `${name}: the phone/touch fill is ${alpha} (>= 94% opaque)`);
  }
  assert.ok(Number(token("glass-overlay-fill")[4]) >= 0.94, "the dialog surface is at least 94% opaque everywhere");
});

test("text stays readable on every variant even over a white backdrop (the worst case), and on the opaque fallback", () => {
  for (const name of ["soft", "strong", "overlay"]) {
    const [, r, g, b, a] = token(`glass-${name}-fill`).map(Number);
    const overWhite = [r, g, b].map((c) => Math.round(c * a + 255 * (1 - a)));
    for (const text of ["text-primary", "text-secondary"]) assert.ok(contrast(hex(text), overWhite) >= 4.5, `${text} on ${name} over white: ${contrast(hex(text), overWhite).toFixed(2)}`);
    const solid = /--glass-[a-z]+-solid:\s*(#[0-9a-fA-F]{6})/.exec(css.slice(css.indexOf(`--glass-${name}-solid`)))![1];
    const solidRgb = [1, 3, 5].map((i) => parseInt(solid.slice(i, i + 2), 16));
    for (const text of ["text-primary", "text-secondary", "text-muted"]) assert.ok(contrast(hex(text), solidRgb) >= 4.5, `${text} on the ${name} fallback: ${contrast(hex(text), solidRgb).toFixed(2)}`);
  }
});

test("guardrails: blur lives only in glass.css, and glass is never put on dense data, form or navigation components", () => {
  const files: Array<[string, string]> = [];
  const walk = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) { if (entry.name !== "node_modules") walk(child); }
      else if (/\.(tsx|css)$/.test(entry.name) && !/\.test\./.test(entry.name)) files.push([child.pathname, read(child)]);
    }
  };
  walk(new URL("../../", import.meta.url));
  for (const [path, text] of files) {
    if (path.endsWith("/styles/glass.css")) continue;
    const stripped = text.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(/backdrop-blur|backdrop-filter|backdrop-saturate/.test(stripped), false, `${path}: blur belongs in glass.css (use glass-soft/strong/overlay)`);
  }
  const used = files.filter(([path, text]) => /\bglass-(soft|strong|overlay)\b/.test(text) && !path.endsWith(".css")).map(([path]) => path.split("/src/app/")[1] ?? path).sort();
  assert.deepEqual(used, ["components/MapView.tsx", "components/NorthArrow.tsx", "components/landing/ProgramSections.tsx", "components/ui/dialog.tsx", "pages/Landing.tsx", "pages/ResearcherPortal.tsx"], "the migrated surfaces are an explicit short list");
  for (const dense of ["components/ds/DataTable.tsx", "components/ui/input.tsx", "components/ui/select.tsx", "components/ui/textarea.tsx", "layouts/shell/SidebarNav.tsx"]) {
    assert.equal(/glass-/.test(read(new URL(`../${dense}`, import.meta.url))), false, `${dense} stays solid`);
  }
});

test("depth surfaces over the marine wallpaper (app chrome and [data-glass-depth]): own blur and fill budgets, an opaque fallback, and never a fourth .glass-* class", () => {
  const blur = (name: string) => Number(new RegExp(String.raw`--glass-${name}-blur:\s*(\d+)px`).exec(css)![1]);
  assert.ok(blur("shell") >= 4 && blur("shell") <= 8, `shell chrome blur ${blur("shell")}px`);
  assert.ok(blur("depth") >= 4 && blur("depth") <= 6, `depth blur ${blur("depth")}px`);
  for (const name of ["shell", "depth"]) {
    assert.match(css, new RegExp(String.raw`--glass-${name}-solid:\s*#[0-9a-fA-F]{6}`), `${name} has an opaque fallback colour`);
    const lite = Number(/rgba\(\d+, \d+, \d+, ([\d.]+)\)/.exec(new RegExp(String.raw`--glass-${name}-lite:\s*(rgba\([^)]*\))`).exec(css)![1])![1]);
    assert.ok(lite >= 0.94, `${name}: the phone/touch fill is ${lite} (>= 94% opaque)`);
    // a readability floor: translucent enough to show the waves, never a transparent text panel (text contrast is asserted from rendered pixels in Wallpaper.browser.test)
    for (const block of [css.slice(0, css.indexOf(':root[data-theme="light"]')), css.slice(css.indexOf(':root[data-theme="light"]'))]) {
      const fill = Number(/rgba\(\d+, \d+, \d+, ([\d.]+)\)/.exec(new RegExp(String.raw`--glass-${name}-fill:\s*(rgba\([^)]*\))`).exec(block)![1])![1]);
      assert.ok(fill >= 0.45 && fill <= 0.8, `${name} fill ${fill} is translucent but never a transparent text panel`);
    }
  }
  assert.deepEqual([...css.matchAll(/^\s*\.(glass-[a-z]+) \{/gm)].map((m) => m[1]), ["glass-soft", "glass-strong", "glass-overlay"], "still exactly three .glass-* variants");
  // the depth hook is used by exactly the page-header band and the metric strip; dense data, forms and navigation stay solid
  const used: string[] = [];
  const walk = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) { if (entry.name !== "node_modules") walk(child); }
      else if (/\.tsx$/.test(entry.name) && !/\.test\./.test(entry.name) && /data-glass-depth/.test(read(child))) used.push(child.pathname.split("/src/app/")[1] ?? child.pathname);
    }
  };
  walk(new URL("../", import.meta.url));
  assert.deepEqual(used.sort(), ["components/ds/PageHeader.tsx", "components/ds/Stat.tsx"]);
  for (const dense of ["components/ds/DataTable.tsx", "components/ui/input.tsx", "components/ui/select.tsx", "components/ui/textarea.tsx", "components/ui/dialog.tsx", "components/ui/sheet.tsx", "layouts/shell/SidebarNav.tsx"]) {
    assert.equal(/data-glass-depth/.test(read(new URL(`../${dense}`, import.meta.url))), false, `${dense} is not a depth surface`);
  }
});

test("Phase 2F-I-G map-control glass: an attribute hook for small phone map chips, translucent but readable over white and black, opaque when transparency is reduced", () => {
  const start = css.indexOf("--glass-mapctl-fill");
  assert.ok(start > 0, "the map-control tokens exist");
  const blocks = [...css.matchAll(/\[data-theme="(dark|light)"\]\s*\{([^}]*--glass-mapctl-fill[^}]*)\}/g)];
  assert.equal(blocks.length >= 2, true, "dark and light both define the map-control tokens");
  const worst = (rgba: string, backdrop: number[]) => {
    const m = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(rgba)!;
    const a = Number(m[4]);
    return [1, 2, 3].map((i) => Math.round(Number(m[i]) * a + backdrop[i - 1] * (1 - a)));
  };
  const seen = new Set<string>();
  for (const [, theme, body] of blocks) {
    seen.add(theme);
    const fill = /--glass-mapctl-fill:\s*(rgba\([^)]*\))/.exec(body)![1];
    const alpha = Number(/, ([\d.]+)\)/.exec(fill)![1]);
    assert.ok(alpha >= 0.6 && alpha <= 0.85, `${theme}: fill ${alpha} is translucent yet never a transparent text surface`);
    assert.ok(Number(/--glass-mapctl-blur:\s*(\d+)px/.exec(body)![1]) <= 6, `${theme}: the blur stays small`);
    assert.match(body, /--glass-mapctl-solid:\s*#[0-9a-fA-F]{6}/, `${theme}: opaque fallback colour`);
    // the worst backdrop for each theme's text: white behind dark glass (white text), black behind light glass (dark text)
    if (theme === "dark") assert.ok(contrast([255, 255, 255], worst(fill, [255, 255, 255])) >= 4.5, `dark glass over white: ${contrast([255, 255, 255], worst(fill, [255, 255, 255])).toFixed(2)}`);
    else assert.ok(contrast([15, 42, 60], worst(fill, [0, 0, 0])) >= 4.5, `light glass over black: ${contrast([15, 42, 60], worst(fill, [0, 0, 0])).toFixed(2)}`);
  }
  assert.deepEqual([...seen].sort(), ["dark", "light"]);
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\), \(forced-colors: active\) \{\s*\[data-glass-map-control\][\s\S]*?backdrop-filter: none/, "reduced transparency and forced colours fall back to the opaque surface");
  assert.deepEqual([...css.matchAll(/^\s*\.(glass-[a-z]+) \{/gm)].map((m) => m[1]), ["glass-soft", "glass-strong", "glass-overlay"], "still exactly three .glass-* variants");
  // used only by the phone Fit all and the closed Legend button
  const used: string[] = [];
  const walk = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) { if (entry.name !== "node_modules") walk(child); }
      else if (/\.tsx$/.test(entry.name) && !/\.test\./.test(entry.name) && /data-glass-map-control/.test(read(child))) used.push(child.pathname.split("/src/app/")[1] ?? child.pathname);
    }
  };
  walk(new URL("../", import.meta.url));
  assert.deepEqual(used.sort(), ["components/spatial/MapLegend.tsx", "pages/PublicMapViewer.tsx"]);
});
