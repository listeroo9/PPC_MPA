import assert from "node:assert/strict";
import test from "node:test";
import { RESEARCH_DATASETS } from "./researchDatasets.ts";
import { ResearchDataError, type DatasetData } from "./researchExport.ts";
import { MPA_ID, ecosystemRow, effectivenessRow, featureRow, incidentRow, mpaRow, ordinanceRow, severity } from "./researchFixtures.testing.ts";
import { buildDatasetWorkbook, datasetCaveats } from "./researchWorkbooks.ts";
import { readWorkbook, sheetByName, type ReadSheet } from "./researchXlsx.testing.ts";

const TOKEN = `ppcr_0123456789ab_${"T".repeat(43)}`;
const AT = new Date("2026-11-10T10:00:00.000Z");
const D = RESEARCH_DATASETS;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const records = (results: Array<Record<string, unknown>>): DatasetData => ({ kind: "records", count: results.length, results });
async function workbook(id: keyof typeof D, data: DatasetData): Promise<ReadSheet[]> {
  return readWorkbook(await buildDatasetWorkbook(D[id], data, AT));
}
const col = (sheet: ReadSheet, header: string) => sheet.rows.map((row) => row[sheet.header.indexOf(header)]);
const aboutOf = (sheets: ReadSheet[]) => {
  const out: Record<string, unknown> = {};
  for (const [rawKey, value] of sheetByName(sheets, "About").rows) {
    const name = String(rawKey);
    out[name] = name in out && typeof out[name] === "string" ? `${out[name]} ${value}` : value;
  }
  return out;
};
const dataSheets = (sheets: ReadSheet[]) => sheets.filter((candidate) => candidate.name !== "About");

/** A UUID may appear ONLY in the single trailing Reference ID column of a sheet, never as a join column. */
function assertUuidsOnlyInTrailingColumn(sheets: ReadSheet[], label: string) {
  for (const sheet of dataSheets(sheets)) {
    sheet.rows.forEach((row) => row.forEach((cell, index) => {
      if (typeof cell === "string" && UUID.test(cell)) {
        assert.equal(index, sheet.header.length - 1, `${label}/${sheet.name}: a UUID outside the last column`);
        assert.match(sheet.header[index], /Reference ID$/, `${label}/${sheet.name}: the trailing UUID column is a Reference ID`);
      }
    }));
    sheet.header.slice(0, -1).forEach((header) => assert.doesNotMatch(header, /\bID\b/, `${label}/${sheet.name}: "${header}" looks like a raw id column`));
    sheet.header.forEach((header) => assert.doesNotMatch(header, /_/, `${label}/${sheet.name}: "${header}" is a system key, not a readable label`));
    assert.equal(new Set(sheet.header).size, sheet.header.length, `${label}/${sheet.name}: headers are unique`);
  }
}

