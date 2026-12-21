import { ReportPdf, type ColumnSpec, type Orientation, type PdfToolkit, type TableCell } from "./pdfLayout.ts";
import { formatReportDate, manilaGeneratedAt, preparePdfText } from "./pdfText.ts";
import type { ReportType } from "./reportIntegrity.ts";

// Loaded with this module (on first PDF use), so the PDF-only citation rules add nothing to the page bundle.
export { pdfComponentSources, pdfRegisterDetails, pdfRegisterNote, pdfReportReferences } from "./reportPdfSources.ts";

/**
 * What each Analytics & Reports PDF contains and in which order (REPORT-03B). The model holds finished values only: Reports.tsx
 * builds it from the same REPORT-02 helpers as the screen and the CSV exports (documentFigure, calculatedAreaTotalText,
 * legalRecordEffect, the incident and ecosystem row functions, ...), so this module changes presentation, never figures.
 * Dates stored as YYYY-MM-DD are shown as "01 Feb 2026" (lib/pdfText formatReportDate); CSV exports keep the stored form.
 */

export interface OverviewMetric { label: string; value: string; scope: string }

export interface MonitoringPdfRow {
  name: string;
  /** Barangay, then lifecycle status and type. */
  details: string[];
  calculatedArea: string;
  declaredArea: string;
  components: string;
  latestAssessment: string;
  /** Concise ordinance reference with its standing (complete legal information is in the legal section). */
  ordinance: string;
}

/** Ordinances cited by number where the legal section of the same PDF identifies them, otherwise in full (lib/reportPdfSources). */
export interface ComponentPdfRow { mpa: string; component: string; established: string; boundarySource: string }

export interface AssessmentPdfRow {
  mpa: string;
  assessed: string;
  reviewed: string;
  evaluator: string;
  /** Level and rating, or the reason a result is not calculable. */
  result: string;
  score: string;
}

export interface LegalPdfRecord {
  mpa: string;
  number: string;
  title: string;
  legalStatus: string;
  lifecycle: string;
  effect: string;
  /** Issuing body, enactment date and report reference, only for an entry its number and title do not identify (REPORT-05B). */
  details?: { label: string; value: string }[];
}

export interface ReportPdfModel {
  reportType: ReportType;
  title: string;
  systemName: string;
  generatedAt: Date;
  /** Reporting scope and filters, one entry per line (wrapped when long). */
  scopeLines: string[];
  overview: OverviewMetric[];
  /** The calculated-area explanation (definition, partial or unavailable note), shown once under the overview. */
  areaNote?: { title: string; body: string };
  baseline?: { rows: { ecosystem: string; coverage: string }[]; note: string };
  monitoring?: {
    subtitle: string; rows: MonitoringPdfRow[]; components: ComponentPdfRow[]; emptyMessage: string; componentsEmptyMessage: string;
    /** Where the cited ordinances are given in full (REPORT-05B); absent when the table cites none. */
    componentsNote?: string;
  };
  effectiveness?: {
    subtitle: string;
    summaryTitle: string;
    summaryBody: string;
    levels: [string, number][];
    ratings: [string, number][];
    distributionNote: string;
    register: AssessmentPdfRow[];
    emptyMessage: string;
  };
  incidents?: { rows: unknown[][]; emptyMessage: string; note?: string };
  ecosystems?: { rows: unknown[][]; emptyMessage: string; note?: string };
  legal?: { heading: string; subtitle: string; records: LegalPdfRecord[]; emptyMessage: string; note: string };
}

const text = (value: unknown) => value === null || value === undefined ? "" : String(value);

/** "Ordinance No. 2004-10 / Current": an unresolved, repealed or absent legal basis is stated as such, never as a bare number. */
export function conciseLegalReference(legal: {
  status: "loading" | "unavailable" | "ready";
  state?: "current" | "amended" | "ambiguous" | "repealed" | "replaced" | "none";
  ordinanceLabel: string | null;
  candidateCount?: number;
  basis: string;
}): string {
  if (legal.status !== "ready") return legal.basis;
  switch (legal.state) {
    case "current": return legal.ordinanceLabel ? `${legal.ordinanceLabel}\nCurrent` : legal.basis;
    case "amended": return legal.ordinanceLabel ? `${legal.ordinanceLabel}\nCurrent, as amended` : legal.basis;
    case "ambiguous": return `Ambiguous: ${legal.candidateCount ?? 0} candidate ordinance${legal.candidateCount === 1 ? "" : "s"}; not determined`;
    default: return legal.basis;
  }
}

