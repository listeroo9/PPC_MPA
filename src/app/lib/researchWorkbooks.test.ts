import assert from "node:assert/strict";
import test from "node:test";
import { RESEARCH_DATASETS } from "./researchDatasets.ts";
import { ResearchDataError, type DatasetData } from "./researchExport.ts";
import {
  BOUNDARY_PROPERTY_FIELDS,
  ECOSYSTEM_FIELDS,
  EFFECTIVENESS_FIELDS,
  EFFECTIVENESS_RESPONSE_FIELDS,
  INCIDENT_STATISTICS_FIELDS,
  MPA_FIELDS,
  ORDINANCE_CHILD_FIELDS,
  ORDINANCE_FIELDS,
  buildDatasetWorkbook,
  datasetCaveats,
} from "./researchWorkbooks.ts";
import { MPA_ID, ecosystemRow, effectivenessRow, featureRow, incidentRow, mpaRow, ordinanceRow, severity } from "./researchFixtures.testing.ts";
import { readWorkbook, sheetByName, type ReadSheet } from "./researchXlsx.testing.ts";

const TOKEN = `ppcr_0123456789ab_${"T".repeat(43)}`;
const AT = new Date("2026-11-10T10:00:00.000Z");
const D = RESEARCH_DATASETS;

const records = (results: Array<Record<string, unknown>>): DatasetData => ({ kind: "records", count: results.length, results });
async function workbook(id: keyof typeof D, data: DatasetData): Promise<ReadSheet[]> {
  return readWorkbook(await buildDatasetWorkbook(D[id], data, AT));
}
const col = (sheet: ReadSheet, header: string) => sheet.rows.map((row) => row[sheet.header.indexOf(header)]);
/** About rows as key -> value; repeated keys (several Notes) are joined with a space. */
const aboutOf = (sheets: ReadSheet[]) => {
  const out: Record<string, unknown> = {};
  for (const [rawKey, value] of sheetByName(sheets, "About").rows) {
    const name = String(rawKey);
    out[name] = name in out && typeof out[name] === "string" ? `${out[name]} ${value}` : value;
  }
  return out;
};

// ---------------------------------------------------------------- tests
test("MPA Records workbook: one MPAs sheet with every contract field, exact values, plus About", async () => {
  const rows = [mpaRow("a"), mpaRow("b", { declared_area_ha: null, name: "=HYPERLINK(\"http://x\",\"y\")", barangay: "-2+3" })];
  const sheets = await workbook("mpa-records", records(rows));
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["MPAs", "About"], "About is last");
  const mpas = sheetByName(sheets, "MPAs");
  assert.deepEqual(mpas.header, MPA_FIELDS);
  assert.equal(mpas.rows.length, 2);
  assert.deepEqual(mpas.rows[0], MPA_FIELDS.map((field) => (rows[0] as Record<string, unknown>)[field] ?? null), "values exactly as the API returned them");
  assert.equal(typeof mpas.rows[0][mpas.header.indexOf("declared_area_ha")], "number");
  assert.equal(mpas.rows[1][mpas.header.indexOf("declared_area_ha")], null, "null stays blank, never 0");
  assert.equal(mpas.rows[1][mpas.header.indexOf("name")], "=HYPERLINK(\"http://x\",\"y\")", "formula-like text round-trips unchanged");
  assert.equal(mpas.rows[0][mpas.header.indexOf("public_description")], "Line 1\nLine 2");
  assert.equal(aboutOf(sheets).Dataset, "MPA Records");
  assert.equal(aboutOf(sheets).Records, 2);
});

