import assert from "node:assert/strict";
import test from "node:test";

import { mapMpaMetadataInput, mapMpaMetadataPatch, type MpaMetadataInput } from "../api/mpas.ts";
import { assertNoMpaMetadataConflicts, metadataInputFor, mpaMetadataBaseline, mpaMetadataChanges, mpaMetadataConflicts, submitMpaMetadataChanges, type MpaMetadataSubmitDeps } from "./mpaMetadataChanges.ts";
import type { MPA } from "../data/mockData.ts";
import { ApiError } from "../api/errors.ts";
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

test("POL-03: comparing with the displayed values never turns another user's edit to an untouched field into a proposed change", () => {
  // The dialog showed `unchanged`; meanwhile someone renamed the MPA on the server. The user only edits the short name.
  const server = { ...current, name: "Reef Sanctuary (renamed by Admin)" };
  const submitted = { ...unchanged, shortName: "RS-2" };
  const displayedChanges = mpaMetadataChanges(mpaMetadataBaseline(unchanged), submitted);
  assert.deepEqual(displayedChanges, { shortName: "RS-2" }, "only the field the user edited");
  // The previous Map Editor rule (compare with the fresh server record) would have proposed reverting the name.
  assert.deepEqual(mpaMetadataChanges(server, submitted), { name: "Reef Sanctuary", shortName: "RS-2" });
  assert.deepEqual(mpaMetadataConflicts(unchanged, server, displayedChanges), [], "an untouched field is never a conflict");
});

test("POL-03: a field changed by the user AND independently on the server is a conflict; the same new value or an unchanged server is not", () => {
  const changes = { shortName: "RS-2", declaredAreaHa: 12.5, dateEstablished: null } as const;
  assert.deepEqual(mpaMetadataConflicts(unchanged, current, changes), [], "server still as displayed");
  assert.deepEqual(mpaMetadataConflicts(unchanged, { ...current, short_name: "RS-X" }, changes), ["short_name"]);
  assert.deepEqual(mpaMetadataConflicts(unchanged, { ...current, short_name: "RS-2" }, changes), [], "someone already made the same change");
  assert.deepEqual(mpaMetadataConflicts(unchanged, { ...current, declared_area_ha: "10.25" }, changes), [], "numbers compare by value");
  assert.deepEqual(mpaMetadataConflicts(unchanged, { ...current, declared_area_ha: "11.0000", date_established: "2004-07-01" }, changes), ["declared_area_ha", "date_established"]);
  assert.throws(
    () => assertNoMpaMetadataConflicts(unchanged, { ...current, short_name: "RS-X" }, changes),
    (error: unknown) => error instanceof ApiError && error.status === 409 && error.code === "MPA_METADATA_CONFLICT" && /Short Name was changed by someone else/.test(error.message),
  );
  assert.doesNotThrow(() => assertNoMpaMetadataConflicts(unchanged, current, changes));
});

const storedMpa = {
  id: "mpa-1", name: "Reef", type: "marine sanctuary", ordinanceNumber: "", dateEstablished: "", area: 0, coordinates: [],
  locationDescription: "North coast", publicDescription: "", declaredAreaHa: 12.5,
} as unknown as MPA;

function fakeDeps(server: Record<string, unknown>, calls: string[]): MpaMetadataSubmitDeps {
  return {
    getMpa: async () => server,
    runSafeguarded: (attempt) => attempt({}),
    submitApprovalRequest: async (submission) => { calls.push(JSON.stringify(submission)); return { id: "r1" } as never; },
    updateMpaFields: async (_id, changes) => { calls.push(`PATCH ${JSON.stringify(changes)}`); return {} as never; },
  };
}

test("POL-03: metadataInputFor is the displayed record (blank optional values as null), moved from the retired dialog", () => {
  const displayed = metadataInputFor(storedMpa);
  assert.equal(displayed.mpaType, "marine sanctuary");
  assert.equal(displayed.locationDescription, "North coast");
  assert.equal(displayed.publicDescription, null);
  assert.equal(displayed.declaredAreaHa, 12.5);
});

test("POL-03: the shared submission files a Staff mpa/update with the reason, PATCHes for an Admin, and refuses a same-field conflict before writing", async () => {
  const displayed = metadataInputFor(storedMpa);
  const server = { ...mpaMetadataBaseline(displayed) };
  const staffCalls: string[] = [];
  await submitMpaMetadataChanges({ mpaId: "mpa-1", displayed, changes: { name: "Reef 2" }, proposal: true, reason: " typo ", deps: fakeDeps(server, staffCalls) });
  assert.deepEqual(staffCalls.map((call) => JSON.parse(call)), [{ request_type: "mpa", action: "update", target_mpa_id: "mpa-1", proposed_payload: { name: "Reef 2" }, reason: "typo" }]);

  const adminCalls: string[] = [];
  await submitMpaMetadataChanges({ mpaId: "mpa-1", displayed, changes: { name: "Reef 2" }, proposal: false, deps: fakeDeps(server, adminCalls) });
  assert.deepEqual(adminCalls, ['PATCH {"name":"Reef 2"}']);

  const conflictCalls: string[] = [];
  let refreshed = false;
  await assert.rejects(
    submitMpaMetadataChanges({ mpaId: "mpa-1", displayed, changes: { name: "Reef 2" }, proposal: false, deps: fakeDeps({ ...server, name: "Reef (renamed elsewhere)" }, conflictCalls), onConflict: () => { refreshed = true; } }),
    (error: unknown) => error instanceof ApiError && error.code === "MPA_METADATA_CONFLICT",
  );
  assert.deepEqual(conflictCalls, []);
  assert.equal(refreshed, true);

  const failingRead = { ...fakeDeps(server, []), getMpa: async () => { throw new ApiError("Network error", { code: "NETWORK_ERROR" }); } };
  await assert.rejects(
    submitMpaMetadataChanges({ mpaId: "mpa-1", displayed, changes: { name: "Reef 2" }, proposal: true, deps: failingRead }),
    (error: unknown) => error instanceof ApiError && error.code === "MPA_METADATA_PRECHECK_FAILED",
  );
});
