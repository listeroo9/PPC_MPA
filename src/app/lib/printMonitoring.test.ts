import assert from "node:assert/strict";
import test from "node:test";
import { PRINT_DETAIL_KEEP_LIMIT, printComponentLines, printDetailFlows, printLegalSummary, printOrdinanceReference } from "./printMonitoring.ts";

/**
 * REPORT-04C: the concise Analytics print of the MPA monitoring table.
 * Run: node --test --experimental-strip-types src/app/lib/printMonitoring.test.ts
 */
const LONG = "An Ordinance ".concat("Declaring and Establishing the Marine Sanctuary, Providing for Its Management and Penalties ".repeat(12)).trim();
const ords = [
  { id: "o1", number: "2004-10", title: "An Ordinance Establishing the Turtle Bay Marine Sanctuary" },
  { id: "o2", number: "Ordinance No. 2010-05", title: "Amending Ordinance 2004-10" },
  { id: "o3", number: "2015-07", title: "Second Amendment" },
  { id: "o4", number: "", title: LONG },
  { id: "o5", number: null, title: "  " },
];

test("current: the governing ordinance number and the linked record count, no title", () => {
  const summary = printLegalSummary({ status: "ready", state: "current", currentOrdinanceId: "o1", ordinances: ords.slice(0, 1), basis: "Ordinance No. 2004-10 — An Ordinance …" });
  assert.deepEqual(summary, { lines: ["Ordinance No. 2004-10"], details: [], linkedRecords: 1 });
});

test("amended: the governing ordinance and the latest amendment by number; every linked record counted, none classified", () => {
  const summary = printLegalSummary({ status: "ready", state: "amended", currentOrdinanceId: "o1", amendmentOrdinanceId: "o3", ordinances: ords.slice(0, 3), basis: "x" });
  assert.deepEqual(summary, { lines: ["Ordinance No. 2004-10", "as amended by Ordinance No. 2015-07"], details: [], linkedRecords: 3 });
  assert.deepEqual(printLegalSummary({ status: "ready", state: "amended", currentOrdinanceId: "o1", ordinances: ords.slice(0, 1), basis: "x" }).lines, ["Ordinance No. 2004-10"]);
  assert.deepEqual(printLegalSummary({ status: "ready", state: "amended", currentOrdinanceId: null, ordinances: [], basis: "x" }).lines, ["Amended legal state; current ordinance unavailable"]);
});

test("ambiguous: the candidate count and an explicit unresolved status, never one candidate as the basis", () => {
  assert.deepEqual(printLegalSummary({ status: "ready", state: "ambiguous", candidateCount: 10, ordinances: ords, basis: "Ambiguous: …" }),
    { lines: ["10 candidate ordinances", "Current legal basis undetermined."], details: [], linkedRecords: 5 }, "candidates stay concise, even unnumbered ones");
  assert.deepEqual(printLegalSummary({ status: "ready", state: "ambiguous", candidateCount: 1, ordinances: [], basis: "x" }).lines, ["1 candidate ordinance", "Current legal basis undetermined."]);
});

test("repealed, replaced and no current ordinance keep the resolver's wording; loading and unavailable have no count", () => {
  for (const [state, basis] of [["repealed", "Repealed; no successor identified"], ["replaced", "Replaced; no current successor identified"], ["none", "No active ordinance recorded"]] as const) {
    assert.deepEqual(printLegalSummary({ status: "ready", state, ordinances: ords.slice(0, 2), basis }), { lines: [basis], details: [], linkedRecords: 2 });
  }
  assert.deepEqual(printLegalSummary({ status: "loading", basis: "Backend legal data loading" }), { lines: ["Backend legal data loading"], details: [], linkedRecords: null });
  assert.deepEqual(printLegalSummary({ status: "unavailable", basis: "Backend legal data unavailable" }), { lines: ["Backend legal data unavailable"], details: [], linkedRecords: null });
  assert.deepEqual(printLegalSummary({ status: "ready", state: "current", currentOrdinanceId: null, ordinances: [], basis: "x" }).lines, ["Current ordinance unavailable"]);
  assert.deepEqual(printLegalSummary({ status: "ready", state: "current", currentOrdinanceId: "missing", ordinances: ords, basis: "x" }).lines, ["Ordinance details unavailable"]);
});

