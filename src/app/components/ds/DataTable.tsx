import { ArrowUp, ChevronsUpDown } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../ui/utils";
import { Skeleton } from "../ui/skeleton";
import { PagedRegion, type PagedDirection } from "./PagedRegion";

/**
 * Thin dark-token layer over a plain <table>: scrolls horizontally inside its own region (never the page), keeps real
 * table semantics, compact rows on desktop and comfortable rows on touch, tabular numerals, optional sticky header.
 */
export function DataTable({ label, tableLabel, stickyHeader = false, maxHeightClass, className, paged, fit = false, children }: {
  /** Accessible name of the scroll region (also announces that it scrolls). */
  label: string;
  /** Accessible name of the <table> itself, when screens need it to differ from the region's. */
  tableLabel?: string;
  stickyHeader?: boolean;
  /** e.g. `max-h-[70dvh]` so a long table scrolls inside itself and the sticky header has something to stick to. */
  maxHeightClass?: string;
  className?: string;
  /**
   * Server-paginated tables: the table (header and rows) slides inside the stationary frame when `pageKey` changes (Next leaves left, Previous
   * right; see PagedRegion). Pass `usePagedView(list)`. Omit for tables that do not paginate.
   */
  paged?: { pageKey: string | number; direction: PagedDirection };
  /**
   * Fit the available width instead of scrolling: `table-layout: fixed`, so cell content wraps or truncates and never widens the table. Give the
   * table a `<colgroup>` (fixed widths for the compact columns; the free columns share the rest). Use it where the row can grow taller.
   */
  fit?: boolean;
  children: ReactNode;
}) {
  const table = <table aria-label={tableLabel} data-fit={fit || undefined} className={cn("w-full border-collapse text-sm", fit ? "table-fixed [&_th]:whitespace-normal" : "min-w-max")}>{children}</table>;
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      data-sticky-header={stickyHeader || undefined}
      className={cn("relative overflow-auto rounded-lg border border-line bg-surface shadow-[var(--shadow-surface)]", stickyHeader && (maxHeightClass ?? "max-h-[70dvh]"), className)}
    >
      {paged ? <PagedRegion pageKey={paged.pageKey} direction={paged.direction} className={fit ? "w-full" : "w-max min-w-full"}>{table}</PagedRegion> : table}
    </div>
  );
}

export function THead({ className, ...props }: ComponentProps<"thead">) {
  return <thead className={cn("bg-surface-raised text-fg-muted [[data-sticky-header]_&]:sticky [[data-sticky-header]_&]:top-0 [[data-sticky-header]_&]:z-10", className)} {...props} />;
}

export function TBody({ className, ...props }: ComponentProps<"tbody">) {
  return <tbody className={cn("divide-y divide-line", className)} {...props} />;
}

export function Tr({ selected, className, ...props }: ComponentProps<"tr"> & { selected?: boolean }) {
  // A row that opens something on click shows the pointer; a plain data row keeps the default arrow.
  return <tr aria-selected={selected || undefined} className={cn("transition-colors hover:bg-hover", props.onClick && "cursor-pointer", selected && "bg-selected", className)} {...props} />;
}

export function Th({ numeric, className, scope = "col", ...props }: ComponentProps<"th"> & { numeric?: boolean }) {
  return (
    <th
      scope={scope}
      className={cn("whitespace-nowrap border-b border-line px-3 py-2 text-xs font-semibold uppercase tracking-wide pointer-coarse:py-3", numeric ? "text-right" : "text-left", className)}
      {...props}
    />
  );
}

export function Td({ numeric, muted, className, ...props }: ComponentProps<"td"> & { numeric?: boolean; muted?: boolean }) {
  return (
    <td
      className={cn("px-3 py-2 align-middle text-fg pointer-coarse:py-3.5", numeric && "text-right tabular-nums", muted && "text-fg-secondary", className)}
      {...props}
    />
  );
}

export type SortDirection = "asc" | "desc";
export interface SortState<K extends string = string> { key: K; direction: SortDirection }

/** A column header that sorts. The <th> carries `aria-sort`; the control inside is a real button. */
export function SortableHead<K extends string>({ label, sortKey, sort, onSort, numeric, className }: {
  label: string;
  sortKey: K;
  sort: SortState<K> | null;
  onSort: (next: SortState<K>) => void;
  numeric?: boolean;
  className?: string;
}) {
  const active = sort?.key === sortKey;
  const direction = active ? sort!.direction : null;
  const Icon = direction ? ArrowUp : ChevronsUpDown;
  return (
    <Th numeric={numeric} aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : "none"} className={cn("p-0", className)}>
      <button
        type="button"
        onClick={() => onSort({ key: sortKey, direction: direction === "asc" ? "desc" : "asc" })}
        className={cn("flex w-full items-center gap-1.5 px-3 py-2 text-xs font-semibold uppercase tracking-wide transition-controls hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand pointer-coarse:py-3", numeric ? "justify-end" : "justify-start", active && "text-fg")}
      >
        {label}
        <Icon className={cn("size-3.5 shrink-0 transition-[transform,color] duration-(--motion-fast) ease-(--motion-ease-standard)", direction === "desc" && "rotate-180", active ? "text-link" : "text-fg-muted")} aria-hidden="true" />
      </button>
    </Th>
  );
}

/** Loading placeholder rows with the same column count, so the layout does not jump. */
export function TableSkeletonRows({ rows = 5, columns }: { rows?: number; columns: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, row) => (
        <tr key={row} aria-hidden="true">
          {Array.from({ length: columns }, (_, column) => (
            <td key={column} className="px-3 py-3"><Skeleton className="h-4 w-full max-w-40" /></td>
          ))}
        </tr>
      ))}
    </>
  );
}

/** A single full-width row for empty / error / loading messages inside a table body. */
export function TableMessageRow({ columns, children }: { columns: number; children: ReactNode }) {
  return <tr><td colSpan={columns} className="p-0">{children}</td></tr>;
}
