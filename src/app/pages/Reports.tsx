import { useEffect, useMemo, useRef, useState } from "react";
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { Skeleton } from "../components/ui/skeleton";
import { Link } from "react-router";
import { BarChart3, Download, FileText, MapPin, Printer, ShieldAlert, Sprout, Waves } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Button } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { useMpa } from "../contexts/MpaContext";
import { useOrdinances } from "../contexts/OrdinanceContext";
import { useEcosystems } from "../contexts/EcosystemContext";
import { listAllFieldIncidents, type FieldIncident } from "../api/incidents";
import { getApiErrorMessage } from "../api/errors.ts";
import type { LegalResolution, OrdinanceSummary } from "../api/ordinances.ts";
import type { EffectivenessAssessment } from "../lib/effectivenessStorage";
import { toast } from "sonner";
import { jsPDF } from "jspdf";
import { formatArea } from "../lib/formatArea";
import {
  filterMpasByLifecycle,
  declaredMpaAreaHa,
  mpaLegalHistoryRows,
  summarizeMpaSpatialStructure,
  type MpaStatusFilter,
} from "../lib/dashboardReportSelectors";
import { getCalculatedAreaDefinition } from "../lib/reportCopy";
import { useSystemSettings } from "../lib/systemSettings";
import {
  aggregateBaselineHectares,
  ECOSYSTEM_LABELS,
  ecosystemRecordKindLabel,
} from "../lib/ecosystemRecords";

type ReportType = "management" | "effectiveness" | "field" | "ecosystem" | "ordinance" | "comprehensive";
const reportLabels: Record<ReportType, string> = {
  management: "MPA Management Summary", effectiveness: "Management Effectiveness Report", field: "Field Operations Report",
  ecosystem: "Ecosystem Inventory Report", ordinance: "Ordinance Summary", comprehensive: "Comprehensive MPA Report",
};

function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const cell = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const csv = [headers, ...rows].map((row) => row.map(cell).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a"); link.href = url; link.download = filename; link.click(); URL.revokeObjectURL(url);
}

function safeFilename(value: string) {
  return value.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "").slice(0, 72);
}

function addPdfTable(doc: jsPDF, startY: number, headers: string[], rows: unknown[][]) {
  const left = 42;
  const width = 528;
  const columnWidth = width / headers.length;
  let y = startY;
  const drawRow = (values: unknown[], bold = false) => {
    const wrapped = values.map((value) => doc.splitTextToSize(String(value ?? ""), columnWidth - 8));
    const height = Math.max(...wrapped.map((lines) => lines.length), 1) * 12 + 8;
    if (y + height > 760) { doc.addPage(); y = 42; }
    doc.setFillColor(bold ? 226 : 255, bold ? 232 : 255, bold ? 240 : 255);
    doc.rect(left, y, width, height, "FD");
    doc.setFont("helvetica", bold ? "bold" : "normal");
    wrapped.forEach((lines, index) => doc.text(lines, left + index * columnWidth + 4, y + 14));
    y += height;
  };
  drawRow(headers, true);
  rows.forEach((row) => drawRow(row));
  return y + 14;
}
function latestReviewed(assessments: EffectivenessAssessment[], mpaId: string) {
  return assessments.filter((assessment) => assessment.mpaId === mpaId).sort((a, b) => `${b.year}-${b.periodNumber ?? 0}`.localeCompare(`${a.year}-${a.periodNumber ?? 0}`))[0];
}
function describeBackendLegalResolution(resolution: LegalResolution, ordinances: OrdinanceSummary[]): string {
  const ordinanceLabel = (id: string) => {
    const ordinance = ordinances.find((item) => item.id === id);
    return ordinance ? `Ordinance No. ${ordinance.number} — ${ordinance.title}` : `Ordinance details unavailable (${id})`;
  };
  switch (resolution.state) {
    case "current":
      return resolution.currentOrdinanceId ? ordinanceLabel(resolution.currentOrdinanceId) : "Current ordinance ID unavailable";
    case "amended":
      return resolution.currentOrdinanceId
        ? `${ordinanceLabel(resolution.currentOrdinanceId)}${resolution.latestAmendmentContext ? `, as amended by ${ordinanceLabel(resolution.latestAmendmentContext.ordinanceId)}` : ""}`
        : "Amended legal state; current ordinance ID unavailable";
    case "ambiguous":
      return `Ambiguous: ${resolution.candidateOrdinanceIds.map(ordinanceLabel).join("; ")}`;
    case "repealed":
      return "Repealed; no successor identified";
    case "replaced":
      return "Replaced; no current successor identified";
    case "none":
      return "No active ordinance recorded";
  }
}

