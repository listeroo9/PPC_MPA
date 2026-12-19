import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { pointOnFeature } from "@turf/turf";
import type { Feature, MultiPolygon } from "geojson";
import "leaflet/dist/leaflet.css";
import "../../styles/leaflet.css";
import type { MPA, MpaSpatialComponent } from "../data/mockData";
import { buildMpaPopupHtml } from "../lib/mpaPopupHtml";
import { getPublicMpaProjections, hasValidPublishedPolygon } from "../lib/publicOrdinanceView";
import type { PublicMeatAssessmentProjection } from "../api/meat";
import { getPublicEffectivenessStyle, getPublicMeatEffectivenessFromProjections } from "../lib/publicMeatEffectiveness";
import { listPublicIncidentSummaries } from "../api/incidents";
import { componentLabelFromDisplayOrder } from "../lib/mpaSpatialComponents";
import { componentFocusPositions, getExplicitMpaSpatialComponent, getMpaComponentMapFeatures } from "../lib/mpaComponentMap";
import { boundaryStatusLabel } from "../lib/boundaryStatusLabels";
import { BasemapToggle } from "./spatial/BasemapToggle";
import { MapLegend } from "./spatial/MapLegend";
import { EffectivenessPatternDefs } from "./spatial/EffectivenessPatterns";
import type { MapColorMode } from "./spatial/MapColorModeSelector";
import { useMpa } from "../contexts/MpaContext";
import { useSystemSettings } from "../lib/systemSettings";
import { NorthArrow } from "./NorthArrow";
import {
  approximateRingArea,
  compareMpaComponentDrawOrder,
  getMpaClassificationColor,
  getMpaClassificationLegendEntries,
  getMpaComponentDepth,
  getMpaComponentPolygonStyle,
  type MpaComponentRole,
} from "../lib/mpaClassificationStyle.ts";
import { InlineAlert } from "./ds/InlineAlert";
import { distinctComponentName, horizontalHalfChord, labelAnchorForGeometry, labelSpotsForGeometry, maxAutomaticLabels, placeExternalLabels, placeLabels, type ComponentOutline, type ExternalLabelCandidate, type LabelCandidate, type LabelRect } from "../lib/mapLabels";
import { measurePick, resolvePick, type PickCandidate, type PixelPoint } from "../lib/mapSelection";
import { getSpatialComponentTypeStyle, spatialComponentTypeLabel } from "../lib/spatialComponentTypes";
import { summarizeMapLegendData, type MapLegendData } from "../lib/mapLegendData";
import { buildChooser, buildLeaderLine, buildNameLabel } from "./spatial/mapNameLabelDom";
import type { MpaSpatialGeometry } from "../data/mockData";
import { ESRI_IMAGERY_ATTRIBUTION, ESRI_IMAGERY_TILE_URL, OSM_ATTRIBUTION, OSM_TILE_URL } from "../lib/mapTiles";

delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
});

function isAuthenticatedGeometryEligible(mpa: MPA): boolean {
  return mpa.status === "active" && hasValidPublishedPolygon(mpa);
}

/** Pixels a mouse or trackpad press may drift and still be a click (Leaflet's default is 3). */
const MOUSE_CLICK_TOLERANCE_PX = 8;

interface SimpleMapViewProps {
  mpas?: MPA[];
  onCoordinateClick?: (lat: number, lng: number) => void;
  onMpaSelect?: (mpa: MPA) => void;
  onComponentSelect?: (mpa: MPA, componentId: string) => void;
  selectedMpaId?: string | null;
  selectedComponentId?: string | null;
  selectionPulseToken?: number;
  focusMpaId?: string | null;
  /** Bumped to ask for the MPA focus again when `focusMpaId` itself did not change (re-selecting the same MPA, or reopening a covered selection). */
  focusMpaNonce?: number;
  /**
   * Bumped (by the phone bottom sheet) after a meaningful sheet transition. The map then checks whether the selection is still adequately
   * visible above the sheet and, only if it is not, pans (never zooms) the minimum needed. No selection, or an adequately visible one: no movement.
   */
  ensureVisibleRequest?: number;
  focusComponentRequest?: { mpaId: string; componentId: string; nonce: number } | null;
  fitAllRequest?: number;
  /**
   * Phase 2F-H1: on first view only, frame the published MPAs when the configured default view does not show them well (not fully inside
   * the view, or tiny in it). A configured default that already shows them is kept; nothing re-frames after the visitor moves the map.
   */
  frameInitially?: boolean;
  hideLegend?: boolean;
  hideBaseMapControls?: boolean;
  /**
   * What the polygon colours mean: the MPA classification (default here, so embedded previews are unchanged), each polygon's own spatial
   * component type, or the latest REVIEWED MEAT assessment. The general-purpose maps pass the mode resolved by useMapColorMode, so polygons,
   * legend and list never show different things.
   */
  colorMode?: MapColorMode;
  /** Called with what the legend needs about the polygons actually drawn (see summarizeMapLegendData). */
  onLegendDataChange?: (data: MapLegendData) => void;
  effectivenessAssessments?: PublicMeatAssessmentProjection[] | null;
  showIncidentOverlay?: boolean;
  usePublicGeometryEligibility?: boolean;
  allowRecordedBoundaries?: boolean;
  publicSettings?: boolean;
  baseMapStyle?: "street" | "satellite";
  onBaseMapStyleChange?: (style: "street" | "satellite") => void;
  interactive?: boolean;
  hideZoomControl?: boolean;
  /** Phone public map: when the selection is cleared the camera stays where the visitor left it (default: fly back to the view from before the selection). */
  keepViewOnClear?: boolean;
  /**
   * Phone public map: a component whose name does not fit inside its polygon gets its name just OUTSIDE it, joined by a thin leader line that
   * ends inside the component (never crossing another component, label or leader). Off elsewhere: the other maps keep their labels as they were.
   */
  externalComponentLabels?: boolean;
  /**
   * `all` (default, public map): every component letter is drawn. `selected-multi` (authenticated maps): letters are only
   * drawn for the SELECTED MPA and only when it has two or more component boundaries, because a single boundary has
   * nothing to disambiguate and unselected MPAs would just add noise.
   */
  componentLabelMode?: "all" | "selected-multi";
  /** Overrides the compass position (the default keeps the public map's placement). */
  compassClassName?: string;
  /**
   * MOBILE-01 (D): show Leaflet's own "Leaflet |" prefix in the map credit (default). It is optional (not a provider requirement), so a
   * constrained phone screen may drop it; the providers' credits (OpenStreetMap, Esri) are never removed or shortened.
   */
  attributionPrefix?: boolean;
  /**
   * Draw real MPA and component names on the map (adaptive: zoom, collisions, controls and panels are respected) and show a name tooltip on
   * hover. Off by default; the public and authenticated View Map turn it on.
   */
  nameLabels?: boolean;
  /** Accessible name of the map region. */
  mapLabel?: string;
}

/** Everything the label pass needs about one MPA, captured when the layers are built. */
interface LabelSource {
  mpaId: string;
  mpaName: string;
  components: Array<{ id: string; name: string; type?: string; role: MpaComponentRole; geometry: MpaSpatialGeometry; parentId?: string }>;
}

interface ComponentLayerOptions extends L.PolylineOptions {
  mpaId: string;
  componentId?: string;
  displayOrder?: number;
  parentComponentId?: string;
}

interface ComponentLayerRecord {
  mpaId: string;
  componentId?: string;
  color: string;
  /** Outline tone for effectiveness colouring (light fills need a darker edge); undefined for classification colouring. */
  strokeBase?: string;
  /** Component Type colouring: a parent keeps only a faint fill so its children's colours stay readable (POL-02 D5). */
  reduceParentFill: boolean;
  boundaryStatus?: string;
  role: MpaComponentRole;
  depth: number;
  area: number;
  layers: L.Polygon[];
  /** What a click on this boundary selects (the owning MPA, and the component when it has an id). */
  mpa: MPA;
  name: string;
  typeLabel?: string;
}

