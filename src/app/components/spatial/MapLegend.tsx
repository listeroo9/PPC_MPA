import { ChevronDown, ChevronUp, ListTree } from "lucide-react";
import { useId, useState } from "react";

import { getMpaClassificationLegendEntries } from "../../lib/mpaClassificationStyle";
import { EMPTY_MAP_LEGEND_DATA, type MapLegendData } from "../../lib/mapLegendData";
import { PUBLIC_EFFECTIVENESS_LEGEND_NOTE, getPublicEffectivenessLegendEntries } from "../../lib/publicMeatEffectiveness";
import { getSpatialComponentTypeLegendEntries, UNRECOGNIZED_COMPONENT_TYPE_STYLE } from "../../lib/spatialComponentTypes";
import { cn } from "../ui/utils";
import { ComponentTypeGlyph, ComponentTypeSwatch } from "./ComponentTypeMarker";
import { EffectivenessSwatch } from "./EffectivenessPatterns";
import { DEFAULT_MAP_COLOR_MODE, type MapColorMode } from "./MapColorModeSelector";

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

const MODE_NAMES: Record<MapColorMode, string> = {
  "component-type": "Component Type",
  classification: "MPA Classification",
  effectiveness: "Management Effectiveness",
};

function FillSwatch({ color }: { color: string }) {
  return <span aria-hidden="true" className="size-3.5 shrink-0 rounded-sm border border-line-strong" style={{ backgroundColor: color }} />;
}

/**
 * Compact operational legend, shared by the public map, View Map and the Map Editor. `showRecorded` adds the Draft / Submitted entries,
 * which are drawn only for people who can see recorded (non-current) boundaries; everyone sees Current and the selection style. It
 * collapses to a single button.
 *
 * `colorMode` says what the fills mean, and the fill key always matches it (it is never described with the wrong key):
 * - Component Type: one merged list of every spatial component type (fill colour + map symbol + name), plus "Unrecognized type" and
 *   "Type not recorded" only when such a polygon is drawn (`legendData`).
 * - MPA Classification: the two adopted whole-MPA classifications, then any earlier or legacy value actually drawn, each with its own colour
 *   and marked as an earlier classification (never offered as a current choice).
 * - Management Effectiveness: the existing MEAT states and note, unchanged.
 * Every row's colour comes from the same table the polygons use.
 */
