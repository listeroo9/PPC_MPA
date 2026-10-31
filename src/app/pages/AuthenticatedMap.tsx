import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { LocateFixed, Pencil, Search, X, Activity, ShieldAlert } from "lucide-react";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent } from "../components/ui/card";
import { BackendOrdinanceReadDetails } from "../components/BackendOrdinanceReadDetails";
import { Input } from "../components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../components/ui/sheet";
import { SimpleMapView } from "../components/SimpleMapView";
import { BackendSpatialDetails } from "../components/BackendSpatialDetails";
import { useMpa } from "../contexts/MpaContext";
import { useSpatial } from "../contexts/SpatialContext";
import { MPA } from "../data/mockData";
import { useSystemSettings } from "../lib/systemSettings";
import { PublicMpaDetails } from "./PublicMapViewer";
import { getEffectivenessDisplayBand, getLatestReviewedEffectivenessForMpa, loadEffectivenessAssessments, type EffectivenessAssessment } from "../lib/effectivenessStorage";
import { getApiErrorMessage } from "../api/errors.ts";
import { toast } from "sonner";
import type { CurrentOrdinanceResolution } from "../lib/ordinanceRelationships";

const EMPTY_LEGAL_RESOLUTION: CurrentOrdinanceResolution = { status: "no-active-ordinance", chain: [] };

