/**
 * Which MPA / component a click or tap on the map means (pure logic).
 *
 * A published boundary can be hit exactly (the point is inside it) or nearly (a thin coastal strip or a tiny polygon is hard to hit; a small
 * pixel tolerance forgives that). Overlapping geometry is resolved predictably:
 *  - inside nested components of ONE MPA -> the deepest (most specific) component, then the smallest;
 *  - overlap that cannot be resolved (different MPAs, or sibling components overlapping at the same depth) -> `choose`: the caller shows a
 *    small, accessible list instead of silently picking an unrelated MPA.
 */

export type PixelPoint = [number, number];

export interface PickCandidate {
  mpaId: string;
  componentId?: string;
  name: string;
  typeLabel?: string;
  /** 0 = top-level component, 1 = child, ... */
  depth: number;
  /** Pixel area of the component's largest ring (a stable tie-break). */
  area: number;
  /** Distance in pixels from the pointer to the polygon (0 when inside). */
  distancePx: number;
  contains: boolean;
}

export type PickResult =
  | { kind: "none" }
  | { kind: "select"; candidate: PickCandidate }
  | { kind: "choose"; options: PickCandidate[] };

export function pointInRings(rings: PixelPoint[][], x: number, y: number): boolean {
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

export function distanceToRings(rings: PixelPoint[][], x: number, y: number): number {
  let minSq = Infinity;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[j];
      const [bx, by] = ring[i];
      const dx = bx - ax;
      const dy = by - ay;
      let t = dx === 0 && dy === 0 ? 0 : ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy);
      t = Math.max(0, Math.min(1, t));
      const px = ax + t * dx - x;
      const py = ay + t * dy - y;
      minSq = Math.min(minSq, px * px + py * py);
    }
  }
  return Math.sqrt(minSq);
}

/** Exact hit counts as distance 0; otherwise the pixel distance to the nearest edge (holes count: a click in a hole is "near", not "inside"). */
export function measurePick(rings: PixelPoint[][], x: number, y: number): { contains: boolean; distancePx: number } {
  const contains = pointInRings(rings, x, y);
  return { contains, distancePx: contains ? 0 : distanceToRings(rings, x, y) };
}

const bestOf = (candidates: PickCandidate[]) => [...candidates].sort((a, b) => b.depth - a.depth || a.area - b.area || a.distancePx - b.distancePx || (a.componentId ?? "").localeCompare(b.componentId ?? ""))[0];

export function resolvePick(candidates: PickCandidate[], tolerancePx: number): PickResult {
  const hits = candidates.filter((candidate) => candidate.contains || candidate.distancePx <= tolerancePx);
  if (hits.length === 0) return { kind: "none" };
  const inside = hits.filter((candidate) => candidate.contains);
  const pool = inside.length > 0 ? inside : hits;
  const byMpa = new Map<string, PickCandidate[]>();
  for (const candidate of pool) byMpa.set(candidate.mpaId, [...(byMpa.get(candidate.mpaId) ?? []), candidate]);

  if (byMpa.size === 1) {
    const [list] = [...byMpa.values()];
    const best = bestOf(list);
    // two overlapping components of the same depth are siblings, not a parent and its child: ask
    const rivals = inside.length > 0 ? list.filter((candidate) => candidate !== best && candidate.depth === best.depth && candidate.componentId !== best.componentId) : [];
    if (rivals.length > 0) return { kind: "choose", options: [best, ...rivals].sort(sortOptions) };
    if (inside.length === 0) {
      // only near misses: the nearest component of this MPA
      return { kind: "select", candidate: [...list].sort((a, b) => a.distancePx - b.distancePx || b.depth - a.depth)[0] };
    }
    return { kind: "select", candidate: best };
  }

  // several MPAs under the pointer
  const perMpa = [...byMpa.values()].map((list) => (inside.length > 0 ? bestOf(list) : [...list].sort((a, b) => a.distancePx - b.distancePx || b.depth - a.depth)[0]));
  if (inside.length === 0) {
    const sorted = [...perMpa].sort((a, b) => a.distancePx - b.distancePx);
    if (sorted[1].distancePx - sorted[0].distancePx >= 4) return { kind: "select", candidate: sorted[0] }; // clearly the nearest
  }
  return { kind: "choose", options: perMpa.sort(sortOptions) };
}

function sortOptions(a: PickCandidate, b: PickCandidate): number {
  return a.distancePx - b.distancePx || b.depth - a.depth || a.area - b.area || a.name.localeCompare(b.name) || a.mpaId.localeCompare(b.mpaId) || (a.componentId ?? "").localeCompare(b.componentId ?? "");
}