export function MapLegend({ showRecorded, showClassification = false, colorMode = "classification", showComponentTypes = false, legendData = EMPTY_MAP_LEGEND_DATA, effectivenessNote = PUBLIC_EFFECTIVENESS_LEGEND_NOTE, defaultOpen = false, open: openProp, onOpenChange, className, glassWhenClosed = false }: {
  glassWhenClosed?: boolean;
  showRecorded: boolean;
  /** Show the fill-colour key of the active colouring. */
  showClassification?: boolean;
  colorMode?: MapColorMode;
  /** Add the key to the component-type symbols drawn beside map names (merged into the fill key in the Component Type colouring). */
  showComponentTypes?: boolean;
  /** What is actually drawn, so the optional rows appear only when they describe a polygon on the map. */
  legendData?: MapLegendData;
  /** The Management Effectiveness note; signed-in maps say that the published results cover publicly listed MPAs only. */
  effectivenessNote?: string;
  defaultOpen?: boolean;
  /** MOBILE-01 (D): optional controlled state, so the open legend survives a move between the phone map's control layouts. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const open = openProp ?? ownOpen;
  const toggle = () => { const next = !open; if (openProp === undefined) setOwnOpen(next); onOpenChange?.(next); };
  const panelId = useId();
  const entries = ENTRIES.filter((entry) => showRecorded || entry.key === "current" || entry.key === "selected");
  const classificationEntries = getMpaClassificationLegendEntries(legendData.classificationValues);
  const adoptedClassifications = classificationEntries.filter((entry) => entry.kind === "adopted");
  const recordedClassifications = classificationEntries.filter((entry) => entry.kind === "earlier" || entry.kind === "legacy");
  const otherClassifications = classificationEntries.filter((entry) => entry.kind !== "adopted" && entry.kind !== "earlier" && entry.kind !== "legacy");
  const componentTypeEntries = getSpatialComponentTypeLegendEntries({ unrecognized: legendData.hasUnrecognizedComponentType, notRecorded: legendData.hasComponentTypeNotRecorded });
  const componentFill = showClassification && colorMode === "component-type";
  return (
    <div data-map-obstacle="" data-glass-map-control={glassWhenClosed && !open ? "" : undefined} className={cn("flex min-h-0 w-fit max-w-[15rem] flex-col rounded-lg border border-line bg-surface text-sm text-fg shadow-[var(--shadow-2)]", className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={toggle}
        className="flex min-h-9 w-full items-center justify-between gap-3 rounded-lg px-3 text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-brand pointer-coarse:min-h-11 in-data-[map-tight]:min-w-11 in-data-[map-tight]:justify-center"
      >
        {/* MOBILE-01: on a very short phone map the toggle is an icon button beside "Fit all"; its name stays "Legend". */}
        <ListTree className="hidden size-5 shrink-0 in-data-[map-tight]:block" aria-hidden="true" />
        <span className="in-data-[map-tight]:sr-only">
          Legend
          {/* The closed legend names a non-default colouring only, so the default view keeps its compact legend (and the map room the
              automatic names are placed in); the open legend always names each section explicitly. */}
          {showClassification && (colorMode === "effectiveness" || (showComponentTypes && colorMode !== DEFAULT_MAP_COLOR_MODE)) && <span className="block text-xs font-normal text-fg-muted" data-legend-mode={colorMode}>{MODE_NAMES[colorMode]}</span>}
        </span>
        {open ? <ChevronDown className="size-4 in-data-[map-tight]:hidden" aria-hidden="true" /> : <ChevronUp className="size-4 in-data-[map-tight]:hidden" aria-hidden="true" />}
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
            <li className="space-y-1.5 border-t border-line pt-2" data-legend-section="effectiveness">
              <span className="text-xs font-medium text-fg-secondary">MPA effectiveness (fill colour)</span>
              <ul className="space-y-1">
                {getPublicEffectivenessLegendEntries().map((style) => (
                  <li key={style.key} className="flex items-center gap-2 text-xs">
                    <EffectivenessSwatch style={style} />
                    {style.label}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-fg-muted" data-legend-note="effectiveness">{effectivenessNote}</p>
            </li>
          ) : componentFill ? (
            <li className="space-y-1.5 border-t border-line pt-2" data-legend-section="component-type">
              <span className="text-xs font-medium text-fg-secondary">Spatial component type (fill colour and symbol)</span>
              <ul className="space-y-1">
                {componentTypeEntries.map((style) => (
                  <li key={style.key} className="flex items-center gap-2 text-xs" data-legend-entry={style.key}>
                    <ComponentTypeSwatch style={style} />
                    {style.glyph ? <ComponentTypeGlyph shape={style.glyph} /> : <span aria-hidden="true" className="size-3.5 shrink-0" />}
                    {style.label}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-fg-muted">Component colours identify geographic components only; they do not show permitted or prohibited activities.</p>
            </li>
          ) : showClassification ? (
            <li className="space-y-1.5 border-t border-line pt-2" data-legend-section="classification">
              <span className="text-xs font-medium text-fg-secondary">Whole-MPA classification (fill colour)</span>
              <ul className="space-y-1">
                {adoptedClassifications.map(({ color, label, key }) => (
                  <li key={key} className="flex items-center gap-2 text-xs" data-legend-entry={key}>
                    <FillSwatch color={color} />
                    {label}
                  </li>
                ))}
              </ul>
              {recordedClassifications.length > 0 && (
                <>
                  <span className="block pt-1 text-xs font-medium text-fg-secondary">Earlier classifications (kept on existing records)</span>
                  <ul className="space-y-1">
                    {recordedClassifications.map(({ color, label, key }) => (
                      <li key={key} className="flex items-center gap-2 text-xs" data-legend-entry={key}>
                        <FillSwatch color={color} />
                        {label}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {otherClassifications.length > 0 && (
                <ul className="space-y-1">
                  {otherClassifications.map(({ color, label, key }) => (
                    <li key={key} className="flex items-center gap-2 text-xs" data-legend-entry={key}>
                      <FillSwatch color={color} />
                      {label} or unrecognized
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ) : (
            <li className="border-t border-line pt-2 text-xs text-fg-muted">Fill colour shows the MPA classification.</li>
          )}
          {showComponentTypes && !componentFill && (
            <li className="space-y-1.5 border-t border-line pt-2" data-legend-section="component-symbols">
              <span className="text-xs font-medium text-fg-secondary">Spatial component symbols (beside map names)</span>
              <ul className="space-y-1">
                {componentTypeEntries.filter((style) => style.glyph && (style !== UNRECOGNIZED_COMPONENT_TYPE_STYLE || legendData.hasUnrecognizedComponentType)).map((style) => (
                  <li key={style.key} className="flex items-center gap-2 text-xs">
                    <ComponentTypeGlyph shape={style.glyph!} />
                    {style.label}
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
