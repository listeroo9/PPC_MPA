﻿import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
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
import { formatArea } from "../lib/formatArea";
import { manilaGeneratedAt } from "../lib/pdfText";
import { PRINT_MONITORING_NOTE, printComponentLines, printDetailFlows, printLegalSummary, type PrintLegalSummary } from "../lib/printMonitoring";
import { closeQuietly, openPendingPdfTab, PdfTabRegistry, PRINT_MESSAGES, showPdfInTab } from "../lib/reportPrint";
import {
  filterMpasByLifecycle,
  declaredMpaAreaHa,
  type MpaStatusFilter,
} from "../lib/dashboardReportSelectors";
import {
  calculatedAreaText,
  calculatedAreaTotal,
  calculatedAreaTotalNote,
  calculatedAreaTotalText,
  reportSpatialFor,
  type BoundaryLoadState,
  type ComponentLoadState,
  type ReportSpatial,
} from "../lib/reportSpatial";
import { csvFileText } from "../lib/csv";
import { comprehensiveCsvFiles, comprehensiveZipName, zipExportFiles, type CsvSection } from "../lib/reportExport";
import { CALCULATED_AREA_GUIDANCE, CALCULATED_AREA_SHORT, getCalculatedAreaDefinition } from "../lib/reportCopy";
import {
  assessmentYearScope,
  baselineCoverageDefinition,
  baselineCoverageText,
  documentFigure,
  ECOSYSTEM_CSV_HEADERS,
  ecosystemCsvRows,
  ecosystemPdfRows,
  EMPTY_SECTION_MESSAGES,
  INCIDENT_CSV_HEADERS,
  incidentCsvRows,
  incidentPdfRows,
  ANALYTICS_EXPORT_DATASETS,
  DATASET_LABELS,
  firstRefusal,
  LEGAL_HISTORY_HEADERS,
  legalRecordEffect,
  REQUIRED_DATASETS,
  screenFigure,
  type DatasetStatus,
  type ReportDataset,
  type ReportType,
} from "../lib/reportIntegrity";
import { useSystemSettings } from "../lib/systemSettings";
import { aggregateBaselineHectares } from "../lib/ecosystemRecords";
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
import type { ReportPdfModel } from "../lib/reportPdfDocument";

const reportLabels: Record<ReportType, string> = {
  management: "MPA Management Summary", effectiveness: "Management Effectiveness Report", field: "Field Operations Report",
  ecosystem: "Ecosystem Inventory Report", ordinance: "Ordinance Summary", comprehensive: "Comprehensive MPA Report",
};
/** MPAs per monitoring-table page (as the Ordinances repository). Exports, print, figures and charts use every MPA in scope. */
const OUTDATED_PREVIEW_MESSAGE = "The report data has been refreshed. Generate the report again to view the latest information.";
const MONITORING_PAGE_SIZE = 5;

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a"); link.href = url; link.download = filename; link.click(); URL.revokeObjectURL(url);
}

/** Every CSV goes through the shared serializer (lib/csv.ts): quoting, a UTF-8 byte-order mark and formula-injection protection. */
function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  downloadBlob(filename, new Blob([csvFileText(headers, rows)], { type: "text/csv;charset=utf-8" }));
}

function safeFilename(value: string) {
  return value.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "").slice(0, 72);
}

/** First letter of every word in upper case, as CSS text-transform: capitalize shows it on screen (display only). */
function capitalizeWords(value: string) {
  return value.replace(/(^|\s)(\p{Ll})/gu, (_, space: string, letter: string) => `${space}${letter.toUpperCase()}`);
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

/** A figure that may still be loading: a placeholder while it loads, then the value fades in (as the old metric card did). */
function ReportFigure({ value }: { value: string | number }) {
  const reveal = useLoadReveal(value === "Loading");
  return value === "Loading"
    ? <><Skeleton className="h-8 w-20 print:hidden" role="status" aria-label="Loading" /><span className="hidden print:inline">Loading</span></>
    : <span className={reveal}>{value}</span>;
}

/** Approved field incidents: loading, loaded (possibly none), or failed (no stale records are kept after a failure). */
type IncidentState =
  | { status: "loading"; records: FieldIncident[] }
  | { status: "ready"; records: FieldIncident[] }
  | { status: "error"; records: FieldIncident[]; error: string };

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
    /** The backend resolution state (ready only), for the concise PDF reference. */
    state?: LegalResolution["state"];
    candidateCount?: number;
    standing: string;
    /** The governing (or first candidate) ordinance, compact. */
    ordinanceLabel: string | null;
    /** That ordinance, for the formal PDF's citation (REPORT-05B: identified like the components table and the legal section). */
    ordinance?: { id: string; number: string; title: string } | null;
    title: string | null;
    basis: string;
    history: string[];
    /** The concise legal reference of the printed Analytics monitoring summary (REPORT-04C). */
    print: PrintLegalSummary;
  };
}

