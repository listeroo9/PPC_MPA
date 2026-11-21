import type { MpaSpatialGeometry, MpaSpatialPolygon } from "../data/mockData";

/**
 * Geographic name labels for the map (pure logic; no Leaflet, no DOM).
 *
 *  1. `labelAnchorForGeometry` finds, once per geometry, a point guaranteed to lie INSIDE the polygon (the pole of inaccessibility: the interior
 *     point farthest from every edge, holes included) and how far that point is from the nearest edge. A centroid or bounding-box middle can fall
 *     outside a concave or holed polygon, so neither is used. A multipolygon is labelled on its largest part.
 *  2. `placeLabels` decides, from screen-space candidates, which labels to draw: highest priority first, full text bounds considered, no overlap
 *     with other labels or with map controls, nothing outside the usable viewport, a density cap, and a deterministic result (the same input
 *     always gives the same output, so labels do not flicker).
 */

export type LabelPosition = [number, number]; // [longitude, latitude]

export interface LabelAnchor {
  lng: number;
  lat: number;
  /** Distance from the anchor to the nearest polygon edge, in degrees of latitude. */
  radiusLat: number;
  /** Area of the labelled (largest) part, in square degrees. */
  areaSqDeg: number;
  /** Bounds of the WHOLE geometry: [minLng, minLat, maxLng, maxLat]. */
  bounds: [number, number, number, number];
}

function ringArea(ring: LabelPosition[]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) sum += (ring[j][0] * ring[i][1]) - (ring[i][0] * ring[j][1]);
  return Math.abs(sum) / 2;
}

function polygonArea(polygon: MpaSpatialPolygon): number {
  return Math.max(0, ringArea(polygon.exterior as LabelPosition[]) - (polygon.holes ?? []).reduce((total, hole) => total + ringArea(hole as LabelPosition[]), 0));
}

function pointInRings(rings: LabelPosition[][], x: number, y: number): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

function segmentDistanceSq(px: number, py: number, a: LabelPosition, b: LabelPosition): number {
  let x = a[0];
  let y = a[1];
  let dx = b[0] - x;
  let dy = b[1] - y;
  if (dx !== 0 || dy !== 0) {
    const t = ((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) { x = b[0]; y = b[1]; } else if (t > 0) { x += dx * t; y += dy * t; }
  }
  dx = px - x;
  dy = py - y;
  return dx * dx + dy * dy;
}

/** Signed distance from a point to the polygon outline: positive inside, negative outside (holes are outside). */
function signedDistance(rings: LabelPosition[][], x: number, y: number): number {
  let minSq = Infinity;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) minSq = Math.min(minSq, segmentDistanceSq(x, y, ring[i], ring[j]));
  }
  return (pointInRings(rings, x, y) ? 1 : -1) * Math.sqrt(minSq);
}

interface Cell { x: number; y: number; h: number; d: number; max: number }

/** Best-first order: highest `max` first; ties are broken by position so the result never depends on insertion order. */
const cellBefore = (a: Cell, b: Cell) => a.max > b.max || (a.max === b.max && (a.x < b.x || (a.x === b.x && a.y < b.y)));

class CellHeap {
  private items: Cell[] = [];
  get length() { return this.items.length; }
  push(cell: Cell) {
    const items = this.items;
    items.push(cell);
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!cellBefore(items[i], items[parent])) break;
      [items[i], items[parent]] = [items[parent], items[i]];
      i = parent;
    }
  }
  pop(): Cell {
    const items = this.items;
    const top = items[0];
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const left = 2 * i + 1;
        const right = left + 1;
        let first = i;
        if (left < items.length && cellBefore(items[left], items[first])) first = left;
        if (right < items.length && cellBefore(items[right], items[first])) first = right;
        if (first === i) break;
        [items[i], items[first]] = [items[first], items[i]];
        i = first;
      }
    }
    return top;
  }
}

/** Pole of inaccessibility of one polygon (exterior + holes), in the same coordinates as the input. */
function poleOfInaccessibility(rings: LabelPosition[][], precision: number): { x: number; y: number; d: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of rings[0]) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  const width = maxX - minX;
  const height = maxY - minY;
  const cellSize = Math.min(width, height);
  if (cellSize === 0) return { x: minX, y: minY, d: 0 };
  let half = cellSize / 2;
  const makeCell = (x: number, y: number, h: number): Cell => { const d = signedDistance(rings, x, y); return { x, y, h, d, max: d + h * Math.SQRT2 }; };
  const heap = new CellHeap();
  for (let x = minX; x < maxX; x += cellSize) for (let y = minY; y < maxY; y += cellSize) heap.push(makeCell(x + half, y + half, half));
  let best = makeCell(minX + width / 2, minY + height / 2, 0);
  // a safety budget: a pathological shape returns its best point so far instead of ever stalling the map
  for (let budget = 20000; heap.length > 0 && budget > 0; budget -= 1) {
    const cell = heap.pop();
    if (cell.d > best.d) best = cell;
    if (cell.max - best.d <= precision) continue;
    half = cell.h / 2;
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) heap.push(makeCell(cell.x + dx * half, cell.y + dy * half, half));
  }
  return { x: best.x, y: best.y, d: best.d };
}

