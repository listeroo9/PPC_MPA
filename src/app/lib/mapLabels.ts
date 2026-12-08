import type { MpaSpatialGeometry, MpaSpatialPolygon } from "../data/mockData";
import { SPATIAL_COMPONENT_TYPE_STYLES, type ComponentGlyphShape } from "./spatialComponentTypes.ts";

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
  /**
   * Optional interior spots to try for a COMPONENT label, in order (the anchor first), each with the horizontal room the polygon really has at
   * that point for the label's rows (`fitWidth`, px). Without it the inscribed-circle radius decides whether the label fits.
   */
  /** A component label may sit just outside its polygon (below, above, right, left), like an MPA name: used for the SELECTED component so its name is always on the map. */
  outside?: boolean;
  spots?: Array<{ x: number; y: number; fitWidth: number; /** The same, measured for a TWO-line label (taller rows). */ fitWidth2?: number }>;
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
  placement: "inside" | "below" | "above" | "right" | "left" | "external";
  /** Only for an `external` label: the leader line from the label edge to the interior anchor of its component, container pixels. */
  leader?: { x1: number; y1: number; x2: number; y2: number };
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
/**
 * Horizontal room around a point INSIDE a geometry: the distance (degrees of longitude) to the nearest edge on the left and on the right along
 * that latitude, within the part that contains the point (holes respected). 0 when the point is outside every part. A wide, shallow polygon has
 * plenty of horizontal room even though its inscribed circle is small, which is what a line of text needs.
 */
export function horizontalHalfChord(geometry: MpaSpatialGeometry, lng: number, lat: number): number {
  for (const polygon of geometry.polygons) {
    const rings = [polygon.exterior as LabelPosition[], ...(polygon.holes ?? []).map((hole) => hole as LabelPosition[])];
    if (!pointInRings(rings, lng, lat)) continue;
    let left = Infinity;
    let right = Infinity;
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if ((yi > lat) === (yj > lat)) continue;
        const x = xi + ((lat - yi) * (xj - xi)) / (yj - yi);
        if (x < lng) left = Math.min(left, lng - x); else right = Math.min(right, x - lng);
      }
    }
    const half = Math.min(left, right);
    return Number.isFinite(half) ? half : 0;
  }
  return 0;
}

const spotCache = new WeakMap<MpaSpatialGeometry, Array<{ lng: number; lat: number }>>();

/**
 * Interior points of a geometry where a label could sit, the best (the anchor) first and then a few others spread over the largest part. When
 * another feature's label already occupies the anchor (a parent whose centre lies on its children), a label can try these instead of being
 * dropped. Computed once per geometry.
 */
