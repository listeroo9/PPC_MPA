/**
 * PWA icon generator (deterministic, re-runnable). Canonical artwork: `src/assets/PWA_512x512.png` (512x512) and its
 * designer-supplied 192px rendering `src/assets/PWA_192x192.png`. Both are read only, never modified.
 *
 *   node scripts/generate-pwa-icons.mjs                 # writes public/icons/*
 *   node scripts/generate-pwa-icons.mjs --out <dir>     # writes to another folder (used by the icon test)
 *   node scripts/generate-pwa-icons.mjs --src <dir>     # reads PWA_192x192.png / PWA_512x512.png from another folder (tests)
 *
 * The artwork is a pre-rounded, bevelled blue tile with TRANSPARENT corners and a white whale-and-wave logo that reaches ~0.46
 * of the width from the centre. That is right for a normal app icon, but not for the two roles where the platform applies its
 * own shape:
 *
 * - icon-192.png / icon-512.png (manifest purpose "any"): byte-for-byte copies of the two source files. The rounded tile and
 *   its transparent corners are part of the intended look; nothing is resampled.
 * - icon-maskable-192.png / icon-maskable-512.png (purpose "maskable"): Android crops these to a circle, squircle, etc., and
 *   only the central circle of radius 0.40 is guaranteed visible. Each is a FULL-BLEED, FULLY OPAQUE square: the tile's own
 *   vertical blue gradient (sampled row by row from the artwork) extended to the edges, with the artwork's logo area (inside the
 *   tile's rim, softly feathered, logo shading and all) re-centred on the logo and scaled so the logo stays within 0.36 of the
 *   centre (a margin inside the 0.40 safe zone). No rounded corners are baked in.
 * - apple-touch-icon.png (180x180): iOS ignores manifest icons, rounds the corners itself and fills transparency with black, so
 *   it gets the same full-bleed, opaque composition with the logo within 0.40 of the centre.
 * - favicon-32.png: the 512 artwork downscaled once (keeps the rounded tile; transparency is fine in browser tabs).
 *
 * Every derived file is drawn from the 512 original in one step (no chained resampling). Rendering uses the Playwright Chromium
 * canvas the project already depends on (no new package); for a given Chromium build the output is byte-identical on every run.
 * The script fails with a clear message if a source file is missing, is not a PNG, or has the wrong dimensions, or if the logo
 * would not fit the safe zone.
 */
import { chromium } from "playwright";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outArgument = process.argv.indexOf("--out");
const outDir = outArgument > -1 ? resolve(process.argv[outArgument + 1] ?? "") : resolve(root, "public", "icons");
const srcArgument = process.argv.indexOf("--src");
const srcDir = srcArgument > -1 ? resolve(process.argv[srcArgument + 1] ?? "") : resolve(root, "src", "assets");

/** Logo pixels: fully opaque, bright and unsaturated (the white mark); the same rule as src/app/test-utils/pngPixels.ts. */
const LOGO_RULE = { minAlpha: 250, minBrightness: 170, maxSaturation: 0.15 };
const MASKABLE_LOGO_RADIUS = 0.36; // safe zone is 0.40; keep a margin for antialiasing
const APPLE_LOGO_RADIUS = 0.40; // iOS applies its own rounded-square mask, which keeps far more than the circle

function sourcePng(size) {
  const path = resolve(srcDir, `PWA_${size}x${size}.png`);
  if (!existsSync(path)) throw new Error(`Missing source artwork: ${path}`);
  const bytes = readFileSync(path);
  if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error(`Not a PNG file: ${path}`);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width !== size || height !== size) throw new Error(`${path} is ${width}x${height}; expected ${size}x${size}.`);
  return { path, bytes };
}

const source512 = sourcePng(512);
const source192 = sourcePng(192);
mkdirSync(outDir, { recursive: true });

// "any" icons: the designer's own renderings, unchanged.
copyFileSync(source192.path, resolve(outDir, "icon-192.png"));
copyFileSync(source512.path, resolve(outDir, "icon-512.png"));
console.log("copied icon-192.png and icon-512.png (purpose any) from the source artwork");

