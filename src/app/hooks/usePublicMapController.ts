import { useCallback, useEffect, useMemo, useState } from "react";

import type { BasemapStyle } from "../components/spatial/BasemapToggle";
import type { MapColorMode } from "../components/spatial/MapColorModeSelector";
import { useEffectivenessAssessments } from "../components/spatial/useEffectivenessAssessments";
import type { MPA } from "../data/mockData";
import { getPublicEffectivenessStyle, getPublicMeatEffectivenessFromProjections, type PublicEffectivenessStyle } from "../lib/publicMeatEffectiveness";
import { usePublicMpas } from "./usePublicMpas";

/**
 * Phase 2F-I-B: the one controller of the public map (`/view-map`).
 *
 * It owns the state that is about WHAT the visitor is looking at, so any presentation (the current desktop and narrow-screen workspace,
 * and the dedicated phone layout planned for later phases) can read and change it without owning a second copy:
 *
 *   data         the published MPAs (one fetch per mount, never duplicated), loading, error, retry
 *   search       the query and the filtered list (name or barangay)
 *   selection    the selected MPA and component, and the select / dismiss actions (map and list use the SAME handlers)
 *   camera asks  focus (MPA or component), Fit all, selection pulse. These are REQUESTS that the single Leaflet map answers; the
 *                camera itself stays inside SimpleMapView, so a layout change can never reset it
 *   map colours  classification or Management Effectiveness (reviewed-only public projections, loaded on demand)
 *   basemap      the visitor's Street / Satellite choice over the system default
 *   incidents    the Approved Incidents overlay switch
 *   open request a counter bumped when a selection was made ON THE MAP, so a presentation that keeps its details in a sheet can open it
 *
 * What deliberately stays OUT of this controller: Leaflet's own camera and layers (SimpleMapView), layout state such as the list
 * panel, the details sheet and Expand map (SpatialWorkspace), the details panel's own scroll and accordion state, and the Reporting
 * Info sheet. Nothing here knows about breakpoints.
 */
export interface PublicMapController {
  // data
  publishedMpas: MPA[];
  loading: boolean;
  error: string | null;
  retry: () => void;
  // search
  query: string;
  setQuery: (query: string) => void;
  matches: MPA[];
  // selection
  selectedMpa: MPA | null;
  selectedComponentId: string | null;
  selectMpa: (mpa: MPA) => void;
  selectComponent: (mpa: MPA, componentId: string) => void;
  selectMpaFromMap: (mpa: MPA) => void;
  selectComponentFromMap: (mpa: MPA, componentId: string) => void;
  dismissSelection: () => void;
  /** Bumped by every selection made on the map; a presentation with a details sheet opens it when this changes. */
  mapSelectionRequest: number;
  // camera requests (answered by the single Leaflet map)
  focusMpaId: string | null;
  /** Changes whenever a focus on an MPA is asked for again, even if it is the MPA already focused. */
  focusMpaNonce: number;
  /** Asks the map to frame this MPA (again, if it is already the focused one) without changing the selection. */
  focusMpa: (mpa: MPA) => void;
  focusComponentRequest: { mpaId: string; componentId: string; nonce: number } | null;
  fitAllRequest: number;
  requestFitAll: () => void;
  selectionPulseToken: number;
  /** Re-centres the map on the current selection (the component if one is selected, otherwise the MPA). */
  refocusSelection: () => void;
  // map colours
  colorMode: MapColorMode;
  setColorMode: (mode: MapColorMode) => void;
  /** What the map is actually drawn with: Management Effectiveness only once its reviewed-only data has loaded. */
  effectiveMode: MapColorMode;
  effectiveness: ReturnType<typeof useEffectivenessAssessments>;
  effectivenessFor: ((mpaId: string) => PublicEffectivenessStyle) | undefined;
  // basemap
  basemap: BasemapStyle;
  setBasemap: (style: BasemapStyle) => void;
  // incidents overlay
  showIncidents: boolean;
  toggleIncidents: () => void;
}

