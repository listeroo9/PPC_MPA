import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { build } from "vite";
import { validateApiBaseUrl } from "../../../scripts/apiBaseUrlGuard.ts";

/**
 * Production-build API URL guard. Pure rules first, then REAL `vite build` runs (output kept in memory, nothing written) for the three cases the
 * deployment cares about: variable missing, local-development URL, valid HTTPS URL. Only example.test hosts are used; the developer's own
 * .env.local is never read (builds point `envDir` at an empty temp directory) and no configured value is printed.
 */

const bad = (value: string | undefined, allowInsecure = false) => {
  const verdict = validateApiBaseUrl(value, { allowInsecure });
  assert.equal(verdict.ok, false, `expected rejection for ${JSON.stringify(value)}`);
  return verdict.ok ? "" : verdict.message;
};
const good = (value: string, allowInsecure = false) => {
  const verdict = validateApiBaseUrl(value, { allowInsecure });
  assert.equal(verdict.ok, true, `expected acceptance for ${value}`);
  return verdict.ok ? verdict.kind : "";
};

test("missing, empty and whitespace-only values are rejected with an actionable message naming the variable", () => {
  for (const value of [undefined, "", "   "]) {
    const message = bad(value);
    assert.match(message, /VITE_API_BASE_URL is not set/);
    assert.match(message, /\.env\.local|build environment/);
    assert.match(message, /rebuild/);
  }
});

test("HTTPS is accepted for any host; no host is hardcoded", () => {
  assert.equal(good("https://api.example.test/api/v1"), "https");
  assert.equal(good("https://203.0.113.10:8443/api/v1"), "https");
  assert.equal(good(" https://api.example.test/api/v1 "), "https");
});

test("http to a loopback host is accepted as a local production preview", () => {
  for (const url of ["http://localhost:8000/api/v1", "http://127.0.0.1:8000/api/v1", "http://127.1.2.3:8000/api/v1", "http://[::1]:8000/api/v1", "http://app.localhost:8000/api/v1"]) {
    assert.equal(good(url), "loopback-http", url);
  }
});

test("http to any non-loopback host is rejected for a public deployment, and only an explicit opt-in accepts a LAN preview", () => {
  for (const url of ["http://api.example.test/api/v1", "http://192.0.2.7:8000/api/v1", "http://10.0.0.5:8000/api/v1", "http://localhost.example.test/api/v1"]) {
    const message = bad(url);
    assert.match(message, /plain http/);
    assert.match(message, /MPA_ALLOW_INSECURE_API=true/);
    assert.doesNotMatch(message, new RegExp(url.split("//")[1].split("/")[0].replace(/[.[\]]/g, "\\$&")), "the configured host is not echoed");
    assert.equal(good(url, true), "insecure-opt-in", `${url} with the explicit opt-in`);
  }
});

test("malformed values, other schemes and embedded credentials are rejected without echoing the value", () => {
  assert.match(bad("api.example.test/api/v1"), /not a valid absolute URL/);
  assert.match(bad("/api/v1"), /not a valid absolute URL/);
  assert.match(bad("ftp://api.example.test/api/v1"), /must use https/);
  const withCredentials = bad("https://user:secret@api.example.test/api/v1");
  assert.match(withCredentials, /credentials/);
  assert.doesNotMatch(withCredentials, /secret|user:/);
  assert.match(bad("http://user:secret@127.0.0.1:8000/api/v1"), /credentials/);
});

// ---------- real builds ----------

const root = process.cwd();
const keys = ["VITE_API_BASE_URL", "MPA_ALLOW_INSECURE_API"] as const;

async function tryBuild(value: string | undefined, extra: Record<string, string> = {}) {
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const emptyEnvDir = mkdtempSync(join(tmpdir(), "mpa-envdir-"));
  for (const key of keys) delete process.env[key];
  if (value !== undefined) process.env.VITE_API_BASE_URL = value;
  Object.assign(process.env, extra);
  try {
    return await build({ configFile: resolve(root, "vite.config.ts"), envDir: emptyEnvDir, logLevel: "silent", build: { write: false } });
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(emptyEnvDir, { recursive: true, force: true });
  }
}

type Output = { output: Array<{ fileName: string; type: string; code?: string; source?: string | Uint8Array }> };
const outputs = (result: unknown) => (Array.isArray(result) ? (result as Output[]) : [result as Output]).flatMap((entry) => entry.output);
const sourceOf = (file: Output["output"][number]) => (file.type === "chunk" ? file.code ?? "" : String(file.source ?? ""));

test("real build: the variable absent (or empty) fails the production build with the actionable message", { timeout: 120_000 }, async () => {
  await assert.rejects(tryBuild(undefined), (error: Error) => /VITE_API_BASE_URL is not set/.test(error.message) && /rebuild/.test(error.message));
  await assert.rejects(tryBuild(""), /VITE_API_BASE_URL is not set/);
});

test("real build: a public http URL fails, and the error does not echo the value", { timeout: 120_000 }, async () => {
  await assert.rejects(tryBuild("http://api.example.test/api/v1"), (error: Error) => /plain http/.test(error.message) && !error.message.includes("api.example.test"));
});

test("real build: a local-development URL succeeds and the PWA build outputs are intact", { timeout: 300_000 }, async () => {
  const files = outputs(await tryBuild("http://localhost:8123/api/v1"));
  const names = files.map((file) => file.fileName);
  assert.ok(names.includes("sw.js") && names.includes("version.json"), "service worker and version file are still emitted");
  assert.ok(files.some((file) => file.type === "chunk" && sourceOf(file).includes("http://localhost:8123/api/v1")), "the configured URL is what the bundle targets");
  assert.ok(sourceOf(files.find((file) => file.fileName === "index.html")!).includes('name="mpa-build"'), "build identifier is still injected");
});

test("real build: a valid HTTPS URL succeeds, targets that URL, and keeps the service worker free of API hosts", { timeout: 300_000 }, async () => {
  const files = outputs(await tryBuild("https://api.example.test/api/v1"));
  assert.ok(files.some((file) => file.type === "chunk" && sourceOf(file).includes("https://api.example.test/api/v1")));
  const worker = sourceOf(files.find((file) => file.fileName === "sw.js")!);
  assert.doesNotMatch(worker, /example\.test|127\.0\.0\.1|localhost/);
  const version = JSON.parse(sourceOf(files.find((file) => file.fileName === "version.json")!)) as { buildId: string };
  assert.match(version.buildId, /^[0-9a-f]{16}$/);
});

test("real build: an explicit opt-in lets a LAN-style http URL build (local presentation only)", { timeout: 300_000 }, async () => {
  const files = outputs(await tryBuild("http://192.0.2.7:8000/api/v1", { MPA_ALLOW_INSECURE_API: "true" }));
  assert.ok(files.some((file) => file.fileName === "sw.js"));
});
