import { ArrowLeft, ChevronDown, ChevronUp, Expand, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Button } from "../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { cn } from "../ui/utils";

/**
 * Phase 2F-I-D: presentation state of the phone bottom sheet. It is UI state only; WHICH MPA is selected, the search text and every camera
 * request stay in the public map controller. The page decides which actions move the sheet:
 *
 *   moves the sheet       search focus / typing -> list, at least half; choosing an MPA (list OR map) -> summary, half;
 *                         the visitor's own buttons (strip, collapse, Full details, Back to list, close)
 *   only updates content  a second selection while open, component taps, colour mode, basemap, incidents, Fit all, panning, zooming
 *   folds for the Legend  opening the Legend when the map has no room for its entries collapses the sheet; closing it reopens it
 *                         (MOBILE-01 D; the page decides, see PublicMapViewer)
 *   never clears the selection  collapsing, half <-> full, Back to list (the selected boundary stays highlighted); only "Exit selection"
 *                         and the details panel's own dismiss button clear it
 */
export type PhoneSheetPosition = "collapsed" | "half" | "full";
export type PhoneSheetView = "list" | "summary";

export function usePhoneSheet() {
  const [state, setState] = useState<{ position: PhoneSheetPosition; view: PhoneSheetView }>({ position: "collapsed", view: "list" });
  const showList = useCallback(() => setState((s) => ({ position: s.position === "collapsed" ? "half" : s.position, view: "list" })), []);
  const showSummary = useCallback(() => setState({ position: "half", view: "summary" }), []);
  const backToList = useCallback(() => setState({ position: "half", view: "list" }), []);
  const setPosition = useCallback((position: PhoneSheetPosition) => setState((s) => ({ ...s, position })), []);
  return { ...state, showList, showSummary, backToList, setPosition };
}

