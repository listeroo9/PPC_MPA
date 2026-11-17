import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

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
  assert.equal(manifest.name, "Puerto Princesa Marine Protected Area Dynamic Management and Spatial Information System");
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

test("maskable icons are byte-identical to the 'any' icons (the artwork is already inside the safe zone)", () => {
  for (const size of ["192", "512"]) {
    assert.ok(readFileSync(resolve(root, `public/icons/icon-${size}.png`)).equals(readFileSync(resolve(root, `public/icons/icon-maskable-${size}.png`))));
  }
});

test("the original approved JPGs are preserved at their original sizes", () => {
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
