import { Check } from "lucide-react";
import { useLoadReveal } from "../ds/useLoadReveal";
import { LoadingState } from "../ds/LoadingState";

import type { MPA } from "../../data/mockData";
import { formatArea } from "../../lib/formatArea";
import { cn } from "../ui/utils";
import { StatusBadge } from "../ds/StatusBadge";
import { summarizeMpaBoundaries } from "./mpaBoundarySummary";

function typeLabel(type: string | undefined): string {
  return (type || "").replace(/-/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export interface MpaListPanelProps {
  mpas: MPA[];
  selectedId: string | null;
  loading?: boolean;
  /** Shown when the list is empty and nothing is loading. */
  emptyMessage: string;
  onSelect: (mpa: MPA) => void;
  className?: string;
}

/**
 * Operational MPA list: name, classification, boundary lifecycle and the calculated GIS area. The selected row uses a
 * restrained tint, an accent bar and a check mark (never colour alone) and is exposed with `aria-pressed`.
 */
export function MpaListPanel({ mpas, selectedId, loading = false, emptyMessage, onSelect, className }: MpaListPanelProps) {
  const reveal = useLoadReveal(loading);
  if (mpas.length === 0) {
    return loading
      ? <LoadingState label="Loading MPA boundaries…" rows={3} className={cn("px-4 py-3", className)} />
      : <p className={cn("px-4 py-3 text-sm text-fg-secondary", className)}>{emptyMessage}</p>;
  }
  return (
    <ul className={cn("divide-y divide-line", reveal, className)} aria-label="Marine protected areas">
      {mpas.map((mpa) => {
        const summary = summarizeMpaBoundaries(mpa);
        const selected = selectedId === mpa.id;
        return (
          <li key={mpa.id}>
            <button
              type="button"
              aria-pressed={selected}
              data-selected={selected ? "true" : undefined}
              onClick={() => onSelect(mpa)}
              className={cn(
                "relative flex w-full min-w-0 flex-col gap-1.5 border-l-2 px-4 py-3 text-left outline-none transition-controls focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand pointer-coarse:min-h-14",
                selected ? "border-l-brand bg-selected" : "border-l-transparent hover:bg-hover",
              )}
            >
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0 break-words text-sm font-semibold text-fg">{mpa.name}</span>
                {selected && <Check className="motion-pop mt-0.5 size-4 shrink-0 text-link" aria-label="Selected" />}
              </span>
              <span className="flex flex-wrap items-center gap-1.5">
                {summary.hasCurrent ? <StatusBadge status="current" label="Current boundary" /> : summary.state === "none" ? <StatusBadge status="draft" label="No boundary" /> : null}
                {summary.hasPending && <StatusBadge status="pending" label="Submitted for approval" />}
                {summary.hasDraft && <StatusBadge status="draft" label="Draft" />}
              </span>
              <span className="text-xs text-fg-secondary">
                {typeLabel(mpa.managementType ?? mpa.type)} · {mpa.barangay || mpa.locationDescription || "Location not recorded"}
              </span>
              <span className="text-xs text-fg-muted">
                {summary.calculatedAreaHa === undefined ? "Calculated GIS area unavailable" : `${summary.calculatedAreaLabel}: ${formatArea(summary.calculatedAreaHa)} ha`}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
