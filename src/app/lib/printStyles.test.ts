import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * REPORT-04B: the Analytics & Reports print stylesheet (styles/print.css).
 * Run: node --test --experimental-strip-types src/app/lib/printStyles.test.ts
 */
const read = (url: URL) => readFileSync(url, "utf8").replace(/\r\n/g, "\n");
const PRINT = read(new URL("../../styles/print.css", import.meta.url));
const THEME = read(new URL("../../styles/theme.css", import.meta.url));
const INDEX = read(new URL("../../styles/index.css", import.meta.url));
const uncomment = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const declarations = (block: string) => uncomment(block).split(";").map((line) => line.trim().replace(/\s+/g, " ")).filter(Boolean);

const lightBlock = () => {
  const start = THEME.indexOf(':root[data-theme="light"],\n[data-theme="light"],\n.map-light-surface {');
  assert.ok(start >= 0, "theme.css light block found");
  const open = THEME.indexOf("{", start) + 1;
  return THEME.slice(open, THEME.indexOf("\n}", open));
};
const copiedBlock = () => {
  const match = /\/\* BEGIN light tokens[^*]*\*\/([\s\S]*?)\/\* END light tokens \*\//.exec(PRINT);
  assert.ok(match, "print.css has the copied light token block");
  return match[1];
};

test("the copied light tokens are identical to theme.css's light block (no drift)", () => {
  const light = declarations(lightBlock());
  assert.ok(light.length > 80, `light block has ${light.length} declarations`);
  assert.deepEqual(declarations(copiedBlock()), light);
});

test("every rule is print-only and scoped to Analytics & Reports", () => {
  const css = uncomment(PRINT).trim();
  assert.ok(css.startsWith("@media print {") && css.endsWith("}"), "the whole file is one @media print block");
  const inner = css.slice("@media print {".length, -1);
  assert.doesNotMatch(inner, /@media|@page/, "no nested media or @page rule (an @page rule would apply to every page's printing)");
  const selectors = [...inner.matchAll(/(^|})\s*([^{}]+)\{/g)].map((match) => match[2].trim());
  assert.ok(selectors.length >= 8);
  for (const selector of selectors) {
    for (const part of selector.split(/,(?![^(]*\))/)) {
      assert.match(part.trim(), /^:root\[data-print-scope="reports"\]/, `scoped: ${part.trim()}`);
    }
  }
  assert.doesNotMatch(inner, /backdrop-filter|blur\(/, "no glass rules here (glass.css owns them)");
});

test("print releases the shell, hides the chrome and repeats table headers", () => {
  const css = uncomment(PRINT);
  for (const target of [".mpa-shell", "#app-main"]) assert.ok(css.includes(target), target);
  assert.match(css, /overflow: visible !important/);
  assert.match(css, /height: auto !important/);
  for (const hidden of ['[data-shell="app-header"]', '[data-shell="app-sidebar"]', "[data-sonner-toaster]", '[data-slot="dialog-content"]', '[role="tablist"]', "button"]) {
    assert.ok(css.includes(hidden), `hidden: ${hidden}`);
  }
  assert.match(css, /thead \{ display: table-header-group; \}/);
  assert.match(css, /--bg-surface: #ffffff;/, "white paper surfaces");
});

test("print.css is imported after the theme, light and wallpaper sheets", () => {
  const order = ["theme.css", "glass.css", "light.css", "wallpaper.css", "print.css"].map((name) => INDEX.indexOf(`'./${name}'`));
  assert.ok(order.every((index) => index >= 0), "all imported");
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});
