import { cn } from "../ui/utils";

export type MapColorMode = "classification" | "effectiveness";

const OPTIONS: Array<{ value: MapColorMode; label: string; short: string }> = [
  { value: "classification", label: "MPA Classification", short: "Classification" },
  { value: "effectiveness", label: "Management Effectiveness", short: "Effectiveness" },
];

/**
 * What the polygon colours on the map mean. One selector replaces the old independent "Effectiveness" toggle, so there is never a
 * second control competing for the same job. Same segmented look as the Street / Satellite control (BasemapToggle); each segment is a
 * toggle button with `aria-pressed`. It is independent of the basemap choice.
 */
export function MapColorModeSelector({ value, onChange, className, compact = false }: { value: MapColorMode; onChange: (mode: MapColorMode) => void; className?: string; /** Phone presentation: one-line short words on screen, the full names for assistive technology (the visible words are part of them). */ compact?: boolean }) {
  return (
    <div role="group" aria-label="Map colours" className={cn("inline-flex max-w-full overflow-hidden rounded-lg border border-line bg-surface", className)}>
      {OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "min-h-9 min-w-0 px-3 py-1.5 text-center text-sm font-medium leading-tight outline-none transition-colors focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand pointer-coarse:min-h-11 pointer-coarse:px-4",
            value === option.value ? "bg-selected text-fg" : "text-fg-secondary hover:bg-hover hover:text-fg",
          )}
        >
          {compact ? <><span aria-hidden="true">{option.short}</span><span className="sr-only">{option.label}</span></> : option.label}
        </button>
      ))}
    </div>
  );
}