function anchorForPolygon(polygon: MpaSpatialPolygon): { lng: number; lat: number; radiusLat: number } | null {
  const exterior = polygon.exterior as LabelPosition[];
  if (exterior.length < 3) return null;
  const midLat = exterior.reduce((sum, [, lat]) => sum + lat, 0) / exterior.length;
  const scale = Math.max(0.2, Math.cos((midLat * Math.PI) / 180)); // keep east-west and north-south distances comparable
  const scaled = [exterior, ...(polygon.holes ?? []).map((hole) => hole as LabelPosition[])].map((ring) => ring.map(([lng, lat]) => [lng * scale, lat] as LabelPosition));
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const [x, y] of scaled[0]) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  // relative to the thin dimension for compact shapes, but never finer than the long dimension warrants (a long thin strip has a whole centre line of equally good points)
  const precision = Math.max(Math.min(maxX - minX, maxY - minY) / 100, Math.max(maxX - minX, maxY - minY) / 2000, 1e-9);
  const pole = poleOfInaccessibility(scaled, precision);
  return { lng: pole.x / scale, lat: pole.y, radiusLat: Math.max(0, pole.d) };
}

const anchorCache = new WeakMap<MpaSpatialGeometry, LabelAnchor | null>();

/** The label anchor of a (multi)polygon geometry, cached for as long as the same geometry object is in use. */
export function labelAnchorForGeometry(geometry: MpaSpatialGeometry): LabelAnchor | null {
  if (anchorCache.has(geometry)) return anchorCache.get(geometry) ?? null;
  let result: LabelAnchor | null = null;
  const parts = geometry.polygons.filter((polygon) => polygon.exterior.length >= 3);
  if (parts.length > 0) {
    const largest = parts.map((polygon) => ({ polygon, area: polygonArea(polygon) })).sort((a, b) => b.area - a.area)[0];
    const anchor = anchorForPolygon(largest.polygon);
    if (anchor) {
      let minLng = Infinity; let minLat = Infinity; let maxLng = -Infinity; let maxLat = -Infinity;
      for (const polygon of parts) for (const [lng, lat] of polygon.exterior as LabelPosition[]) { minLng = Math.min(minLng, lng); minLat = Math.min(minLat, lat); maxLng = Math.max(maxLng, lng); maxLat = Math.max(maxLat, lat); }
      result = { ...anchor, areaSqDeg: largest.area, bounds: [minLng, minLat, maxLng, maxLat] };
    }
  }
  anchorCache.set(geometry, result);
  return result;
}

// ---------------------------------------------------------------- placement

export interface LabelRect { x1: number; y1: number; x2: number; y2: number }

export interface LabelCandidate {
  id: string;
  kind: "mpa" | "component";
  text: string;
  /** Lower draws first and wins collisions. */
  priority: number;
  /** Anchor in container pixels. */
  x: number;
  y: number;
  /** Distance from the anchor to the nearest polygon edge, in pixels. */
  radiusPx: number;
  /** Pixel bounds of the polygon (or of the whole MPA for an MPA label). */
  bounds: LabelRect;
  fontSize: number;
  fontWeight: number;
  /** Width in pixels of a type glyph drawn before the text (0 for none). */
  glyphWidth: number;
}

export interface PlacedLabel {
  id: string;
  kind: "mpa" | "component";
  text: string;
  /** Centre of the label box, container pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  rect: LabelRect;
  placement: "inside" | "below" | "above" | "right" | "left";
}

export interface PlaceOptions {
  width: number;
  height: number;
  /** Pixel rectangles that must stay clear (map controls, legend, attribution, panels). */
  obstacles: LabelRect[];
  maxLabels: number;
  measure: (text: string, fontSize: number, fontWeight: number) => number;
  /** Clear space kept around every label, in pixels. */
  padding?: number;
  /** Clear space kept to the viewport edge, in pixels. */
  margin?: number;
}

/**
 * A component named "<MPA name> - Whole Management Area" would repeat the MPA name on the map. Drop the repeated prefix (and its
 * separator) so the label says what is distinct; an empty remainder means the component name adds nothing (returns "").
 */
export function distinctComponentName(componentName: string, mpaName: string): string {
  const name = componentName.replace(/\s+/g, " ").trim();
  const mpa = mpaName.replace(/\s+/g, " ").trim();
  if (!mpa || name.length < mpa.length || name.slice(0, mpa.length).toLowerCase() !== mpa.toLowerCase() || /[\p{L}\p{N}]/u.test(name.charAt(mpa.length))) return name;
  const rest = name.slice(mpa.length).replace(/^[\s\-–—:,/|]+/, "").trim();
  return rest;
}

export function shortenLabel(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > maxChars ? `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…` : clean;
}

