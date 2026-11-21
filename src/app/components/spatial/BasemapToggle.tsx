import { cn } from "../ui/utils";

export type BasemapStyle = "street" | "satellite";

const OPTIONS: Array<{ value: BasemapStyle; label: string }> = [
  { value: "street", label: "Street" },
  { value: "satellite", label: "Satellite" },
];

/** Compact segmented control for the two existing basemaps. Each segment is a toggle button with `aria-pressed`. */
export function BasemapToggle({ value, onChange, className }: { value: BasemapStyle; onChange: (style: BasemapStyle) => void; className?: string }) {
  return (
    <div data-map-obstacle="" role="group" aria-label="Basemap" className={cn("inline-flex overflow-hidden rounded-lg border border-line bg-surface shadow-[var(--shadow-2)]", className)}>
      {OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "min-h-9 px-3 text-sm font-medium outline-none transition-colors focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand pointer-coarse:min-h-11 pointer-coarse:px-4",
            value === option.value ? "bg-selected text-fg" : "text-fg-secondary hover:bg-hover hover:text-fg",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