test("unnumbered ordinances: a concise cell; the complete recorded title once, in a detail with the resolver's role", () => {
  assert.equal(printOrdinanceReference(ords[3]), "Unnumbered ordinance");
  assert.equal(printOrdinanceReference(ords[4]), "Unnumbered ordinance (no number or title recorded)");
  assert.equal(printOrdinanceReference(undefined), "Ordinance details unavailable");
  assert.equal(printOrdinanceReference(ords[1]), "Ordinance No. 2010-05", "a stored prefix is not repeated");
  // governing, exceptionally long title: the cell stays short; the title is kept in full (no truncation) in one detail
  const long = printLegalSummary({ status: "ready", state: "current", currentOrdinanceId: "o4", ordinances: ords, basis: "x" });
  assert.deepEqual(long.lines, ["Unnumbered ordinance"]);
  assert.deepEqual(long.details, [{ role: "Current governing ordinance", title: LONG }]);
  // short title
  const short = printLegalSummary({ status: "ready", state: "current", currentOrdinanceId: "s1", ordinances: [{ id: "s1", number: " ", title: "Coral Cove Ordinance" }], basis: "x" });
  assert.deepEqual([short.lines, short.details], [["Unnumbered ordinance"], [{ role: "Current governing ordinance", title: "Coral Cove Ordinance" }]]);
  // neither number nor title: the missing-reference wording, and no empty detail
  const missing = printLegalSummary({ status: "ready", state: "current", currentOrdinanceId: "o5", ordinances: ords, basis: "x" });
  assert.deepEqual([missing.lines, missing.details], [["Unnumbered ordinance (no number or title recorded)"], []]);
});

test("unnumbered amendments: each unnumbered ordinance gets its own role; numbered ones stay as numbers; no title twice", () => {
  const amendment = printLegalSummary({ status: "ready", state: "amended", currentOrdinanceId: "o1", amendmentOrdinanceId: "o4", ordinances: ords, basis: "x" });
  assert.deepEqual(amendment.lines, ["Ordinance No. 2004-10", "as amended by Unnumbered ordinance"]);
  assert.deepEqual(amendment.details, [{ role: "Latest amendment of the current governing ordinance", title: LONG }]);
  const both = printLegalSummary({ status: "ready", state: "amended", currentOrdinanceId: "u1", amendmentOrdinanceId: "u2",
    ordinances: [{ id: "u1", number: "", title: "Original unnumbered" }, { id: "u2", number: null, title: "Amending unnumbered" }], basis: "x" });
  assert.deepEqual(both.lines, ["Unnumbered ordinance", "as amended by Unnumbered ordinance"]);
  assert.deepEqual(both.details, [
    { role: "Current governing ordinance (as amended)", title: "Original unnumbered" },
    { role: "Latest amendment of the current governing ordinance", title: "Amending unnumbered" },
  ]);
  // the resolver decides the role: an unnumbered record that is neither governing nor the latest amendment gets no detail
  const other = printLegalSummary({ status: "ready", state: "repealed", ordinances: ords, basis: "Repealed; no successor identified" });
  assert.deepEqual([other.lines, other.details], [["Repealed; no successor identified"], []]);
});

test("components: counts on three lines; loading, unavailable and none keep their wording (never a zero)", () => {
  assert.deepEqual(printComponentLines({ status: "ready", componentLabel: "14 active (10 top-level, 4 nested)", counts: { active: 14, topLevel: 10, nested: 4 } }), ["14 active", "10 top-level", "4 nested"]);
  assert.deepEqual(printComponentLines({ status: "loading", componentLabel: "Loading" }), ["Loading"]);
  assert.deepEqual(printComponentLines({ status: "unavailable", componentLabel: "Unavailable" }), ["Unavailable"]);
  assert.deepEqual(printComponentLines({ status: "ready", componentLabel: "No active components recorded" }), ["No active components recorded"]);
});

test("a detail row taller than about a third of a sheet flows instead of being kept with its row", () => {
  const detail = (length: number) => ({ role: "Current governing ordinance", title: "A".repeat(length) });
  assert.equal(printDetailFlows([]), false);
  assert.equal(printDetailFlows([detail(1451)]), false, "the 1,451-character legal-states title stays with its row");
  assert.equal(printDetailFlows([detail(PRINT_DETAIL_KEEP_LIMIT)]), false);
  assert.equal(printDetailFlows([detail(PRINT_DETAIL_KEEP_LIMIT + 1)]), true);
  assert.equal(printDetailFlows([detail(1500), detail(1500)]), true, "a governing ordinance and its amendment count together");
});