function backendLegalRecordStatus(
  ordinance: OrdinanceSummary,
  resolution: LegalResolution,
): string {
  if (ordinance.lifecycleStatus === "retired") return "Retired — administrative";
  if (resolution.state === "ambiguous" && resolution.candidateOrdinanceIds.includes(ordinance.id)) {
    return "Ambiguous current candidate";
  }
  if (resolution.currentOrdinanceId === ordinance.id) {
    return resolution.state === "amended" ? "Current governing ordinance; amendment context" : "Current governing ordinance";
  }
  // Only the RECORDED status is known here; it is not derived from relationships (see the Ordinances page for the legal effect).
  if (ordinance.legalStatus === "repealed") return "Recorded as repealed";
  if (ordinance.legalStatus === "replaced") return "Recorded as replaced";
  return "Associated historical/legal record";
}

function Metric({ label, value, detail, icon: Icon, tone }: { label: string; value: string | number; detail: string; icon: typeof Waves; tone: string }) {
  const reveal = useLoadReveal(value === "Loading");
  return <Card className="border-line"><CardContent className="flex items-start justify-between p-4"><div><p className="text-xs font-medium uppercase tracking-wide text-fg-muted">{label}</p>{value === "Loading" ? <Skeleton className="mt-2 h-9 w-20" role="status" aria-label="Loading" /> : <p className={`mt-2 text-3xl font-semibold text-fg ${reveal}`}>{value}</p>}<p className="mt-1 text-xs text-fg-muted">{detail}</p></div><div className={`rounded-md p-2 ${tone}`}><Icon className="h-5 w-5" /></div></CardContent></Card>;
}

