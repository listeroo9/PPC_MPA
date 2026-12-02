import { useEffect, useMemo, useRef, useState } from "react";
import { LoadingState } from "../components/ds/LoadingState";
import { Link } from "react-router";
import { LocateFixed, Pencil, Search, X, ShieldAlert } from "lucide-react";
import { Button } from "../components/ui/button";
import { BackendOrdinanceReadDetails } from "../components/BackendOrdinanceReadDetails";
import { Input } from "../components/ui/input";
import { SpatialWorkspace, SPATIAL_COMPASS_CLASS } from "../components/spatial/SpatialWorkspace";
import { MpaListPanel } from "../components/spatial/MpaListPanel";
import { MapLegend } from "../components/spatial/MapLegend";
import { MapColorModeSelector, type MapColorMode } from "../components/spatial/MapColorModeSelector";
import { useEffectivenessAssessments } from "../components/spatial/useEffectivenessAssessments";
import type { BasemapStyle } from "../components/spatial/BasemapToggle";
import { InlineAlert } from "../components/ds/InlineAlert";
import { Label } from "../components/ui/label";
import { SimpleMapView } from "../components/SimpleMapView";
import { BackendSpatialDetails } from "../components/BackendSpatialDetails";
import { useMpa } from "../contexts/MpaContext";
import { useSpatial, useSpatialDemand } from "../contexts/SpatialContext";
import { MPA } from "../data/mockData";
import { useSystemSettings } from "../lib/systemSettings";
import { PublicMpaDetails } from "./PublicMapViewer";
import { presentMeatResult, reviewedResultFromPublic } from "../lib/meatReporting";
import { getApiErrorMessage } from "../api/errors.ts";
import { toast } from "sonner";