// ---------------------------------------------------------------- MPA Records
test("MPA Records workbook: readable columns, boundary summary, declared and calculated area kept distinct", async () => {
  const lacson = mpaRow("a", { name: "THE LACSON REEF MARINE SANCTUARY", declared_area_ha: 70, boundary: { available: true, calculated_area_ha: 21.8297, component_count: 1 } });
  const none = mpaRow("b", { name: "=HYPERLINK(\"http://x\",\"y\")", declared_area_ha: null, barangay: "-2+3", boundary: { available: false, calculated_area_ha: null, component_count: 0 } });
  const partial = mpaRow("c", { name: "Partial", boundary: { available: true, calculated_area_ha: null, component_count: 2 } });
  const sheets = await workbook("mpa-records", records([lacson, none, partial]));
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["MPAs", "About"]);
  const mpas = sheetByName(sheets, "MPAs");
  assert.deepEqual(mpas.header, [
    "MPA Name", "Short Name", "Type", "Sitio", "Barangay", "Municipality", "Province", "Location Description", "Status", "Date Established",
    "Declared Legal Area (ha)", "Verified Boundary Available", "Calculated GIS Area (ha)", "Boundary Components",
    "Public Description", "Public History", "Record Last Updated", "Reference ID",
  ]);
  assert.equal(mpas.rows.length, 3);
  assert.deepEqual([col(mpas, "Declared Legal Area (ha)")[0], col(mpas, "Calculated GIS Area (ha)")[0]], [70, 21.8297], "Lacson: 70 declared and 21.8297 calculated, side by side");
  assert.deepEqual([col(mpas, "Verified Boundary Available")[1], col(mpas, "Calculated GIS Area (ha)")[1], col(mpas, "Boundary Components")[1]], [false, null, 0], "no verified boundary: unavailable, never a fallback");
  assert.equal(col(mpas, "Declared Legal Area (ha)")[1], null, "a missing declared area stays blank");
  assert.deepEqual([col(mpas, "Verified Boundary Available")[2], col(mpas, "Calculated GIS Area (ha)")[2], col(mpas, "Boundary Components")[2]], [true, null, 2], "incomplete hierarchy: available but no area");
  assert.equal(col(mpas, "MPA Name")[1], "=HYPERLINK(\"http://x\",\"y\")", "formula-like text round-trips unchanged");
  assert.equal(col(mpas, "Record Last Updated")[0], "2026-02-01T00:00:00Z");
  assert.equal(col(mpas, "Reference ID")[0], "a");
  assert.equal(mpas.header.at(-1), "Reference ID");
  assert.equal(mpas.header.includes("created_at") || mpas.header.includes("Created At"), false);
  const text = JSON.stringify(dataSheets(sheets)).toLowerCase();
  for (const geometry of ["coordinates", "polygon", "geometry", "centroid", "latitude", "longitude"]) assert.equal(text.includes(geometry), false, geometry);
  const about = String(aboutOf(sheets).Note);
  assert.match(about, /Declared Legal Area \(ha\) is the value recorded on the MPA record/);
  assert.match(about, /different measures and neither corrects the other/);
  assert.match(about, /no coordinates.*GeoJSON export is the canonical geometry representation/);
  assertUuidsOnlyInTrailingColumn(sheets, "mpa");
});

test("MPA workbook tolerates a record without a boundary summary (blank, not invented)", async () => {
  const { boundary: _boundary, ...legacy } = mpaRow("legacy");
  const mpas = sheetByName(await workbook("mpa-records", records([legacy])), "MPAs");
  assert.deepEqual([col(mpas, "Verified Boundary Available")[0], col(mpas, "Calculated GIS Area (ha)")[0], col(mpas, "Boundary Components")[0]], [null, null, null]);
});

