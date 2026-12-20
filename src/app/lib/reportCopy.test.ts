import assert from "node:assert/strict";
import test from "node:test";
import { CALCULATED_AREA_GUIDANCE, CALCULATED_AREA_SHORT, getCalculatedAreaDefinition } from "./reportCopy.ts";

test("calculated area guidance describes a union and counts overlap once", () => {
  assert.match(CALCULATED_AREA_GUIDANCE, /geometric union/i);
  assert.match(CALCULATED_AREA_GUIDANCE, /overlapping areas are counted once/i);
  assert.doesNotMatch(CALCULATED_AREA_GUIDANCE, /overlaps are not unioned/i);
  assert.doesNotMatch(CALCULATED_AREA_GUIDANCE, /summed/i, "component areas are never described as simply summed");
  assert.match(CALCULATED_AREA_GUIDANCE, /within the MPA/i);
  assert.match(CALCULATED_AREA_GUIDANCE, /headline total is the sum of these per-MPA extents/i);
  assert.match(CALCULATED_AREA_GUIDANCE, /separate from the official declared/i);
});

test("calculated area definition includes known and total MPA counts", () => {
  assert.equal(
    getCalculatedAreaDefinition(4, 6),
    `${CALCULATED_AREA_SHORT} Known for 4 of 6 MPAs.`,
  );
});

test("the short form keeps the per-MPA union and the summed total", () => {
  assert.match(CALCULATED_AREA_SHORT, /^Sum of per-MPA extents; each is the PostGIS union of the MPA's active top-level components \(overlaps counted once\)\.$/);
});
