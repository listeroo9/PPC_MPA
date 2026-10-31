import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import proj4 from "proj4";
import "leaflet/dist/leaflet.css";
import "../../styles/leaflet.css";
import { MPA } from "../data/mockData";
import { Button } from "./ui/button";
import { Ruler, X, Trash2 } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { buildMpaPopupHtml } from "../lib/mpaPopupHtml";
import { loadSystemSettings } from "../lib/systemSettings";
import { getMpaCompatiblePolygonArrays } from "../lib/mpaSpatialComponents";
import { NorthArrow } from "./NorthArrow";

type BaseMapStyle = "street" | "satellite";
export type CoordinateSystem = "WGS84" | "PRS92" | "UTM51N";
const wgs84 = "EPSG:4326";
const prs92 = "EPSG:4683";
const utm51n = "EPSG:32651";
proj4.defs("EPSG:4683", "+proj=longlat +ellps=GRS80 +no_defs +type=crs");
proj4.defs("EPSG:32651", "+proj=utm +zone=51 +datum=WGS84 +units=m +no_defs +type=crs");

// Fix for default marker icons in Leaflet
delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl:
    "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  iconUrl:
    "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl:
    "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
});

interface MapViewProps {
  mpas: MPA[];
  selectedMpa: string | null;
  onSelectMpa: (id: string) => void;
  previewCoordinates?: [number, number][][] | null;
  geometryEditMode?: boolean;
  onGeometryChange?: (coords: [number, number][]) => void;
  coordinateSystem: CoordinateSystem;
  onCoordinateSystemChange: (value: CoordinateSystem) => void;
  baseMapStyle: BaseMapStyle;
  onBaseMapStyleChange: (value: BaseMapStyle) => void;
}

interface MeasurementPoint {
  latlng: L.LatLng;
  marker: L.Marker;
}