export function Reports() {
  const systemSettings = useSystemSettings(true);
  const { allMpas } = useMpa();
  const { records: ecosystemRecords, loading: ecosystemLoading, error: ecosystemError } = useEcosystems();
  const { ordinances, mpaLegalData, resolutionLoading, resolutionErrors, refreshMpaLegalData } = useOrdinances();
  const mpaLegalDataRef = useRef(mpaLegalData);
  mpaLegalDataRef.current = mpaLegalData;
  const assessments: EffectivenessAssessment[] = [];
  const [incidents, setIncidents] = useState<FieldIncident[]>([]);
  const [incidentError, setIncidentError] = useState<string | null>(null);
  const [mpaStatusFilter, setMpaStatusFilter] = useState<MpaStatusFilter>("active");
  const [reportType, setReportType] = useState<ReportType>("comprehensive");
  const [mpaId, setMpaId] = useState("all");
  const [year, setYear] = useState("all");
  const [generated, setGenerated] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    listAllFieldIncidents({ signal: controller.signal })
      .then((records) => {
        if (!controller.signal.aborted) {
          setIncidents(records.filter((incident) => incident.reviewStatus === "approved"));
          setIncidentError(null);
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setIncidentError(getApiErrorMessage(error));
      });
    return () => {
      controller.abort();
    };
  }, []);

  const eligibleMpas = useMemo(() => filterMpasByLifecycle(allMpas, mpaStatusFilter), [allMpas, mpaStatusFilter]);
  const filteredMpas = useMemo(() => mpaId === "all" ? eligibleMpas : eligibleMpas.filter((mpa) => mpa.id === mpaId), [eligibleMpas, mpaId]);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      for (const mpa of filteredMpas) {
        if (controller.signal.aborted || mpaLegalDataRef.current[mpa.id]) continue;
        try {
          await refreshMpaLegalData(mpa.id, controller.signal);
        } catch {
          if (controller.signal.aborted) return;
        }
      }
    })();
    return () => controller.abort();
  }, [filteredMpas, refreshMpaLegalData]);
  const years = useMemo(() => [...new Set(assessments.map((assessment) => String(assessment.year)))].sort().reverse(), [assessments]);
  const includedMpaIds = useMemo(() => new Set(filteredMpas.map((mpa) => mpa.id)), [filteredMpas]);
  const filteredAssessments = useMemo(() => assessments.filter((assessment) => includedMpaIds.has(assessment.mpaId) && (mpaId === "all" || assessment.mpaId === mpaId) && (year === "all" || String(assessment.year) === year)), [assessments, includedMpaIds, mpaId, year]);
  const scopedIncidents = useMemo(() => incidents.filter((incident) => incident.mpaId ? includedMpaIds.has(incident.mpaId) && (mpaId === "all" || incident.mpaId === mpaId) : mpaId === "all"), [incidents, includedMpaIds, mpaId]);
  const scopedOrdinances = useMemo(() => filteredMpas.flatMap((mpa) => {
    const legalData = mpaLegalData[mpa.id];
    return legalData
      ? legalData.ordinances.map((ordinance) => ({
        mpaId: mpa.id,
        mpaName: mpa.name,
        ordinance,
        resolution: legalData.resolution,
      }))
      : [];
  }), [filteredMpas, mpaLegalData]);
  const ordinanceReadLoading = filteredMpas.some((mpa) =>
    resolutionLoading[mpa.id] || (!mpaLegalData[mpa.id] && !resolutionErrors[mpa.id]));
  const ordinanceReadErrors = filteredMpas.filter((mpa) => resolutionErrors[mpa.id]);
  const currentLegalAssociationCount = scopedOrdinances.filter(({ ordinance, resolution }) =>
    ordinance.lifecycleStatus === "active"
    && (ordinance.legalStatus === "active" || ordinance.legalStatus === "amended")
    && resolution.currentOrdinanceId === ordinance.id).length;
  const ordinanceMetricValue = ordinanceReadLoading
    ? "Loading"
    : ordinanceReadErrors.length > 0
      ? "Unavailable"
      : currentLegalAssociationCount;
  const openIncidents = scopedIncidents.filter((incident) => incident.status === "Open" || incident.status === "Investigating");
  const average = filteredAssessments.length ? filteredAssessments.reduce((sum, assessment) => sum + assessment.overall, 0) / filteredAssessments.length : null;
  const mpaRows = filteredMpas.map((mpa) => {
    const assessment = latestReviewed(filteredAssessments, mpa.id);
    const spatial = summarizeMpaSpatialStructure(mpa);
    const legal = mpaLegalData[mpa.id];
    const currentArea = spatial.currentAreaHa;
    const declaredArea = declaredMpaAreaHa(mpa);
    const componentLabel = `${spatial.activeComponents} active (${spatial.topLevelComponents} top-level, ${spatial.nestedComponents} nested)`;
    const provenance = [
      spatial.establishingSources.length ? `Establishing source IDs: ${spatial.establishingSources.join(", ")}` : "",
      spatial.revisionSources.length ? `Current revision source IDs: ${spatial.revisionSources.join(", ")}` : "",
    ].filter(Boolean).join("; ");
    return {
      id: mpa.id,
      name: mpa.name,
      barangay: mpa.barangay,
      type: mpa.type,
      status: mpa.status,
      currentArea,
      declaredArea,
      componentLabel,
      provenance,
      assessment: assessment?.overall ?? "No reviewed assessment",
      legalBasis: legal
        ? describeBackendLegalResolution(legal.resolution, legal.ordinances)
        : resolutionErrors[mpa.id] ? "Backend legal data unavailable" : "Backend legal data loading",
      linkedHistory: legal?.ordinances.map((ordinance) =>
        `Ordinance No. ${ordinance.number} — ${ordinance.title} (recorded status: ${ordinance.legalStatus}; lifecycle: ${ordinance.lifecycleStatus})`,
      ).join("; ") || (legal ? "No linked ordinance" : "Not yet available"),
    };
  });
  const ecosystemRows = ecosystemRecords.filter((record) => includedMpaIds.has(record.mpaId)).map((record) => [
    record.mpaName,
    ECOSYSTEM_LABELS[record.ecosystemType],
    ecosystemRecordKindLabel(record.recordKind),
    record.areaValue === null ? "Not recorded" : formatArea(Number(record.areaValue)),
    record.areaUnit,
    record.observationDate || "Not recorded",
    record.status || "",
    record.sourceReference || "",
    record.notes || "",
  ]);
  const knownAreas = mpaRows.map((row) => row.currentArea).filter((value): value is number => value !== undefined);
  const totalArea = knownAreas.length ? knownAreas.reduce((sum, value) => sum + value, 0) : undefined;
  const ecosystemTotals = aggregateBaselineHectares(ecosystemRecords, includedMpaIds);
  const ordinanceReportRows = scopedOrdinances.map((item) => ({
    ...item,
    status: backendLegalRecordStatus(item.ordinance, item.resolution),
  }));
  const requireLegalData = () => {
    if (ordinanceReadLoading) {
      setReportError("Wait for backend ordinance data to finish loading before generating this report.");
      return false;
    }
    if (ordinanceReadErrors.length > 0) {
      setReportError("Backend ordinance data is unavailable for one or more MPAs in scope.");
      return false;
    }
    return true;
  };
  const requireEcosystemData = () => {
    if (ecosystemLoading) {
      setReportError("Wait for backend ecosystem records to finish loading before generating this report.");
      return false;
    }
    if (ecosystemError) {
      setReportError("Backend ecosystem records are unavailable.");
      return false;
    }
    return true;
  };
  const requireEffectivenessReport = () => {
    if (reportType !== "effectiveness") return true;
    setReportError("The legacy periodic effectiveness report has no backend equivalent. Use the MEAT assessment workspace.");
    return false;
  };
  const generate = () => {
    setReportError(null);
    if (!requireEffectivenessReport()) return;
    if (["management", "ordinance", "comprehensive"].includes(reportType) && !requireLegalData()) return;
    if (["ecosystem", "comprehensive"].includes(reportType) && !requireEcosystemData()) return;
    setGenerated(true);
    toast.success(`${reportLabels[reportType]} generated from current records.`);
  };
  const exportCurrent = () => {
    if (!requireEffectivenessReport()) return;
    if (["management", "ordinance", "comprehensive"].includes(reportType) && !requireLegalData()) return;
    if (["ecosystem", "comprehensive"].includes(reportType) && !requireEcosystemData()) return;
    if (reportType === "effectiveness") {
      downloadCsv("effectiveness-report.csv", ["MPA", "Year", "Period", "Frequency", "Management", "Enforcement", "Community", "Ecological", "Overall", "Status"], filteredAssessments.map((a) => [a.mpaName, a.year, a.reportingPeriod, a.reportingFrequency, a.scores.management, a.scores.enforcement, a.scores.community, a.scores.ecological, a.overall, a.status]));
    } else if (reportType === "ecosystem") {
      downloadCsv("ecosystem-report.csv", ["MPA", "Ecosystem", "Record kind", "Area value", "Area unit", "Observation date", "Status", "Source reference", "Notes"], ecosystemRows);
    } else if (reportType === "ordinance") {
      downloadCsv("ordinance-report.csv", ["MPA", "Ordinance", "Title", "Recorded legal status", "Administrative lifecycle", "Backend resolver status"], ordinanceReportRows.map(({ mpaName, ordinance, status }) => [mpaName, ordinance.number, ordinance.title, ordinance.legalStatus, ordinance.lifecycleStatus, status]));
    } else {
      downloadCsv("mpa-management-report.csv", ["MPA", "Lifecycle status", "Location / Area Covered", "Type", "Calculated area ha", "Declared area ha", "Boundary components", "Latest reviewed effectiveness", "Resolved legal basis", "Linked legal history", "Spatial provenance"], mpaRows.map((row) => [row.name, row.status, row.barangay, row.type, row.currentArea ?? "Not available", row.declaredArea ?? "Not recorded", row.componentLabel, row.assessment, row.legalBasis, row.linkedHistory, row.provenance]));
    }
    toast.success("CSV export created from current filters.");
  };
  const downloadPdf = () => {
    setReportError(null);
    if (!generated) { setReportError("Generate a report before downloading the PDF."); return; }
    if (!requireEffectivenessReport()) return;
    if (["management", "ordinance", "comprehensive"].includes(reportType) && !requireLegalData()) return;
    if (["ecosystem", "comprehensive"].includes(reportType) && !requireEcosystemData()) return;
    try {
      const doc = new jsPDF({ unit: "pt", format: "a4" });
      const selectedMpa = mpaId === "all" ? `${mpaStatusFilter === "all" ? "All" : mpaStatusFilter === "archived" ? "Archived" : "Active"} MPAs` : filteredMpas[0]?.name || "Selected MPA";
      const period = year === "all" ? "All assessment years" : year;
      const title = reportLabels[reportType];
      doc.setProperties({ title: `${systemSettings.systemInformation.name} Management Report - ${title}`, author: systemSettings.systemInformation.name, subject: title });
      doc.setFont("helvetica", "bold"); doc.setFontSize(18); doc.text(title, 42, 52);
      doc.setFont("helvetica", "normal"); doc.setFontSize(10); doc.setTextColor(75, 85, 99);
      doc.text(`${selectedMpa} • Generated from persisted records`, 42, 72);
      doc.text(`Reporting period: ${period}    Generated: ${new Date().toLocaleDateString()}`, 42, 88);
      doc.setTextColor(15, 23, 42); doc.setFontSize(11);
      let y = 122;
      doc.setFont("helvetica", "bold"); doc.text("Summary metrics", 42, y); y += 18;
      const summaryMetrics: unknown[][] = [
        ["MPAs in scope", filteredMpas.length, `${mpaStatusFilter} lifecycle filter`],
        ["Calculated area", totalArea === undefined ? "Not available" : `${formatArea(totalArea)} ha`, getCalculatedAreaDefinition(knownAreas.length, filteredMpas.length)],
        ["Reviewed assessments", filteredAssessments.length, "Official analytics only"],
        ["Open incidents", openIncidents.length, "Open or investigating"],
      ];
      if (["management", "ordinance", "comprehensive"].includes(reportType)) {
        summaryMetrics.push([
          "Current legal associations",
          currentLegalAssociationCount,
          "Backend current legal resolutions",
        ]);
      }
      if (reportType === "ecosystem" || reportType === "comprehensive") {
        summaryMetrics.push(
          ["Baseline mangrove coverage", `${formatArea(ecosystemTotals.totalsByType.mangrove)} ha`, "Backend baseline records with a unique MPA/ecosystem entry; monitoring excluded"],
          ["Baseline seagrass coverage", `${formatArea(ecosystemTotals.totalsByType.seagrass)} ha`, "Backend baseline records with a unique MPA/ecosystem entry; monitoring excluded"],
          ["Baseline coral reef coverage", `${formatArea(ecosystemTotals.totalsByType["coral-reef"])} ha`, "Backend baseline records with a unique MPA/ecosystem entry; monitoring excluded"],
        );
      }
      y = addPdfTable(doc, y, ["Metric", "Value", "Definition"], summaryMetrics);
      if (reportType === "effectiveness" || reportType === "comprehensive") {
        doc.setFont("helvetica", "bold"); doc.text("Management effectiveness", 42, y); y += 18;
        y = addPdfTable(doc, y, ["MPA", "Year", "Period", "Overall", "Status"], filteredAssessments.map((a) => [a.mpaName, a.year, a.reportingPeriod, `${a.overall.toFixed(1)}%`, a.status]));
      }
      if (reportType !== "effectiveness" && reportType !== "ecosystem" && reportType !== "ordinance") {
        doc.setFont("helvetica", "bold"); doc.text("MPA monitoring", 42, y); y += 18;
        y = addPdfTable(doc, y, ["MPA", "Status", "Type", "Calculated ha", "Declared ha", "Components", "Effectiveness", "Resolved legal basis"], mpaRows.map((row) => [row.name, row.status, row.type.replace("-", " "), row.currentArea === undefined ? "Not available" : `${formatArea(row.currentArea)} ha`, row.declaredArea === undefined ? "Not recorded" : `${formatArea(row.declaredArea)} ha`, row.componentLabel, typeof row.assessment === "number" ? `${row.assessment.toFixed(1)}%` : row.assessment, row.legalBasis]));
      }
      if (reportType === "ecosystem" || reportType === "comprehensive") {
        doc.setFont("helvetica", "bold"); doc.text("Ecosystem records (baseline, monitoring, and legacy unknown)", 42, y); y += 18;
        y = addPdfTable(doc, y, ["MPA", "Ecosystem", "Record kind", "Area", "Unit", "Observation date"], ecosystemRows.map((row) => row.slice(0, 6)));
      }
      if (reportType === "field" || reportType === "comprehensive") {
        doc.setFont("helvetica", "bold"); doc.text("Field operations", 42, y); y += 18;
        y = addPdfTable(doc, y, ["ID", "Violation", "Status", "Priority", "Location"], scopedIncidents.map((incident) => [incident.id, incident.violationType || "Not recorded", incident.status, incident.priority || "Not assessed", incident.locationDescription || "Not recorded"]));
      }
      if (reportType === "ordinance" || reportType === "comprehensive") {
        doc.setFont("helvetica", "bold"); doc.text("Ordinance summary", 42, y); y += 18;
        y = addPdfTable(doc, y, ["MPA", "Ordinance", "Title", "Recorded legal status", "Administrative lifecycle", "Backend resolver"], ordinanceReportRows.map(({ mpaName, ordinance, status }) => [mpaName, ordinance.number || "Unnumbered", ordinance.title, ordinance.legalStatus, ordinance.lifecycleStatus, status]));
      }
      const pageCount = doc.getNumberOfPages();
      for (let page = 1; page <= pageCount; page += 1) { doc.setPage(page); doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(100, 116, 139); doc.text(`${systemSettings.systemInformation.name} • Page ${page} of ${pageCount}`, 42, 810); }
      const filename = `PPC_MPA_${safeFilename(title)}_${safeFilename(year === "all" ? new Date().getFullYear().toString() : year)}.pdf`;
      doc.save(filename);
      toast.success("PDF report generated successfully.");
    } catch (error) { console.error("Unable to generate PDF report", error); setReportError("Unable to generate the PDF report."); }
  };

  return <div className="space-y-6 print:bg-surface">
    <header className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm md:flex-row md:items-start md:justify-between print:border-0 print:p-0 print:shadow-none"><div><p className="text-xs font-semibold uppercase tracking-[0.18em] text-link">Admin workspace</p><h1 className="mt-2 text-3xl font-semibold tracking-tight text-fg">Analytics &amp; Reports</h1><p className="mt-2 max-w-2xl text-sm text-fg-secondary">Explore accumulated MPA management data and generate structured, traceable reports.</p></div><div className="flex flex-wrap gap-2 print:hidden"><Button variant="secondary" onClick={exportCurrent}><Download className="mr-2 h-4 w-4" />Export CSV</Button><Button variant="secondary" onClick={() => window.print()}><Printer className="mr-2 h-4 w-4" />Print</Button><Button variant="secondary" onClick={downloadPdf} disabled={!generated}><Download className="mr-2 h-4 w-4" />Download PDF</Button></div></header>
    {reportError && <div className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger print:hidden" role="alert">{reportError}</div>}
    {incidentError && <div className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert">Backend incident report data unavailable: {incidentError}</div>}
    {reportType === "effectiveness" && <div className="rounded-md border border-warning-line bg-warning-bg p-3 text-sm text-warning" role="status">The prototype periodic effectiveness report is unavailable. Use the backend MEAT assessment workspace for supported assessments.</div>}
    {ordinanceReadLoading && <div className="rounded-md border border-info-line bg-info-bg p-3 text-sm text-info" role="status">Loading backend ordinance associations and legal resolutions for MPAs in scope…</div>}
    {ordinanceReadErrors.length > 0 && <div className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert"><p className="font-semibold">Backend ordinance data is unavailable for some MPAs.</p><ul className="mt-1 list-inside list-disc">{ordinanceReadErrors.map((mpa) => <li key={mpa.id}>{mpa.name}: {resolutionErrors[mpa.id]}</li>)}</ul></div>}
    <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5"><Metric label="MPAs in scope" value={filteredMpas.length} detail={`${mpaStatusFilter} lifecycle filter`} icon={Waves} tone="bg-selected text-link" /><Metric label="Calculated area" value={totalArea === undefined ? "Not available" : `${formatArea(totalArea)} ha`} detail={`Union of active top-level components; overlaps counted once. Known for ${knownAreas.length} of ${filteredMpas.length} MPAs.`} icon={MapPin} tone="bg-success-bg text-success" /><Metric label="Reviewed assessments" value={filteredAssessments.length} detail="Official analytics only" icon={BarChart3} tone="bg-info-bg text-info" /><Metric label="Open incidents" value={openIncidents.length} detail="Open or investigating" icon={ShieldAlert} tone="bg-warning-bg text-warning" /><Metric label="Current legal associations" value={ordinanceMetricValue} detail="Backend current legal resolutions" icon={FileText} tone="bg-info-bg text-info" /></section>
    <Tabs defaultValue="analytics" className="space-y-5"><TabsList className="print:hidden"><TabsTrigger value="analytics">Analytics</TabsTrigger><TabsTrigger value="builder">Report Builder</TabsTrigger></TabsList>
      <TabsContent value="analytics" className="space-y-5"><Card className="print:hidden"><CardHeader><CardTitle>Shared filters</CardTitle><CardDescription>These filters drive comparison tables and report generation.</CardDescription></CardHeader><CardContent className="grid gap-3 md:grid-cols-3"><Select value={mpaStatusFilter} onValueChange={(value) => { setMpaStatusFilter(value as MpaStatusFilter); setMpaId("all"); }}><SelectTrigger aria-label="MPA lifecycle filter"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="active">Active MPAs</SelectItem><SelectItem value="archived">Archived MPAs</SelectItem><SelectItem value="all">All MPAs</SelectItem></SelectContent></Select><Select value={mpaId} onValueChange={setMpaId}><SelectTrigger aria-label="Selected MPA"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All in lifecycle filter</SelectItem>{eligibleMpas.map((mpa) => <SelectItem key={mpa.id} value={mpa.id}>{mpa.name}</SelectItem>)}</SelectContent></Select><Select value={year} onValueChange={setYear}><SelectTrigger aria-label="Filter by year"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All assessment years</SelectItem>{years.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select><p className="self-center text-xs text-fg-muted">{filteredMpas.length} MPA record{filteredMpas.length === 1 ? "" : "s"} in scope</p></CardContent></Card>
      <div className="grid gap-5 xl:grid-cols-[1.35fr_1fr]"><Card><CardHeader><CardTitle>MPA monitoring</CardTitle><CardDescription>Lifecycle status, calculated and declared area, reviewed effectiveness, components, and legal basis.</CardDescription></CardHeader><CardContent><div className="overflow-x-auto"><table className="w-full min-w-[1050px] text-sm"><thead><tr className="border-b text-left text-xs uppercase text-fg-muted"><th className="p-3">MPA</th><th className="p-3">Status</th>      <th className="p-3">Location / Area Covered</th><th className="p-3">Type</th><th className="p-3">Calculated area</th><th className="p-3">Declared area</th><th className="p-3">Components</th><th className="p-3">Effectiveness</th><th className="p-3">Resolved legal basis</th><th className="p-3">Legal history</th></tr></thead><tbody>{mpaRows.map((row) => <tr key={row.id} className="border-b align-top last:border-0"><td className="p-3 font-medium">{row.name}</td><td className="p-3 capitalize">{row.status}</td><td className="p-3">{row.barangay}</td><td className="p-3 capitalize">{row.type.replace("-", " ")}</td><td className="p-3">{row.currentArea === undefined ? "Not available" : `${formatArea(row.currentArea)} ha`}</td><td className="p-3">{row.declaredArea === undefined ? "Not recorded" : `${formatArea(row.declaredArea)} ha`}</td><td className="p-3">{row.componentLabel}{row.provenance && <p className="mt-1 max-w-xs whitespace-normal text-xs text-fg-muted">{row.provenance}</p>}</td><td className="p-3">{typeof row.assessment === "number" ? `${row.assessment.toFixed(1)}%` : row.assessment}</td><td className="p-3 max-w-xs whitespace-normal">{row.legalBasis}</td><td className="p-3 max-w-xs whitespace-normal">{row.linkedHistory}</td></tr>)}</tbody></table></div>{!mpaRows.length && <p className="py-8 text-center text-sm text-fg-muted">No MPAs match the selected lifecycle filter.</p>}</CardContent></Card><Card><CardHeader><CardTitle>Management effectiveness</CardTitle><CardDescription>Reviewed assessments only. No synthetic trend is shown.</CardDescription></CardHeader><CardContent>{average === null ? <p className="py-8 text-sm text-fg-muted">No reviewed assessments are available for this period.</p> : <div><p className="text-4xl font-semibold text-fg">{average.toFixed(1)}%</p><p className="mt-1 text-sm text-fg-muted">Average across {filteredAssessments.length} reviewed assessments</p><div className="mt-6 space-y-3">{(["management", "enforcement", "community", "ecological"] as const).map((key) => { const value = filteredAssessments.reduce((sum, assessment) => sum + assessment.scores[key], 0) / filteredAssessments.length; return <div key={key}><div className="flex justify-between text-sm"><span className="capitalize">{key}</span><b>{value.toFixed(1)}%</b></div><div className="mt-1 h-2 rounded bg-surface-raised"><div className="h-2 rounded bg-brand" style={{ width: `${Math.min(100, value)}%` }} /></div></div>; })}</div><Link className="mt-6 inline-block text-sm font-medium text-link hover:underline" to="/dashboard/effectiveness">View detailed effectiveness</Link></div>}</CardContent></Card></div>
      <div className="grid gap-5 md:grid-cols-3"><Card><CardHeader><CardTitle className="flex items-center gap-2"><ShieldAlert className="h-4 w-4 text-warning" />Field operations</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{scopedIncidents.length}</p><p className="text-sm text-fg-muted">Historical incidents for MPAs in scope</p><div className="mt-4 flex flex-wrap gap-2">{["Open", "Investigating", "Resolved"].map((status) => <Badge key={status} variant="secondary">{status}: {scopedIncidents.filter((incident) => incident.status === status).length}</Badge>)}</div><Link className="mt-4 inline-flex min-h-9 items-center text-sm font-medium text-link hover:underline pointer-coarse:min-h-11" to="/dashboard/field-incidents">View field incidents</Link></CardContent></Card><Card><CardHeader><CardTitle className="flex items-center gap-2"><Sprout className="h-4 w-4 text-success" />Recorded ecosystems</CardTitle><CardDescription>Backend baseline coverage values, not spatial layers.</CardDescription></CardHeader><CardContent><div className="space-y-2 text-sm">{[["Mangrove", ecosystemTotals.totalsByType.mangrove], ["Seagrass", ecosystemTotals.totalsByType.seagrass], ["Coral reef", ecosystemTotals.totalsByType["coral-reef"]]].map(([label, value]) => <div key={String(label)} className="flex justify-between"><span>{label}</span><b>{ecosystemLoading ? "Loading" : ecosystemError ? "Unavailable" : `${formatArea(Number(value))} ha`}</b></div>)}</div><p className="mt-4 text-xs text-fg-muted">Only unique baseline records explicitly measured in hectares are included. Monitoring records are excluded.</p><Link className="mt-2 inline-flex min-h-9 items-center text-sm font-medium text-link hover:underline pointer-coarse:min-h-11" to="/dashboard/ecosystem">View ecosystem inventory</Link></CardContent></Card><Card><CardHeader><CardTitle className="flex items-center gap-2"><FileText className="h-4 w-4 text-info" />Ordinances</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{ordinanceReadLoading ? "Loading" : ordinanceReadErrors.length ? "Unavailable" : scopedOrdinances.length}</p><p className="text-sm text-fg-muted">Linked backend legal history records</p><p className="mt-4 text-xs text-fg-muted">{ordinanceMetricValue} current legal associations; legal status and administrative retirement are reported separately.</p><Link className="mt-4 inline-flex min-h-9 items-center text-sm font-medium text-link hover:underline pointer-coarse:min-h-11" to="/dashboard/ordinances">View ordinances</Link></CardContent></Card></div>
      </TabsContent>
      <TabsContent value="builder" className="space-y-5"><Card className="print:hidden"><CardHeader><CardTitle>Report Builder</CardTitle><CardDescription>Generate a preview from the same filtered data.</CardDescription></CardHeader><CardContent className="grid gap-3 md:grid-cols-5"><Select value={reportType} onValueChange={(value) => setReportType(value as ReportType)}><SelectTrigger aria-label="Report type"><SelectValue /></SelectTrigger><SelectContent>{Object.entries(reportLabels).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent></Select><Select value={mpaStatusFilter} onValueChange={(value) => { setMpaStatusFilter(value as MpaStatusFilter); setMpaId("all"); }}><SelectTrigger aria-label="MPA lifecycle filter"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="active">Active MPAs</SelectItem><SelectItem value="archived">Archived MPAs</SelectItem><SelectItem value="all">All MPAs</SelectItem></SelectContent></Select><Select value={mpaId} onValueChange={setMpaId}><SelectTrigger aria-label="Selected MPA"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All in lifecycle filter</SelectItem>{eligibleMpas.map((mpa) => <SelectItem key={mpa.id} value={mpa.id}>{mpa.name}</SelectItem>)}</SelectContent></Select><Select value={year} onValueChange={setYear}><SelectTrigger aria-label="Filter by year"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All years</SelectItem>{years.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select><Button onClick={generate}>Generate report</Button></CardContent></Card>{generated && <Card id="report-preview"><CardHeader><CardTitle>{reportLabels[reportType]}</CardTitle><CardDescription>{mpaId === "all" ? `${mpaStatusFilter === "all" ? "All" : mpaStatusFilter === "archived" ? "Archived" : "Active"} MPAs` : filteredMpas[0]?.name} • Generated from persisted records</CardDescription></CardHeader><CardContent className="space-y-5 text-sm"><div className="grid gap-3 sm:grid-cols-3"><div><span className="text-fg-muted">MPAs in scope</span><p className="font-semibold">{filteredMpas.length}</p></div><div><span className="text-fg-muted">Calculated area</span><p className="font-semibold">{totalArea === undefined ? "Not available" : `${formatArea(totalArea)} ha`}</p></div><div><span className="text-fg-muted">Reviewed assessments</span><p className="font-semibold">{filteredAssessments.length}</p></div></div><div className="rounded-md border border-warning-line bg-warning-bg p-3 text-warning">Calculated GIS area is distinct from declared/legal area. Current top-level component areas are summed; overlaps are not geometrically unioned. Imported boundaries marked for spatial verification are not presented as legally verified.</div><h3 className="font-semibold">Included sections</h3><ul className="list-disc space-y-1 pl-5">{reportType === "comprehensive" ? ["MPA overview", "Current spatial summary", "Resolved ordinance/legal basis and linked history", "Recorded ecosystem summary", "Reviewed management effectiveness", "Field operations"].map((section) => <li key={section}>{section}</li>) : <li>{reportLabels[reportType]}</li>}</ul><div className="flex gap-2 print:hidden"><Button variant="secondary" onClick={exportCurrent}><Download className="mr-2 h-4 w-4" />Export report CSV</Button><Button variant="secondary" onClick={() => window.print()}><Printer className="mr-2 h-4 w-4" />Print</Button></div></CardContent></Card>}</TabsContent>
    </Tabs>
  </div>;
}
