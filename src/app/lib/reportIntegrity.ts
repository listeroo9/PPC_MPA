import type { EcosystemRecord, EcosystemType } from "../api/ecosystems.ts";
import type { FieldIncident } from "../api/incidents.ts";
import type { LegalResolution, OrdinanceSummary } from "../api/ordinances.ts";
import { ECOSYSTEM_LABELS, ecosystemRecordKindLabel, ecosystemVerificationLabel, type BaselineCoverageSummary } from "./ecosystemRecords.ts";
import { manilaTodayIso } from "./establishmentDate.ts";
import { formatArea } from "./formatArea.ts";

/**
 * Analytics & Reports data integrity: which datasets each report needs, how a dataset that is still loading or failed is
 * written (never as a confirmed zero), empty-section messages, the scope of the assessment-year filter, and the incident and
 * ecosystem rows used by the PDF and CSV exports. Pure functions only; Reports.tsx owns the loading and the documents.
 */

export type ReportType = "management" | "effectiveness" | "field" | "ecosystem" | "ordinance" | "comprehensive";
/**
 * "scope" is the MPA list itself (which MPAs a report covers); "spatial" is the components and current boundaries of the MPAs
 * in scope (a technical load failure, not an MPA that simply has no recorded boundary).
 */
export type ReportDataset = "scope" | "spatial" | "meat" | "legal" | "ecosystems" | "incidents";
export type DatasetStatus = "loading" | "ready" | "error";

/**
 * Datasets a report cannot be generated (or exported) without: while one is loading or failed, generation is refused.
 * Every other dataset a report mentions is optional and is written as "loading"/"unavailable", never as 0. The report scope
 * (the MPA list) is required by every report: without it, "0 MPAs in scope" would be a fabricated figure.
 */
export const REQUIRED_DATASETS: Record<ReportType, readonly ReportDataset[]> = {
  management: ["scope", "spatial", "meat", "legal"],
  effectiveness: ["scope", "meat"],
  field: ["scope", "incidents"],
  ecosystem: ["scope", "ecosystems"],
  ordinance: ["scope", "legal"],
  comprehensive: ["scope", "spatial", "meat", "legal", "ecosystems", "incidents"],
};

/**
 * The Analytics tab's export is the MPA monitoring table (every MPA in scope, across pagination): its area, components, MEAT
 * result and legal basis columns need the same datasets as the management summary. It never follows the Report Builder's type.
 */
export const ANALYTICS_EXPORT_DATASETS: readonly ReportDataset[] = ["scope", "spatial", "meat", "legal"];

export function requiresDataset(reportType: ReportType, dataset: ReportDataset): boolean {
  return REQUIRED_DATASETS[reportType].includes(dataset);
}

export const DATASET_LABELS: Record<ReportDataset, string> = {
  scope: "MPA records (report scope)",
  spatial: "Spatial components and current boundaries",
  meat: "Reviewed MEAT assessments (active only)",
  legal: "Ordinances and legal resolutions",
  ecosystems: "Ecosystem records",
  incidents: "Approved field incidents",
};

/** The wording of a dataset's availability in an export summary. */
export function datasetAvailabilityText(status: DatasetStatus): string {
  return status === "ready" ? "Loaded" : status === "loading" ? "Not available (still loading when generated)" : "Unavailable (could not be loaded)";
}

/**
 * The refusal message when a required dataset is loading or failed ("" when it is ready). Spatial failures name the MPAs.
 */
export function datasetRefusal(dataset: ReportDataset, status: DatasetStatus, detail = ""): string {
  if (status === "ready") return "";
  const loading = status === "loading";
  switch (dataset) {
    case "scope":
      return loading
        ? "Wait for the MPA records to finish loading before generating this report."
        : "The MPA records could not be loaded, so the report scope cannot be established. Refresh to try again before generating this report.";
    case "spatial":
      return loading
        ? "Wait for the spatial components and boundaries of the MPAs in scope to finish loading before generating this report."
        : `Spatial data could not be loaded${detail ? ` for ${detail}` : ""}. Use Retry in the spatial data notice before generating this report.`;
    case "meat":
      return loading
        ? "Wait for reviewed MEAT assessments to finish loading before generating this report."
        : "Reviewed MEAT assessments are unavailable. Refresh to try again before generating this report.";
    case "legal":
      return loading
        ? "Wait for backend ordinance data to finish loading before generating this report."
        : "Backend ordinance data is unavailable for one or more MPAs in scope.";
    case "ecosystems":
      return loading
        ? "Wait for backend ecosystem records to finish loading before generating this report."
        : "Backend ecosystem records are unavailable.";
    case "incidents":
      return loading
        ? "Wait for approved field incident records to finish loading before generating this report."
        : "Field incident records are unavailable. Refresh to try again before generating this report.";
  }
}

/** The first refusal among the given datasets, in their order ("" when all are ready). */
export function firstRefusal(datasets: readonly ReportDataset[], status: (dataset: ReportDataset) => DatasetStatus, detail: (dataset: ReportDataset) => string = () => ""): string {
  for (const dataset of datasets) {
    const message = datasetRefusal(dataset, status(dataset), detail(dataset));
    if (message) return message;
  }
  return "";
}

