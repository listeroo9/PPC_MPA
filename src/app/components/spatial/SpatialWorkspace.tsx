import { ChevronUp, ChevronDown, PanelBottomOpen } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { cn } from "../ui/utils";
import { BasemapToggle, type BasemapStyle } from "./BasemapToggle";
import { useFillViewport } from "./useFillViewport";

/** Classes that anchor the compass under the basemap toggle on the same right edge (36px toggle, 44px on touch, 8px gap). */
export const SPATIAL_COMPASS_CLASS = "z-[1000] right-3 top-14 pointer-coarse:top-16";

export interface DetailApi {
  /** Closes the phone details sheet. Call it BEFORE opening another modal so only one focus trap is ever active. */
  closeSheet: () => void;
}

export interface SpatialWorkspaceProps {
  title: string;
  description: string;
  /** Page-level actions and layer toggles. They sit in the header, outside the Leaflet map, at every size. */
  pageActions?: ReactNode;
  /** The single map-local action (Fit all). Anchored under the zoom stack on the left inset line. */
  mapAction?: ReactNode;
  /** Persistent messages (load failures, boundary-display errors). They stay above the workspace so the map never moves under them. */
  alerts?: ReactNode;
  /** The Leaflet map. It renders `absolute inset-0` inside the map region. */
  map: ReactNode;
  basemap: BasemapStyle;
  onBasemapChange: (style: BasemapStyle) => void;
  legend: ReactNode;
  /** Small status chip over the map (for example "Loading MPA boundaries…"). */
  mapStatus?: ReactNode;
  listTitle: string;
  listCount: number;
  list: ReactNode;
  /** Selected-feature panel. Absent when nothing is selected. */
  detail?: ReactNode | ((api: DetailApi) => ReactNode);
  detailTitle?: string;
  selectedLabel?: string;
  className?: string;
}

/**
 * Authenticated GIS workspace. The shell stays outside; the map is the dominant region and the context panel sits beside it
 * at 1280px and up. Below that the panel is a non-modal peek bar over the map (list) plus a modal sheet (selected details),
 * so the map stays usable and focus is trapped only when a sheet is deliberately opened.
 *
 * Overlay system: every control sits 12px (`3`) from the map edge. Left column: zoom, then Fit all. Right column: basemap
 * toggle, then the compass. Bottom-left: legend. Bottom-right: the attribution, untouched.
 */