const intersects = (a: LabelRect, b: LabelRect, pad = 0) => !(a.x2 + pad <= b.x1 || a.x1 - pad >= b.x2 || a.y2 + pad <= b.y1 || a.y1 - pad >= b.y2);

/** The screen rectangle of the usable map area, minus the margin. */
export function usableArea(width: number, height: number, margin: number): LabelRect {
  return { x1: margin, y1: margin, x2: width - margin, y2: height - margin };
}

export function placeLabels(candidates: LabelCandidate[], options: PlaceOptions): PlacedLabel[] {
  const padding = options.padding ?? 3;
  const margin = options.margin ?? 6;
  const area = usableArea(options.width, options.height, margin);
  const placed: PlacedLabel[] = [];
  const order = [...candidates].sort((a, b) => a.priority - b.priority || b.radiusPx - a.radiusPx || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const candidate of order) {
    if (placed.length >= options.maxLabels) break;
    const text = shortenLabel(candidate.text, candidate.kind === "mpa" ? 34 : 28);
    const width = options.measure(text, candidate.fontSize, candidate.fontWeight) + candidate.glyphWidth + 8;
    const height = Math.round(candidate.fontSize * 1.3) + 4;
    const spots: Array<{ placement: PlacedLabel["placement"]; x: number; y: number }> = [];
    // A label sits INSIDE its polygon only when the polygon can hold it; an MPA name may instead sit just outside a small polygon.
    const fitsInside = candidate.radiusPx * 2 >= width * 0.8 && candidate.radiusPx >= height * 0.6;
    if (fitsInside) spots.push({ placement: "inside", x: candidate.x, y: candidate.y });
    if (candidate.kind === "mpa") {
      const cx = (candidate.bounds.x1 + candidate.bounds.x2) / 2;
      spots.push(
        { placement: "below", x: cx, y: candidate.bounds.y2 + height / 2 + 4 },
        { placement: "above", x: cx, y: candidate.bounds.y1 - height / 2 - 4 },
        { placement: "right", x: candidate.bounds.x2 + width / 2 + 6, y: (candidate.bounds.y1 + candidate.bounds.y2) / 2 },
        { placement: "left", x: candidate.bounds.x1 - width / 2 - 6, y: (candidate.bounds.y1 + candidate.bounds.y2) / 2 },
      );
    }
    for (const spot of spots) {
      const rect: LabelRect = { x1: spot.x - width / 2, y1: spot.y - height / 2, x2: spot.x + width / 2, y2: spot.y + height / 2 };
      if (rect.x1 < area.x1 || rect.x2 > area.x2 || rect.y1 < area.y1 || rect.y2 > area.y2) continue; // the FULL text box must be inside
      if (options.obstacles.some((obstacle) => intersects(rect, obstacle, 2))) continue;
      if (placed.some((other) => intersects(rect, other.rect, padding))) continue;
      placed.push({ id: candidate.id, kind: candidate.kind, text, x: spot.x, y: spot.y, width, height, rect, placement: spot.placement });
      break;
    }
  }
  return placed;
}

/** Automatic-label density for a map of this width (starting points, not universal limits). */
export function maxAutomaticLabels(mapWidth: number): number {
  if (mapWidth < 700) return 8;
  if (mapWidth < 1100) return 16;
  return 24;
}

// ---------------------------------------------------------------- component type glyphs

export type ComponentGlyphShape = "square" | "diamond" | "triangle" | "ring" | "hexagon" | "circle" | "bar" | "dot";

/** One small monochrome shape per implemented component type, so the type never depends on colour. Unknown / legacy types get a plain dot. */
export const COMPONENT_TYPE_GLYPHS: Record<string, ComponentGlyphShape> = {
  reserve: "square",
  sanctuary: "diamond",
  "fish-sanctuary": "triangle",
  zone: "ring",
  reef: "hexagon",
  island: "circle",
  buffer: "bar",
};

export function componentGlyphShape(type: string | undefined): ComponentGlyphShape {
  return (type && COMPONENT_TYPE_GLYPHS[type]) || "dot";
}

/** Outline of each glyph in a 10x10 box. Drawn with `currentColor`; the ring is a stroke, the rest are fills (see leaflet.css). */
export const COMPONENT_GLYPH_PATHS: Record<ComponentGlyphShape, string> = {
  square: "M1.6 1.6h6.8v6.8H1.6z",
  diamond: "M5 0.8 9.2 5 5 9.2 0.8 5z",
  triangle: "M5 1 9.2 8.8H0.8z",
  ring: "M5 1.4a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 1 0 0-7.2z",
  hexagon: "M2.7 1.2h4.6L9.4 5 7.3 8.8H2.7L0.6 5z",
  circle: "M5 1a4 4 0 1 0 0 8 4 4 0 1 0 0-8z",
  bar: "M1 3h8v1.3H1zM1 5.7h8V7H1z",
  dot: "M5 3.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 1 0 0-3.2z",
};