test("Ordinances workbook: parent + seven child sheets keyed by ordinance_id, nothing lost", async () => {
  const rows = [ordinanceRow("o1"), ordinanceRow("o2", { sections: [], rules: [], relationships: [] })];
  const sheets = await workbook("ordinances", records(rows));
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["Ordinances", "Dates", "Linked MPAs", "Declared Areas", "Sections", "Rules", "Relationships", "Source Documents", "About"]);
  const main = sheetByName(sheets, "Ordinances");
  assert.deepEqual(main.header, ORDINANCE_FIELDS);
  assert.equal(main.rows.length, 2);
  assert.equal(col(main, "ordinance_number")[0], "00123", "ordinance number stays text with its leading zeros");
  const counts: Record<string, number> = { Dates: 2, "Linked MPAs": 2, "Declared Areas": 2, Sections: 2, Rules: 1, Relationships: 1, "Source Documents": 2 };
  for (const [name, expected] of Object.entries(counts)) {
    const child = sheetByName(sheets, name);
    assert.equal(child.header[0], "ordinance_id", name);
    assert.equal(child.rows.length, expected, `${name} rows`);
    assert.ok(col(child, "ordinance_id").every((id) => id === "o1" || id === "o2"), `${name} children reference a parent`);
  }
  assert.deepEqual(sheetByName(sheets, "Sections").header, ["ordinance_id", ...ORDINANCE_CHILD_FIELDS.sections]);
  assert.equal(col(sheetByName(sheets, "Sections"), "content")[1], "=1+1 is not a formula");
  const linked = sheetByName(sheets, "Linked MPAs");
  assert.deepEqual(linked.header, ["ordinance_id", "mpa_id", "name", "mpa_type", "relationship_scope", "is_primary", "research_mpa_available"]);
  assert.deepEqual(linked.rows[0], ["o1", MPA_ID, "Reef", "marine reserve", "primary", true, false]);
  const relationships = sheetByName(sheets, "Relationships");
  assert.deepEqual(relationships.header.slice(-5), ["related_ordinance_id", "related_ordinance_number", "related_title", "related_legal_status", "related_lifecycle_status"]);
  assert.deepEqual(relationships.rows[0].slice(-5), ["other-id", "9", "Other", "active", "active"]);
  const rules = sheetByName(sheets, "Rules");
  assert.equal(col(rules, "penalty_amount")[0], 5000);
  assert.equal(col(rules, "penalty_currency")[0], "PHP");
  assert.equal(col(sheetByName(sheets, "Declared Areas"), "declared_value")[0], 21.105);
  assert.equal(col(sheetByName(sheets, "Dates"), "date")[0], "2006-11-09", "dates are ISO text exactly as returned");
  assert.match(String(aboutOf(sheets).Note), /legal advice/);
});

test("a very long legal text is kept in full up to the Excel cell limit", async () => {
  const content = "Article ".repeat(4000);
  const sheets = await workbook("ordinances", records([ordinanceRow("o1", { sections: [{ id: "s", label: "L", sequence: 1, title: null, content, category: null, source_document_id: null, source_page: 1, verification_status: "verified" }] })]));
  assert.equal(col(sheetByName(sheets, "Sections"), "content")[0], content);
  await assert.rejects(buildDatasetWorkbook(D.ordinances, records([ordinanceRow("o1", { sections: [{ id: "s", label: "L", sequence: 1, title: null, content: "x".repeat(32768), category: null, source_document_id: null, source_page: 1, verification_status: "verified" }] })]), AT),
    (error: unknown) => error instanceof ResearchDataError && error.kind === "too_large", "an over-long cell is never truncated");
});

test("Effectiveness workbook: assessments, level and focus scores, all 48 responses, values exactly as given", async () => {
  const rows = [effectivenessRow("e1"), effectivenessRow("e2")];
  const sheets = await workbook("effectiveness-assessments", records(rows));
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["Assessments", "Level Scores", "Focus Scores", "Responses", "About"]);
  const assessments = sheetByName(sheets, "Assessments");
  assert.equal(assessments.rows.length, 2);
  assert.deepEqual(assessments.rows[0], ["e1", "2024-06-01", "reviewed", "2024-06-05T08:00:00Z", MPA_ID, "Reef MPA", "locally-managed", "2010-01-01", true, 84, "Excellent", "Institutionalized", 14]);
  const levels = sheetByName(sheets, "Level Scores");
  assert.deepEqual(levels.header, ["assessment_id", "level", "score", "threshold_satisfied"]);
  assert.equal(levels.rows.length, 8);
  assert.deepEqual(levels.rows.slice(0, 4), [["e1", 1, 27, true], ["e1", 2, 15, true], ["e1", 3, 21, false], ["e1", 4, 21, true]]);
  const focus = sheetByName(sheets, "Focus Scores");
  assert.deepEqual(focus.rows[0], ["e1", "financing", 12, 12, 100, "1.4.3; 2.1.1"]);
  assert.equal(focus.rows[1][4], 71.42857142857143, "percentages are the backend values, not recalculated");
  const responses = sheetByName(sheets, "Responses");
  assert.deepEqual(responses.header, ["assessment_id", ...EFFECTIVENESS_RESPONSE_FIELDS]);
  assert.equal(responses.rows.length, 96, "all 48 responses of both assessments");
  assert.equal(responses.rows[1][responses.header.indexOf("actual_points")], null, "a null score stays blank");
  assert.equal(responses.rows[0][responses.header.indexOf("section_code")], null);
  assert.match(String(aboutOf(sheets).Note), /backend-provided result of reviewed MEAT assessments/);
  assert.deepEqual(EFFECTIVENESS_FIELDS.filter((field) => !(field in rows[0])), [], "the spec covers the published contract");
});

