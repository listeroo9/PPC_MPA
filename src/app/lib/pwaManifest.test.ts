import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { decodePng, logoExtent, pixelAt, transparentPixelCount } from "../test-utils/pngPixels.ts";

const root = process.cwd();
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
const manifest = JSON.parse(read("public/manifest.webmanifest")) as {
  id: string; name: string; short_name: string; start_url: string; scope: string; display: string; theme_color: string; background_color: string;
  icons: Array<{ src: string; sizes: string; type: string; purpose: string }>;
};

function pngSize(path: string): { width: number; height: number; colorType: number } {
  const bytes = readFileSync(resolve(root, path));
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `${path} is a PNG`);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colorType: bytes[25] };
}

test("manifest identity and display", () => {
  // Phase 2D-C1: the installed app (desktop shortcut, Start menu, title bar) uses the short name; the official full system title stays in
  // the application's own branding and documentation, not in the manifest.
  assert.equal(manifest.name, "PPC MPA");
  assert.equal(manifest.short_name, "PPC MPA");
  assert.ok(manifest.short_name.length <= 12);
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.id, "/");
});

test("manifest colours are the Dark canvas token", () => {
  const theme = read("src/styles/theme.css");
  const canvas = /--bg-canvas:\s*(#[0-9a-fA-F]{6})/.exec(theme)?.[1].toLowerCase();
  assert.equal(manifest.theme_color.toLowerCase(), canvas);
  assert.equal(manifest.background_color.toLowerCase(), canvas);
});

test("every manifest icon exists, is a PNG of the declared size, and 192/512 exist for both purposes", () => {
  for (const icon of manifest.icons) {
    const { width, height } = pngSize(icon.src.replace(/^\//, "public/"));
    assert.equal(`${width}x${height}`, icon.sizes, icon.src);
    assert.equal(icon.type, "image/png");
  }
  for (const purpose of ["any", "maskable"]) {
    for (const sizes of ["192x192", "512x512"]) {
      assert.ok(manifest.icons.some((icon) => icon.purpose === purpose && icon.sizes === sizes), `${purpose} ${sizes}`);
    }
  }
  assert.ok(manifest.icons.every((icon) => icon.purpose === "any" || icon.purpose === "maskable"), "no combined 'any maskable' entries");
});

test("apple-touch-icon and favicon sizes", () => {
  assert.deepEqual(pngSize("public/icons/apple-touch-icon.png"), { ...pngSize("public/icons/apple-touch-icon.png"), width: 180, height: 180 });
  assert.equal(pngSize("public/icons/favicon-32.png").width, 32);
});

// ---------------------------------------------------------------- Phase 2D-B: icon roles (see scripts/generate-pwa-icons.mjs)
const icon = (name: string) => decodePng(readFileSync(resolve(root, `public/icons/${name}`)));
const MASKABLE_SAFE_RADIUS = 0.40;

test("'any' icons are exact copies of the canonical PNG artwork (rounded tile and transparent corners kept)", () => {
  for (const size of ["192", "512"]) {
    const source = readFileSync(resolve(root, `src/assets/PWA_${size}x${size}.png`));
    assert.ok(readFileSync(resolve(root, `public/icons/icon-${size}.png`)).equals(source), `icon-${size}.png equals src/assets/PWA_${size}x${size}.png`);
    assert.ok(transparentPixelCount(decodePng(source)) > 0, "the source artwork itself has transparent corners (why maskable/iOS need their own files)");
  }
});

test("maskable icons are dedicated files: fully opaque, no baked-in rounded corners, and distinct from the 'any' icons", () => {
  for (const size of [192, 512]) {
    const name = `icon-maskable-${size}.png`;
    const image = icon(name);
    assert.deepEqual([image.width, image.height], [size, size], name);
    assert.equal(transparentPixelCount(image), 0, `${name}: every pixel opaque (corners included)`);
    for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]]) {
      const [r, g, b, a] = pixelAt(image, x, y);
      assert.equal(a, 255, `${name} corner ${x},${y} opaque`);
      assert.ok(b > r && b > 120, `${name} corner ${x},${y} is the artwork's blue (${r},${g},${b}), not black or white`);
    }
    assert.ok(!readFileSync(resolve(root, `public/icons/${name}`)).equals(readFileSync(resolve(root, `public/icons/icon-${size}.png`))), `${name} differs from the 'any' icon`);
  }
});

