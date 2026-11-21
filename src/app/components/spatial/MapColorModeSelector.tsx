import { cn } from "../ui/utils";

export type MapColorMode = "classification" | "effectiveness";

const OPTIONS: Array<{ value: MapColorMode; label: string }> = [
  { value: "classification", label: "MPA Classification" },
  { value: "effectiveness", label: "Management Effectiveness" },
];

/**
 * What the polygon colours on the map mean. One selector replaces the old independent "Effectiveness" toggle, so there is never a
 * second control competing for the same job. Same segmented look as the Street / Satellite control (BasemapToggle); each segment is a
 * toggle button with `aria-pressed`. It is independent of the basemap choice.
 */
export function MapColorModeSelector({ value, onChange, className }: { value: MapColorMode; onChange: (mode: MapColorMode) => void; className?: string }) {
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
          {option.label}
        </button>
      ))}
    </div>
  );
}
