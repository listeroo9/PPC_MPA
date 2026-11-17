import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "");
const WALLPAPER = strip(read("../../styles/wallpaper.css"));
const THEME = strip(read("../../styles/theme.css"));
const GLASS = strip(read("../../styles/glass.css"));
const LIGHT = strip(read("../../styles/light.css"));
const BOOT = strip(read("../../styles/boot.css"));
const lightStart = THEME.indexOf(':root[data-theme="light"]');
const DARK_BLOCK = THEME.slice(0, lightStart);
const LIGHT_BLOCK = THEME.slice(lightStart);
const alpha = (block: string, name: string) => Number(new RegExp(String.raw`--${name}:\s*rgba\(\d+, \d+, \d+, ([\d.]+)\)`).exec(block)![1]);

test("the wallpaper uses the exact on-disk filenames (case-sensitive: Dark_Mode.jpg has a capital M) and both files exist", () => {
  const files = readdirSync(new URL("../../assets/", import.meta.url));
  for (const name of ["Dark_Mode.jpg", "Light_Mode.jpg"]) assert.ok(files.includes(name), `${name} exists with exactly this case (a Linux build is case-sensitive)`);
  const component = read("../components/ShellWallpaper.tsx");
  assert.match(component, /from "\.\.\/\.\.\/assets\/Dark_Mode\.jpg"/);
  assert.match(component, /from "\.\.\/\.\.\/assets\/Light_Mode\.jpg"/);
});

test("scope: the wallpaper is mounted ONCE, in App.tsx, above the router, so every route inherits it; the page wrappers of every layout are the translucent wash, never an opaque canvas", () => {
  const importers: string[] = [];
  const walk = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) { if (entry.name !== "node_modules") walk(child); }
      else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) && /ShellWallpaper/.test(readFileSync(child, "utf8"))) importers.push(child.pathname.split("/src/app/")[1] ?? child.pathname);
    }
  };
  walk(new URL("../", import.meta.url));
  assert.deepEqual(importers.sort(), ["App.tsx", "components/ShellWallpaper.tsx"]);
  const app = read("../App.tsx");
  assert.match(app, /<ShellWallpaper \/>\s*\n\s*<DocumentTitle router=\{router\} \/>/, "mounted above the router, once");
  assert.ok(app.indexOf("<ShellWallpaper />") < app.indexOf("<RouterProvider"), "outside every route");
  const layout = read("../layouts/RootLayout.tsx");
  assert.equal(/ShellWallpaper/.test(layout), false, "the shell no longer mounts it (that would be authenticated-only)");
  assert.equal(/mpa-shell[^"]*\bbg-canvas\b/.test(layout), false, "the shell wrapper does not paint an opaque canvas over the wallpaper");
  assert.match(layout, /<main id="app-main"[^>]*className="shell-main /, "the authenticated page area is the washed region");
  assert.equal(/id="app-main"[^>]*\bbg-canvas\b/.test(layout), false, "main is not an opaque canvas");
  const wrappers: Array<[string, RegExp]> = [
    ["../components/public/AuthShell.tsx", /className="page-wash flex min-h-dvh flex-col pb-/],
    ["../pages/Landing.tsx", /<div ref=\{page\} className="page-wash min-h-dvh text-fg">/],
    ["../components/ResearcherPortalShell.tsx", /className="page-wash flex min-h-dvh flex-col pl-/],
    ["../pages/PublicMapViewer.tsx", /<div className="page-wash min-h-dvh text-fg">/],
    ["../pages/RequiredPasswordChange.tsx", /className="page-wash flex min-h-dvh items-center/],
  ];
  for (const [file, pattern] of wrappers) assert.match(read(file), pattern, `${file}: the page wrapper is the translucent wash (no opaque bg-canvas)`);
  assert.match(read("../pages/Landing.tsx"), /data-theme="dark" className="relative isolate overflow-hidden border-b border-line bg-canvas text-fg"/, "the Landing hero keeps its own opaque dark ocean");
});

test("layering: a fixed layer BEHIND the shell, both themes present, selected by data-theme and only once decoded; no blur and no !important in wallpaper.css", () => {
  assert.match(WALLPAPER, /\.shell-wallpaper \{[^}]*position: fixed;[^}]*inset: 0;[^}]*z-index: -1;[^}]*pointer-events: none;/);
  assert.match(WALLPAPER, /:root:not\(\[data-theme="light"\]\) \.shell-wallpaper__layer\[data-wallpaper="dark"\]\[data-ready\]/);
  assert.match(WALLPAPER, /:root\[data-theme="light"\] \.shell-wallpaper__layer\[data-wallpaper="light"\]\[data-ready\]/);
  assert.match(WALLPAPER, /\.shell-wallpaper__layer \{[^}]*opacity: 0;/, "a layer is invisible until it has decoded");
  assert.equal(/backdrop-filter|blur\(|!important/.test(WALLPAPER), false, "blur belongs in glass.css; nothing here needs !important");
  const component = read("../components/ShellWallpaper.tsx");
  assert.match(component, /aria-hidden="true"/, "decorative");
  assert.match(component, /decode\(\)/, "an image is only given to its layer after it has decoded");
  assert.match(component, /requestIdleCallback/, "the other theme's image is fetched at idle, not up front");
});

test("regression guard: <body> is transparent and <html> owns the canvas colour (an opaque body paints OVER anything at z-index -1: that hid the whole wallpaper once)", () => {
  assert.match(THEME, /body \{[^}]*background: transparent;/);
  assert.match(BOOT, /html \{ background-color: var\(--bg-canvas\); \}/);
});

const hex = (value: string) => [1, 3, 5].map((k) => parseInt(value.slice(k, k + 2), 16));
const lin = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]: number[]) => 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
const token = (block: string, name: string) => new RegExp(String.raw`--${name}:\s*(#[0-9a-fA-F]{6})`).exec(block)![1]!;