test("maskable logo stays inside the 0.40 safe zone and keeps a real, recognisable size", () => {
  const source = logoExtent(decodePng(readFileSync(resolve(root, "src/assets/PWA_512x512.png"))));
  assert.ok(source.radius > MASKABLE_SAFE_RADIUS, `the unmodified artwork would be unsafe (${source.radius.toFixed(3)}): the test can tell`);
  for (const size of [192, 512]) {
    const image = icon(`icon-maskable-${size}.png`);
    const { radius, logoPixels } = logoExtent(image);
    assert.ok(radius <= MASKABLE_SAFE_RADIUS, `icon-maskable-${size}: farthest logo pixel ${radius.toFixed(3)} of the width from the centre (limit ${MASKABLE_SAFE_RADIUS})`);
    assert.ok(radius >= 0.30, `icon-maskable-${size}: logo not shrunk away (${radius.toFixed(3)})`);
    assert.ok(logoPixels / (size * size) >= 0.12, `icon-maskable-${size}: logo covers ${(100 * logoPixels / (size * size)).toFixed(1)}% of the icon`);
  }
});

test("apple-touch-icon is opaque with no transparent or black corners and the logo inside the iOS rounding", () => {
  const image = icon("apple-touch-icon.png");
  assert.deepEqual([image.width, image.height], [180, 180]);
  assert.equal(transparentPixelCount(image), 0, "fully opaque: iOS would fill transparency with black");
  for (const [x, y] of [[0, 0], [179, 0], [0, 179], [179, 179]]) {
    const [r, g, b] = pixelAt(image, x, y);
    assert.ok(b > r && b > 120, `corner ${x},${y} is blue (${r},${g},${b})`);
  }
  const { radius } = logoExtent(image);
  assert.ok(radius <= 0.42 && radius >= 0.30, `logo radius ${radius.toFixed(3)}`);
});

test("favicon is a valid 32px PNG of the same artwork", () => {
  const image = icon("favicon-32.png");
  assert.deepEqual([image.width, image.height], [32, 32]);
  assert.ok(logoExtent(image).logoPixels > 20, "the white logo is still present at 32px");
});

test("manifest icon entries point to the right role-specific files", () => {
  const byPurpose = (purpose: string) => manifest.icons.filter((entry) => entry.purpose === purpose).map((entry) => entry.src).sort();
  assert.deepEqual(byPurpose("any"), ["/icons/icon-192.png", "/icons/icon-512.png"]);
  assert.deepEqual(byPurpose("maskable"), ["/icons/icon-maskable-192.png", "/icons/icon-maskable-512.png"]);
});

test("the earlier JPG artwork is kept unchanged (no longer a generator input)", () => {
  assert.equal(readFileSync(resolve(root, "src/assets/PWA_192x192.jpg")).length, 7693);
  assert.equal(readFileSync(resolve(root, "src/assets/PWA_512x512.jpg")).length, 25489);
});

test("index.html wires the manifest, icons, theme-color, safe-area viewport and light pre-paint theme-color", () => {
  const html = read("index.html");
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png"/);
  assert.match(html, /<link rel="icon"[^>]*href="\/icons\/favicon-32\.png"/);
  assert.match(html, /<meta name="theme-color" content="#071521"/);
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /apple-mobile-web-app-title" content="PPC MPA"/);
  assert.match(html, /#e4eff5/, "Light users get the Light theme-color before first paint");
});

test("offline page is self-contained and honest", () => {
  const html = read("public/offline.html");
  assert.match(html, /needs an internet connection/);
  assert.match(html, /Nothing you do here is saved or queued/);
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href="https?:/, "no external scripts or stylesheets");
});
