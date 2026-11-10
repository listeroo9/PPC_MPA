import type { ResearchDataset } from "./researchDatasets.ts";
import { ResearchDataError, type DatasetData } from "./researchExport.ts";
import { buildXlsx, countIllegalInSheets, type CellValue, type SheetSpec, type XlsxOptions } from "./researchXlsx.ts";

/**
 * Per-dataset workbook design (spreadsheet view of an already-validated Research API response).
 *
 * Rules: static column specs (only contract fields are exported; unknown extra keys are never silently added),
 * values exactly as the API returned them (no recalculation, rounding, unit conversion, "latest/current" flags,
 * merging or re-sorting), nulls = empty cell, ids/codes as text, dates and datetimes as the API's ISO-8601 text,
 * child sheets keyed by a parent id. A final "About" sheet carries the dataset caveats.
 */

type Row = Record<string, unknown>;
type Getter = (row: Row) => unknown;
interface Column { header: string; get: Getter }

export const SOURCE_SYSTEM = "Puerto Princesa MPA Information System - Research Data Portal";

const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);

function scalar(value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  // A nested object/array where a scalar is expected means the response is not the documented contract.
  throw new ResearchDataError("invalid_response");
}

const key = (name: string, header: string = name): Column => ({ header, get: (row) => row[name] });
const keys = (...names: string[]): Column[] => names.map((name) => key(name));
const nested = (parent: string, name: string, header: string): Column => ({
  header,
  get: (row) => (isRow(row[parent]) ? (row[parent] as Row)[name] : undefined),
});

function toRows(items: Row[], columns: Column[]): CellValue[][] {
  return items.map((item) => columns.map((column) => scalar(column.get(item))));
}

function sheet(name: string, columns: Column[], items: Row[]): SheetSpec {
  return { name, columns: columns.map((column) => column.header), rows: toRows(items, columns) };
}

function arrayOf(row: Row, name: string): Row[] {
  const value = row[name];
  if (!Array.isArray(value) || !value.every(isRow)) throw new ResearchDataError("invalid_response");
  return value as Row[];
}

/** One sheet of child rows: the parent id is repeated as the first column. */
function childSheet(name: string, parentHeader: string, parents: Row[], arrayName: string, columns: Column[]): SheetSpec {
  const rows: CellValue[][] = [];
  for (const parent of parents) {
    const parentId = scalar(parent.id);
    for (const child of arrayOf(parent, arrayName)) rows.push([parentId, ...columns.map((column) => scalar(column.get(child)))]);
  }
  return { name, columns: [parentHeader, ...columns.map((column) => column.header)], rows };
}

// ---------------------------------------------------------------- field lists (exported for contract tests)
export const MPA_FIELDS = [
  "id", "name", "short_name", "mpa_type", "sitio", "barangay", "municipality", "province", "declared_area_ha",
  "location_description", "status", "date_established", "public_description", "public_history", "created_at", "updated_at",
];
export const ORDINANCE_FIELDS = [
  "id", "ordinance_number", "title", "issuing_body", "summary", "legal_status", "lifecycle_status", "retired_at",
  "date_enacted", "effectivity_date",
];
const SOURCE = ["source_document_id", "source_page", "verification_status"];
export const ORDINANCE_CHILD_FIELDS: Record<string, string[]> = {
  dates: ["id", "role", "date", ...SOURCE],
  mpas: ["id", "name", "mpa_type", "relationship_scope", "is_primary", "research_mpa_available"],
  declared_areas: ["id", "area_name", "declared_value", "unit", "area_type", "scope", "component_id", ...SOURCE],
  sections: ["id", "label", "sequence", "title", "content", "category", ...SOURCE],
  rules: ["id", "rule_type", "label", "description", "scope", "applies_to", "component_id", "section_id", "penalty_amount", "penalty_currency", ...SOURCE],
  relationships: ["id", "direction", "relationship_type", "effective_date", "affected_section", "source_page", "verification_status", "related"],
  source_documents: ["id", "document_type", "page_count", "verification_status"],
};
export const EFFECTIVENESS_FIELDS = ["id", "assessment_date", "status", "reviewed_at", "mpa", "result", "responses"];
export const EFFECTIVENESS_RESPONSE_FIELDS = ["item_code", "sequence", "level_number", "section_code", "title", "guide_question", "max_points", "is_threshold", "actual_points"];
export const ECOSYSTEM_FIELDS = ["id", "ecosystem_type", "record_kind", "observation_date", "area_value", "area_unit", "verified_at", "mpa"];
export const INCIDENT_STATISTICS_FIELDS = ["id", "mpa", "year", "total_incidents", "breakdowns_suppressed", "by_severity", "by_resolution"];
export const BOUNDARY_PROPERTY_FIELDS = [
  "mpa_id", "mpa_name", "mpa_type", "component_id", "component_name", "component_type", "parent_component_id", "display_order",
  "is_top_level", "boundary_version_id", "declared_area_ha", "calculated_area_ha", "effective_date",
];

