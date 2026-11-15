import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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
  const start = THEME.indexOf(':root,\n[data-theme="dark"] {');
  assert.ok(start >= 0, 'theme.css defines the ":root, [data-theme=\\"dark\\"]" token block');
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
  assert.ok(THEME.includes('[data-theme="dark"]'));
  assert.equal(/^\.dark\s*\{/m.test(THEME), false, "the unused neutral-grey .dark token block is gone");
  assert.match(THEME.replace(/\/\*[\s\S]*?\*\//g, ""), /:root\[data-theme="light"\],\s*\[data-theme="light"\],\s*\.map-light-surface \{/, "Light is ONE block: the root, a light subtree and the legacy always-light map workspace");
  assert.equal(/\.light-app/.test(THEME), false, "no second, legacy light mechanism");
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

const MOTION_CSS = readFileSync(new URL("../../styles/motion.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const INDEX_CSS = readFileSync(new URL("../../styles/index.css", import.meta.url), "utf8");

test("UI-8 motion tokens: a small named scale, every duration <= 260ms, no spring or overshoot easing", () => {
  const ms = (name: string) => { const match = /^(\d+)ms$/.exec(resolve(name)); assert.ok(match, `${name} is a millisecond duration`); return Number(match[1]); };
  for (const name of ["--motion-instant", "--motion-fast", "--motion-base", "--motion-overlay", "--motion-exit"]) assert.ok(ms(name) <= 260, `${name} stays within the 260ms budget`);
  assert.ok(ms("--motion-instant") < ms("--motion-fast") && ms("--motion-fast") <= ms("--motion-base") && ms("--motion-base") <= ms("--motion-overlay"), "the scale is ordered");
  assert.ok(ms("--motion-exit") <= ms("--motion-overlay"), "exits are never slower than the overlay enter");
  // Page entry and data reveal are the only slower tokens, never used by controls: page 240-300ms, reveal <= 260ms.
  // Page transitions: the closing phase is short, the opening phase is slower, and the whole close -> open stays within about 600ms.
  assert.ok(ms("--motion-page-exit") >= 160 && ms("--motion-page-exit") <= 200, `page closing is ${ms("--motion-page-exit")}ms (160-200ms)`);
  assert.ok(ms("--motion-page") >= 320 && ms("--motion-page") <= 380, `page opening is ${ms("--motion-page")}ms (320-380ms)`);
  assert.ok(ms("--motion-page-exit") + ms("--motion-page") <= 600, "close + open stays within 600ms");
  assert.ok(ms("--motion-reveal") > ms("--motion-base") && ms("--motion-reveal") <= 260, "data reveal is slightly slower than base but within 260ms");
  for (const name of ["--motion-ease-out", "--motion-ease-in", "--motion-ease-standard", "--motion-page-ease"]) {
    const match = /^cubic-bezier\(([^)]+)\)$/.exec(resolve(name));
    assert.ok(match, `${name} is a cubic-bezier`);
    const [, y1, , y2] = match[1].split(",").map(Number);
    assert.ok(y1 >= 0 && y1 <= 1 && y2 >= 0 && y2 <= 1, `${name} has no overshoot (y values stay within 0..1)`);
  }
  // the names must not shadow Tailwind's own --ease-* theme namespace
  assert.equal(tokens.has("--ease-out"), false);
});

test("UI-8 motion layer: keyframes use tokens only, animate opacity/transform only, and the global reduced-motion rule is authoritative", () => {
  assert.match(INDEX_CSS, /@import '\.\/motion\.css'/);
  for (const utility of ["motion-fade-in", "motion-enter-up", "motion-pop", "transition-controls"]) assert.ok(MOTION_CSS.includes(`@utility ${utility}`), `${utility} is defined`);
  assert.equal(/\b\d+m?s\b/.test(MOTION_CSS.replace(/\/\*[\s\S]*?\*\//g, "")), false, "motion.css has no literal durations: they come from tokens");
  const keyframes = [...MOTION_CSS.matchAll(/@keyframes [\w-]+\s*\{([\s\S]*?\})\s*\}/g)].map((match) => match[1]);
  assert.ok(keyframes.length >= 3);
  for (const body of keyframes) assert.equal(/(filter|blur|width|height|top|left|margin)\s*:/.test(body), false, "keyframes only touch opacity/transform");
  assert.equal(/will-change|backdrop-filter|blur\(/.test(MOTION_CSS.replace(/\/\*[\s\S]*?\*\//g, "")), false);
  // reduced motion also removes delays, so nothing waits before it snaps to its final state
  assert.match(THEME, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-delay:\s*0s !important[\s\S]*transition-delay:\s*0s !important/);
});

test("UI-8: the default control transition lives in the base layer and is token-driven, so component utilities can override it", () => {
  const withoutComments = GLOBALS.replace(/\/\*[\s\S]*?\*\//g, "");
  const match = /@layer base\s*\{\s*button, a, input, textarea, select\s*\{([^}]*)\}/.exec(withoutComments);
  assert.ok(match, "the button/a/input/textarea/select transition rule is inside @layer base");
  assert.match(match[1], /var\(--motion-fast\)/);
  assert.equal(/\b\d+ms\b/.test(match[1]), false, "no literal durations in the default control transition");
  assert.equal(/^button, a, input, textarea, select\s*\{/m.test(withoutComments), false, "the unlayered rule that used to beat Tailwind utilities is gone");
});

test("UI-8 M2 controls: targeted transitions only, press feedback stays at 0.98 and never applies to disabled or link-style buttons", () => {
  const read = (path: string) => readFileSync(new URL(`../components/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const controls = ["ui/button.tsx", "ui/input.tsx", "ui/textarea.tsx", "ui/select.tsx", "ui/checkbox.tsx", "ui/switch.tsx", "ui/tabs.tsx", "ui/badge.tsx", "ds/DataTable.tsx", "spatial/MpaListPanel.tsx", "public/PublicMpaList.tsx"];
  for (const file of controls) assert.equal(/transition-all/.test(read(file)), false, `${file} lists its transition properties instead of transition-all`);
  // press feedback: only the approved scale, only while enabled
  const button = read("ui/button.tsx");
  assert.match(button, /transition-press/);
  const presses = [...button.matchAll(/(?:^|[\s"'`])((?:\[&:not\(:disabled\)\]:)?active:scale-\S+?)(?=["'`\s,]|$)/g)].map((match) => match[1]);
  assert.ok(presses.length >= 2, "button defines press feedback");
  for (const press of presses) assert.ok(["[&:not(:disabled)]:active:scale-[0.98]", "[&:not(:disabled)]:active:scale-100"].includes(press), `only 0.98 (or reset), and only while not disabled, found ${press}`);
  assert.equal(/\benabled:/.test(button), false, "`:enabled` never matches links (Button asChild renders <a>): use :not(:disabled)");
  assert.match(button, /link: "[^"]*\[&:not\(:disabled\)\]:active:scale-100/, "link-style buttons never press-scale");
  for (const file of ["ui/dialog.tsx", "ui/sheet.tsx", "ui/tabs.tsx", "ui/badge.tsx", "ds/DataTable.tsx", "spatial/MpaListPanel.tsx", "public/PublicMpaList.tsx"]) assert.equal(/\bactive:scale-/.test(read(file)), false, `${file} has no press scale (rows, tabs and badges do not bounce)`);
  // fields ease border/ring/colour through the shared utility
  for (const file of ["ui/input.tsx", "ui/textarea.tsx", "ui/select.tsx", "ui/checkbox.tsx", "ui/switch.tsx", "ui/tabs.tsx", "ui/badge.tsx"]) assert.match(read(file), /transition-controls/, `${file} uses transition-controls`);
  assert.match(read("ui/checkbox.tsx"), /motion-pop/, "the check mark pops in on mount");
  assert.match(read("ui/switch.tsx"), /transition-transform duration-\(--motion-fast\)/, "the switch thumb travels at the fast token");
  assert.match(read("ui/tabs.tsx"), /data-\[state=active\]:fade-in-0/, "tab panels fade in, opacity only");
  assert.equal(/slide-in/.test(read("ui/tabs.tsx")), false, "tab panels never slide");
  assert.match(read("ui/button.tsx"), /motion-pop[^"]*"[^>]*aria-hidden="true"/, "the loading spinner pops in");
  for (const file of ["spatial/MpaListPanel.tsx", "public/PublicMpaList.tsx"]) assert.match(read(file), /motion-pop[^"]*"[^/]*aria-label="Selected"/, `${file}: the selected check pops in and keeps its accessible label`);
  assert.match(read("ds/DataTable.tsx"), /rotate-180/, "the sort arrow rotates for descending");
});


test("UI-8 page transition: direction is meaning, travel is small and mirrored, hard loads never slide, map routes are opacity-only, no 3D", () => {
  const css = MOTION_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  const frames = (name: string) => new RegExp(`@keyframes ${name}\\s*\\{\\s*from\\s*\\{([^}]*)\\}\\s*to\\s*\\{([^}]*)\\}`).exec(css);
  const open = frames("motion-page-enter");
  assert.ok(open, "motion-page-enter keyframes exist");
  assert.match(open[1], /translate\(var\(--page-enter-x, 0px\), var\(--page-enter-y, 0px\)\)/, "opening travel comes from the direction variables and defaults to none (hard load, reload, replace)");
  assert.match(open[1], /scale\(var\(--page-enter-scale, 0\.99\)\)/, "the default opening is a calm 0.99 -> 1 settle");
  assert.match(open[2], /transform:\s*none/, "opening ends with no transform (nothing keeps containing sticky/fixed content)");
  const close = frames("motion-page-exit");
  assert.ok(close, "motion-page-exit keyframes exist");
  assert.match(close[2], /translate\(var\(--page-exit-x, 0px\), var\(--page-exit-y, 0px\)\) scale\(var\(--page-exit-scale, 0\.992\)\)/);
  assert.equal(/perspective|rotate|skew|blur|bounce|spring/.test(css), false, "no 3D, page curl, spring or blur");

  // direction -> distance, one rule per semantic kind
  const px = (selector: string, property: string) => {
    const rule = new RegExp(`\\[${selector}\\]\\s*\\{([^}]*)\\}`).exec(css);
    assert.ok(rule, `${selector} is defined`);
    const value = new RegExp(`${property}:\\s*(-?\\d+(?:\\.\\d+)?)(?:px)?`).exec(rule[1]);
    return value ? Number(value[1]) : 0;
  };
  const enter = (kind: string, axis: "x" | "y") => px(`data-route-direction="${kind}"`, `--page-enter-${axis}`);
  const leave = (kind: string, axis: "x" | "y") => px(`data-exit-direction="${kind}"`, `--page-exit-${axis}`);
  // moving down the sidebar the content rises: new page starts below (+), old page leaves upward (-); up is the exact mirror
  assert.ok(enter("sidebar-down", "y") > 0 && leave("sidebar-down", "y") < 0);
  assert.equal(enter("sidebar-up", "y"), -enter("sidebar-down", "y"));
  assert.equal(leave("sidebar-up", "y"), -leave("sidebar-down", "y"));
  // forward is a physical book: the current page is pulled LEFT and the next page arrives from the RIGHT (moving right -> left); back mirrors it
  assert.ok(enter("forward", "x") > 0 && leave("forward", "x") < 0, "forward: the old page leaves left, the new page starts on the right");
  assert.equal(enter("back", "x"), -enter("forward", "x"));
  assert.equal(leave("back", "x"), -leave("forward", "x"));
  // restrained distances: the incoming page carries most of the movement and nothing exceeds 28px
  for (const kind of ["sidebar-down", "sidebar-up"]) { assert.ok(Math.abs(enter(kind, "y")) >= 18 && Math.abs(enter(kind, "y")) <= 28); assert.ok(Math.abs(leave(kind, "y")) >= 8 && Math.abs(leave(kind, "y")) <= 12); }
  for (const kind of ["forward", "back"]) { assert.ok(Math.abs(enter(kind, "x")) >= 20 && Math.abs(enter(kind, "x")) <= 28); assert.ok(Math.abs(leave(kind, "x")) >= 10 && Math.abs(leave(kind, "x")) <= 14); assert.ok(Math.abs(leave(kind, "x")) < Math.abs(enter(kind, "x"))); }
  // layers: the new layer drops in from ABOVE (28-40px), the current layer lifts away UPWARD; the surface beneath simply fades in (no travel)
  assert.ok(enter("layer-down", "y") <= -28 && enter("layer-down", "y") >= -40, "layer-down: the new layer starts 28-40px above");
  assert.equal(enter("layer-down", "x"), 0);
  assert.ok(leave("layer-up", "y") <= -20 && leave("layer-up", "y") >= -36, "layer-up: the current layer lifts away upward");
  assert.equal(/data-route-direction="layer-up"/.test(css), false, "layer-up reveals the surface beneath with no travel (it fades in)");
  assert.equal(/data-exit-direction="layer-down"/.test(css), false, "the surface under a dropping layer only fades and recedes");
  // 'initial' and 'neutral' have NO travel: a hard load never pretends the user came from somewhere
  assert.equal(/data-route-direction="(?:initial|neutral)"/.test(css), false, "initial/neutral rely on the no-travel defaults");
  assert.equal(/data-route-direction="[^"]*"\]\s*\{[^}]*(?:--page-enter-x|--page-enter-y)[^}]*\}/.test(css.replace(/data-route-direction="(?:sidebar-down|sidebar-up|forward|back|layer-down)"/g, "")), false);

  // the closing phase is unlayered so it wins over the opening utility, and it blocks clicks on the closing page
  assert.match(css, /\[data-route-content\]\.motion-page-exit\s*\{[^}]*animation:\s*motion-page-exit var\(--motion-page-exit\)[^}]*forwards[^}]*pointer-events:\s*none/);
  const enterUtility = /@utility motion-page-enter\s*\{([^}]*)\}/.exec(css);
  assert.ok(enterUtility && /var\(--motion-page\) var\(--motion-page-ease\)/.test(enterUtility[1]), "the opening uses the page-specific easing");
  const fade = /@utility motion-page-fade\s*\{([^}]*)\}/.exec(css);
  assert.ok(fade && /motion-fade-in var\(--motion-page\)/.test(fade[1]), "map/media pages reuse the opacity-only keyframes at the page duration");
  assert.equal(/transform|scale|translate/.test(fade![1]), false);
  const exitFade = /@keyframes motion-page-exit-fade\s*\{([\s\S]*?\})\s*\}/.exec(css);
  assert.ok(exitFade && !/transform|scale|translate/.test(exitFade[1]), "the map/media closing phase is opacity only");

  // the shared surface carries the direction; the shell chooses the category
  const surface = readFileSync(new URL("../components/ds/RouteTransition.tsx", import.meta.url), "utf8");
  assert.match(surface, /motion === "fade" \? "motion-page-fade" : "motion-page-enter"/);
  assert.match(surface, /data-route-direction=\{direction\.current\.kind\}/);
  const shell = readFileSync(new URL("../layouts/RootLayout.tsx", import.meta.url), "utf8");
  assert.match(shell, /<RouteTransition motion=\{meta\.fullBleed \? "fade" : "enter"\}>/, "fullBleed (map/spatial) routes are the opacity-only category");
  const routes = readFileSync(new URL("../routes.tsx", import.meta.url), "utf8");
  assert.match(routes, /installPageTransition\(createBrowserRouter/, "the page transition is installed on the router once");
  assert.match(routes, /path: "\/view-map"[\s\S]*?handle: \{ pageMotion: "fade", depth: 1 \}/, "the public map is map-safe (opacity only)");
  assert.match(routes, /path: "\/",\s*Component: Landing,\s*handle: \{ pageMotion: "fade", depth: 0 \}/, "Landing keeps its media background still (opacity only)");
});

test("P0 stage/paged motion: tokens in range, horizontal travel mirrors, opacity + translate only (no scale), local clipping, reduced motion", () => {
  const ms = (name: string) => { const match = /^(\d+)ms$/.exec(resolve(name)); assert.ok(match, `${name} is a millisecond duration`); return Number(match[1]); };
  assert.ok(ms("--motion-stage-exit") >= 140 && ms("--motion-stage-exit") <= 180, `stage exit ${ms("--motion-stage-exit")}ms (140-180ms)`);
  assert.ok(ms("--motion-stage-enter") >= 220 && ms("--motion-stage-enter") <= 280, `stage enter ${ms("--motion-stage-enter")}ms (220-280ms)`);
  assert.ok(ms("--motion-stage-exit") < ms("--motion-stage-enter"), "the leaving content is quicker than the arriving content");
  const css = MOTION_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  const px = (name: string) => { const match = new RegExp(`${name}:\\s*(-?\\d+)px`).exec(css); assert.ok(match, `${name} is declared`); return Number(match[1]); };
  const next = /\[data-paged-direction="next"\]\s*\{([^}]*)\}/.exec(css)![1];
  const previous = /\[data-paged-direction="previous"\]\s*\{([^}]*)\}/.exec(css)![1];
  const read = (block: string, name: string) => Number(new RegExp(`${name}:\\s*(-?\\d+)px`).exec(block)![1]);
  assert.ok(read(next, "--stage-enter-x") > 0 && read(next, "--stage-exit-x") < 0, "Next: arrives from the right, leaves to the left");
  assert.equal(read(previous, "--stage-enter-x"), -read(next, "--stage-enter-x"), "Previous mirrors Next (enter)");
  assert.equal(read(previous, "--stage-exit-x"), -read(next, "--stage-exit-x"), "Previous mirrors Next (exit)");
  for (const value of [read(next, "--stage-enter-x"), read(next, "--stage-exit-x"), px("--stage-enter-y"), px("--stage-exit-y")]) assert.ok(Math.abs(value) <= 28, "stage travel stays small");
  const forward = /\[data-stage-direction="forward"\]\s*\{([^}]*)\}/.exec(css)![1];
  const back = /\[data-stage-direction="back"\]\s*\{([^}]*)\}/.exec(css)![1];
  assert.equal(read(back, "--stage-enter-y"), -read(forward, "--stage-enter-y"), "back mirrors the stage settle");
  const frames = /@keyframes motion-stage-enter\s*\{[\s\S]*?\n\}/.exec(css)![0] + /@keyframes motion-stage-exit\s*\{[\s\S]*?\n\}/.exec(css)![0];
  assert.equal(/scale|filter|blur|will-change/.test(frames), false, "stage keyframes are opacity + translate only");
  assert.match(css, /@utility motion-stage-enter\s*\{[^}]*var\(--motion-stage-enter\)/);
  assert.match(css, /@utility motion-stage-exit\s*\{[^}]*var\(--motion-stage-exit\)[^}]*forwards[^}]*pointer-events:\s*none/);
  assert.match(MOTION_CSS, /prefers-reduced-motion: reduce\)[\s\S]*\.motion-stage-enter,\s*\.motion-stage-exit/, "reduced motion removes the stage animations");
  const region = readFileSync(new URL("../components/ds/PagedRegion.tsx", import.meta.url), "utf8");
  assert.match(region, /overflow-x-clip/, "the paged region clips sideways only, locally");
  assert.equal(/overflow-hidden|overflow-clip(?!\w)/.test(region.replace(/overflow-x-clip/g, "")), false, "no vertical or global clipping");
  const pagination = readFileSync(new URL("../components/ListPagination.tsx", import.meta.url), "utf8");
  assert.match(pagination, /<nav[\s\S]*aria-label="Pagination"/);
  assert.match(pagination, /role="status" aria-live="polite"/);
  assert.match(pagination, /pointer-coarse:min-h-11/);
  assert.equal(/scrollTo|scrollIntoView|focusPageStart/.test(pagination), false, "pagination never scrolls the page");
});

test("D2: map pages carry direction on the page chrome, never on the map; reduced motion removes it", () => {
  const css = MOTION_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\[data-route-direction="forward"\][^{]*\[data-page-chrome\]\s*\{[^}]*animation:\s*motion-page-enter var\(--motion-page\) var\(--motion-page-ease\)/, "the chrome opens with the page keyframes, driven by the inherited direction variables");
  assert.match(css, /\[data-exit-direction="forward"\][^{]*\[data-page-chrome\]\s*\{[^}]*animation:\s*motion-page-exit var\(--motion-page-exit\)/);
  const entering = /:is\(([^)]*)\) \[data-page-chrome\]\s*\{[^}]*motion-page-enter/.exec(css)![1];
  assert.equal(/initial|neutral/.test(entering), false, "initial and neutral changes never move the chrome");
  assert.match(MOTION_CSS, /prefers-reduced-motion: reduce\)[\s\S]*\[data-route-direction\] \[data-page-chrome\]/, "reduced motion removes the chrome animation");
  const workspace = readFileSync(new URL("../components/spatial/SpatialWorkspace.tsx", import.meta.url), "utf8");
  const chrome = /<div data-page-chrome=""[\s\S]*?<\/header>\s*\{alerts\}\s*<\/div>/.exec(workspace);
  assert.ok(chrome, "title, description, actions and alerts live in the chrome wrapper");
  assert.equal(/\{map\}|leaflet/i.test(chrome[0]), false, "the map is a sibling of the chrome, never inside it");
});

test("Interaction phase: layer motion tokens, the pill, and the scope of the layer dialog", () => {
  const ms = (name: string) => { const match = /^(\d+)ms$/.exec(resolve(name)); assert.ok(match, `${name} is a millisecond duration`); return Number(match[1]); };
  assert.ok(ms("--motion-layer-open") >= 360 && ms("--motion-layer-open") <= 420, `layer open ${ms("--motion-layer-open")}ms (360-420ms)`);
  assert.ok(ms("--motion-layer-close") < ms("--motion-layer-open") && ms("--motion-layer-close") >= 0.5 * ms("--motion-layer-open"), "the close is quicker than the open");
  assert.ok(ms("--motion-pill") >= 180 && ms("--motion-pill") <= 240, `pill ${ms("--motion-pill")}ms (180-240ms)`);
  const css = MOTION_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  const layerIn = /@keyframes motion-layer-in\s*\{[\s\S]*?\n\}/.exec(css)![0];
  const layerOut = /@keyframes motion-layer-out\s*\{[\s\S]*?\n\}/.exec(css)![0];
  assert.match(layerIn, /translateY\(-(\d+)px\)/, "it drops in from above");
  const dropIn = Number(/translateY\(-(\d+)px\)/.exec(layerIn)![1]);
  assert.ok(dropIn >= 28 && dropIn <= 40, `the drop is ${dropIn}px (28-40px: no off-screen drop)`);
  assert.match(layerOut, /translateY\(-\d+px\)/, "it lifts away upward");
  assert.equal(/scale|filter|blur|bounce|spring|cubic-bezier\(0\.\d+, ?1\.\d+/.test(layerIn + layerOut), false, "fade and a vertical settle only");
  assert.match(css, /@utility motion-layer-dialog\s*\{[\s\S]*?\[data-state="open"\][\s\S]*?motion-layer-in var\(--motion-layer-open\)/, "the open uses the token");
  assert.match(MOTION_CSS, /prefers-reduced-motion: reduce\)[\s\S]*\.motion-layer-dialog/, "reduced motion removes the vertical travel");
  assert.match(MOTION_CSS, /prefers-reduced-motion: reduce\)\s*\{\s*\.motion-pill\s*\{\s*transition:\s*none/, "reduced motion places the pill without a transition");
  assert.match(css, /@utility motion-pill\s*\{[^}]*var\(--motion-pill\)/);
  // the layer motion is opt-in and only the MEAT assessment uses it; every other dialog keeps the shared overlay motion
  const dialog = readFileSync(new URL("../components/ui/dialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /motion = "default"/, "the shared overlay motion is the default");
  const users: string[] = [];
  const walk = (dir: URL) => { for (const entry of readdirSync(dir, { withFileTypes: true })) { const child = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir); if (entry.isDirectory()) walk(child); else if (/\.tsx$/.test(entry.name) && /motion="layer"/.test(readFileSync(child, "utf8"))) users.push(entry.name); } };
  walk(new URL("../", import.meta.url));
  assert.deepEqual(users, ["ManagementEffectiveness.tsx"], "only the MEAT assessment dialog uses the layer motion");
  // segmented control semantics
  const segmented = readFileSync(new URL("../components/ds/SegmentedTabs.tsx", import.meta.url), "utf8");
  for (const needle of ['role="tablist"', 'role="tab"', "aria-selected", "aria-controls", 'aria-hidden="true"', '"ArrowRight"', '"ArrowLeft"', '"Home"', '"End"']) assert.ok(segmented.includes(needle), `${needle} is implemented`);
});

test("auth shake: a tokenised ~300ms, transform-only, horizontal, replayable and never under reduced motion", () => {
  const ms = (name: string) => { const match = /^(\d+)ms$/.exec(resolve(name)); assert.ok(match, `${name} is a millisecond duration`); return Number(match[1]); };
  assert.ok(ms("--motion-shake") >= 250 && ms("--motion-shake") <= 350, `shake ${ms("--motion-shake")}ms (250-350ms)`);
  const hook = readFileSync(new URL("../components/public/useShake.ts", import.meta.url), "utf8");
  assert.match(hook, /SHAKE_OFFSETS = \[0, -5, 5, -3, 3, 0\]/, "left, right, smaller left, smaller right, rest");
  assert.equal(/translateY|scale|rotate|top:|left:|margin|width|height/.test(hook.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")), false, "horizontal travel via transform only");
  assert.match(hook, /prefersReducedMotion\(\)/, "no shake under reduced motion");
  assert.match(hook, /running\.current\?\.cancel\(\)/, "a new shake restarts a running one");
  assert.match(hook, /--motion-shake/, "the duration comes from the token");
  const login = readFileSync(new URL("../pages/Login.tsx", import.meta.url), "utf8");
  assert.match(login, /operation !== "resend" && error instanceof ApiError && \(error\.status === 401 \|\| error\.status === 400\)/, "only a server rejection of the credentials or code shakes");
  assert.equal((login.match(/shake\(\)/g) ?? []).length, 2, "exactly the credentials and the code rejections call it");
});

test("C controls: every button state and the close control meet contrast, and the focus ring is findable on every surface a button can sit on", () => {
  atLeast(contrast("--button-primary-fg", ["--button-primary"]), 4.5, "primary label");
  atLeast(contrast("--button-primary-fg", ["--button-primary-hover"]), 4.5, "primary label on hover");
  atLeast(contrast("--text-primary", ["--button-secondary"]), 4.5, "secondary label");
  atLeast(contrast("--text-primary", ["--button-secondary-hover"]), 4.5, "secondary label on hover");
  atLeast(contrast("--danger-solid-fg", ["--button-danger"]), 4.5, "destructive label");
  atLeast(contrast("--danger-solid-fg", ["--button-danger-hover"]), 4.5, "destructive label on hover");
  // the secondary control's boundary is visible against the surfaces it sits on (WCAG 1.4.11)
  for (const surface of ["--bg-canvas", "--bg-surface", "--bg-overlay"]) atLeast(contrast("--button-border", [surface]), 3, `secondary border on ${surface}`);
  atLeast(contrast("--button-border-hover", ["--button-secondary-hover"]), 3, "secondary border on hover");
  assert.ok(contrast("--button-border-hover", ["--bg-surface"]) > contrast("--button-border", ["--bg-surface"]), "the hover border is brighter than the resting border");
  // the focus ring on canvas, card, raised, dialog and a secondary button
  for (const surface of ["--bg-canvas", "--bg-surface", "--bg-surface-raised", "--bg-overlay", "--button-secondary"]) atLeast(contrast("--focus-ring", [surface]), 3, `focus ring on ${surface}`);
  // the quiet close icon stays readable on a dialog and on a card, and brightens on hover
  atLeast(contrast("--text-muted", ["--bg-overlay"]), 4.5, "close icon on a dialog");
  atLeast(contrast("--text-primary", ["--bg-overlay", "--hover-bg"]), 4.5, "close icon on hover");
});

test("C controls: colours come from tokens only; the close control is neutral; Dialog and Sheet use the shared close; the hit-area keeps dense buttons 44px on touch", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  for (const file of ["components/ui/button.tsx", "components/ui/close-button.tsx", "components/ds/NavButton.tsx"]) {
    const text = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(|\b(?:bg|text|border|ring|outline)-(?:red|rose|blue|slate|gray|white|black|emerald|amber|teal|cyan)-\d{2,3}\b/.test(text), false, `${file}: no hard-coded colour, only tokens`);
  }
  const close = read("components/ui/close-button.tsx").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.equal(/danger|destructive|red/.test(close), false, "close is neutral, never red");
  assert.match(close, /pointer-coarse:size-11/, "44px on coarse pointers");
  assert.match(close, /rounded-\[var\(--button-radius\)\]/, "the shared radius token");
  for (const file of ["components/ui/dialog.tsx", "components/ui/sheet.tsx"]) {
    const text = read(file);
    assert.match(text, /CloseButton/, `${file} uses the shared close control`);
    assert.equal(/XIcon/.test(text), false, `${file} no longer hand-rolls the X`);
  }
  assert.match(read("components/public/AuthShell.tsx"), /<NavButton to="\/"/, "Login/Auth Back to Home is a navigation button, not floating text");
  const css = read("../styles/buttons.css");
  assert.match(css, /@media \(pointer: coarse\)[\s\S]*\[data-size="sm"\]::after[\s\S]*inset: -3px 0/, "sm buttons get a 3px hit-area above and below on touch (a bordered 40px button -> 44px)");
  const button = read("components/ui/button.tsx");
  assert.match(button, /\[&\[aria-busy=true\]>svg\]:hidden/, "the spinner replaces the leading icon while loading");
  assert.doesNotMatch(button, /\boutline:\s*\n?\s*"border border-button-border/, "the deprecated outline alias is gone: secondary is the only raised-surface variant");
});

test("C controls under a sunlight veil (28% white over everything): the secondary border, muted text and disabled text stay perceivable while the hierarchy holds", () => {
  const veil = (name: string): Rgba => over([255, 255, 255, 0.28], parse(resolve(name)));
  const ratio = (fg: Rgba, bg: Rgba) => { const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05); };
  // the secondary button's boundary (WCAG 1.4.11 is 3:1) where the surface is the page canvas or a card
  for (const surface of ["--bg-canvas", "--bg-surface"]) atLeast(ratio(veil("--button-border"), veil(surface)), 3, `secondary border on ${surface} under glare`);
  // secondary text keeps 4.5:1; muted text is allowed to compress but not below 3.5:1 on a card (4.5:1 would flatten the hierarchy)
  atLeast(ratio(veil("--text-secondary"), veil("--bg-surface")), 4.5, "secondary text under glare");
  atLeast(ratio(veil("--text-muted"), veil("--bg-surface")), 3.5, "muted text under glare");
  atLeast(ratio(veil("--disabled-fg"), veil("--bg-surface-raised")), 2.7, "disabled text under glare");
  // hierarchy in the normal state: secondary > muted > disabled, each step clearly visible
  const onRaised = (name: string) => contrast(name, ["--bg-surface-raised"]);
  assert.ok(onRaised("--text-secondary") - onRaised("--text-muted") >= 1.5, "secondary text is clearly above muted text");
  assert.ok(onRaised("--text-muted") - onRaised("--disabled-fg") >= 1.5, "muted text is clearly above disabled text");
  atLeast(onRaised("--disabled-fg"), 4.5, "disabled text stays readable in the normal state");
  // the dark UI is not louder than before: muted text stays well under the primary text
  assert.ok(contrast("--text-primary", ["--bg-surface"]) - contrast("--text-muted", ["--bg-surface"]) >= 5, "muted text is still far below primary text");
});

test("C direction (option B): primary buttons are solid with a 1px top highlight and the 8px rectangle everywhere: no gradient, no glow, no pill", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const button = read("components/ui/button.tsx");
  assert.equal(/gradient|rounded-full|rounded-3xl|blur|drop-shadow/.test(button), false, "the shared Button has no gradient, pill or glow");
  assert.match(button, /default: "bg-button-primary[^"]*shadow-\[inset_0_1px_0_var\(--button-highlight\),var\(--button-shadow\)\]/, "the primary is the solid fill with the 1px top highlight");
  assert.equal(/linear-gradient|--button-primary-(?:from|to)|--button-glow/.test(read("../styles/theme.css")), false, "no gradient or glow tokens exist");
  for (const file of ["pages/Landing.tsx", "pages/Login.tsx", "components/public/AuthShell.tsx", "components/ds/NavButton.tsx", "components/landing/ProgramSections.tsx", "components/landing/ProtectedWaters.tsx"]) {
    // decorative numbered badges are not controls
    assert.equal(/rounded-full/.test(read(file).replace(/<span aria-hidden="true"[^>]*rounded-full[^>]*>/g, "")), false, `${file}: no pill-shaped controls`);
  }
});

test("U fields: the text-field edge is a step above the generic control border, stays out of 'bright outline' territory, and is findable in glare and focus", () => {
  for (const surface of ["--bg-canvas", "--bg-surface", "--bg-surface-raised"]) atLeast(contrast("--field-border", [surface]), 3.5, `field border on ${surface}`);
  atLeast(contrast("--field-border", ["--bg-overlay"]), 3, "field border on a dialog");
  assert.equal(resolve("--input"), resolve("--field-border"), "border-input uses the field border");
  assert.ok(contrast("--field-border", ["--bg-surface"]) > contrast("--border-control", ["--bg-surface"]), "brighter than the generic control border");
  assert.ok(contrast("--field-border", ["--bg-surface"]) < contrast("--button-border", ["--bg-surface"]), "but quieter than the secondary button border, so fields do not out-shout buttons");
  const veil = (name: string): Rgba => over([255, 255, 255, 0.28], parse(resolve(name)));
  const ratio = (fg: Rgba, bg: Rgba) => { const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05); };
  assert.ok(ratio(veil("--field-border"), veil("--bg-surface")) >= 2.6, "field border under glare");
  // focus: the ring colour is a solid token (the 70% soft ring in input/textarea/select sits on top of a solid ring-coloured border)
  atLeast(contrast("--focus-ring", ["--bg-surface"]), 3, "focus border on the card");
  const read = (path: string) => readFileSync(new URL(`../components/ui/${path}`, import.meta.url), "utf8");
  for (const file of ["input.tsx", "textarea.tsx", "select.tsx"]) assert.match(read(file), /focus-visible:ring-ring\/70/, `${file}: a stronger focus ring than the old 50%`);
});

/** The Light theme: the dark token map with the `:root[data-theme="light"]` overrides on top (aliases resolve through the same names). */
const lightTokens = new Map(tokens);
{
  const start = THEME.indexOf(':root[data-theme="light"],');
  assert.ok(start >= 0, "theme.css defines the Light block");
  const block = THEME.slice(start, THEME.indexOf("\n}\n", start));
  for (const match of block.matchAll(/^\s*(--[a-z0-9-]+):\s*([^;]+);/gm)) lightTokens.set(match[1], match[2].trim());
}
function lightResolve(name: string, seen: string[] = []): string {
  assert.ok(!seen.includes(name), `circular token ${name}`);
  const value = lightTokens.get(name);
  assert.ok(value !== undefined, `light token ${name} is defined`);
  const alias = /^var\((--[a-z0-9-]+)\)$/.exec(value);
  return alias ? lightResolve(alias[1], [...seen, name]) : value;
}
function lightContrast(fgName: string, bgNames: string[]): number {
  let bg = parse(lightResolve(bgNames[0]));
  for (const name of bgNames.slice(1)) bg = over(parse(lightResolve(name)), bg);
  const fg = over(parse(lightResolve(fgName)), bg);
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

test("D5 Light tokens: text, links, controls, borders, focus, statuses and scrollbars meet contrast on every light surface", () => {
  const surfaces = ["--bg-canvas", "--bg-surface", "--bg-surface-raised", "--bg-overlay"];
  for (const surface of surfaces) {
    atLeast(lightContrast("--text-primary", [surface]), 7, `primary text on ${surface}`);
    atLeast(lightContrast("--text-secondary", [surface]), 4.5, `secondary text on ${surface}`);
    atLeast(lightContrast("--text-muted", [surface]), 4.5, `muted text / placeholder on ${surface}`);
    atLeast(lightContrast("--brand-text", [surface]), 4.5, `link text on ${surface}`);
    atLeast(lightContrast("--focus-ring", [surface]), 3, `focus ring on ${surface}`);
    atLeast(lightContrast("--button-border", [surface]), 3, `secondary button border on ${surface}`);
    atLeast(lightContrast("--field-border", [surface]), 3, `field border on ${surface}`);
    for (const status of ["--success", "--warning", "--danger", "--info"]) atLeast(lightContrast(status, [surface]), 4.5, `${status} text on ${surface}`);
  }
  atLeast(lightContrast("--border-control", ["--bg-surface"]), 3, "generic control border on a card");
  atLeast(lightContrast("--border-control", ["--bg-canvas"]), 3, "generic control border on the canvas");
  // statuses on their own tint over a card and over the canvas
  for (const status of ["success", "warning", "danger", "info"]) for (const base of ["--bg-surface", "--bg-canvas"]) atLeast(lightContrast(`--${status}`, [base, `--${status}-bg`]), 4.5, `${status} text on its tint over ${base}`);
  // controls: Option B labels and states
  atLeast(lightContrast("--button-primary-fg", ["--button-primary"]), 4.5, "primary label");
  atLeast(lightContrast("--button-primary-fg", ["--button-primary-hover"]), 4.5, "primary label on hover");
  atLeast(lightContrast("--text-primary", ["--button-secondary"]), 4.5, "secondary label");
  atLeast(lightContrast("--text-primary", ["--button-secondary-hover"]), 4.5, "secondary label on hover");
  atLeast(lightContrast("--danger-solid-fg", ["--button-danger"]), 4.5, "destructive label");
  atLeast(lightContrast("--danger-solid-fg", ["--button-danger-hover"]), 4.5, "destructive label on hover");
  atLeast(lightContrast("--button-primary", ["--bg-surface"]), 3, "the primary button's edge against a card");
  atLeast(lightContrast("--disabled-fg", ["--bg-surface-raised"]), 3, "disabled labels stay perceivable");
  assert.notEqual(lightResolve("--disabled-fg"), lightResolve("--text-muted"), "and are dimmer than muted text");
  // the highlight is a visible light line on the brand fill, not muddy: lighter than the fill
  const highlight = parse(lightResolve("--button-highlight"));
  assert.ok(highlight[3] >= 0.25 && highlight[0] === 255, "the 1px top highlight is white at >= 25% on the teal fill");
  // hierarchy, not an inversion: dark text on light surfaces, deeper teal than the dark theme's
  assert.ok(luminance(parse(lightResolve("--bg-canvas"))) > 0.8 && luminance(parse(lightResolve("--text-primary"))) < 0.05);
  assert.ok(luminance(parse(lightResolve("--brand"))) < luminance(parse(resolve("--brand"))), "the light brand is deeper so white labels keep 4.5:1");
  // scrollbars: a visible thumb on card and canvas, hover then active darker
  for (const surface of ["--bg-surface", "--bg-canvas"]) atLeast(lightContrast("--scrollbar-thumb", [surface]), 2.8, `scrollbar thumb on ${surface}`);
  assert.ok(luminance(parse(lightResolve("--scrollbar-thumb-active"))) < luminance(parse(lightResolve("--scrollbar-thumb-hover"))) && luminance(parse(lightResolve("--scrollbar-thumb-hover"))) < luminance(parse(lightResolve("--scrollbar-thumb"))), "hover and active step darker");
  // every token the dark theme defines as a VALUE (not an alias) has a Light counterpart, so no dark colour leaks into Light
  const darkOnly = [...tokens.entries()].filter(([name, value]) => /^#|^rgba?\(/.test(value) && !lightTokens.has(name) || (lightTokens.get(name) === value && /^#|^rgba?\(/.test(value) && !["--button-radius", "--shadow-1"].includes(name))).map(([name]) => name);
  const allowed = new Set(["--button-highlight", "--danger-solid", "--danger-solid-fg", "--button-danger-hover", "--destructive-foreground", "--scrollbar-track", "--pictogram-bg"]);
  assert.deepEqual(darkOnly.filter((name) => !allowed.has(name) && !name.startsWith("--chart") && !name.startsWith("--motion") && !name.startsWith("--font") && !name.startsWith("--space")), [], "no dark colour value is left un-themed in Light");
});
