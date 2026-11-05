import assert from "node:assert/strict";
import test from "node:test";
import { apiErrorFromResponse } from "./errors.ts";

test("surfaces the backend geometry complexity message for boundary submissions", () => {
  const error = apiErrorFromResponse(400, {
    geometry: ["Boundary is too complex. Reduce the number of points and try again."],
  });

  assert.equal(error.message, "Boundary is too complex. Reduce the number of points and try again.");
});

test("keeps unrelated validation errors on the generic message", () => {
  const error = apiErrorFromResponse(400, {
    geometry: ["Geometry must be a GeoJSON Polygon or MultiPolygon."],
  });

  assert.equal(error.message, "The request could not be completed (HTTP 400). Check the information and try again.");
});

test("includes HTTP status when an error response has no usable detail", () => {
  const error = apiErrorFromResponse(500, undefined);

  assert.equal(error.message, "The server returned an error (HTTP 500). Please try again later.");
});
