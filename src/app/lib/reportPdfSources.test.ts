import assert from "node:assert/strict";
import test from "node:test";

import { ordinanceNumberLabel } from "./ordinanceNumber.ts";
import { pdfComponentSources, pdfRegisterDetails, pdfRegisterNote, pdfReportReferences, pdfSourceCell, REPORT_REFERENCE_NOTE, type PdfRegisterOrdinance, type ReportSourceReference } from "./reportPdfSources.ts";

const LONG = "AN ORDINANCE ESTABLISHING THE LONG TITLE MARINE SANCTUARY AND MARINE RESERVE WITHIN THE MUNICIPAL WATERS OF THE CITY OF PUERTO PRINCESA, PROVINCE OF PALAWAN, PROVIDING FOR ITS MANAGEMENT, ADMINISTRATION, PROTECTION AND SUSTAINABLE USE, AND FOR OTHER PURPOSES";
const ord = (id: string, number: string, title: string, extra: Partial<PdfRegisterOrdinance> = {}): PdfRegisterOrdinance => ({ id, number, title, ...extra });
const cites = (item: PdfRegisterOrdinance): ReportSourceReference => ({ kind: "ordinance", ordinance: { id: item.id, number: item.number, title: item.title } });
const stated = (text: string): ReportSourceReference => ({ kind: "stated", text });

const O340 = ord("o340", "Ordinance No. 340", "An Ordinance Declaring the Chicken Island Marine Sanctuary");
const O512 = ord("o512", "512", "An Ordinance Amending the Chicken Island Boundaries");
const HISTORICAL = ord("o99", "1999-07", "An Ordinance Declaring the Fish Sanctuary (repealed)");

test("an ordinance in the same MPA's register with a unique number is cited by number only, resolved by id", () => {
  assert.deepEqual(pdfSourceCell(cites(O340), [O340, O512]), { text: "Ordinance No. 340", registerId: "o340" });
  assert.deepEqual(pdfSourceCell(cites(O512), [O340, O512]), { text: "Ordinance No. 512", registerId: "o512" });
  // historical / superseded ordinances are register entries like any other
  assert.deepEqual(pdfSourceCell(cites(HISTORICAL), [O340, HISTORICAL]), { text: "Ordinance No. 1999-07", registerId: "o99" });
  // an exceptionally long title is not repeated when the number identifies the ordinance
  assert.equal(pdfSourceCell(cites(ord("long", "2022-101", LONG)), [ord("long", "2022-101", LONG)]).text, "Ordinance No. 2022-101");
});

test("matching is by actual id: the same number and title under another id is not in the register", () => {
  const lookalike = { kind: "ordinance", ordinance: { id: "other-id", number: O340.number, title: O340.title } } as const;
  assert.deepEqual(pdfSourceCell(lookalike, [O340]), { text: `Ordinance No. 340 — ${O340.title}`, fallback: "notInRegister" });
  // the register of another MPA does not count: an empty register (no linked ordinances) gives the full reference
  assert.equal(pdfSourceCell(cites(O340), []).fallback, "notInRegister");
  // a long title absent from the register is kept complete
  assert.equal(pdfSourceCell(cites(ord("x", "1990-01", LONG)), [O340]).text, `Ordinance No. 1990-01 — ${LONG}`);
});

test("unnumbered ordinances keep their title; a namesake adds only recorded details, and a report reference where those are missing", () => {
  const a = ord("u1", "  ", "A Resolution Declaring the Mangrove Reserve", { issuingBody: "Sangguniang Barangay", dateEnacted: "2001-02-03" });
  assert.deepEqual(pdfSourceCell(cites(a), [a]), { text: "Unnumbered ordinance — A Resolution Declaring the Mangrove Reserve", fallback: "unnumbered" });
  const b = ord("u2", "", "A resolution declaring the mangrove  reserve", { issuingBody: null, dateEnacted: null });
  // b records neither issuing body nor date, so the recorded details cannot tell the pair apart: both get a report reference
  assert.equal(pdfSourceCell(cites(a), [a, b]).text, "Unnumbered ordinance — A Resolution Declaring the Mangrove Reserve (Sangguniang Barangay, enacted 03 Feb 2001, report ref. R1)");
  assert.equal(pdfSourceCell(cites(b), [a, b]).text, "Unnumbered ordinance — A resolution declaring the mangrove  reserve (report ref. R2)", "nothing invented when nothing is recorded");
  // namesakes whose recorded details differ need no report reference
  const c = ord("u3", "", "A Resolution Declaring the Mangrove Reserve", { issuingBody: "Sangguniang Panlungsod", dateEnacted: null });
  assert.equal(pdfSourceCell(cites(c), [a, c]).text, "Unnumbered ordinance — A Resolution Declaring the Mangrove Reserve (Sangguniang Panlungsod)");
});