test("Ecosystems workbook: recorded values and units untouched, same-date records both kept", async () => {
  const rows = [
    ecosystemRow("e1", { record_kind: "baseline", observation_date: null, area_value: 12.3456 }),
    ecosystemRow("e2", { observation_date: "2026-05-05", area_value: 0 }),
    ecosystemRow("e3", { observation_date: "2026-05-05", ecosystem_type: "seagrass", area_unit: "hectares" }),
    ecosystemRow("e4", { mpa: { id: "m2", name: "Old", mpa_type: "x", research_mpa_available: false } }),
  ];
  const sheets = await workbook("ecosystems", records(rows));
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["Ecosystem Records", "About"]);
  const sheet = sheetByName(sheets, "Ecosystem Records");
  assert.deepEqual(sheet.header, ["id", "ecosystem_type", "record_kind", "observation_date", "area_value", "area_unit", "verified_at", "mpa_id", "mpa_name", "mpa_type", "research_mpa_available"]);
  assert.deepEqual(col(sheet, "area_value"), [12.3456, 0, 18.4, 18.4]);
  assert.deepEqual(col(sheet, "area_unit"), ["hectares", "hectares", "hectares", "hectares"], "no unit conversion");
  assert.deepEqual(col(sheet, "observation_date"), [null, "2026-05-05", "2026-05-05", "2026-03-03"]);
  assert.equal(col(sheet, "research_mpa_available")[3], false);
  assert.match(String(aboutOf(sheets).Note), /not GIS-calculated MPA areas/);
  assert.deepEqual(ECOSYSTEM_FIELDS.filter((field) => !(field in rows[0])), []);
});

test("Incident Statistics workbook: suppressed rows stay suppressed, unsuppressed breakdowns are exact", async () => {
  const rows = [
    incidentRow("m1-2026"),
    incidentRow("m1-2025", { year: 2025, total_incidents: 7, breakdowns_suppressed: false, by_severity: severity([1, 2, 1, 1, 2]), by_resolution: { resolved: 2, unresolved: 4, archived: 1 } }),
    incidentRow("m2-2025", { year: 2025, mpa: { id: "m2", name: "Old", mpa_type: "x", research_mpa_available: false }, total_incidents: 5, breakdowns_suppressed: false, by_severity: severity([0, 0, 0, 0, 5]), by_resolution: { resolved: 0, unresolved: 0, archived: 5 } }),
  ];
  const sheets = await workbook("incident-statistics", records(rows));
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["Incident Statistics", "Severity Breakdown", "Resolution Breakdown", "About"]);
  const main = sheetByName(sheets, "Incident Statistics");
  assert.deepEqual(main.header, ["id", "mpa_id", "mpa_name", "mpa_type", "research_mpa_available", "year", "total_incidents", "breakdowns_suppressed"]);
  assert.deepEqual(main.rows[0], ["m1-2026", MPA_ID, "St. Paul Bay Marine Reserve", "marine reserve", true, 2026, 3, true]);
  assert.deepEqual(col(main, "breakdowns_suppressed"), [true, false, false]);
  const sev = sheetByName(sheets, "Severity Breakdown");
  assert.equal(sev.rows.length, 10, "only the two unsuppressed rows contribute (5 severities each)");
  assert.ok(sev.rows.every((row) => row[0] !== "m1-2026"), "the suppressed row has no breakdown rows");
  assert.deepEqual(sev.rows.slice(0, 5).map((row) => [row[3], row[4]]), [["low", 1], ["medium", 2], ["high", 1], ["critical", 1], ["unspecified", 2]]);
  assert.deepEqual(sev.rows[0].slice(0, 3), ["m1-2025", MPA_ID, 2025]);
  const res = sheetByName(sheets, "Resolution Breakdown");
  assert.deepEqual(res.rows, [["m1-2025", MPA_ID, 2025, 2, 4, 1], ["m2-2025", "m2", 2025, 0, 0, 5]]);
  assert.match(String(aboutOf(sheets).Note), /observational indicators, not direct measures of ordinance effectiveness or compliance/);
  assert.match(String(aboutOf(sheets).Note), /never reconstructed/);
  assert.deepEqual(INCIDENT_STATISTICS_FIELDS.filter((field) => !(field in rows[0])), []);
  const all = JSON.stringify(sheets).toLowerCase();
  for (const forbidden of ["incident_id", "violation", "narrative", "coordinates", "reported_by", "priority", "report_source", "category", "cause"]) assert.equal(all.includes(forbidden), false, forbidden);
});

