import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { MPA } from "../data/mockData";
import { getMpaCompatiblePolygonArrays } from "../lib/mpaSpatialComponents";
import { OSM_ATTRIBUTION, OSM_TILE_URL } from "../lib/mapTiles";

interface MpaPolygonPreviewProps {
  mpa: MPA;
  className?: string;
  height?: number;
}

export function MpaPolygonPreview({
  mpa,
  className = "",
  height = 200,
}: MpaPolygonPreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    const map = L.map(containerRef.current, {
      zoomControl: false,
      // OpenStreetMap tiles require the visible "© OpenStreetMap contributors" credit (Phase 2D-E): attribution stays on.
      attributionControl: true,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
    });

    L.tileLayer(OSM_TILE_URL, {
      maxZoom: 18,
      attribution: OSM_ATTRIBUTION,
    }).addTo(map);

    const color = "#0ea5e9";
    const layers: L.Polygon[] = [];

    getMpaCompatiblePolygonArrays(mpa).forEach((ring) => {
      if (ring.length < 3) return;
      const polygon = L.polygon(ring, {
        color,
        fillColor: color,
        fillOpacity: 0.45,
        weight: 2,
      }).addTo(map);
      layers.push(polygon);
    });

    if (layers.length > 0) {
      const group = L.featureGroup(layers);
      map.fitBounds(group.getBounds().pad(0.2));
    } else {
      map.setView([9.74, 118.74], 11);
    }

    return () => {
      map.remove();
    };
  }, [mpa]);

  return (
    <div
      ref={containerRef}
      className={`rounded-lg border border-line overflow-hidden bg-surface-raised ${className}`}
      style={{ height }}
      aria-label={`Map preview of ${mpa.name}`}
    />
  );
}
