/**
 * One-off PWA icon conversion (re-runnable). Reads the approved artwork `src/assets/PWA_192x192.jpg` and `PWA_512x512.jpg` (never modified) and
 * writes PNG deployment icons to `public/icons/`, using the Playwright Chromium canvas that the project already depends on (no new package).
 *
 *   node scripts/generate-pwa-icons.mjs
 *
 * - icon-192.png / icon-512.png: lossless re-encode of the supplied pixels (no resize, no crop, no redesign).
 * - icon-maskable-192.png / icon-maskable-512.png: byte-identical copies; the artwork is maskable-safe (farthest logo pixel is ~0.33 of the
 *   canvas width from the centre, the safe zone is 0.40).
 * - apple-touch-icon.png (180) and favicon-32.png: the only resamples, downscaled from the 512px original (opaque, no transparency).
 */
import { chromium } from "playwright";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "public", "icons");
mkdirSync(outDir, { recursive: true });

const source = (size) => readFileSync(resolve(root, "src", "assets", `PWA_${size}x${size}.jpg`)).toString("base64");
const jobs = [
  { file: "icon-192.png", from: 192, size: 192 },
  { file: "icon-512.png", from: 512, size: 512 },
  { file: "apple-touch-icon.png", from: 512, size: 180 },
  { file: "favicon-32.png", from: 512, size: 32 },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const job of jobs) {
    const base64 = await page.evaluate(async ({ data, size }) => {
      const img = new Image();
      img.src = `data:image/jpeg;base64,${data}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, size, size);
      const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    }, { data: source(job.from), size: job.size });
    writeFileSync(resolve(outDir, job.file), Buffer.from(base64, "base64"));
    console.log(`wrote public/icons/${job.file} (${job.size}x${job.size} from the ${job.from}px original)`);
  }
} finally {
  await browser.close();
}
copyFileSync(resolve(outDir, "icon-192.png"), resolve(outDir, "icon-maskable-192.png"));
copyFileSync(resolve(outDir, "icon-512.png"), resolve(outDir, "icon-maskable-512.png"));
console.log("copied maskable variants");
