import { Check } from "lucide-react";
import { useLoadReveal } from "../ds/useLoadReveal";
import { LoadingState } from "../ds/LoadingState";

import type { MPA } from "../../data/mockData";
import { formatArea } from "../../lib/formatArea";
import { getMpaClassificationStyle } from "../../lib/mpaClassificationStyle.ts";
import type { PublicEffectivenessStyle } from "../../lib/publicMeatEffectiveness.ts";
import { EffectivenessSwatch } from "../spatial/EffectivenessPatterns";
import { cn } from "../ui/utils";

function typeLabel(type: string): string {
  return type.replace(/-/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/**
 * Public MPA list. Public data only: name, classification, locality and the calculated GIS area (the declared legal area is
 * shown separately, in the selected-MPA details). Selected state is a tint, an accent bar and a check mark plus `aria-pressed`.
 *
 * `effectivenessFor` is set only while the map is coloured by Management Effectiveness. Each row then shows the MPA's effectiveness state
 * (swatch + name), and the classification stays as plain text: its colour dot would otherwise read as an effectiveness colour.
 */
export function PublicMpaList({ mpas, selectedId, emptyMessage, loading = false, onSelect, effectivenessFor, className }: {
  mpas: MPA[];
  selectedId: string | null;
  emptyMessage: string;
  loading?: boolean;
  onSelect: (mpa: MPA) => void;
  effectivenessFor?: (mpaId: string) => PublicEffectivenessStyle;
  className?: string;
}) {
  const reveal = useLoadReveal(loading);
  if (mpas.length === 0) {
    return loading
      ? <LoadingState label="Loading public MPAs…" rows={3} className={cn("px-4 py-4", className)} />
      : <p className={cn("px-4 py-4 text-sm text-fg-secondary", className)}>{emptyMessage}</p>;
  }
  return (
    <ul className={cn("divide-y divide-line", reveal, className)} aria-label="Marine protected areas">
      {mpas.map((mpa) => {
        const selected = selectedId === mpa.id;
        const classification = getMpaClassificationStyle(mpa.managementType ?? mpa.type);
        const effectiveness = effectivenessFor?.(mpa.id);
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
              <span className="flex items-center gap-2 text-xs text-fg-secondary">
                {!effectiveness && <span aria-hidden="true" className="size-3 shrink-0 rounded-sm border border-line-strong" style={{ backgroundColor: classification.color }} />}
                {typeLabel(mpa.managementType ?? mpa.type)} · {mpa.barangay || mpa.locationDescription || "Location not recorded"}
              </span>
              {effectiveness && (
                <span className="flex items-center gap-2 text-xs font-medium text-fg" data-effectiveness={effectiveness.key}>
                  <EffectivenessSwatch style={effectiveness} />
                  <span><span className="sr-only">Management effectiveness: </span>{effectiveness.label}</span>
                </span>
              )}
              <span className="text-xs text-fg-muted">
                {Number.isFinite(mpa.area) ? `Calculated GIS area: ${formatArea(mpa.area)} ha` : "Calculated GIS area unavailable"}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