export function SpatialWorkspace(props: SpatialWorkspaceProps) {
  const { title, description, pageActions, mapAction, alerts, map, basemap, onBasemapChange, legend, mapStatus, listTitle, listCount, list, detail, detailTitle, selectedLabel, className } = props;
  const frameRef = useRef<HTMLDivElement>(null);
  const height = useFillViewport(frameRef, 440);
  const [listOpen, setListOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  // Choosing an MPA collapses the phone list so the map and its selection are visible again.
  useEffect(() => { setListOpen(false); }, [selectedLabel]);
  const peekRef = useRef<HTMLDivElement>(null);
  const [peekHeight, setPeekHeight] = useState(56);
  // Keep the attribution and legend above the peek bar and list panel (they must never be hidden under them).
  useEffect(() => {
    const element = peekRef.current;
    if (!element) return;
    const update = () => setPeekHeight(Math.round(element.getBoundingClientRect().height));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const renderDetail = (api: DetailApi) => (typeof detail === "function" ? detail(api) : detail);
  const hasDetail = Boolean(detail);

  return (
    <section aria-label="Map workspace" className={cn("spatial-workspace flex flex-col gap-3", className)}>
      {/* Page chrome (title, description, actions, alerts): the part of a map page that may move with the navigation direction (see
          `[data-page-chrome]` in motion.css). It is a SIBLING of the map frame below, so no transform ever sits above Leaflet; the route
          surface itself stays opacity-only for map pages. */}
      <div data-page-chrome="" className="flex flex-col gap-3">
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold leading-snug text-fg sm:text-2xl">{title}</h1>
            <p className="mt-1 text-sm text-fg-secondary">{description}</p>
          </div>
          {pageActions && <div className="flex flex-wrap items-center gap-2">{pageActions}</div>}
        </header>
        {alerts}
      </div>
      <div
        ref={frameRef}
        style={{ height, ["--spatial-attribution-offset" as string]: `${peekHeight}px`, ["--spatial-peek" as string]: `${peekHeight}px` }}
        className="relative isolate flex min-h-[26rem] overflow-clip rounded-lg border border-line bg-surface"
      >
        <div className="relative min-w-0 flex-1 overflow-clip">
          {map}
          <div className="pointer-events-none absolute inset-0 z-[1000]">
            {mapAction && (
              <div className="pointer-events-auto absolute left-3 top-[5.875rem] pointer-coarse:top-[6.8rem]">{mapAction}</div>
            )}
            <BasemapToggle value={basemap} onChange={onBasemapChange} className="pointer-events-auto absolute right-3 top-3" />
            <div className="pointer-events-auto absolute bottom-[calc(var(--spatial-peek)+0.75rem)] left-3 xl:bottom-3">{legend}</div>
            {mapStatus && <div className="pointer-events-auto absolute left-1/2 top-3 -translate-x-1/2">{mapStatus}</div>}
          </div>

          {/* < 1280px: peek bar + non-modal list panel; details open as a modal sheet. */}
          <div ref={peekRef} className="absolute inset-x-0 bottom-0 z-[1001] xl:hidden">
            {listOpen && (
              <div id="spatial-list-panel" className="max-h-[calc(60dvh-3.5rem)] overflow-y-auto overscroll-contain border-t border-line bg-surface">{list}</div>
            )}
            <div className="flex min-h-14 items-center gap-3 border-t border-line bg-surface px-4 pb-[var(--safe-bottom)]">
              <button
                type="button"
                aria-expanded={listOpen}
                aria-controls="spatial-list-panel"
                onClick={() => setListOpen((value) => !value)}
                className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 rounded-md text-left text-sm font-medium text-fg outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <span className="min-w-0 truncate">{selectedLabel ? selectedLabel : `${listTitle} (${listCount})`}</span>
                {listOpen ? <ChevronDown className="size-4 shrink-0" aria-hidden="true" /> : <ChevronUp className="size-4 shrink-0" aria-hidden="true" />}
              </button>
              {hasDetail && (
                <Button type="button" variant="secondary" className="min-h-11 shrink-0" onClick={() => setDetailOpen(true)}>
                  <PanelBottomOpen aria-hidden="true" />
                  Details
                </Button>
              )}
            </div>
          </div>
        </div>

        <aside aria-label="MPA list and selection details" className="hidden w-80 shrink-0 flex-col border-l border-line bg-surface xl:flex 2xl:w-96">
          <div className={cn("flex min-h-0 flex-col", hasDetail ? "max-h-[38%] shrink-0" : "flex-1")}>
            <h2 className="shrink-0 border-b border-line px-4 py-3 text-sm font-semibold text-fg">{listTitle} ({listCount})</h2>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{list}</div>
          </div>
          {!hasDetail && <p className="shrink-0 border-t border-line px-4 py-3 text-sm text-fg-secondary">Select an MPA on the map or in the list to see its components and boundary details.</p>}
          {hasDetail && (
            <div className="flex min-h-0 flex-1 flex-col border-t border-line">
              <h2 className="shrink-0 border-b border-line px-4 py-3 text-sm font-semibold text-fg">{detailTitle ?? "Selection"}</h2>
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{renderDetail({ closeSheet: () => undefined })}</div>
            </div>
          )}
        </aside>
      </div>

      <Sheet open={detailOpen && hasDetail} onOpenChange={setDetailOpen}>
        <SheetContent side="bottom" className="max-h-[85dvh] gap-0 overflow-hidden rounded-t-xl border-line bg-surface p-0 pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)] xl:hidden">
          <SheetHeader className="border-b border-line px-4 pr-14 text-left">
            <SheetTitle>{detailTitle ?? "Selection"}</SheetTitle>
            <SheetDescription className="sr-only">Selected MPA details, spatial components and boundary history.</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{renderDetail({ closeSheet: () => setDetailOpen(false) })}</div>
        </SheetContent>
      </Sheet>
    </section>
  );
}
