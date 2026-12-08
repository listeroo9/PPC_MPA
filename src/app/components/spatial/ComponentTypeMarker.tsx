import { COMPONENT_GLYPH_PATHS } from "../../lib/mapLabels";
import { getSpatialComponentTypeStyle, type ComponentGlyphShape, type SpatialComponentTypeStyle } from "../../lib/spatialComponentTypes";
import { cn } from "../ui/utils";

/** The component-type symbol drawn beside map names, in the text colour (so it reads in both themes). Decorative: the label carries the meaning. */
export function ComponentTypeGlyph({ shape, className }: { shape: ComponentGlyphShape; className?: string }) {
  return (
    <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false" className={cn("size-3.5 shrink-0 text-fg", shape === "ring" ? "fill-none stroke-current [stroke-width:1.4]" : "fill-current", className)}>
      <path d={COMPONENT_GLYPH_PATHS[shape]} />
    </svg>
  );
}

/** The component-type fill colour, from the one component-type table. Decorative. */
export function ComponentTypeSwatch({ style, className }: { style: SpatialComponentTypeStyle; className?: string }) {
  return <span aria-hidden="true" data-component-swatch={style.key} className={cn("size-3.5 shrink-0 rounded-sm border border-line-strong", className)} style={{ backgroundColor: style.color }} />;
}

/**
 * Swatch + symbol for one stored component type, exactly as the map draws it. The swatch is shown only while the map is coloured by
 * component type (otherwise the polygon colour means something else); the symbol is always shown. Decorative: pair it with the type label.
 */
export function ComponentTypeMarker({ componentType, showSwatch, className }: { componentType: string | null | undefined; showSwatch: boolean; className?: string }) {
  const style = getSpatialComponentTypeStyle(componentType);
  return (
    <span aria-hidden="true" className={cn("inline-flex shrink-0 items-center gap-1", className)}>
      {showSwatch && <ComponentTypeSwatch style={style} />}
      {style.glyph && <ComponentTypeGlyph shape={style.glyph} />}
    </span>
  );
}
