import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_API_TARGET, DEFAULT_PREVIEW_HOST, DEFAULT_PREVIEW_PORT, PREVIEW_OUT_DIR, parsePreviewArgs, previewApiBaseUrl } from "../../../scripts/pwaPreview.ts";

/** Phase 2D-C: the local production-preview options are safe by default and refuse anything that would expose services or weaken the guard. */

test("defaults: loopback 127.0.0.1:4173, API forwarded to the local Django dev server, build into the OS temp folder", () => {
  const options = parsePreviewArgs([]);
  assert.deepEqual(options, { host: DEFAULT_PREVIEW_HOST, port: DEFAULT_PREVIEW_PORT, apiTarget: DEFAULT_API_TARGET, build: true, outDir: PREVIEW_OUT_DIR });
  assert.deepEqual([options.host, options.port, options.apiTarget], ["127.0.0.1", 4173, "http://127.0.0.1:8000"]);
  assert.ok(!PREVIEW_OUT_DIR.toLowerCase().includes("mpa project"), "the preview build never goes inside the repository");
});

test("the compiled API base is the preview's own loopback origin, accepted by the production guard as a local preview", () => {
  assert.equal(previewApiBaseUrl({ host: "127.0.0.1", port: 4173 }), "http://127.0.0.1:4173/api/v1");
  assert.equal(previewApiBaseUrl({ host: "localhost", port: 4180 }), "http://localhost:4180/api/v1");
  assert.equal(previewApiBaseUrl({ host: "::1", port: 4173 }), "http://[::1]:4173/api/v1");
});

test("options: port, no-build, api target and out folder are accepted", () => {
  const options = parsePreviewArgs(["--port", "4180", "--no-build", "--api-target", "http://localhost:8001/"]);
  assert.deepEqual([options.port, options.build, options.apiTarget], [4180, false, "http://localhost:8001"]);
});

test("refuses non-loopback binding, non-loopback API targets, bad ports and unknown flags (no LAN or public exposure)", () => {
  for (const [args, message] of [
    [["--host", "0.0.0.0"], /loopback only/],
    [["--host", "192.168.1.20"], /loopback only/],
    [["--api-target", "http://192.168.1.20:8000"], /loopback address/],
    [["--api-target", "https://api.example.org"], /loopback address/],
    [["--api-target", "http://127.0.0.1:8000/api/v1"], /origin only/],
    [["--api-target", "http://user:pw@127.0.0.1:8000"], /origin only/],
    [["--api-target", "not a url"], /absolute http/],
    [["--port", "0"], /1 to 65535/],
    [["--port", "99999"], /1 to 65535/],
    [["--port"], /needs a value/],
    [["--lan"], /Unknown option/],
  ] as Array<[string[], RegExp]>) {
    assert.throws(() => parsePreviewArgs(args), message, args.join(" "));
  }
});

test("the script never enables the insecure-API opt-in and never edits .env files", () => {
  const source = readFileSync(new URL("../../../scripts/pwaPreview.ts", import.meta.url), "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.equal(/MPA_ALLOW_INSECURE_API/.test(code), false, "no insecure opt-in in code");
  assert.equal(/writeFile|appendFile|["'`/\\]\.env(\.[a-z]+)?["'`]/.test(code), false, "no file writes and no .env file names");
  assert.match(code, /strictPort: true/, "a busy port fails instead of silently moving");
});

test("npm script is wired", () => {
  const scripts = (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { scripts: Record<string, string> }).scripts;
  assert.equal(scripts["preview:pwa"], "node --experimental-strip-types scripts/pwaPreview.ts");
  assert.equal(scripts.dev, "vite", "the normal dev workflow is unchanged");
});
