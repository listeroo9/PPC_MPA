import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { assetAllowlist, computeBuildId, injectBuildMeta, renderServiceWorker, staticFileNames } from "../../../scripts/vitePwaBuild.ts";

const files = ["index.html", "assets/index-AAAA1111.js", "assets/Dashboard-BBBB2222.js", "assets/index-CCCC3333.css", "assets/Dark_Mode-DDDD4444.jpg"];

test("the build identifier is stable for the same files and independent of order", () => {
  assert.equal(computeBuildId(files), computeBuildId([...files].reverse()));
  assert.match(computeBuildId(files), /^[0-9a-f]{16}$/);
});

test("the build identifier changes when an application asset changes, and ignores generated/HTML/map files", () => {
  const changed = files.map((name) => (name === "assets/index-AAAA1111.js" ? "assets/index-ZZZZ9999.js" : name));
  assert.notEqual(computeBuildId(files), computeBuildId(changed));
  assert.notEqual(computeBuildId(files), computeBuildId([...files, "assets/New-EEEE5555.js"]));
  assert.equal(computeBuildId(files), computeBuildId([...files, "sw.js", "version.json", "assets/index-AAAA1111.js.map", "other.html"]));
  assert.deepEqual(staticFileNames([...files, "sw.js", "version.json"]), staticFileNames(files));
  assert.throws(() => computeBuildId(["index.html"]));
});

test("the allowlist is the exact emitted assets plus the icon PNGs, nothing else", () => {
  const list = assetAllowlist([...files, "sw.js", "version.json", "robots.txt"], ["icon-192.png", "notes.txt"]);
  assert.deepEqual(list, ["/assets/Dark_Mode-DDDD4444.jpg", "/assets/Dashboard-BBBB2222.js", "/assets/index-AAAA1111.js", "/assets/index-CCCC3333.css", "/icons/icon-192.png"]);
});

test("the service worker is rendered from the template with the identifier and allowlist, and fails on leftovers", () => {
  const template = readFileSync(resolve(process.cwd(), "src/sw/sw.template.js"), "utf8");
  const a = renderServiceWorker(template, "aaaaaaaaaaaaaaaa", ["/assets/x-1.js"]);
  const b = renderServiceWorker(template, "bbbbbbbbbbbbbbbb", ["/assets/x-1.js"]);
  assert.match(a, /const BUILD_ID = "aaaaaaaaaaaaaaaa";/);
  assert.match(a, /const ASSET_ALLOWLIST = \["\/assets\/x-1\.js"\];/);
  assert.notEqual(a, b, "a different build identifier produces different worker bytes");
  assert.equal(a, renderServiceWorker(template, "aaaaaaaaaaaaaaaa", ["/assets/x-1.js"]), "same inputs give identical bytes");
  assert.doesNotMatch(a, /__[A-Z][A-Z_]+__/);
  assert.throws(() => renderServiceWorker(`${template}\nconst x = "__UNKNOWN_TOKEN__";`, "aaaaaaaaaaaaaaaa", []), /unreplaced/);
});

test("the build meta is added once and updated in place", () => {
  const html = "<html><head><title>x</title></head><body></body></html>";
  const once = injectBuildMeta(html, "aaaaaaaaaaaaaaaa");
  assert.match(once, /<meta name="mpa-build" content="aaaaaaaaaaaaaaaa" \/>/);
  const twice = injectBuildMeta(once, "bbbbbbbbbbbbbbbb");
  assert.equal(twice.match(/name="mpa-build"/g)?.length, 1);
  assert.match(twice, /content="bbbbbbbbbbbbbbbb"/);
  assert.throws(() => injectBuildMeta("<html></html>", "aaaaaaaaaaaaaaaa"));
});
