import type { ResearchDataset } from "./researchDatasets.ts";
import { ResearchDataError, type DatasetData } from "./researchExport.ts";
import { buildXlsx, countIllegalInSheets, type CellValue, type SheetSpec, type XlsxOptions } from "./researchXlsx.ts";

/**
 * Researcher-facing Excel projection of the Research API data.
 *
 * The workbook is NOT a field-for-field mirror of the JSON: it uses readable column labels, natural keys
 * (MPA name, ordinance number + title, assessment date, year) instead of UUID joins, and keeps ONE trailing
 * technical "Reference ID" column per sheet (the JSON `id`, or `<Parent> Reference ID` on child sheets) because
 * names and numbers are not guaranteed unique by the schema. It never invents information, recalculates, or
 * exposes more than the API contract: values are exactly what the API returned, nulls are empty cells, dates are
 * ISO text, booleans are boolean cells. Static column specs: unknown extra keys are never silently added.
 */

type Row = Record<string, unknown>;
type Getter = (item: Row, parent: Row) => unknown;
interface Column { header: string; get: Getter }

export const SOURCE_SYSTEM = "Puerto Princesa MPA Information System - Research Data Portal";

const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);

function scalar(value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  // A nested object/array where a scalar is expected means the response is not the documented contract.
  throw new ResearchDataError("invalid_response");
}

const key = (name: string, header: string): Column => ({ header, get: (item) => item[name] });
const nested = (parent: string, name: string, header: string): Column => ({
  header,
  get: (item) => (isRow(item[parent]) ? (item[parent] as Row)[name] : undefined),
});
const ofParent = (name: string, header: string): Column => ({ header, get: (_item, parent) => parent[name] });
const custom = (header: string, get: Getter): Column => ({ header, get });

function rowsOf(items: Row[], columns: Column[], parent: (item: Row) => Row = (item) => item): CellValue[][] {
  return items.map((item) => columns.map((column) => scalar(column.get(item, parent(item)))));
}

function sheet(name: string, columns: Column[], items: Row[]): SheetSpec {
  return { name, columns: columns.map((column) => column.header), rows: rowsOf(items, columns) };
}

function arrayOf(row: Row, name: string): Row[] {
  const value = row[name];
  if (!Array.isArray(value) || !value.every(isRow)) throw new ResearchDataError("invalid_response");
  return value as Row[];
}

/**
 * One sheet of child rows. `lead` columns read the PARENT (natural keys repeated on every row) and `tail` is the
 * single technical parent reference at the end.
 */
function childSheet(name: string, parents: Row[], arrayName: string, lead: Column[], columns: Column[], tail: Column): SheetSpec {
  const all = [...lead, ...columns, tail];
  const rows: CellValue[][] = [];
  for (const parent of parents) {
    for (const child of arrayOf(parent, arrayName)) rows.push(all.map((column) => scalar(column.get(child, parent))));
  }
  return { name, columns: all.map((column) => column.header), rows };
}

// ---------------------------------------------------------------- MPA Records
function mpaSheets(rows: Row[]): SheetSpec[] {
  return [sheet("MPAs", [
    key("name", "MPA Name"), key("short_name", "Short Name"), key("mpa_type", "Type"), key("sitio", "Sitio"),
    key("barangay", "Barangay"), key("municipality", "Municipality"), key("province", "Province"),
    key("location_description", "Location Description"), key("status", "Status"), key("date_established", "Date Established"),
    // Two different measures: neither corrects the other.
    key("declared_area_ha", "Declared Legal Area (ha)"),
    nested("boundary", "available", "Verified Boundary Available"),
    nested("boundary", "calculated_area_ha", "Calculated GIS Area (ha)"),
    nested("boundary", "component_count", "Boundary Components"),
    key("public_description", "Public Description"), key("public_history", "Public History"),
    key("updated_at", "Record Last Updated"), key("id", "Reference ID"),
  ], rows)];
}

// ---------------------------------------------------------------- Ordinances
function documentType(item: Row, parent: Row): unknown {
  const id = item.source_document_id;
  if (id === null || id === undefined) return null;
  const match = arrayOf(parent, "source_documents").find((document) => document.id === id);
  return match ? match.document_type : null;
}

