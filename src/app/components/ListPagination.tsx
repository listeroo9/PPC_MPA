import { useEffect, useRef } from "react";

import { Button } from "./ui/button.tsx";

/**
 * Previous / Next for a server-paginated list.
 *
 *  - a labelled `<nav>`; the result range is a polite status region ("Showing 26–50 of 290", plus the page number for assistive tech), so a
 *    page change is announced without moving focus;
 *  - `loading` is the explicit pending presentation: the visible range stays (it describes the rows still on screen) and "Loading page n…"
 *    is added next to it. The controls are NOT disabled while loading, so a user can go back or change their mind; the caller keeps
 *    last-request-wins (see `usePagedList`). `pendingPage` is the page being fetched; Previous/Next step from it, so rapid clicks keep advancing;
 *  - Previous/Next keep their place and size (no layout shift between states); on touch screens each is at least 44px;
 *  - reaching the first/last page disables the pressed button; focus then moves to the navigation itself instead of falling back to <body>;
 *  - nothing here scrolls the page or moves the viewport.
 */
export function ListPagination({
  count,
  page,
  pageSize,
  hasPrevious,
  hasNext,
  onPageChange,
  loading = false,
  pendingPage,
}: {
  count: number;
  /** The page whose rows are on screen. */
  page: number;
  pageSize: number;
  hasPrevious: boolean;
  hasNext: boolean;
  onPageChange: (page: number) => void;
  /** A page is being fetched. */
  loading?: boolean;
  /** The page being fetched (defaults to `page`). */
  pendingPage?: number;
}) {
  const navRef = useRef<HTMLElement>(null);
  const previousRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const pressed = useRef<"previous" | "next" | null>(null);

  // A pressed button that is now disabled (first/last page) must not strand focus on <body>.
  useEffect(() => {
    const which = pressed.current;
    if (!which) return;
    pressed.current = null;
    const button = which === "previous" ? previousRef.current : nextRef.current;
    const active = document.activeElement;
    const lost = !active || active === document.body || active === button;
    if (button?.disabled && lost) navRef.current?.focus({ preventScroll: true });
  });

  if (count === 0) return null;
  const firstItem = (page - 1) * pageSize + 1;
  const lastItem = Math.min(page * pageSize, count);
  const pageCount = Math.max(1, Math.ceil(count / pageSize));
  const base = pendingPage ?? page;

  return (
    <nav
      ref={navRef}
      aria-label="Pagination"
      aria-busy={loading || undefined}
      tabIndex={-1}
      className="mt-4 flex items-center justify-between gap-3 text-sm text-fg-secondary focus:outline-none"
    >
      <p role="status" aria-live="polite" aria-atomic="false" className="min-h-5">
        <span>Showing {firstItem}–{lastItem} of {count}<span className="sr-only">, page {page} of {pageCount}</span></span>
        {loading && <span className="ml-2 text-fg-muted" data-pagination-loading="">Loading page {base}…</span>}
      </p>
      <div className="flex gap-2">
        <Button
          ref={previousRef}
          type="button"
          size="sm"
          variant="secondary"
          className="min-w-20 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          disabled={!hasPrevious}
          onClick={() => { pressed.current = "previous"; onPageChange(Math.max(1, base - 1)); }}
        >
          Previous
        </Button>
        <Button
          ref={nextRef}
          type="button"
          size="sm"
          variant="secondary"
          className="min-w-20 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          disabled={!hasNext}
          onClick={() => { pressed.current = "next"; onPageChange(base + 1); }}
        >
          Next
        </Button>
      </div>
    </nav>
  );
}