// ---------------------------------------------------------------- Ordinances
test("Ordinances workbook: no Sections sheet, natural keys on every child row, no UUID join columns", async () => {
  const rows = [ordinanceRow("o1"), ordinanceRow("o2", { ordinance_number: "345", title: "Second ordinance", rules: [], relationships: [], declared_areas: [] })];
  const sheets = await workbook("ordinances", records(rows));
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["Ordinances", "Dates", "Linked MPAs", "Declared Areas", "Rules", "Relationships", "Source Documents", "About"]);
  assert.equal(sheets.some((sheet) => /section/i.test(sheet.name)), false, "no Sections sheet");
  const lead = ["Ordinance Number", "Ordinance Title"];
  const tail = "Ordinance Reference ID";
  const source = ["Source Document", "Source Page", "Verification Status"];
  const headers: Record<string, string[]> = {
    Ordinances: ["Ordinance Number", "Title", "Issuing Body", "Summary", "Legal Status", "Lifecycle Status", "Retired At", "Date Enacted", "Effectivity Date", "Reference ID"],
    Dates: [...lead, "Date Role", "Date", ...source, tail],
    "Linked MPAs": [...lead, "MPA Name", "MPA Type", "Relationship Scope", "Primary", "MPA Currently In Research Dataset", tail],
    "Declared Areas": [...lead, "Area Name", "Declared Value", "Unit", "Area Type", "Scope", "Component", ...source, tail],
    Rules: [...lead, "Rule Type", "Label", "Description", "Scope", "Applies To", "Component", "Penalty Amount", "Penalty Currency", ...source, tail],
    Relationships: [...lead, "Direction", "Relationship Type", "Related Ordinance Number", "Related Ordinance Title", "Related Legal Status", "Related Lifecycle Status", "Effective Date", "Affected Section", "Source Page", "Verification Status", tail],
    "Source Documents": [...lead, "Document Type", "Page Count", "Verification Status", tail],
  };
  for (const [name, header] of Object.entries(headers)) assert.deepEqual(sheetByName(sheets, name).header, header, name);
  const main = sheetByName(sheets, "Ordinances");
  assert.deepEqual(col(main, "Ordinance Number"), ["00123", "345"], "numbers stay text");
  assert.deepEqual(col(main, "Reference ID"), ["o1", "o2"]);
  const counts: Record<string, number> = { Dates: 2, "Linked MPAs": 2, "Declared Areas": 2, Rules: 2, Relationships: 1, "Source Documents": 2 };
  for (const [name, expected] of Object.entries(counts)) {
    const child = sheetByName(sheets, name);
    assert.equal(child.rows.length, expected, `${name} rows`);
    assert.ok(col(child, "Ordinance Reference ID").every((id) => id === "o1" || id === "o2"));
  }
  assert.deepEqual(col(sheetByName(sheets, "Dates"), "Ordinance Number"), ["00123", "345"]);
  const linked = sheetByName(sheets, "Linked MPAs");
  assert.deepEqual(linked.rows[0].slice(0, 7), ["00123", "Ordinance o1", "Reef", "marine reserve", "primary", true, false]);
  const areas = sheetByName(sheets, "Declared Areas");
  assert.deepEqual(col(areas, "Component"), ["Martafe", null], "component names, never component ids");
  assert.deepEqual(col(areas, "Source Document"), ["ordinance", "ordinance"], "the document TYPE, resolved within the same record");
  assert.deepEqual(col(areas, "Declared Value"), [21.105, 7000]);
  const rules = sheetByName(sheets, "Rules");
  assert.deepEqual(col(rules, "Component"), [null, "Martafe"]);
  assert.deepEqual(col(rules, "Source Document"), ["ordinance", null]);
  assert.deepEqual(col(rules, "Source Page"), [4, null]);
  assert.deepEqual(col(rules, "Penalty Amount"), [5000, null]);
  assert.equal(col(rules, "Description")[1], "=1+1 is not a formula", "formula-like text is kept as text");
  assert.equal(rules.header.some((header) => /section/i.test(header)), false, "no raw section id on rules");
  const relationships = sheetByName(sheets, "Relationships");
  assert.deepEqual(relationships.rows[0].slice(0, 8), ["00123", "Ordinance o1", "incoming", "amends", "9", "Other", "active", "active"], "both ordinances identified by number and title");
  assert.deepEqual(sheetByName(sheets, "Source Documents").rows[0].slice(0, 5), ["00123", "Ordinance o1", "ordinance", 4, "verified"]);
  assert.equal(JSON.stringify(sheets).includes(MPA_ID), false, "no MPA uuid anywhere in the workbook");
  assertUuidsOnlyInTrailingColumn(sheets, "ordinances");
  const about = String(aboutOf(sheets).Note);
  assert.match(about, /legal advice/);
  assert.match(about, /does not contain the full ordinance text.*source document/);
  assert.match(about, /Ordinance Reference ID.*matches the id in the JSON export/);
});

