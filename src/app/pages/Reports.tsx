﻿import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "../components/ds/PageHeader";
import { Stat, StatStrip } from "../components/ds/Stat";
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { PagedRegion, type PagedDirection } from "../components/ds/PagedRegion";
import { ListPagination } from "../components/ListPagination";
import { Skeleton } from "../components/ui/skeleton";
import { Link } from "react-router";
import { BarChart3, Download, FileText, MapPin, Printer, RefreshCw, ShieldAlert, Sprout, Waves } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Button } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { useMpa } from "../contexts/MpaContext";
import { useOrdinances } from "../contexts/OrdinanceContext";
import { useEcosystems } from "../contexts/EcosystemContext";
import { useSpatial, useSpatialDemand } from "../contexts/SpatialContext";
import { listAllFieldIncidents, type FieldIncident } from "../api/incidents";
import { getApiErrorMessage } from "../api/errors.ts";
import { listReviewedMeatResults, MEAT_MANAGEMENT_LEVELS, MEAT_OVERALL_RATINGS, type ReviewedMeatResult } from "../api/meat.ts";
import type { LegalResolution, OrdinanceSummary } from "../api/ordinances.ts";
import { toast } from "sonner";
import { jsPDF } from "jspdf";
import { formatArea } from "../lib/formatArea";
import {
  filterMpasByLifecycle,
  declaredMpaAreaHa,
  type MpaStatusFilter,
} from "../lib/dashboardReportSelectors";
import { calculatedAreaText, reportSpatialFor, type BoundaryLoadState, type ComponentLoadState, type ReportSpatial } from "../lib/reportSpatial";
import { getCalculatedAreaDefinition } from "../lib/reportCopy";
import { useSystemSettings } from "../lib/systemSettings";
import {
  aggregateBaselineHectares,
  ECOSYSTEM_LABELS,
  ecosystemRecordKindLabel,
} from "../lib/ecosystemRecords";
import {
  assessmentYears,
  compareLatestFirst,
  inAssessmentYear,
  latestReviewedByMpa,
  meatDistribution,
  periodLabel,
  presentMeatResult,
  type AssessmentYear,
} from "../lib/meatReporting";
import { ordinanceNumberLabel } from "../lib/ordinanceNumber";

type ReportType = "management" | "effectiveness" | "field" | "ecosystem" | "ordinance" | "comprehensive";
const reportLabels: Record<ReportType, string> = {
  management: "MPA Management Summary", effectiveness: "Management Effectiveness Report", field: "Field Operations Report",
  ecosystem: "Ecosystem Inventory Report", ordinance: "Ordinance Summary", comprehensive: "Comprehensive MPA Report",
};
/** MPAs per monitoring-table page (as the Ordinances repository). Exports, print, figures and charts use every MPA in scope. */
const OUTDATED_PREVIEW_MESSAGE = "The report data has been refreshed. Generate the report again to view the latest information.";
const MONITORING_PAGE_SIZE = 5;

