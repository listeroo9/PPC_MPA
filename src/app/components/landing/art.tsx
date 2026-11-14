import { useEffect, useState } from "react";

import { listPublicMpas } from "../../api/publicMpas";
import type { MPA } from "../../data/mockData";

/**
 * System-generated Landing visuals. Nothing here is a photograph or an external image: boundaries are the published public MPA shapes drawn
 * as inline SVG (from the same public API the public map uses), and when those are not available the same drawing is made from a clearly
 * labelled schematic. All of it is decorative to assistive technology except for one short text alternative on each figure.
 */

type Position = [number, number];
export interface Shape { id: string; ring: Position[]; zone?: boolean }

/** Hand-drawn schematic outlines (lon/lat-like units), used only when no published boundary can be shown. */
const SCHEMATIC: Shape[] = [
  { id: "s1", ring: [[1, 4], [2, 2.6], [3.6, 2.2], [5, 2.8], [5.8, 4], [5, 5.4], [3.4, 5.8], [1.9, 5.4]] },
  { id: "s2", ring: [[6.4, 5.2], [7.6, 4.6], [8.8, 5.2], [9, 6.4], [8, 7.4], [6.8, 7], [6.2, 6.1]] },
  { id: "s3", ring: [[2.2, 7.2], [3.4, 6.8], [4.4, 7.6], [4, 8.8], [2.8, 9], [1.9, 8.2]] },
];
const SCHEMATIC_FEATURE: Shape[] = [
  { id: "f0", ring: [[1, 5], [2.2, 2.4], [5, 1.4], [8, 2.6], [9, 5.4], [7.4, 8], [4, 8.8], [1.8, 7.4]] },
  { id: "f1", ring: [[2.6, 4.6], [4, 3], [5.6, 3.2], [5.4, 5.4], [3.6, 6]], zone: true },
  { id: "f2", ring: [[5.8, 4], [7.6, 3.8], [8, 5.6], [6.4, 6.6]], zone: true },
];

function project(shapes: Shape[], width: number, height: number, pad: number) {
  const points = shapes.flatMap((shape) => shape.ring);
  const lons = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  const minLon = Math.min(...lons); const maxLon = Math.max(...lons);
  const minLat = Math.min(...lats); const maxLat = Math.max(...lats);
  const k = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const w = Math.max((maxLon - minLon) * k, 1e-9);
  const h = Math.max(maxLat - minLat, 1e-9);
  const scale = Math.min((width - pad * 2) / w, (height - pad * 2) / h);
  const offsetX = (width - w * scale) / 2;
  const offsetY = (height - h * scale) / 2;
  return ([lon, lat]: Position): Position => [offsetX + (lon - minLon) * k * scale, offsetY + (maxLat - lat) * scale];
}