const capitalize = (value: string) => value ? value.charAt(0).toUpperCase() + value.slice(1) : value;

function monitoringTable(pdf: ReportPdf, monitoring: NonNullable<ReportPdfModel["monitoring"]>) {
  const columns: ColumnSpec[] = [
    { header: "MPA, barangay and status", weight: 2.3, emphasis: true },
    { header: "Calculated GIS area", weight: 1.05, align: "right", nowrap: true },
    { header: "Declared legal area", weight: 1.05, align: "right", nowrap: true },
    { header: "Active components", weight: 1.2 },
    { header: "Latest reviewed assessment", weight: 2.1 },
    { header: "Ordinance", weight: 1.5 },
  ];
  pdf.table({
    columns,
    emptyMessage: monitoring.emptyMessage,
    rows: monitoring.rows.map((row): TableCell[] => [
      { primary: row.name, secondary: row.details.filter(Boolean) },
      row.calculatedArea, row.declaredArea, row.components, row.latestAssessment, row.ordinance,
    ]),
  });
  pdf.heading("Spatial components and sources");
  pdf.table({
    columns: [
      { header: "MPA", weight: 1.6, emphasis: true },
      { header: "Component and hierarchy", weight: 2.2 },
      { header: "Establishing ordinance", weight: 1.6 },
      { header: "Current boundary source ordinance", weight: 1.6 },
    ],
    emptyMessage: monitoring.componentsEmptyMessage,
    rows: monitoring.components.map((row) => [row.mpa, row.component, row.established, row.boundarySource]),
    fontSize: 9,
  });
  if (monitoring.componentsNote) pdf.paragraph(monitoring.componentsNote, { color: [68, 93, 107] });
}

function effectivenessSection(pdf: ReportPdf, effectiveness: NonNullable<ReportPdfModel["effectiveness"]>) {
  // the distribution note is part of the summary (a note under the two tables could be pushed to a page of its own)
  pdf.callout(effectiveness.summaryTitle, `${effectiveness.summaryBody}\n${effectiveness.distributionNote}`);
  pdf.heading("Latest reviewed result per MPA", 200);
  pdf.tablesSideBySide([
    { columns: [{ header: "Management level", weight: 3, emphasis: true }, { header: "MPAs", weight: 1, align: "right" }], rows: effectiveness.levels.map(([label, count]) => [label, count]), emptyMessage: "" },
    { columns: [{ header: "Overall rating", weight: 3, emphasis: true }, { header: "MPAs", weight: 1, align: "right" }], rows: effectiveness.ratings.map(([label, count]) => [label, count]), emptyMessage: "" },
  ]);
  pdf.heading("Reviewed assessment register");
  pdf.table({
    columns: [
      { header: "MPA", weight: 1.9, emphasis: true },
      { header: "Assessed", weight: 1, nowrap: true },
      { header: "Reviewed", weight: 1, nowrap: true },
      { header: "Evaluator", weight: 1.4 },
      { header: "Level and rating", weight: 1.8 },
      { header: "Score", weight: 0.75, align: "right" },
    ],
    emptyMessage: effectiveness.emptyMessage,
    rows: effectiveness.register.map((row) => [row.mpa, formatReportDate(row.assessed), formatReportDate(row.reviewed), row.evaluator, row.result, row.score]),
  });
}

function incidentsTable(pdf: ReportPdf, incidents: NonNullable<ReportPdfModel["incidents"]>) {
  pdf.table({
    columns: [
      { header: "MPA", weight: 1.7, emphasis: true },
      { header: "Occurred", weight: 0.95, nowrap: true },
      { header: "Violation", weight: 1.35 },
      { header: "Status", weight: 1 },
      { header: "Priority", weight: 0.9 },
      { header: "Location", weight: 2.6 },
    ],
    emptyMessage: incidents.emptyMessage,
    rows: incidents.rows.map((row) => [text(row[0]), formatReportDate(row[1]), text(row[2]), text(row[3]), text(row[4]), text(row[5])]),
  });
  if (incidents.note) pdf.paragraph(incidents.note, { color: [68, 93, 107] });
}