test("duplicate displayed numbers give the full title, and the distinguishing metadata when the titles also match", () => {
  const first = ord("d1", "2010-15", "An Ordinance Establishing the Sanctuary", { issuingBody: "Sangguniang Panlungsod", dateEnacted: "2010-03-01" });
  const second = ord("d2", "2010-15", "An Ordinance Regulating Fishing Gear", { issuingBody: "Sangguniang Barangay", dateEnacted: "2010-08-01" });
  // "Ordinance No. 2010-15" displays like "2010-15": the clash is on the displayed reference
  const third = ord("d3", "Ordinance No. 2010-15", "An ordinance establishing the sanctuary", { issuingBody: "Sangguniang Barangay", dateEnacted: null });
  const register = [first, second, third];
  assert.deepEqual(pdfSourceCell(cites(second), register), { text: "Ordinance No. 2010-15 — An Ordinance Regulating Fishing Gear", fallback: "duplicateNumber" });
  assert.equal(pdfSourceCell(cites(first), register).text, "Ordinance No. 2010-15 — An Ordinance Establishing the Sanctuary (Sangguniang Panlungsod, enacted 01 Mar 2010)");
  assert.equal(pdfSourceCell(cites(third), register).text, "Ordinance No. 2010-15 — An ordinance establishing the sanctuary (Sangguniang Barangay)");
  // without the clash the same ordinance is cited by number
  assert.deepEqual(pdfSourceCell(cites(second), [second, O340]), { text: "Ordinance No. 2010-15", registerId: "d2" });
});

test("stated conditions pass through unchanged and are never replaced by another source", () => {
  for (const text of ["no establishing source recorded", "no source recorded", "no current boundary", "current boundary loading", "current boundary unavailable", "a recorded ordinance whose details are unavailable"]) {
    assert.deepEqual(pdfSourceCell(stated(text), [O340]), { text });
  }
});

const component = (name: string, establishedSource: ReportSourceReference, currentBoundarySource: ReportSourceReference, hierarchy = "top-level") => ({ name, hierarchy, establishedSource, currentBoundarySource });

test("the table rows: identical, different, amended, shared, missing and no-component cases; each short citation resolves to one register entry", () => {
  const registers = new Map([["m1", [O340, O512, HISTORICAL]], ["m2", [O340]]]);
  const result = pdfComponentSources([
    { mpaId: "m1", mpa: "Chicken Island", componentLabel: "4 active", components: [
      component("Core Zone", cites(O340), cites(O340)),
      component("Buffer Zone", cites(O340), cites(O512)),
      component("Old Zone", cites(HISTORICAL), cites(O340)),
      component("Reef Zone", stated("no establishing source recorded"), stated("no source recorded"), "nested in Core Zone"),
    ] },
    { mpaId: "m2", mpa: "Second Island", componentLabel: "1 active", components: [component("Main", cites(O512), stated("no current boundary"))] },
    { mpaId: "m3", mpa: "Empty Reserve", componentLabel: "No active components recorded", components: [] },
  ], registers, "Linked legal history");
  assert.deepEqual(result.rows, [
    { mpa: "Chicken Island", component: "Core Zone (top-level)", established: "Ordinance No. 340", boundarySource: "Ordinance No. 340" },
    { mpa: "Chicken Island", component: "Buffer Zone (top-level)", established: "Ordinance No. 340", boundarySource: "Ordinance No. 512" },
    { mpa: "Chicken Island", component: "Old Zone (top-level)", established: "Ordinance No. 1999-07", boundarySource: "Ordinance No. 340" },
    { mpa: "Chicken Island", component: "Reef Zone (nested in Core Zone)", established: "no establishing source recorded", boundarySource: "no source recorded" },
    // O512 is linked to m1 only: in m2 it is given in full
    { mpa: "Second Island", component: "Main (top-level)", established: `Ordinance No. 512 — ${O512.title}`, boundarySource: "no current boundary" },
    { mpa: "Empty Reserve", component: "No active components recorded", established: "Not applicable", boundarySource: "Not applicable" },
  ]);
  assert.equal(result.note, "Ordinance numbers refer to the Linked legal history of this report, which gives each ordinance linked to the MPA with its full title, recorded legal status and Current Legal Effect. The complete reference is given where the ordinance is not listed for that MPA in the Linked legal history.");
  // every number-only citation names exactly one entry of its own MPA's register
  const mpaIds = new Map([["Chicken Island", "m1"], ["Second Island", "m2"]]);
  for (const row of result.rows) for (const text of [row.established, row.boundarySource]) {
    if (!/^Ordinance No\. [^—]+$/.test(text)) continue;
    const matches = (registers.get(mpaIds.get(row.mpa)!) ?? []).filter((item) => ordinanceNumberLabel(item.number) === text);
    assert.equal(matches.length, 1, `${row.mpa}: ${text}`);
  }
});