export function AuthenticatedMap() {
  const { searchMpas, getMpaById } = useMpa();
  const { spatialMpas, componentLoading, componentErrors, boundaryErrors } = useSpatial();
  useSpatialDemand();
  const settings = useSystemSettings();
  const [selectedMpa, setSelectedMpa] = useState<MPA | null>(null);
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [fitAllRequest, setFitAllRequest] = useState(0);
  const [focusMpaId, setFocusMpaId] = useState<string | null>(null);
  const [focusComponentRequest, setFocusComponentRequest] = useState<{ mpaId: string; componentId: string; nonce: number } | null>(null);
  const [selectionPulseToken, setSelectionPulseToken] = useState(0);
  const [baseMap, setBaseMap] = useState<BasemapStyle>(() => settings.publicMap.defaultBasemap);
  const [mapSelectionRequest, setMapSelectionRequest] = useState(0);
  const [colorMode, setColorMode] = useState<MapColorMode>("classification");
  // The backend's latest reviewed assessment per MPA (public projection, reviewed only; the same data for Staff and Admin). Loaded once
  // for the colouring or once an MPA is first selected, and kept: selecting other MPAs makes no further request.
  const [effectivenessWanted, setEffectivenessWanted] = useState(false);
  const effectiveness = useEffectivenessAssessments(colorMode === "effectiveness" || effectivenessWanted);
  const effectiveMode: MapColorMode = colorMode === "effectiveness" && effectiveness.assessments ? "effectiveness" : "classification";
  useEffect(() => {
    if (effectiveness.error) setColorMode("classification");
  }, [effectiveness.error]);
  const [showIncidents, setShowIncidents] = useState(false);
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
        setDetailError(getApiErrorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
  };
  const selectMpa = (mpa: MPA) => {
    setEffectivenessWanted(true);
    loadMpaDetails(spatialMpasRef.current.find((candidate) => candidate.id === mpa.id) ?? mpa);
    setSelectedComponentId(null);
    setFocusComponentRequest(null);
    setFocusMpaId(mpa.id);
  };
  const selectComponent = (mpa: MPA, componentId: string) => {
    setEffectivenessWanted(true);
    loadMpaDetails(mpa);
    setSelectedComponentId(componentId);
    setFocusMpaId(null);
    setFocusComponentRequest((previous) => ({
      mpaId: mpa.id,
      componentId,
      nonce: (previous?.nonce || 0) + 1,
    }));
    setSelectionPulseToken((token) => token + 1);
  };
  const dismissSelectedMpa = () => {
    detailRequestRef.current?.abort();
    setSelectedMpa(null);
    setSelectedComponentId(null);
    setFocusMpaId(null);
    setFocusComponentRequest(null);
    setDetailLoading(false);
    setDetailError(null);
  };

  const effectivenessSummary = selectedMpa ? (() => {
    const projection = effectiveness.assessments?.find((item) => item.mpa_id === selectedMpa.id);
    const latest = projection ? reviewedResultFromPublic(projection, selectedMpa.name) : undefined;
    const result = latest?.result;
    return (
      <div className="space-y-1 border-t border-line px-4 py-3 text-sm text-fg" data-testid="map-effectiveness-summary">
        <p className="font-semibold">Management Effectiveness</p>
        {effectiveness.error ? (
          <p className="text-xs text-danger">Unavailable: the reviewed MEAT results could not be loaded.</p>
        ) : !effectiveness.assessments ? (
          <p className="text-xs text-fg-secondary" role="status">Loading the latest reviewed MEAT assessment…</p>
        ) : latest ? (
          <>
            {result ? (
              <>
                <p><span className="font-medium">{result.managementLevelAchieved}</span> · {result.overallRating}</p>
                <p className="text-xs text-fg-secondary">Total score {result.totalCumulativeScore}{latest.assessmentDate ? ` · reviewed assessment of ${latest.assessmentDate}` : ""} (MEAT 2011, backend result)</p>
              </>
            ) : (
              <p className="text-xs text-fg-secondary">{presentMeatResult(latest, { establishmentRecorded: Boolean(selectedMpa.dateEstablished) }).text}</p>
            )}
            <Link className="inline-block pt-1 text-xs font-medium text-link underline underline-offset-4" to="/dashboard/effectiveness">View Effectiveness Details</Link>
          </>
        ) : (
          <>
            {/* The map reads the public projection, which covers only publicly listed MPAs: absence there is not proof that no reviewed assessment exists. */}
            <p className="text-xs text-fg-secondary">No published reviewed assessment. The map shows reviewed results only for publicly listed MPAs.</p>
            <Link className="inline-block pt-1 text-xs font-medium text-link underline underline-offset-4" to="/dashboard/effectiveness">View Effectiveness Details</Link>
          </>
        )}
      </div>
    );
  })() : null;

  const toggleClass = (on: boolean) => `${on ? "border-brand bg-selected text-fg hover:bg-selected" : ""}`;

  const detailContent = selectedMpa ? (
    <div className="divide-y divide-line">
      <div className="flex items-start justify-between gap-3 p-4">
        <div className="min-w-0">
          <p className="text-xs font-medium capitalize text-fg-secondary">{selectedMpa.type.replace(/-/g, " ")}</p>
          <p className="break-words text-base font-semibold text-fg">{selectedMpa.name}</p>
          <p className="mt-0.5 text-xs text-fg-secondary">{selectedMpa.barangay}, Puerto Princesa City</p>
          <p className="mt-0.5 text-xs text-fg-muted">
            Calculated GIS area: {Number.isFinite(selectedMpa.area) ? `${selectedMpa.area.toFixed(2)} ha` : "unavailable"}
          </p>
        </div>
        <div className="flex shrink-0 gap-1">
          <Button type="button" variant="secondary" size="icon" onClick={() => { if (selectedComponentId) selectComponent(selectedMpa, selectedComponentId); else setFocusMpaId(selectedMpa.id); }} aria-label={selectedComponentId ? "Zoom to selected boundary component" : "Zoom to selected MPA"}><LocateFixed aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" size="icon" onClick={dismissSelectedMpa} aria-label="Dismiss selected MPA"><X aria-hidden="true" /></Button>
        </div>
      </div>
      {detailLoading ? <LoadingState label="Loading current MPA details…" rows={2} className="p-4" /> : (
        <>
          <div className="space-y-3 p-4">
            <PublicMpaDetails mpa={selectedMpa} showEcosystem={settings.publicMap.showEcosystemLayer} showOrdinance={false} showEffectivenessSummary={false} selectedComponentId={selectedComponentId} onComponentSelect={(componentId) => selectComponent(selectedMpa, componentId)} authenticatedDetails />
            {settings.publicMap.showOrdinanceInformation && <BackendOrdinanceReadDetails mpaId={selectedMpa.id} componentId={selectedComponentId} dark />}
          </div>
          <BackendSpatialDetails mpa={selectedMpa} selectedComponentId={selectedComponentId} onComponentSelect={(componentId) => selectComponent(selectedMpa, componentId)} />
          {effectivenessSummary}
        </>
      )}
    </div>
  ) : undefined;

  return (
    <SpatialWorkspace
      title="View Map"
      description="Inspect MPA boundaries and read-only information."
      pageActions={(
        <>
          <MapColorModeSelector value={colorMode} onChange={setColorMode} />
          <Button type="button" variant="secondary" aria-pressed={showIncidents} onClick={() => setShowIncidents((value) => !value)} className={toggleClass(showIncidents)}><ShieldAlert aria-hidden="true" />Approved incidents</Button>
          <Button asChild variant="secondary"><Link to="/dashboard/map/edit"><Pencil aria-hidden="true" />Edit map</Link></Button>
        </>
      )}
      mapAction={<Button type="button" variant="secondary" aria-label="Fit all MPAs" onClick={() => setFitAllRequest((value) => value + 1)} className="shadow-[var(--shadow-2)]"><LocateFixed aria-hidden="true" />Fit all</Button>}
      alerts={(
        <>
          {spatialLoadErrors.length > 0 && (
            <InlineAlert tone="danger" role="alert" motion="enter">
              <p className="font-semibold">Some backend spatial data could not be loaded.</p>
              <ul className="list-inside list-disc">{spatialLoadErrors.map((item) => <li key={`${item.id}-${item.message}`}>{item.label}: {item.message}</li>)}</ul>
            </InlineAlert>
          )}
          {detailError && <InlineAlert tone="danger" role="alert" motion="enter">Unable to load MPA details: {detailError}</InlineAlert>}
          {effectiveness.error && <InlineAlert tone="warning" role="alert" motion="enter">Management effectiveness results unavailable: {effectiveness.error}. The map keeps the MPA classification colours; choose Management Effectiveness again to retry.</InlineAlert>}
        </>
      )}
      map={(
        <SimpleMapView
          mpas={activeMpas}
          onMpaSelect={(mpa) => { selectMpa(mpa); setMapSelectionRequest((value) => value + 1); }}
          onComponentSelect={(mpa, componentId) => { selectComponent(mpa, componentId); setMapSelectionRequest((value) => value + 1); }}
          nameLabels
          mapLabel="Map of marine protected areas"
          selectedMpaId={selectedMpa?.id}
          selectedComponentId={selectedComponentId}
          selectionPulseToken={selectionPulseToken}
          focusMpaId={focusMpaId}
          focusComponentRequest={focusComponentRequest}
          fitAllRequest={fitAllRequest}
          frameInitially
          hideLegend
          hideBaseMapControls
          componentLabelMode="selected-multi"
          compassClassName={SPATIAL_COMPASS_CLASS}
          baseMapStyle={baseMap}
          onBaseMapStyleChange={setBaseMap}
          colorMode={colorMode}
          effectivenessAssessments={effectiveness.assessments}
          showIncidentOverlay={showIncidents}
          usePublicGeometryEligibility={false}
        />
      )}
      basemap={baseMap}
      onBasemapChange={setBaseMap}
      legend={(
        <MapLegend showRecorded={false} showClassification colorMode={effectiveMode} showComponentTypes />
      )}
      mapStatus={spatialLoading ? <p className="rounded-md border border-line bg-surface px-3 py-2 text-sm text-fg shadow-[var(--shadow-2)]" role="status" aria-live="polite">Loading backend spatial components and current boundaries…</p> : undefined}
      listTitle="MPAs"
      listCount={matches.length}
      list={(
        <div>
          <div className="space-y-1.5 border-b border-line p-4">
            <Label htmlFor="authenticated-map-search" className="text-xs font-medium text-fg-secondary">Search MPA or barangay</Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden="true" />
              <Input id="authenticated-map-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search MPA or barangay" className="pl-8" />
            </div>
            {searchLoading && <p className="text-xs text-fg-secondary" role="status">Searching current MPA records…</p>}
            {searchError && <p className="text-xs text-danger" role="alert">Search failed: {searchError}</p>}
          </div>
          <MpaListPanel
            mpas={matches}
            selectedId={selectedMpa?.id ?? null}
            loading={spatialLoading}
            emptyMessage={query.trim() ? "No MPAs match that search." : "No MPAs are currently available."}
            onSelect={selectMpa}
          />
        </div>
      )}
      selectedLabel={selectedMpa?.name}
      detailTitle="Selected MPA"
      detail={detailContent}
      detailOpenRequest={mapSelectionRequest}
    />
  );
}