test("DARK: the picture is clipped (darken blend at --wallpaper-clip), so the brightest possible backdrop is COMPUTED from the tokens and every text token keeps >= 4.5:1 over it", () => {
  assert.match(WALLPAPER, /\.shell-wallpaper__layer\[data-wallpaper="dark"\] \{[^}]*background-color: var\(--wallpaper-clip\);[^}]*background-blend-mode: darken;/);
  const canvas = hex(token(DARK_BLOCK, "bg-canvas"));
  const clip = hex(token(DARK_BLOCK, "wallpaper-clip"));
  const total = 1 - (1 - alpha(DARK_BLOCK, "wallpaper-tint")) * (1 - alpha(DARK_BLOCK, "wallpaper-main-wash"));
  // the brightest a pixel can be after the clip and the whole wash (sRGB mixing, as the compositor does)
  const brightest = lum(clip.map((c, k) => (1 - total) * c + total * canvas[k]!));
  for (const name of ["text-muted", "text-secondary", "text-primary"]) {
    const text = lum(hex(token(DARK_BLOCK, name)));
    const contrast = (text + 0.05) / (brightest + 0.05);
    assert.ok(contrast >= 4.5, `Dark --${name} over the brightest possible backdrop (${brightest.toFixed(4)}) is ${contrast.toFixed(2)}:1`);
  }
  assert.ok(total >= 0.4 && total <= 0.6, `the total wash (${total.toFixed(3)}) leaves the ribbons visible (the old uniform 0.74 wash hid them)`);
});

test("LIGHT: aqua/mint is the cause of the over-saturation, so the picture is a colour blend over the canvas plus a soft-light copy for the wave shading, hue-rotated toward blue and desaturated; no tint or wash on top", () => {
  assert.match(WALLPAPER, /\.shell-wallpaper__layer\[data-wallpaper="light"\] \{[^}]*background-image: var\(--wallpaper-image, none\), var\(--wallpaper-image, none\);[^}]*background-color: var\(--bg-canvas\);[^}]*background-blend-mode: soft-light, color;[^}]*filter: hue-rotate\(20deg\) saturate\(0\.6\);/);
  assert.equal(alpha(LIGHT_BLOCK, "wallpaper-tint"), 0);
  assert.equal(alpha(LIGHT_BLOCK, "wallpaper-main-wash"), 0);
});

test("forced colours and print show the plain flat canvas; reduced transparency does NOT hide the wallpaper (an opaque picture is not a translucency effect, and Windows with Transparency effects off reports it: hiding it there made the feature invisible)", () => {
  assert.match(WALLPAPER, /@media \(forced-colors: active\), print \{[^}]*\.shell-wallpaper \{ display: none; \}[^}]*\.shell-main, \.page-wash \{ background-color: var\(--bg-canvas\); \}/);
  assert.equal(/@media[^{]*prefers-reduced-transparency[^{]*\{[^}]*(?:display: none|background-color: var\(--bg-canvas\))/.test(WALLPAPER), false, "no reduced-transparency rule may hide the wallpaper or replace the page wash with the flat canvas");
});

test("the sidebar's glass surface is chosen through two variables set in glass.css (blur supported / touch / reduced transparency); the gradients live in light.css, never in theme.css or glass.css", () => {
  assert.match(GLASS, /@supports[\s\S]*\[data-shell="app-sidebar"\] \{ --shell-surface-color: transparent; --shell-surface-image: var\(--shell-side-glass-image\); \}/);
  assert.match(GLASS, /\[data-shell="app-sidebar"\] \{ --shell-surface-color: var\(--shell-side-mid\); --shell-surface-image: var\(--shell-side-near-image\); \}/, "touch / phones: the near-opaque marine surface");
  assert.match(GLASS, /\[data-shell="app-sidebar"\] \{ --shell-surface-color: var\(--shell-side-mid\); --shell-surface-image: var\(--shell-side-solid-image\); \}/, "reduced transparency: the opaque surface");
  assert.match(LIGHT, /\.shell-marine \{[^}]*background-color: var\(--shell-surface-color, var\(--shell-side-mid\)\);[^}]*background-image: var\(--shell-surface-image,/, "the drawer (no data-shell) keeps the near-opaque default");
  assert.match(LIGHT, /:root \{[^}]*--shell-side-glass-image: linear-gradient[^}]*--shell-side-near-image: linear-gradient[^}]*--shell-side-solid-image: linear-gradient/);
  assert.equal(/backdrop-filter/.test(LIGHT), false, "light.css never mentions blur");
});
