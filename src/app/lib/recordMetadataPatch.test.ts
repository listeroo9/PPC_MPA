import assert from "node:assert/strict";
import test from "node:test";

import { mapMpaMetadataPatch } from "../api/mpas.ts";
import { recordMetadataChanges, type RecordMetadataSource } from "./recordMetadataPatch.ts";

/** A loaded record as the form receives it (backend nulls arrive as undefined / ""). */
const loaded = {
  name: "Test Marine Sanctuary",
  shortName: "TMS",
  sitio: "Sitio North",
  barangay: "Barangay 1",
  municipality: "Puerto Princesa City",
  province: "Palawan",
  declaredAreaHa: 12.5,
  managementType: "locally-managed",
  // Fields the record form has no control for: must never be sent.
  locationDescription: "North coast, past the mangrove boardwalk",
  dateEstablished: "2004-06-15",
  publicDescription: "A community-managed reef.",
  publicHistory: "Declared in 2004.",
} satisfies RecordMetadataSource & Record<string, unknown>;

test("an unchanged form sends nothing", () => {
  assert.deepEqual(recordMetadataChanges(loaded, { ...loaded }), {});
});

test("the original bug: editing the name never rebuilds or sends the free-text location description", () => {
  const changes = recordMetadataChanges(loaded, { ...loaded, name: "Test Marine Sanctuary (Renamed)" });
  assert.deepEqual(changes, { name: "Test Marine Sanctuary (Renamed)" });
  const payload = mapMpaMetadataPatch(changes);
  assert.deepEqual(payload, { name: "Test Marine Sanctuary (Renamed)" });
  for (const key of ["location_description", "date_established", "public_description", "public_history", "sitio", "municipality", "province", "mpa_type"]) {
    assert.equal(key in payload, false, `${key} is not sent`);
  }
});

test("editing sitio, municipality or province changes only those fields, never the location description", () => {
  const changes = recordMetadataChanges(loaded, { ...loaded, sitio: "Sitio South", municipality: " Puerto Princesa City " });
  assert.deepEqual(changes, { sitio: "Sitio South" }, "whitespace-only differences are not changes");
  assert.deepEqual(mapMpaMetadataPatch(changes), { sitio: "Sitio South" });
});

test("missing values are not turned into empty strings or nulls unless the user cleared them", () => {
  const sparse: RecordMetadataSource = { name: "Sparse MPA", shortName: undefined, sitio: undefined, barangay: "", municipality: undefined, province: undefined, declaredAreaHa: undefined, managementType: "locally-managed" };
  // The form emits blanks as "" (and "Unknown" for a blank barangay): still no change.
  assert.deepEqual(recordMetadataChanges(sparse, { ...sparse, shortName: "", sitio: "", barangay: "Unknown", municipality: "", province: "" }), {});
  // Clearing a stored value is an explicit change to null.
  assert.deepEqual(recordMetadataChanges(loaded, { ...loaded, shortName: "" }), { shortName: null });
  assert.deepEqual(mapMpaMetadataPatch({ shortName: null }), { short_name: null });
  assert.deepEqual(recordMetadataChanges(loaded, { ...loaded, barangay: "Unknown" }), { barangay: null }, "the placeholder means blank");
});

test("declared area is sent only when its value changes (the legal-area safeguard then applies)", () => {
  assert.deepEqual(recordMetadataChanges(loaded, { ...loaded, declaredAreaHa: 12.5 }), {});
  assert.deepEqual(recordMetadataChanges(loaded, { ...loaded, declaredAreaHa: 13 }), { declaredAreaHa: 13 });
  assert.deepEqual(recordMetadataChanges(loaded, { ...loaded, declaredAreaHa: undefined }), { declaredAreaHa: null });
  assert.deepEqual(mapMpaMetadataPatch({ declaredAreaHa: 13 }), { declared_area_ha: 13 });
});