export function labelSpotsForGeometry(geometry: MpaSpatialGeometry): Array<{ lng: number; lat: number }> {
  const cached = spotCache.get(geometry);
  if (cached) return cached;
  const anchor = labelAnchorForGeometry(geometry);
  const spots: Array<{ lng: number; lat: number }> = anchor ? [{ lng: anchor.lng, lat: anchor.lat }] : [];
  const parts = geometry.polygons.filter((polygon) => polygon.exterior.length >= 3);
  if (anchor && parts.length > 0) {
    const part = [...parts].sort((a, b) => polygonArea(b) - polygonArea(a))[0];
    const exterior = part.exterior as LabelPosition[];
    const rings = [exterior, ...(part.holes ?? []).map((hole) => hole as LabelPosition[])];
    const midLat = exterior.reduce((sum, [, lat]) => sum + lat, 0) / exterior.length;
    const scale = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
    const scaled = rings.map((ring) => ring.map(([lng, lat]) => [lng * scale, lat] as LabelPosition));
    const lngs = exterior.map(([lng]) => lng);
    const lats = exterior.map(([, lat]) => lat);
    const minLng = Math.min(...lngs); const maxLng = Math.max(...lngs);
    const minLat = Math.min(...lats); const maxLat = Math.max(...lats);
    const steps = 7;
    const found: Array<{ lng: number; lat: number; d: number }> = [];
    for (let i = 1; i <= steps; i += 1) {
      for (let j = 1; j <= steps; j += 1) {
        const lng = minLng + ((maxLng - minLng) * i) / (steps + 1);
        const lat = minLat + ((maxLat - minLat) * j) / (steps + 1);
        const d = signedDistance(scaled, lng * scale, lat);
        if (d > 0) found.push({ lng, lat, d });
      }
    }
    found.sort((a, b) => b.d - a.d || a.lng - b.lng || a.lat - b.lat);
    const minSeparation = 0.18 * Math.max((maxLng - minLng) * scale, maxLat - minLat);
    for (const candidate of found) {
      if (spots.length >= 7) break;
      if (spots.every((spot) => Math.hypot((spot.lng - candidate.lng) * scale, spot.lat - candidate.lat) >= minSeparation)) spots.push({ lng: candidate.lng, lat: candidate.lat });
    }
  }
  spotCache.set(geometry, spots);
  return spots;
}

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
    // One line keeps up to 48 characters of a component name when the polygon really has the room (the fit test below decides); only the very end is ever cut, with an ellipsis.
    const text = shortenLabel(candidate.text, candidate.kind === "mpa" ? 34 : 48);
    const width = options.measure(text, candidate.fontSize, candidate.fontWeight) + candidate.glyphWidth + 8;
    const height = Math.round(candidate.fontSize * 1.3) + 4;
    const spots: Array<{ placement: PlacedLabel["placement"]; x: number; y: number; text?: string; width?: number; height?: number }> = [];
    // A label sits INSIDE its polygon only when the polygon can hold it; an MPA name may instead sit just outside a small polygon.
    if (candidate.spots && candidate.kind === "component") {
      // measured room: the polygon's real horizontal extent at the label's top, middle and bottom rows (a wide shallow polygon holds a long name)
      for (const spot of candidate.spots) if (spot.fitWidth >= width * 0.85) spots.push({ placement: "inside", x: spot.x, y: spot.y });
      // A name that does not fit on one line may break onto two (at the space that makes the lines most even), the way a printed map breaks a long
      // name; it is tried only after every one-line spot, and it is shortened only at the very end, never in the middle of the name.
      const words = candidate.text.replace(/\s+/g, " ").trim().split(" ");
      if (words.length >= 2) {
        let best: { a: string; b: string; balance: number; w: number } | null = null;
        for (let i = 1; i < words.length; i += 1) {
          // balance the lines on the FULL text, then cut only the very end of a line that is still too long
          const a = words.slice(0, i).join(" ");
          const b = words.slice(i).join(" ");
          const balance = Math.max(options.measure(a, candidate.fontSize, candidate.fontWeight), options.measure(b, candidate.fontSize, candidate.fontWeight));
          if (!best || balance < best.balance) best = { a: shortenLabel(a, 26), b: shortenLabel(b, 26), balance, w: 0 };
        }
        if (best) {
          best.w = Math.max(options.measure(best.a, candidate.fontSize, candidate.fontWeight), options.measure(best.b, candidate.fontSize, candidate.fontWeight));
          const wrappedWidth = best.w + candidate.glyphWidth + 8;
          const wrappedHeight = Math.round(candidate.fontSize * 1.3) * 2 + 4;
          for (const spot of candidate.spots) if ((spot.fitWidth2 ?? 0) >= wrappedWidth * 0.85) spots.push({ placement: "inside", x: spot.x, y: spot.y, text: `${best.a}
${best.b}`, width: wrappedWidth, height: wrappedHeight });
        }
      }
    } else {
      const fitsInside = candidate.radiusPx * 2 >= width * 0.8 && candidate.radiusPx >= height * 0.6;
      if (fitsInside) spots.push({ placement: "inside", x: candidate.x, y: candidate.y });
    }
    if (candidate.kind === "mpa" || candidate.outside) {
      const cx = (candidate.bounds.x1 + candidate.bounds.x2) / 2;
      spots.push(
        { placement: "below", x: cx, y: candidate.bounds.y2 + height / 2 + 4 },
        { placement: "above", x: cx, y: candidate.bounds.y1 - height / 2 - 4 },
        { placement: "right", x: candidate.bounds.x2 + width / 2 + 6, y: (candidate.bounds.y1 + candidate.bounds.y2) / 2 },
        { placement: "left", x: candidate.bounds.x1 - width / 2 - 6, y: (candidate.bounds.y1 + candidate.bounds.y2) / 2 },
      );
    }
    for (const spot of spots) {
      const w = spot.width ?? width;
      const h = spot.height ?? height;
      const rect: LabelRect = { x1: spot.x - w / 2, y1: spot.y - h / 2, x2: spot.x + w / 2, y2: spot.y + h / 2 };
      if (rect.x1 < area.x1 || rect.x2 > area.x2 || rect.y1 < area.y1 || rect.y2 > area.y2) continue; // the FULL text box must be inside
      if (options.obstacles.some((obstacle) => intersects(rect, obstacle, 2))) continue;
      if (placed.some((other) => intersects(rect, other.rect, padding))) continue;
      placed.push({ id: candidate.id, kind: candidate.kind, text: spot.text ?? text, x: spot.x, y: spot.y, width: w, height: h, rect, placement: spot.placement });
      break;
    }
  }
  return placed;
}

