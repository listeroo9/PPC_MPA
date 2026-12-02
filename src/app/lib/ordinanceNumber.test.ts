import assert from "node:assert/strict";
import test from "node:test";

import { ordinanceNumberLabel } from "./ordinanceNumber.ts";

test("adds the prefix only when the stored number does not already carry one", () => {
  assert.equal(ordinanceNumberLabel("340"), "Ordinance No. 340");
  assert.equal(ordinanceNumberLabel("2007-12"), "Ordinance No. 2007-12");
  assert.equal(ordinanceNumberLabel("Ordinance No. 340"), "Ordinance No. 340");
  assert.equal(ordinanceNumberLabel("ordinance no 340"), "ordinance no 340", "the stored wording is kept as it is");
  assert.equal(ordinanceNumberLabel("City Ordinance No. 12"), "City Ordinance No. 12");
  assert.equal(ordinanceNumberLabel("Ord. No. 5"), "Ord. No. 5");
  assert.equal(ordinanceNumberLabel("  Ordinance No. 340  "), "Ordinance No. 340");
  assert.equal(ordinanceNumberLabel("No. 340"), "Ordinance No. 340");
});

test("a number that merely contains 'No.' or 'Ordinance' later is still prefixed; empty values are named", () => {
  assert.equal(ordinanceNumberLabel("340 (Amending Ordinance No. 12)"), "Ordinance No. 340 (Amending Ordinance No. 12)");
  assert.equal(ordinanceNumberLabel("Ordinances-2020"), "Ordinance No. Ordinances-2020");
  assert.equal(ordinanceNumberLabel(""), "Unnumbered ordinance");
  assert.equal(ordinanceNumberLabel(null), "Unnumbered ordinance");
});