function ordinanceSheets(rows: Row[]): SheetSpec[] {
  const lead = [ofParent("ordinance_number", "Ordinance Number"), ofParent("title", "Ordinance Title")];
  const tail = ofParent("id", "Ordinance Reference ID");
  const source = [custom("Source Document", documentType), key("source_page", "Source Page"), key("verification_status", "Verification Status")];
  return [
    sheet("Ordinances", [
      key("ordinance_number", "Ordinance Number"), key("title", "Title"), key("issuing_body", "Issuing Body"), key("summary", "Summary"),
      key("legal_status", "Legal Status"), key("lifecycle_status", "Lifecycle Status"), key("retired_at", "Retired At"),
      key("date_enacted", "Date Enacted"), key("effectivity_date", "Effectivity Date"), key("id", "Reference ID"),
    ], rows),
    childSheet("Dates", rows, "dates", lead, [key("role", "Date Role"), key("date", "Date"), ...source], tail),
    childSheet("Linked MPAs", rows, "mpas", lead, [
      key("name", "MPA Name"), key("mpa_type", "MPA Type"), key("relationship_scope", "Relationship Scope"), key("is_primary", "Primary"),
      key("research_mpa_available", "MPA Currently In Research Dataset"),
    ], tail),
    childSheet("Declared Areas", rows, "declared_areas", lead, [
      key("area_name", "Area Name"), key("declared_value", "Declared Value"), key("unit", "Unit"), key("area_type", "Area Type"),
      key("scope", "Scope"), key("component_name", "Component"), ...source,
    ], tail),
    childSheet("Rules", rows, "rules", lead, [
      key("rule_type", "Rule Type"), key("label", "Label"), key("description", "Description"), key("scope", "Scope"),
      key("applies_to", "Applies To"), key("component_name", "Component"), key("penalty_amount", "Penalty Amount"),
      key("penalty_currency", "Penalty Currency"), ...source,
    ], tail),
    childSheet("Relationships", rows, "relationships", lead, [
      key("direction", "Direction"), key("relationship_type", "Relationship Type"),
      nested("related", "ordinance_number", "Related Ordinance Number"), nested("related", "title", "Related Ordinance Title"),
      nested("related", "legal_status", "Related Legal Status"), nested("related", "lifecycle_status", "Related Lifecycle Status"),
      key("effective_date", "Effective Date"), key("affected_section", "Affected Section"), key("source_page", "Source Page"),
      key("verification_status", "Verification Status"),
    ], tail),
    childSheet("Source Documents", rows, "source_documents", lead, [
      key("document_type", "Document Type"), key("page_count", "Page Count"), key("verification_status", "Verification Status"),
    ], tail),
  ];
}

// ---------------------------------------------------------------- Effectiveness
const resultOf = (name: string): Getter => (item) => (isRow(item.result) ? item.result[name] : undefined);