function ecosystemsTable(pdf: ReportPdf, ecosystems: NonNullable<ReportPdfModel["ecosystems"]>) {
  pdf.table({
    columns: [
      { header: "MPA", weight: 1.6, emphasis: true },
      { header: "Ecosystem", weight: 0.95 },
      { header: "Record type", weight: 1.2 },
      { header: "Measurement", weight: 1.05 },
      { header: "Observed", weight: 0.95, nowrap: true },
      { header: "Condition", weight: 0.95 },
      { header: "Verification", weight: 0.95 },
      { header: "Source", weight: 1.55 },
    ],
    emptyMessage: ecosystems.emptyMessage,
    rows: ecosystems.rows.map((row) => [text(row[0]), text(row[1]), text(row[2]), text(row[3]), formatReportDate(row[4]), text(row[5]), text(row[6]), text(row[7])]),
    fontSize: 9,
  });
  if (ecosystems.note) pdf.paragraph(ecosystems.note, { color: [68, 93, 107] });
}

function baselineTable(pdf: ReportPdf, baseline: NonNullable<ReportPdfModel["baseline"]>) {
  // keep the heading with its note, the table header and the first row; no more, so the section is not pushed to a new page needlessly
  pdf.heading("Baseline ecosystem coverage", pdf.paragraphHeight(baseline.note) + 6 + ReportPdf.TABLE_START_HEIGHT + 4);
  pdf.paragraph(baseline.note, { color: [68, 93, 107] });
  pdf.table({
    columns: [{ header: "Ecosystem", weight: 1, emphasis: true }, { header: "Baseline coverage (qualifying records)", weight: 2 }],
    emptyMessage: "",
    rows: baseline.rows.map((row) => [row.ecosystem, row.coverage]),
  });
}

function legalRegister(pdf: ReportPdf, legal: NonNullable<ReportPdfModel["legal"]>) {
  const blocks = legal.records.map((record) => ({
    kicker: record.number,
    aside: record.mpa,
    title: record.title,
    facts: [
      ...(record.details ?? []),
      { label: "Recorded legal status", value: capitalize(record.legalStatus) },
      { label: "Administrative lifecycle", value: capitalize(record.lifecycle) },
    ],
    effect: { label: "Current Legal Effect", value: record.effect },
  }));
  // REPORT-05C: the explanation opens the register, kept on one page with the section heading and the first record's start,
  // instead of following the last record (where it could take a page of its own)
  pdf.callout("Reading the register", legal.note, blocks.length ? pdf.recordBlockStart(blocks[0]) : 0);
  if (!blocks.length) pdf.table({ columns: [{ header: "Ordinance", weight: 1 }], rows: [], emptyMessage: legal.emptyMessage });
  for (const block of blocks) pdf.recordBlock(block);
  if (blocks.length) pdf.rule();
}

function overview(pdf: ReportPdf, model: ReportPdfModel) {
  pdf.heading(model.reportType === "comprehensive" ? "Management overview" : "Summary");
  pdf.table({
    columns: [{ header: "Measure", weight: 1.6, emphasis: true }, { header: "Value", weight: 1.5, align: "right", nowrap: true }, { header: "Scope", weight: 2.3 }],
    emptyMessage: "",
    rows: model.overview.map((metric) => [metric.label, metric.value, metric.scope]),
  });
  if (model.areaNote) pdf.callout(model.areaNote.title, model.areaNote.body);
}

const CHAPTERS = {
  monitoring: "MPA monitoring",
  effectiveness: "Management effectiveness",
  field: "Field operations and ecosystem records",
  ordinances: "Ordinance register",
};

/** The orientation of a report's first page: landscape when its main content is a wide table. */
function firstOrientation(type: ReportType): Orientation {
  return type === "management" || type === "field" || type === "ecosystem" ? "landscape" : "portrait";
}

/**
 * Renders a report. The Comprehensive report's contents list goes after the overview (as the approved reference) when it fits on
 * the first page; otherwise the document is rendered again with the list directly under the title, so it never sits alone on a
 * page of its own.
 */
export function renderReportPdf(model: ReportPdfModel, toolkit: PdfToolkit) {
  const first = renderOnce(model, toolkit, false);
  if (first.contentsPage === undefined || first.contentsPage === 1) return first.doc;
  return renderOnce(model, toolkit, true).doc;
}

