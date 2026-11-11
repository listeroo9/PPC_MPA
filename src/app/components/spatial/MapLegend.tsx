import { ChevronDown, ChevronUp } from "lucide-react";
import { useId, useState } from "react";

import { getMpaClassificationLegendEntries } from "../../lib/mpaClassificationStyle";
import { cn } from "../ui/utils";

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
 */
export function MapLegend({ showRecorded, showClassification = false, defaultOpen = false, className }: { showRecorded: boolean; showClassification?: boolean; defaultOpen?: boolean; className?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  const entries = ENTRIES.filter((entry) => showRecorded || entry.key === "current" || entry.key === "selected");
  return (
    <div className={cn("w-fit max-w-[15rem] rounded-lg border border-line bg-surface text-sm text-fg shadow-[var(--shadow-2)]", className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-9 w-full items-center justify-between gap-3 rounded-lg px-3 text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-brand pointer-coarse:min-h-11"
      >
        Legend
        {open ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronUp className="size-4" aria-hidden="true" />}
      </button>
      {open && (
        <ul id={panelId} className="space-y-2 border-t border-line px-3 py-3">
          {entries.map((entry) => (
            <li key={entry.key} className="flex items-center gap-3">
              <LineSwatch dash={entry.dash} weight={entry.weight} />
              <span>
                {entry.label}
                <span className="block text-xs text-fg-muted">{entry.note}</span>
              </span>
            </li>
          ))}
          {showClassification ? (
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
        </ul>
      )}
    </div>
  );
}
