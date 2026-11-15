import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (url: URL) => readFileSync(url, "utf8").replace(/\r\n/g, "\n");
const THEME = read(new URL("../../styles/theme.css", import.meta.url));
const SCROLLBARS = read(new URL("../../styles/scrollbars.css", import.meta.url));
const css = SCROLLBARS.replace(/\/\*[\s\S]*?\*\//g, "");

const channel = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (hex: string) => { const [r, g, b] = rgb(hex).map(channel); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
const contrast = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };
const darkToken = (name: string) => new RegExp(String.raw`:root,\s*\[data-theme="dark"\]\s*\{[\s\S]*?--${name}:\s*([^;]+);`).exec(THEME)![1]!.trim();

test("the semantic scrollbar tokens carry the dark-theme values and the architecture can take a light theme by redefining them", () => {
  assert.equal(darkToken("scrollbar-track"), "transparent", "the track blends with whatever surface it sits on");
  const size = Number(/^(\d+)px$/.exec(darkToken("scrollbar-size"))![1]);
  assert.ok(size >= 8 && size <= 12, `the scrollbar is ${size}px (8-12px, not hairline)`);
  const thumb = darkToken("scrollbar-thumb"); const hover = darkToken("scrollbar-thumb-hover"); const active = darkToken("scrollbar-thumb-active");
  assert.ok(luminance(hover) > luminance(thumb) && luminance(active) > luminance(hover), "hover and active step brighter");
  // the thumb is findable on every surface it can sit on: canvas, card, raised, dialog
  for (const [name, minimum] of [["bg-canvas", 3], ["bg-surface", 3], ["bg-surface-raised", 2.8], ["bg-overlay", 2.4]] as const) {
    assert.ok(contrast(thumb, darkToken(name)) >= minimum, `thumb on ${name}: ${contrast(thumb, darkToken(name)).toFixed(2)}`);
  }
  // no neon / glow / gradient
  assert.equal(/gradient|box-shadow|filter|animation|transition/.test(css), false);
  // the rules reference tokens only: no colour literal anywhere in scrollbars.css
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(css), false, "scrollbars.css contains no colour values, only tokens");
  assert.match(css, /scrollbar-color:\s*var\(--scrollbar-thumb\) var\(--scrollbar-track\)/);
  // a future light theme: the tokens live in the theme block, and the legacy light block already redefines them
  assert.match(THEME, /:root\[data-theme="light"\][\s\S]*--scrollbar-thumb:[\s\S]*--scrollbar-thumb-hover:[\s\S]*--scrollbar-thumb-active:/, "the Light theme block redefines the scrollbar tokens");
  assert.equal(/\.light-app/.test(THEME), false, "no second, legacy light mechanism");
});

test("browser strategy: webkit rules for Chromium/WebKit, standard properties only for Firefox, platform scrollbars on touch and forced colours", () => {
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\) and \(not \(forced-colors: active\)\)/, "one gate: fine pointers, never forced colours");
  assert.match(css, /\*::-webkit-scrollbar \{\s*width: var\(--scrollbar-size\);\s*height: var\(--scrollbar-size\)/);
  assert.match(css, /\*::-webkit-scrollbar-thumb:hover/);
  assert.match(css, /\*::-webkit-scrollbar-thumb:active/);
  assert.match(css, /border: 2px solid transparent;[\s\S]*background-clip: padding-box/, "breathing room without depending on the track colour");
  // Chromium ignores ::-webkit-scrollbar when scrollbar-color is set, so the standard properties are Firefox-only
  const outsideFirefox = css.replace(/@supports \(-moz-appearance: none\) \{[\s\S]*?\n  \}\n/, "");
  assert.equal(/scrollbar-color|scrollbar-width/.test(outsideFirefox), false, "scrollbar-color / scrollbar-width appear only inside @supports (-moz-appearance)");
  assert.match(css, /@supports \(-moz-appearance: none\) \{\s*\* \{\s*scrollbar-color:[^;]+;\s*scrollbar-width: auto;/);
  // the scrollbar layer never touches layout
  assert.equal(/overflow|scrollbar-gutter|bpaddings*:|bmargins*:/.test(css), false, "no overflow, gutter or spacing rules");
});

test("no component styles scrollbars itself: appearance is central; only deliberate hiding and gutters remain", () => {
  const offenders: string[] = [];
  const walk = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) { if (entry.name !== "node_modules") walk(child); continue; }
      if (!/\.(tsx|ts|css)$/.test(entry.name) || /\.test\./.test(entry.name) || entry.name === "scrollbars.css" || entry.name === "theme.css") continue;
      const text = read(child).replace(/\/\*[\s\S]*?\*\//g, "");
      for (const match of text.matchAll(/(::-webkit-scrollbar[a-z-]*|scrollbar-color|scrollbar-width\s*:\s*[a-z]+|\[scrollbar-width:[a-z]+\]|--scrollbar-[a-z-]+\s*:)/g)) {
        const allowed = /scrollbar-width\s*:\s*none|\[scrollbar-width:none\]/.test(match[0]) || (match[0] === "::-webkit-scrollbar" && /\[&::-webkit-scrollbar\]:hidden/.test(text));
        if (!allowed) offenders.push(`${child.pathname.split("/src/")[1]}: ${match[0]}`);
      }
    }
  };
  walk(new URL("../../", import.meta.url));
  // the light map surface (a light panel inside the dark app) re-themes through the TOKENS, never through its own rules
  assert.deepEqual(offenders.filter((entry) => !/globals\.css: --scrollbar-/.test(entry)), [], "scrollbar appearance is owned by styles/scrollbars.css");
});