// ---------------------------------------------------------------------------------------------------------------------------
// Linked legal history: the current effect of each linked ordinance, from the backend legal resolution only
// ---------------------------------------------------------------------------------------------------------------------------

type LegalRecord = Pick<OrdinanceSummary, "id" | "legalStatus" | "lifecycleStatus">;
type LegalResolutionView = Pick<LegalResolution, "state" | "currentOrdinanceId" | "latestAmendmentContext" | "candidateOrdinanceIds">;

/**
 * What a linked ordinance currently is for an MPA, driven by the backend resolver (never by the recorded status alone): only the
 * governing ordinance (and its latest amendment) is presented as in effect; every other record says it is not the current basis.
 * The recorded legal status and the administrative lifecycle are reported in their own columns, unchanged. Shown under the heading
 * "Current Legal Effect": the system's determination from the recorded ordinances and their relationships, not a legal ruling.
 */
export function legalRecordEffect(ordinance: LegalRecord, resolution: LegalResolutionView): string {
  if (ordinance.lifecycleStatus === "retired") return "Retired record (administrative); not the current legal basis";
  if (resolution.state === "ambiguous" && resolution.candidateOrdinanceIds.includes(ordinance.id)) {
    return "Ambiguous: one of several candidates; the current legal basis is not determined";
  }
  if (resolution.currentOrdinanceId === ordinance.id) {
    return resolution.state === "amended" ? "Current governing ordinance (as amended)" : "Current governing ordinance";
  }
  if (resolution.latestAmendmentContext?.ordinanceId === ordinance.id) return "Latest amendment of the current governing ordinance";
  if (ordinance.legalStatus === "repealed") return "Historical: recorded as repealed; not the current legal basis";
  if (ordinance.legalStatus === "replaced") return "Historical: recorded as replaced (superseded); not the current legal basis";
  if (ordinance.legalStatus === "amended") return "Historical: recorded as amended; not the current legal basis";
  return "Linked record; not the current legal basis";
}

export const LEGAL_HISTORY_HEADERS = ["MPA", "Ordinance", "Title", "Recorded legal status", "Administrative lifecycle", "Current Legal Effect"];

/** Document wording of an optional figure: the value only when its dataset loaded; otherwise an explicit statement. */
export function documentFigure(status: DatasetStatus, value: string | number): string {
  if (status === "loading") return "Not available (still loading when generated)";
  if (status === "error") return "Unavailable (could not be loaded)";
  return String(value);
}

/** On-screen wording of a figure: "Loading" (shown as a placeholder), "Unavailable", or the value. */
export function screenFigure(status: DatasetStatus, value: string | number): string | number {
  if (status === "loading") return "Loading";
  if (status === "error") return "Unavailable";
  return value;
}

export const NO_QUALIFYING_BASELINE = "No qualifying baseline record";

/**
 * Baseline coverage of one ecosystem type. A type with no qualifying record (none recorded, or every candidate excluded) is
 * stated as such, never as "0.000 ha"; a qualifying record of 0 hectares is a real zero and is kept.
 */
export function baselineCoverageText(summary: BaselineCoverageSummary, type: EcosystemType): string {
  const count = summary.recordCountsByType[type];
  if (count === 0) return NO_QUALIFYING_BASELINE;
  return `${formatArea(summary.totalsByType[type])} ha (${count} record${count === 1 ? "" : "s"})`;
}

/** The definition printed beside the baseline coverage figures, including what was left out (all ecosystem types together). */
export function baselineCoverageDefinition(summary: BaselineCoverageSummary): string {
  const notes = [
    "Sum of baseline records recorded in hectares, one record per MPA and ecosystem; monitoring and unclassified records excluded.",
  ];
  if (summary.ambiguousMpaTypeGroups > 0) {
    notes.push(`${summary.ambiguousMpaTypeGroups} MPA/ecosystem pair${summary.ambiguousMpaTypeGroups === 1 ? " has" : "s have"} more than one baseline record and ${summary.ambiguousMpaTypeGroups === 1 ? "is" : "are"} not counted.`);
  }
  if (summary.excludedNonHectareRecords > 0) {
    notes.push(`${summary.excludedNonHectareRecords} baseline record${summary.excludedNonHectareRecords === 1 ? " is" : "s are"} not in hectares and ${summary.excludedNonHectareRecords === 1 ? "is" : "are"} not counted.`);
  }
  return notes.join(" ");
}

/** A table body, or one row carrying the empty-section message (the remaining cells blank). */
export function rowsOrEmpty(rows: unknown[][], columnCount: number, message: string): unknown[][] {
  return rows.length ? rows : [[message, ...Array.from({ length: Math.max(0, columnCount - 1) }, () => "")]];
}

export const EMPTY_SECTION_MESSAGES = {
  monitoring: "No MPAs match the selected filters.",
  spatial: "No MPAs match the selected filters.",
  assessments: "No reviewed assessments in scope.",
  ecosystems: "No ecosystem records for the MPAs in scope.",
  incidents: "No approved field incidents for the MPAs in scope.",
  ordinances: "No ordinances linked to the MPAs in scope.",
} as const;