test("a row with no source document or component leaves those cells blank", async () => {
  const bare = ordinanceRow("o9", { dates: [{ id: "d", role: "adopted", date: "2000-01-01", source_document_id: null, source_page: null, verification_status: "verified" }], source_documents: [] });
  const sheets = await workbook("ordinances", records([bare]));
  assert.deepEqual(col(sheetByName(sheets, "Dates"), "Source Document"), [null]);
  assert.equal(sheetByName(sheets, "Source Documents").rows.length, 0);
});

test("an over-long text cell fails the whole workbook instead of being truncated", async () => {
  const long = ordinanceRow("o1", { rules: [{ id: "r", rule_type: "x", label: null, description: "x".repeat(32768), scope: null, applies_to: "entire_mpa", component_id: null, component_name: null, penalty_amount: null, penalty_currency: null, source_document_id: null, source_page: null, verification_status: "verified" }] });
  await assert.rejects(buildDatasetWorkbook(D.ordinances, records([long]), AT), (error: unknown) => error instanceof ResearchDataError && error.kind === "too_large");
});

// ---------------------------------------------------------------- Effectiveness
test("Effectiveness workbook: MPA name + assessment date identify child rows; values exactly as given", async () => {
  const rows = [effectivenessRow("e1"), effectivenessRow("e2")];
  const sheets = await workbook("effectiveness-assessments", records(rows));
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["Assessments", "Level Scores", "Focus Scores", "Responses", "About"]);
  const assessments = sheetByName(sheets, "Assessments");
  assert.deepEqual(assessments.header, ["MPA Name", "MPA Type", "Assessment Date", "Status", "Reviewed At", "Total Cumulative Score", "Overall Rating", "Management Level Achieved", "MPA Age (Years)", "MPA Date Established", "MPA Currently In Research Dataset", "Reference ID"]);
  assert.deepEqual(assessments.rows[0], ["Reef MPA", "locally-managed", "2024-06-01", "reviewed", "2024-06-05T08:00:00Z", 84, "Excellent", "Institutionalized", 14, "2010-01-01", true, "e1"]);
  const levels = sheetByName(sheets, "Level Scores");
  assert.deepEqual(levels.header, ["MPA Name", "Assessment Date", "Level", "Score", "Threshold Satisfied", "Assessment Reference ID"]);
  assert.deepEqual(levels.rows.slice(0, 4), [["Reef MPA", "2024-06-01", 1, 27, true, "e1"], ["Reef MPA", "2024-06-01", 2, 15, true, "e1"], ["Reef MPA", "2024-06-01", 3, 21, false, "e1"], ["Reef MPA", "2024-06-01", 4, 21, true, "e1"]]);
  const focus = sheetByName(sheets, "Focus Scores");
  assert.deepEqual(focus.header, ["MPA Name", "Assessment Date", "Focus", "Actual", "Max", "Percentage", "Item Codes", "Assessment Reference ID"]);
  assert.deepEqual(focus.rows[0], ["Reef MPA", "2024-06-01", "financing", 12, 12, 100, "1.4.3; 2.1.1", "e1"]);
  assert.equal(focus.rows[1][5], 71.42857142857143, "percentages are the backend values");
  const responses = sheetByName(sheets, "Responses");
  assert.deepEqual(responses.header, ["MPA Name", "Assessment Date", "Item Code", "Sequence", "Level", "Section Code", "Title", "Guide Question", "Max Points", "Threshold Item", "Actual Points", "Assessment Reference ID"]);
  assert.equal(responses.rows.length, 96, "all 48 responses of both assessments");
  assert.equal(col(responses, "Actual Points")[1], null);
  assert.equal(JSON.stringify(sheets).includes(MPA_ID), false);
  assertUuidsOnlyInTrailingColumn(sheets, "effectiveness");
  assert.match(String(aboutOf(sheets).Note), /backend-provided result of reviewed MEAT assessments/);
});