test("the MPA type is sent only when the classification changes, keeping an existing non-classification type otherwise", () => {
  const sanctuary = { ...loaded, managementType: "locally-managed" };
  assert.equal("mpaType" in recordMetadataChanges(sanctuary, { ...sanctuary, name: "Renamed" }), false);
  assert.deepEqual(recordMetadataChanges(sanctuary, { ...sanctuary, managementType: "nipas-seascape" }), { mpaType: "nipas-seascape" });
  assert.deepEqual(mapMpaMetadataPatch({ mpaType: "nipas-seascape" }), { mpa_type: "nipas-seascape" });
});

test("date established is sent only when it changes; a cleared date is sent as null", () => {
  assert.equal("dateEstablished" in recordMetadataChanges(loaded, { ...loaded, name: "Renamed" }), false, "an unrelated edit keeps the date out");
  assert.deepEqual(recordMetadataChanges(loaded, { ...loaded, dateEstablished: "2004-06-15" }), {}, "the same date is no change");
  assert.deepEqual(recordMetadataChanges(loaded, { ...loaded, dateEstablished: "2005-01-31" }), { dateEstablished: "2005-01-31" });
  assert.deepEqual(mapMpaMetadataPatch({ dateEstablished: "2005-01-31" }), { date_established: "2005-01-31" });
  assert.deepEqual(recordMetadataChanges(loaded, { ...loaded, dateEstablished: "" }), { dateEstablished: null }, "clearing sends null");
  assert.deepEqual(mapMpaMetadataPatch({ dateEstablished: null }), { date_established: null });
  for (const [before, after] of [["", null], [null, undefined], [undefined, ""], ["", "  "]] as const) {
    assert.deepEqual(recordMetadataChanges({ ...loaded, dateEstablished: before }, { ...loaded, dateEstablished: after }), {}, `${String(before)} -> ${String(after)} is no change`);
  }
  assert.deepEqual(recordMetadataChanges({ ...loaded, dateEstablished: null }, { ...loaded, dateEstablished: "2010-03-01" }), { dateEstablished: "2010-03-01" }, "adding a missing date");
});

test("a blank name is never sent (the form requires one)", () => {
  assert.equal("name" in recordMetadataChanges(loaded, { ...loaded, name: "  " }), false);
});

test("POL-03: the stored classification is compared as text, never defaulted, so an untouched Marine Sanctuary or blank type is not rewritten", () => {
  const sanctuary = { ...loaded, type: "marine sanctuary", managementType: "locally-managed" };
  assert.deepEqual(recordMetadataChanges(sanctuary, { ...sanctuary, name: "Renamed" }), { name: "Renamed" });
  assert.deepEqual(recordMetadataChanges(sanctuary, { ...sanctuary, type: "marine reserve" }), { mpaType: "marine reserve" });
  const blank = { ...loaded, type: "", managementType: "locally-managed" };
  assert.deepEqual(recordMetadataChanges(blank, { ...blank, name: "Renamed", type: "" }), { name: "Renamed" }, "a blank type stays unsent");
  assert.deepEqual(recordMetadataChanges(blank, { ...blank, type: "nipas-seascape" }), { mpaType: "nipas-seascape" });
  assert.deepEqual(recordMetadataChanges(sanctuary, { ...sanctuary, type: "" }), {}, "a classification cannot be cleared");
});

test("POL-03: the public information fields are sent only when changed; clearing sends null; a caller without them never clears them", () => {
  assert.deepEqual(recordMetadataChanges(loaded, { ...loaded, publicDescription: "An updated reef description." }), { publicDescription: "An updated reef description." });
  assert.deepEqual(recordMetadataChanges(loaded, { ...loaded, locationDescription: "  ", publicHistory: "" }), { locationDescription: null, publicHistory: null });
  assert.deepEqual(mapMpaMetadataPatch({ locationDescription: null, publicHistory: null }), { location_description: null, public_history: null });
  const { locationDescription: _l, publicDescription: _d, publicHistory: _h, ...withoutPublic } = loaded;
  assert.deepEqual(recordMetadataChanges(loaded, { ...withoutPublic, locationDescription: undefined }), {});
});
