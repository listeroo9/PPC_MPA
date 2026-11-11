import { memo, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { pointOnFeature } from "@turf/turf";
import type { Feature, MultiPolygon } from "geojson";
import "leaflet/dist/leaflet.css";
import "../../styles/leaflet.css";
import type { MPA, MpaSpatialComponent } from "../data/mockData";
import { buildMpaPopupHtml } from "../lib/mpaPopupHtml";
import { getPublicMpaProjections, hasValidPublishedPolygon } from "../lib/publicOrdinanceView";
import { listPublicLatestMeatAssessments, type PublicMeatAssessmentProjection } from "../api/meat";
import { getPublicMeatEffectivenessFromProjections, getPublicMeatLevelColor } from "../lib/publicMeatEffectiveness";
import { listPublicIncidentSummaries } from "../api/incidents";
import { componentLabelFromDisplayOrder } from "../lib/mpaSpatialComponents";
import { componentFocusPositions, getExplicitMpaSpatialComponent, getMpaComponentMapFeatures } from "../lib/mpaComponentMap";
import { boundaryStatusLabel } from "../lib/boundaryStatusLabels";
import { Button } from "./ui/button";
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
import { toast } from "sonner";

delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
});

function isAuthenticatedGeometryEligible(mpa: MPA): boolean {
  return mpa.status === "active" && hasValidPublishedPolygon(mpa);
}