// ---------------------------------------------------------------- per-dataset sheets
function mpaSheets(rows: Row[]): SheetSpec[] {
  return [sheet("MPAs", keys(...MPA_FIELDS), rows)];
}

function ordinanceSheets(rows: Row[]): SheetSpec[] {
  const fields = (name: string) => keys(...ORDINANCE_CHILD_FIELDS[name]);
  const withoutId = (name: string) => keys(...ORDINANCE_CHILD_FIELDS[name].filter((field) => field !== "id"));
  const relationships: Column[] = [
    ...keys("id", "direction", "relationship_type", "effective_date", "affected_section", "source_page", "verification_status"),
    nested("related", "id", "related_ordinance_id"),
    nested("related", "ordinance_number", "related_ordinance_number"),
    nested("related", "title", "related_title"),
    nested("related", "legal_status", "related_legal_status"),
    nested("related", "lifecycle_status", "related_lifecycle_status"),
  ];
  return [
    sheet("Ordinances", keys(...ORDINANCE_FIELDS), rows),
    childSheet("Dates", "ordinance_id", rows, "dates", fields("dates")),
    childSheet("Linked MPAs", "ordinance_id", rows, "mpas", [key("id", "mpa_id"), ...withoutId("mpas")]),
    childSheet("Declared Areas", "ordinance_id", rows, "declared_areas", fields("declared_areas")),
    childSheet("Sections", "ordinance_id", rows, "sections", fields("sections")),
    childSheet("Rules", "ordinance_id", rows, "rules", fields("rules")),
    childSheet("Relationships", "ordinance_id", rows, "relationships", relationships),
    childSheet("Source Documents", "ordinance_id", rows, "source_documents", fields("source_documents")),
  ];
}