function componentLabelAnchor(component: MpaSpatialComponent): L.LatLng | undefined {
  if (component.geometry.polygons.length === 0
    || component.geometry.polygons.some((polygon) => polygon.exterior.length < 3)) {
    return undefined;
  }
  const geometry: Feature<MultiPolygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "MultiPolygon",
      coordinates: component.geometry.polygons.map((polygon) => [
        polygon.exterior,
        ...(polygon.holes || []),
      ]),
    },
  };
  const [longitude, latitude] = pointOnFeature(geometry).geometry.coordinates;
  return L.latLng(latitude, longitude);
}

function mpaMapPositions(mpa: MPA): Array<[number, number]> {
  return getMpaComponentMapFeatures(mpa).flatMap(({ polygon }) =>
    polygon.exterior.map(([longitude, latitude]) => [latitude, longitude] as [number, number]),
  );
}

export function PublicMpaTypeLegend({ className = "" }: { className?: string }) {
  return (
    <div className={`space-y-2 ${className}`}>
      {getMpaClassificationLegendEntries().map(({ color, label }) => (
        <div key={label} className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="h-4 w-4 shrink-0 rounded border border-line-strong"
            style={{ backgroundColor: color }}
          />
          <span className="text-sm">{label}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * Phase 2F-I-D: how many pixels of the map's bottom edge a phone bottom sheet currently covers. The sheet marks its wrapper with
 * `data-map-bottom-obstruction`; it is read from the DOM at the moment a camera request is answered, so focus always uses the sheet's final
 * height and a later height change never moves the camera by itself. Zero when there is no such element (desktop, tablet, other pages).
 */
function bottomObstruction(map: L.Map): number {
  const frame = map.getContainer().closest("[data-map-frame]");
  const sheet = frame?.querySelector("[data-map-bottom-obstruction]");
  if (!sheet) return 0;
  const covered = map.getContainer().getBoundingClientRect().bottom - sheet.getBoundingClientRect().top;
  return Math.max(0, Math.min(Math.round(covered), Math.round(map.getSize().y * 0.7)));
}

function SimpleMapViewComponent({
  mpas,
  onCoordinateClick,
  onMpaSelect,
  onComponentSelect,
  selectedMpaId,
  selectedComponentId,
  selectionPulseToken = 0,
  focusMpaId,
  focusMpaNonce,
  ensureVisibleRequest,
  focusComponentRequest,
  fitAllRequest,
  frameInitially = false,
  hideLegend = false,
  hideBaseMapControls = false,
  colorMode = "classification",
  onLegendDataChange,
  effectivenessAssessments = null,
  showIncidentOverlay = false,
  usePublicGeometryEligibility = true,
  allowRecordedBoundaries = false,
  publicSettings = false,
  baseMapStyle,
  onBaseMapStyleChange,
  interactive = true,
  hideZoomControl = false,
  keepViewOnClear = false,
  externalComponentLabels = false,
  componentLabelMode = "all",
  compassClassName,
  attributionPrefix = true,
  nameLabels = false,
  mapLabel = "Map",
}: SimpleMapViewProps = {}) {
  const { activeMpas, publicMpas } = useMpa();
  const mapMpas = mpas ?? publicMpas;
  const mapDisplayMpas = useMemo(() => {
    if (!mpas && usePublicGeometryEligibility) return getPublicMpaProjections(mapMpas);
    if (mpas && allowRecordedBoundaries) return mapMpas.filter((mpa) => mpa.status === "active");
    return mapMpas.filter((mpa) => (mpas
      ? hasValidPublishedPolygon(mpa)
      : isAuthenticatedGeometryEligible(mpa)));
  }, [allowRecordedBoundaries, mapMpas, mpas, usePublicGeometryEligibility]);
  // What the legend needs to know about the polygons actually drawn (recorded classifications, fallback component types). The page's own
  // legend receives it through onLegendDataChange, so a legend row exists exactly when such a polygon is on the map.
  const legendData = useMemo(() => summarizeMapLegendData(mapDisplayMpas), [mapDisplayMpas]);
  const legendDataKey = JSON.stringify(legendData);
  const onLegendDataChangeRef = useRef(onLegendDataChange);
  onLegendDataChangeRef.current = onLegendDataChange;
  useEffect(() => { onLegendDataChangeRef.current?.(legendData); }, [legendDataKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const settings = useSystemSettings(publicSettings);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  // Leaflet's default prefix, kept so a constrained phone screen can drop it and a larger one can restore it (see `attributionPrefix`).
  const defaultAttributionPrefixRef = useRef<string | false | undefined>(undefined);
  const polygonLayerRef = useRef<L.LayerGroup | null>(null);
  const componentLabelLayerRef = useRef<L.LayerGroup | null>(null);
  const labelMarkersByMpaRef = useRef<Map<string, L.Marker[]>>(new Map());
  const componentLayersRef = useRef<Map<string, ComponentLayerRecord>>(new Map());
  const incidentLayerRef = useRef<L.LayerGroup | null>(null);
  const streetRef = useRef<L.TileLayer | null>(null);
  const satelliteRef = useRef<L.TileLayer | null>(null);
  const onCoordinateClickRef = useRef(onCoordinateClick);
  const onMpaSelectRef = useRef(onMpaSelect);
  const onComponentSelectRef = useRef(onComponentSelect);
  const selectedMpaIdRef = useRef(selectedMpaId);
  const selectedComponentIdRef = useRef(selectedComponentId);
  const hoveredMpaIdRef = useRef<string | null>(null);
  const hoveredComponentIdRef = useRef<string | null>(null);
  const previousPulseTokenRef = useRef(selectionPulseToken);
  const previousViewportRef = useRef<{ center: L.LatLng; zoom: number } | null>(null);
  const previousFocusIdRef = useRef<string | null>(null);
  const labelPaneRef = useRef<HTMLElement | null>(null);
  const labelSourcesRef = useRef<LabelSource[]>([]);
  const labelFrameRef = useRef<number | null>(null);
  const placedComponentIdsRef = useRef<Set<string>>(new Set());
  const markerComponentRef = useRef<WeakMap<L.Marker, string>>(new WeakMap());
  /** Letter chips that carry a Draft / Pending boundary status (recorded boundaries, Admin Map Editor): never replaced by a name label. */
  const statusMarkerRef = useRef<WeakSet<L.Marker>>(new WeakSet());
  /** Where each component letter chip sits by default, the rectangles taken by the last label pass (names and controls), so a chip can avoid them. */
  const markerHomeRef = useRef<WeakMap<L.Marker, L.LatLng>>(new WeakMap());
  const labelTakenRef = useRef<LabelRect[]>([]);
  const scheduleLabelsRef = useRef<() => void>(() => undefined);
  const computeLabelsRef = useRef<() => void>(() => undefined);
  const pickAtRef = useRef<(latlng: L.LatLng) => void>(() => undefined);
  // where the last mouse press happened: a click that follows it means THAT point (the release may have drifted onto a neighbour)
  const lastPressRef = useRef<{ point: L.Point; latlng: L.LatLng; at: number } | null>(null);
  const intendedLatLngRef = useRef((event: L.LeafletMouseEvent): L.LatLng => event.latlng);
  const obstacleObserverRef = useRef<ResizeObserver | null>(null);
  const observedObstaclesRef = useRef<Set<Element>>(new Set());
  const nameLabelsRef = useRef(nameLabels);
  nameLabelsRef.current = nameLabels;
  const [internalBaseMap, setInternalBaseMap] = useState<"street" | "satellite">(() => mpas ? "street" : settings.publicMap.defaultBasemap);
  const baseMap = baseMapStyle ?? internalBaseMap;
  const baseMapRef = useRef(baseMap);
  baseMapRef.current = baseMap;
  const changeBaseMap = (style: "street" | "satellite") => {
    setInternalBaseMap(style);
    onBaseMapStyleChange?.(style);
  };
  const [incidentSummaries, setIncidentSummaries] = useState<Array<{ mpaId: string; activeCount: number }>>([]);
  const [overlayErrors, setOverlayErrors] = useState<{ incidents?: string }>({});

  useEffect(() => {
    if (!showIncidentOverlay) {
      setIncidentSummaries([]);
      setOverlayErrors((current) => ({ ...current, incidents: undefined }));
      return;
    }
    setOverlayErrors((current) => ({ ...current, incidents: undefined }));
    const controller = new AbortController();
    let active = true;
    listPublicIncidentSummaries(controller.signal)
      .then((summaries) => {
        if (active) setIncidentSummaries(summaries);
      })
      .catch((error: unknown) => {
        if (active && !controller.signal.aborted) {
          setOverlayErrors((current) => ({ ...current, incidents: `Incident summaries unavailable: ${error instanceof Error ? error.message : "Unknown error"}` }));
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [showIncidentOverlay]);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    // A press that moves Leaflet's default 3px between mousedown and mouseup counts as a DRAG and never produces a click. A real mouse or
    // trackpad press always drifts a little, so boundary clicks (and the pick tolerance below) were being swallowed on laptops while phone
    // taps (their own tap handler) and ordinary buttons worked. Fine pointers get a more forgiving click; a real drag still pans.
    const finePointer = !window.matchMedia?.("(pointer: coarse)").matches;
    const map = L.map(mapContainerRef.current, {
      dragging: interactive,
      scrollWheelZoom: interactive,
      doubleClickZoom: interactive,
      boxZoom: interactive,
      keyboard: interactive,
      touchZoom: interactive,
      zoomControl: interactive && !hideZoomControl,
      wheelPxPerZoomLevel: 100,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      wheelDebounceTime: 45,
      worldCopyJump: false,
      minZoom: 3,
    }).setView([settings.map.defaultCenter.lat, settings.map.defaultCenter.lng], settings.map.defaultZoom);
    // The drag threshold lives on the map pane's Draggable (not a documented Map option), so set it there.
    const paneDraggable = (map.dragging as unknown as { _draggable?: { options: { clickTolerance: number } } })._draggable;
    if (finePointer && paneDraggable) paneDraggable.options.clickTolerance = MOUSE_CLICK_TOLERANCE_PX;

    const street = L.tileLayer(OSM_TILE_URL, {
      attribution:
        OSM_ATTRIBUTION,
      noWrap: true,
    });
    const satellite = L.tileLayer(
      ESRI_IMAGERY_TILE_URL,
      { attribution: ESRI_IMAGERY_ATTRIBUTION, noWrap: true },
    );

    street.addTo(map);
    streetRef.current = street;
    satelliteRef.current = satellite;

    polygonLayerRef.current = L.layerGroup().addTo(map);
    componentLabelLayerRef.current = L.layerGroup().addTo(map);
    incidentLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    // Name labels live in their own pane: above the polygons, below markers and controls, and never a pointer target.
    const labelPane = map.createPane("spatial-name-labels");
    labelPane.style.zIndex = "450";
    labelPane.style.pointerEvents = "none";
    labelPane.setAttribute("aria-hidden", "true");
    labelPane.classList.add("spatial-name-layer");
    labelPaneRef.current = labelPane;
    const scheduleLabels = () => {
      if (labelFrameRef.current !== null) return;
      labelFrameRef.current = requestAnimationFrame(() => {
        labelFrameRef.current = null;
        computeLabelsRef.current();
      });
    };
    scheduleLabelsRef.current = scheduleLabels;
    map.on("moveend zoomend resize", scheduleLabels);
    // while a zoom animates, hide the labels (they would slide off their polygons); the pass after zoomend draws them again
    map.on("zoomstart", () => labelPane.classList.add("spatial-name-layer--moving"));

    // Add click handler for coordinate capture; a click that misses every boundary still selects a clearly nearby one (thin or tiny polygons).
    map.on('click', (e: L.LeafletMouseEvent) => {
      const callback = onCoordinateClickRef.current;
      if (callback) {
        const { lat, lng } = e.latlng;
        callback(lat, lng);
      } else if (onMpaSelectRef.current || onComponentSelectRef.current) {
        pickAtRef.current(intendedLatLngRef.current(e));
      }
    });

    // A browser only sends `click` when the press and the release land on the SAME element. On a small or thin boundary (an island zone inside a
    // large reserve) a few pixels of hand drift between mousedown and mouseup moves the pointer onto the parent polygon, so NO click is sent and the
    // boundary silently does nothing, while a phone tap (no drift) and an ordinary button (a big target) work. When a short press ends without any
    // click, select what was under the pointer when it was PRESSED. A real click, a drag, a shift-drag and the coordinate-capture mode are untouched.
    const container = map.getContainer();
    let press: { point: L.Point; latlng: L.LatLng; at: number } | null = null;
    let lastClickAt = 0;
    container.addEventListener("click", () => { lastClickAt = performance.now(); }, true);
    intendedLatLngRef.current = (event: L.LeafletMouseEvent) => {
      const down = lastPressRef.current;
      if (!down || performance.now() - down.at > 1500) return event.latlng;
      const here = map.mouseEventToContainerPoint(event.originalEvent as MouseEvent);
      return Math.abs(here.x - down.point.x) + Math.abs(here.y - down.point.y) <= MOUSE_CLICK_TOLERANCE_PX ? down.latlng : event.latlng;
    };
    map.on("mousedown", (e: L.LeafletMouseEvent) => {
      const original = e.originalEvent as MouseEvent;
      press = original.button === 0 && !original.shiftKey ? { point: map.mouseEventToContainerPoint(original), latlng: e.latlng, at: performance.now() } : null;
      lastPressRef.current = press;
    });
    map.on("mouseup", (e: L.LeafletMouseEvent) => {
      const start = press;
      press = null;
      if (!start || onCoordinateClickRef.current || !(onMpaSelectRef.current || onComponentSelectRef.current)) return;
      const end = map.mouseEventToContainerPoint(e.originalEvent as MouseEvent);
      if (Math.abs(end.x - start.point.x) + Math.abs(end.y - start.point.y) > MOUSE_CLICK_TOLERANCE_PX) return;
      // the browser's own click (if any) follows the mouseup immediately; only when none arrived is the press treated as the click
      window.setTimeout(() => {
        if (lastClickAt >= start.at || mapRef.current !== map) return;
        const dragged = (map.dragging as unknown as { moved?: () => boolean }).moved?.() ?? false;
        if (!dragged) pickAtRef.current(start.latlng);
      }, 40);
    });

    return () => {
      if (labelFrameRef.current !== null) cancelAnimationFrame(labelFrameRef.current);
      labelFrameRef.current = null;
      obstacleObserverRef.current?.disconnect();
      obstacleObserverRef.current = null;
      observedObstaclesRef.current.clear();
      labelPaneRef.current = null;
      map.remove();
      mapRef.current = null;
      streetRef.current = null;
      satelliteRef.current = null;
      polygonLayerRef.current = null;
      componentLabelLayerRef.current = null;
      componentLayersRef.current.clear();
      incidentLayerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const container = mapContainerRef.current;
    const map = mapRef.current;
    if (!container || !map) return;
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    onCoordinateClickRef.current = onCoordinateClick;
  }, [onCoordinateClick]);

  useEffect(() => {
    const layerGroup = polygonLayerRef.current;
    if (!layerGroup) return;

    layerGroup.clearLayers();
    labelSourcesRef.current = [];
    componentLabelLayerRef.current?.clearLayers();
    labelMarkersByMpaRef.current.clear();
    componentLayersRef.current.clear();
    incidentLayerRef.current?.clearLayers();
    const incidentCounts = new Map(incidentSummaries.map((summary) => [summary.mpaId, summary.activeCount]));

    mapDisplayMpas.forEach((mpa) => {
      // One mapping decides the colour (lib/publicMeatEffectiveness); an MPA with no reviewed assessment is "No Reviewed Assessment", never a guess.
      const effectivenessStyle = colorMode === "effectiveness" && effectivenessAssessments
        ? getPublicEffectivenessStyle(getPublicMeatEffectivenessFromProjections(effectivenessAssessments, mpa.id))
        : null;
      // Whole-MPA colour (Management Effectiveness or MPA Classification). In the Component Type colouring each polygon instead takes its own
      // stored component type below (never the MPA's, never one guessed from a name), so one MPA can show several colours.
      const mpaColor = effectivenessStyle?.color ?? getMpaClassificationColor(mpa.type);
      const componentColouring = colorMode === "component-type";
      const labeledComponents = new Set<string>();
      const labelSource: LabelSource = { mpaId: mpa.id, mpaName: mpa.name, components: [] };
      const features = getMpaComponentMapFeatures(mpa);
      const activeIncidentCount = incidentCounts.get(mpa.id) ?? 0;
      if (showIncidentOverlay && activeIncidentCount > 0) {
        const validPolygons = features.filter(({ polygon }) => polygon.exterior.length >= 3);
        if (validPolygons.length > 0) {
          const geometry: Feature<MultiPolygon> = {
            type: "Feature",
            properties: {},
            geometry: {
              type: "MultiPolygon",
              coordinates: validPolygons.map(({ polygon }) => [
                polygon.exterior,
                ...(polygon.holes || []),
              ]),
            },
          };
          const [longitude, latitude] = pointOnFeature(geometry).geometry.coordinates;
          L.marker([latitude, longitude], {
            interactive: false,
            keyboard: false,
            zIndexOffset: 1000,
            icon: L.divIcon({
              className: "field-incident-map-count",
              html: `<span title="${activeIncidentCount} active approved incidents">${activeIncidentCount}</span>`,
              iconSize: [36, 36],
              iconAnchor: [18, 18],
            }),
          }).addTo(incidentLayerRef.current!);
        }
      }
      const parentById = new Map<string, string | undefined>();
      const renderedParentIds = new Set<string>();
      features.forEach((feature) => {
        if (!feature.componentId) return;
        parentById.set(feature.componentId, feature.parentComponentId || undefined);
        if (feature.parentComponentId) renderedParentIds.add(feature.parentComponentId);
      });
      features.forEach((feature) => {
        const ring = feature.polygon.exterior;
        if (ring.length < 3) return;
        const depth = getMpaComponentDepth(feature.componentId, parentById);
        const role: MpaComponentRole = depth > 0
          ? "child"
          : feature.componentId && renderedParentIds.has(feature.componentId) ? "parent" : "standalone";
        const identityKey = feature.componentId
          ? `${feature.mpaId}:${feature.componentId}`
          : `${feature.mpaId}:legacy`;
        const boundaryStatus = allowRecordedBoundaries
          ? feature.component?.boundaryVersions?.[0]?.status
          : undefined;
        // A legacy whole-MPA boundary has no component and so no component type: it is "Type not recorded", not "Unrecognized".
        const color = componentColouring ? getSpatialComponentTypeStyle(feature.component?.componentType).color : mpaColor;
        let record = componentLayersRef.current.get(identityKey);
        if (!record) {
          record = {
            mpaId: feature.mpaId,
            componentId: feature.componentId,
            color,
            strokeBase: effectivenessStyle?.strokeBase,
            reduceParentFill: componentColouring,
            boundaryStatus,
            role,
            depth,
            area: 0,
            layers: [],
            mpa,
            name: feature.component?.name || mpa.name,
            typeLabel: feature.component?.componentType ? spatialComponentTypeLabel(feature.component.componentType) : undefined,
          };
          componentLayersRef.current.set(identityKey, record);
        }
        record.area += approximateRingArea(ring);
        if (feature.componentId && feature.component && !labelSource.components.some((entry) => entry.id === feature.componentId)) {
          labelSource.components.push({ id: feature.componentId, name: feature.component.name || mpa.name, type: feature.component.componentType, role, geometry: feature.component.geometry, parentId: feature.parentComponentId || undefined });
        }
        const layerOptions: ComponentLayerOptions = {
          ...getMpaComponentPolygonStyle({ classificationColor: color, strokeBase: effectivenessStyle?.strokeBase, boundaryStatus, role, reduceParentFill: componentColouring }),
          className: effectivenessStyle ? `mpa-effectiveness mpa-effectiveness--${effectivenessStyle.pattern}` : componentColouring ? "mpa-component-type" : undefined,
          interactive,
          mpaId: feature.mpaId,
          componentId: feature.componentId,
          displayOrder: feature.displayOrder,
          parentComponentId: feature.parentComponentId,
        };
        const polygon = L.polygon(
          [feature.polygon.exterior, ...(feature.polygon.holes || [])]
            .map((coordinates) => coordinates.map(([longitude, latitude]) => [latitude, longitude] as [number, number])),
          layerOptions,
        );
        const hasSelectHandlers = Boolean(onComponentSelectRef.current || onMpaSelectRef.current);
        if (hasSelectHandlers) {
          // A click is resolved against EVERY boundary under the pointer (nested components -> the deepest; overlap that cannot be resolved
          // -> a small chooser), not just whichever path the browser reports. stopPropagation keeps the map-level miss handler out of it.
          polygon.on("click", (event: L.LeafletMouseEvent) => {
            L.DomEvent.stopPropagation(event);
            pickAtRef.current(intendedLatLngRef.current(event));
          });
          if (feature.componentId && onComponentSelectRef.current) {
            polygon.on("mouseover", () => {
              hoveredMpaIdRef.current = feature.mpaId;
              hoveredComponentIdRef.current = feature.componentId || null;
              applyComponentStyles();
            });
            polygon.on("mouseout", () => {
              hoveredMpaIdRef.current = null;
              hoveredComponentIdRef.current = null;
              applyComponentStyles();
            });
          }
        }
        // Phase 2F-H1: no hover tooltip. The automatic place-name labels identify features; full names and types live in the details.
        if (settings.publicMap.showMpaInformation && !onMpaSelect && !onComponentSelect) {
          polygon.bindPopup(buildMpaPopupHtml(mpa, settings.publicMap), { maxWidth: 320 });
        }
        polygon.addTo(layerGroup);
        record.layers.push(polygon);
        if (feature.componentId && feature.component && feature.displayOrder !== undefined && !labeledComponents.has(feature.componentId)) {
          labeledComponents.add(feature.componentId);
          const label = componentLabelFromDisplayOrder(feature.displayOrder);
          const anchor = label ? componentLabelAnchor(feature.component) : undefined;
          if (label && anchor) {
            const marker = L.marker(anchor, {
              interactive: false,
              keyboard: false,
              icon: L.divIcon({
                className: `spatial-component-map-label${boundaryStatus === "pending" ? " spatial-component-map-label--pending" : boundaryStatus === "draft" ? " spatial-component-map-label--draft" : ""}`,
                html: `<span>${label}${boundaryStatus === "pending" || boundaryStatus === "draft" ? ` · ${boundaryStatusLabel(boundaryStatus)}` : ""}</span>`,
                iconSize: boundaryStatus === "pending" || boundaryStatus === "draft" ? [180, 28] : [28, 24],
                iconAnchor: boundaryStatus === "pending" || boundaryStatus === "draft" ? [90, 14] : [14, 12],
              }),
            });
            markerComponentRef.current.set(marker, feature.componentId);
            if (boundaryStatus === "pending" || boundaryStatus === "draft") statusMarkerRef.current.add(marker);
            markerHomeRef.current.set(marker, anchor);
            if (componentLabelMode === "all") marker.addTo(componentLabelLayerRef.current!);
            else labelMarkersByMpaRef.current.set(mpa.id, [...(labelMarkersByMpaRef.current.get(mpa.id) ?? []), marker]);
          }
        }
      });
      labelSourcesRef.current.push(labelSource);
    });
    applyLabelSelection();
    updateComponentLabelVisibility();
    applyComponentStyles();
    scheduleLabelsRef.current();
  }, [activeMpas, mapDisplayMpas, mapMpas, mpas, interactive, settings.publicMap, colorMode, effectivenessAssessments, nameLabels, showIncidentOverlay, incidentSummaries, usePublicGeometryEligibility, allowRecordedBoundaries]);

  const applyComponentStyles = () => {
    const selectedMpa = selectedMpaIdRef.current;
    const selectedComponent = selectedComponentIdRef.current;
    const hoveredMpa = hoveredMpaIdRef.current;
    const hoveredComponent = hoveredComponentIdRef.current;
    const drawOrder: Array<{ record: ComponentLayerRecord; emphasis: number }> = [];
    componentLayersRef.current.forEach((record) => {
      const selectedGroup = selectedMpa === record.mpaId;
      const hoveredGroup = hoveredMpa === record.mpaId;
      const emphasized = selectedGroup || hoveredGroup;
      const selectedPart = selectedGroup && selectedComponent === record.componentId;
      const hoveredPart = hoveredGroup && hoveredComponent === record.componentId;
      record.layers.forEach((layer) => {
        layer.setStyle(getMpaComponentPolygonStyle({
          classificationColor: record.color,
          strokeBase: record.strokeBase,
          boundaryStatus: record.boundaryStatus,
          role: record.role,
          reduceParentFill: record.reduceParentFill,
          selectedPart,
          hoveredPart,
          emphasized,
        }));
        layer.getElement()?.classList.toggle("mpa-component-path--selected", selectedPart);
        layer.getElement()?.setAttribute("data-component-id", record.componentId ?? "");
        layer.getElement()?.classList.toggle("mpa-component-path--in-selection", selectedGroup);
      });
      drawOrder.push({ record, emphasis: selectedPart || hoveredPart ? 2 : emphasized ? 1 : 0 });
    });
    // Re-stack every pass so hover/selection never leaves a parent above its children.
    const map = mapRef.current;
    drawOrder
      .sort((left, right) => compareMpaComponentDrawOrder(
        { depth: left.record.depth, area: left.record.area, emphasis: left.emphasis },
        { depth: right.record.depth, area: right.record.area, emphasis: right.emphasis },
      ))
      .forEach(({ record }) => record.layers.forEach((layer) => {
        if (map?.hasLayer(layer)) layer.bringToFront();
      }));
  };

  /** `selected-multi`: draw letters for the selected MPA only, and only when it has two or more labelled components. */
  const applyLabelSelection = () => {
    if (componentLabelMode !== "selected-multi") return;
    const group = componentLabelLayerRef.current;
    if (!group) return;
    group.clearLayers();
    const markers = selectedMpaIdRef.current ? labelMarkersByMpaRef.current.get(selectedMpaIdRef.current) ?? [] : [];
    // With name labels on, a component whose NAME is drawn does not also get a letter chip (no duplicate marker); a component whose name had no
    // room keeps its letter, which is how the details list ("A", "B", ...) still maps to the map. A chip that says the boundary is a Draft or
    // Pending one is kept even when the name is drawn: a name alone must not make proposed geometry read as the accepted boundary (POL-02b).
    // A chip never sits on a drawn name, a control or another chip: it keeps its default spot when that is clear, otherwise takes another clear
    // spot inside its own polygon, and when there is none it stays at its default spot (the letter is how the details list maps to the map).
    const map = mapRef.current;
    const taken: LabelRect[] = nameLabelsRef.current ? [...labelTakenRef.current] : [];
    const view = map ? map.getSize() : null;
    const hits = (rect: LabelRect) => taken.some((other) => !(rect.x2 + 2 <= other.x1 || rect.x1 - 2 >= other.x2 || rect.y2 + 2 <= other.y1 || rect.y1 - 2 >= other.y2));
    if (markers.length >= 2) markers.forEach((marker) => {
      const componentId = markerComponentRef.current.get(marker);
      if (nameLabelsRef.current && componentId && placedComponentIdsRef.current.has(componentId) && !statusMarkerRef.current.has(marker)) return;
      const home = markerHomeRef.current.get(marker);
      if (!map || !view || !home || !nameLabelsRef.current) { marker.addTo(group); return; }
      const geometry = labelSourcesRef.current.flatMap((source) => source.components).find((component) => component.id === componentId)?.geometry;
      const options = [home, ...(geometry ? labelSpotsForGeometry(geometry).map((spot) => L.latLng(spot.lat, spot.lng)) : [])];
      // Phone map: when nothing inside the polygon is clear, a chip may sit just OUTSIDE it, in the nearest clear spot (still beside its component)
      if (externalComponentLabels) {
        const centre = map.latLngToContainerPoint(home);
        for (const radius of [24, 36, 50]) for (let step = 0; step < 8; step += 1) {
          const angle = (step * Math.PI) / 4 - Math.PI / 2;
          options.push(map.containerPointToLatLng(L.point(centre.x + Math.cos(angle) * radius, centre.y + Math.sin(angle) * radius)));
        }
      }
      const overlapArea = (rect: LabelRect) => taken.reduce((sum, other) => sum + Math.max(0, Math.min(rect.x2, other.x2) - Math.max(rect.x1, other.x1)) * Math.max(0, Math.min(rect.y2, other.y2) - Math.max(rect.y1, other.y1)), 0);
      let best: { option: L.LatLng; rect: LabelRect; area: number } | null = null;
      for (const option of options) {
        const point = map.latLngToContainerPoint(option);
        const rect: LabelRect = { x1: point.x - 15, y1: point.y - 13, x2: point.x + 15, y2: point.y + 13 };
        const offscreen = rect.x2 < 0 || rect.x1 > view.x || rect.y2 < 0 || rect.y1 > view.y;
        const area = offscreen ? 0 : hits(rect) ? Math.max(1, overlapArea(rect)) : 0;
        if (area === 0) { best = { option, rect, area }; break; }
        if (!best || area < best.area) best = { option, rect, area };
      }
      // A clear spot wins. When its polygon has none: on the phone map (which has the sheet's letter key and exterior names) the chip is left off
      // rather than drawn over a name; elsewhere it takes the spot that covers the least (it is how the details list maps to the map).
      if (best && best.area > 0 && externalComponentLabels) return;
      if (best) { marker.setLatLng(best.option); taken.push(best.rect); }
      marker.addTo(group);
    });
  };

  const updateComponentLabelVisibility = () => {
    const map = mapRef.current;
    const labels = componentLabelLayerRef.current;
    if (!map || !labels) return;
    if (map.getZoom() >= 10) {
      if (!map.hasLayer(labels)) labels.addTo(map);
    } else if (map.hasLayer(labels)) {
      map.removeLayer(labels);
    }
  };

  /** Which MPA / component a click at this point means; see lib/mapSelection.ts for the rules. */
  pickAtRef.current = (latlng: L.LatLng) => {
    const map = mapRef.current;
    if (!map) return;
    map.closePopup();
    const point = map.latLngToContainerPoint(latlng);
    const candidates: PickCandidate[] = [];
    const records = new Map<string, ComponentLayerRecord>();
    componentLayersRef.current.forEach((record) => {
      let contains = false;
      let distance = Infinity;
      for (const layer of record.layers) {
        const rings = (layer.getLatLngs() as L.LatLng[][]).map((ring) => ring.map((position) => { const projected = map.latLngToContainerPoint(position); return [projected.x, projected.y] as PixelPoint; }));
        const measured = measurePick(rings, point.x, point.y);
        contains = contains || measured.contains;
        distance = Math.min(distance, measured.distancePx);
      }
      records.set(`${record.mpaId}:${record.componentId ?? ""}`, record);
      candidates.push({ mpaId: record.mpaId, componentId: record.componentId, name: record.name, typeLabel: record.typeLabel, depth: record.depth, area: record.area, distancePx: contains ? 0 : distance, contains });
    });
    const select = (candidate: PickCandidate) => {
      const record = records.get(`${candidate.mpaId}:${candidate.componentId ?? ""}`);
      if (!record) return;
      if (candidate.componentId && onComponentSelectRef.current) onComponentSelectRef.current(record.mpa, candidate.componentId);
      else onMpaSelectRef.current?.(record.mpa);
    };
    const coarse = Boolean(window.matchMedia?.("(pointer: coarse)").matches);
    const result = resolvePick(candidates, coarse ? 16 : 8);
    if (result.kind === "select") select(result.candidate);
    else if (result.kind === "choose") {
      L.popup({ closeButton: true, autoPan: true, autoPanPaddingTopLeft: [5, 5], autoPanPaddingBottomRight: [5, 5 + bottomObstruction(map)], className: "spatial-pick-popup", minWidth: 220, maxWidth: 320 })
        .setLatLng(latlng)
        .setContent(buildChooser(result.options, (option) => records.get(`${option.mpaId}:${option.componentId ?? ""}`)?.mpa.name ?? "", (option) => { map.closePopup(); select(option); }))
        .openOn(map);
    }
  };

  /**
   * Adaptive name labels. Candidates are MPA names and component names with their interior anchors (lib/mapLabels.ts); the pass
   * keeps only what fits: full text bounds inside the usable map area, clear of controls / legend / panels / each other, within a density cap.
   * MPA names show while the MPA is small on screen, component names once the MPA is large enough for them. Deterministic, so nothing flickers.
   */
  computeLabelsRef.current = () => {
    const startedAt = performance.now();
    const map = mapRef.current;
    const pane = labelPaneRef.current;
    const container = mapContainerRef.current;
    if (!map || !pane || !container) return;
    pane.replaceChildren();
    pane.classList.remove("spatial-name-layer--moving");
    pane.dataset.basemap = baseMapRef.current;
    placedComponentIdsRef.current = new Set();
    const size = map.getSize();
    if (nameLabelsRef.current && size.x >= 120 && size.y >= 120) {
      const bounds = container.getBoundingClientRect();
      const frame = container.closest("[data-map-frame]") ?? container.parentElement ?? container;
      const obstacles: LabelRect[] = [];
      frame.querySelectorAll("[data-map-obstacle], .leaflet-control").forEach((element) => {
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        obstacles.push({ x1: rect.left - bounds.left - 4, y1: rect.top - bounds.top - 4, x2: rect.right - bounds.left + 4, y2: rect.bottom - bounds.top + 4 });
        if (!observedObstaclesRef.current.has(element)) {
          observedObstaclesRef.current.add(element);
          if (!obstacleObserverRef.current) obstacleObserverRef.current = new ResizeObserver(() => scheduleLabelsRef.current());
          obstacleObserverRef.current.observe(element);
        }
      });
      const selectedMpa = selectedMpaIdRef.current;
      const selectedComponent = selectedComponentIdRef.current;
      const view: LabelRect = { x1: 0, y1: 0, x2: size.x, y2: size.y };
      const candidates: LabelCandidate[] = [];
      const externalCandidates: ExternalLabelCandidate[] = [];
      const outlines: ComponentOutline[] = [];
      const meta = new Map<string, { type?: string; selected: boolean }>();
      const componentPixelBounds = (box: [number, number, number, number]): LabelRect => {
        const a = map.latLngToContainerPoint([box[1], box[0]]);
        const b = map.latLngToContainerPoint([box[3], box[2]]);
        return { x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) };
      };
      // Real horizontal room at a spot for a one-line label (rows at the label's top, middle and bottom), in pixels.
      const rowHeight = Math.round(12 * 1.3) + 4;
      const pxPerDegreeLng = (lat: number, lng: number) => Math.abs(map.latLngToContainerPoint([lat, lng + 0.001]).x - map.latLngToContainerPoint([lat, lng]).x) / 0.001;
      const componentSpots = (geometry: MpaSpatialGeometry) => labelSpotsForGeometry(geometry).slice(0, 7).map((spot) => {
        const point = map.latLngToContainerPoint([spot.lat, spot.lng]);
        if (point.x < -40 || point.y < -40 || point.x > size.x + 40 || point.y > size.y + 40) return null;
        const widths = [0, -rowHeight / 2, rowHeight / 2].map((dy) => {
          const rowLat = map.containerPointToLatLng([point.x, point.y + dy]).lat;
          return horizontalHalfChord(geometry, spot.lng, rowLat) * 2 * pxPerDegreeLng(rowLat, spot.lng);
        });
        // the same for a two-line label, whose rows are taller
        const rows2 = [0, -rowHeight, rowHeight].map((dy) => {
          const rowLat = map.containerPointToLatLng([point.x, point.y + dy]).lat;
          return horizontalHalfChord(geometry, spot.lng, rowLat) * 2 * pxPerDegreeLng(rowLat, spot.lng);
        });
        return { x: point.x, y: point.y, fitWidth: Math.min(...widths), fitWidth2: Math.min(...rows2) };
      }).filter((spot): spot is { x: number; y: number; fitWidth: number; fitWidth2: number } => spot !== null);
      const radiusPx = (lat: number, lng: number, radiusLat: number) => Math.abs(map.latLngToContainerPoint([lat + radiusLat, lng]).y - map.latLngToContainerPoint([lat, lng]).y);
      for (const source of labelSourcesRef.current) {
        const anchors = source.components.map((component) => ({ component, anchor: labelAnchorForGeometry(component.geometry) })).filter((entry): entry is { component: LabelSource["components"][number]; anchor: NonNullable<ReturnType<typeof labelAnchorForGeometry>> } => entry.anchor !== null);
        if (anchors.length === 0) continue;
        const west = Math.min(...anchors.map((entry) => entry.anchor.bounds[0]));
        const south = Math.min(...anchors.map((entry) => entry.anchor.bounds[1]));
        const east = Math.max(...anchors.map((entry) => entry.anchor.bounds[2]));
        const north = Math.max(...anchors.map((entry) => entry.anchor.bounds[3]));
        const a = map.latLngToContainerPoint([south, west]);
        const b = map.latLngToContainerPoint([north, east]);
        const mpaBounds: LabelRect = { x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) };
        if (mpaBounds.x2 < view.x1 || mpaBounds.x1 > view.x2 || mpaBounds.y2 < view.y1 || mpaBounds.y1 > view.y2) continue;
        const largest = [...anchors].sort((left, right) => right.anchor.areaSqDeg - left.anchor.areaSqDeg)[0];
        const single = source.components.length <= 1;
        const isSelectedMpa = source.mpaId === selectedMpa;
        const mpaShown = single || (mpaBounds.x2 - mpaBounds.x1 <= size.x * 0.6 && mpaBounds.y2 - mpaBounds.y1 <= size.y * 0.6);
        if (mpaShown) {
          const point = map.latLngToContainerPoint([largest.anchor.lat, largest.anchor.lng]);
          const id = `mpa:${source.mpaId}`;
          meta.set(id, { selected: isSelectedMpa });
          candidates.push({ id, kind: "mpa", text: source.mpaName, priority: isSelectedMpa ? -1 : 1, x: point.x, y: point.y, radiusPx: radiusPx(largest.anchor.lat, largest.anchor.lng, largest.anchor.radiusLat), bounds: mpaBounds, fontSize: 14, fontWeight: 700, glyphWidth: 0 });
        }
        if (!single && (!mpaShown || isSelectedMpa)) {
          for (const { component, anchor } of anchors) {
            const point = map.latLngToContainerPoint([anchor.lat, anchor.lng]);
            const isSelectedComponent = component.id === selectedComponent;
            const id = `component:${component.id}`;
            meta.set(id, { type: component.type, selected: isSelectedComponent });
            candidates.push({ id, kind: "component", text: distinctComponentName(component.name, source.mpaName) || component.name, priority: isSelectedComponent ? -2 : isSelectedMpa ? (component.role === "child" ? 0 : 1) : component.role === "child" ? 3 : 2, x: point.x, y: point.y, radiusPx: radiusPx(anchor.lat, anchor.lng, anchor.radiusLat), bounds: isSelectedComponent ? componentPixelBounds(anchor.bounds) : view, outside: isSelectedComponent, fontSize: 12, fontWeight: 500, glyphWidth: 14, spots: componentSpots(component.geometry) });
            if (externalComponentLabels) {
              const ancestors = [component.id];
              for (let parent = source.components.find((entry) => entry.id === component.id)?.parentId; parent && ancestors.length < 12; parent = source.components.find((entry) => entry.id === parent)?.parentId) ancestors.push(parent);
              externalCandidates.push({ id, text: distinctComponentName(component.name, source.mpaName) || component.name, priority: isSelectedComponent ? -2 : isSelectedMpa ? (component.role === "child" ? 0 : 1) : component.role === "child" ? 3 : 2, x: point.x, y: point.y, radiusPx: radiusPx(anchor.lat, anchor.lng, anchor.radiusLat), fontSize: 12, fontWeight: 500, glyphWidth: 14, allowedIds: ancestors });
            }
          }
        }
      }
      const context = document.createElement("canvas").getContext("2d");
      const family = getComputedStyle(container).fontFamily || "system-ui, sans-serif";
      const measure = (text: string, fontSize: number, fontWeight: number) => { if (!context) return text.length * fontSize * 0.6; context.font = `${fontWeight} ${fontSize}px ${family}`; return context.measureText(text).width; };
      const placed = placeLabels(candidates, { width: size.x, height: size.y, obstacles, maxLabels: Math.max(maxAutomaticLabels(size.x), Math.min(16, (labelSourcesRef.current.find((source) => source.mpaId === selectedMpa)?.components.length ?? 0) + 2)), measure });
      // Components whose names did not fit inside: their names go just outside, on a leader line that ends inside the right component.
      if (externalComponentLabels && externalCandidates.length > 0) {
        const placedIds = new Set(placed.map((label) => label.id));
        const pending = externalCandidates.filter((candidate) => !placedIds.has(candidate.id));
        if (pending.length > 0) {
          const scopeIds = new Set(pending.map((candidate) => candidate.id.slice("component:".length)));
          for (const source of labelSourcesRef.current) {
            if (!source.components.some((component) => scopeIds.has(component.id))) continue;
            for (const component of source.components) {
              const rings = component.geometry.polygons.filter((polygon) => polygon.exterior.length >= 3).map((polygon) => polygon.exterior.map(([lng, lat]) => { const point = map.latLngToContainerPoint([lat, lng]); return [point.x, point.y] as [number, number]; }));
              if (rings.length === 0) continue;
              const xs = rings.flat().map((point) => point[0]);
              const ys = rings.flat().map((point) => point[1]);
              outlines.push({ id: component.id, rings, bbox: { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) } });
            }
          }
          const diagnostics = new Map<string, string>();
          const external = placeExternalLabels(pending, { width: size.x, height: size.y, obstacles, taken: placed.map((label) => label.rect), outlines, measure, maxLabels: 14, diagnostics });
          for (const label of external) {
            const componentId = label.id.slice("component:".length);
            const info = meta.get(label.id);
            const layerPoint = map.containerPointToLayerPoint(L.point(label.x, label.y));
            const from = map.containerPointToLayerPoint(L.point(label.leader!.x1, label.leader!.y1));
            const to = map.containerPointToLayerPoint(L.point(label.leader!.x2, label.leader!.y2));
            pane.appendChild(buildLeaderLine({ x1: from.x, y1: from.y, x2: to.x, y2: to.y }, componentId));
            pane.appendChild(buildNameLabel(label, { type: info?.type, selected: Boolean(info?.selected), left: layerPoint.x, top: layerPoint.y }));
            placedComponentIdsRef.current.add(componentId);
          }
          placed.push(...external);
          // why a component stayed unlabelled (read by the tests and when inspecting the map; development builds only)
          if (import.meta.env.DEV) pane.dataset.externalSkipped = JSON.stringify(Object.fromEntries([...diagnostics].map(([id, reason]) => [id.slice("component:".length), reason])));
        }
      }
      labelTakenRef.current = [...obstacles, ...placed.map((label) => label.rect)];
      for (const label of placed) {
        if (label.placement === "external") continue; // drawn above, together with its leader line
        const info = meta.get(label.id);
        const layerPoint = map.containerPointToLayerPoint(L.point(label.x, label.y));
        pane.appendChild(buildNameLabel(label, { type: info?.type, selected: Boolean(info?.selected), left: layerPoint.x, top: layerPoint.y }));
        if (label.kind === "component") placedComponentIdsRef.current.add(label.id.slice("component:".length));
      }
    }
    applyLabelSelection();
    try { performance.measure("spatial-name-labels", { start: startedAt, end: performance.now() }); } catch { /* timing is diagnostic only */ }
  };

  useEffect(() => {
    scheduleLabelsRef.current();
  }, [nameLabels, baseMap]);

  useEffect(() => {
    if (baseMapStyle === undefined) {
      setInternalBaseMap(mpas ? "street" : settings.publicMap.defaultBasemap);
    }
  }, [baseMapStyle, mpas, settings.publicMap.defaultBasemap]);

  useEffect(() => {
    onMpaSelectRef.current = onMpaSelect;
  }, [onMpaSelect]);

  useEffect(() => {
    onComponentSelectRef.current = onComponentSelect;
  }, [onComponentSelect]);

  useEffect(() => {
    selectedMpaIdRef.current = selectedMpaId;
    selectedComponentIdRef.current = selectedComponentId;
    applyLabelSelection();
    applyComponentStyles();
    scheduleLabelsRef.current();
    if (previousPulseTokenRef.current !== selectionPulseToken && selectedMpaId) {
      previousPulseTokenRef.current = selectionPulseToken;
      componentLayersRef.current.forEach((record) => {
        if (record.mpaId !== selectedMpaId) return;
        if (selectedComponentId && record.componentId !== selectedComponentId) return;
        record.layers.forEach((layer) => {
          const element = layer.getElement();
          if (!element) return;
          element.classList.remove("spatial-component-selection-pulse");
          void element.getBoundingClientRect();
          element.classList.add("spatial-component-selection-pulse");
        });
      });
    }
  }, [selectedMpaId, selectedComponentId, selectionPulseToken]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    updateComponentLabelVisibility();
    map.on("zoomend", updateComponentLabelVisibility);
    return () => { map.off("zoomend", updateComponentLabelVisibility); };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const street = streetRef.current;
    const satellite = satelliteRef.current;
    if (!map || !street || !satellite) return;

    const nextLayer = baseMap === "satellite" ? satellite : street;
    const otherLayer = baseMap === "satellite" ? street : satellite;
    if (map.hasLayer(otherLayer)) map.removeLayer(otherLayer);
    if (!map.hasLayer(nextLayer)) nextLayer.addTo(map);
  }, [baseMap, interactive]);

  // The zoom buttons can be hidden or shown after the map exists (the phone layout hides them; pinch, double tap, the keyboard, Fit all and the
  // MPA focus buttons still zoom). The control is only ever added or removed, never the map.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !interactive) return;
    if (hideZoomControl) {
      map.zoomControl?.remove();
    } else if (!map.zoomControl) {
      map.zoomControl = L.control.zoom().addTo(map);
    } else if (!map.zoomControl.getContainer()?.isConnected) {
      map.zoomControl.addTo(map);
    }
  }, [hideZoomControl, interactive]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.dragging.enable();
    if (!interactive) {
      map.dragging.disable();
      map.scrollWheelZoom.disable();
      map.doubleClickZoom.disable();
      map.boxZoom.disable();
      map.keyboard.disable();
      map.touchZoom.disable();
      if (map.zoomControl) map.zoomControl.remove();
    }
  }, [interactive]);

  useEffect(() => {
    const map = mapRef.current;
    const mpa = mapDisplayMpas.find((candidate) => candidate.id === focusMpaId);
    if (!map) return;

    if (!focusMpaId) {
      if (previousViewportRef.current) {
        const previousViewport = previousViewportRef.current;
        if (!keepViewOnClear) map.flyTo(previousViewport.center, previousViewport.zoom, { duration: 0.35 });
        previousViewportRef.current = null;
      }
      previousFocusIdRef.current = null;
      return;
    }

    if (!mpa) return;
    if (previousFocusIdRef.current === null) {
      previousViewportRef.current = { center: map.getCenter(), zoom: map.getZoom() };
    }
    previousFocusIdRef.current = focusMpaId;
    const bounds = L.latLngBounds(mpaMapPositions(mpa));
    if (bounds.isValid()) {
      const isMobile = map.getSize().x < 768;
      const covered = bottomObstruction(map);
      map.fitBounds(bounds, mpas
        ? (covered > 0 ? { paddingTopLeft: [32, 32], paddingBottomRight: [32, covered + 24], maxZoom: 15, animate: true } : { padding: [32, 32], maxZoom: 15, animate: true })
        : {
          paddingTopLeft: isMobile ? [40, 72] : [40, 40],
          paddingBottomRight: isMobile ? [40, bottomObstruction(map) > 0 ? bottomObstruction(map) + 24 : 190] : [40, 40],
          maxZoom: 13,
          animate: true,
        });
    }
  }, [mapDisplayMpas, mpas, focusMpaId, focusMpaNonce]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!focusComponentRequest) {
      if (focusMpaId) return;
      if (previousViewportRef.current) {
        const previousViewport = previousViewportRef.current;
        if (!keepViewOnClear) map.flyTo(previousViewport.center, previousViewport.zoom, { duration: 0.35 });
        previousViewportRef.current = null;
      }
      previousFocusIdRef.current = null;
      return;
    }
    const mpa = mapDisplayMpas.find((candidate) => candidate.id === focusComponentRequest.mpaId);
    const component = mpa && getExplicitMpaSpatialComponent(mpa, focusComponentRequest.componentId);
    if (!component) return;
    if (previousFocusIdRef.current === null) {
      previousViewportRef.current = { center: map.getCenter(), zoom: map.getZoom() };
    }
    previousFocusIdRef.current = focusComponentRequest.mpaId;
    const positions = componentFocusPositions(component);
    const bounds = L.latLngBounds(positions);
    if (bounds.isValid()) {
      const isMobile = map.getSize().x < 768;
      map.fitBounds(bounds, {
        paddingTopLeft: isMobile ? [40, 72] : [40, 40],
        paddingBottomRight: isMobile ? [40, bottomObstruction(map) > 0 ? bottomObstruction(map) + 24 : 190] : [40, 40],
        maxZoom: 15,
        animate: true,
      });
    }
  }, [mapDisplayMpas, focusMpaId, focusComponentRequest]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ensureVisibleRequest) return;
    const mpa = selectedMpaId ? mapDisplayMpas.find((candidate) => candidate.id === selectedMpaId) : undefined;
    if (!mpa) return;
    const component = selectedComponentId ? getExplicitMpaSpatialComponent(mpa, selectedComponentId) : undefined;
    const bounds = L.latLngBounds(component ? componentFocusPositions(component) : mpaMapPositions(mpa));
    if (!bounds.isValid()) return;
    const size = map.getSize();
    const covered = bottomObstruction(map);
    const nw = map.latLngToContainerPoint(bounds.getNorthWest());
    const se = map.latLngToContainerPoint(bounds.getSouthEast());
    const centre = { x: (nw.x + se.x) / 2, y: (nw.y + se.y) / 2 };
    const visibleTop = 8;
    const visibleBottom = size.y - covered - 8;
    const visibleHeight = visibleBottom - visibleTop;
    if (visibleHeight < 40) return;
    // A large target does not have to fit: it is adequately visible when its centre is in the open map area. A target that does fit
    // must also keep at least a quarter of itself in view.
    const width = Math.abs(se.x - nw.x);
    const height = Math.abs(se.y - nw.y);
    const overlap = Math.max(0, Math.min(Math.max(nw.y, se.y), visibleBottom) - Math.max(Math.min(nw.y, se.y), visibleTop));
    const fits = height <= visibleHeight && width <= size.x;
    const centreHidden = centre.y > visibleBottom - 12 || centre.y < visibleTop || centre.x < 0 || centre.x > size.x;
    const mostlyHidden = fits && height > 0 && overlap / height < 0.25;
    if (!centreHidden && !mostlyHidden) return;
    map.panBy([Math.abs(centre.x - size.x / 2) > size.x / 2 ? centre.x - size.x / 2 : 0, centre.y - (visibleTop + visibleBottom) / 2], { animate: true, duration: 0.3 });
  }, [ensureVisibleRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  const initialFramedRef = useRef(false);
  const userMovedRef = useRef(false);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !frameInitially) return;
    const container = map.getContainer();
    const mark = () => { userMovedRef.current = true; };
    container.addEventListener("pointerdown", mark);
    container.addEventListener("wheel", mark, { passive: true });
    container.addEventListener("keydown", mark);
    return () => {
      container.removeEventListener("pointerdown", mark);
      container.removeEventListener("wheel", mark);
      container.removeEventListener("keydown", mark);
    };
  }, [frameInitially]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !frameInitially || initialFramedRef.current || userMovedRef.current || mapDisplayMpas.length === 0) return;
    if (focusMpaId || focusComponentRequest || selectedMpaId) { initialFramedRef.current = true; return; }
    const bounds = L.latLngBounds(mapDisplayMpas.flatMap(mpaMapPositions));
    if (!bounds.isValid()) return;
    initialFramedRef.current = true;
    const size = map.getSize();
    const a = map.latLngToContainerPoint(bounds.getNorthWest());
    const b = map.latLngToContainerPoint(bounds.getSouthEast());
    const inset = 24;
    const contained = a.x >= inset && a.y >= inset && b.x <= size.x - inset && b.y <= size.y - inset;
    const tiny = Math.max(b.x - a.x, b.y - a.y) < Math.min(size.x, size.y) * 0.25;
    if (!contained || tiny) map.fitBounds(bounds, { padding: [36, 36], maxZoom: 13, animate: false });
  }, [mapDisplayMpas, frameInitially, focusMpaId, focusComponentRequest, selectedMpaId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || fitAllRequest === undefined || mapDisplayMpas.length === 0) return;
    const points = mapDisplayMpas.flatMap(mpaMapPositions);
    const bounds = L.latLngBounds(points);
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [36, 36], maxZoom: 13 });
  }, [mapDisplayMpas, fitAllRequest]);

  useEffect(() => {
    onCoordinateClickRef.current = onCoordinateClick;
  }, [onCoordinateClick]);

  const hintId = `${useId()}-map-hint`;
  useEffect(() => {
    const control = mapRef.current?.attributionControl;
    if (!control) return;
    if (defaultAttributionPrefixRef.current === undefined) {
      const prefix = control.options.prefix;
      defaultAttributionPrefixRef.current = typeof prefix === "string" ? prefix : false;
    }
    control.setPrefix(attributionPrefix ? defaultAttributionPrefixRef.current ?? false : false);
  }, [attributionPrefix]);

  return (
    <div className="absolute inset-0" role="region" aria-label={mapLabel} aria-describedby={hintId}>
      <p id={hintId} className="sr-only">
        Click or tap a boundary on the map to open that protected area's details. The list of protected areas offers the same selection with the keyboard, and the details list every component by name.
      </p>
      <div ref={mapContainerRef} className="h-full w-full" />
      {colorMode === "effectiveness" && <EffectivenessPatternDefs />}
      {overlayErrors.incidents && (
        <div className="absolute left-3 top-3 z-[1000] max-w-[min(24rem,calc(100%-6rem))] space-y-2">
          {overlayErrors.incidents && <InlineAlert tone="warning" role="alert" className="bg-surface px-3 py-2">{overlayErrors.incidents}. The overlay is hidden until it can be loaded; toggle it again to retry.</InlineAlert>}
        </div>
      )}
      {interactive && <NorthArrow className={`absolute ${compassClassName ?? "z-[1000] right-3 top-14 pointer-coarse:top-16"}`} />}
      {!hideBaseMapControls && interactive && <BasemapToggle value={baseMap} onChange={changeBaseMap} className="absolute right-3 top-3 z-[1000]" />}
      {!hideLegend && interactive && <MapLegend showRecorded={false} showClassification colorMode={colorMode === "effectiveness" && !effectivenessAssessments ? "classification" : colorMode} legendData={legendData} className="absolute bottom-3 left-3 z-[1000]" />}
    </div>
  );
}

export const SimpleMapView = memo(SimpleMapViewComponent);