export function MapView({
  mpas,
  selectedMpa,
  onSelectMpa,
  previewCoordinates,
  geometryEditMode,
  onGeometryChange,
  coordinateSystem,
  onCoordinateSystemChange,
  baseMapStyle,
  onBaseMapStyleChange,
}: MapViewProps) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const mpaLayersRef = useRef<Map<string, L.LayerGroup>>(new Map());
  const editableLayerRef = useRef<L.Polygon | null>(null);

  // Measuring tool state
  const [measuringMode, setMeasuringMode] = useState(false);
  const [measurementPoints, setMeasurementPoints] = useState<
    MeasurementPoint[]
  >([]);
  const [totalDistance, setTotalDistance] = useState<number>(0);
  const measureLinesRef = useRef<L.Polyline[]>([]);
  const measureMarkersRef = useRef<L.Marker[]>([]);
  const baseStreetLayerRef = useRef<L.TileLayer | null>(null);
  const baseSatelliteLayerRef = useRef<L.TileLayer | null>(null);
  const clickMarkerRef = useRef<L.Marker | null>(null);
  const previewLayerRef = useRef<L.LayerGroup | null>(null);

  const normalizeClosedPolygon = (
    coords: [number, number][],
  ): [number, number][] => {
    if (coords.length < 3) return coords;
    const first = coords[0];
    const last = coords[coords.length - 1];
    const isClosed =
      first[0] === last[0] && first[1] === last[1];
    return isClosed ? [...coords] : [...coords, first];
  };

  const getMpaColor = (type: MPA["type"]): string => {
    switch (type) {
      case "core":
        return "#0ea5e9";
      case "buffer":
        return "#14b8a6";
      case "multiple-use":
        return "#22c55e";
      case "fishery-reserve":
        return "#eab308";
      default:
        return "#6b7280";
    }
  };

  const formatPointForDisplay = (lat: number, lng: number) => {
    if (coordinateSystem === "UTM51N") {
      const [x, y] = proj4(wgs84, utm51n, [lng, lat]);
      return `UTM 51N: ${x.toFixed(2)}, ${y.toFixed(2)}`;
    }
    if (coordinateSystem === "PRS92") {
      const [x, y] = proj4(wgs84, prs92, [lng, lat]);
      return `PRS92: ${y.toFixed(6)}, ${x.toFixed(6)}`;
    }
    return `WGS84: ${lat.toFixed(6)}, ${lng.toFixed(6)}`;
  };

  // Initialize map
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const mapSettings = loadSystemSettings().map;
    const map = L.map(mapContainerRef.current, {
      scrollWheelZoom: true,
      wheelPxPerZoomLevel: 100,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      wheelDebounceTime: 45,
      worldCopyJump: false,
      minZoom: 3,
    }).setView(
      [mapSettings.defaultCenter.lat, mapSettings.defaultCenter.lng],
      mapSettings.defaultZoom,
    );

    const streetLayer = L.tileLayer(
      "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
      {
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        noWrap: true,
      },
    );
    const satelliteLayer = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      { attribution: "Tiles &copy; Esri", noWrap: true },
    );

    streetLayer.addTo(map);
    baseStreetLayerRef.current = streetLayer;
    baseSatelliteLayerRef.current = satelliteLayer;

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const handleMapClick = (e: L.LeafletMouseEvent) => {
      if (measuringMode) return;
      if (clickMarkerRef.current) {
        map.removeLayer(clickMarkerRef.current);
      }
      clickMarkerRef.current = L.marker(e.latlng)
        .addTo(map)
        .bindPopup(formatPointForDisplay(e.latlng.lat, e.latlng.lng))
        .openPopup();
    };

    map.on("click", handleMapClick);
    return () => {
      map.off("click", handleMapClick);
    };
  }, [coordinateSystem, measuringMode]);

  useEffect(() => {
    const map = mapRef.current;
    const streetLayer = baseStreetLayerRef.current;
    const satelliteLayer = baseSatelliteLayerRef.current;
    if (!map || !streetLayer || !satelliteLayer) return;

    if (baseMapStyle === "satellite") {
      if (map.hasLayer(streetLayer)) map.removeLayer(streetLayer);
      if (!map.hasLayer(satelliteLayer)) satelliteLayer.addTo(map);
    } else {
      if (map.hasLayer(satelliteLayer)) map.removeLayer(satelliteLayer);
      if (!map.hasLayer(streetLayer)) streetLayer.addTo(map);
    }
  }, [baseMapStyle]);

  // Update MPA layers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    // Remove old layers
    mpaLayersRef.current.forEach((layer) => {
      map.removeLayer(layer);
    });
    mpaLayersRef.current.clear();

    // Add new layers (one LayerGroup per MPA; multiple polygons for multi-area MPAs)
    mpas.forEach((mpa) => {
      const color = getMpaColor(mpa.type);
      const isSelected = selectedMpa === mpa.id;
      const isDraft =
        mpa.status === "pending" || mpa.status === "review";
      const rings = getMpaCompatiblePolygonArrays(mpa);
      const group = L.layerGroup();

      rings.forEach((ring) => {
        const polygon = L.polygon(ring, {
          color: isDraft ? "#f59e0b" : color,
          fillColor: isDraft ? "#fbbf24" : color,
          fillOpacity: isSelected ? 0.6 : isDraft ? 0.35 : 0.4,
          weight: isSelected ? 4 : 2,
          dashArray: isDraft ? "8, 6" : undefined,
        });
        polygon.on("click", () => {
          onSelectMpa(mpa.id);
        });
        polygon.bindPopup(buildMpaPopupHtml(mpa), { maxWidth: 320 });
        group.addLayer(polygon);
      });

      group.addTo(map);
      mpaLayersRef.current.set(mpa.id, group);
    });
  }, [mpas, selectedMpa, onSelectMpa]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const polygons = previewCoordinates?.filter((coordinates) => coordinates.length >= 3) || [];
    if (polygons.length === 0) {
      if (previewLayerRef.current) {
        map.removeLayer(previewLayerRef.current);
        previewLayerRef.current = null;
      }
      return;
    }

    if (previewLayerRef.current) map.removeLayer(previewLayerRef.current);
    const previewLayer = L.featureGroup(polygons.map((coordinates) => L.polygon(normalizeClosedPolygon(coordinates), {
      color: "#2563eb",
      fillColor: "#bfdbfe",
      fillOpacity: 0.22,
      weight: 2,
      dashArray: "6, 4",
    }))).addTo(map);
    const previewBounds = previewLayer.getBounds();
    if (previewBounds.isValid()) map.fitBounds(previewBounds, { padding: [24, 24] });
    previewLayerRef.current = previewLayer;

    return () => {
      if (previewLayerRef.current) {
        map.removeLayer(previewLayerRef.current);
        previewLayerRef.current = null;
      }
    };
  }, [previewCoordinates]);

  // Handle measuring mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!measuringMode) {
      // Clean up when measuring mode is disabled
      measureLinesRef.current.forEach((line) =>
        map.removeLayer(line),
      );
      measureLinesRef.current = [];
      measureMarkersRef.current.forEach((marker) =>
        map.removeLayer(marker),
      );
      measureMarkersRef.current = [];
      setMeasurementPoints([]);
      setTotalDistance(0);
      return;
    }

    const handleMeasureClick = (e: L.LeafletMouseEvent) => {
      const point = e.latlng;

      setMeasurementPoints((prevPoints) => {
        // Create custom numbered icon for measurement markers
        const markerNumber = prevPoints.length + 1;
        const icon = L.divIcon({
          className: "custom-measure-marker",
          html: `<div style="background-color: #3b82f6; color: white; width: 28px; height: 28px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: bold; border: 2px solid white; box-shadow: 0 2px 4px rgba(0,0,0,0.3);">${markerNumber}</div>`,
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        });

        const marker = L.marker(point, { icon }).addTo(map);
        measureMarkersRef.current.push(marker);

        const newPoints = [
          ...prevPoints,
          { latlng: point, marker },
        ];

        if (newPoints.length > 1) {
          const lastPoint =
            newPoints[newPoints.length - 2].latlng;
          const currentPoint = point;

          // Draw line between points
          const line = L.polyline([lastPoint, currentPoint], {
            color: "#3b82f6",
            weight: 3,
            dashArray: "10, 5",
          }).addTo(map);
          measureLinesRef.current.push(line);

          // Calculate segment distance
          const segmentDistance =
            lastPoint.distanceTo(currentPoint);

          // Add distance label at midpoint
          const midLat = (lastPoint.lat + currentPoint.lat) / 2;
          const midLng = (lastPoint.lng + currentPoint.lng) / 2;

          const distanceLabel = L.marker([midLat, midLng], {
            icon: L.divIcon({
              className: "distance-label",
              html: `<div style="background-color: white; padding: 2px 6px; border-radius: 4px; font-size: 11px; font-weight: bold; border: 1px solid #3b82f6; white-space: nowrap;">${(segmentDistance / 1000).toFixed(2)} km</div>`,
              iconSize: [0, 0],
            }),
          }).addTo(map);
          measureMarkersRef.current.push(distanceLabel);

          setTotalDistance(
            (prevDistance) => prevDistance + segmentDistance,
          );
        }

        return newPoints;
      });
    };

    map.on("click", handleMeasureClick);

    return () => {
      map.off("click", handleMeasureClick);
    };
  }, [measuringMode]);

  // Handle geometry edit mode (EDIT EXISTING MPA)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    // cleanup
    if (editableLayerRef.current) {
      map.removeLayer(editableLayerRef.current);
      editableLayerRef.current = null;
    }

    if (!geometryEditMode || !selectedMpa) return;

    const mpa = mpas.find((m) => m.id === selectedMpa);
    if (!mpa) return;

    let coords: [number, number][] = [...(getMpaCompatiblePolygonArrays(mpa)[0] || mpa.coordinates)];
    const isClosed =
      coords.length > 2 &&
      coords[0][0] === coords[coords.length - 1][0] &&
      coords[0][1] === coords[coords.length - 1][1];
    if (isClosed) {
      coords = coords.slice(0, -1);
    }

    const polygon = L.polygon(coords, {
      color: "#6366f1",
      weight: 3,
      fillOpacity: 0.3,
    }).addTo(map);

    editableLayerRef.current = polygon;

    const markers: L.Marker[] = [];

    coords.forEach((_, index) => {
      const marker = L.marker(coords[index], {
        draggable: true,
        icon: L.divIcon({
          className: "vertex-marker",
          html: `<div style="
          width:12px;
          height:12px;
          background:#6366f1;
          border:2px solid white;
          border-radius:50%;
          box-shadow:0 0 6px rgba(0,0,0,0.4);
          cursor:grab;
        "></div>`,
          iconSize: [12, 12],
          iconAnchor: [6, 6],
        }),
      }).addTo(map);

      // 🔥 THIS is true drag behavior
      marker.on("dragstart", () => {
        map.dragging.disable();
      });

      marker.on("drag", (e: L.LeafletEvent) => {
        const pos = (e.target as L.Marker).getLatLng();

        coords[index] = [pos.lat, pos.lng];

        polygon.setLatLngs(normalizeClosedPolygon(coords));
      });

      marker.on("dragend", () => {
        map.dragging.enable();
        onGeometryChange?.(normalizeClosedPolygon(coords));
      });

      markers.push(marker);
    });

    return () => {
      markers.forEach((m) => map.removeLayer(m));

      if (editableLayerRef.current) {
        map.removeLayer(editableLayerRef.current);
        editableLayerRef.current = null;
      }
    };
  }, [geometryEditMode, selectedMpa, mpas, onGeometryChange]);
  const clearMeasurements = () => {
    const map = mapRef.current;
    if (!map) return;

    measureLinesRef.current.forEach((line) =>
      map.removeLayer(line),
    );
    measureLinesRef.current = [];
    measureMarkersRef.current.forEach((marker) =>
      map.removeLayer(marker),
    );
    measureMarkersRef.current = [];
    setMeasurementPoints([]);
    setTotalDistance(0);
  };

  return (
    <div className="relative w-full h-full rounded-lg overflow-hidden shadow-lg map-editor-controls">
      <div
        ref={mapContainerRef}
        className="w-full h-full z-0"
      />
        <NorthArrow className="absolute right-3 top-20 z-[1000] md:right-4 md:top-24" />

      {/* Map Legend */}
      <div className="map-ui-panel absolute bottom-3 sm:bottom-6 right-3 sm:right-6 z-10 p-3 sm:p-4 rounded-lg max-w-[160px] sm:max-w-none">
        <h4 className="font-semibold mb-2 sm:mb-3 text-xs sm:text-sm">
          MPA Types
        </h4>
        <div className="space-y-1 sm:space-y-2">
          <div className="flex items-center gap-2">
            <div
              className="w-4 h-4 sm:w-6 sm:h-6 rounded"
              style={{ backgroundColor: "#0ea5e9" }}
            ></div>
            <span className="text-xs">Core Protection</span>
          </div>
          <div className="flex items-center gap-2">
            <div
              className="w-4 h-4 sm:w-6 sm:h-6 rounded"
              style={{ backgroundColor: "#14b8a6" }}
            ></div>
            <span className="text-xs">Buffer Zone</span>
          </div>
          <div className="flex items-center gap-2">
            <div
              className="w-4 h-4 sm:w-6 sm:h-6 rounded"
              style={{ backgroundColor: "#22c55e" }}
            ></div>
            <span className="text-xs">Multiple Use</span>
          </div>
          <div className="flex items-center gap-2">
            <div
              className="w-4 h-4 sm:w-6 sm:h-6 rounded"
              style={{ backgroundColor: "#eab308" }}
            ></div>
            <span className="text-xs">Fishery Reserve</span>
          </div>
        </div>
      </div>

      {/* Measuring Tool Controls */}
      <div className="absolute top-3 sm:top-6 left-3 sm:left-16 z-10 flex flex-col sm:flex-row items-start sm:items-center gap-2 sm:gap-2 max-w-[calc(100vw-24px)] sm:max-w-none">
          <Select
            value={coordinateSystem}
            onValueChange={(value) =>
              onCoordinateSystemChange(value as CoordinateSystem)
            }
          >
            <SelectTrigger className="map-ui-control w-[110px] sm:w-[160px] shadow-lg text-xs sm:text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="map-ui-select-content">
              <SelectItem value="WGS84">WGS84</SelectItem>
              <SelectItem value="PRS92">PRS92</SelectItem>
              <SelectItem value="UTM51N">UTM Zone 51N</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={baseMapStyle}
            onValueChange={(value) =>
              onBaseMapStyleChange(value as BaseMapStyle)
            }
          >
            <SelectTrigger className="map-ui-control w-[100px] sm:w-[130px] shadow-lg text-xs sm:text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="map-ui-select-content">
              <SelectItem value="street">Street</SelectItem>
              <SelectItem value="satellite">Satellite</SelectItem>
            </SelectContent>
          </Select>
          <Button
            onClick={() => setMeasuringMode(!measuringMode)}
            size="sm"
            aria-pressed={measuringMode}
            className={`shadow-lg whitespace-nowrap text-xs sm:text-sm ${
              measuringMode
                ? "map-ui-control bg-blue-700 text-white hover:bg-blue-800"
                : "map-ui-control"
            }`}
          >
            <Ruler className="w-3 h-3 sm:w-4 sm:h-4 mr-1 sm:mr-2" />
            {measuringMode
              ? "Measuring..."
              : "Measure"}
          </Button>
      </div>

      {/* Measuring Results Panel */}
      {measuringMode && (
        <div className="map-ui-panel absolute top-[100px] sm:top-20 left-3 sm:left-16 right-3 sm:right-auto z-10 p-3 sm:p-4 rounded-lg max-w-[calc(100vw-24px)] sm:max-w-[300px]">
          <div className="flex items-center justify-between mb-2 sm:mb-3">
            <h4 className="font-semibold text-xs sm:text-sm">
              Distance Measurement
            </h4>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setMeasuringMode(false)}
              className="h-6 w-6 p-0"
            >
              <X className="w-3 h-3 sm:w-4 sm:h-4" />
            </Button>
          </div>

          <div className="space-y-2 sm:space-y-3">
            <div className="rounded-lg border border-slate-700 bg-slate-900 p-2 sm:p-3">
              <p className="text-xs text-gray-600 mb-1">
                Total Distance
              </p>
              <p className="text-xl sm:text-2xl font-bold text-blue-600">
                {(totalDistance / 1000).toFixed(3)} km
              </p>
              <p className="text-xs sm:text-sm text-gray-500">
                {totalDistance.toFixed(2)} m
              </p>
            </div>

            <div className="rounded-lg border border-slate-700 bg-slate-900 p-2 sm:p-3">
              <p className="text-xs text-gray-600 mb-1">
                Points Marked
              </p>
              <p className="text-lg sm:text-lg font-semibold text-gray-700">
                {measurementPoints.length}{" "}
                {measurementPoints.length === 1
                  ? "point"
                  : "pts"}
              </p>
              {measurementPoints.length > 0 && (
                <p className="text-xs text-gray-500 mt-1">
                  {measurementPoints.length - 1}{" "}
                  {measurementPoints.length - 1 === 1
                    ? "segment"
                    : "segs"}
                </p>
              )}
            </div>

            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={clearMeasurements}
                disabled={measurementPoints.length === 0}
                className="flex-1 text-xs sm:text-sm"
              >
                <Trash2 className="w-3 h-3 sm:w-4 sm:h-4 mr-1" />
                Clear
              </Button>
            </div>

            <div className="pt-2 border-t border-gray-200">
              <p className="text-xs text-gray-600">
                💡 Click map to add points
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}