function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const cell = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const csv = [headers, ...rows].map((row) => row.map(cell).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" }));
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

/** "Ordinance No. … — title" without repeating a prefix the stored number already carries (the stored number is unchanged). */
function ordinanceTitleLabel(ordinance: Pick<OrdinanceSummary, "number" | "title">) {
  return `${ordinanceNumberLabel(ordinance.number)} — ${ordinance.title}`;
}

function describeBackendLegalResolution(resolution: LegalResolution, ordinances: OrdinanceSummary[]): string {
  const ordinanceLabel = (id: string) => {
    const ordinance = ordinances.find((item) => item.id === id);
    return ordinance ? ordinanceTitleLabel(ordinance) : "Ordinance details unavailable";
  };
  switch (resolution.state) {
    case "current":
      return resolution.currentOrdinanceId ? ordinanceLabel(resolution.currentOrdinanceId) : "Current ordinance unavailable";
    case "amended":
      return resolution.currentOrdinanceId
        ? `${ordinanceLabel(resolution.currentOrdinanceId)}${resolution.latestAmendmentContext ? `, as amended by ${ordinanceLabel(resolution.latestAmendmentContext.ordinanceId)}` : ""}`
        : "Amended legal state; current ordinance unavailable";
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

const standingLabels: Record<LegalResolution["state"], string> = {
  current: "Current", amended: "Amended", ambiguous: "Ambiguous", repealed: "Repealed", replaced: "Replaced", none: "No current ordinance",
};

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

/** A figure that may still be loading: a placeholder while it loads, then the value fades in (as the old metric card did). */
function ReportFigure({ value }: { value: string | number }) {
  const reveal = useLoadReveal(value === "Loading");
  return value === "Loading" ? <Skeleton className="h-8 w-20" role="status" aria-label="Loading" /> : <span className={reveal}>{value}</span>;
}

type MeatState =
  | { status: "loading"; results: ReviewedMeatResult[] }
  | { status: "ready"; results: ReviewedMeatResult[] }
  | { status: "error"; results: ReviewedMeatResult[]; error: string };

interface MonitoringRow {
  id: string;
  name: string;
  barangay: string;
  type: string;
  status: string;
  currentArea?: number;
  declaredArea?: number;
  componentLabel: string;
  provenance: string;
  spatial: ReportSpatial;
  areaText: string;
  effectiveness: { kind: "calculable" | "notCalculable" | "none" | "loading" | "unavailable"; text: string };
  legal: {
    status: "loading" | "unavailable" | "ready";
    standing: string;
    /** The governing (or first candidate) ordinance, compact. */
    ordinanceLabel: string | null;
    title: string | null;
    basis: string;
    history: string[];
  };
}

export function Reports() {
  const systemSettings = useSystemSettings(true);
  const { allMpas, isLoadingMpas, refreshMpas } = useMpa();
  const { records: ecosystemRecords, loading: ecosystemLoading, error: ecosystemError, refreshEcosystemRecords } = useEcosystems();
  const { mpaLegalData, resolutionLoading, resolutionErrors, refreshMpaLegalData } = useOrdinances();
  // Components and current boundaries come from the shared spatial context (loaded once per login for every MPA, four boundary
  // requests at a time, and reloaded with the MPA list); the MPA list itself carries no spatial data.
  useSpatialDemand();
  const { spatialMpas, componentsByMpaId, componentLoading, componentErrors, currentBoundaries, boundaryLoading, boundaryErrors, refreshComponents } = useSpatial();
  const mpaLegalDataRef = useRef(mpaLegalData);
  mpaLegalDataRef.current = mpaLegalData;
  const [meat, setMeat] = useState<MeatState>({ status: "loading", results: [] });
  const [incidents, setIncidents] = useState<FieldIncident[]>([]);
  const [incidentError, setIncidentError] = useState<string | null>(null);
  const [mpaStatusFilter, setMpaStatusFilter] = useState<MpaStatusFilter>("active");
  const [reportType, setReportType] = useState<ReportType>("comprehensive");
  const [mpaId, setMpaId] = useState("all");
  const [year, setYear] = useState<AssessmentYear>("all");
  // A generated preview belongs to the report data of the moment it was generated. A refresh (or a MEAT retry) produces new report
  // data: the preview is then marked outdated and its PDF withheld until it is generated again (never silently shown as current).
  const [dataVersion, setDataVersion] = useState(0);
  const [generatedVersion, setGeneratedVersion] = useState<number | null>(null);
  const generated = generatedVersion !== null;
  const previewOutdated = generated && generatedVersion !== dataVersion;
  const [reportError, setReportError] = useState<string | null>(null);
  const [detailsMpaId, setDetailsMpaId] = useState<string | null>(null);
  const [monitoringPage, setMonitoringPage] = useState(1);
  const [monitoringDirection, setMonitoringDirection] = useState<PagedDirection>("none");
  const [refreshing, setRefreshing] = useState(false);
  const monitoringRef = useRef<HTMLDivElement>(null);

  // --- data loading: each load cancels the previous one, and a response is applied only if it is still the latest request.
  const meatRequest = useRef<{ sequence: number; controller: AbortController | null }>({ sequence: 0, controller: null });
  const loadMeat = useCallback(async () => {
    meatRequest.current.controller?.abort();
    const controller = new AbortController();
    const sequence = meatRequest.current.sequence + 1;
    meatRequest.current = { sequence, controller };
    setMeat((current) => ({ status: "loading", results: current.results }));
    try {
      const results = await listReviewedMeatResults(controller.signal);
      if (meatRequest.current.sequence === sequence) setMeat({ status: "ready", results });
    } catch (error) {
      if (controller.signal.aborted || meatRequest.current.sequence !== sequence) return;
      setMeat({ status: "error", results: [], error: getApiErrorMessage(error) });
    }
  }, []);
  const incidentRequest = useRef<{ sequence: number; controller: AbortController | null }>({ sequence: 0, controller: null });
  const loadIncidents = useCallback(async () => {
    incidentRequest.current.controller?.abort();
    const controller = new AbortController();
    const sequence = incidentRequest.current.sequence + 1;
    incidentRequest.current = { sequence, controller };
    try {
      const records = await listAllFieldIncidents({ signal: controller.signal });
      if (incidentRequest.current.sequence !== sequence) return;
      setIncidents(records.filter((incident) => incident.reviewStatus === "approved"));
      setIncidentError(null);
    } catch (error) {
      if (controller.signal.aborted || incidentRequest.current.sequence !== sequence) return;
      setIncidentError(getApiErrorMessage(error));
    }
  }, []);
  useEffect(() => {
    void loadMeat();
    void loadIncidents();
    const meatRequests = meatRequest.current;
    const incidentRequests = incidentRequest.current;
    return () => {
      // the latest request of each kind (a newer one replaces the object, so read it at cleanup time)
      (meatRequest.current ?? meatRequests).controller?.abort();
      (incidentRequest.current ?? incidentRequests).controller?.abort();
    };
  }, [loadMeat, loadIncidents]);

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

  // A page-wide refresh: MEAT results, incidents, MPAs, ecosystem records and the legal data of the MPAs in scope. Filters are kept.
  const refreshAll = async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([
        loadMeat(),
        loadIncidents(),
        refreshMpas(),
        refreshEcosystemRecords(),
        (async () => { for (const mpa of filteredMpas) await refreshMpaLegalData(mpa.id).catch(() => undefined); })(),
      ]);
    } finally {
      setRefreshing(false);
      setDataVersion((version) => version + 1);
    }
  };
  const retrySpatial = async () => {
    for (const mpa of spatialFailedMpas) await refreshComponents(mpa.id).catch(() => false);
    setDataVersion((version) => version + 1);
  };
  const retryMeat = async () => {
    await loadMeat();
    setDataVersion((version) => version + 1);
  };

  const meatLoading = meat.status === "loading";
  const meatError = meat.status === "error" ? meat.error : null;
  const years = useMemo(() => {
    const known = assessmentYears(meat.results);
    // a selected year stays selectable (and shows an empty period) if a refresh no longer has assessments for it
    return year !== "all" && !known.includes(year) ? [...known, year].sort().reverse() : known;
  }, [meat.results, year]);
  const includedMpaIds = useMemo(() => new Set(filteredMpas.map((mpa) => mpa.id)), [filteredMpas]);
  /** Every reviewed assessment of the MPAs in scope in the selected evaluation year (several per MPA are kept). */
  const scopedAssessments = useMemo(
    () => inAssessmentYear(meat.results.filter((result) => includedMpaIds.has(result.mpaId)), year).sort((a, b) => a.mpaName.localeCompare(b.mpaName) || compareLatestFirst(a, b)),
    [meat.results, includedMpaIds, year],
  );
  const latestByMpa = useMemo(() => latestReviewedByMpa(scopedAssessments), [scopedAssessments]);
  const distribution = useMemo(() => meatDistribution(latestByMpa.values()), [latestByMpa]);
  const reviewedFigure: string | number = meatLoading ? "Loading" : meatError ? "Unavailable" : scopedAssessments.length;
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
  const spatialById = useMemo(() => new Map(spatialMpas.map((mpa) => [mpa.id, mpa])), [spatialMpas]);
  const spatialByMpa = useMemo(() => {
    const componentState = (mpaId: string): ComponentLoadState => componentErrors[mpaId]
      ? { kind: "unavailable" }
      : componentLoading[mpaId] || !componentsByMpaId[mpaId]
        ? { kind: "loading" }
        : { kind: "loaded", count: componentsByMpaId[mpaId].length };
    const boundaryState = (componentId: string): BoundaryLoadState => boundaryErrors[componentId]
      ? "unavailable"
      : boundaryLoading[componentId] || !(componentId in currentBoundaries)
        ? "loading"
        : currentBoundaries[componentId] ? "loaded" : "none";
    return new Map(filteredMpas.map((mpa) => [mpa.id, reportSpatialFor(spatialById.get(mpa.id) ?? mpa, componentState(mpa.id), boundaryState)]));
  }, [filteredMpas, spatialById, componentsByMpaId, componentLoading, componentErrors, currentBoundaries, boundaryLoading, boundaryErrors]);
  const spatialLoading = filteredMpas.some((mpa) => spatialByMpa.get(mpa.id)?.status === "loading" || spatialByMpa.get(mpa.id)?.areaState === "loading");
  const spatialFailedMpas = filteredMpas.filter((mpa) => {
    const spatial = spatialByMpa.get(mpa.id);
    return spatial?.status === "unavailable" || spatial?.areaState === "unavailable";
  });
  const mpaRows: MonitoringRow[] = filteredMpas.map((mpa) => {
    const latest = latestByMpa.get(mpa.id);
    const spatial = spatialByMpa.get(mpa.id) as ReportSpatial;
    const legal = mpaLegalData[mpa.id];
    const componentLabel = spatial.componentLabel;
    const provenance = spatial.provenance;
    const effectiveness: MonitoringRow["effectiveness"] = meatLoading && !meat.results.length
      ? { kind: "loading", text: "Loading" }
      : meatError
        ? { kind: "unavailable", text: "Unavailable" }
        : latest
          ? presentMeatResult(latest, { establishmentRecorded: Boolean(mpa.dateEstablished) })
          : { kind: "none", text: `No reviewed assessment in ${periodLabel(year)}` };
    const governing = legal
      ? legal.ordinances.find((item) => item.id === (legal.resolution.currentOrdinanceId ?? legal.resolution.candidateOrdinanceIds[0]))
      : undefined;
    return {
      id: mpa.id,
      name: mpa.name,
      barangay: mpa.barangay,
      type: mpa.type,
      status: mpa.status,
      currentArea: spatial.areaHa,
      declaredArea: declaredMpaAreaHa(mpa),
      spatial,
      areaText: calculatedAreaText(spatial, formatArea),
      componentLabel,
      provenance,
      effectiveness,
      legal: legal
        ? {
          status: "ready",
          standing: standingLabels[legal.resolution.state],
          ordinanceLabel: governing ? ordinanceNumberLabel(governing.number) : null,
          title: governing?.title ?? null,
          basis: describeBackendLegalResolution(legal.resolution, legal.ordinances),
          history: legal.ordinances.map((ordinance) =>
            `${ordinanceTitleLabel(ordinance)} (recorded status: ${ordinance.legalStatus}; lifecycle: ${ordinance.lifecycleStatus})`),
        }
        : {
          status: resolutionErrors[mpa.id] ? "unavailable" : "loading",
          standing: resolutionErrors[mpa.id] ? "Unavailable" : "Loading",
          ordinanceLabel: null,
          title: null,
          basis: resolutionErrors[mpa.id] ? "Backend legal data unavailable" : "Backend legal data loading",
          history: [],
        },
    };
  });
  const historyText = (row: MonitoringRow) => row.legal.status !== "ready" ? "Not yet available" : row.legal.history.join("; ") || "No linked ordinance";

  // --- monitoring pagination (screen only): reset on filter changes, clamp when a refreshed result set shrinks.
  const monitoringPageCount = Math.max(1, Math.ceil(mpaRows.length / MONITORING_PAGE_SIZE));
  const shownMonitoringPage = Math.min(monitoringPage, monitoringPageCount);
  useEffect(() => {
    setMonitoringPage(1);
    setMonitoringDirection("none");
  }, [mpaStatusFilter, mpaId, year]);
  useEffect(() => {
    if (!isLoadingMpas && monitoringPage > monitoringPageCount) {
      setMonitoringDirection("none");
      setMonitoringPage(monitoringPageCount);
    }
  }, [isLoadingMpas, monitoringPage, monitoringPageCount]);
  const goToMonitoringPage = (next: number) => {
    const target = Math.min(Math.max(1, next), monitoringPageCount);
    if (target === shownMonitoringPage) return;
    setMonitoringDirection(target > shownMonitoringPage ? "next" : "previous");
    setMonitoringPage(target);
  };
  const onMonitoringPage = (index: number) => Math.floor(index / MONITORING_PAGE_SIZE) + 1 === shownMonitoringPage;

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
  const establishmentKnown = useMemo(() => new Map(allMpas.map((mpa) => [mpa.id, Boolean(mpa.dateEstablished)])), [allMpas]);
  /** One row per reviewed assessment in scope (several per MPA are kept), for the detailed effectiveness report. */
  const assessmentRecordRows = scopedAssessments.map((item) => [
    item.mpaName,
    item.assessmentDate,
    item.evaluatorName,
    item.reviewedAt ? item.reviewedAt.slice(0, 10) : "Not recorded",
    item.result?.managementLevelAchieved ?? "Not calculable",
    item.result?.overallRating ?? "Not calculable",
    item.result?.totalCumulativeScore ?? "Not calculable",
    presentMeatResult(item, { establishmentRecorded: establishmentKnown.get(item.mpaId) }).text,
  ]);
  const assessmentRecordHeaders = ["MPA", "Assessment date", "Evaluator", "Reviewed on", "Management level achieved", "Overall rating", "Total cumulative score", "Result"];
  const distributionRows = (): unknown[][] => [
    ...MEAT_MANAGEMENT_LEVELS.map((level) => ["Management level", level, distribution.levels[level]]),
    ...MEAT_OVERALL_RATINGS.map((rating) => ["Overall rating", rating, distribution.ratings[rating]]),
    ["Result", "Not calculable", distribution.notCalculable],
  ];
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
  /** Reports that present MEAT results never go out while those results are loading or unavailable (no misleading zero counts). */
  const requireMeatData = () => {
    if (!["management", "effectiveness", "comprehensive"].includes(reportType)) return true;
    if (meatLoading) {
      setReportError("Wait for reviewed MEAT assessments to finish loading before generating this report.");
      return false;
    }
    if (meatError) {
      setReportError("Reviewed MEAT assessments are unavailable. Refresh to try again before generating this report.");
      return false;
    }
    return true;
  };
  const requireSpatialData = () => {
    if (spatialLoading) {
      setReportError("Wait for the spatial components and boundaries of the MPAs in scope to finish loading before generating this report.");
      return false;
    }
    return true;
  };
  const requireReportData = () =>
    requireSpatialData()
    && requireMeatData()
    && (!["management", "ordinance", "comprehensive"].includes(reportType) || requireLegalData())
    && (!["ecosystem", "comprehensive"].includes(reportType) || requireEcosystemData());
  const generate = () => {
    setReportError(null);
    if (!requireReportData()) return;
    setGeneratedVersion(dataVersion);
    toast.success(`${reportLabels[reportType]} generated from current records.`);
  };
  const exportCurrent = () => {
    setReportError(null);
    if (!requireReportData()) return;
    if (reportType === "effectiveness") {
      downloadCsv("effectiveness-report.csv", assessmentRecordHeaders, assessmentRecordRows);
    } else if (reportType === "ecosystem") {
      downloadCsv("ecosystem-report.csv", ["MPA", "Ecosystem", "Record kind", "Area value", "Area unit", "Observation date", "Status", "Source reference", "Notes"], ecosystemRows);
    } else if (reportType === "ordinance") {
      downloadCsv("ordinance-report.csv", ["MPA", "Ordinance", "Title", "Recorded legal status", "Administrative lifecycle", "Backend resolver status"], ordinanceReportRows.map(({ mpaName, ordinance, status }) => [mpaName, ordinance.number, ordinance.title, ordinance.legalStatus, ordinance.lifecycleStatus, status]));
    } else {
      downloadCsv("mpa-management-report.csv", ["MPA", "Lifecycle status", "Location / Area Covered", "Type", "Calculated area ha", "Declared area ha", "Boundary components", `Latest reviewed MEAT result (${periodLabel(year)})`, "Resolved legal basis", "Linked legal history", "Spatial provenance"], mpaRows.map((row) => [row.name, row.status, row.barangay, row.type, row.currentArea ?? row.areaText, row.declaredArea ?? "Not recorded", row.componentLabel, row.effectiveness.text, row.legal.basis, historyText(row), row.provenance]));
    }
    toast.success("CSV export created from current filters.");
  };
  const downloadPdf = () => {
    setReportError(null);
    if (!generated) { setReportError("Generate a report before downloading the PDF."); return; }
    if (previewOutdated) { setReportError(OUTDATED_PREVIEW_MESSAGE); return; }
    if (!requireReportData()) return;
    try {
      const doc = new jsPDF({ unit: "pt", format: "a4" });
      const selectedMpa = mpaId === "all" ? `${mpaStatusFilter === "all" ? "All" : mpaStatusFilter === "archived" ? "Archived" : "Active"} MPAs` : filteredMpas[0]?.name || "Selected MPA";
      const period = year === "all" ? "All assessment years (evaluation date)" : `Assessment year ${year} (evaluation date)`;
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
        ["Reviewed assessments", scopedAssessments.length, `Reviewed MEAT assessments, ${periodLabel(year)}`],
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
        doc.setFont("helvetica", "bold"); doc.text("Management effectiveness: latest reviewed assessment per MPA", 42, y); y += 18;
        y = addPdfTable(doc, y, ["Measure", "Value", "MPAs"], distributionRows());
        doc.setFont("helvetica", "bold"); doc.text("Reviewed MEAT assessment records", 42, y); y += 18;
        y = addPdfTable(doc, y, ["MPA", "Date", "Evaluator", "Level", "Rating", "Total score"], scopedAssessments.length
          ? assessmentRecordRows.map((row) => [row[0], row[1], row[2], row[4], row[5], row[6]])
          : [["No reviewed assessments in scope", "", "", "", "", ""]]);
      }
      if (reportType !== "effectiveness" && reportType !== "ecosystem" && reportType !== "ordinance" && reportType !== "field") {
        doc.setFont("helvetica", "bold"); doc.text("MPA monitoring", 42, y); y += 18;
        y = addPdfTable(doc, y, ["MPA", "Status", "Type", "Calculated ha", "Declared ha", "Components", "Latest reviewed MEAT result", "Resolved legal basis"], mpaRows.map((row) => [row.name, row.status, row.type.replace("-", " "), row.areaText, row.declaredArea === undefined ? "Not recorded" : `${formatArea(row.declaredArea)} ha`, row.componentLabel, row.effectiveness.text, row.legal.basis]));
        doc.setFont("helvetica", "bold"); doc.text("Spatial components and provenance", 42, y); y += 18;
        y = addPdfTable(doc, y, ["MPA", "Component (hierarchy)", "Established by", "Current boundary source"], mpaRows.flatMap((row) => row.spatial.components.length
          ? row.spatial.components.map((component) => [row.name, `${component.name} (${component.hierarchy})`, component.established, component.currentBoundary])
          : [[row.name, row.componentLabel, "", ""]]));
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

  const detailsRow = detailsMpaId ? mpaRows.find((row) => row.id === detailsMpaId) ?? null : null;
  const yearSelect = (allLabel: string) => (
    <Select value={year} onValueChange={setYear}>
      <SelectTrigger aria-label="Assessment year (evaluation date)"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{allLabel}</SelectItem>
        {years.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}
      </SelectContent>
    </Select>
  );
  const lifecycleSelect = (
    <Select value={mpaStatusFilter} onValueChange={(value) => { setMpaStatusFilter(value as MpaStatusFilter); setMpaId("all"); }}>
      <SelectTrigger aria-label="MPA lifecycle filter"><SelectValue /></SelectTrigger>
      <SelectContent><SelectItem value="active">Active MPAs</SelectItem><SelectItem value="archived">Archived MPAs</SelectItem><SelectItem value="all">All MPAs</SelectItem></SelectContent>
    </Select>
  );
  const mpaSelect = (
    <Select value={mpaId} onValueChange={setMpaId}>
      <SelectTrigger aria-label="Selected MPA"><SelectValue /></SelectTrigger>
      <SelectContent><SelectItem value="all">All in lifecycle filter</SelectItem>{eligibleMpas.map((mpa) => <SelectItem key={mpa.id} value={mpa.id}>{mpa.name}</SelectItem>)}</SelectContent>
    </Select>
  );

  return <div data-print-report="" className="space-y-6 print:bg-surface">
    {/* The integrated header (as every page with figures): title, actions, and the five figures under a divider. Print keeps the plain, borderless
        heading it had (no glass, no actions); the figures print with it. */}
    <PageHeader
      size="page"
      title="Analytics & Reports"
      description="Explore accumulated MPA management data and generate structured, traceable reports."
      className="print:border-0 print:bg-transparent print:shadow-none"
      actions={<div className="flex flex-wrap gap-2 print:hidden">
        <Button variant="secondary" onClick={() => void refreshAll()} disabled={refreshing}><RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? "animate-spin motion-reduce:animate-none" : ""}`} aria-hidden="true" />Refresh</Button>
        <Button variant="secondary" onClick={exportCurrent}><Download className="mr-2 h-4 w-4" />Export CSV</Button>
        <Button variant="secondary" onClick={() => window.print()}><Printer className="mr-2 h-4 w-4" />Print</Button>
        <Button variant="secondary" onClick={downloadPdf} disabled={!generated || previewOutdated}><Download className="mr-2 h-4 w-4" />Download PDF</Button>
      </div>}
      summary={(
        <StatStrip label="Report figures" className="xl:grid-cols-5" embedded>
          <Stat label="MPAs in scope" value={filteredMpas.length} description={`${mpaStatusFilter} lifecycle filter`} icon={Waves} iconTone="brand" />
          <Stat label="Calculated area" value={<ReportFigure value={spatialLoading ? "Loading" : totalArea === undefined ? "Not available" : `${formatArea(totalArea)} ha`} />} description={`Union of active top-level components; overlaps counted once. Known for ${knownAreas.length} of ${filteredMpas.length} MPAs.`} icon={MapPin} iconTone="success" />
          <Stat label="Reviewed assessments" value={<ReportFigure value={reviewedFigure} />} description={`Reviewed MEAT assessments, ${periodLabel(year)}`} icon={BarChart3} iconTone="info" />
          <Stat label="Open incidents" value={openIncidents.length} description="Open or investigating" icon={ShieldAlert} iconTone="warning" />
          <Stat label="Current legal associations" value={<ReportFigure value={ordinanceMetricValue} />} description="Backend current legal resolutions" icon={FileText} iconTone="info" />
        </StatStrip>
      )}
    />
    {reportError && <div className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger print:hidden" role="alert">{reportError}</div>}
    {incidentError && <div className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert">Backend incident report data unavailable: {incidentError}</div>}
    {meatError && (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert" data-testid="meat-error">
        <span>Reviewed MEAT assessments are unavailable: {meatError}</span>
        <Button size="sm" variant="secondary" className="print:hidden" onClick={() => void retryMeat()}>Retry</Button>
      </div>
    )}
    {spatialLoading && <div className="rounded-md border border-info-line bg-info-bg p-3 text-sm text-info print:hidden" role="status" data-testid="spatial-loading">Loading spatial components and boundaries for MPAs in scope…</div>}
    {spatialFailedMpas.length > 0 && (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert" data-testid="spatial-error">
        <span>Spatial data is unavailable for {spatialFailedMpas.map((mpa) => mpa.name).join(", ")}. Their area, components and provenance are shown as unavailable.</span>
        <Button size="sm" variant="secondary" className="print:hidden" onClick={() => void retrySpatial()}>Retry</Button>
      </div>
    )}
    {ordinanceReadLoading && <div className="rounded-md border border-info-line bg-info-bg p-3 text-sm text-info" role="status">Loading backend ordinance associations and legal resolutions for MPAs in scope…</div>}
    {ordinanceReadErrors.length > 0 && <div className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert"><p className="font-semibold">Backend ordinance data is unavailable for some MPAs.</p><ul className="mt-1 list-inside list-disc">{ordinanceReadErrors.map((mpa) => <li key={mpa.id}>{mpa.name}: {resolutionErrors[mpa.id]}</li>)}</ul></div>}
    <Tabs defaultValue="analytics" className="space-y-5"><TabsList className="print:hidden"><TabsTrigger value="analytics">Analytics</TabsTrigger><TabsTrigger value="builder">Report Builder</TabsTrigger></TabsList>
      <TabsContent value="analytics" className="space-y-5">
        <Card className="print:hidden">
          <CardHeader><CardTitle>Shared filters</CardTitle><CardDescription>These filters drive comparison tables and report generation. The assessment year is the year of each MEAT assessment's evaluation date.</CardDescription></CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-3">
            {lifecycleSelect}
            {mpaSelect}
            {yearSelect("All assessment years")}
            <p className="self-center text-xs text-fg-muted">{filteredMpas.length} MPA record{filteredMpas.length === 1 ? "" : "s"} in scope</p>
          </CardContent>
        </Card>

        <Card data-testid="effectiveness-section">
          <CardHeader>
            <CardTitle>Management effectiveness</CardTitle>
            <CardDescription>Each MPA's latest reviewed MEAT assessment in {periodLabel(year)}, as calculated by the backend (MEAT 2011). Draft, submitted and returned assessments are excluded; no average or trend is calculated.</CardDescription>
          </CardHeader>
          <CardContent>
            {meatLoading && !meat.results.length ? (
              <div className="space-y-2" role="status" aria-label="Loading reviewed MEAT assessments"><Skeleton className="h-5 w-64" /><Skeleton className="h-5 w-48" /></div>
            ) : meatError ? (
              <p className="py-4 text-sm text-fg-muted">Management effectiveness is unavailable until the reviewed MEAT assessments load.</p>
            ) : distribution.total === 0 ? (
              <p className="py-4 text-sm text-fg-muted">No reviewed MEAT assessments for the MPAs in scope in {periodLabel(year)}.</p>
            ) : (
              <div className="space-y-5">
                <p className="text-sm text-fg-secondary"><span className="text-2xl font-semibold text-fg">{distribution.total}</span> MPA{distribution.total === 1 ? "" : "s"} with a reviewed assessment ({scopedAssessments.length} reviewed assessment{scopedAssessments.length === 1 ? "" : "s"} in {periodLabel(year)}).</p>
                <div className="grid gap-5 md:grid-cols-3">
                  <section aria-labelledby="meat-levels-heading">
                    <h3 id="meat-levels-heading" className="text-sm font-semibold text-fg">Management level achieved</h3>
                    <dl className="mt-2 divide-y divide-line rounded-md border border-line">
                      {MEAT_MANAGEMENT_LEVELS.map((level) => <div key={level} className="flex justify-between gap-3 px-3 py-1.5 text-sm"><dt className="text-fg-secondary">{level}</dt><dd className="font-semibold text-fg">{distribution.levels[level]}</dd></div>)}
                    </dl>
                  </section>
                  <section aria-labelledby="meat-ratings-heading">
                    <h3 id="meat-ratings-heading" className="text-sm font-semibold text-fg">Overall rating</h3>
                    <dl className="mt-2 divide-y divide-line rounded-md border border-line">
                      {MEAT_OVERALL_RATINGS.map((rating) => <div key={rating} className="flex justify-between gap-3 px-3 py-1.5 text-sm"><dt className="text-fg-secondary">{rating}</dt><dd className="font-semibold text-fg">{distribution.ratings[rating]}</dd></div>)}
                    </dl>
                  </section>
                  <section aria-labelledby="meat-uncalculable-heading">
                    <h3 id="meat-uncalculable-heading" className="text-sm font-semibold text-fg">Not calculable</h3>
                    <p className="mt-2 text-2xl font-semibold text-fg">{distribution.notCalculable}</p>
                    <p className="text-xs text-fg-muted">Reviewed, but the backend could not calculate a result (for example, the MPA's date established is not recorded). Not counted in any level or rating.</p>
                  </section>
                </div>
                <Link className="inline-flex min-h-9 items-center text-sm font-medium text-link hover:underline pointer-coarse:min-h-11 print:hidden" to="/dashboard/effectiveness">View detailed effectiveness</Link>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>MPA monitoring</CardTitle>
            <CardDescription>Lifecycle status, area, components, the latest reviewed MEAT result in {periodLabel(year)}, and the resolved legal basis. Details shows the complete legal history and spatial provenance.</CardDescription>
          </CardHeader>
          <CardContent>
            {!mpaRows.length ? (
              <p className="py-8 text-center text-sm text-fg-muted">No MPAs match the selected lifecycle filter.</p>
            ) : (
              <div ref={monitoringRef} className="scroll-mt-4">
                <PagedRegion
                  pageKey={`${mpaStatusFilter}|${mpaId}|${year}|${shownMonitoringPage}`}
                  direction={monitoringDirection}
                  onPageShown={() => {
                    const region = monitoringRef.current;
                    if (monitoringDirection !== "none" && region && region.getBoundingClientRect().top < 0) {
                      region.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
                    }
                  }}
                >
                  <div className="overflow-x-auto print:overflow-visible">
                    <table className="w-full min-w-[880px] table-fixed text-sm print:min-w-0" data-testid="monitoring-table">
                      <colgroup>
                        <col className="w-[22%]" /><col className="w-[11%]" /><col className="w-[13%]" /><col className="w-[12%]" /><col className="w-[18%]" /><col className="w-[17%]" /><col className="w-[7rem] print:hidden" />
                      </colgroup>
                      <thead><tr className="border-b text-left text-xs uppercase text-fg-muted">
                        <th scope="col" className="p-3">MPA</th><th scope="col" className="p-3">Type</th><th scope="col" className="p-3">Area</th><th scope="col" className="p-3">Components</th><th scope="col" className="p-3">Effectiveness</th><th scope="col" className="p-3">Legal basis</th><th scope="col" className="p-3 print:hidden"><span className="sr-only">Details</span></th>
                      </tr></thead>
                      <tbody>
                        {mpaRows.map((row, index) => (
                          <tr key={row.id} data-testid="monitoring-row" className={`border-b align-top last:border-0 print:table-row print:break-inside-avoid ${onMonitoringPage(index) ? "" : "hidden"}`}>
                            <td className="p-3">
                              <p className="font-medium text-fg [overflow-wrap:anywhere]">{row.name}</p>
                              <p className="text-xs text-fg-muted [overflow-wrap:anywhere]"><span className="capitalize">{row.status}</span>{row.barangay ? ` · ${row.barangay}` : ""}</p>
                            </td>
                            <td className="p-3 capitalize">{row.type.replace("-", " ")}</td>
                            <td className="p-3 text-xs">
                              <p><span className="text-fg-muted">Calculated </span>{row.areaText}</p>
                              <p><span className="text-fg-muted">Declared </span>{row.declaredArea === undefined ? "Not recorded" : `${formatArea(row.declaredArea)} ha`}</p>
                            </td>
                            <td className="p-3 text-xs">
                              {row.componentLabel}
                              {row.provenance && <p className="mt-1 hidden text-fg-muted print:block">{row.provenance}</p>}
                            </td>
                            <td className="p-3 text-xs" data-testid="effectiveness-cell">
                              {row.effectiveness.kind === "calculable" && latestByMpa.get(row.id)?.result ? (
                                <>
                                  <p className="font-semibold text-fg">{latestByMpa.get(row.id)!.result!.managementLevelAchieved}</p>
                                  <p>{latestByMpa.get(row.id)!.result!.overallRating} · total score {latestByMpa.get(row.id)!.result!.totalCumulativeScore}</p>
                                  <p className="text-fg-muted">Assessed {latestByMpa.get(row.id)!.assessmentDate}</p>
                                </>
                              ) : (
                                <p className={row.effectiveness.kind === "unavailable" ? "text-danger" : "text-fg-secondary"}>{row.effectiveness.text}</p>
                              )}
                            </td>
                            <td className="p-3 text-xs" data-testid="legal-cell">
                              <p className="font-semibold text-fg">{row.legal.standing}</p>
                              {row.legal.ordinanceLabel && <p className="[overflow-wrap:anywhere] print:hidden">{row.legal.ordinanceLabel}</p>}
                              {row.legal.title && <p className="line-clamp-2 text-fg-muted print:hidden" title={row.legal.title}>{row.legal.title}</p>}
                              <div className="hidden print:block">
                                <p>{row.legal.basis}</p>
                                <p className="mt-1 text-fg-muted">Legal history: {historyText(row)}</p>
                              </div>
                            </td>
                            <td className="p-3 text-right print:hidden">
                              <Button type="button" size="sm" variant="secondary" aria-label={`Details: ${row.name}`} onClick={() => setDetailsMpaId(row.id)}>Details</Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </PagedRegion>
                <div className="print:hidden">
                  <ListPagination
                    count={mpaRows.length}
                    page={shownMonitoringPage}
                    pageSize={MONITORING_PAGE_SIZE}
                    hasPrevious={shownMonitoringPage > 1}
                    hasNext={shownMonitoringPage < monitoringPageCount}
                    onPageChange={goToMonitoringPage}
                  />
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="grid gap-5 md:grid-cols-3"><Card><CardHeader><CardTitle className="flex items-center gap-2"><ShieldAlert className="h-4 w-4 text-warning" />Field operations</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{scopedIncidents.length}</p><p className="text-sm text-fg-muted">Historical incidents for MPAs in scope</p><div className="mt-4 flex flex-wrap gap-2">{["Open", "Investigating", "Resolved"].map((status) => <Badge key={status} variant="secondary">{status}: {scopedIncidents.filter((incident) => incident.status === status).length}</Badge>)}</div><Link className="mt-4 inline-flex min-h-9 items-center text-sm font-medium text-link hover:underline pointer-coarse:min-h-11" to="/dashboard/field-incidents">View field incidents</Link></CardContent></Card><Card><CardHeader><CardTitle className="flex items-center gap-2"><Sprout className="h-4 w-4 text-success" />Recorded ecosystems</CardTitle><CardDescription>Backend baseline coverage values, not spatial layers.</CardDescription></CardHeader><CardContent><div className="space-y-2 text-sm">{[["Mangrove", ecosystemTotals.totalsByType.mangrove], ["Seagrass", ecosystemTotals.totalsByType.seagrass], ["Coral reef", ecosystemTotals.totalsByType["coral-reef"]]].map(([label, value]) => <div key={String(label)} className="flex justify-between"><span>{label}</span><b>{ecosystemLoading ? "Loading" : ecosystemError ? "Unavailable" : `${formatArea(Number(value))} ha`}</b></div>)}</div><p className="mt-4 text-xs text-fg-muted">Only unique baseline records explicitly measured in hectares are included. Monitoring records are excluded.</p><Link className="mt-2 inline-flex min-h-9 items-center text-sm font-medium text-link hover:underline pointer-coarse:min-h-11" to="/dashboard/ecosystem">View ecosystem inventory</Link></CardContent></Card><Card><CardHeader><CardTitle className="flex items-center gap-2"><FileText className="h-4 w-4 text-info" />Ordinances</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{ordinanceReadLoading ? "Loading" : ordinanceReadErrors.length ? "Unavailable" : scopedOrdinances.length}</p><p className="text-sm text-fg-muted">Linked backend legal history records</p><p className="mt-4 text-xs text-fg-muted">{ordinanceMetricValue} current legal associations; legal status and administrative retirement are reported separately.</p><Link className="mt-4 inline-flex min-h-9 items-center text-sm font-medium text-link hover:underline pointer-coarse:min-h-11" to="/dashboard/ordinances">View ordinances</Link></CardContent></Card></div>
      </TabsContent>
      <TabsContent value="builder" className="space-y-5">
        <Card className="print:hidden">
          <CardHeader><CardTitle>Report Builder</CardTitle><CardDescription>Generate a preview from the same filtered data.</CardDescription></CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-5">
            <Select value={reportType} onValueChange={(value) => { setReportType(value as ReportType); setGeneratedVersion(null); }}><SelectTrigger aria-label="Report type"><SelectValue /></SelectTrigger><SelectContent>{Object.entries(reportLabels).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent></Select>
            {lifecycleSelect}
            {mpaSelect}
            {yearSelect("All assessment years")}
            <Button onClick={generate}>Generate report</Button>
          </CardContent>
        </Card>
        {generated && <Card id="report-preview"><CardHeader><CardTitle>{reportLabels[reportType]}</CardTitle><CardDescription>{mpaId === "all" ? `${mpaStatusFilter === "all" ? "All" : mpaStatusFilter === "archived" ? "Archived" : "Active"} MPAs` : filteredMpas[0]?.name} • {periodLabel(year)} • Generated from persisted records</CardDescription></CardHeader><CardContent className="space-y-5 text-sm">
          {previewOutdated ? (
            <div className="space-y-3" data-testid="preview-outdated">
              <p className="rounded-md border border-warning-line bg-warning-bg p-3 text-warning" role="status">{OUTDATED_PREVIEW_MESSAGE}</p>
              <Button className="print:hidden" onClick={generate}>Generate report</Button>
            </div>
          ) : (<>
          <div className="grid gap-3 sm:grid-cols-3"><div><span className="text-fg-muted">MPAs in scope</span><p className="font-semibold">{filteredMpas.length}</p></div><div><span className="text-fg-muted">Calculated area</span><p className="font-semibold">{spatialLoading ? "Loading" : totalArea === undefined ? "Not available" : `${formatArea(totalArea)} ha`}</p></div><div><span className="text-fg-muted">Reviewed assessments</span><p className="font-semibold">{reviewedFigure}</p></div></div>
          {reportType === "effectiveness" ? (
            <div className="space-y-3" data-testid="effectiveness-report-preview">
              <p className="text-fg-secondary">Every reviewed MEAT assessment of the MPAs in scope in {periodLabel(year)} ({scopedAssessments.length}), including earlier assessments of the same MPA. Results are the backend's MEAT 2011 calculation.</p>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-xs">
                  <thead><tr className="border-b text-left uppercase text-fg-muted"><th scope="col" className="p-2">MPA</th><th scope="col" className="p-2">Assessment date</th><th scope="col" className="p-2">Evaluator</th><th scope="col" className="p-2">Result</th></tr></thead>
                  <tbody>{scopedAssessments.length ? scopedAssessments.map((item) => <tr key={item.id} className="border-b last:border-0"><td className="p-2">{item.mpaName}</td><td className="p-2">{item.assessmentDate}</td><td className="p-2">{item.evaluatorName}</td><td className="p-2">{presentMeatResult(item, { establishmentRecorded: establishmentKnown.get(item.mpaId) }).text}</td></tr>) : <tr><td className="p-2 text-fg-muted" colSpan={4}>No reviewed assessments in scope.</td></tr>}</tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="rounded-md border border-warning-line bg-warning-bg p-3 text-warning">Calculated GIS area is distinct from declared/legal area. Current top-level component areas are summed; overlaps are not geometrically unioned. Imported boundaries marked for spatial verification are not presented as legally verified.</div>
          )}
          <h3 className="font-semibold">Included sections</h3><ul className="list-disc space-y-1 pl-5">{reportType === "comprehensive" ? ["MPA overview", "Current spatial summary", "Resolved ordinance/legal basis and linked history", "Recorded ecosystem summary", "Reviewed management effectiveness (latest per MPA and every reviewed assessment)", "Field operations"].map((section) => <li key={section}>{section}</li>) : reportType === "effectiveness" ? ["Latest reviewed assessment per MPA: management level and rating counts", "Every reviewed assessment record in scope"].map((section) => <li key={section}>{section}</li>) : <li>{reportLabels[reportType]}</li>}</ul>
          <div className="flex gap-2 print:hidden"><Button variant="secondary" onClick={exportCurrent}><Download className="mr-2 h-4 w-4" />Export report CSV</Button><Button variant="secondary" onClick={() => window.print()}><Printer className="mr-2 h-4 w-4" />Print</Button></div>
          </>)}
        </CardContent></Card>}
      </TabsContent>
    </Tabs>
    <Dialog open={Boolean(detailsRow)} onOpenChange={(open) => { if (!open) setDetailsMpaId(null); }}>
      <DialogContent className="max-h-[90dvh] sm:max-w-2xl">
        {detailsRow && (
          <>
            <DialogHeader>
              <DialogTitle>{detailsRow.name}</DialogTitle>
              <DialogDescription>Complete legal information, spatial provenance and the latest reviewed MEAT result in {periodLabel(year)}.</DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-5 text-sm" tabIndex={0} aria-label={`Details: ${detailsRow.name}`}>
              <section aria-labelledby="details-legal-basis">
                <h3 id="details-legal-basis" className="font-semibold text-fg">Resolved legal basis</h3>
                <p className="mt-1 text-xs text-fg-muted">Standing: {detailsRow.legal.standing}</p>
                <p className="mt-1 text-fg-secondary">{detailsRow.legal.basis}</p>
              </section>
              <section aria-labelledby="details-legal-history">
                <h3 id="details-legal-history" className="font-semibold text-fg">Legal history</h3>
                <p className="mt-1 text-xs text-fg-muted">Every ordinance linked to this MPA, with its recorded status; the resolved legal basis above is derived from the legal relationships.</p>
                {detailsRow.legal.history.length ? (
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-fg-secondary">{detailsRow.legal.history.map((entry) => <li key={entry}>{entry}</li>)}</ul>
                ) : <p className="mt-2 text-fg-secondary">{historyText(detailsRow)}</p>}
              </section>
              <section aria-labelledby="details-spatial">
                <h3 id="details-spatial" className="font-semibold text-fg">Spatial structure and provenance</h3>
                <p className="mt-1 text-xs text-fg-muted">The recorded sources of the spatial components; separate from the resolved legal basis above.</p>
                <p className="mt-1 text-fg-secondary">Components: {detailsRow.componentLabel}</p>
                <p className="mt-1 text-fg-secondary">Calculated area: {detailsRow.areaText} · Declared area: {detailsRow.declaredArea === undefined ? "Not recorded" : `${formatArea(detailsRow.declaredArea)} ha`}</p>
                {detailsRow.spatial.status === "loading" && <p className="mt-2 text-fg-secondary">The spatial components are still loading.</p>}
                {detailsRow.spatial.status === "unavailable" && <p className="mt-2 text-danger">The spatial components could not be loaded. Use Retry in the spatial data notice, or Refresh.</p>}
                {detailsRow.spatial.components.length > 0 && (
                  <ul className="mt-2 space-y-2" aria-label="Spatial components">
                    {detailsRow.spatial.components.map((component, index) => (
                      <li key={`${component.name}-${index}`} className="rounded-md border border-line p-2">
                        <p className="font-medium text-fg">{component.name} <span className="font-normal text-fg-muted">({component.hierarchy})</span></p>
                        <p className="text-xs text-fg-secondary">Established by: {component.established}</p>
                        <p className="text-xs text-fg-secondary">Current boundary source: {component.currentBoundary}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section aria-labelledby="details-effectiveness">
                <h3 id="details-effectiveness" className="font-semibold text-fg">Management effectiveness</h3>
                <p className="mt-1 text-fg-secondary">{detailsRow.effectiveness.text}</p>
              </section>
            </DialogBody>
          </>
        )}
      </DialogContent>
    </Dialog>
  </div>;
}