function levelKey(raw: string): CellValue {
  // Level keys are digits ("1".."4"): written as numbers so they sort/filter naturally; anything else stays text.
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

function effectivenessSheets(rows: Row[]): SheetSpec[] {
  const lead = [nested("mpa", "name", "MPA Name"), key("assessment_date", "Assessment Date")];
  const tail = ofParent("id", "Assessment Reference ID");
  const leadCells = (row: Row): CellValue[] => lead.map((column) => scalar(column.get(row, row)));
  const levelRows: CellValue[][] = [];
  const focusRows: CellValue[][] = [];
  for (const row of rows) {
    const result = row.result;
    if (!isRow(result)) throw new ResearchDataError("invalid_response");
    const scores = isRow(result.level_scores) ? result.level_scores : {};
    const thresholds = isRow(result.thresholds_satisfied) ? result.thresholds_satisfied : {};
    for (const level of [...new Set([...Object.keys(scores), ...Object.keys(thresholds)])]) {
      levelRows.push([...leadCells(row), levelKey(level), scalar(scores[level]), scalar(thresholds[level]), scalar(row.id)]);
    }
    const focus = isRow(result.management_focus_scores) ? result.management_focus_scores : {};
    for (const [name, value] of Object.entries(focus)) {
      if (!isRow(value)) throw new ResearchDataError("invalid_response");
      const codes = value.item_codes;
      if (codes !== undefined && codes !== null && !(Array.isArray(codes) && codes.every((code) => typeof code === "string"))) throw new ResearchDataError("invalid_response");
      focusRows.push([...leadCells(row), name, scalar(value.actual), scalar(value.max), scalar(value.percentage), Array.isArray(codes) ? codes.join("; ") : null, scalar(row.id)]);
    }
  }
  return [
    sheet("Assessments", [
      nested("mpa", "name", "MPA Name"), nested("mpa", "mpa_type", "MPA Type"), key("assessment_date", "Assessment Date"),
      key("status", "Status"), key("reviewed_at", "Reviewed At"),
      custom("Total Cumulative Score", resultOf("total_cumulative_score")), custom("Overall Rating", resultOf("overall_rating")),
      custom("Management Level Achieved", resultOf("management_level_achieved")), custom("MPA Age (Years)", resultOf("age_years")),
      nested("mpa", "date_established", "MPA Date Established"),
      nested("mpa", "research_mpa_available", "MPA Currently In Research Dataset"), key("id", "Reference ID"),
    ], rows),
    { name: "Level Scores", columns: [...lead.map((column) => column.header), "Level", "Score", "Threshold Satisfied", tail.header], rows: levelRows },
    { name: "Focus Scores", columns: [...lead.map((column) => column.header), "Focus", "Actual", "Max", "Percentage", "Item Codes", tail.header], rows: focusRows },
    childSheet("Responses", rows, "responses", lead, [
      key("item_code", "Item Code"), key("sequence", "Sequence"), key("level_number", "Level"), key("section_code", "Section Code"),
      key("title", "Title"), key("guide_question", "Guide Question"), key("max_points", "Max Points"),
      key("is_threshold", "Threshold Item"), key("actual_points", "Actual Points"),
    ], tail),
  ];
}

// ---------------------------------------------------------------- Ecosystems
function ecosystemSheets(rows: Row[]): SheetSpec[] {
  return [sheet("Ecosystem Records", [
    nested("mpa", "name", "MPA Name"), nested("mpa", "mpa_type", "MPA Type"), key("ecosystem_type", "Ecosystem Type"),
    key("record_kind", "Record Kind"), key("observation_date", "Observation Date"), key("area_value", "Recorded Area"),
    key("area_unit", "Area Unit"), key("verified_at", "Verified At"),
    nested("mpa", "research_mpa_available", "MPA Currently In Research Dataset"), key("id", "Reference ID"),
  ], rows)];
}

// ---------------------------------------------------------------- Incident Statistics
function incidentStatisticsSheets(rows: Row[]): SheetSpec[] {
  const severityRows: CellValue[][] = [];
  const resolutionRows: CellValue[][] = [];
  for (const row of rows) {
    const mpa = isRow(row.mpa) ? row.mpa : {};
    const lead = [scalar(mpa.name), scalar(row.year)];
    // Suppressed rows (null breakdowns) contribute NOTHING here; hidden values are never reconstructed.
    if (Array.isArray(row.by_severity)) {
      for (const entry of row.by_severity) {
        if (!isRow(entry)) throw new ResearchDataError("invalid_response");
        severityRows.push([...lead, scalar(entry.severity), scalar(entry.count), scalar(row.id)]);
      }
    }
    if (isRow(row.by_resolution)) {
      resolutionRows.push([...lead, scalar(row.by_resolution.resolved), scalar(row.by_resolution.unresolved), scalar(row.by_resolution.archived), scalar(row.id)]);
    }
  }
  return [
    sheet("Incident Statistics", [
      nested("mpa", "name", "MPA Name"), nested("mpa", "mpa_type", "MPA Type"), key("year", "Year"),
      key("total_incidents", "Total Incidents"), key("breakdowns_suppressed", "Breakdowns Suppressed"),
      nested("mpa", "research_mpa_available", "MPA Currently In Research Dataset"), key("id", "Reference ID"),
    ], rows),
    { name: "Severity Breakdown", columns: ["MPA Name", "Year", "Severity", "Count", "Reference ID"], rows: severityRows },
    { name: "Resolution Breakdown", columns: ["MPA Name", "Year", "Resolved", "Unresolved", "Archived", "Reference ID"], rows: resolutionRows },
  ];
}

// ---------------------------------------------------------------- Spatial (attributes only)
function boundaryAttributeSheets(features: Row[]): SheetSpec[] {
  // Attributes only: the geometry member is never read.
  const properties = (feature: Row): Row => (isRow(feature.properties) ? feature.properties : {});
  const nameById = new Map<string, unknown>();
  for (const feature of features) nameById.set(String(properties(feature).component_id), properties(feature).component_name);
  const columns: Column[] = [
    custom("MPA Name", (f) => properties(f).mpa_name), custom("MPA Type", (f) => properties(f).mpa_type),
    custom("Component Name", (f) => properties(f).component_name), custom("Component Type", (f) => properties(f).component_type),
    custom("Parent Component", (f) => {
      const parentId = properties(f).parent_component_id;
      if (parentId === null || parentId === undefined) return null;
      // The Spatial contract drops orphans, so a parent always resolves; anything else is not the documented contract.
      if (!nameById.has(String(parentId))) throw new ResearchDataError("invalid_response");
      return nameById.get(String(parentId));
    }),
    custom("Top-Level Component", (f) => properties(f).is_top_level), custom("Display Order", (f) => properties(f).display_order),
    custom("Declared Area (ha)", (f) => properties(f).declared_area_ha), custom("Calculated GIS Area (ha)", (f) => properties(f).calculated_area_ha),
    custom("Effective Date", (f) => properties(f).effective_date), custom("Component Reference ID", (f) => f.id),
  ];
  return [sheet("Boundary Components", columns, features)];
}

/** Data sheets (no About) for a dataset. Throws `invalid_response` if a row is not the documented contract. */
export function datasetSheets(dataset: ResearchDataset, data: DatasetData): SheetSpec[] {
  if (dataset.kind === "features") {
    if (data.kind !== "features") throw new ResearchDataError("invalid_response");
    return boundaryAttributeSheets(data.features);
  }
  if (data.kind !== "records") throw new ResearchDataError("invalid_response");
  const rows = data.results;
  switch (dataset.id) {
    case "mpa-records": return mpaSheets(rows);
    case "ordinances": return ordinanceSheets(rows);
    case "effectiveness-assessments": return effectivenessSheets(rows);
    case "ecosystems": return ecosystemSheets(rows);
    case "incident-statistics": return incidentStatisticsSheets(rows);
    default: throw new ResearchDataError("export_failed");
  }
}

// ---------------------------------------------------------------- About sheet / caveats
/** Short, researcher-facing caveats per dataset (also used in the package manifest). */
export function datasetCaveats(dataset: ResearchDataset): string[] {
  switch (dataset.id) {
    case "mpa-records":
      return [
        "Declared Legal Area (ha) is the value recorded on the MPA record; Calculated GIS Area (ha) is the area of the verified boundary in the Spatial Boundaries dataset. They are different measures and neither corrects the other.",
        "Boundary columns summarize the Current and Verified boundary only. Verified Boundary Available = FALSE means no such boundary exists; a blank Calculated GIS Area with the boundary available means the top-level boundary hierarchy is incomplete.",
        "This workbook has no coordinates. The Spatial Boundaries GeoJSON export is the canonical geometry representation.",
      ];
    case "mpa-boundaries":
      return [
        "This workbook contains boundary ATTRIBUTES only. It contains no usable geometry and cannot be used in GIS.",
        "The GeoJSON file is the canonical geometry export. Areas are the values returned by the Research API.",
      ];
    case "ordinances":
      return [
        dataset.note ?? "",
        "This workbook is the structured legal record. It does not contain the full ordinance text; refer to the ordinance's source document for the complete legal text.",
        "Child sheets repeat the Ordinance Number and Title. The last column, Ordinance Reference ID, is a technical key that matches the id in the JSON export (ordinance numbers are not guaranteed to be unique).",
      ].filter(Boolean);
    case "effectiveness-assessments":
      return [
        "Values are the backend-provided result of reviewed MEAT assessments; nothing is recalculated in this workbook.",
        "Child sheets repeat the MPA Name and Assessment Date. The last column, Assessment Reference ID, matches the id in the JSON export.",
      ];
    case "ecosystems":
      return [dataset.note ?? ""].filter(Boolean);
    case "incident-statistics":
      return [
        dataset.note ?? "",
        "Breakdown sheets contain rows only for statistics that were not suppressed. A suppressed row (Breakdowns Suppressed = TRUE) has no rows there and its breakdowns are never reconstructed.",
      ].filter(Boolean);
    default:
      return [];
  }
}

export function aboutSheet(dataset: ResearchDataset, count: number, exportedAt: Date, replacedCharacters: number, recordsIncluded?: string): SheetSpec {
  const rows: CellValue[][] = [
    ["Dataset", dataset.label],
    ["Exported at", exportedAt.toISOString()],
    ["Records", count],
    ...(recordsIncluded ? [["Records included", recordsIncluded] as CellValue[]] : []),
    ["Source", SOURCE_SYSTEM],
    ["Description", dataset.description],
    ...datasetCaveats(dataset).map((caveat): CellValue[] => ["Note", caveat]),
    ["Conventions", "An empty cell means the Research API returned no value. Dates and datetimes are ISO-8601 text exactly as returned. Identifiers are text. The last column of each sheet is a technical Reference ID matching the JSON export. No value has been recalculated, converted or re-sorted."],
  ];
  if (replacedCharacters > 0) rows.push(["Characters replaced", replacedCharacters]);
  return { name: "About", columns: ["Item", "Value"], rows };
}

/** A complete workbook (data sheets followed by the About sheet). Nothing is returned on any failure. */
export async function buildDatasetWorkbook(
  dataset: ResearchDataset,
  data: DatasetData,
  exportedAt: Date,
  options: XlsxOptions & {
    /** Plain-language description of which records this export covers (e.g. one filtered record). Written as text. */
    recordsIncluded?: string;
  } = {},
): Promise<Uint8Array> {
  const { recordsIncluded, ...xlsxOptions } = options;
  const sheets = datasetSheets(dataset, data);
  const replaced = countIllegalInSheets(sheets);
  return buildXlsx([...sheets, aboutSheet(dataset, data.count, exportedAt, replaced, recordsIncluded)], xlsxOptions);
}
