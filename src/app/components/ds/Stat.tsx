import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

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

/** The icon square's tint: the statistic's own tone, `brand` for the accent, `default` for a neutral square. */
export type StatIconTone = StatTone | "brand";
const ICON_TONE: Record<StatIconTone, string> = {
  default: "bg-surface-raised text-fg-secondary",
  brand: "bg-selected text-link",
  info: "bg-info-bg text-info",
  success: "bg-success-bg text-success",
  warning: "bg-warning-bg text-warning",
  danger: "bg-danger-bg text-danger",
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
  /** A meaningful icon in a small tinted square beside the label. Decorative (the label says what it is) and never a control of its own. */
  icon?: LucideIcon;
  /** The square's tint. Defaults to the statistic's `tone`. */
  iconTone?: StatIconTone;
  className?: string;
}

/** A flat label / value / supporting-line block. Separated from its neighbours by dividers, not framed as a card. */
export function Stat({ label, value, description, tone = "default", onClick, size = "lg", aligned = false, icon: Icon, iconTone, className }: StatProps) {
  const labelText = <span className={cn("block text-sm font-medium text-fg-secondary", aligned && "pb-1")}>{label}</span>;
  const body = (
    <>
      {Icon ? (
        // The row is at least as tall as the square, so one-line labels put every value in a strip on the same line.
        <span className="flex min-h-9 items-start justify-between gap-2">
          <span className="min-w-0 pt-0.5">{labelText}</span>
          <span aria-hidden="true" className={cn("shrink-0 rounded-md p-2", ICON_TONE[iconTone ?? tone])}><Icon className="size-5" aria-hidden="true" /></span>
        </span>
      ) : labelText}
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
        // The figures in one row share their label, value and description rows (subgrid), so a label that wraps beside its icon never pushes
        // its value out of line with its neighbours. A clickable figure passes the rows through its wrapper to its button.
        // Only where subgrid exists: elsewhere each figure keeps its plain stacked layout (values may then sit a few pixels apart).
        "supports-[grid-template-rows:subgrid]:[&>*]:row-span-3 supports-[grid-template-rows:subgrid]:[&>*]:grid supports-[grid-template-rows:subgrid]:[&>*]:grid-rows-subgrid supports-[grid-template-rows:subgrid]:[&>*>button]:row-span-3 supports-[grid-template-rows:subgrid]:[&>*>button]:grid supports-[grid-template-rows:subgrid]:[&>*>button]:grid-rows-subgrid",
        className,
      )}
    >
      {children}
    </div>
  );
}
