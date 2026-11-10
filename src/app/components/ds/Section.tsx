import type { ReactNode } from "react";

import { cn } from "../ui/utils";

export interface SectionProps {
  id?: string;
  title: string;
  description?: ReactNode;
  /** Right-aligned primary link/button for the section (one, not a toolbar). */
  action?: ReactNode;
  /** `framed` draws a thin border + surface (for dense tables/lists); `plain` is a heading over a divider. */
  variant?: "plain" | "framed";
  as?: "h2" | "h3";
  className?: string;
  children: ReactNode;
}

/** A titled region of a screen. Replaces card-per-block layouts with flat sections and thin dividers. */
export function Section({ id, title, description, action, variant = "plain", as: Heading = "h2", className, children }: SectionProps) {
  const headingId = id ? `${id}-heading` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className={cn(variant === "framed" && "overflow-hidden rounded-lg border border-line bg-surface", className)}>
      <div className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-2", variant === "framed" ? "border-b border-line px-4 py-3 sm:px-5" : "pb-3")}>
        <div className="min-w-0 space-y-0.5">
          <Heading id={headingId} className="text-base font-semibold leading-snug text-fg">{title}</Heading>
          {description && <p className="text-sm text-fg-muted">{description}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className={cn(variant === "framed" && "px-4 py-3 sm:px-5")}>{children}</div>
    </section>
  );
}
