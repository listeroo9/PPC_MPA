import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

/**
 * Phase 2D-B: the icon generator is reproducible and the committed icons are its current output.
 * Runs `scripts/generate-pwa-icons.mjs` (Playwright Chromium canvas) into temp folders only; public/icons is never written.
 */
const root = process.cwd();
const script = resolve(root, "scripts/generate-pwa-icons.mjs");
const FILES = ["icon-192.png", "icon-512.png", "icon-maskable-192.png", "icon-maskable-512.png", "apple-touch-icon.png", "favicon-32.png"];

function generate(outDir: string, srcDir?: string) {
  return spawnSync(process.execPath, [script, "--out", outDir, ...(srcDir ? ["--src", srcDir] : [])], { cwd: root, encoding: "utf8" });
}

test("two runs produce byte-identical icons, equal to the committed public/icons", { timeout: 240_000 }, () => {
  const work = mkdtempSync(join(tmpdir(), "mpa-icons-"));
  try {
    for (const run of ["a", "b"]) {
      const result = generate(join(work, run));
      assert.equal(result.status, 0, result.stderr);
    }
    for (const file of FILES) {
      const a = readFileSync(join(work, "a", file));
      assert.ok(a.equals(readFileSync(join(work, "b", file))), `${file}: deterministic`);
      assert.ok(a.equals(readFileSync(resolve(root, "public/icons", file))), `${file}: public/icons is the generator's current output (re-run the generator)`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("missing, non-PNG or wrongly sized source artwork fails with a clear message and writes nothing", { timeout: 120_000 }, () => {
  const work = mkdtempSync(join(tmpdir(), "mpa-icons-bad-"));
  try {
    const source = join(work, "src");
    execFileSync(process.execPath, ["-e", `require("node:fs").mkdirSync(${JSON.stringify(source)}, { recursive: true })`]);
    const out = join(work, "out");

    const missing = generate(out, source);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Missing source artwork: .*PWA_512x512\.png/);

    copyFileSync(resolve(root, "src/assets/PWA_512x512.png"), join(source, "PWA_512x512.png"));
    writeFileSync(join(source, "PWA_192x192.png"), "not an image");
    const notPng = generate(out, source);
    assert.notEqual(notPng.status, 0);
    assert.match(notPng.stderr, /Not a PNG file: .*PWA_192x192\.png/);

    copyFileSync(resolve(root, "src/assets/PWA_512x512.png"), join(source, "PWA_192x192.png"));
    const wrongSize = generate(out, source);
    assert.notEqual(wrongSize.status, 0);
    assert.match(wrongSize.stderr, /PWA_192x192\.png is 512x512; expected 192x192/);

    assert.throws(() => readFileSync(join(out, "icon-maskable-512.png")), "nothing was generated from invalid input");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