function levelKey(raw: string): CellValue {
  // Level keys are digits ("1".."4"): written as numbers so they sort/filter naturally; anything else stays text.
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

function effectivenessSheets(rows: Row[]): SheetSpec[] {
  const assessments: Column[] = [
    key("id"), key("assessment_date"), key("status"), key("reviewed_at"),
    nested("mpa", "id", "mpa_id"), nested("mpa", "name", "mpa_name"), nested("mpa", "mpa_type", "mpa_type"),
    nested("mpa", "date_established", "mpa_date_established"), nested("mpa", "research_mpa_available", "research_mpa_available"),
    { header: "total_cumulative_score", get: (row) => (isRow(row.result) ? row.result.total_cumulative_score : undefined) },
    { header: "overall_rating", get: (row) => (isRow(row.result) ? row.result.overall_rating : undefined) },
    { header: "management_level_achieved", get: (row) => (isRow(row.result) ? row.result.management_level_achieved : undefined) },
    { header: "age_years", get: (row) => (isRow(row.result) ? row.result.age_years : undefined) },
  ];
  const levelRows: CellValue[][] = [];
  const focusRows: CellValue[][] = [];
  for (const row of rows) {
    const id = scalar(row.id);
    const result = row.result;
    if (!isRow(result)) throw new ResearchDataError("invalid_response");
    const scores = isRow(result.level_scores) ? result.level_scores : {};
    const thresholds = isRow(result.thresholds_satisfied) ? result.thresholds_satisfied : {};
    for (const level of [...new Set([...Object.keys(scores), ...Object.keys(thresholds)])]) {
      levelRows.push([id, levelKey(level), scalar(scores[level]), scalar(thresholds[level])]);
    }
    const focus = isRow(result.management_focus_scores) ? result.management_focus_scores : {};
    for (const [name, value] of Object.entries(focus)) {
      if (!isRow(value)) throw new ResearchDataError("invalid_response");
      const codes = value.item_codes;
      if (codes !== undefined && codes !== null && !(Array.isArray(codes) && codes.every((code) => typeof code === "string"))) throw new ResearchDataError("invalid_response");
      focusRows.push([id, name, scalar(value.actual), scalar(value.max), scalar(value.percentage), Array.isArray(codes) ? codes.join("; ") : null]);
    }
  }
  return [
    sheet("Assessments", assessments, rows),
    { name: "Level Scores", columns: ["assessment_id", "level", "score", "threshold_satisfied"], rows: levelRows },
    { name: "Focus Scores", columns: ["assessment_id", "focus", "actual", "max", "percentage", "item_codes"], rows: focusRows },
    childSheet("Responses", "assessment_id", rows, "responses", keys(...EFFECTIVENESS_RESPONSE_FIELDS)),
  ];
}

function ecosystemSheets(rows: Row[]): SheetSpec[] {
  return [sheet("Ecosystem Records", [
    ...keys("id", "ecosystem_type", "record_kind", "observation_date", "area_value", "area_unit", "verified_at"),
    nested("mpa", "id", "mpa_id"), nested("mpa", "name", "mpa_name"), nested("mpa", "mpa_type", "mpa_type"),
    nested("mpa", "research_mpa_available", "research_mpa_available"),
  ], rows)];
}

function incidentStatisticsSheets(rows: Row[]): SheetSpec[] {
  const severityRows: CellValue[][] = [];
  const resolutionRows: CellValue[][] = [];
  for (const row of rows) {
    const mpa = isRow(row.mpa) ? row.mpa : {};
    const base = [scalar(row.id), scalar(mpa.id), scalar(row.year)];
    // Suppressed rows (null breakdowns) contribute NOTHING here; hidden values are never reconstructed.
    if (Array.isArray(row.by_severity)) {
      for (const entry of row.by_severity) {
        if (!isRow(entry)) throw new ResearchDataError("invalid_response");
        severityRows.push([...base, scalar(entry.severity), scalar(entry.count)]);
      }
    }
    if (isRow(row.by_resolution)) {
      resolutionRows.push([...base, scalar(row.by_resolution.resolved), scalar(row.by_resolution.unresolved), scalar(row.by_resolution.archived)]);
    }
  }
  return [
    sheet("Incident Statistics", [
      key("id"), nested("mpa", "id", "mpa_id"), nested("mpa", "name", "mpa_name"), nested("mpa", "mpa_type", "mpa_type"),
      nested("mpa", "research_mpa_available", "research_mpa_available"), ...keys("year", "total_incidents", "breakdowns_suppressed"),
    ], rows),
    { name: "Severity Breakdown", columns: ["row_id", "mpa_id", "year", "severity", "count"], rows: severityRows },
    { name: "Resolution Breakdown", columns: ["row_id", "mpa_id", "year", "resolved", "unresolved", "archived"], rows: resolutionRows },
  ];
}

function boundaryAttributeSheets(features: Row[]): SheetSpec[] {
  // Attributes only: the geometry member is never read.
  const columns: Column[] = [
    { header: "feature_id", get: (feature) => feature.id },
    ...BOUNDARY_PROPERTY_FIELDS.map((name): Column => ({ header: name, get: (feature) => (isRow(feature.properties) ? feature.properties[name] : undefined) })),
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
      return ["Declared area is MPA-level metadata, distinct from the spatial areas in the Spatial Boundaries dataset."];
    case "mpa-boundaries":
      return [
        "This workbook contains boundary ATTRIBUTES only. It contains no usable geometry and cannot be used in GIS.",
        "The GeoJSON file is the canonical geometry export. Areas are the values returned by the Research API.",
      ];
    case "ordinances":
      return [dataset.note ?? "", "Child sheets relate to the Ordinances sheet through ordinance_id."].filter(Boolean);
    case "effectiveness-assessments":
      return [
        "Values are the backend-provided result of reviewed MEAT assessments; nothing is recalculated in this workbook.",
        "Child sheets relate to the Assessments sheet through assessment_id.",
      ];
    case "ecosystems":
      return [dataset.note ?? ""].filter(Boolean);
    case "incident-statistics":
      return [
        dataset.note ?? "",
        "Breakdown sheets contain rows only for statistics that were not suppressed. A suppressed row (breakdowns_suppressed = TRUE) has no rows there and its breakdowns are never reconstructed.",
      ].filter(Boolean);
    default:
      return [];
  }
}

export function aboutSheet(dataset: ResearchDataset, count: number, exportedAt: Date, replacedCharacters: number): SheetSpec {
  const rows: CellValue[][] = [
    ["Dataset", dataset.label],
    ["Exported at", exportedAt.toISOString()],
    ["Records", count],
    ["Source", SOURCE_SYSTEM],
    ["Description", dataset.description],
    ...datasetCaveats(dataset).map((caveat): CellValue[] => ["Note", caveat]),
    ["Conventions", "An empty cell means the Research API returned no value. Dates and datetimes are ISO-8601 text exactly as returned. Identifiers are text. No value has been recalculated, converted or re-sorted."],
  ];
  if (replacedCharacters > 0) rows.push(["Characters replaced", replacedCharacters]);
  return { name: "About", columns: ["Item", "Value"], rows };
}

/** A complete workbook (data sheets followed by the About sheet). Nothing is returned on any failure. */
export async function buildDatasetWorkbook(
  dataset: ResearchDataset,
  data: DatasetData,
  exportedAt: Date,
  options: XlsxOptions = {},
): Promise<Uint8Array> {
  const sheets = datasetSheets(dataset, data);
  const replaced = countIllegalInSheets(sheets);
  return buildXlsx([...sheets, aboutSheet(dataset, data.count, exportedAt, replaced)], options);
}