function pathOf(ring: Position[], to: (p: Position) => Position): string {
  const step = Math.max(1, Math.ceil(ring.length / 180)); // boundaries can have thousands of vertices; a drawing does not need them
  const kept = ring.filter((_, index) => index % step === 0);
  return `${kept.map((p, index) => { const [x, y] = to(p); return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`; }).join(" ")}Z`;
}

/** A map-like drawing: a faint graticule, the shapes filled with the brand teal, zones a little stronger. Fixed aspect ratio, so it never shifts the layout. */
export function BoundaryArt({ shapes, width = 800, height = 600, label, className }: { shapes: Shape[]; width?: number; height?: number; label: string; className?: string }) {
  const to = project(shapes, width, height, 40);
  const lines = Array.from({ length: 7 }, (_, i) => ((i + 1) * width) / 8);
  const rows = Array.from({ length: 5 }, (_, i) => ((i + 1) * height) / 6);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className={className} preserveAspectRatio="xMidYMid meet">
      <rect width={width} height={height} fill="var(--bg-surface)" />
      <g stroke="var(--border-subtle)" strokeWidth="1" aria-hidden="true">
        {lines.map((x) => <line key={`x${x}`} x1={x} y1="0" x2={x} y2={height} />)}
        {rows.map((y) => <line key={`y${y}`} x1="0" y1={y} x2={width} y2={y} />)}
      </g>
      <g aria-hidden="true" strokeLinejoin="round">
        {shapes.map((shape) => (
          <path
            key={shape.id}
            d={pathOf(shape.ring, to)}
            fill={shape.zone ? "rgba(57, 184, 200, 0.3)" : "rgba(57, 184, 200, 0.14)"}
            stroke="var(--brand-text)"
            strokeWidth={shape.zone ? 1.25 : 2}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </g>
    </svg>
  );
}

/** A schematic of how one MPA is divided into zones. Always schematic: no zone names or types are implied. */
export function ZoneDiagram({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 640 440" role="img" aria-label="Schematic of one protected area: an outer boundary divided into three management zones, labelled Zone 1, Zone 2 and Zone 3." className={className}>
      <rect width="640" height="440" fill="var(--bg-surface)" />
      <path d="M70 230 C60 110 190 40 330 52 C470 62 590 120 574 238 C560 340 440 402 320 392 C190 384 80 340 70 230Z" fill="rgba(57,184,200,0.07)" stroke="var(--brand-text)" strokeWidth="2.5" />
      <path d="M150 220 C150 140 230 100 300 112 L300 300 C230 320 152 300 150 220Z" fill="rgba(57,184,200,0.34)" stroke="var(--brand-text)" strokeWidth="1.5" />
      <path d="M312 112 C400 104 470 140 486 210 L312 214Z" fill="rgba(124,192,255,0.22)" stroke="var(--info)" strokeWidth="1.5" />
      <path d="M312 226 L486 224 C480 300 410 336 312 316Z" fill="rgba(232,183,95,0.2)" stroke="var(--warning)" strokeWidth="1.5" strokeDasharray="6 5" />
      <g fill="var(--text-primary)" fontFamily="var(--font-ui)" fontSize="24" fontWeight="600">
        <text x="208" y="220" textAnchor="middle">Zone 1</text>
        <text x="398" y="182" textAnchor="middle">Zone 2</text>
        <text x="398" y="286" textAnchor="middle">Zone 3</text>
      </g>
      <text x="96" y="424" fill="var(--text-secondary)" fontFamily="var(--font-ui)" fontSize="20">Outer line: the MPA boundary</text>
    </svg>
  );
}

export const FALLBACK_SHAPES = SCHEMATIC;
export const FALLBACK_FEATURE = SCHEMATIC_FEATURE;

interface PublicShapes {
  /** Every published component outline (all MPAs), for the wide map. */
  all: Shape[];
  /** One MPA with its zones, for the feature. */
  feature: Shape[];
  /** True when these are real published boundaries rather than the schematic. */
  published: boolean;
}

const SCHEMATIC_RESULT: PublicShapes = { all: SCHEMATIC, feature: SCHEMATIC_FEATURE, published: false };

function toShapes(mpas: MPA[]): PublicShapes {
  const outlines = (mpa: MPA): Shape[] => (mpa.spatialComponents ?? []).flatMap((component) =>
    component.geometry.polygons.map((polygon, index) => ({ id: `${component.id}-${index}`, ring: polygon.exterior as Position[], zone: component.parentComponentId !== undefined })));
  const all = mpas.flatMap(outlines).filter((shape) => shape.ring.length >= 3);
  if (all.length === 0) return SCHEMATIC_RESULT;
  const richest = [...mpas].sort((a, b) => (b.spatialComponents?.length ?? 0) - (a.spatialComponents?.length ?? 0))[0]!;
  const feature = outlines(richest).filter((shape) => shape.ring.length >= 3);
  return { all, feature: feature.length > 0 ? feature : all, published: true };
}

/** The published public boundaries once they arrive; the schematic until then and whenever they cannot be loaded (the Landing never depends on the API). */
export function usePublicShapes(): PublicShapes {
  const [shapes, setShapes] = useState<PublicShapes>(SCHEMATIC_RESULT);
  useEffect(() => {
    const controller = new AbortController();
    listPublicMpas(controller.signal).then((mpas) => setShapes(toShapes(mpas))).catch(() => undefined);
    return () => controller.abort();
  }, []);
  return shapes;
}
