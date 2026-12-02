import assert from "node:assert/strict";
import test from "node:test";

import { mapMpaMetadataInput, mapMpaMetadataPatch, type MpaMetadataInput } from "../api/mpas.ts";
import { mpaMetadataBaseline, mpaMetadataChanges } from "./mpaMetadataChanges.ts";
import { changedFields } from "./proposalSafeguards.ts";

/** A backend MPA record (API field names) as `getMpa` returns it. */
const current = {
  id: "mpa-1", name: "Reef Sanctuary", mpa_type: "marine sanctuary", short_name: "RS", sitio: null, barangay: "Bacungan",
  municipality: "Puerto Princesa City", province: "Palawan", declared_area_ha: "10.2500", location_description: "North cove",
  date_established: "2004-06-15", public_description: null, public_history: "", status: "active", future_backend_field: "kept",
};
/** The same record as the metadata dialog submits it when nothing is changed. */
const unchanged: MpaMetadataInput = {
  name: "Reef Sanctuary", mpaType: "marine sanctuary", shortName: "RS", sitio: null, barangay: "Bacungan",
  municipality: "Puerto Princesa City", province: "Palawan", declaredAreaHa: 10.25, locationDescription: "North cove",
  dateEstablished: "2004-06-15", publicDescription: null, publicHistory: null,
};

test("the Map Editor Staff proposal payload is unchanged by the shared helper", () => {
  const cases: MpaMetadataInput[] = [
    unchanged,
    { ...unchanged, dateEstablished: "2005-01-31" },
    { ...unchanged, dateEstablished: null },
    { ...unchanged, name: "Reef Sanctuary (Renamed)", province: null },
    { ...unchanged, declaredAreaHa: 12.5, publicHistory: "Declared in 2004." },
    { ...unchanged, mpaType: "nipas-seascape", sitio: "Sitio Uno", locationDescription: null },
  ];
  for (const input of cases) {
    const before = changedFields(current, mapMpaMetadataInput(input, false));
    assert.deepEqual(mapMpaMetadataPatch(mpaMetadataChanges(current, input)), before, JSON.stringify(input));
  }
});

test("date established: unchanged, changed, cleared and newly supplied", () => {
  assert.deepEqual(mpaMetadataChanges(current, unchanged), {}, "an untouched form changes nothing");
  assert.deepEqual(mpaMetadataChanges(current, { ...unchanged, dateEstablished: "2005-01-31" }), { dateEstablished: "2005-01-31" });
  assert.deepEqual(mpaMetadataChanges(current, { ...unchanged, dateEstablished: null }), { dateEstablished: null }, "clearing is an explicit null");
  assert.deepEqual(mapMpaMetadataPatch({ dateEstablished: null }), { date_established: null });
  const undated = { ...current, date_established: null };
  assert.deepEqual(mpaMetadataChanges(undated, { ...unchanged, dateEstablished: "2010-03-01" }), { dateEstablished: "2010-03-01" });
});

test("equivalent empty values are not changes", () => {
  for (const stored of [null, "", undefined]) {
    const record = { ...current, date_established: stored, sitio: stored, public_description: stored };
    assert.deepEqual(mpaMetadataChanges(record, { ...unchanged, dateEstablished: null, sitio: null, publicDescription: null }), {}, String(stored));
  }
  assert.deepEqual(mpaMetadataChanges({ ...current, short_name: " RS " }, unchanged), {}, "surrounding whitespace is not a change");
});

test("an unrelated edit keeps the date (and every other field) out of the change set", () => {
  const changes = mpaMetadataChanges(current, { ...unchanged, shortName: "RS-2" });
  assert.deepEqual(changes, { shortName: "RS-2" });
  assert.deepEqual(mapMpaMetadataPatch(changes), { short_name: "RS-2" });
});

test("declared area compares by value, as before", () => {
  assert.deepEqual(mpaMetadataChanges(current, { ...unchanged, declaredAreaHa: 10.25 }), {}, '"10.2500" equals 10.25');
  assert.deepEqual(mpaMetadataChanges(current, { ...unchanged, declaredAreaHa: 12.5 }), { declaredAreaHa: 12.5 });
  assert.deepEqual(mpaMetadataChanges(current, { ...unchanged, declaredAreaHa: null }), { declaredAreaHa: null });
});

test("a baseline built from the dialog's own values makes an untouched dialog a no-op and keeps a cleared date as null", () => {
  const baseline = mpaMetadataBaseline(unchanged);
  assert.deepEqual(mpaMetadataChanges(baseline, unchanged), {});
  assert.deepEqual(mpaMetadataChanges(baseline, { ...unchanged, dateEstablished: null }), { dateEstablished: null });
  assert.deepEqual(mpaMetadataChanges(baseline, { ...unchanged, dateEstablished: "2004-06-16" }), { dateEstablished: "2004-06-16" });
  assert.deepEqual(mpaMetadataChanges(mpaMetadataBaseline({ ...unchanged, dateEstablished: null }), { ...unchanged, dateEstablished: null }), {});
});
