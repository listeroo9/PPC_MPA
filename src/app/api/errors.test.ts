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

test("shows a serializer-level detail that arrives as a list of messages (for example password rules)", () => {
  const error = apiErrorFromResponse(400, { detail: ["Password must include at least one number.", "This password is too common."] });

  assert.equal(error.message, "Password must include at least one number. This password is too common.");
  assert.equal(error.status, 400);
});

test("a list detail that is empty or not text keeps the generic message", () => {
  assert.equal(apiErrorFromResponse(400, { detail: [] }).message, "The request could not be completed (HTTP 400). Check the information and try again.");
  assert.equal(apiErrorFromResponse(400, { detail: [{ nested: true }] }).message, "The request could not be completed (HTTP 400). Check the information and try again.");
});
