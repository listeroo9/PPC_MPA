import type { ReactNode } from "react";

import { cn } from "../ui/utils";

/** Colour only for meaning: the number keeps one semantic tone, the label always says what it is. */
export type StatTone = "default" | "info" | "success" | "warning" | "danger";

const TONE: Record<StatTone, string> = {
  default: "text-fg",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};

export interface StatProps {
  label: string;
  value: ReactNode;
  /** One concise supporting line. */
  description?: ReactNode;
  tone?: StatTone;
  /** Makes the whole block a button (its visible text is its accessible name). */
  onClick?: () => void;
  /** `lg` for headline KPIs, `md` for secondary metric rows. */
  size?: "lg" | "md";
  /**
   * Metric grids: the block fills its grid row and the value sits at the bottom of it, so values in one row share a baseline even when a
   * neighbouring label wraps to two lines (the label is never truncated to achieve that).
   */
  aligned?: boolean;
  className?: string;
}

/** A flat label / value / supporting-line block. Separated from its neighbours by dividers, not framed as a card. */
export function Stat({ label, value, description, tone = "default", onClick, size = "lg", aligned = false, className }: StatProps) {
  const body = (
    <>
      <span className={cn("block text-sm font-medium text-fg-secondary", aligned && "pb-1")}>{label}</span>
      <span className={cn("block font-semibold tabular-nums leading-none", aligned ? "mt-auto" : "mt-1", size === "lg" ? "text-3xl" : "text-2xl", TONE[tone])}>{value}</span>
      {description && <span className="mt-2 block text-sm leading-snug text-fg-muted">{description}</span>}
    </>
  );
  if (!onClick) return <div className={cn("min-w-0 px-4 py-3 sm:px-5", aligned && "flex h-full flex-col", className)}>{body}</div>;
  return (
    <div className={cn("min-w-0", className)}>
      <button
        type="button"
        onClick={onClick}
        className="block h-full w-full px-4 py-3 text-left transition-colors hover:bg-hover focus-visible:bg-hover sm:px-5"
      >
        {body}
      </button>
    </div>
  );
}

/** A labelled group of stats with thin dividers; wraps to 2 then 1 column. A depth glass surface over the marine wallpaper (glass.css [data-glass-depth]; solid under reduced transparency). */
export function StatStrip({ label, children, className, embedded = false }: {
  label: string;
  children: ReactNode;
  className?: string;
  /** Inside a surface that already has the glass, border and radius (PageHeader `summary`): only the grid and its dividers. */
  embedded?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      {...(embedded ? {} : { "data-glass-depth": "" })}
      className={cn(
        "grid grid-cols-1 divide-y divide-line overflow-hidden sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4 xl:divide-x",
        // Embedded: the clip follows the host's bottom corners (its 8px radius less its 1px border), and focus outlines are drawn inside the blocks so it never cuts them.
        embedded ? "rounded-b-[calc(var(--radius)-1px)] [&_button]:-outline-offset-2" : "rounded-lg border border-line shadow-[var(--shadow-surface)]",
        // 2-column layout: a divider between rows and between columns.
        "[&>*]:border-line sm:[&>*:nth-child(n+3)]:border-t xl:[&>*:nth-child(n+3)]:border-t-0 sm:[&>*:nth-child(even)]:border-l xl:[&>*:nth-child(even)]:border-l-0",
        className,
      )}
    >
      {children}
    </div>
  );
}