export function AuthenticatedMap() {
  const { searchMpas, getMpaById } = useMpa();
  const { spatialMpas, componentLoading, componentErrors, boundaryErrors } = useSpatial();
  const settings = useSystemSettings();
  const [selectedMpa, setSelectedMpa] = useState<MPA | null>(null);
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [fitAllRequest, setFitAllRequest] = useState(0);
  const [focusMpaId, setFocusMpaId] = useState<string | null>(null);
  const [focusComponentRequest, setFocusComponentRequest] = useState<{ mpaId: string; componentId: string; nonce: number } | null>(null);
  const [selectionPulseToken, setSelectionPulseToken] = useState(0);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);
  const [showEffectiveness, setShowEffectiveness] = useState(false);
  const [showIncidents, setShowIncidents] = useState(false);
  const [assessments, setAssessments] = useState<EffectivenessAssessment[]>([]);
  const [remoteMatches, setRemoteMatches] = useState<MPA[] | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const detailRequestRef = useRef<AbortController | null>(null);
  const spatialMpasRef = useRef(spatialMpas);
  spatialMpasRef.current = spatialMpas;

  const activeMpas = useMemo(
    () => spatialMpas.filter((mpa) => mpa.status === "active" && !mpa.archived && !mpa.archivedAt),
    [spatialMpas],
  );
  const spatialLoading = activeMpas.some((mpa) => componentLoading[mpa.id]);
  const spatialLoadErrors = [
    ...Object.entries(componentErrors).map(([id, message]) => ({
      id,
      label: spatialMpas.find((mpa) => mpa.id === id)?.name ?? id,
      message: `Components: ${message}`,
    })),
    ...Object.entries(boundaryErrors).map(([id, message]) => ({
      id,
      label: id,
      message: `Current boundary: ${message}`,
    })),
  ];

  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const reload = () => setAssessments(loadEffectivenessAssessments());
    reload();
    window.addEventListener("effectiveness-assessments-updated", reload);
    return () => window.removeEventListener("effectiveness-assessments-updated", reload);
  }, []);

  useEffect(() => {
    const normalized = query.trim();
    if (!normalized) {
      setRemoteMatches(null);
      setSearchError(null);
      setSearchLoading(false);
      return;
    }

    const controller = new AbortController();
    setSearchLoading(true);
    setSearchError(null);
    const timeout = window.setTimeout(() => {
      searchMpas(normalized, controller.signal)
        .then((results) => {
          if (!controller.signal.aborted) setRemoteMatches(results);
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            setRemoteMatches([]);
            setSearchError(getApiErrorMessage(error));
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearchLoading(false);
        });
    }, 300);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [query, searchMpas]);

  const matches = useMemo(() => {
    return query.trim() ? remoteMatches || [] : activeMpas;
  }, [activeMpas, query, remoteMatches]);

  useEffect(() => () => detailRequestRef.current?.abort(), []);

  const loadMpaDetails = (mpa: MPA) => {
    detailRequestRef.current?.abort();
    const controller = new AbortController();
    detailRequestRef.current = controller;
    setSelectedMpa(mpa);
    setDetailError(null);
    setDetailLoading(true);
    getMpaById(mpa.id, controller.signal)
      .then((detail) => {
        if (!controller.signal.aborted) {
          const spatialRecord = spatialMpasRef.current.find((candidate) => candidate.id === detail.id);
          setSelectedMpa(spatialRecord
            ? { ...detail, coordinates: [], multiPolygonRings: undefined, spatialComponents: spatialRecord.spatialComponents }
            : detail);
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setSelectedMpa(null);
        setSelectedComponentId(null);
        setDetailsOpen(false);
        setDetailError(getApiErrorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
  };
  const selectMpa = (mpa: MPA) => {
    loadMpaDetails(spatialMpasRef.current.find((candidate) => candidate.id === mpa.id) ?? mpa);
    setSelectedComponentId(null);
    setFocusComponentRequest(null);
    setFocusMpaId(mpa.id);
    setSearchOpen(false);
  };
  const selectComponent = (mpa: MPA, componentId: string) => {
    loadMpaDetails(mpa);
    setSelectedComponentId(componentId);
    setFocusMpaId(null);
    setFocusComponentRequest((previous) => ({
      mpaId: mpa.id,
      componentId,
      nonce: (previous?.nonce || 0) + 1,
    }));
    setSelectionPulseToken((token) => token + 1);
    setSearchOpen(false);
    setDetailsOpen(true);
  };
  const dismissSelectedMpa = () => {
    detailRequestRef.current?.abort();
    setSelectedMpa(null);
    setSelectedComponentId(null);
    setFocusMpaId(null);
    setFocusComponentRequest(null);
    setDetailsOpen(false);
    setDetailLoading(false);
    setDetailError(null);
  };

  return <div className="flex h-[calc(100vh-4rem)] min-h-[560px] flex-col gap-3">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-semibold text-slate-950">View Map</h1><p className="text-sm text-slate-500">Inspect MPA boundaries and read-only information.</p></div><div className="flex gap-2"><Button variant="default" size="sm">View Map</Button><Link to="/dashboard/map/edit"><Button variant="outline" size="sm"><Pencil className="mr-2 h-4 w-4" />Edit Map</Button></Link></div></div>
    {spatialLoading && <div className="rounded-md border border-blue-200 bg-blue-50 p-2 text-sm text-blue-900" role="status" aria-live="polite">Loading backend spatial components and current boundaries…</div>}
    {spatialLoadErrors.length > 0 && <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900" role="alert"><p className="font-semibold">Some backend spatial data could not be loaded.</p><ul className="mt-1 list-inside list-disc">{spatialLoadErrors.map((item) => <li key={`${item.id}-${item.message}`}>{item.label}: {item.message}</li>)}</ul></div>}
    <div className="map-ui-frame flex min-h-0 flex-1 overflow-hidden rounded-lg shadow-sm"><div className="map-light-surface relative min-w-0 flex-1"><SimpleMapView mpas={activeMpas} onMpaSelect={selectMpa} onComponentSelect={selectComponent} selectedMpaId={selectedMpa?.id} selectedComponentId={selectedComponentId} selectionPulseToken={selectionPulseToken} focusMpaId={focusMpaId} focusComponentRequest={focusComponentRequest} fitAllRequest={fitAllRequest} hideLegend={Boolean(selectedMpa) || showEffectiveness || showIncidents} showEffectivenessOverlay={showEffectiveness} showIncidentOverlay={showIncidents} usePublicGeometryEligibility={false} darkControls />
      <div className="map-ui-toolbar absolute left-3 right-3 top-16 z-[1001] flex flex-wrap items-start gap-2 md:left-16 md:right-auto md:top-4"><div className="relative">{searchOpen ? <Card className="w-[min(21rem,calc(100vw-6rem))] shadow-xl"><CardContent className="p-2"><div className="flex items-center gap-2"><Search className="ml-2 h-4 w-4 text-slate-500" /><Input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search MPA or barangay" className="border-0 shadow-none focus-visible:ring-0" /><Button type="button" size="icon" variant="ghost" onClick={() => { setSearchOpen(false); setQuery(""); }} aria-label="Close search"><X className="h-4 w-4" /></Button></div><div className="max-h-56 overflow-y-auto">{searchLoading && <p className="p-3 text-sm text-slate-500" role="status">Searching current MPA records…</p>}{searchError && <p className="p-3 text-sm text-red-700" role="alert">Search failed: {searchError}</p>}{matches.map((mpa) => <button type="button" key={mpa.id} onClick={() => selectMpa(mpa)} className="block w-full rounded-md px-3 py-2 text-left hover:bg-slate-100"><span className="block text-sm font-medium">{mpa.name}</span><span className="text-xs text-slate-500">{mpa.barangay} • {Number.isFinite(mpa.area) ? `${mpa.area.toFixed(2)} ha` : "Calculated area unavailable"}</span></button>)}{!searchLoading && !searchError && matches.length === 0 && <p className="p-3 text-sm text-slate-500">No MPAs match that search.</p>}</div></CardContent></Card> : <Button variant="outline" size="icon" onClick={() => setSearchOpen(true)} className="map-ui-control h-11 w-11" aria-label="Search MPAs"><Search className="h-5 w-5" /></Button>}</div><Button variant="outline" aria-label="Fit all MPAs" onClick={() => setFitAllRequest((value) => value + 1)} className="map-ui-control h-11 gap-2"><LocateFixed className="h-4 w-4" /><span className="hidden sm:inline">Fit All</span></Button><Button type="button" variant={showEffectiveness ? "default" : "outline"} onClick={() => setShowEffectiveness((value) => !value)} className={`map-ui-control h-11 gap-2 transition-colors ${showEffectiveness ? "bg-teal-700 text-white hover:bg-teal-800 font-semibold ring-2 ring-teal-400" : "font-medium"}`} aria-pressed={showEffectiveness}><Activity className="h-4 w-4" /><span className="hidden sm:inline">Show MPA Effectiveness</span><span className="sm:hidden">Effectiveness</span></Button></div>
      <div className="absolute left-3 top-32 z-[1001] md:left-16 md:top-16">
        <Button type="button" variant={showIncidents ? "default" : "outline"} onClick={() => setShowIncidents((value) => !value)} className={`map-ui-control h-11 gap-2 shadow-lg transition-colors ${showIncidents ? "bg-red-700 text-white hover:bg-red-800 font-semibold ring-2 ring-red-400" : "font-medium"}`} aria-pressed={showIncidents}>
          <ShieldAlert className="h-4 w-4" />
          <span>Approved Incidents</span>
        </Button>
      </div>
      {detailLoading && <div className="map-ui-panel absolute right-3 top-3 z-[1001] rounded-md p-3 text-sm" role="status" aria-live="polite">Loading current MPA details…</div>}
      {detailError && <div className="absolute left-3 right-3 top-3 z-[1002] rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 md:left-auto md:right-3 md:max-w-md" role="alert">Unable to load MPA details: {detailError}</div>}
      {showEffectiveness && <div className={`map-ui-panel absolute z-[1001] rounded-lg p-3 text-xs transition-all ${selectedMpa ? 'bottom-28 left-3 md:bottom-6 md:left-6' : 'bottom-3 left-3 md:bottom-6 md:left-6'}`}><p className="font-semibold text-slate-900">MPA Effectiveness</p><p className="mt-1 text-slate-500">Latest Reviewed assessment</p><div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1"><span className="text-green-700 font-medium">● Good (85-100)</span><span className="text-yellow-700 font-medium">● Moderate (70-84.99)</span><span className="text-orange-700 font-medium">● Needs Attention (50-69.99)</span><span className="text-red-700 font-medium">● Critical (&lt;50)</span></div></div>}
      {selectedMpa && !detailsOpen && <div className="map-ui-panel absolute bottom-3 left-3 right-3 z-[1001] rounded-lg p-4 md:bottom-6 md:left-auto md:right-6 md:w-80"><div className="flex items-start justify-between gap-3"><div><Badge className="mb-2">{selectedMpa.type.replace(/-/g, " ")}</Badge><h2 className="text-base font-bold leading-tight">{selectedMpa.name}</h2><p className="mt-1 text-sm text-slate-500">{selectedMpa.barangay} • {Number.isFinite(selectedMpa.area) ? `${selectedMpa.area.toFixed(2)} ha` : "Calculated area unavailable"}</p></div><Button variant="ghost" size="icon" onClick={dismissSelectedMpa} aria-label="Dismiss selected MPA"><X className="h-4 w-4" /></Button></div><div className="mt-3 flex gap-2"><Button className="map-ui-control flex-1" onClick={() => setDetailsOpen(true)}>View MPA Details</Button><Button variant="outline" size="icon" className="map-ui-control" onClick={() => { if (selectedComponentId) selectComponent(selectedMpa, selectedComponentId); else setFocusMpaId(selectedMpa.id); }} aria-label={selectedComponentId ? "Zoom to selected boundary component" : "Zoom to selected MPA"}><LocateFixed className="h-4 w-4" /></Button></div></div>}
    </div>{detailsOpen && selectedMpa && !detailLoading && <aside className="hidden w-[400px] shrink-0 flex-col border-l border-slate-700 bg-slate-950 lg:flex"><div className="flex items-start justify-between border-b border-slate-700 bg-slate-900 p-4"><div className="min-w-0"><Badge className="mb-2 border-blue-700 bg-blue-950 text-blue-200">{selectedMpa.type.replace(/-/g, " ")}</Badge><h2 className="break-words text-lg font-semibold leading-tight text-white">{selectedMpa.name}</h2><p className="mt-1 text-sm text-slate-300">{selectedMpa.barangay}, Puerto Princesa City</p></div><Button variant="ghost" size="icon" className="text-slate-300 hover:bg-slate-800 hover:text-white" onClick={() => setDetailsOpen(false)} aria-label="Close MPA details"><X className="h-4 w-4" /></Button></div><div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3"><PublicMpaDetails mpa={selectedMpa} resolution={EMPTY_LEGAL_RESOLUTION} showEcosystem={settings.publicMap.showEcosystemLayer} showOrdinance={false} showEffectivenessSummary={false} ordinances={[]} selectedComponentId={selectedComponentId} onComponentSelect={(componentId) => selectComponent(selectedMpa, componentId)} authenticatedDetails />{settings.publicMap.showOrdinanceInformation && <BackendOrdinanceReadDetails mpaId={selectedMpa.id} componentId={selectedComponentId} dark />}<BackendSpatialDetails mpa={selectedMpa} selectedComponentId={selectedComponentId} onComponentSelect={(componentId) => selectComponent(selectedMpa, componentId)} /><div className="border-t border-slate-700 bg-slate-900 px-4 py-3 text-sm text-slate-100"><p className="font-semibold text-white">Management Effectiveness</p>{(() => { const assessment = getLatestReviewedEffectivenessForMpa(assessments, selectedMpa.id); const band = assessment ? getEffectivenessDisplayBand(assessment.overall) : undefined; return assessment && band ? <><p className="mt-1"><span className="font-medium">{band.label}</span> · {assessment.overall.toFixed(1)}%</p><p className="text-xs text-slate-500">{assessment.reportingPeriod} · {assessment.assessmentDate} · Reviewed</p><div className="mt-2 grid grid-cols-2 gap-1 text-xs">{Object.entries(assessment.scores).map(([key,value]) => <span key={key} className="capitalize">{key}: {value}%</span>)}</div><Link className="mt-3 inline-block text-xs font-medium text-blue-700 underline" to="/dashboard/effectiveness">View Effectiveness Details</Link></> : <p className="mt-1 text-xs text-slate-500">No reviewed effectiveness assessment available.</p>; })()}</div></div></aside>}</div>
    <Sheet open={detailsOpen && !isDesktop && !detailLoading} onOpenChange={setDetailsOpen}><SheetContent side="right" className="max-sm:inset-x-0 max-sm:inset-y-auto max-sm:bottom-0 max-sm:h-[82vh] max-sm:w-full max-sm:max-w-none max-sm:border-l-0 max-sm:border-t sm:w-3/4 sm:max-w-lg gap-0 border-slate-700 bg-slate-950 p-0"><SheetHeader className="border-b border-slate-700 bg-slate-900 pr-12 text-left"><SheetTitle className="text-white">{selectedMpa?.name}</SheetTitle><SheetDescription className="text-slate-300">{selectedMpa?.barangay}, Puerto Princesa City</SheetDescription></SheetHeader>{selectedMpa && <div className="space-y-3 overflow-y-auto p-3"><PublicMpaDetails mpa={selectedMpa} resolution={EMPTY_LEGAL_RESOLUTION} showEcosystem={settings.publicMap.showEcosystemLayer} showOrdinance={false} showEffectivenessSummary={false} ordinances={[]} selectedComponentId={selectedComponentId} onComponentSelect={(componentId) => selectComponent(selectedMpa, componentId)} authenticatedDetails />{settings.publicMap.showOrdinanceInformation && <BackendOrdinanceReadDetails mpaId={selectedMpa.id} componentId={selectedComponentId} dark />}<BackendSpatialDetails mpa={selectedMpa} selectedComponentId={selectedComponentId} onComponentSelect={(componentId) => selectComponent(selectedMpa, componentId)} /><div className="border-t border-slate-700 bg-slate-900 px-4 py-3 text-sm text-slate-100"><p className="font-semibold text-white">Management Effectiveness</p>{(() => { const assessment = getLatestReviewedEffectivenessForMpa(assessments, selectedMpa.id); const band = assessment ? getEffectivenessDisplayBand(assessment.overall) : undefined; return assessment && band ? <><p className="mt-1"><span className="font-medium">{band.label}</span> · {assessment.overall.toFixed(1)}%</p><p className="text-xs text-slate-500">{assessment.reportingPeriod} · {assessment.assessmentDate} · Reviewed</p><div className="mt-2 grid grid-cols-2 gap-1 text-xs">{Object.entries(assessment.scores).map(([key,value]) => <span key={key} className="capitalize">{key}: {value}%</span>)}</div><Link className="mt-3 inline-block text-xs font-medium text-blue-700 underline" to="/dashboard/effectiveness">View Effectiveness Details</Link></> : <p className="mt-1 text-xs text-slate-500">No reviewed effectiveness assessment available.</p>; })()}</div></div>}</SheetContent></Sheet>
  </div>;
}
