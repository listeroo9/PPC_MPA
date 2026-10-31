import assert from "node:assert/strict";
import test from "node:test";
import { CALCULATED_AREA_GUIDANCE, getCalculatedAreaDefinition } from "./reportCopy.ts";

test("calculated area guidance describes a union and counts overlap once", () => {
  assert.match(CALCULATED_AREA_GUIDANCE, /geometric union/i);
  assert.match(CALCULATED_AREA_GUIDANCE, /overlapping areas are counted once/i);
  assert.doesNotMatch(CALCULATED_AREA_GUIDANCE, /overlaps are not unioned/i);
});

test("calculated area definition includes known and total MPA counts", () => {
  assert.equal(
    getCalculatedAreaDefinition(4, 6),
    `${CALCULATED_AREA_GUIDANCE} Known current top-level component area across 4 of 6 MPAs.`,
  );
});