test("the note names only the fallbacks that occur, and is absent when no ordinance is cited or there is no legal section", () => {
  const unnumbered = ord("u", "", "A Resolution");
  const dupA = ord("a", "7", "First");
  const dupB = ord("b", "7", "Second");
  const all = pdfComponentSources([{ mpaId: "m", mpa: "M", componentLabel: "", components: [component("A", cites(unnumbered), cites(dupA)), component("B", cites(ord("z", "9", "Unlinked")), cites(dupB))] }],
    new Map([["m", [unnumbered, dupA, dupB]]]), "Ordinance register");
  assert.equal(all.note, "The Ordinance register of this report gives each ordinance linked to the MPA with its full title, recorded legal status and Current Legal Effect. The complete reference is given where the ordinance is unnumbered, shares its number with another ordinance of the same MPA or is not listed for that MPA in the Ordinance register.");
  const none = pdfComponentSources([{ mpaId: "m", mpa: "M", componentLabel: "", components: [component("A", stated("no establishing source recorded"), stated("no source recorded"))] }], new Map([["m", [O340]]]), "Linked legal history");
  assert.equal(none.note, undefined);
  const noSection = pdfComponentSources([{ mpaId: "m", mpa: "M", componentLabel: "", components: [component("A", cites(O340), cites(O340))] }], undefined, undefined);
  assert.deepEqual([noSection.rows[0].established, noSection.note], [`Ordinance No. 340 — ${O340.title}`, undefined]);
});

// REPORT-05B refinement: the Duplicate Number Sanctuary case of the reviewed C-management / C-comprehensive samples
const DUP_A = ord("d1", "2010-15", "An Ordinance Establishing the Duplicate Number Sanctuary", { issuingBody: "Sangguniang Panlungsod", dateEnacted: "2010-03-01" });
const DUP_B = ord("d2", "2010-15", "An Ordinance Regulating Fishing Gear in Napsan Waters", { issuingBody: "Sangguniang Barangay of Napsan", dateEnacted: "2010-08-01" });
const DUP_C = ord("d3", "Ordinance No. 2010-15", "An Ordinance Establishing the Duplicate Number Sanctuary", { issuingBody: "Sangguniang Barangay of Napsan", dateEnacted: null });
const DUP_D = ord("d4", "2012-01", "An Ordinance Delineating the Duplicate Number Sanctuary Reef Zone");

test("the register shows issuing body and enactment date only for entries that share a number and title", () => {
  const register = [DUP_A, DUP_B, DUP_C, DUP_D];
  const references = pdfReportReferences(new Map([["dup", register]]));
  assert.equal(references.size, 0, "different issuing bodies tell the pair apart: no report reference");
  assert.deepEqual(pdfRegisterDetails(DUP_A, register, references), [{ label: "Issuing body", value: "Sangguniang Panlungsod" }, { label: "Enacted", value: "01 Mar 2010" }]);
  assert.deepEqual(pdfRegisterDetails(DUP_C, register, references), [{ label: "Issuing body", value: "Sangguniang Barangay of Napsan" }], "no enactment date is invented");
  // the same number under a different title is identified by its title; a unique ordinance stays compact
  assert.deepEqual(pdfRegisterDetails(DUP_B, register, references), []);
  assert.deepEqual(pdfRegisterDetails(DUP_D, register, references), []);
  assert.deepEqual(pdfRegisterDetails(O340, [O340, O512], references), []);
  // the citation carries exactly the details the register prints for that entry
  assert.equal(pdfSourceCell(cites(DUP_A), register, references).text, "Ordinance No. 2010-15 — An Ordinance Establishing the Duplicate Number Sanctuary (Sangguniang Panlungsod, enacted 01 Mar 2010)");
  assert.equal(pdfSourceCell(cites(DUP_C), register, references).text, "Ordinance No. 2010-15 — An Ordinance Establishing the Duplicate Number Sanctuary (Sangguniang Barangay of Napsan)");
  assert.equal(pdfRegisterNote(true, false), "Where ordinances of the same MPA share a number and title, the recorded issuing body and enactment date are shown with each.");
  assert.equal(pdfRegisterNote(false, false), "");
});