export function Reports() {
  const systemSettings = useSystemSettings(true);
  const { allMpas, isLoadingMpas, mpaError, refreshMpas } = useMpa();
  const { records: ecosystemRecords, loading: ecosystemLoading, error: ecosystemError, refreshEcosystemRecords } = useEcosystems();
  const { mpaLegalData, resolutionLoading, resolutionErrors, refreshMpaLegalData } = useOrdinances();
  // Components and current boundaries come from the shared spatial context (loaded once per login for every MPA, four boundary
  // requests at a time, and reloaded with the MPA list); the MPA list itself carries no spatial data.
  useSpatialDemand();
  const { spatialMpas, componentsByMpaId, componentLoading, componentErrors, currentBoundaries, boundaryLoading, boundaryErrors, refreshComponents } = useSpatial();
  const mpaLegalDataRef = useRef(mpaLegalData);
  mpaLegalDataRef.current = mpaLegalData;
  const [meat, setMeat] = useState<MeatState>({ status: "loading", results: [] });
  const [incidentState, setIncidentState] = useState<IncidentState>({ status: "loading", records: [] });
  const incidents = incidentState.records;
  const incidentStatus: DatasetStatus = incidentState.status;
  const incidentError = incidentState.status === "error" ? incidentState.error : null;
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
  const [pdfBusy, setPdfBusy] = useState(false);
  // REPORT-04B printing: the tab shown (it names the printout), the guidance after Print report (PDF), and the time printing was
  // initiated (set by the Print analytics button and by every browser print, Ctrl+P included, through "beforeprint").
  const [tab, setTab] = useState<"analytics" | "builder">("analytics");
  const [printNotice, setPrintNotice] = useState<string | null>(null);
  const [printPreparedAt, setPrintPreparedAt] = useState(() => new Date());
  const pdfTabs = useRef<PdfTabRegistry | null>(null);
  if (!pdfTabs.current) pdfTabs.current = new PdfTabRegistry((url) => URL.revokeObjectURL(url));
  useEffect(() => {
    // styles/print.css applies to this page only, through this marker on <html> (removed when the page unmounts)
    const root = document.documentElement;
    root.dataset.printScope = "reports";
    const stamp = () => flushSync(() => setPrintPreparedAt(new Date()));
    window.addEventListener("beforeprint", stamp);
    const registry = pdfTabs.current;
    return () => {
      window.removeEventListener("beforeprint", stamp);
      delete root.dataset.printScope;
      registry?.sweep(); // PDF tabs still open keep their document
    };
  }, []);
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
    setIncidentState((current) => ({ status: "loading", records: current.records }));
    try {
      const records = await listAllFieldIncidents({ signal: controller.signal });
      if (incidentRequest.current.sequence !== sequence) return;
      setIncidentState({ status: "ready", records: records.filter((incident) => incident.reviewStatus === "approved") });
    } catch (error) {
      if (controller.signal.aborted || incidentRequest.current.sequence !== sequence) return;
      setIncidentState({ status: "error", records: [], error: getApiErrorMessage(error) });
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
  /** The report scope (the MPA list): while it loads or after it failed, "0 MPAs in scope" would be a fabricated figure. */
  const scopeStatus: DatasetStatus = isLoadingMpas ? "loading" : mpaError ? "error" : "ready";
  /** A figure counted over the MPAs in scope is only known when the scope itself is known (otherwise loading/unavailable, never 0). */
  const inScope = (status: DatasetStatus): DatasetStatus => scopeStatus === "ready" ? status : scopeStatus;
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
  const reviewedFigure: string | number = screenFigure(inScope(meat.status), scopedAssessments.length);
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
  const legalReadStatus: DatasetStatus = ordinanceReadLoading ? "loading" : ordinanceReadErrors.length > 0 ? "error" : "ready";
  const ordinanceMetricValue = screenFigure(inScope(legalReadStatus), currentLegalAssociationCount);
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
          state: legal.resolution.state,
          candidateCount: legal.resolution.candidateOrdinanceIds.length,
          standing: standingLabels[legal.resolution.state],
          ordinanceLabel: governing ? ordinanceNumberLabel(governing.number) : null,
          ordinance: governing ? { id: governing.id, number: governing.number, title: governing.title } : null,
          title: governing?.title ?? null,
          basis: describeBackendLegalResolution(legal.resolution, legal.ordinances),
          // each entry states its current effect (backend resolver), so a historical record never reads as in effect
          history: legal.ordinances.map((ordinance) =>
            `${ordinanceTitleLabel(ordinance)}: ${legalRecordEffect(ordinance, legal.resolution)} (recorded status: ${ordinance.legalStatus}; lifecycle: ${ordinance.lifecycleStatus})`),
          print: printLegalSummary({
            status: "ready",
            state: legal.resolution.state,
            currentOrdinanceId: legal.resolution.currentOrdinanceId,
            amendmentOrdinanceId: legal.resolution.latestAmendmentContext?.ordinanceId ?? null,
            candidateCount: legal.resolution.candidateOrdinanceIds.length,
            ordinances: legal.ordinances,
            basis: describeBackendLegalResolution(legal.resolution, legal.ordinances),
          }),
        }
        : {
          status: resolutionErrors[mpa.id] ? "unavailable" : "loading",
          standing: resolutionErrors[mpa.id] ? "Unavailable" : "Loading",
          ordinanceLabel: null,
          title: null,
          basis: resolutionErrors[mpa.id] ? "Backend legal data unavailable" : "Backend legal data loading",
          history: [],
          print: printLegalSummary({ status: resolutionErrors[mpa.id] ? "unavailable" : "loading", basis: resolutionErrors[mpa.id] ? "Backend legal data unavailable" : "Backend legal data loading" }),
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

  const scopedEcosystemRecords = ecosystemRecords.filter((record) => includedMpaIds.has(record.mpaId));
  const ecosystemStatus: DatasetStatus = ecosystemLoading ? "loading" : ecosystemError ? "error" : "ready";
  const meatStatus: DatasetStatus = meat.status;
  /** Spatial data of the MPAs in scope: a technical load failure (not an MPA that has no recorded boundary). */
  const spatialStatus: DatasetStatus = spatialLoading ? "loading" : spatialFailedMpas.length ? "error" : "ready";
  const legalStatus = legalReadStatus;
  const datasetStatus = (dataset: ReportDataset): DatasetStatus => ({
    scope: scopeStatus, spatial: spatialStatus, meat: meatStatus, legal: legalStatus, ecosystems: ecosystemStatus, incidents: incidentStatus,
  })[dataset];
  const knownAreas = mpaRows.map((row) => row.currentArea).filter((value): value is number => value !== undefined);
  /** The headline calculated area: complete, labelled partial, or no total at all (never a sum around a technical failure). */
  const areaTotal = calculatedAreaTotal(mpaRows.map((row) => row.spatial));
  const areaTotalText = calculatedAreaTotalText(areaTotal, formatArea);
  const areaTotalNote = calculatedAreaTotalNote(areaTotal);
  const areaDefinition = [getCalculatedAreaDefinition(knownAreas.length, filteredMpas.length), areaTotalNote].filter(Boolean).join(" ");
  const ecosystemTotals = aggregateBaselineHectares(ecosystemRecords, includedMpaIds);
  const ordinanceReportRows = scopedOrdinances.map((item) => ({
    ...item,
    status: legalRecordEffect(item.ordinance, item.resolution),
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
  // The MPA monitoring table as exported (Analytics export, management CSV and the Comprehensive ZIP): every MPA in scope across
  // pagination; calculated and declared areas at full precision, each in its own column (no component sum as a declared area).
  const monitoringHeaders = ["MPA", "Lifecycle status", "Location / Area Covered", "Type", "Calculated area ha", "Declared area ha", "Boundary components", `Latest reviewed MEAT result (${periodLabel(year)})`, "Resolved legal basis", "Linked legal history", "Spatial provenance"];
  const monitoringCsvRows = () => mpaRows.map((row) => [row.name, row.status, row.barangay, row.type, row.currentArea ?? row.areaText, row.declaredArea ?? "Not recorded", row.componentLabel, row.effectiveness.text, row.legal.basis, historyText(row), row.provenance]);
  const legalHistoryRows = () => ordinanceReportRows.map(({ mpaName, ordinance, status }) => [mpaName, ordinance.number || "Unnumbered", ordinance.title, ordinance.legalStatus, ordinance.lifecycleStatus, status]);
  /** Refuses (with the first missing dataset's message) unless every listed dataset is loaded. */
  const requireDatasets = (datasets: readonly ReportDataset[]) => {
    const message = firstRefusal(datasets, datasetStatus, (dataset) => dataset === "spatial" ? spatialFailedMpas.map((mpa) => mpa.name).join(", ") : "");
    if (message) setReportError(message);
    return !message;
  };
  /** Each report requires its own datasets (lib/reportIntegrity REQUIRED_DATASETS); any other figure it shows is optional and labelled. */
  const requireReportData = () => requireDatasets(REQUIRED_DATASETS[reportType]);
  const generate = () => {
    setReportError(null);
    if (!requireReportData()) return;
    setGeneratedVersion(dataVersion);
    toast.success(`${reportLabels[reportType]} generated from current records.`);
  };
  const lifecycleLabel = mpaStatusFilter === "all" ? "All MPAs" : mpaStatusFilter === "archived" ? "Archived MPAs" : "Active MPAs";
  const selectedMpaLabel = mpaId === "all" ? "All in lifecycle filter" : filteredMpas[0]?.name || "Selected MPA";
  /** The Analytics tab's export: the MPA monitoring table, whatever report type the Builder has selected. */
  const exportAnalytics = () => {
    setReportError(null);
    if (!requireDatasets(ANALYTICS_EXPORT_DATASETS)) return;
    downloadCsv("mpa-monitoring.csv", monitoringHeaders, monitoringCsvRows());
    toast.success("MPA monitoring CSV created from current filters.");
  };
  /** The Comprehensive export: a ZIP of one CSV per section plus a summary (lib/reportExport). */
  const exportComprehensiveZip = async () => {
    const generatedAt = new Date();
    const sections: CsvSection[] = [
      { path: "01-mpa-monitoring.csv", title: "MPA monitoring, one row per MPA in scope", headers: monitoringHeaders, rows: monitoringCsvRows() },
      { path: "02-spatial-components.csv", title: "Active spatial components of the MPAs in scope", headers: ["MPA", "Component", "Hierarchy", "Established by", "Current boundary source"],
        rows: mpaRows.flatMap((row) => row.spatial.components.map((component) => [row.name, component.name, component.hierarchy, component.established, component.currentBoundary])) },
      { path: "03-meat-latest-per-mpa.csv", title: "Latest reviewed MEAT assessment per MPA: level and rating counts", headers: ["Measure", "Value", "MPAs"], rows: distributionRows() },
      { path: "04-meat-reviewed-assessments.csv", title: "Every reviewed, active MEAT assessment in scope", headers: assessmentRecordHeaders, rows: assessmentRecordRows },
      { path: "05-ecosystem-records.csv", title: "Ecosystem records of the MPAs in scope", headers: ECOSYSTEM_CSV_HEADERS, rows: ecosystemCsvRows(scopedEcosystemRecords) },
      { path: "06-field-incidents.csv", title: "Approved field incidents of the MPAs in scope", headers: INCIDENT_CSV_HEADERS, rows: incidentCsvRows(scopedIncidents) },
      { path: "07-ordinances-legal-history.csv", title: "Ordinances linked to the MPAs in scope", headers: LEGAL_HISTORY_HEADERS, rows: legalHistoryRows() },
    ];
    const files = comprehensiveCsvFiles({
      reportLabel: reportLabels.comprehensive,
      systemName: systemSettings.systemInformation.name,
      generatedAt,
      filters: [["MPA lifecycle", lifecycleLabel], ["Selected MPA", selectedMpaLabel], ["Assessment year", assessmentYearScope(year)]],
      datasets: REQUIRED_DATASETS.comprehensive.map((dataset) => ({ label: DATASET_LABELS[dataset], status: datasetStatus(dataset) })),
      figures: [
        ["MPAs in scope", filteredMpas.length, `${lifecycleLabel}; ${selectedMpaLabel}`],
        ["Calculated area (ha)", areaTotal.kind === "complete" || areaTotal.kind === "partial" ? areaTotal.areaHa : areaTotalText,
          `${areaTotal.kind === "partial" ? `Partial sum (${areaTotal.measured} of ${areaTotal.total} MPAs).` : areaTotal.kind === "complete" ? `Complete (${areaTotal.measured} of ${areaTotal.total} MPAs).` : ""} ${areaDefinition}`.trim()],
        ["Declared area", "Not summed", "Official declared (legal) areas are listed per MPA in 01-mpa-monitoring.csv; they are never added up or replaced by component values."],
        ["Reviewed assessments", scopedAssessments.length, `Reviewed, active MEAT assessments, ${periodLabel(year)}`],
        ["Open incidents", openIncidents.length, "Approved field incidents that are open or investigating"],
        ["Current legal associations", currentLegalAssociationCount, "Backend current legal resolutions"],
      ],
    }, sections);
    downloadBlob(comprehensiveZipName(year, generatedAt), new Blob([await zipExportFiles(files)], { type: "application/zip" }));
  };
  /** The Report Builder's export: the selected report type only (Comprehensive is a ZIP of per-section CSV files). */
  const exportReport = async () => {
    setReportError(null);
    if (!requireReportData()) return;
    try {
      if (reportType === "comprehensive") {
        await exportComprehensiveZip();
        toast.success("Comprehensive report ZIP (CSV files) created from current filters.");
        return;
      }
      if (reportType === "effectiveness") downloadCsv("effectiveness-report.csv", assessmentRecordHeaders, assessmentRecordRows);
      else if (reportType === "ecosystem") downloadCsv("ecosystem-report.csv", ECOSYSTEM_CSV_HEADERS, ecosystemCsvRows(scopedEcosystemRecords));
      else if (reportType === "field") downloadCsv("field-incident-report.csv", INCIDENT_CSV_HEADERS, incidentCsvRows(scopedIncidents));
      else if (reportType === "ordinance") downloadCsv("ordinance-report.csv", LEGAL_HISTORY_HEADERS, legalHistoryRows());
      else downloadCsv("mpa-management-report.csv", monitoringHeaders, monitoringCsvRows());
      toast.success("Report CSV created from current filters.");
    } catch (error) {
      console.error("Unable to create the report export", error);
      setReportError("Unable to create the report export.");
    }
  };
  /**
   * The PDF document model (lib/reportPdfDocument): finished values from the same helpers as the screen and the CSV exports.
   * Presentation only: no figure is recalculated here, and the REPORT-02 dataset guards run before it is built.
   */
  type PdfHelpers = Pick<typeof import("../lib/reportPdfDocument"), "conciseLegalReference" | "pdfComponentSources" | "pdfRegisterDetails" | "pdfRegisterNote" | "pdfReportReferences">;
  const pdfModel = ({ conciseLegalReference, pdfComponentSources, pdfRegisterDetails, pdfRegisterNote, pdfReportReferences }: PdfHelpers): ReportPdfModel => {
    const type = reportType;
    const legalHeading = type === "management" ? "Linked legal history" : "Ordinance register";
    // REPORT-05B: each MPA's entries of the legal section (the same records it prints), matched by ordinance id. The Management
    // Summary and Comprehensive PDFs cite them in their MPA tables; the Ordinance Report (REPORT-05C) identifies its entries alike.
    const mpaTables = type === "management" || type === "comprehensive";
    const registers = mpaTables || type === "ordinance"
      ? new Map<string, { id: string; number: string; title: string; issuingBody: string; dateEnacted: string | null }[]>()
      : undefined;
    for (const { mpaId: owner, ordinance } of registers ? ordinanceReportRows : []) {
      registers?.set(owner, [...(registers.get(owner) ?? []), { id: ordinance.id, number: ordinance.number, title: ordinance.title, issuingBody: ordinance.issuingBody, dateEnacted: ordinance.dateEnacted }]);
    }
    const references = registers ? pdfReportReferences(registers) : new Map<string, string>();
    const selectedMpa = mpaId === "all" ? "All MPAs in the lifecycle filter" : `Selected MPA: ${filteredMpas[0]?.name || "Selected MPA"}`;
    const overview: ReportPdfModel["overview"] = [
      { label: "MPAs in scope", value: String(filteredMpas.length), scope: `${mpaStatusFilter} lifecycle filter` },
      { label: "Calculated area", value: documentFigure(spatialStatus, areaTotalText), scope: spatialStatus === "ready" ? `Known for ${knownAreas.length} of ${filteredMpas.length} MPAs.` : "Spatial data is optional for this report." },
      { label: "Reviewed assessments", value: documentFigure(meatStatus, scopedAssessments.length), scope: `Reviewed MEAT assessments, ${periodLabel(year)}` },
      { label: "Open incidents", value: documentFigure(incidentStatus, openIncidents.length), scope: "Approved field incidents that are open or investigating" },
    ];
    if (type === "management" || type === "ordinance" || type === "comprehensive") {
      overview.push({ label: "Current legal associations", value: String(currentLegalAssociationCount), scope: "Backend current legal resolutions" });
    }
    const model: ReportPdfModel = {
      reportType: type,
      title: reportLabels[type],
      systemName: systemSettings.systemInformation.name,
      generatedAt: new Date(),
      scopeLines: [`${lifecycleLabel} / ${selectedMpa}`, assessmentYearScope(year)],
      overview,
      areaNote: {
        title: "About the calculated GIS area",
        body: spatialStatus === "ready" ? areaDefinition : [CALCULATED_AREA_SHORT, areaTotalNote, "Spatial data is optional for this report."].filter(Boolean).join(" "),
      },
    };
    if (type === "ecosystem" || type === "comprehensive") {
      model.baseline = {
        rows: [["Mangrove", "mangrove"], ["Seagrass", "seagrass"], ["Coral reef", "coral-reef"]].map(([ecosystem, key]) => ({ ecosystem, coverage: baselineCoverageText(ecosystemTotals, key as "mangrove") })),
        note: baselineCoverageDefinition(ecosystemTotals),
      };
      model.ecosystems = { rows: ecosystemPdfRows(scopedEcosystemRecords), emptyMessage: EMPTY_SECTION_MESSAGES.ecosystems };
    }
    if (registers && mpaTables) {
      const sources = pdfComponentSources(
        mpaRows.map((row) => ({
          mpaId: row.id, mpa: row.name, componentLabel: row.componentLabel, components: row.spatial.components,
          governing: row.legal.status === "ready" && row.legal.ordinance ? { kind: "ordinance" as const, ordinance: row.legal.ordinance } : undefined,
        })),
        registers,
        legalHeading,
      );
      model.monitoring = {
        subtitle: `${filteredMpas.length} MPA${filteredMpas.length === 1 ? "" : "s"} in scope / Areas in hectares / Latest reviewed, active MEAT result per MPA (${periodLabel(year)})`,
        rows: mpaRows.map((row, index) => ({
          name: row.name,
          // capitalised like the on-screen table (CSS capitalize); the CSV keeps the stored values
          details: [row.barangay, capitalizeWords(`${row.status} · ${row.type.replace("-", " ")}`)].filter(Boolean),
          calculatedArea: row.areaText,
          declaredArea: row.declaredArea === undefined ? "Not recorded" : `${formatArea(row.declaredArea)} ha`,
          components: row.componentLabel,
          latestAssessment: row.effectiveness.text,
          // the governing ordinance is cited as in the components table: by number where the legal section identifies it
          ordinance: conciseLegalReference(sources.governing[index] ? { ...row.legal, ordinanceLabel: sources.governing[index]! } : row.legal),
        })),
        components: sources.rows,
        componentsNote: sources.note,
        emptyMessage: EMPTY_SECTION_MESSAGES.monitoring,
        componentsEmptyMessage: EMPTY_SECTION_MESSAGES.spatial,
      };
    }
    if (type === "effectiveness" || type === "comprehensive") {
      const assessed = scopedAssessments.length;
      const withoutAssessment = Math.max(0, filteredMpas.length - latestByMpa.size);
      model.effectiveness = {
        subtitle: `MPA Management Effectiveness Assessment Tool (MEAT) / Reviewed, active assessments / ${periodLabel(year)}`,
        summaryTitle: assessed ? `${assessed} reviewed assessment${assessed === 1 ? "" : "s"} across ${latestByMpa.size} MPA${latestByMpa.size === 1 ? "" : "s"}` : EMPTY_SECTION_MESSAGES.assessments,
        summaryBody: `The distribution counts the latest reviewed result of each MPA (${periodLabel(year)}). The register lists every reviewed, active assessment in scope, including earlier results.`,
        levels: MEAT_MANAGEMENT_LEVELS.map((level) => [level, distribution.levels[level]]),
        ratings: MEAT_OVERALL_RATINGS.map((rating) => [rating, distribution.ratings[rating]]),
        distributionNote: `Latest results not calculable: ${distribution.notCalculable}. MPAs in scope without a reviewed assessment in ${periodLabel(year)}: ${withoutAssessment}.`,
        // a result the backend could not calculate shows its reason in place of the level and rating (as the CSV's Result column)
        register: scopedAssessments.map((item, index) => {
          const row = assessmentRecordRows[index];
          return { mpa: String(row[0]), assessed: String(row[1]), reviewed: String(row[3]), evaluator: String(row[2]), result: item.result ? `${row[4]}\n${row[5]}` : String(row[7]), score: String(row[6]) };
        }),
        emptyMessage: EMPTY_SECTION_MESSAGES.assessments,
      };
    }
    if (type === "field" || type === "comprehensive") {
      model.incidents = { rows: incidentPdfRows(scopedIncidents), emptyMessage: EMPTY_SECTION_MESSAGES.incidents };
    }
    if (type === "ordinance" || type === "comprehensive" || type === "management") {
      const count = ordinanceReportRows.length;
      const details = ordinanceReportRows.map(({ mpaId: owner, ordinance }) => {
        const register = registers?.get(owner) ?? [];
        const entry = register.find((item) => item.id === ordinance.id);
        return entry ? pdfRegisterDetails(entry, register, references) : [];
      });
      const registerNote = pdfRegisterNote(details.some((item) => item.length > 0), details.some((item) => item.some((fact) => fact.label === "Report reference")), mpaTables);
      model.legal = {
        heading: legalHeading,
        subtitle: `${count} ordinance link${count === 1 ? "" : "s"} to the MPAs in scope / Recorded legal status, administrative lifecycle and Current Legal Effect`,
        records: ordinanceReportRows.map(({ mpaName, ordinance, status }, index) => ({
          mpa: mpaName, number: ordinanceNumberLabel(ordinance.number), title: ordinance.title, legalStatus: ordinance.legalStatus, lifecycle: ordinance.lifecycleStatus, effect: status,
          ...(details[index].length ? { details: details[index] } : {}),
        })),
        emptyMessage: EMPTY_SECTION_MESSAGES.ordinances,
        note: ["Current Legal Effect is the system's determination from the recorded ordinances and their relationships; it is not a legal ruling. Titles and numbers are shown in full as recorded.", registerNote].filter(Boolean).join(" "),
      };
    }
    return model;
  };
  /** Download PDF and Print report (PDF) refuse alike: no generated preview, an outdated preview, or a required dataset missing. */
  const pdfAllowed = (action: string) => {
    setReportError(null);
    setPrintNotice(null);
    if (!generated) { setReportError(`Generate a report before ${action}.`); return false; }
    if (previewOutdated) { setReportError(OUTDATED_PREVIEW_MESSAGE); return false; }
    return requireReportData();
  };
  /** The one PDF of both actions (the approved REPORT-03B document): same model, same renderer, same file name. */
  const buildPdf = async () => {
    // PDF code and fonts load on first use only (jsPDF, jspdf-autotable, Noto Sans Report): no cost to opening the page
    const [{ renderReportPdf, ...helpers }, { loadPdfToolkit }] = await Promise.all([import("../lib/reportPdfDocument"), import("../lib/reportPdfToolkit")]);
    const doc = renderReportPdf(pdfModel(helpers), await loadPdfToolkit());
    const filename = `PPC_MPA_${safeFilename(reportLabels[reportType])}_${safeFilename(year === "all" ? new Date().getFullYear().toString() : year)}.pdf`;
    return { doc, filename };
  };
  const downloadPdf = async () => {
    if (pdfBusy || !pdfAllowed("downloading the PDF")) return;
    setPdfBusy(true);
    try {
      const { doc, filename } = await buildPdf();
      doc.save(filename);
      toast.success("PDF report generated successfully.");
    } catch (error) { console.error("Unable to generate PDF report", error); setReportError("Unable to generate the PDF report."); }
    finally { setPdfBusy(false); }
  };
  /**
   * Print report (PDF): the same document as Download PDF, opened in a new tab to print from the browser's PDF viewer
   * (lib/reportPrint). The tab opens before any await (popup blockers); a blocked tab falls back to the download.
   */
  const printReportPdf = async () => {
    if (pdfBusy || !pdfAllowed("printing the PDF")) return;
    pdfTabs.current?.sweep();
    const pdfTab = openPendingPdfTab((url, target) => window.open(url, target));
    setPdfBusy(true);
    try {
      const { doc, filename } = await buildPdf();
      if (!pdfTab) {
        doc.save(filename);
        setPrintNotice(PRINT_MESSAGES.blocked);
        return;
      }
      const url = URL.createObjectURL(doc.output("blob"));
      if (showPdfInTab(pdfTab, url).kind === "opened") {
        pdfTabs.current?.add(url, pdfTab);
        setPrintNotice(PRINT_MESSAGES.opened);
      } else {
        URL.revokeObjectURL(url);
        setPrintNotice(PRINT_MESSAGES.cancelled);
      }
    } catch (error) {
      closeQuietly(pdfTab); // no blank tab is left behind
      console.error("Unable to generate PDF report for printing", error);
      setReportError(PRINT_MESSAGES.failed);
    } finally { setPdfBusy(false); }
  };
  /** Print analytics: the Analytics tab as displayed, every MPA in the filters (all table pages). Refused without the MPA list. */
  const printAnalytics = () => {
    setReportError(null);
    setPrintNotice(null);
    if (scopeStatus === "loading") { setReportError("MPA records are still loading. Print the analytics once they have loaded."); return; }
    if (scopeStatus === "error") { setReportError("MPA records are unavailable, so the analytics cannot be printed. Refresh and try again."); return; }
    flushSync(() => setPrintPreparedAt(new Date()));
    window.print();
  };
  const printMpaLabel = mpaId === "all" ? "All MPAs in the lifecycle filter" : filteredMpas[0]?.name || "Selected MPA";
  const printTitle = tab === "analytics" ? "Analytics" : generated ? `Report Builder preview: ${reportLabels[reportType]}` : "Report Builder";
  const notReady = (["scope", "spatial", "meat", "legal", "ecosystems", "incidents"] as const).filter((dataset) => datasetStatus(dataset) !== "ready");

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
    {/* Print only (REPORT-04B): what this printout is, its scope, and when printing was initiated (Asia/Manila). */}
    <section className="hidden space-y-2 text-sm text-fg print:block" aria-label="Print scope" data-testid="print-scope">
      <p className="font-semibold">{systemSettings.systemInformation.name}</p>
      <p className="text-lg font-semibold">{printTitle}</p>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-fg-muted">Selected MPA</dt><dd className="[overflow-wrap:anywhere]">{printMpaLabel}</dd>
        <dt className="text-fg-muted">Lifecycle filter</dt><dd>{lifecycleLabel}</dd>
        <dt className="text-fg-muted">Assessment year</dt><dd>{assessmentYearScope(year)}</dd>
        <dt className="text-fg-muted">Prepared for printing</dt><dd data-testid="print-prepared-at">{manilaGeneratedAt(printPreparedAt)} (Asia/Manila)</dd>
        {notReady.length > 0 && <><dt className="text-fg-muted">Data not available</dt><dd data-testid="print-data-status">{notReady.map((dataset) => `${DATASET_LABELS[dataset]}: ${datasetStatus(dataset) === "loading" ? "still loading" : "unavailable"}`).join("; ")}. Affected figures are marked as loading or unavailable, never as zero.</dd></>}
      </dl>
      {scopeStatus !== "ready" && (
        <p className="rounded-md border border-danger-line p-2 font-semibold text-danger" data-testid="print-scope-notice">
          {scopeStatus === "loading"
            ? "MPA records were still loading when this page was printed, so the report scope is not yet known and this printout contains no MPA figures. Print again once the records have loaded."
            : "MPA records were unavailable when this page was printed, so the report scope could not be established and this printout contains no MPA figures."}
        </p>
      )}
      {tab === "builder" && (
        <div className="space-y-1 rounded-md border border-line p-2" data-testid="print-builder-notice">
          <p className="font-semibold">Report preview. For the complete formatted report, use Print report (PDF) in the Report Builder.</p>
          {!generated && <p>No report has been generated, so this printout contains no report preview.</p>}
          {previewOutdated && <p>This preview is outdated: the data was refreshed after it was generated. Generate the report again before relying on it.</p>}
        </div>
      )}
    </section>
    {/* The integrated header (as every page with figures): title, actions, and the five figures under a divider. Print keeps the plain, borderless
        heading it had (no glass, no actions); the figures print with it. */}
    <PageHeader
      size="page"
      title="Analytics & Reports"
      description="Explore accumulated MPA management data and generate structured, traceable reports."
      className="print:border-0 print:bg-transparent print:shadow-none"
      actions={<div className="flex flex-wrap gap-2 print:hidden">
        <Button variant="secondary" onClick={() => void refreshAll()} disabled={refreshing}><RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? "animate-spin motion-reduce:animate-none" : ""}`} aria-hidden="true" />Refresh</Button>
        <Button variant="secondary" onClick={exportAnalytics}><Download className="mr-2 h-4 w-4" />Export MPA monitoring CSV</Button>
        {tab === "analytics" && <Button variant="secondary" onClick={printAnalytics}><Printer className="mr-2 h-4 w-4" />Print analytics</Button>}
        <Button variant="secondary" onClick={() => void downloadPdf()} disabled={!generated || previewOutdated || pdfBusy} aria-busy={pdfBusy || undefined}><Download className="mr-2 h-4 w-4" />Download PDF</Button>
      </div>}
      summary={(
        <StatStrip label="Report figures" className="xl:grid-cols-5" embedded>
          <Stat label="MPAs in scope" value={<ReportFigure value={screenFigure(scopeStatus, filteredMpas.length)} />} description={`${mpaStatusFilter} lifecycle filter`} icon={Waves} iconTone="brand" />
          <Stat label="Calculated area" value={<>
            <ReportFigure value={scopeStatus !== "ready" ? screenFigure(scopeStatus, "") : areaTotal.kind === "partial" ? `${formatArea(areaTotal.areaHa)} ha` : areaTotalText} />
            {/* a partial sum always says so beside its value (never presented as a complete total) */}
            {areaTotal.kind === "partial" && <span className="mt-1 block text-sm font-medium leading-snug text-fg-secondary" data-testid="calculated-area-partial">(partial: {areaTotal.measured} of {areaTotal.total} MPAs)</span>}
          </>} description={scopeStatus === "ready" ? [`${CALCULATED_AREA_SHORT} Known for ${knownAreas.length} of ${filteredMpas.length} MPAs.`, areaTotalNote].filter(Boolean).join(" ") : CALCULATED_AREA_SHORT} icon={MapPin} iconTone="success" />
          <Stat label="Reviewed assessments" value={<ReportFigure value={reviewedFigure} />} description={`Reviewed MEAT assessments, ${periodLabel(year)}`} icon={BarChart3} iconTone="info" />
          <Stat label="Open incidents" value={<ReportFigure value={screenFigure(inScope(incidentStatus), openIncidents.length)} />} description="Approved, open or investigating" icon={ShieldAlert} iconTone="warning" />
          <Stat label="Current legal associations" value={<ReportFigure value={ordinanceMetricValue} />} description="Backend current legal resolutions" icon={FileText} iconTone="info" />
        </StatStrip>
      )}
    />
    {reportError && <div className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger print:hidden" role="alert" data-testid="report-error">{reportError}</div>}
    {printNotice && <div className="rounded-md border border-info-line bg-info-bg p-3 text-sm text-info print:hidden" role="status" data-testid="print-notice">{printNotice}</div>}
    {mpaError && <div className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert" data-testid="scope-error">MPA records are unavailable, so the report scope cannot be established: {mpaError}</div>}
    {incidentError && <div className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert">Backend incident report data unavailable: {incidentError}</div>}
    {meatError && (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert" data-testid="meat-error">
        <span>Reviewed MEAT assessments are unavailable: {meatError}</span>
        <Button size="sm" variant="secondary" className="print:hidden" onClick={() => void retryMeat()}>Retry</Button>
      </div>
    )}
    {spatialLoading && <div className="rounded-md border border-info-line bg-info-bg p-3 text-sm text-info" role="status" data-testid="spatial-loading">Loading spatial components and boundaries for MPAs in scope…</div>}
    {spatialFailedMpas.length > 0 && (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert" data-testid="spatial-error">
        <span>Spatial data is unavailable for {spatialFailedMpas.map((mpa) => mpa.name).join(", ")}. Their area, components and provenance are shown as unavailable, and no area total is given. The MPA Management Summary, the Comprehensive MPA Report and the MPA monitoring CSV need this data; other reports mark it as unavailable.</span>
        <Button size="sm" variant="secondary" className="print:hidden" onClick={() => void retrySpatial()}>Retry</Button>
      </div>
    )}
    {ordinanceReadLoading && <div className="rounded-md border border-info-line bg-info-bg p-3 text-sm text-info" role="status">Loading backend ordinance associations and legal resolutions for MPAs in scope…</div>}
    {ordinanceReadErrors.length > 0 && <div className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert"><p className="font-semibold">Backend ordinance data is unavailable for some MPAs.</p><ul className="mt-1 list-inside list-disc">{ordinanceReadErrors.map((mpa) => <li key={mpa.id}>{mpa.name}: {resolutionErrors[mpa.id]}</li>)}</ul></div>}
    <Tabs value={tab} onValueChange={(value) => setTab(value === "builder" ? "builder" : "analytics")} className="space-y-5"><TabsList className="print:hidden"><TabsTrigger value="analytics">Analytics</TabsTrigger><TabsTrigger value="builder">Report Builder</TabsTrigger></TabsList>
      <TabsContent value="analytics" className="space-y-5">
        <Card className="print:hidden">
          <CardHeader><CardTitle>Shared filters</CardTitle><CardDescription>These filters drive comparison tables and report generation. The assessment year is the year of each MEAT assessment's evaluation date; it filters MEAT assessments only (field incidents, ecosystem records and ordinances are not filtered by date).</CardDescription></CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-3">
            {lifecycleSelect}
            {mpaSelect}
            {yearSelect("All assessment years")}
            <p className="self-center text-xs text-fg-muted">{scopeStatus === "ready" ? `${filteredMpas.length} MPA record${filteredMpas.length === 1 ? "" : "s"} in scope` : scopeStatus === "loading" ? "Loading MPA records…" : "MPA records unavailable"}</p>
          </CardContent>
        </Card>

        <Card data-testid="effectiveness-section" className="print:break-inside-avoid">
          <CardHeader>
            <CardTitle>Management effectiveness</CardTitle>
            <CardDescription>Each MPA's latest reviewed MEAT assessment in {periodLabel(year)}, as calculated by the backend (MEAT 2011). Draft, submitted and returned assessments are excluded; no average or trend is calculated.</CardDescription>
          </CardHeader>
          <CardContent>
            {scopeStatus === "loading" ? (
              <div className="space-y-2" role="status" aria-label="Loading MPA records"><Skeleton className="h-5 w-64 print:hidden" /><Skeleton className="h-5 w-48 print:hidden" /><p className="hidden text-sm print:block">Loading MPA records…</p></div>
            ) : scopeStatus === "error" ? (
              <p className="py-4 text-sm text-fg-muted">Management effectiveness is unavailable until the MPA records load.</p>
            ) : meatLoading && !meat.results.length ? (
              <div className="space-y-2" role="status" aria-label="Loading reviewed MEAT assessments"><Skeleton className="h-5 w-64 print:hidden" /><Skeleton className="h-5 w-48 print:hidden" /><p className="hidden text-sm print:block">Loading reviewed MEAT assessments…</p></div>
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
              <p className="py-8 text-center text-sm text-fg-muted">{scopeStatus === "error" ? "MPA records are unavailable, so no MPA can be listed." : scopeStatus === "loading" ? "Loading MPA records…" : "No MPAs match the selected lifecycle filter."}</p>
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
                        <col className="w-[22%] print:w-[24%]" /><col className="w-[11%] print:w-[10%]" /><col className="w-[13%] print:w-[13%]" /><col className="w-[12%] print:w-[14%]" /><col className="w-[18%] print:w-[17%]" /><col className="w-[17%] print:w-[22%]" /><col className="w-[7rem] print:hidden" />
                      </colgroup>
                      <thead><tr className="border-b text-left text-xs uppercase text-fg-muted">
                        <th scope="col" className="p-3">MPA</th><th scope="col" className="p-3">Type</th><th scope="col" className="p-3">Area</th><th scope="col" className="p-3">Components</th><th scope="col" className="p-3">Effectiveness</th><th scope="col" className="p-3">Legal basis</th><th scope="col" className="p-3 print:hidden"><span className="sr-only">Details</span></th>
                      </tr></thead>
                      <tbody>
                        {mpaRows.map((row, index) => (
                          <Fragment key={row.id}>
                          <tr data-testid="monitoring-row" className={`border-b align-top last:border-0 print:table-row ${row.legal.print.details.length ? `print:border-b-0${index === mpaRows.length - 1 ? " border-b-0" : ""}` : ""} ${onMonitoringPage(index) ? "" : "hidden"}`}>
                            <td className="p-3">
                              <p className="font-medium text-fg [overflow-wrap:anywhere]">{row.name}</p>
                              <p className="text-xs text-fg-muted [overflow-wrap:anywhere]"><span className="capitalize">{row.status}</span>{row.barangay ? ` · ${row.barangay}` : ""}</p>
                            </td>
                            <td className="p-3 capitalize print:text-xs">{row.type.replace("-", " ")}</td>
                            <td className="p-3 text-xs">
                              <p><span className="text-fg-muted">Calculated </span>{row.areaText}</p>
                              <p><span className="text-fg-muted">Declared </span>{row.declaredArea === undefined ? "Not recorded" : `${formatArea(row.declaredArea)} ha`}</p>
                            </td>
                            <td className="p-3 text-xs">
                              <span className="print:hidden">{row.componentLabel}</span>
                              {/* print: counts only (component names and provenance are in Details and the Management/Comprehensive PDFs) */}
                              <span className="hidden print:block" data-testid="print-components">{printComponentLines(row.spatial).map((line) => <span key={line} className="block">{line}</span>)}</span>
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
                              {/* print: the current legal reference by number and a plain count of linked records (no titles, no history) */}
                              <div className="hidden print:block" data-testid="print-legal">
                                {row.legal.print.lines.map((line, index) => <p key={index} className="[overflow-wrap:anywhere]">{line}</p>)}
                                {row.legal.print.linkedRecords !== null && <p className="mt-1 text-fg-muted">Linked legal records: {row.legal.print.linkedRecords}</p>}
                              </div>
                            </td>
                            <td className="p-3 text-right print:hidden">
                              <Button type="button" size="sm" variant="secondary" aria-label={`Details: ${row.name}`} onClick={() => setDetailsMpaId(row.id)}>Details</Button>
                            </td>
                          </tr>
                          {/* print only: the complete recorded title of an unnumbered ordinance, once, across the full width under its MPA
                              (the Legal basis cell says "Unnumbered ordinance"); the role is the legal resolver's own wording */}
                          {row.legal.print.details.length > 0 && (
                            <tr className={`hidden border-b align-top last:border-0 print:table-row ${printDetailFlows(row.legal.print.details) ? "" : "print:break-before-avoid"}`} data-testid="print-legal-detail-row" data-print-flow={printDetailFlows(row.legal.print.details) ? "continuous" : undefined}>
                              <td colSpan={6} className="px-3 pb-3 pt-0 text-xs">
                                {row.legal.print.details.map((detail) => (
                                  <div key={detail.role} className="mt-1 border-l-2 border-line pl-2">
                                    <p className="font-semibold text-fg [overflow-wrap:anywhere]">{row.name} — Unnumbered ordinance ({detail.role.charAt(0).toLowerCase()}{detail.role.slice(1)})</p>
                                    <p className="text-fg-secondary [overflow-wrap:anywhere]">{detail.title}</p>
                                  </div>
                                ))}
                              </td>
                            </tr>
                          )}
                          </Fragment>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </PagedRegion>
                <p className="mt-3 hidden text-xs text-fg-secondary print:block" data-testid="print-monitoring-note">{PRINT_MONITORING_NOTE}</p>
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

        <div className="grid gap-5 md:grid-cols-3 print:break-inside-avoid"><Card><CardHeader><CardTitle className="flex items-center gap-2"><ShieldAlert className="h-4 w-4 text-warning" />Field operations</CardTitle></CardHeader><CardContent><div className="text-2xl font-semibold" data-testid="field-operations-count"><ReportFigure value={screenFigure(inScope(incidentStatus), scopedIncidents.length)} /></div><p className="text-sm text-fg-muted">Approved incidents for MPAs in scope</p>{inScope(incidentStatus) === "ready" && <div className="mt-4 flex flex-wrap gap-2">{["Open", "Investigating", "Resolved"].map((status) => <Badge key={status} variant="secondary">{status}: {scopedIncidents.filter((incident) => incident.status === status).length}</Badge>)}</div>}<Link className="mt-4 inline-flex min-h-9 items-center text-sm font-medium text-link hover:underline pointer-coarse:min-h-11 print:hidden" to="/dashboard/field-incidents">View field incidents</Link></CardContent></Card><Card><CardHeader><CardTitle className="flex items-center gap-2"><Sprout className="h-4 w-4 text-success" />Recorded ecosystems</CardTitle><CardDescription>Backend baseline coverage values, not spatial layers.</CardDescription></CardHeader><CardContent><div className="space-y-2 text-sm">{([["Mangrove", "mangrove"], ["Seagrass", "seagrass"], ["Coral reef", "coral-reef"]] as const).map(([label, type]) => <div key={label} className="flex justify-between gap-3" data-testid={`baseline-${type}`}><span>{label}</span><b className="text-right">{screenFigure(inScope(ecosystemStatus), baselineCoverageText(ecosystemTotals, type))}</b></div>)}</div><p className="mt-4 text-xs text-fg-muted">{inScope(ecosystemStatus) === "ready" ? baselineCoverageDefinition(ecosystemTotals) : "Only unique baseline records explicitly measured in hectares are included. Monitoring records are excluded."}</p><Link className="mt-2 inline-flex min-h-9 items-center text-sm font-medium text-link hover:underline pointer-coarse:min-h-11 print:hidden" to="/dashboard/ecosystem">View ecosystem inventory</Link></CardContent></Card><Card><CardHeader><CardTitle className="flex items-center gap-2"><FileText className="h-4 w-4 text-info" />Ordinances</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{screenFigure(inScope(legalReadStatus), scopedOrdinances.length)}</p><p className="text-sm text-fg-muted">Linked backend legal history records</p><p className="mt-4 text-xs text-fg-muted">{ordinanceMetricValue} current legal associations; legal status and administrative retirement are reported separately.</p><Link className="mt-4 inline-flex min-h-9 items-center text-sm font-medium text-link hover:underline pointer-coarse:min-h-11 print:hidden" to="/dashboard/ordinances">View ordinances</Link></CardContent></Card></div>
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
        {generated && <Card id="report-preview"><CardHeader><CardTitle>{reportLabels[reportType]}</CardTitle><CardDescription>{mpaId === "all" ? `${mpaStatusFilter === "all" ? "All" : mpaStatusFilter === "archived" ? "Archived" : "Active"} MPAs` : filteredMpas[0]?.name} • {assessmentYearScope(year)} • Generated from persisted records</CardDescription></CardHeader><CardContent className="space-y-5 text-sm">
          {previewOutdated ? (
            <div className="space-y-3" data-testid="preview-outdated">
              <p className="rounded-md border border-warning-line bg-warning-bg p-3 text-warning" role="status">{OUTDATED_PREVIEW_MESSAGE}</p>
              <Button className="print:hidden" onClick={generate}>Generate report</Button>
            </div>
          ) : (<>
          <div className="grid gap-3 sm:grid-cols-3"><div><span className="text-fg-muted">MPAs in scope</span><p className="font-semibold">{filteredMpas.length}</p></div><div><span className="text-fg-muted">Calculated area</span><p className="font-semibold">{areaTotalText}</p></div><div><span className="text-fg-muted">Reviewed assessments</span><p className="font-semibold">{reviewedFigure}</p></div></div>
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
            <div className="rounded-md border border-warning-line bg-warning-bg p-3 text-warning" data-testid="calculated-area-guidance">{CALCULATED_AREA_GUIDANCE} Imported boundaries marked for spatial verification are not presented as legally verified.</div>
          )}
          <h3 className="font-semibold">Included sections</h3><ul className="list-disc space-y-1 pl-5">{reportType === "comprehensive" ? ["MPA overview", "Current spatial summary", "Resolved ordinance/legal basis and linked history", "Recorded ecosystem summary", "Reviewed management effectiveness (latest per MPA and every reviewed assessment)", "Field operations"].map((section) => <li key={section}>{section}</li>) : reportType === "effectiveness" ? ["Latest reviewed assessment per MPA: management level and rating counts", "Every reviewed assessment record in scope"].map((section) => <li key={section}>{section}</li>) : <li>{reportLabels[reportType]}</li>}</ul>
          <div className="space-y-2 print:hidden"><div className="flex flex-wrap gap-2"><Button variant="secondary" onClick={() => void exportReport()}><Download className="mr-2 h-4 w-4" />{reportType === "comprehensive" ? "Export report ZIP (CSV files)" : "Export report CSV"}</Button><Button variant="secondary" onClick={() => void printReportPdf()} disabled={pdfBusy} aria-busy={pdfBusy || undefined}><Printer className="mr-2 h-4 w-4" />Print report (PDF)</Button></div><p className="text-xs text-fg-muted" data-testid="print-pdf-guidance">{PRINT_MESSAGES.guidance}</p></div>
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