/** Whether any text of the model has characters the report font cannot draw (so the first page can say so). */
export function modelHasSubstitutions(value: unknown): boolean {
  if (typeof value === "string") return preparePdfText(value).substitutions > 0;
  if (Array.isArray(value)) return value.some(modelHasSubstitutions);
  if (value && typeof value === "object" && !(value instanceof Date)) return Object.values(value).some(modelHasSubstitutions);
  return false;
}

export const SUBSTITUTION_NOTICE = "Some characters in these records cannot be drawn by the report font; each is shown as its Unicode code, for example [U+1F600]. The stored records are unchanged.";

function renderOnce(model: ReportPdfModel, toolkit: PdfToolkit, contentsAtTop: boolean) {
  const generated = manilaGeneratedAt(model.generatedAt);
  const pdf = new ReportPdf(toolkit, {
    identity: "PUERTO PRINCESA",
    systemName: model.systemName,
    reportTitle: model.title,
    footerNote: `${model.title} · Generated ${generated} (Asia/Manila) from persisted records`,
  }, firstOrientation(model.reportType));
  pdf.doc.setProperties({ title: `${model.systemName} - ${model.title}`, subject: model.title, author: model.systemName, creator: model.systemName });
  pdf.pageTitle(model.title, [
    ...(pdf.systemNameShortened ? [`System: ${model.systemName}`] : []), // the header could not show the full configured name
    ...model.scopeLines,
    `Generated ${generated}, Philippine time (Asia/Manila, UTC+8), from persisted records`,
    ...(modelHasSubstitutions(model) ? [SUBSTITUTION_NOTICE] : []),
  ]);
  const contents = [CHAPTERS.monitoring, CHAPTERS.effectiveness, CHAPTERS.field, CHAPTERS.ordinances];
  if (model.reportType === "comprehensive" && contentsAtTop) pdf.reserveContents(contents);
  overview(pdf, model);

  switch (model.reportType) {
    case "comprehensive": {
      // the baseline coverage table is with the ecosystem records (chapter 3), so the overview and the contents share page 1
      if (!contentsAtTop) pdf.reserveContents(contents);
      if (model.monitoring) {
        pdf.chapter(CHAPTERS.monitoring, [model.monitoring.subtitle], "landscape");
        monitoringTable(pdf, model.monitoring);
      }
      if (model.effectiveness) {
        pdf.chapter(CHAPTERS.effectiveness, [model.effectiveness.subtitle], "portrait");
        effectivenessSection(pdf, model.effectiveness);
      }
      if (model.incidents || model.ecosystems || model.baseline) {
        pdf.chapter(CHAPTERS.field, ["Approved field incidents and ecosystem records of the MPAs in scope / Not filtered by assessment year"], "landscape");
        if (model.incidents) { pdf.heading("Field incidents"); incidentsTable(pdf, model.incidents); }
        if (model.baseline) baselineTable(pdf, model.baseline);
        if (model.ecosystems) { pdf.heading("Ecosystem records"); ecosystemsTable(pdf, model.ecosystems); }
      }
      if (model.legal) {
        pdf.chapter(CHAPTERS.ordinances, [model.legal.subtitle], "portrait");
        legalRegister(pdf, model.legal);
      }
      break;
    }
    case "management":
      if (model.monitoring) { pdf.heading(CHAPTERS.monitoring); monitoringTable(pdf, model.monitoring); }
      if (model.legal) { pdf.newPage("portrait"); pdf.heading(model.legal.heading); legalRegister(pdf, model.legal); }
      break;
    case "effectiveness":
      if (model.effectiveness) { pdf.heading(CHAPTERS.effectiveness); effectivenessSection(pdf, model.effectiveness); }
      break;
    case "field":
      if (model.incidents) { pdf.heading("Field incidents"); incidentsTable(pdf, model.incidents); }
      break;
    case "ecosystem":
      if (model.baseline) baselineTable(pdf, model.baseline);
      if (model.ecosystems) { pdf.heading("Ecosystem records"); ecosystemsTable(pdf, model.ecosystems); }
      break;
    case "ordinance":
      if (model.legal) { pdf.heading(model.legal.heading); legalRegister(pdf, model.legal); }
      break;
  }
  const contentsPage = pdf.contentsPage;
  return { doc: pdf.finish(), contentsPage };
}