const jobs = [
  { file: "icon-maskable-512.png", size: 512, kind: "fullBleed", logoRadius: MASKABLE_LOGO_RADIUS },
  { file: "icon-maskable-192.png", size: 192, kind: "fullBleed", logoRadius: MASKABLE_LOGO_RADIUS },
  { file: "apple-touch-icon.png", size: 180, kind: "fullBleed", logoRadius: APPLE_LOGO_RADIUS },
  { file: "favicon-32.png", size: 32, kind: "downscale" },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const job of jobs) {
    const result = await page.evaluate(async ({ data, job, rule }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const W = img.naturalWidth;
      const source = document.createElement("canvas");
      source.width = W;
      source.height = W;
      const sctx = source.getContext("2d");
      sctx.drawImage(img, 0, 0);
      const pixels = sctx.getImageData(0, 0, W, W).data;
      const at = (x, y) => (y * W + x) * 4;
      const isLogo = (i) => {
        const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2], a = pixels[i + 3];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        return a >= rule.minAlpha && max >= rule.minBrightness && (max === 0 ? 0 : (max - min) / max) <= rule.maxSaturation;
      };

      const out = document.createElement("canvas");
      out.width = job.size;
      out.height = job.size;
      const ctx = out.getContext("2d");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      if (job.kind === "downscale") {
        ctx.drawImage(img, 0, 0, job.size, job.size);
      } else {
        // 1. Logo geometry in source pixels: bounding-box centre, and the farthest logo pixel from it.
        let x0 = W, y0 = W, x1 = 0, y1 = 0;
        for (let y = 0; y < W; y += 1) for (let x = 0; x < W; x += 1) {
          if (isLogo(at(x, y))) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
        }
        if (x1 <= x0) throw new Error("No logo pixels found in the source artwork.");
        const cx = (x0 + x1 + 1) / 2, cy = (y0 + y1 + 1) / 2;
        let extent = 0;
        for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) {
          if (isLogo(at(x, y))) extent = Math.max(extent, Math.hypot(x + 0.5 - cx, y + 0.5 - cy));
        }
        const scale = (job.logoRadius * W) / extent; // source px -> unit square of side W, logo radius = logoRadius * W

        // 2. The tile's clean interior: a rounded rectangle 3% inside the outer edge, which excludes the rim highlight, the bevel
        //    and the transparent rounded corners. Every logo pixel must lie inside it.
        const inset = 0.03 * W, cornerRadius = 0.17 * W, half = W / 2 - inset;
        const intoInterior = (sx, sy) => {
          // nearest point of the interior rounded rectangle to (sx, sy), in source pixel coordinates
          let qx = Math.max(-half, Math.min(half, sx - W / 2));
          let qy = Math.max(-half, Math.min(half, sy - W / 2));
          const edge = half - cornerRadius;
          if (Math.abs(qx) > edge && Math.abs(qy) > edge) {
            const ccx = Math.sign(qx) * edge, ccy = Math.sign(qy) * edge;
            const distance = Math.hypot(qx - ccx, qy - ccy);
            if (distance > cornerRadius) { qx = ccx + (qx - ccx) * (cornerRadius / distance); qy = ccy + (qy - ccy) * (cornerRadius / distance); }
          }
          return [Math.min(W - 1, Math.max(0, Math.floor(qx + W / 2))), Math.min(W - 1, Math.max(0, Math.floor(qy + W / 2)))];
        };
        for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) {
          if (!isLogo(at(x, y))) continue;
          const [nx, ny] = intoInterior(x + 0.5, y + 0.5);
          if (nx !== x || ny !== y) throw new Error("The logo reaches the tile rim; it cannot be extended safely.");
        }

        // 3. Edge extension: a canvas covering everything the output square shows, in source pixels. Inside the interior it is the
        //    artwork itself; outside, each pixel repeats the nearest interior pixel, so the tile's own gradient continues to the
        //    edges with no seam and no rounded corner. Fully opaque by construction.
        const reach = W / 2 / scale; // source px from the logo centre to the output edge
        const ex0 = Math.floor(cx - reach) - 2, ey0 = Math.floor(cy - reach) - 2;
        const M = Math.ceil(2 * reach) + 4;
        const extended = document.createElement("canvas");
        extended.width = M;
        extended.height = M;
        const ectx = extended.getContext("2d");
        const filled = ectx.createImageData(M, M);
        for (let j = 0; j < M; j += 1) for (let i = 0; i < M; i += 1) {
          const [sx, sy] = intoInterior(ex0 + i + 0.5, ey0 + j + 0.5);
          const from = at(sx, sy), to = (j * M + i) * 4;
          filled.data[to] = pixels[from];
          filled.data[to + 1] = pixels[from + 1];
          filled.data[to + 2] = pixels[from + 2];
          filled.data[to + 3] = 255;
        }
        ectx.putImageData(filled, 0, 0);

        // 4. Draw once, scaled so the logo radius is job.logoRadius of the output and its bounding box is centred.
        const N = job.size;
        const pxPerSource = (scale * N) / W; // output px per source px
        ctx.drawImage(extended, N / 2 + (ex0 - cx) * pxPerSource, N / 2 + (ey0 - cy) * pxPerSource, M * pxPerSource, M * pxPerSource);
      }

      const blob = await new Promise((done) => out.toBlob(done, "image/png"));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    }, { data: source512.bytes.toString("base64"), job, rule: LOGO_RULE });
    writeFileSync(resolve(outDir, job.file), Buffer.from(result, "base64"));
    console.log(`wrote ${job.file} (${job.size}x${job.size}, ${job.kind === "downscale" ? "downscaled" : `full-bleed opaque, logo radius ${job.logoRadius}`})`);
  }
} finally {
  await browser.close();
}