// ---------------------------------------------------------------- Ecosystems
test("Ecosystems workbook: MPA name and recorded values, units untouched, same-date records kept", async () => {
  const rows = [
    ecosystemRow("e1", { record_kind: "baseline", observation_date: null, area_value: 12.3456 }),
    ecosystemRow("e2", { observation_date: "2026-05-05", area_value: 0 }),
    ecosystemRow("e3", { observation_date: "2026-05-05", ecosystem_type: "seagrass" }),
    ecosystemRow("e4", { mpa: { id: "m2", name: "Old", mpa_type: "x", research_mpa_available: false } }),
  ];
  const sheets = await workbook("ecosystems", records(rows));
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["Ecosystem Records", "About"]);
  const sheet = sheetByName(sheets, "Ecosystem Records");
  assert.deepEqual(sheet.header, ["MPA Name", "MPA Type", "Ecosystem Type", "Record Kind", "Observation Date", "Recorded Area", "Area Unit", "Verified At", "MPA Currently In Research Dataset", "Reference ID"]);
  assert.deepEqual(col(sheet, "Recorded Area"), [12.3456, 0, 18.4, 18.4]);
  assert.deepEqual(col(sheet, "Area Unit"), ["hectares", "hectares", "hectares", "hectares"], "no unit conversion");
  assert.deepEqual(col(sheet, "Observation Date"), [null, "2026-05-05", "2026-05-05", "2026-03-03"]);
  assert.deepEqual(col(sheet, "MPA Name"), ["Reef MPA", "Reef MPA", "Reef MPA", "Old"]);
  assert.equal(col(sheet, "MPA Currently In Research Dataset")[3], false);
  assert.deepEqual(col(sheet, "Reference ID"), ["e1", "e2", "e3", "e4"], "same-date records stay distinguishable");
  assert.equal(JSON.stringify(sheets).includes(MPA_ID), false);
  assert.match(String(aboutOf(sheets).Note), /not GIS-calculated MPA areas/);
  assertUuidsOnlyInTrailingColumn(sheets, "ecosystems");
});

// ---------------------------------------------------------------- Incident statistics
test("Incident Statistics workbook: MPA name + year, suppressed rows stay suppressed, unsuppressed breakdowns exact", async () => {
  const rows = [
    incidentRow("m1-2026"),
    incidentRow("m1-2025", { year: 2025, total_incidents: 7, breakdowns_suppressed: false, by_severity: severity([1, 2, 1, 1, 2]), by_resolution: { resolved: 2, unresolved: 4, archived: 1 } }),
    incidentRow("m2-2025", { year: 2025, mpa: { id: "m2", name: "Old", mpa_type: "x", research_mpa_available: false }, total_incidents: 5, breakdowns_suppressed: false, by_severity: severity([0, 0, 0, 0, 5]), by_resolution: { resolved: 0, unresolved: 0, archived: 5 } }),
  ];
  const sheets = await workbook("incident-statistics", records(rows));
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["Incident Statistics", "Severity Breakdown", "Resolution Breakdown", "About"]);
  const main = sheetByName(sheets, "Incident Statistics");
  assert.deepEqual(main.header, ["MPA Name", "MPA Type", "Year", "Total Incidents", "Breakdowns Suppressed", "MPA Currently In Research Dataset", "Reference ID"]);
  assert.deepEqual(main.rows[0], ["St. Paul Bay Marine Reserve", "marine reserve", 2026, 3, true, true, "m1-2026"]);
  assert.deepEqual(col(main, "Breakdowns Suppressed"), [true, false, false]);
  const sev = sheetByName(sheets, "Severity Breakdown");
  assert.deepEqual(sev.header, ["MPA Name", "Year", "Severity", "Count", "Reference ID"]);
  assert.equal(sev.rows.length, 10, "only the two unsuppressed rows contribute");
  assert.ok(sev.rows.every((row) => row[4] !== "m1-2026"), "the suppressed row has no breakdown rows");
  assert.deepEqual(sev.rows.slice(0, 5).map((row) => [row[2], row[3]]), [["low", 1], ["medium", 2], ["high", 1], ["critical", 1], ["unspecified", 2]]);
  assert.deepEqual(sev.rows[0].slice(0, 2), ["St. Paul Bay Marine Reserve", 2025]);
  const res = sheetByName(sheets, "Resolution Breakdown");
  assert.deepEqual(res.header, ["MPA Name", "Year", "Resolved", "Unresolved", "Archived", "Reference ID"]);
  assert.deepEqual(res.rows, [["St. Paul Bay Marine Reserve", 2025, 2, 4, 1, "m1-2025"], ["Old", 2025, 0, 0, 5, "m2-2025"]]);
  assert.match(String(aboutOf(sheets).Note), /observational indicators, not direct measures of ordinance effectiveness or compliance/);
  assert.match(String(aboutOf(sheets).Note), /never reconstructed/);
  const all = JSON.stringify(sheets).toLowerCase();
  for (const forbidden of ["incident_id", "violation", "narrative", "coordinates", "reported_by", "priority", "report_source", "category", "cause"]) assert.equal(all.includes(forbidden), false, forbidden);
  assert.equal(all.includes(MPA_ID), false);
});