interface SimpleMapViewProps {
  mpas?: MPA[];
  onCoordinateClick?: (lat: number, lng: number) => void;
  onMpaSelect?: (mpa: MPA) => void;
  onComponentSelect?: (mpa: MPA, componentId: string) => void;
  selectedMpaId?: string | null;
  selectedComponentId?: string | null;
  selectionPulseToken?: number;
  focusMpaId?: string | null;
  focusComponentRequest?: { mpaId: string; componentId: string; nonce: number } | null;
  fitAllRequest?: number;
  hideLegend?: boolean;
  hideBaseMapControls?: boolean;
  showEffectivenessOverlay?: boolean;
  showIncidentOverlay?: boolean;
  usePublicGeometryEligibility?: boolean;
  allowRecordedBoundaries?: boolean;
  publicSettings?: boolean;
  responsivePublicControls?: boolean;
  baseMapStyle?: "street" | "satellite";
  onBaseMapStyleChange?: (style: "street" | "satellite") => void;
  darkControls?: boolean;
  interactive?: boolean;
  hideZoomControl?: boolean;
  /**
   * `all` (default, public map): every component letter is drawn. `selected-multi` (authenticated maps): letters are only
   * drawn for the SELECTED MPA and only when it has two or more component boundaries, because a single boundary has
   * nothing to disambiguate and unselected MPAs would just add noise.
   */
  componentLabelMode?: "all" | "selected-multi";
  /** Overrides the compass position (the default keeps the public map's placement). */
  compassClassName?: string;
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
  boundaryStatus?: string;
  role: MpaComponentRole;
  depth: number;
  area: number;
  layers: L.Polygon[];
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
            className="h-4 w-4 shrink-0 rounded border border-black/20"
            style={{ backgroundColor: color }}
          />
          <span className="text-sm">{label}</span>
        </div>
      ))}
    </div>
  );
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
  focusComponentRequest,
  fitAllRequest,
  hideLegend = false,
  hideBaseMapControls = false,
  showEffectivenessOverlay = false,
  showIncidentOverlay = false,
  usePublicGeometryEligibility = true,
  allowRecordedBoundaries = false,
  publicSettings = false,
  responsivePublicControls = false,
  baseMapStyle,
  onBaseMapStyleChange,
  darkControls = false,
  interactive = true,
  hideZoomControl = false,
  componentLabelMode = "all",
  compassClassName,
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
  const settings = useSystemSettings(publicSettings);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const polygonLayerRef = useRef<L.LayerGroup | null>(null);
  const componentLabelLayerRef = useRef<L.LayerGroup | null>(null);
  const labelMarkersByMpaRef = useRef<Map<string, L.Marker[]>>(new Map());
  const componentLayersRef = useRef<Map<string, ComponentLayerRecord>>(new Map());
  const effectivenessLayerRef = useRef<L.LayerGroup | null>(null);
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
  const [internalBaseMap, setInternalBaseMap] = useState<"street" | "satellite">(() => mpas ? "street" : settings.publicMap.defaultBasemap);
  const baseMap = baseMapStyle ?? internalBaseMap;
  const changeBaseMap = (style: "street" | "satellite") => {
    setInternalBaseMap(style);
    onBaseMapStyleChange?.(style);
  };
  const [legendOpen, setLegendOpen] = useState(false);
  const [meatAssessments, setMeatAssessments] = useState<PublicMeatAssessmentProjection[]>([]);
  const [incidentSummaries, setIncidentSummaries] = useState<Array<{ mpaId: string; activeCount: number }>>([]);

  useEffect(() => {
    if (!showIncidentOverlay) {
      setIncidentSummaries([]);
      return;
    }
    const controller = new AbortController();
    let active = true;
    listPublicIncidentSummaries(controller.signal)
      .then((summaries) => {
        if (active) setIncidentSummaries(summaries);
      })
      .catch((error: unknown) => {
        if (active && !controller.signal.aborted) {
          toast.error(`Unable to load public incident summaries: ${error instanceof Error ? error.message : "Unknown error"}`);
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [showIncidentOverlay]);

  useEffect(() => {
    if (!showEffectivenessOverlay) {
      setMeatAssessments([]);
      return;
    }
    const controller = new AbortController();
    let active = true;
    listPublicLatestMeatAssessments(controller.signal)
      .then((assessments) => {
        if (active) setMeatAssessments(assessments);
      })
      .catch((error: unknown) => {
        if (active && !controller.signal.aborted) {
          toast.error(`Unable to load public MEAT results: ${error instanceof Error ? error.message : "Unknown error"}`);
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [showEffectivenessOverlay]);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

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

    const street = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      noWrap: true,
    });
    const satellite = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      { attribution: "Tiles &copy; Esri", noWrap: true },
    );

    street.addTo(map);
    streetRef.current = street;
    satelliteRef.current = satellite;

    polygonLayerRef.current = L.layerGroup().addTo(map);
    componentLabelLayerRef.current = L.layerGroup().addTo(map);
    map.createPane("effectiveness-overlay");
    map.getPane("effectiveness-overlay")!.style.zIndex = "405";
    effectivenessLayerRef.current = L.layerGroup().addTo(map);
    incidentLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    // Add click handler for coordinate capture
    map.on('click', (e: L.LeafletMouseEvent) => {
      const callback = onCoordinateClickRef.current;
      if (callback) {
        const { lat, lng } = e.latlng;
        callback(lat, lng);
      }
    });

    return () => {
      map.remove();
      mapRef.current = null;
      streetRef.current = null;
      satelliteRef.current = null;
      polygonLayerRef.current = null;
      componentLabelLayerRef.current = null;
      componentLayersRef.current.clear();
      effectivenessLayerRef.current = null;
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
    if (responsivePublicControls) {
      map.zoomControl?.setPosition("bottomright");
      map.attributionControl.setPosition("bottomleft");
    }
    observer.observe(container);
    return () => observer.disconnect();
  }, [responsivePublicControls]);

  useEffect(() => {
    onCoordinateClickRef.current = onCoordinateClick;
  }, [onCoordinateClick]);

  useEffect(() => {
    const layerGroup = polygonLayerRef.current;
    if (!layerGroup) return;

    layerGroup.clearLayers();
    componentLabelLayerRef.current?.clearLayers();
    labelMarkersByMpaRef.current.clear();
    componentLayersRef.current.clear();
    effectivenessLayerRef.current?.clearLayers();
    incidentLayerRef.current?.clearLayers();
    const incidentCounts = new Map(incidentSummaries.map((summary) => [summary.mpaId, summary.activeCount]));

    mapDisplayMpas.forEach((mpa) => {
      const effectiveness = showEffectivenessOverlay ? getPublicMeatEffectivenessFromProjections(meatAssessments, mpa.id) : null;
      const color = effectiveness ? getPublicMeatLevelColor(effectiveness.available ? effectiveness.mpaLevelAchieved : effectiveness.label) : getMpaClassificationColor(mpa.type);
      const labeledComponents = new Set<string>();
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
        let record = componentLayersRef.current.get(identityKey);
        if (!record) {
          record = {
            mpaId: feature.mpaId,
            componentId: feature.componentId,
            color,
            boundaryStatus,
            role,
            depth,
            area: 0,
            layers: [],
          };
          componentLayersRef.current.set(identityKey, record);
        }
        record.area += approximateRingArea(ring);
        const layerOptions: ComponentLayerOptions = {
          ...getMpaComponentPolygonStyle({ classificationColor: color, boundaryStatus, role }),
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
        if (feature.componentId && onComponentSelectRef.current) {
          polygon.on("click", () => onComponentSelectRef.current?.(mpa, feature.componentId!));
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
        } else {
          polygon.on("click", () => onMpaSelectRef.current?.(mpa));
        }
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
            if (componentLabelMode === "all") marker.addTo(componentLabelLayerRef.current!);
            else labelMarkersByMpaRef.current.set(mpa.id, [...(labelMarkersByMpaRef.current.get(mpa.id) ?? []), marker]);
          }
        }
      });
      if (showEffectivenessOverlay) {
        features.forEach(({ polygon }) => {
          if (polygon.exterior.length < 3) return;
          L.polygon(
            [polygon.exterior, ...(polygon.holes || [])]
              .map((coordinates) => coordinates.map(([longitude, latitude]) => [latitude, longitude] as [number, number])),
            { pane: "effectiveness-overlay", color, fillColor: color, fillOpacity: effectiveness?.available ? 0.18 : 0.08, weight: 4, opacity: 0.9, interactive: false, className: "effectiveness-pulse" },
          ).addTo(effectivenessLayerRef.current!);
        });
      }
    });
    applyLabelSelection();
    updateComponentLabelVisibility();
    applyComponentStyles();
  }, [activeMpas, mapDisplayMpas, mapMpas, mpas, interactive, settings.publicMap, showEffectivenessOverlay, meatAssessments, showIncidentOverlay, incidentSummaries, usePublicGeometryEligibility, allowRecordedBoundaries]);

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
          boundaryStatus: record.boundaryStatus,
          role: record.role,
          selectedPart,
          hoveredPart,
          emphasized,
        }));
        layer.getElement()?.classList.toggle("mpa-component-path--selected", selectedPart);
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
    if (markers.length >= 2) markers.forEach((marker) => marker.addTo(group));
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
        map.flyTo(previousViewport.center, previousViewport.zoom, { duration: 0.35 });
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
      map.fitBounds(bounds, mpas
        ? { padding: [32, 32], maxZoom: 15, animate: true }
        : {
          paddingTopLeft: isMobile ? [40, 72] : [40, 40],
          paddingBottomRight: isMobile ? [40, 190] : [40, 40],
          maxZoom: 13,
          animate: true,
        });
    }
  }, [mapDisplayMpas, mpas, focusMpaId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!focusComponentRequest) {
      if (focusMpaId) return;
      if (previousViewportRef.current) {
        const previousViewport = previousViewportRef.current;
        map.flyTo(previousViewport.center, previousViewport.zoom, { duration: 0.35 });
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
        paddingBottomRight: isMobile ? [40, 190] : [40, 40],
        maxZoom: 15,
        animate: true,
      });
    }
  }, [mapDisplayMpas, focusMpaId, focusComponentRequest]);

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

  return (
    <div className={`absolute inset-0 ${responsivePublicControls ? "public-map-responsive-shell" : ""}`}>
      <div ref={mapContainerRef} className={`h-full w-full ${responsivePublicControls ? "public-map-responsive" : ""}`} />
      {interactive && <NorthArrow className={`absolute ${responsivePublicControls ? "z-10 public-map-compass" : compassClassName ?? "z-[1000] right-3 top-16 md:right-4 md:top-20"}`} />}

      {!hideBaseMapControls && interactive && <div className={`guest-map-basemap-controls absolute top-32 right-3 z-[1000] flex gap-2 md:top-4 md:right-4 ${responsivePublicControls ? "public-map-basemap-controls public-map-basemap-controls-desktop hidden lg:flex" : ""}`}>
        <Button
          type="button"
          size="sm"
          variant={baseMap === "street" ? "default" : "outline"}
          aria-pressed={baseMap === "street"}
          className={darkControls ? `map-ui-control shadow-md ${baseMap === "street" ? "bg-blue-700 text-white hover:bg-blue-800" : ""}` : baseMap === "street" ? "bg-blue-600 hover:bg-blue-700 shadow-md" : "bg-white/95 shadow-md"}
          onClick={() => changeBaseMap("street")}
        >
          Street
        </Button>
        <Button
          type="button"
          size="sm"
          variant={baseMap === "satellite" ? "default" : "outline"}
          aria-pressed={baseMap === "satellite"}
          className={darkControls ? `map-ui-control shadow-md ${baseMap === "satellite" ? "bg-blue-700 text-white hover:bg-blue-800" : ""}` : baseMap === "satellite" ? "bg-blue-600 hover:bg-blue-700 shadow-md" : "bg-white/95 shadow-md"}
          onClick={() => changeBaseMap("satellite")}
        >
          Satellite
        </Button>
      </div>}

      {!hideLegend && interactive && <div className={`guest-map-legend absolute bottom-4 left-3 z-[1000] max-w-[220px] rounded-lg p-3 shadow-lg md:bottom-6 md:left-6 md:p-4 ${darkControls ? "map-ui-panel" : "bg-white text-black"} ${responsivePublicControls ? "public-map-desktop-legend public-map-desktop-legend-control hidden lg:block" : ""}`}>
        <button type="button" className="flex w-full items-center justify-between gap-6 text-left text-sm font-semibold" onClick={() => setLegendOpen((open) => !open)} aria-expanded={legendOpen}>
          MPA Types
          <span className="text-xs text-slate-500">{legendOpen ? "Hide" : "Show"}</span>
        </button>
        {legendOpen && <PublicMpaTypeLegend className="mt-3" />}
        {legendOpen && <p className="mt-3 text-[10px] leading-snug text-gray-500">Tap an MPA area for public information.</p>}
      </div>}
    </div>
  );
}

export const SimpleMapView = memo(SimpleMapViewComponent);