test("insufficient recorded details: report references, consistent in the register and every citation, never a database id", () => {
  // same number, title, issuing body and date
  const twinA = ord("uuid-0001-aaaa", "2018-07", "An Ordinance Declaring the Twin Reef Sanctuary", { issuingBody: "Sangguniang Panlungsod", dateEnacted: "2018-05-02" });
  const twinB = ord("uuid-0002-bbbb", "Ordinance No. 2018-07", "An ordinance declaring the twin reef sanctuary", { issuingBody: "Sangguniang Panlungsod", dateEnacted: "2018-05-02" });
  // one namesake records details, the other none
  const partA = ord("uuid-0003-cccc", "", "A Resolution on Night Fishing", { issuingBody: "Sangguniang Barangay", dateEnacted: "2009-01-05" });
  const partB = ord("uuid-0004-dddd", "", "A Resolution on Night Fishing");
  const registers = new Map([["twin", [O340, twinA, twinB]], ["part", [partA, partB]], ["other", [twinA]]]);
  const references = pdfReportReferences(registers);
  assert.deepEqual([...references], [["uuid-0001-aaaa", "R1"], ["uuid-0002-bbbb", "R2"], ["uuid-0003-cccc", "R3"], ["uuid-0004-dddd", "R4"]]);
  const twin = registers.get("twin")!;
  assert.deepEqual(pdfRegisterDetails(twinA, twin, references), [
    { label: "Issuing body", value: "Sangguniang Panlungsod" }, { label: "Enacted", value: "02 May 2018" }, { label: "Report reference", value: "R1" },
  ]);
  assert.deepEqual(pdfRegisterDetails(partB, registers.get("part")!, references), [{ label: "Report reference", value: "R4" }]);
  assert.equal(pdfSourceCell(cites(twinB), twin, references).text, "Ordinance No. 2018-07 — An ordinance declaring the twin reef sanctuary (Sangguniang Panlungsod, enacted 02 May 2018, report ref. R2)");
  assert.equal(pdfSourceCell(cites(partB), registers.get("part")!, references).text, "Unnumbered ordinance — A Resolution on Night Fishing (report ref. R4)");
  // where the same ordinance has no namesake (another MPA), it is cited compactly and the register adds nothing
  assert.deepEqual(pdfSourceCell(cites(twinA), registers.get("other")!, references), { text: "Ordinance No. 2018-07", registerId: "uuid-0001-aaaa" });
  assert.deepEqual(pdfRegisterDetails(twinA, registers.get("other")!, references), []);
  // the components table uses the same references and explains them; no id is ever printed
  const sources = pdfComponentSources([{
    mpaId: "twin", mpa: "Twin Reef", componentLabel: "2 components",
    components: [
      { name: "Core", hierarchy: "top-level", establishedSource: cites(twinA), currentBoundarySource: cites(twinB) },
      { name: "Buffer", hierarchy: "top-level", establishedSource: cites(O340), currentBoundarySource: stated("no source recorded") },
    ],
  }], registers, "Ordinance register");
  assert.equal(sources.rows[0].established, pdfSourceCell(cites(twinA), twin, references).text);
  assert.equal(sources.rows[0].boundarySource, pdfSourceCell(cites(twinB), twin, references).text);
  assert.equal(sources.rows[1].established, "Ordinance No. 340");
  assert.equal(sources.rows[1].boundarySource, "no source recorded");
  assert.ok(sources.note?.endsWith(REPORT_REFERENCE_NOTE("Ordinance register")));
  for (const row of sources.rows) assert.doesNotMatch(`${row.established} ${row.boundarySource}`, /uuid-/);
  assert.match(pdfRegisterNote(true, true), /report reference \(R1, R2, …\), assigned in this report only/);
});