test("all-suppressed Incident Statistics produces empty breakdown sheets, never invented rows", async () => {
  const sheets = await workbook("incident-statistics", records([incidentRow("a"), incidentRow("b", { year: 2025 })]));
  assert.equal(sheetByName(sheets, "Severity Breakdown").rows.length, 0);
  assert.equal(sheetByName(sheets, "Resolution Breakdown").rows.length, 0);
});

// ---------------------------------------------------------------- Spatial attributes
test("Spatial attributes workbook: names and hierarchy instead of ids, no geometry, says so plainly", async () => {
  const parent = featureRow("c1");
  const child = featureRow("c2");
  child.properties = { ...child.properties, component_name: "Zone A", component_type: "zone", parent_component_id: "c1", is_top_level: false, display_order: 2 };
  const sheets = await workbook("mpa-boundaries", { kind: "features", count: 2, features: [parent, child] });
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["Boundary Components", "About"]);
  const sheet = sheetByName(sheets, "Boundary Components");
  assert.deepEqual(sheet.header, ["MPA Name", "MPA Type", "Component Name", "Component Type", "Parent Component", "Top-Level Component", "Display Order", "Declared Area (ha)", "Calculated GIS Area (ha)", "Effective Date", "Component Reference ID"]);
  assert.equal(sheet.rows.length, 2);
  assert.deepEqual(col(sheet, "Parent Component"), [null, "Core zone"], "the parent is shown by name");
  assert.deepEqual(col(sheet, "Top-Level Component"), [true, false]);
  assert.deepEqual(col(sheet, "Component Reference ID"), ["c1", "c2"]);
  assert.equal(col(sheet, "Calculated GIS Area (ha)")[0], 12.7, "areas are the API values");
  assert.equal(sheet.header.some((header) => /version|geom|coord/i.test(header)), false);
  const dataText = JSON.stringify(dataSheets(sheets));
  for (const geometry of ["geometry", "coordinates", "Polygon", "[1,2]", "bv-1", MPA_ID]) assert.equal(dataText.includes(geometry), false, geometry);
  const about = String(aboutOf(sheets).Note);
  assert.match(about, /boundary ATTRIBUTES only/);
  assert.match(about, /no usable geometry/);
  assert.match(about, /GeoJSON file is the canonical geometry export/);
  assertUuidsOnlyInTrailingColumn(sheets, "spatial");
});

test("a Spatial feature whose parent cannot be resolved is not the documented contract", async () => {
  const orphan = featureRow("c9");
  orphan.properties = { ...orphan.properties, parent_component_id: "missing", is_top_level: false };
  await assert.rejects(buildDatasetWorkbook(D["mpa-boundaries"], { kind: "features", count: 1, features: [orphan] }, AT), (error: unknown) => error instanceof ResearchDataError && error.kind === "invalid_response");
});

