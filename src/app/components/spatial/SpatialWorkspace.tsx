import { ChevronUp, ChevronDown, Maximize2, Minimize2, PanelBottomOpen } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { cn } from "../ui/utils";
import { BasemapToggle, type BasemapStyle } from "./BasemapToggle";
import { useExpandedBoundary } from "./useExpandedBoundary";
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
  /** The MPA list. A function form receives where it is drawn, so a presentation that renders it in both the narrow panel and the wide aside can give each copy its own element ids. */
  list: ReactNode | ((placement: "panel" | "aside") => ReactNode);
  /** Selected-feature panel. Absent when nothing is selected. */
  detail?: ReactNode | ((api: DetailApi) => ReactNode);
  detailTitle?: string;
  /**
   * Bump this number when a selection was made ON THE MAP (a click or tap on a boundary). Below 1280px the details live in a sheet, which
   * then opens by itself, exactly as if the person had pressed "Details"; at 1280px and up the side panel already shows the selection.
   * Selecting from the list does not bump it, so the list keeps collapsing back to the map as before.
   */
  detailOpenRequest?: number;
  selectedLabel?: string;
  className?: string;
  /**
   * Phase 2F-I-C, opt-in and public-map only: the phone, map-first presentation. The page heading and description stay for assistive
   * technology but are not drawn, the page actions take the full width, the map's minimum height is lower, and Expand map is not
   * offered (the map is already the dominant surface). The map element and every handler are the same as without it.
   */
  compact?: boolean;
  /**
   * Phase 2F-I-D, opt-in and public-map only: the phone bottom sheet. Used only together with `compact`; it REPLACES the peek bar, the list
   * panel and the modal details sheet (their state stays here but is never rendered). The slot is measured like the peek bar, so the legend
   * and attribution keep clear of it, and it carries `data-map-bottom-obstruction` so the map's camera requests leave room for it.
   */
  phoneSheet?: ReactNode;
  /** MOBILE-01 (D): keep the phone map's one-row controls while the page holds the sheet folded for an open Legend (the folded sheet would
   *  otherwise give just enough room to restack them, squeezing the open Legend between Fit all and the map credit). */
  holdTightMapControls?: boolean;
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
  const { title, description, pageActions, mapAction, alerts, map, basemap, onBasemapChange, legend, mapStatus, listTitle, listCount, list, detail, detailTitle, detailOpenRequest, selectedLabel, className, compact = false, phoneSheet, holdTightMapControls = false } = props;
  const renderList = (placement: "panel" | "aside") => (typeof list === "function" ? list(placement) : list);
  const sheetMode = compact && phoneSheet !== undefined;
  const frameRef = useRef<HTMLDivElement>(null);
  const height = useFillViewport(frameRef, compact ? 200 : 360);
  const [listOpen, setListOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  // Phase 2F-H1: below 1280px the map can take the whole screen (same Leaflet instance, same state; only the frame's layout changes).
  const [expanded, setExpanded] = useState(false);
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const exitButtonRef = useRef<HTMLButtonElement>(null);
  const focusAfterToggleRef = useRef(false);
  useEffect(() => {
    if (!focusAfterToggleRef.current) return;
    focusAfterToggleRef.current = false;
    (expanded ? exitButtonRef.current : expandButtonRef.current)?.focus();
  }, [expanded]);
  useEffect(() => {
    if (!expanded) return;
    const leave = () => { if (window.matchMedia?.("(min-width: 1280px)").matches) setExpanded(false); };
    const onKey = (event: KeyboardEvent) => {
      // an open dialog (the details sheet, a chooser) owns Escape first
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("[role=dialog]")) return;
      focusAfterToggleRef.current = true;
      setExpanded(false);
    };
    window.addEventListener("resize", leave);
    document.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("resize", leave); document.removeEventListener("keydown", onKey); };
  }, [expanded]);
  // A tablet that becomes a phone while Expand map is active leaves expanded mode (the phone presentation has no Expand map).
  useEffect(() => { if (compact) setExpanded(false); }, [compact]);
  useExpandedBoundary(frameRef, expanded);
  const toggleExpanded = (next: boolean) => { focusAfterToggleRef.current = true; setExpanded(next); };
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
  }, [sheetMode]);

  // MOBILE-01: on a very short phone map (large text on a small screen) the Legend cannot sit under "Fit all" above the half sheet. Then the
  // two share one top row as icon buttons (names kept for assistive technology, 44px targets), and the half sheet leaves that row uncovered.
  const [frameHeight, setFrameHeight] = useState(0);
  const [remPx, setRemPx] = useState(16);
  // MOBILE-01 (D): the map credit (OpenStreetMap / Esri) is measured, so the layout keeps every control and the half sheet clear of it. The OSM
  // tile policy forbids hiding the attribution beneath UI; large text wraps it onto two or three lines, which fixed offsets cannot allow for.
  const [attributionHeight, setAttributionHeight] = useState(0);
  useEffect(() => {
    const element = frameRef.current;
    if (!element || !sheetMode) return;
    const update = () => { setFrameHeight(Math.round(element.getBoundingClientRect().height)); setRemPx(parseFloat(getComputedStyle(document.documentElement).fontSize) || 16); };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    const credit = element.querySelector<HTMLElement>(".leaflet-control-attribution");
    const measureCredit = () => setAttributionHeight(credit ? Math.ceil(credit.getBoundingClientRect().height) : 0);
    measureCredit();
    const creditObserver = new ResizeObserver(measureCredit);
    if (credit) creditObserver.observe(credit);
    return () => { observer.disconnect(); creditObserver.disconnect(); };
  }, [sheetMode]);
  // the gap a bottom-left control keeps above the sheet: 1.25rem, or more when the credit is taller than that (it then reaches across the map)
  const bottomClearance = Math.max(1.25 * remPx, attributionHeight + 0.25 * remPx);
  // stacked layout needs: Fit all (0.75 + 2.75rem) + gap (0.75rem) + Legend (2.75rem) + the clearance above the sheet
  // how far the map reaches below the screen on the page as laid out (independent of where it is scrolled, so the layout never flips mid-scroll)
  const [foldOverrun, setFoldOverrun] = useState(0);
  // the stacked layout is also given up when lifting the credit to the screen's bottom would push it into the stacked Fit all / Legend room
  const tightMapControls = sheetMode && frameHeight > 0 && (holdTightMapControls || frameHeight - peekHeight < 7 * remPx + bottomClearance || foldOverrun > frameHeight - 7 * remPx - bottomClearance);
  // MOBILE-01 (D): when the map runs past the bottom of the screen (large text on a short phone, where the page scrolls), the credit and every
  // control anchored above it are lifted to the bottom of the visible part of the map, so the required attribution is on screen whenever map
  // imagery is, including on first load, without the visitor having to scroll to find it. The lift is a layout offset (no transform above
  // Leaflet), never rises into the top controls row (tight) or the stacked Fit all / Legend room, and is zero once the whole map is on screen.
  useEffect(() => {
    const element = frameRef.current;
    if (!element || !sheetMode) return;
    let frame = 0;
    const apply = () => {
      frame = 0;
      const rect = element.getBoundingClientRect();
      const height = rect.height;
      const overrun = Math.max(0, Math.ceil(rect.bottom + window.scrollY - window.innerHeight));
      setFoldOverrun((previous) => (previous === overrun ? previous : overrun));
      const lift = rect.top < window.innerHeight ? Math.max(0, rect.bottom - window.innerHeight) : 0;
      const limit = tightMapControls ? height - 3.75 * remPx - attributionHeight : height - 7 * remPx - bottomClearance;
      const offset = Math.max(peekHeight, Math.min(Math.ceil(lift), Math.floor(limit)));
      element.style.setProperty("--spatial-attribution-offset", `${offset}px`);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };
    apply();
    window.addEventListener("scroll", schedule, { passive: true, capture: true });
    window.addEventListener("resize", schedule, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      element.style.removeProperty("--spatial-attribution-offset");
    };
  }, [sheetMode, tightMapControls, peekHeight, attributionHeight, frameHeight, remPx, bottomClearance]);

  const renderDetail = (api: DetailApi) => (typeof detail === "function" ? detail(api) : detail);
  const hasDetail = Boolean(detail);
  const detailsButtonRef = useRef<HTMLButtonElement>(null);
  const openedFromMapRef = useRef(false);
  // The phone sheet owns details; a stale modal flag must not pop a second sheet open when the viewport grows back to a tablet.
  useEffect(() => { if (sheetMode) setDetailOpen(false); }, [sheetMode]);
  useEffect(() => {
    if (!detailOpenRequest || !hasDetail || sheetMode) return;
    if (window.matchMedia?.("(max-width: 1279px)").matches) {
      openedFromMapRef.current = true;
      setDetailOpen(true);
    }
  }, [detailOpenRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section aria-label="Map workspace" className={cn("spatial-workspace flex flex-col gap-3", className)}>
      {/* Page chrome (title, description, actions, alerts): the part of a map page that may move with the navigation direction (see
          `[data-page-chrome]` in motion.css). It is a SIBLING of the map frame below, so no transform ever sits above Leaflet; the route
          surface itself stays opacity-only for map pages. */}
      {/* POL-02a: the chrome is the size container for the header (`page-chrome`), so the header and the colour selector respond to the
          width the page content actually has (after the dashboard sidebar, browser zoom or display scaling), not to the viewport. */}
      <div data-page-chrome="" className={cn("@container/page-chrome flex flex-col gap-2", !compact && "sm:gap-3")} {...(expanded ? { inert: "" } : {})}>
        {/* From 59.5rem of content width the title and the actions share the first row and the description runs underneath at full width
            (the title box no longer reserves the description's one-line width, which pushed the actions onto a row of their own on laptop
            screens). The threshold includes the dashboard band's side insets (below). Narrower content keeps the stacked phone and tablet
            layout; if the actions still do not fit they wrap, never clip. DOM order (title, description, actions) is unchanged, so reading
            and keyboard order are too.
            Inside the dashboard shell a global rule paints every <main> <header> as a band (globals.css `.mpa-shell :where(main) header`),
            so there the header takes the page-header band insets of PageHeader (`rounded-lg px-4 py-3 sm:px-5`); the public map has no band
            and keeps its flush header. The header is also the `page-header` size container: the colour selector measures the width inside
            those insets, so the padding never pushes the actions onto a row of their own. */}
        <header className={cn("@container/page-header flex flex-wrap items-start justify-between gap-x-4 gap-y-2 [.mpa-shell_&]:rounded-lg [.mpa-shell_&]:px-4 [.mpa-shell_&]:py-3 sm:[.mpa-shell_&]:px-5", !compact && "sm:gap-y-3 @min-[59.5rem]/page-chrome:gap-y-0")}>
          <div className={cn("min-w-0", compact ? "sr-only" : "@min-[59.5rem]/page-chrome:contents")}>
            <h1 className="text-lg font-semibold leading-snug text-fg sm:text-2xl @min-[59.5rem]/page-chrome:order-1">{title}</h1>
            {/* Phase 2F-H1: on phones the description is one line so the map keeps the space; the full text returns from 640px. */}
            <p className="mt-0.5 line-clamp-1 text-sm text-fg-secondary sm:mt-1 sm:line-clamp-none @min-[59.5rem]/page-chrome:order-3 @min-[59.5rem]/page-chrome:mt-0 @min-[59.5rem]/page-chrome:basis-full">{description}</p>
          </div>
          {pageActions && <div className={cn("flex flex-wrap items-center gap-2 @min-[59.5rem]/page-chrome:order-2", compact && "w-full")}>{pageActions}</div>}
        </header>
        {alerts}
      </div>
      <div
        ref={frameRef}
        data-expanded={expanded ? "" : undefined}
        style={{ height: expanded ? undefined : height, ...(sheetMode ? {} : { ["--spatial-attribution-offset" as string]: `${peekHeight}px` }), ["--spatial-peek" as string]: `${peekHeight}px`, ...(sheetMode && frameHeight > 0 ? { ["--spatial-map-h" as string]: `${frameHeight}px`, ["--spatial-attr-h" as string]: `${attributionHeight}px` } : {}) }}
        className={cn("relative isolate flex overflow-clip border border-line bg-surface", expanded ? "fixed inset-0 z-40 h-dvh flex-col overscroll-contain rounded-none border-0" : compact ? "min-h-[12rem] rounded-lg" : "min-h-[22rem] rounded-lg sm:min-h-[26rem]")}
      >
        {expanded && (
          /* Row 1: Exit + Approved incidents; row 2: the colour selector at full width. Nothing scrolls sideways. `contents` lets the
              page's own actions take part in this layout; the selector group is moved to its own full-width row. */
          <div
            data-expanded-bar=""
            className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] [&_[role=group]]:order-last [&_[role=group]]:w-full [&_[role=group]>button]:flex-1"
          >
            <Button ref={exitButtonRef} type="button" variant="secondary" className="min-h-11 shrink-0" onClick={() => toggleExpanded(false)}>
              <Minimize2 aria-hidden="true" />
              <span className="max-[359px]:hidden">Exit expanded map</span>
              <span className="min-[360px]:hidden">Exit map</span>
            </Button>
            {pageActions && <div className="contents">{pageActions}</div>}
          </div>
        )}
        <div data-map-frame="" className="relative min-h-0 min-w-0 flex-1 overflow-clip">
          {map}
          <div className="pointer-events-none absolute inset-0 z-[1000]" data-map-tight={tightMapControls ? "" : undefined}>
            {tightMapControls && (
              /* one top row of two square icon buttons: the Legend, then Fit all. They never shrink; with very large text they may sit over the
                 north arrow, which is decorative (it takes no taps). An open legend takes the row's whole width (Fit all, to its right, steps aside
                 until it is closed again, so the entries are never cut off and the Legend button never moves under the finger), stops above the
                 map credit (never over it, never over the sheet), and the page folds the half sheet away while it is open. */
              <div className="group/tight pointer-events-none absolute bottom-[calc(var(--spatial-attribution-offset,var(--spatial-peek))+var(--spatial-attr-h,0px)+0.5rem)] left-3 right-3 top-3 flex items-start gap-2">
                <div data-map-obstacle="" className="pointer-events-auto flex max-h-full min-h-0 min-w-11 flex-col [&>*]:max-w-full">{legend}</div>
                <div data-map-obstacle="" className="pointer-events-auto shrink-0 group-has-[[aria-expanded=true]]/tight:hidden">{mapAction}</div>
              </div>
            )}
            {mapAction && !tightMapControls && (
              <div data-map-obstacle="" className={cn("pointer-events-auto absolute left-3 top-[5.875rem] pointer-coarse:top-[6.8rem]", sheetMode && "top-3 pointer-coarse:top-3")}>{mapAction}</div>
            )}
            {!expanded && !compact && (
              <Button
                ref={expandButtonRef}
                type="button"
                variant="secondary"
                size="icon"
                aria-label="Expand map"
                data-map-obstacle=""
                onClick={() => toggleExpanded(true)}
                className="pointer-events-auto absolute right-3 top-[7.25rem] shadow-[var(--shadow-2)] xl:hidden pointer-coarse:top-[8.25rem] pointer-coarse:size-11"
              >
                <Maximize2 aria-hidden="true" />
              </Button>
            )}
            {/* the phone map has no Street/Satellite switch (the chosen or default basemap stays); tablet and desktop keep it */}
            {!sheetMode && <BasemapToggle value={basemap} onChange={onBasemapChange} className="pointer-events-auto absolute right-3 top-3" />}
            {!tightMapControls && <div data-map-obstacle="" className={cn("pointer-events-auto absolute bottom-[calc(var(--spatial-peek)+0.75rem)] left-3 flex flex-col xl:bottom-3 xl:max-h-[calc(100%-11.5rem)]", "max-h-[calc(100%-var(--spatial-peek)-11.5rem)]", compact && "bottom-[calc(var(--spatial-peek)+1.25rem)] [@media(max-height:500px)]:max-h-[calc(100%-var(--spatial-peek)-0.75rem)]", sheetMode && "bottom-[calc(var(--spatial-attribution-offset,var(--spatial-peek))+max(1.25rem,var(--spatial-attr-h,0px)+0.25rem))] max-h-[max(2.75rem,calc(100%-var(--spatial-attribution-offset,var(--spatial-peek))-4.25rem-max(1.25rem,var(--spatial-attr-h,0px)+0.25rem)))] [@media(max-height:500px)]:max-h-[max(2.75rem,calc(100%-var(--spatial-attribution-offset,var(--spatial-peek))-0.75rem))]")}>{legend}</div>}
            {mapStatus && <div data-map-obstacle="" className="pointer-events-auto absolute left-1/2 top-3 -translate-x-1/2">{mapStatus}</div>}
          </div>

          {/* Phone bottom sheet (public map): measured like the peek bar, never both. */}
          {sheetMode && (
            <div ref={peekRef} data-map-obstacle="" data-map-bottom-obstruction="" className="absolute inset-x-0 bottom-0 z-[1001]">{phoneSheet}</div>
          )}

          {/* < 1280px: peek bar + non-modal list panel; details open as a modal sheet. */}
          {!sheetMode && (
          <div ref={peekRef} data-map-obstacle="" className="absolute inset-x-0 bottom-0 z-[1001] xl:hidden">
            {listOpen && (
              <div id="spatial-list-panel" className="max-h-[calc(60dvh-3.5rem)] overflow-y-auto overscroll-contain border-t border-line bg-surface">{renderList("panel")}</div>
            )}
            <div className="flex min-h-14 items-center gap-3 border-t border-line bg-surface px-4 pb-[var(--safe-bottom)]">
              <button
                type="button"
                aria-expanded={listOpen}
                aria-controls={listOpen ? "spatial-list-panel" : undefined}
                onClick={() => setListOpen((value) => !value)}
                className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 rounded-md text-left text-sm font-medium text-fg outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <span className="min-w-0 truncate">{selectedLabel ? selectedLabel : `${listTitle} (${listCount})`}</span>
                {listOpen ? <ChevronDown className="size-4 shrink-0" aria-hidden="true" /> : <ChevronUp className="size-4 shrink-0" aria-hidden="true" />}
              </button>
              {hasDetail && (
                <Button ref={detailsButtonRef} type="button" variant="secondary" className="min-h-11 shrink-0" onClick={() => { openedFromMapRef.current = false; setDetailOpen(true); }}>
                  <PanelBottomOpen aria-hidden="true" />
                  Details
                </Button>
              )}
            </div>
          </div>
          )}
        </div>

        {!sheetMode && (
        <aside aria-label="MPA list and selection details" className="hidden w-80 shrink-0 flex-col border-l border-line bg-surface xl:flex 2xl:w-96">
          <div className={cn("flex min-h-0 flex-col", hasDetail ? "max-h-[38%] shrink-0" : "flex-1")}>
            <h2 className="shrink-0 border-b border-line px-4 py-3 text-sm font-semibold text-fg">{listTitle} ({listCount})</h2>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{renderList("aside")}</div>
          </div>
          {!hasDetail && <p className="shrink-0 border-t border-line px-4 py-3 text-sm text-fg-secondary">Select an MPA on the map or in the list to see its components and boundary details.</p>}
          {hasDetail && (
            <div className="flex min-h-0 flex-1 flex-col border-t border-line">
              <h2 className="shrink-0 border-b border-line px-4 py-3 text-sm font-semibold text-fg">{detailTitle ?? "Selection"}</h2>
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{renderDetail({ closeSheet: () => undefined })}</div>
            </div>
          )}
        </aside>
        )}
      </div>

      <Sheet open={detailOpen && hasDetail && !sheetMode} onOpenChange={setDetailOpen}>
        <SheetContent
          side="bottom"
          // opened by a tap on the map there is no control to give focus back to: hand it to the "Details" button, which is always there below 1280px
          onCloseAutoFocus={(event) => {
            if (!openedFromMapRef.current) return;
            openedFromMapRef.current = false;
            if (detailsButtonRef.current?.isConnected) {
              event.preventDefault();
              detailsButtonRef.current.focus();
            }
          }}
          className="max-h-[85dvh] gap-0 overflow-hidden rounded-t-xl border-line bg-surface p-0 pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)] xl:hidden"
        >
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