/** The reporting-period line: which data the assessment-year filter applies to (it filters MEAT assessments only). */
export function assessmentYearScope(year: string): string {
  return year === "all"
    ? "Assessment year: all years (no date filter is applied to any section)"
    : `Assessment year: ${year} (evaluation date), applied to MEAT assessments only; field incidents, ecosystem records and ordinances are not filtered by date`;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Field incidents (approved records only; see FIELD_INCIDENT_EXCLUDED_FIELDS for what is never exported)
// ---------------------------------------------------------------------------------------------------------------------------

/** Incident fields intentionally left out of every report and export (personal, investigative or internal information). */
export const FIELD_INCIDENT_EXCLUDED_FIELDS = [
  "coordinates (latitude, longitude, raw location text)",
  "reporter identity",
  "suspects",
  "evidence description",
  "incident narrative and immediate action",
  "notes",
  "review feedback and reviewer",
  "automated analysis",
] as const;

/** The Asia/Manila calendar date of an incident's occurrence, or "Not recorded" (the report date is never substituted). */
export function incidentOccurredDate(occurredAt: string | null): string {
  if (!occurredAt) return "Not recorded";
  const instant = new Date(occurredAt);
  return Number.isNaN(instant.getTime()) ? "Not recorded" : manilaTodayIso(instant);
}

type ReportIncident = Pick<FieldIncident, "id" | "mpaName" | "occurredAt" | "violationType" | "status" | "priority" | "locationDescription">;

export const INCIDENT_PDF_HEADERS = ["MPA", "Occurred (date)", "Violation", "Status", "Priority", "Location"];

export function incidentPdfRows(incidents: ReportIncident[]): unknown[][] {
  return incidents.map((incident) => [
    incident.mpaName || "No MPA recorded",
    incidentOccurredDate(incident.occurredAt),
    incident.violationType || "Not recorded",
    incident.status,
    incident.priority || "Not assessed",
    incident.locationDescription || "Not recorded",
  ]);
}

export const INCIDENT_CSV_HEADERS = ["Incident ID", "MPA", "Occurred date (Asia/Manila)", "Occurred at (UTC)", "Violation", "Status", "Priority", "Location description"];

export function incidentCsvRows(incidents: ReportIncident[]): unknown[][] {
  return incidents.map((incident) => [
    incident.id,
    incident.mpaName || "No MPA recorded",
    incidentOccurredDate(incident.occurredAt),
    incident.occurredAt ?? "",
    incident.violationType || "Not recorded",
    incident.status,
    incident.priority || "Not assessed",
    incident.locationDescription || "Not recorded",
  ]);
}

// ---------------------------------------------------------------------------------------------------------------------------
// Ecosystem records
// ---------------------------------------------------------------------------------------------------------------------------

type ReportEcosystemRecord = Pick<EcosystemRecord, "mpaName" | "ecosystemType" | "recordKind" | "areaValue" | "areaUnit" | "observationDate" | "status" | "verificationStatus" | "sourceReference" | "notes">;

/** PDF columns: the area value and its unit in one cell; notes are left to the CSV (free text of any length). */
export const ECOSYSTEM_PDF_HEADERS = ["MPA", "Ecosystem", "Record kind", "Area", "Observation date", "Status", "Verification", "Source"];

/** PDF display only: a recorded hectare unit is shown as "ha", like every other area in the report; other units are shown as recorded. The CSV keeps the stored unit. */
function pdfAreaUnit(unit: string): string {
  return /^\s*(ha|hectares?)\s*$/i.test(unit) ? "ha" : unit;
}

export function ecosystemPdfRows(records: ReportEcosystemRecord[]): unknown[][] {
  return records.map((record) => [
    record.mpaName,
    ECOSYSTEM_LABELS[record.ecosystemType],
    ecosystemRecordKindLabel(record.recordKind),
    record.areaValue === null ? "Not recorded" : `${formatArea(Number(record.areaValue))} ${pdfAreaUnit(record.areaUnit)}`,
    record.observationDate || "Not recorded",
    record.status || "Not recorded",
    ecosystemVerificationLabel(record.verificationStatus),
    record.sourceReference || "Not recorded",
  ]);
}

export const ECOSYSTEM_CSV_HEADERS = ["MPA", "Ecosystem", "Record kind", "Area value", "Area unit", "Observation date", "Status", "Verification", "Source reference", "Notes"];

/** CSV rows keep the recorded area value exactly as stored (full precision, no thousands separators). */
export function ecosystemCsvRows(records: ReportEcosystemRecord[]): unknown[][] {
  return records.map((record) => [
    record.mpaName,
    ECOSYSTEM_LABELS[record.ecosystemType],
    ecosystemRecordKindLabel(record.recordKind),
    record.areaValue === null ? "Not recorded" : record.areaValue,
    record.areaUnit,
    record.observationDate || "Not recorded",
    record.status || "",
    ecosystemVerificationLabel(record.verificationStatus),
    record.sourceReference || "",
    record.notes || "",
  ]);
}
