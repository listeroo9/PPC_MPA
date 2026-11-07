import assert from "node:assert/strict";
import test from "node:test";
import { boundaryStatusLabel, verificationStatusLabel } from "./boundaryStatusLabels.ts";

test("boundary lifecycle labels distinguish supported states", () => {
  assert.equal(boundaryStatusLabel("draft"), "Draft");
  assert.equal(boundaryStatusLabel("pending"), "Submitted for Approval");
  assert.equal(boundaryStatusLabel("current"), "Current");
  assert.equal(boundaryStatusLabel("historical"), "Historical");
  assert.equal(boundaryStatusLabel("rejected"), "Rejected");
});

test("verification labels distinguish unreviewed and verified boundaries", () => {
  assert.equal(verificationStatusLabel("unreviewed"), "Unreviewed");
  assert.equal(verificationStatusLabel("verified"), "Verified");
  assert.equal(verificationStatusLabel(null), "Verification status not recorded");
});
