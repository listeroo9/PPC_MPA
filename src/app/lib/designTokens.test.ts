import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * UI-0 guardrail: the dark token layer in src/styles/theme.css is the single source of truth. These tests parse it and
 * assert (1) the theme architecture, (2) WCAG contrast of every text/background and non-text pair that components use.
 */

const THEME = readFileSync(new URL("../../styles/theme.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const FONTS = readFileSync(new URL("../../styles/fonts.css", import.meta.url), "utf8");
const GLOBALS = readFileSync(new URL("../../styles/globals.css", import.meta.url), "utf8");
const INDEX_HTML = readFileSync(new URL("../../../index.html", import.meta.url), "utf8");

function darkBlock(): string {
  const start = THEME.indexOf(':root,\n:root[data-theme="dark"] {');
  assert.ok(start >= 0, 'theme.css defines the ":root, :root[data-theme=\\"dark\\"]" token block');
  const end = THEME.indexOf("\n}\n", start);
  return THEME.slice(start, end);
}

const tokens = new Map<string, string>();
for (const match of darkBlock().matchAll(/^\s*(--[a-z0-9-]+):\s*([^;]+);/gm)) tokens.set(match[1], match[2].trim());

function resolve(name: string, seen: string[] = []): string {
  assert.ok(!seen.includes(name), `circular token ${[...seen, name].join(" -> ")}`);
  const value = tokens.get(name);
  assert.ok(value !== undefined, `token ${name} is defined`);
  const alias = /^var\((--[a-z0-9-]+)\)$/.exec(value);
  return alias ? resolve(alias[1], [...seen, name]) : value;
}

type Rgba = [number, number, number, number];
function parse(color: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) return [parseInt(hex[1].slice(0, 2), 16), parseInt(hex[1].slice(2, 4), 16), parseInt(hex[1].slice(4, 6), 16), 1];
  const rgba = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(color);
  assert.ok(rgba, `cannot parse colour ${color}`);
  return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), rgba[4] === undefined ? 1 : Number(rgba[4])];
}
const over = (top: Rgba, bottom: Rgba): Rgba => [0, 1, 2].map((i) => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1) as Rgba;
function luminance([r, g, b]: Rgba): number {
  const f = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(fgName: string, bgNames: string[]): number {
  // bgNames are layered bottom -> top (e.g. canvas, then a translucent tint)
  let bg = parse(resolve(bgNames[0]));
  for (const name of bgNames.slice(1)) bg = over(parse(resolve(name)), bg);
  const fg = over(parse(resolve(fgName)), bg);
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}
function atLeast(ratio: number, minimum: number, label: string) {
  assert.ok(ratio >= minimum, `${label}: contrast ${ratio.toFixed(2)}:1 is below ${minimum}:1`);
}

test("theme architecture: data-theme is authoritative, tokens are the source, no contradictory .dark token block", () => {
  assert.match(INDEX_HTML, /<html[^>]*data-theme="dark"/);
  assert.ok(THEME.includes(':root[data-theme="dark"]'));
  assert.equal(/^\.dark\s*\{/m.test(THEME), false, "the unused neutral-grey .dark token block is gone");
  assert.ok(THEME.includes('/* Future Light theme'), "the future [data-theme=light] block has a documented placeholder");
  assert.equal(/^:root\[data-theme="light"\]\s*\{/m.test(THEME.replace(/\/\*[\s\S]*?\*\//g, "")), false, "Light mode is not implemented yet (only the commented placeholder exists)");
  for (const name of [
    "--bg-canvas", "--bg-surface", "--bg-surface-raised", "--bg-overlay", "--border-subtle", "--border-control", "--text-primary", "--text-secondary",
    "--text-muted", "--brand", "--brand-fg", "--brand-text", "--hover-bg", "--selected-bg", "--focus-ring", "--success", "--warning", "--danger", "--info",
    "--danger-solid", "--disabled-fg", "--map-panel-bg", "--chart-1", "--chart-5", "--shadow-1", "--shadow-3", "--font-ui", "--radius",
  ]) assert.ok(tokens.has(name), `${name} is defined`);
  // legacy names stay as ALIASES so the .mpa-shell compatibility overrides keep working
  for (const [legacy, target] of [["--app-bg", "--bg-canvas"], ["--surface-1", "--bg-surface"], ["--surface-2", "--bg-surface-raised"], ["--surface-3", "--bg-overlay"], ["--background", "--bg-canvas"], ["--card", "--bg-surface"], ["--ring", "--focus-ring"], ["--primary", "--brand"]]) {
    assert.equal(tokens.get(legacy), `var(${target})`, `${legacy} aliases ${target}`);
  }
  // themed utilities are exposed through @theme
  for (const utility of ["--color-surface:", "--color-fg-muted:", "--color-line-strong:", "--color-success-bg:", "--color-danger-solid:", "--font-sans:"]) assert.ok(THEME.includes(utility), `@theme exposes ${utility}`);
});

test("fonts are self-hosted: Source Sans 3 is the UI font and nothing is loaded from a third party", () => {
  assert.match(FONTS, /@import\s+'@fontsource-variable\/source-sans-3\/wght\.css'/);
  assert.match(tokens.get("--font-ui") ?? "", /^'Source Sans 3 Variable'/);
  for (const text of [THEME, GLOBALS, FONTS]) assert.equal(/fonts\.googleapis|fonts\.gstatic|@import\s+url\(/.test(text), false, "no external font/stylesheet import");
  assert.equal(/Manrope|Avenir Next/.test(THEME + GLOBALS), false, "the old font stacks are gone");
  assert.match(THEME, /font-family:\s*var\(--font-ui\)/);
});

test("text on every surface meets 4.5:1", () => {
  for (const surface of ["--bg-canvas", "--bg-surface", "--bg-surface-raised", "--bg-overlay"]) {
    for (const text of ["--text-primary", "--text-secondary", "--text-muted", "--brand-text"]) atLeast(contrast(text, [surface]), 4.5, `${text} on ${surface}`);
  }
  for (const text of ["--text-primary", "--text-secondary", "--text-muted", "--brand-text"]) {
    atLeast(contrast(text, ["--bg-surface", "--selected-bg"]), 4.5, `${text} on selected row`);
    atLeast(contrast(text, ["--bg-surface", "--hover-bg"]), 4.5, `${text} on hovered row`);
    atLeast(contrast(text, ["--bg-canvas", "--map-panel-bg"]), 4.5, `${text} on map panel`);
  }
  atLeast(contrast("--text-primary", ["--bg-hover-solid"]), 4.5, "text on solid hover surface");
});

test("status colours meet 4.5:1 as text on surfaces and on their own tinted background", () => {
  for (const status of ["success", "warning", "danger", "info"]) {
    for (const surface of ["--bg-canvas", "--bg-surface", "--bg-surface-raised", "--bg-overlay"]) atLeast(contrast(`--${status}`, [surface]), 4.5, `${status} on ${surface}`);
    atLeast(contrast(`--${status}`, ["--bg-surface", `--${status}-bg`]), 4.5, `${status} badge text on its tint`);
    atLeast(contrast(`--${status}`, ["--bg-overlay", `--${status}-bg`]), 4.5, `${status} badge text on its tint over overlay`);
  }
  atLeast(contrast("--text-muted", ["--bg-surface-raised"]), 4.5, "muted badge text");
  atLeast(contrast("--text-secondary", ["--bg-surface"]), 4.5, "neutral badge text");
});

test("buttons: brand and destructive fills carry readable text", () => {
  atLeast(contrast("--brand-fg", ["--brand"]), 4.5, "primary button text");
  atLeast(contrast("--danger-solid-fg", ["--danger-solid"]), 4.5, "destructive button text");
  atLeast(contrast("--destructive", ["--bg-surface"]), 4.5, "destructive text on surface (--destructive is used as text)");
});

test("non-text UI meets 3:1: control borders, focus ring, brand fill, chart colours", () => {
  for (const surface of ["--bg-surface", "--bg-surface-raised"]) atLeast(contrast("--border-control", [surface]), 3, `control border on ${surface}`);
  for (const surface of ["--bg-canvas", "--bg-surface", "--bg-surface-raised", "--bg-overlay"]) {
    atLeast(contrast("--focus-ring", [surface]), 3, `focus ring on ${surface}`);
    atLeast(contrast("--brand", [surface]), 3, `brand fill on ${surface}`);
  }
  for (const chart of ["--chart-1", "--chart-2", "--chart-3", "--chart-4", "--chart-5"]) atLeast(contrast(chart, ["--bg-surface"]), 3, `${chart} on surface`);
});

test("global accessibility foundations are present: focus fallback, reduced motion, tabular numerals", () => {
  assert.match(THEME, /:where\([^)]*\):focus-visible\s*\{\s*outline:\s*2px solid var\(--focus-ring\)/);
  assert.match(THEME, /@media \(prefers-reduced-motion: reduce\)[\s\S]*transition-duration:\s*0\.01ms/);
  assert.match(THEME, /td,\s*th\s*\{\s*font-variant-numeric:\s*tabular-nums/);
});

test("UI-7: placeholders, disabled controls and the disabled-label token stay readable", () => {
  // Placeholder text uses --muted-foreground (= --text-muted) on the input fill and on raised surfaces.
  for (const surface of ["--bg-surface", "--bg-surface-raised", "--bg-overlay"]) atLeast(contrast("--muted-foreground", [surface]), 4.5, `placeholder on ${surface}`);
  // Disabled buttons use --text-muted on --bg-surface-raised (opacity 100%), so they read as inactive without being illegible.
  atLeast(contrast("--text-muted", ["--bg-surface-raised"]), 4.5, "disabled button label");
  // --disabled-fg is only used for deliberately unavailable labels; WCAG exempts it but it must stay perceivable (3:1) and distinct from muted.
  for (const surface of ["--bg-surface", "--bg-surface-raised"]) atLeast(contrast("--disabled-fg", [surface]), 3, `disabled label on ${surface}`);
  assert.notEqual(resolve("--disabled-fg"), resolve("--text-muted"), "disabled labels are visibly dimmer than muted text");
  // Links, selected rows, alerts (status text on its tint over surface and overlay) are covered above; the focus ring on tinted rows:
  atLeast(contrast("--focus-ring", ["--bg-surface", "--selected-bg"]), 3, "focus ring on a selected row");
  atLeast(contrast("--focus-ring", ["--bg-surface", "--hover-bg"]), 3, "focus ring on a hovered row");
  atLeast(contrast("--brand-text", ["--bg-surface", "--selected-bg"]), 4.5, "link text on a selected row");
});
