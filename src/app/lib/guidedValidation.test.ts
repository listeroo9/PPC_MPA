import assert from "node:assert/strict";
import test from "node:test";

import { fieldErrorIds, focusFirstInvalid, hasFieldErrors, invalidControlProps } from "./guidedValidation.ts";
import { COORDINATE_PAIR_MESSAGE, incidentDraftErrors, incidentSubmitErrors, type IncidentFormFields } from "./incidentFormValidation.ts";

test("only ids with a message count, in order", () => {
  const errors = { b: "B is required.", a: "", c: false as const, d: "D is invalid." };
  assert.deepEqual(fieldErrorIds(errors), ["b", "d"]);
  assert.equal(hasFieldErrors(errors), true);
  assert.equal(hasFieldErrors({ a: "", b: null, c: undefined }), false);
});

test("control props mark only invalid controls and keep existing descriptions", () => {
  assert.deepEqual(invalidControlProps("name", ""), { "aria-invalid": undefined, "aria-describedby": undefined });
  assert.deepEqual(invalidControlProps("name", "", "name-hint"), { "aria-invalid": undefined, "aria-describedby": "name-hint" });
  assert.deepEqual(invalidControlProps("name", "Required."), { "aria-invalid": true, "aria-describedby": "name-error" });
  assert.deepEqual(invalidControlProps("name", "Required.", "name-hint"), { "aria-invalid": true, "aria-describedby": "name-hint name-error" });
});

test("focusFirstInvalid opens closed <details> ancestors, scrolls to the centre and focuses without a second scroll", () => {
  const calls: string[] = [];
  const details = { tagName: "DETAILS", open: false, parentElement: null };
  const target = {
    tagName: "INPUT",
    parentElement: { tagName: "DIV", parentElement: details },
    scrollIntoView: (options: ScrollIntoViewOptions) => calls.push(`scroll:${options.block}:${options.behavior}`),
    focus: (options: FocusOptions) => calls.push(`focus:${options.preventScroll}`),
  };
  const root = { querySelector: (selector: string) => (selector === '[aria-invalid="true"]' ? target : null) };
  assert.equal(focusFirstInvalid(root), target);
  assert.equal(details.open, true, "a collapsed section holding the field is revealed first");
  assert.deepEqual(calls, ["scroll:center:smooth", "focus:true"]);
  assert.equal(focusFirstInvalid({ querySelector: () => null }), null, "nothing invalid: nothing moves");
  assert.equal(focusFirstInvalid(null), null);
});

const blank: IncidentFormFields = {
  mpaId: "", violationType: "", reportSource: "", severity: "", priority: "", locationCertainty: "unknown",
  locationDescription: "", latitude: "", longitude: "", incidentNarrative: "",
};

test("incident submission requirements mirror the backend, in form order; a draft checks only the coordinate pair", () => {
  assert.deepEqual(Object.keys(incidentSubmitErrors(blank)), ["incident-mpa", "incident-type", "report-source", "severity", "priority", "narrative"]);
  assert.deepEqual(incidentDraftErrors(blank), {}, "an empty draft may be saved");
  const approximate = incidentSubmitErrors({ ...blank, locationCertainty: "approximate" });
  assert.equal(approximate["location-description"], "Describe the approximate location.");
  const exact = incidentSubmitErrors({ ...blank, locationCertainty: "exact", latitude: "9.7" });
  assert.equal(exact.latitude, undefined);
  assert.equal(exact.longitude, COORDINATE_PAIR_MESSAGE, "a half pair names the pairing rule");
  assert.equal(incidentSubmitErrors({ ...blank, locationCertainty: "exact" }).latitude, "Exact location certainty requires precise coordinates.");
  assert.deepEqual(incidentDraftErrors({ ...blank, longitude: "118.7" }), { latitude: COORDINATE_PAIR_MESSAGE });
  const complete = {
    mpaId: "mpa-1", violationType: "Illegal fishing", reportSource: "staff_observation", severity: "high", priority: "urgent",
    locationCertainty: "exact", locationDescription: "", latitude: "9.7", longitude: "118.7", incidentNarrative: "Observed at dawn.",
  };
  assert.deepEqual(incidentSubmitErrors(complete), {}, "optional fields may stay blank");
});
