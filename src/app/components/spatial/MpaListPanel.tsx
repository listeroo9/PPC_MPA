import { Check } from "lucide-react";
import { useLoadReveal } from "../ds/useLoadReveal";
import { LoadingState } from "../ds/LoadingState";

import type { MPA } from "../../data/mockData";
import { formatArea } from "../../lib/formatArea";
import { getMpaClassificationStyle, mpaClassificationDisplayLabel } from "../../lib/mpaClassificationStyle.ts";
import type { PublicEffectivenessStyle } from "../../lib/publicMeatEffectiveness.ts";
import { cn } from "../ui/utils";
import { StatusBadge } from "../ds/StatusBadge";
import { EffectivenessSwatch } from "./EffectivenessPatterns";
import type { MapColorMode } from "./MapColorModeSelector";
import { summarizeMpaBoundaries } from "./mpaBoundarySummary";

export interface MpaListPanelProps {
  mpas: MPA[];
  selectedId: string | null;
  loading?: boolean;
  /** Read by assistive technology while the first page loads. */
  loadingLabel?: string;
  /** Shown when the list is empty and nothing is loading. */
  emptyMessage: string;
  onSelect: (mpa: MPA) => void;
  /** The map's active colouring, so the row indicator never contradicts the polygons (see below). */
  colorMode?: MapColorMode;
  /** Set only while the map is drawn by Management Effectiveness: each row then shows the MPA's effectiveness state. */
  effectivenessFor?: (mpaId: string) => PublicEffectivenessStyle;
  /**
   * Authenticated maps: the boundary lifecycle badges (Current / Submitted / Draft) and the calculated area of the geometry actually drawn.
   * The public map shows published boundaries only, so it has neither.
   */
  showBoundaryStatus?: boolean;
  className?: string;
}

/**
 * The one MPA list of every map (public map, View Map, Map Editor; POL-02 shared map interface). Its design is the public map's: name,
 * whole-MPA classification, locality and calculated GIS area (the declared legal area lives in the selected-MPA details). The selected
 * row uses a restrained tint, an accent bar and a check mark (never colour alone) and is exposed with `aria-pressed`.
 *
 * The row indicator follows the map colouring:
 * - MPA Classification: a swatch in the classification colour, next to the classification text.
 * - Management Effectiveness: the effectiveness state (swatch + name); the classification stays as plain text.
 * - Component Type: no swatch at all. One MPA can hold components of several types, so a single whole-MPA colour would contradict the
 *   polygons; the classification stays as text.
 */
export function MpaListPanel({ mpas, selectedId, loading = false, loadingLabel = "Loading MPAs…", emptyMessage, onSelect, colorMode = "classification", effectivenessFor, showBoundaryStatus = false, className }: MpaListPanelProps) {
  const reveal = useLoadReveal(loading);
  if (mpas.length === 0) {
    return loading
      ? <LoadingState label={loadingLabel} rows={3} className={cn("px-4 py-4", className)} />
      : <p className={cn("px-4 py-4 text-sm text-fg-secondary", className)}>{emptyMessage}</p>;
  }
  return (
    <ul className={cn("divide-y divide-line", reveal, className)} aria-label="Marine protected areas">
      {mpas.map((mpa) => {
        const selected = selectedId === mpa.id;
        const classification = getMpaClassificationStyle(mpa.type);
        const effectiveness = colorMode === "effectiveness" ? effectivenessFor?.(mpa.id) : undefined;
        const summary = showBoundaryStatus ? summarizeMpaBoundaries(mpa) : null;
        const calculatedArea = summary ? summary.calculatedAreaHa : Number.isFinite(mpa.area) ? mpa.area : undefined;
        const calculatedAreaLabel = summary ? summary.calculatedAreaLabel : "Calculated GIS area";
        return (
          <li key={mpa.id}>
            <button
              type="button"
              aria-pressed={selected}
              data-selected={selected ? "true" : undefined}
              onClick={() => onSelect(mpa)}
              className={cn(
                "flex w-full min-w-0 flex-col gap-1 border-l-2 px-4 py-3 text-left outline-none transition-controls focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand pointer-coarse:min-h-14",
                selected ? "border-l-brand bg-selected" : "border-l-transparent hover:bg-hover",
              )}
            >
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0 break-words text-sm font-semibold text-fg">{mpa.name}</span>
                {selected && <Check className="motion-pop mt-0.5 size-4 shrink-0 text-link" aria-label="Selected" />}
              </span>
              {summary && (
                <span className="flex flex-wrap items-center gap-1.5">
                  {summary.hasCurrent ? <StatusBadge status="current" label="Current boundary" /> : summary.state === "none" ? <StatusBadge status="draft" label="No boundary" /> : null}
                  {summary.hasPending && <StatusBadge status="pending" label="Submitted for approval" />}
                  {summary.hasDraft && <StatusBadge status="draft" label="Draft" />}
                </span>
              )}
              <span className="flex items-center gap-2 text-xs text-fg-secondary" data-classification={mpa.type}>
                {colorMode === "classification" && <span aria-hidden="true" data-classification-swatch="" className="size-3 shrink-0 rounded-sm border border-line-strong" style={{ backgroundColor: classification.color }} />}
                <span><span className="sr-only">MPA classification: </span>{mpaClassificationDisplayLabel(mpa.type)} · {mpa.barangay || mpa.locationDescription || "Location not recorded"}</span>
              </span>
              {effectiveness && (
                <span className="flex items-center gap-2 text-xs font-medium text-fg" data-effectiveness={effectiveness.key}>
                  <EffectivenessSwatch style={effectiveness} />
                  <span><span className="sr-only">Management effectiveness: </span>{effectiveness.label}</span>
                </span>
              )}
              <span className="text-xs text-fg-muted">
                {calculatedArea === undefined ? "Calculated GIS area unavailable" : `${calculatedAreaLabel}: ${formatArea(calculatedArea)} ha`}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
