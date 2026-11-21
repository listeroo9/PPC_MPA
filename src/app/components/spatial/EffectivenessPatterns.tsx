import { useId } from "react";

import type { PublicEffectivenessStyle } from "../../lib/publicMeatEffectiveness";
import { cn } from "../ui/utils";

/** Ids of the document-wide pattern definitions the effectiveness map polygons point at (see styles/effectiveness.css). */
export const EFFECTIVENESS_PATTERN_IDS = { hatch: "mpa-effectiveness-hatch", dots: "mpa-effectiveness-dots" } as const;

const PATTERN_SIZE = 7;

function PatternShapes({ pattern }: { pattern: "hatch" | "dots" }) {
  return (
    <>
      <rect width={PATTERN_SIZE} height={PATTERN_SIZE} style={{ fill: "var(--mpa-eff-pattern-bg)" }} />
      {pattern === "hatch"
        ? <line x1="0" y1="0" x2="0" y2={PATTERN_SIZE} style={{ stroke: "var(--mpa-eff-pattern-ink)", strokeWidth: 2 }} />
        : <circle cx={PATTERN_SIZE / 2} cy={PATTERN_SIZE / 2} r="1.5" style={{ fill: "var(--mpa-eff-pattern-ink)" }} />}
    </>
  );
}

/**
 * Pattern definitions for the two states without a score. They live in the page (not inside Leaflet's own SVG) and the polygons use them through
 * CSS (`fill: url(#...)`), so Leaflet keeps drawing, hit-testing and styling the paths exactly as before.
 */
export function EffectivenessPatternDefs() {
  return (
    <svg aria-hidden="true" focusable="false" width="0" height="0" className="pointer-events-none absolute">
      <defs>
        <pattern id={EFFECTIVENESS_PATTERN_IDS.hatch} patternUnits="userSpaceOnUse" width={PATTERN_SIZE} height={PATTERN_SIZE} patternTransform="rotate(45)">
          <PatternShapes pattern="hatch" />
        </pattern>
        <pattern id={EFFECTIVENESS_PATTERN_IDS.dots} patternUnits="userSpaceOnUse" width={PATTERN_SIZE} height={PATTERN_SIZE}>
          <PatternShapes pattern="dots" />
        </pattern>
      </defs>
    </svg>
  );
}

/**
 * Small visual key for one effectiveness state: a solid swatch for the scored levels, the same hatch or dot pattern the map uses for the
 * two states without a score. Always shown next to the state's name, so it is never the only carrier of meaning.
 */
export function EffectivenessSwatch({ style, className }: { style: PublicEffectivenessStyle; className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  if (style.pattern === "solid") {
    return <span aria-hidden="true" className={cn("size-3.5 shrink-0 rounded-sm border border-line-strong", className)} style={{ backgroundColor: style.color }} />;
  }
  const patternId = `eff-swatch-${uid}`;
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 14 14" className={cn("size-3.5 shrink-0 rounded-sm", className)}>
      <defs>
        <pattern id={patternId} patternUnits="userSpaceOnUse" width={PATTERN_SIZE} height={PATTERN_SIZE} patternTransform={style.pattern === "hatch" ? "rotate(45)" : undefined}>
          <PatternShapes pattern={style.pattern} />
        </pattern>
      </defs>
      <rect x="0.5" y="0.5" width="13" height="13" rx="2" fill={`url(#${patternId})`} style={{ stroke: "var(--mpa-eff-pattern-ink)", strokeWidth: 1 }} />
    </svg>
  );
}