// ---------------------------------------------------------------- exterior labels with leader lines

type Pt = [number, number];

export interface ExternalLabelCandidate {
  id: string;
  text: string;
  /** Lower is placed first. */
  priority: number;
  /** Interior anchor of the component, container pixels: the leader's end, guaranteed inside its polygon. */
  x: number;
  y: number;
  /** Larger components first among equal priorities. */
  radiusPx: number;
  fontSize: number;
  fontWeight: number;
  glyphWidth: number;
  /** Component ids a leader MAY pass over: the component itself and its ancestors. Passing over any other component would make the connection ambiguous. */
  allowedIds: string[];
}

export interface ComponentOutline { id: string; rings: Pt[][]; bbox: LabelRect }

export interface ExternalOptions {
  width: number;
  height: number;
  obstacles: LabelRect[];
  /** Rectangles already taken (placed labels). */
  taken: LabelRect[];
  outlines: ComponentOutline[];
  measure: (text: string, fontSize: number, fontWeight: number) => number;
  maxLabels: number;
  margin?: number;
  /** Optional: filled with, for every component that could not be labelled, how many positions were rejected and why (diagnostics and tests only). */
  diagnostics?: Map<string, string>;
}

function pointInRing(ring: Pt[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

type Seg = { x1: number; y1: number; x2: number; y2: number };
const orient = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
function segmentsCross(a: Seg, b: Seg): boolean {
  const d1 = orient(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1);
  const d2 = orient(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2);
  const d3 = orient(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1);
  const d4 = orient(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}
function segmentHitsRect(s: Seg, r: LabelRect, pad = 0): boolean {
  const box: LabelRect = { x1: r.x1 - pad, y1: r.y1 - pad, x2: r.x2 + pad, y2: r.y2 + pad };
  const inside = (x: number, y: number) => x >= box.x1 && x <= box.x2 && y >= box.y1 && y <= box.y2;
  if (inside(s.x1, s.y1) || inside(s.x2, s.y2)) return true;
  const edges: Seg[] = [
    { x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y1 }, { x1: box.x2, y1: box.y1, x2: box.x2, y2: box.y2 },
    { x1: box.x2, y1: box.y2, x2: box.x1, y2: box.y2 }, { x1: box.x1, y1: box.y2, x2: box.x1, y2: box.y1 },
  ];
  return edges.some((edge) => segmentsCross(s, edge));
}

/** Directions tried for an exterior label, in a fixed order (so the result never flickers): up, right, left, down, then the diagonals. */
const EXTERNAL_ANGLES = [-90, 0, 180, 90, -45, -135, 45, 135, -67.5, -22.5, -112.5, -157.5, 22.5, 67.5, 112.5, 157.5];
const EXTERNAL_DISTANCES = [22, 38, 58, 84, 118, 160];

/**
 * Exterior labels for components whose name did not fit inside their polygon. Each label sits beside the component, joined to it by a thin
 * leader line that ends INSIDE the component. A position is accepted only if the label is inside the map, clear of controls and of every other
 * label, and its leader (a) does not cross another leader or any label, and (b) does not pass over any component other than its own and its
 * ancestors (so a leader can never seem to point at the wrong feature). The shortest acceptable leader wins; the order is deterministic. A
 * component with no acceptable position is simply not labelled (the caller keeps its letter).
 */
export function placeExternalLabels(candidates: ExternalLabelCandidate[], options: ExternalOptions): PlacedLabel[] {
  const margin = options.margin ?? 6;
  const area = usableArea(options.width, options.height, margin);
  const taken = [...options.taken];
  const leaders: Seg[] = [];
  const placed: PlacedLabel[] = [];
  const order = [...candidates].sort((a, b) => a.priority - b.priority || b.radiusPx - a.radiusPx || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const candidate of order) {
    if (placed.length >= options.maxLabels) break;
    const lineHeight = Math.round(candidate.fontSize * 1.3);
    const words = candidate.text.replace(/\s+/g, " ").trim().split(" ");
    const widthOf = (text: string) => options.measure(text, candidate.fontSize, candidate.fontWeight);
    const MAX_LINE_CHARS = 30;
    // Balanced splits of the FULL official name into 2 or 3 lines (the widest line as narrow as possible). A split that needs no cut is always
    // preferred; only the very end of a line is cut (with an ellipsis) when even three lines cannot hold the whole name.
    const splits = (lines: 2 | 3): string[] | null => {
      if (words.length < lines) return null;
      let best: { parts: string[]; widest: number } | null = null;
      const consider = (cuts: number[]) => {
        const parts: string[] = [];
        let from = 0;
        for (const cut of [...cuts, words.length]) { parts.push(words.slice(from, cut).join(" ")); from = cut; }
        const widest = Math.max(...parts.map(widthOf));
        if (!best || widest < best.widest) best = { parts, widest };
      };
      if (lines === 2) for (let i = 1; i < words.length; i += 1) consider([i]);
      else for (let i = 1; i < words.length - 1; i += 1) for (let j = i + 1; j < words.length; j += 1) consider([i, j]);
      return best ? (best as { parts: string[] }).parts : null;
    };
    const variants: Array<{ text: string; width: number; height: number; cut: boolean }> = [];
    for (const lines of [2, 3] as const) {
      const parts = splits(lines);
      if (!parts) continue;
      const cut = parts.some((part) => part.length > MAX_LINE_CHARS);
      const shown = parts.map((part) => shortenLabel(part, MAX_LINE_CHARS));
      variants.push({ text: shown.join("\n"), width: Math.max(...shown.map(widthOf)) + candidate.glyphWidth + 8, height: lineHeight * lines + 4, cut });
    }
    const oneLine = candidate.text.replace(/\s+/g, " ").trim();
    variants.push({ text: shortenLabel(oneLine, 34), width: widthOf(shortenLabel(oneLine, 34)) + candidate.glyphWidth + 8, height: lineHeight + 4, cut: oneLine.length > 34 });
    // uncut variants first (narrowest first), cut ones only after them
    variants.sort((x, y) => Number(x.cut) - Number(y.cut) || x.width - y.width);
    const others = options.outlines.filter((outline) => !candidate.allowedIds.includes(outline.id));
    let done = false;
    const why = { outsideMap: 0, controls: 0, otherLabel: 0, coversOtherComponent: 0, leaderCrossesLeader: 0, leaderCrossesLabel: 0, leaderPassesOverOtherComponent: 0 };
    const coversOther = (rect: LabelRect) => {
      // sample the whole box including its edges (1px in), so even a slight overlap with another component counts
      for (let ix = 0; ix <= 6; ix += 1) {
        for (let iy = 0; iy <= 4; iy += 1) {
          const px = rect.x1 + 1 + ((rect.x2 - rect.x1 - 2) * ix) / 6;
          const py = rect.y1 + 1 + ((rect.y2 - rect.y1 - 2) * iy) / 4;
          for (const outline of others) {
            if (px < outline.bbox.x1 || px > outline.bbox.x2 || py < outline.bbox.y1 || py > outline.bbox.y2) continue;
            if (outline.rings.some((ring) => pointInRing(ring, px, py))) return true;
          }
        }
      }
      return false;
    };
    // First pass: only positions that do not cover any other component; second pass (only if the first found none): anywhere acceptable.
    // an uncut official name is preferred over a short leader; positions clear of other components are preferred next
    for (const pool of [variants.filter((v) => !v.cut), variants.filter((v) => v.cut)]) for (const strict of [true, false]) {
      if (done) break;
    for (const distance of EXTERNAL_DISTANCES) {
      for (const angle of EXTERNAL_ANGLES) {
        for (const variant of pool) {
          const dx = Math.cos((angle * Math.PI) / 180);
          const dy = Math.sin((angle * Math.PI) / 180);
          // the nearest edge of the box is `distance` from the anchor along this direction
          const cx = candidate.x + dx * (distance + (Math.abs(dx) * variant.width) / 2);
          const cy = candidate.y + dy * (distance + (Math.abs(dy) * variant.height) / 2);
          const rect: LabelRect = { x1: cx - variant.width / 2, y1: cy - variant.height / 2, x2: cx + variant.width / 2, y2: cy + variant.height / 2 };
          if (rect.x1 < area.x1 || rect.x2 > area.x2 || rect.y1 < area.y1 || rect.y2 > area.y2) { why.outsideMap += 1; continue; }
          if (options.obstacles.some((obstacle) => intersects(rect, obstacle, 2))) { why.controls += 1; continue; }
          if (taken.some((other) => intersects(rect, other, 3))) { why.otherLabel += 1; continue; }
          if (strict && coversOther(rect)) { why.coversOtherComponent += 1; continue; }
          const ex = Math.min(Math.max(candidate.x, rect.x1), rect.x2);
          const ey = Math.min(Math.max(candidate.y, rect.y1), rect.y2);
          const leader: Seg = { x1: ex, y1: ey, x2: candidate.x, y2: candidate.y };
          const length = Math.hypot(leader.x2 - leader.x1, leader.y2 - leader.y1);
          if (length < 8) continue;
          if (leaders.some((other) => segmentsCross(leader, other) || segmentHitsRect(other, rect, 2))) { why.leaderCrossesLeader += 1; continue; }
          if (taken.some((other) => segmentHitsRect(leader, other, 1)) || options.obstacles.some((obstacle) => segmentHitsRect(leader, obstacle, 1))) { why.leaderCrossesLabel += 1; continue; }
          // the leader may only pass over the component itself and its ancestors
          let ambiguous = false;
          const steps = Math.max(2, Math.ceil(length / 4));
          for (let s = 0; s <= steps && !ambiguous; s += 1) {
            const px = leader.x1 + ((leader.x2 - leader.x1) * s) / steps;
            const py = leader.y1 + ((leader.y2 - leader.y1) * s) / steps;
            // 2px of tolerance each way: a leader that merely skims along another component's edge would still read as pointing at it
            for (const outline of others) {
              if (px < outline.bbox.x1 - 2 || px > outline.bbox.x2 + 2 || py < outline.bbox.y1 - 2 || py > outline.bbox.y2 + 2) continue;
              if (outline.rings.some((ring) => pointInRing(ring, px, py) || pointInRing(ring, px + 2, py) || pointInRing(ring, px - 2, py) || pointInRing(ring, px, py + 2) || pointInRing(ring, px, py - 2))) { ambiguous = true; break; }
            }
          }
          if (ambiguous) { why.leaderPassesOverOtherComponent += 1; continue; }
          placed.push({ id: candidate.id, kind: "component", text: variant.text, x: cx, y: cy, width: variant.width, height: variant.height, rect, placement: "external", leader });
          taken.push(rect);
          leaders.push(leader);
          done = true;
          break;
        }
        if (done) break;
      }
      if (done) break;
    }
    }
    if (!done && options.diagnostics) options.diagnostics.set(candidate.id, Object.entries(why).filter(([, count]) => count > 0).map(([reason, count]) => reason + ":" + count).join(" "));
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

export type { ComponentGlyphShape };

/**
 * One small monochrome shape per implemented component type, so the type never depends on colour. Unknown / legacy types get a plain dot.
 * Derived from the one component-type table (spatialComponentTypes.ts), which also holds each type's label and fill colour.
 */
export const COMPONENT_TYPE_GLYPHS: Record<string, ComponentGlyphShape> = Object.fromEntries(
  Object.values(SPATIAL_COMPONENT_TYPE_STYLES).map((style) => [style.key, style.glyph ?? "dot"]),
);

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
