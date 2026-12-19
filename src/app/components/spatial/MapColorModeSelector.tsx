import { cn } from "../ui/utils";

export type MapColorMode = "component-type" | "classification" | "effectiveness";

/** The general-purpose maps (public map, View Map, Map Editor) open on the spatial component colours (POL-02). */
export const DEFAULT_MAP_COLOR_MODE: MapColorMode = "component-type";

export const MAP_COLOR_MODE_OPTIONS: Array<{ value: MapColorMode; label: string; short: string }> = [
  { value: "component-type", label: "Component Type", short: "Components" },
  { value: "classification", label: "MPA Classification", short: "Classification" },
  { value: "effectiveness", label: "Management Effectiveness", short: "Effectiveness" },
];

/**
 * What the polygon colours on the map mean. One selector, shared by the public map, View Map and the Map Editor, so there is never a
 * second control competing for the same job. Same segmented look as the Street / Satellite control (BasemapToggle); each segment is a
 * toggle button with `aria-pressed`. It is independent of the basemap choice.
 */
export function MapColorModeSelector({ value, onChange, className, compact = false }: { value: MapColorMode; onChange: (mode: MapColorMode) => void; className?: string; /** Phone presentation: one-line short words on screen, the full names for assistive technology (the visible words are part of them). */ compact?: boolean }) {
  return (
    <div role="group" aria-label="Map colours" className={cn("inline-flex max-w-full overflow-hidden rounded-lg border border-line bg-surface", className)}>
      {MAP_COLOR_MODE_OPTIONS.map((option) => (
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
          {/* POL-02a: the full names are drawn only when the map page's header (the SpatialWorkspace `page-header` container: the width
              inside its insets, after the sidebar) is at least 65rem wide, so they never push the page actions onto their own row and shrink
              the map; narrower headers, and any use outside that container, draw the short words. The accessible name is always the full name. */}
          {compact
            ? <><span aria-hidden="true">{option.short}</span><span className="sr-only">{option.label}</span></>
            : <><span aria-hidden="true" className="@min-[65rem]/page-header:hidden">{option.short}</span><span className="sr-only @min-[65rem]/page-header:not-sr-only">{option.label}</span></>}
        </button>
      ))}
    </div>
  );
}
