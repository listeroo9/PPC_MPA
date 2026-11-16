/**
 * Helpers for REAL-PLAYBACK animation tests: assertions about frames sampled from a running (not paused) animation by a `requestAnimationFrame`
 * recorder inside the page. Paused-frame tests prove a curve at a chosen time; they cannot see a state that exists for a single painted frame, nor
 * how much of a fade a viewer can actually perceive. These can.
 */
export const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

export interface Sample { t: number }

/** The first sample whose value reaches `threshold` going up (or down), or null. */
export function firstCrossing<T extends Sample>(rows: T[], pick: (row: T) => number, threshold: number, direction: "up" | "down"): number | null {
  for (const row of rows) {
    const value = pick(row);
    if (Number.isNaN(value)) continue;
    if (direction === "up" ? value >= threshold : value <= threshold) return row.t;
  }
  return null;
}

/** The time a value takes to go from 10% to 90% of its range: the stretch of a fade a viewer can actually perceive. */
export function perceivedWindow<T extends Sample>(rows: T[], pick: (row: T) => number, direction: "up" | "down"): number {
  const first = firstCrossing(rows, pick, direction === "up" ? 0.1 : 0.9, direction);
  const last = firstCrossing(rows, pick, direction === "up" ? 0.9 : 0.1, direction);
  if (first === null || last === null) return Number.NaN;
  return last - first;
}

/** Worst absolute deviation of a recorded series from its expected (linear-timeline) value. */
export function worstDeviation<T extends Sample>(rows: T[], pick: (row: T) => number, expected: (t: number) => number): { deviation: number; at: number } {
  let deviation = 0;
  let at = 0;
  for (const row of rows) {
    const value = pick(row);
    if (Number.isNaN(value)) continue;
    const gap = Math.abs(value - expected(row.t));
    if (gap > deviation) { deviation = gap; at = row.t; }
  }
  return { deviation, at };
}

/** Largest change between two consecutive frames (frames more than `maxGap` ms apart are ignored: a stalled frame is not a discontinuity). */
export function biggestJump<T extends Sample>(rows: T[], pick: (row: T) => number, maxGap = 120): { jump: number; at: number } {
  let jump = 0;
  let at = 0;
  for (let i = 1; i < rows.length; i += 1) {
    if (rows[i]!.t - rows[i - 1]!.t > maxGap) continue;
    const a = pick(rows[i - 1]!);
    const b = pick(rows[i]!);
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    const gap = Math.abs(b - a);
    if (gap > jump) { jump = gap; at = rows[i]!.t; }
  }
  return { jump, at };
}
