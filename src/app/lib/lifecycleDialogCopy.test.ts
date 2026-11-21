import assert from "node:assert/strict";
import test from "node:test";

import { lifecycleDialogCopy } from "./lifecycleDialogCopy.ts";
import type { WorkspaceLifecycleKind } from "./workspaceActions.ts";

const KINDS: WorkspaceLifecycleKind[] = ["mpa-archive", "mpa-reactivate", "component-retire", "component-reactivate"];

test("Admin wording acts now and says it is a direct, unreviewed audited action; Staff wording is a request", () => {
  for (const kind of KINDS) {
    const direct = lifecycleDialogCopy(kind, true);
    assert.match(direct.summary, /takes effect immediately/);
    assert.match(direct.summary, /direct Admin action/);
    assert.match(direct.summary, /not independently reviewed/);
    assert.doesNotMatch(direct.title + direct.confirmLabel, /Request|Submit/);
    const request = lifecycleDialogCopy(kind, false);
    assert.match(request.summary, /Nothing changes until an Admin approves it/);
    assert.match(request.title, /^Request /);
    assert.equal(request.confirmLabel, "Submit request");
    assert.equal(request.destructive, false, "a request is never styled as a destructive action");
  }
});

test("titles match the role-based action labels", () => {
  assert.deepEqual(KINDS.map((kind) => lifecycleDialogCopy(kind, true).title), ["Archive MPA", "Reactivate MPA", "Retire component", "Reactivate component"]);
  assert.deepEqual(KINDS.map((kind) => lifecycleDialogCopy(kind, false).title), [
    "Request MPA archive", "Request MPA reactivation", "Request component retirement", "Request component reactivation",
  ]);
});

test("a reason is required for archive and retirement only, and only a direct Admin archive or retirement is destructive", () => {
  assert.deepEqual(KINDS.map((kind) => lifecycleDialogCopy(kind, true).reasonRequired), [true, false, true, false]);
  assert.deepEqual(KINDS.map((kind) => lifecycleDialogCopy(kind, false).reasonRequired), [true, false, true, false]);
  assert.deepEqual(KINDS.map((kind) => lifecycleDialogCopy(kind, true).destructive), [true, false, true, false]);
});

test("effects state the public map and Researcher API consequences and that reactivation creates no boundary", () => {
  const archive = lifecycleDialogCopy("mpa-archive", true).effects.join(" ");
  assert.match(archive, /leaves the public map/);
  assert.match(archive, /Researcher API MPA and spatial datasets/);
  assert.match(archive, /flagged as unavailable/);
  assert.match(archive, /fail as stale/);
  assert.match(lifecycleDialogCopy("mpa-reactivate", true).effects.join(" "), /No boundary is created, changed or published/);
  assert.match(lifecycleDialogCopy("component-reactivate", true).effects.join(" "), /No boundary is created or published/);
  assert.match(lifecycleDialogCopy("component-retire", true).effects.join(" "), /last active top-level component/);
});