// ---------------------------------------------------------------- shared behaviour
test("every workbook About sheet is concise, dated and free of credentials", async () => {
  const cases: Array<[keyof typeof D, DatasetData]> = [
    ["mpa-records", records([mpaRow("a")])],
    ["ordinances", records([ordinanceRow("o")])],
    ["effectiveness-assessments", records([effectivenessRow("e")])],
    ["ecosystems", records([ecosystemRow("e")])],
    ["incident-statistics", records([incidentRow("i")])],
    ["mpa-boundaries", { kind: "features", count: 1, features: [featureRow("c")] }],
  ];
  for (const [id, data] of cases) {
    const sheets = await workbook(id, data);
    const about = aboutOf(sheets);
    assert.equal(about.Dataset, D[id].label);
    assert.equal(about["Exported at"], "2026-11-10T10:00:00.000Z");
    assert.equal(about.Source, "Puerto Princesa MPA Information System - Research Data Portal");
    assert.equal(about.Records, data.count);
    assert.ok(datasetCaveats(D[id]).length > 0);
    assert.match(String(about.Conventions), /last column of each sheet is a technical Reference ID/);
    const text = JSON.stringify(sheets);
    assert.equal(text.includes(TOKEN) || text.includes("ppcr_") || text.includes(":read"), false, `${id}: no token or scope names`);
    assert.ok(sheetByName(sheets, "About").rows.length <= 12, `${id}: About stays small`);
    assertUuidsOnlyInTrailingColumn(sheets, id);
  }
});

test("illegal control characters are replaced in the workbook and counted in About", async () => {
  const sheets = await workbook("mpa-records", records([mpaRow("a", { name: "Re\u0000ef\u000B" })]));
  assert.equal(col(sheetByName(sheets, "MPAs"), "MPA Name")[0], "Re�ef�");
  assert.equal(aboutOf(sheets)["Characters replaced"], 2);
  assert.equal("Characters replaced" in aboutOf(await workbook("mpa-records", records([mpaRow("a")]))), false);
});

test("a row that is not the documented contract fails closed and produces no workbook", async () => {
  const bad: Array<[keyof typeof D, DatasetData]> = [
    ["mpa-records", records([mpaRow("a", { name: { nested: true } })])],
    ["mpa-records", records([mpaRow("a", { boundary: { available: { x: 1 }, calculated_area_ha: null, component_count: 1 } })])],
    ["ordinances", records([ordinanceRow("o", { dates: "not-an-array" })])],
    ["ordinances", records([ordinanceRow("o", { mpas: [1] })])],
    ["effectiveness-assessments", records([{ ...effectivenessRow("e"), result: null }])],
    ["effectiveness-assessments", records([{ ...effectivenessRow("e"), result: { ...effectivenessRow("e").result, management_focus_scores: { x: { actual: 1, max: 1, percentage: 1, item_codes: [1] } } } }])],
    ["incident-statistics", records([incidentRow("i", { breakdowns_suppressed: false, by_severity: [null], by_resolution: null })])],
    ["mpa-boundaries", { kind: "features", count: 1, features: [{ ...featureRow("c"), properties: { ...featureRow("c").properties, mpa_name: ["x"] } }] }],
    ["ecosystems", { kind: "features", count: 0, features: [] }],
  ];
  for (const [id, data] of bad) {
    await assert.rejects(buildDatasetWorkbook(D[id], data, AT), (error: unknown) => error instanceof ResearchDataError && error.kind === "invalid_response", id);
  }
});

test("the workbook respects the byte budget", async () => {
  await assert.rejects(buildDatasetWorkbook(D["mpa-records"], records([mpaRow("a")]), AT, { maxBytes: 200 }), (error: unknown) => error instanceof ResearchDataError && error.kind === "too_large");
});