test("all-suppressed Incident Statistics produces empty breakdown sheets, never invented rows", async () => {
  const sheets = await workbook("incident-statistics", records([incidentRow("a"), incidentRow("b", { year: 2025 })]));
  assert.equal(sheetByName(sheets, "Severity Breakdown").rows.length, 0);
  assert.equal(sheetByName(sheets, "Resolution Breakdown").rows.length, 0);
});

test("Spatial attributes workbook has attributes only and states plainly that it has no geometry", async () => {
  const features = [featureRow("c1"), featureRow("c2")];
  const sheets = await workbook("mpa-boundaries", { kind: "features", count: 2, features });
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["Boundary Components", "About"]);
  const sheet = sheetByName(sheets, "Boundary Components");
  assert.deepEqual(sheet.header, ["feature_id", ...BOUNDARY_PROPERTY_FIELDS]);
  assert.equal(sheet.rows.length, 2);
  assert.equal(sheet.rows[0][0], "c1");
  assert.equal(col(sheet, "calculated_area_ha")[0], 12.7, "areas are the API values");
  assert.equal(col(sheet, "parent_component_id")[0], null);
  assert.equal(col(sheet, "is_top_level")[0], true);
  const dataText = JSON.stringify(sheets.filter((candidate) => candidate.name !== "About"));
  for (const geometry of ["geometry", "coordinates", "Polygon", "[1,2]"]) assert.equal(dataText.includes(geometry), false, geometry);
  const about = String(aboutOf(sheets).Note);
  assert.match(about, /boundary ATTRIBUTES only/);
  assert.match(about, /no usable geometry/);
  assert.match(about, /GeoJSON file is the canonical geometry export/);
});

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
    const text = JSON.stringify(sheets);
    assert.equal(text.includes(TOKEN) || text.includes("ppcr_") || text.includes(":read"), false, `${id}: no token or scope names`);
    assert.ok(sheetByName(sheets, "About").rows.length <= 12, `${id}: About stays small`);
  }
});

test("illegal control characters are replaced in the workbook and counted in About", async () => {
  const sheets = await workbook("mpa-records", records([mpaRow("a", { name: "Re\u0000ef\u000B" })]));
  assert.equal(col(sheetByName(sheets, "MPAs"), "name")[0], "Re�ef�");
  assert.equal(aboutOf(sheets)["Characters replaced"], 2);
  const clean = await workbook("mpa-records", records([mpaRow("a")]));
  assert.equal("Characters replaced" in aboutOf(clean), false);
});

test("a row that is not the documented contract fails closed and produces no workbook", async () => {
  const bad: Array<[keyof typeof D, DatasetData]> = [
    ["mpa-records", records([mpaRow("a", { name: { nested: true } })])],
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
