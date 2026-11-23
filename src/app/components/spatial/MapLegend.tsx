import { ChevronDown, ChevronUp } from "lucide-react";
import { useId, useState } from "react";

import { getMpaClassificationLegendEntries } from "../../lib/mpaClassificationStyle";
import { PUBLIC_EFFECTIVENESS_LEGEND_NOTE, getPublicEffectivenessLegendEntries } from "../../lib/publicMeatEffectiveness";
import { COMPONENT_GLYPH_PATHS, COMPONENT_TYPE_GLYPHS, componentGlyphShape } from "../../lib/mapLabels";
import { SUPPORTED_SPATIAL_COMPONENT_TYPES, spatialComponentTypeLabel } from "../../lib/spatialComponentTypes";
import { cn } from "../ui/utils";
import { EffectivenessSwatch } from "./EffectivenessPatterns";
import type { MapColorMode } from "./MapColorModeSelector";

/** One swatch per drawn line style. Line weight + dash pattern carry the meaning, so it never relies on colour alone. */
function LineSwatch({ dash, weight }: { dash?: string; weight: number }) {
  return (
    <svg viewBox="0 0 32 8" className="h-2 w-8 shrink-0 text-fg" aria-hidden="true">
      <line x1="1" y1="4" x2="31" y2="4" stroke="currentColor" strokeWidth={weight} strokeDasharray={dash} strokeLinecap="butt" />
    </svg>
  );
}

const ENTRIES = [
  { key: "current", label: "Current boundary", note: "solid line", dash: undefined, weight: 2 },
  { key: "pending", label: "Submitted for approval", note: "dashed line", dash: "8 5", weight: 2 },
  { key: "draft", label: "Draft boundary", note: "dotted line", dash: "3 5", weight: 2 },
  { key: "selected", label: "Selected component", note: "heavier line", dash: undefined, weight: 4.5 },
] as const;

/**
 * Compact operational legend. `showRecorded` adds the Draft / Submitted entries, which are drawn only for people who can see
 * recorded (non-current) boundaries; everyone sees Current and the selection style. It collapses to a single button.
 * `colorMode` says what the fills mean: the classification swatches, or the Management Effectiveness states (with the note that only reviewed
 * assessments are shown). The legend never describes fills with the wrong key.
 */
export function MapLegend({ showRecorded, showClassification = false, colorMode = "classification", showComponentTypes = false, defaultOpen = false, className, glassWhenClosed = false }: { glassWhenClosed?: boolean; showRecorded: boolean; showClassification?: boolean; colorMode?: MapColorMode; /** Add the key to the component-type symbols drawn beside map names. */ showComponentTypes?: boolean; defaultOpen?: boolean; className?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  const entries = ENTRIES.filter((entry) => showRecorded || entry.key === "current" || entry.key === "selected");
  return (
    <div data-map-obstacle="" data-glass-map-control={glassWhenClosed && !open ? "" : undefined} className={cn("flex min-h-0 w-fit max-w-[15rem] flex-col rounded-lg border border-line bg-surface text-sm text-fg shadow-[var(--shadow-2)]", className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-9 w-full items-center justify-between gap-3 rounded-lg px-3 text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-brand pointer-coarse:min-h-11"
      >
        <span>
          Legend
          {showClassification && colorMode === "effectiveness" && <span className="block text-xs font-normal text-fg-muted">Management Effectiveness</span>}
        </span>
        {open ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronUp className="size-4" aria-hidden="true" />}
      </button>
      {open && (
        // The entries scroll when the map is short (a phone), so the region is focusable and named: keyboard users can scroll it.
        <div id={panelId} role="region" aria-label="Legend entries" tabIndex={0} className="min-h-0 max-h-[24rem] overflow-y-auto border-t border-line px-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
        <ul className="space-y-2">
          {entries.map((entry) => (
            <li key={entry.key} className="flex items-center gap-3">
              <LineSwatch dash={entry.dash} weight={entry.weight} />
              <span>
                {entry.label}
                <span className="block text-xs text-fg-muted">{entry.note}</span>
              </span>
            </li>
          ))}
          {showClassification && colorMode === "effectiveness" ? (
            <li className="space-y-1.5 border-t border-line pt-2">
              <span className="text-xs font-medium text-fg-secondary">MPA effectiveness (fill colour)</span>
              <ul className="space-y-1">
                {getPublicEffectivenessLegendEntries().map((style) => (
                  <li key={style.key} className="flex items-center gap-2 text-xs">
                    <EffectivenessSwatch style={style} />
                    {style.label}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-fg-muted">{PUBLIC_EFFECTIVENESS_LEGEND_NOTE}</p>
            </li>
          ) : showClassification ? (
            <li className="space-y-1.5 border-t border-line pt-2">
              <span className="text-xs font-medium text-fg-secondary">MPA classification (fill colour)</span>
              <ul className="space-y-1">
                {getMpaClassificationLegendEntries().map(({ color, label }) => (
                  <li key={label} className="flex items-center gap-2 text-xs">
                    <span aria-hidden="true" className="size-3.5 shrink-0 rounded-sm border border-line-strong" style={{ backgroundColor: color }} />
                    {label}
                  </li>
                ))}
              </ul>
            </li>
          ) : (
            <li className="border-t border-line pt-2 text-xs text-fg-muted">Fill colour shows the MPA classification.</li>
          )}
          {showComponentTypes && (
            <li className="space-y-1.5 border-t border-line pt-2">
              <span className="text-xs font-medium text-fg-secondary">Component symbols (beside map names)</span>
              <ul className="space-y-1">
                {SUPPORTED_SPATIAL_COMPONENT_TYPES.map((type) => (
                  <li key={type} className="flex items-center gap-2 text-xs">
                    <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false" className={cn("size-3.5 shrink-0 text-fg", COMPONENT_TYPE_GLYPHS[type] === "ring" ? "fill-none stroke-current [stroke-width:1.4]" : "fill-current")}>
                      <path d={COMPONENT_GLYPH_PATHS[componentGlyphShape(type)]} />
                    </svg>
                    {spatialComponentTypeLabel(type)}
                  </li>
                ))}
              </ul>
            </li>
          )}
        </ul>
        </div>
      )}
    </div>
  );
}