test("a report without namesakes assigns no report references and its note does not mention them", () => {
  const registers = new Map([["a", [O340, O512, HISTORICAL]], ["b", [DUP_A, DUP_B, DUP_D]]]);
  assert.equal(pdfReportReferences(registers).size, 0);
  const sources = pdfComponentSources([{ mpaId: "a", mpa: "A", componentLabel: "1 component", components: [{ name: "Core", hierarchy: "top-level", establishedSource: cites(O340), currentBoundarySource: cites(O512) }] }], registers, "Linked legal history");
  assert.doesNotMatch(sources.note ?? "", /report reference/);
});

test("namesakes are told apart only by a detail recorded for both: a date recorded for one alone needs report references", () => {
  const withDate = ord("s1", "2016-04", "An Ordinance Declaring the Subset Reef", { issuingBody: "Sangguniang Panlungsod", dateEnacted: "2016-09-01" });
  const bodyOnly = ord("s2", "2016-04", "An Ordinance Declaring the Subset Reef", { issuingBody: "Sangguniang Panlungsod", dateEnacted: null });
  const references = pdfReportReferences(new Map([["subset", [withDate, bodyOnly]]]));
  assert.deepEqual([...references], [["s1", "R1"], ["s2", "R2"]]);
  assert.equal(pdfSourceCell(cites(bodyOnly), [withDate, bodyOnly], references).text, "Ordinance No. 2016-04 — An Ordinance Declaring the Subset Reef (Sangguniang Panlungsod, report ref. R2)");
  // different issuing bodies (one date missing) do tell them apart: the reviewed Duplicate Number Sanctuary case
  assert.equal(pdfReportReferences(new Map([["dup", [DUP_A, DUP_C]]])).size, 0);
});

test("the monitoring table's governing ordinance is cited by the same rules and counted in the note", () => {
  const twinA = ord("t1", "2018-07", "An Ordinance Declaring the Twin Reef Sanctuary", { issuingBody: "Sangguniang Panlungsod", dateEnacted: "2018-05-02" });
  const twinB = ord("t2", "2018-07", "An Ordinance Declaring the Twin Reef Sanctuary", { issuingBody: "Sangguniang Panlungsod", dateEnacted: "2018-05-02" });
  const registers = new Map([["twin", [twinA, twinB, O340]], ["plain", [O512]]]);
  // no component cites the twins: only the monitoring table does, and the note still explains the report reference
  const sources = pdfComponentSources([
    { mpaId: "twin", mpa: "Twin Reef", componentLabel: "1 component", components: [{ name: "Core", hierarchy: "top-level", establishedSource: cites(O340), currentBoundarySource: cites(O340) }], governing: cites(twinA) },
    { mpaId: "plain", mpa: "Plain Reef", componentLabel: "No components", components: [], governing: cites(O512) },
    { mpaId: "none", mpa: "No Basis Reef", componentLabel: "No components", components: [] },
  ], registers, "Linked legal history");
  assert.deepEqual(sources.governing, [
    "Ordinance No. 2018-07 — An Ordinance Declaring the Twin Reef Sanctuary (Sangguniang Panlungsod, enacted 02 May 2018, report ref. R1)",
    "Ordinance No. 512",
    undefined,
  ]);
  assert.ok(sources.note?.includes("shares its number with another ordinance of the same MPA"));
  assert.ok(sources.note?.endsWith(REPORT_REFERENCE_NOTE("Linked legal history")));
});

test("REPORT-05C: the Ordinance Report's register note does not refer to MPA tables it does not have", () => {
  const withTables = pdfRegisterNote(true, true);
  const ordinanceReport = pdfRegisterNote(true, true, false);
  assert.match(withTables, /is cited with it in the MPA tables\.$/);
  assert.equal(ordinanceReport, "Where ordinances of the same MPA share a number and title, the recorded issuing body and enactment date are shown with each. Where those are not recorded or are the same, a report reference (R1, R2, …), assigned in this report only, identifies each ordinance.");
  assert.doesNotMatch(ordinanceReport, /MPA tables|components|monitoring/);
  assert.equal(pdfRegisterNote(true, false, false), pdfRegisterNote(true, false));
  assert.equal(pdfRegisterNote(false, false, false), "");
});
