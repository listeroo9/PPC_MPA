import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../api/errors.ts";
import { SafeguardCancelled } from "./proposalSafeguards.ts";
import { createSaveLog, describeSaveStop } from "./saveProgress.ts";

test("a stop before any write reports that nothing was saved", () => {
  const log = createSaveLog();
  assert.equal(describeSaveStop(log, new SafeguardCancelled()), "Saving was cancelled. Nothing was saved.");
  assert.equal(
    describeSaveStop(log, new ApiError("Declared area needs a source.", { status: 400 })),
    "Unable to save the MPA record: Declared area needs a source. Nothing was saved.",
  );
});

test("a stop after completed writes lists exactly what was saved", () => {
  const log = createSaveLog();
  log.record("MPA details");
  log.record("component “Main reserve” created");
  const message = describeSaveStop(log, new SafeguardCancelled());
  assert.match(message, /^Saving was cancelled\. Already saved before it stopped: MPA details; component “Main reserve” created\./);
  assert.match(message, /refreshed/);
  assert.doesNotMatch(message, /Nothing was saved/);
  assert.match(describeSaveStop(log, new ApiError("Server error", { status: 500 })), /^Unable to save the MPA record: Server error/);
});
