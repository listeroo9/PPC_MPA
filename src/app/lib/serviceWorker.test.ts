import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
  dismissUpdatePrompt,
  getPwaUpdateState,
  isChunkLoadError,
  markUpdateRequired,
  parseVersionPayload,
  readLoadedBuildId,
  resetPwaUpdateState,
  subscribePwaUpdate,
} from "./serviceWorker.ts";

beforeEach(() => resetPwaUpdateState());

test("version.json is accepted only as a 16-hex build identifier", () => {
  assert.equal(parseVersionPayload('{"buildId":"0123456789abcdef"}'), "0123456789abcdef");
  for (const bad of ["", "<!doctype html><html></html>", "{}", '{"buildId":"short"}', '{"buildId":12}', '{"buildId":"0123456789ABCDEF"}', "null"]) {
    assert.equal(parseVersionPayload(bad), null, bad);
  }
});

test("the loaded build is read from the document meta and ignored when absent or malformed", () => {
  const doc = (content: string | null) => ({ querySelector: () => (content === null ? null : { getAttribute: () => content }) }) as unknown as Document;
  assert.equal(readLoadedBuildId(doc("0123456789abcdef")), "0123456789abcdef");
  assert.equal(readLoadedBuildId(doc(null)), null);
  assert.equal(readLoadedBuildId(doc("nope")), null);
  assert.equal(readLoadedBuildId(undefined), null);
});

test("chunk-load failures are recognised across browsers; ordinary errors are not", () => {
  assert.equal(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/Reports-1.js")), true);
  assert.equal(isChunkLoadError(new TypeError("error loading dynamically imported module")), true);
  assert.equal(isChunkLoadError(new TypeError("Importing a module script failed.")), true);
  assert.equal(isChunkLoadError(new Error("Unable to preload CSS for /assets/x.css")), true);
  assert.equal(isChunkLoadError({ name: "ChunkLoadError", message: "" }), true);
  for (const other of [new Error("Network error"), new TypeError("x is undefined"), null, undefined, "Failed to fetch dynamically imported module"]) {
    assert.equal(isChunkLoadError(other), false);
  }
});

test("detection only raises the prompt state; it never performs a reload", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  let reloads = 0;
  (globalThis as { window?: unknown }).window = { location: { reload: () => { reloads += 1; } } };
  try {
    let notifications = 0;
    const unsubscribe = subscribePwaUpdate(() => { notifications += 1; });
    assert.deepEqual(getPwaUpdateState(), { updateReady: false, reason: null, dismissed: false });
    markUpdateRequired("version");
    markUpdateRequired("worker");
    assert.deepEqual(getPwaUpdateState(), { updateReady: true, reason: "version", dismissed: false });
    assert.equal(notifications, 1, "repeat detections do not re-notify");
    assert.equal(reloads, 0);
    unsubscribe();
  } finally {
    (globalThis as { window?: unknown }).window = originalWindow;
  }
});

test("'Later' dismisses a version prompt, but a chunk failure always re-raises it", () => {
  markUpdateRequired("worker");
  dismissUpdatePrompt();
  assert.equal(getPwaUpdateState().dismissed, true);
  markUpdateRequired("version");
  assert.equal(getPwaUpdateState().dismissed, true, "another version detection does not nag");
  markUpdateRequired("chunk");
  assert.deepEqual(getPwaUpdateState(), { updateReady: true, reason: "chunk", dismissed: false });
  dismissUpdatePrompt();
  assert.equal(getPwaUpdateState().dismissed, false, "a chunk failure cannot be dismissed away");
});