export function usePublicMapController({ defaultBasemap }: { defaultBasemap: BasemapStyle }): PublicMapController {
  const { mpas: publishedMpas, loading, error, retry } = usePublicMpas();
  const [selectedMpa, setSelectedMpa] = useState<MPA | null>(null);
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(null);
  const [basemapOverride, setBasemap] = useState<BasemapStyle>();
  const [colorMode, setColorMode] = useState<MapColorMode>("classification");
  const [showIncidents, setShowIncidents] = useState(false);
  const [query, setQuery] = useState("");
  const [fitAllRequest, setFitAllRequest] = useState(0);
  const [focusMpaId, setFocusMpaId] = useState<string | null>(null);
  const [focusMpaNonce, setFocusMpaNonce] = useState(0);
  const [focusComponentRequest, setFocusComponentRequest] = useState<{ mpaId: string; componentId: string; nonce: number } | null>(null);
  const [selectionPulseToken, setSelectionPulseToken] = useState(0);
  const [mapSelectionRequest, setMapSelectionRequest] = useState(0);

  const basemap: BasemapStyle = basemapOverride ?? defaultBasemap;

  // Management Effectiveness colouring: one load of the reviewed-only public projections feeds the polygons, the legend and the list. Until it
  // has loaded (or if it fails) everything stays on the MPA classification colours, so the three can never disagree.
  const effectiveness = useEffectivenessAssessments(colorMode === "effectiveness");
  const effectivenessAssessments = effectiveness.assessments;
  const effectiveMode: MapColorMode = colorMode === "effectiveness" && effectivenessAssessments ? "effectiveness" : "classification";
  useEffect(() => {
    if (effectiveness.error) setColorMode("classification");
  }, [effectiveness.error]);
  const effectivenessFor = useMemo(
    () => (effectivenessAssessments ? (mpaId: string) => getPublicEffectivenessStyle(getPublicMeatEffectivenessFromProjections(effectivenessAssessments, mpaId)) : undefined),
    [effectivenessAssessments],
  );

  const matches = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return normalized ? publishedMpas.filter((mpa) => `${mpa.name} ${mpa.barangay}`.toLowerCase().includes(normalized)) : publishedMpas;
  }, [publishedMpas, query]);

  const selectMpa = useCallback((mpa: MPA) => {
    setSelectedMpa(mpa);
    setSelectedComponentId(null);
    setFocusComponentRequest(null);
    setFocusMpaId(mpa.id);
  }, []);
  const selectComponent = useCallback((mpa: MPA, componentId: string) => {
    setSelectedMpa(mpa);
    setSelectedComponentId(componentId);
    setFocusMpaId(null);
    setFocusComponentRequest((previous) => ({ mpaId: mpa.id, componentId, nonce: (previous?.nonce || 0) + 1 }));
    setSelectionPulseToken((token) => token + 1);
  }, []);
  // A click or tap on a boundary selects exactly like the list does, and also raises a request so a presentation with a details sheet can open it.
  const selectMpaFromMap = useCallback((mpa: MPA) => {
    selectMpa(mpa);
    setMapSelectionRequest((value) => value + 1);
  }, [selectMpa]);
  const selectComponentFromMap = useCallback((mpa: MPA, componentId: string) => {
    selectComponent(mpa, componentId);
    setMapSelectionRequest((value) => value + 1);
  }, [selectComponent]);
  const dismissSelection = useCallback(() => {
    setSelectedMpa(null);
    setSelectedComponentId(null);
    setFocusMpaId(null);
    setFocusComponentRequest(null);
  }, []);
  const refocusSelection = useCallback(() => {
    if (!selectedMpa) return;
    if (selectedComponentId) selectComponent(selectedMpa, selectedComponentId);
    else { setFocusMpaId(selectedMpa.id); setFocusMpaNonce((value) => value + 1); }
  }, [selectedMpa, selectedComponentId, selectComponent]);
  const focusMpa = useCallback((mpa: MPA) => {
    setFocusMpaId(mpa.id);
    setFocusMpaNonce((value) => value + 1);
  }, []);

  const requestFitAll = useCallback(() => setFitAllRequest((value) => value + 1), []);
  const toggleIncidents = useCallback(() => setShowIncidents((value) => !value), []);

  return {
    publishedMpas, loading, error, retry,
    query, setQuery, matches,
    selectedMpa, selectedComponentId, selectMpa, selectComponent, selectMpaFromMap, selectComponentFromMap, dismissSelection, mapSelectionRequest,
    focusMpaId, focusMpaNonce, focusMpa, focusComponentRequest, fitAllRequest, requestFitAll, selectionPulseToken, refocusSelection,
    colorMode, setColorMode, effectiveMode, effectiveness, effectivenessFor,
    basemap, setBasemap,
    showIncidents, toggleIncidents,
  };
}
