import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./SystemSettings.tsx", import.meta.url), "utf8");
const globalStyles = readFileSync(new URL("../../styles/globals.css", import.meta.url), "utf8");

test("Save Changes remains controlled by dirty state and keeps readable disabled styling", () => {
  // also disabled while a save or a restore is running (one request at a time)
  assert.match(source, /disabled=\{!hasChanges \|\| busy\}/);
  assert.match(source, /onClick=\{save\}/);
  assert.match(source, /title=\{!hasChanges \? 'No unsaved changes' : undefined\}/);
  assert.match(source, /disabled:pointer-events-auto/);
  assert.match(source, /disabled:cursor-not-allowed/);
  assert.match(source, /disabled:bg-selected/);
  assert.match(source, /disabled:text-fg/);
  assert.match(source, /disabled:border-brand/);
  assert.match(source, /disabled:opacity-100/);
  assert.match(source, /disabled:hover:bg-selected/);
  assert.match(source, /system-settings-save/);
  assert.match(source, /\[\&_svg\]:text-current/);
  assert.match(globalStyles, /\.mpa-shell main button\.system-settings-save:disabled:not\(\.map-light-surface\):not\(\.map-light-surface \*\)\s*\{[^}]*color: #f1f5f9 !important/s);
});