export function PublicPhoneSheet({ position, view, onPosition, onBackToList, onClearSelection, listTitle, listCount, selectedName, list, summary, summaryLead, summaryKey, details, detailsTitle }: {
  position: PhoneSheetPosition;
  view: PhoneSheetView;
  onPosition: (position: PhoneSheetPosition) => void;
  onBackToList: () => void;
  onClearSelection: () => void;
  listTitle: string;
  listCount: number;
  /** The selected MPA's name, or undefined when nothing is selected. */
  selectedName?: string;
  list: ReactNode;
  /** Concise summary of the selection (shown in the half state). */
  summary: ReactNode;
  /** MOBILE-01 (D): on a short screen, the selected component's own figures, drawn first (above the action buttons). */
  summaryLead?: ReactNode;
  /** Identity of the selected MPA: a different MPA starts its summary at the top (a component change within the same MPA never scrolls it). */
  summaryKey?: string;
  /** The full existing details (`PublicMpaDetails` panel), shown only in the full state. Undefined when nothing is selected. */
  details?: ReactNode;
  detailsTitle: string;
}) {
  const headingId = useId();
  const bodyId = useId();
  const regionRef = useRef<HTMLElement>(null);
  const fullButtonRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const summaryActive = view === "summary" && Boolean(selectedName);
  const open = position !== "collapsed";
  // the collapsed strip always names the selection; an open sheet names what it shows (the summary or the list)
  const title = summaryActive || (!open && selectedName) ? (selectedName as string) : `${listTitle} (${listCount})`;

  // MOBILE-01: a different MPA (or returning from the list to a summary) starts at the top, so its name and actions are never scrolled away.
  useEffect(() => {
    if (summaryActive && bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [summaryKey, summaryActive]);
  // Folding the sheet (the visitor, or the page while the Legend is open) and opening it again on the same summary returns to where it was.
  const lastScrollRef = useRef<{ key?: string; top: number }>({ top: 0 });
  useEffect(() => {
    if (open && summaryActive && bodyRef.current && lastScrollRef.current.key === summaryKey) bodyRef.current.scrollTop = lastScrollRef.current.top;
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // A selection that is cleared while the full details are open (the panel's dismiss button) returns to the list.
  useEffect(() => {
    if (position === "full" && !details) onPosition("half");
  }, [position, details, onPosition]);

  // Escape in the non-modal half state collapses it (the full state is a dialog and owns Escape itself).
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape" && position === "half" && !event.defaultPrevented) {
      event.stopPropagation();
      onPosition("collapsed");
    }
  };

  return (
    <>
      <section
        ref={regionRef}
        aria-labelledby={headingId}
        data-phone-sheet=""
        data-position={position === "full" ? "half" : position}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        // Half: 38% of the viewport height (7rem to 20rem). A short landscape phone gets a smaller sheet (30%, 5.5rem to 9rem) so the map keeps its height.
        // MOBILE-01: never so tall that it covers the map's top control row (0.75rem + 2.75rem + 1.25rem), nor that the map credit (measured by the
        // workspace as --spatial-attr-h, drawn just above the sheet) reaches that row: the strip keeps 3.75rem + the credit. Binds only on a very short map.
        className={cn("pointer-events-auto flex flex-col rounded-t-xl border-t border-line bg-surface shadow-[var(--shadow-2)] outline-none", open && "h-[max(5.5rem,min(clamp(7rem,38dvh,20rem),calc(var(--spatial-map-h,100dvh)-max(4.75rem,3.75rem+var(--spatial-attr-h,0px)))))] [@media(max-height:500px)]:h-[max(5.5rem,min(clamp(5.5rem,30dvh,9rem),calc(var(--spatial-map-h,100dvh)-max(4.75rem,3.75rem+var(--spatial-attr-h,0px)))))]")}
      >
        <h2 id={headingId} className="sr-only">{summaryActive ? `Selected MPA: ${selectedName}` : `${listTitle}, ${listCount} shown`}</h2>
        <div className="flex shrink-0 items-center gap-1 px-2 pt-1.5">
          {/* Selected-MPA summary: Back sits in the title row (an arrow and one short word), so the action row below needs only two buttons */}
          {open && summaryActive && (
            <Button type="button" variant="ghost" size="sm" aria-label="Back to list" className="min-h-11 shrink-0 gap-1 px-2" onClick={onBackToList}>
              <ArrowLeft aria-hidden="true" /><span aria-hidden="true">Back</span>
            </Button>
          )}
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            aria-label={open ? `Collapse ${title}` : `Show ${title}`}
            onClick={() => onPosition(open ? "collapsed" : "half")}
            className="flex min-h-11 min-w-0 flex-1 flex-col items-stretch justify-center gap-0.5 rounded-md px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <span aria-hidden="true" className="mx-auto h-1 w-9 rounded-full bg-line-strong" />
            <span aria-hidden="true" className="flex min-w-0 items-center justify-between gap-2 text-sm font-medium text-fg">
              <span className="min-w-0 truncate">{title}</span>
              {open ? <ChevronDown className="size-4 shrink-0" /> : <ChevronUp className="size-4 shrink-0" />}
            </span>
          </button>
        </div>
        {open && (
          <>
            <div id={bodyId} ref={bodyRef} onScroll={(event) => { if (summaryActive) lastScrollRef.current = { key: summaryKey, top: event.currentTarget.scrollTop }; }} className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-line pb-[var(--safe-bottom)]">
              {summaryActive && summaryLead}
              {summaryActive && (
                /* Two equal columns, one row: Full details on the left, a boxed Exit selection on the right. The buttons may wrap their label onto a second
                   line (large text sizes) instead of clipping or pushing a button onto its own row. The row scrolls with the summary, so a short
                   landscape sheet is never filled by buttons alone. */
                <div data-phone-actions="" className="grid grid-cols-2 gap-2 px-3 pt-2">
                  {details && (
                    <Button ref={fullButtonRef} type="button" variant="secondary" size="sm" className="h-auto min-h-11 w-full whitespace-normal px-2 py-2 text-center leading-tight" onClick={() => onPosition("full")}>
                      <Expand aria-hidden="true" />Full details
                    </Button>
                  )}
                  {/* it deselects the MPA and its component (Back keeps them); the camera stays where it is */}
                  <Button type="button" variant="secondary" size="sm" className={cn("h-auto min-h-11 w-full whitespace-normal px-2 py-2 text-center leading-tight", !details && "col-start-2")} onClick={onClearSelection}>
                    <X aria-hidden="true" />Exit selection
                  </Button>
                </div>
              )}
              {summaryActive ? summary : list}
            </div>
          </>
        )}
        {!open && <div className="shrink-0 pb-[var(--safe-bottom)]" />}
      </section>

      {/* Full: the one modal state. Radix owns the focus trap, background hiding, Escape and focus restore, exactly as for every other dialog. */}
      <Sheet open={position === "full" && Boolean(details)} onOpenChange={(next) => { if (!next) onPosition("half"); }}>
        <SheetContent
          side="bottom"
          onCloseAutoFocus={(event) => {
            // the opener ("Full details") disappears if the selection was cleared inside the dialog: land on the sheet instead of the page top
            if (fullButtonRef.current?.isConnected) return;
            event.preventDefault();
            regionRef.current?.focus();
          }}
          className="max-h-[92dvh] gap-0 overflow-hidden rounded-t-xl border-line bg-surface p-0 pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)]"
        >
          <SheetHeader className="border-b border-line px-4 pr-14 text-left">
            <SheetTitle>{detailsTitle}</SheetTitle>
            <SheetDescription className="sr-only">Selected MPA details, spatial components and boundary history. Close to return to the map.</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{details}</div>
        </SheetContent>
      </Sheet>
    </>
  );
}
