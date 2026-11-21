import assert from "node:assert/strict";
import test from "node:test";

import { formDiffers } from "./unsavedChanges.ts";

const initial = { name: "Reef", area: "10.25", note: "", order: "0" };

test("an untouched form is not dirty", () => {
  assert.equal(formDiffers({ ...initial }, initial, ["area", "order"]), false);
});

test("a changed value is dirty, and putting it back is not", () => {
  assert.equal(formDiffers({ ...initial, name: "Reef 2" }, initial), true);
  assert.equal(formDiffers({ ...initial, name: "Reef" }, initial), false);
});

test("whitespace-only edits are not changes (the dialogs trim on save)", () => {
  assert.equal(formDiffers({ ...initial, name: "  Reef  ", note: "   " }, initial), false);
});

test("clearing a field is a change", () => {
  assert.equal(formDiffers({ ...initial, name: "" }, initial), true);
  assert.equal(formDiffers({ ...initial, area: "" }, initial, ["area"]), true);
});

test("numeric fields compare as numbers, other fields as text", () => {
  assert.equal(formDiffers({ ...initial, area: "10.2500" }, initial, ["area"]), false);
  assert.equal(formDiffers({ ...initial, area: "10.2500" }, initial), true);
  assert.equal(formDiffers({ ...initial, area: "11" }, initial, ["area"]), true);
  assert.equal(formDiffers({ ...initial, area: "abc" }, initial, ["area"]), true);
});

test("an added optional value is a change", () => {
  assert.equal(formDiffers({ ...initial, note: "x" }, initial), true);
});
