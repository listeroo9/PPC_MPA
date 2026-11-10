import type { ReactNode } from "react";

import { cn } from "../ui/utils";

export interface FormSectionProps {
  /** Heading id (used for `aria-labelledby`). */
  id: string;
  title: string;
  description?: ReactNode;
  /** Optional step number shown before the title. */
  step?: number;
  /** Heading element; pick the level that fits the page outline. */
  as?: "h2" | "h3";
  className?: string;
  children: ReactNode;
}

/** A titled group of fields, with an optional step number. */
export function FormSection({ id, title, description, step, as: Heading = "h2", className, children }: FormSectionProps) {
  return (
    <section aria-labelledby={id} className={cn("space-y-4", className)}>
      <div className="flex items-start gap-3">
        {step !== undefined && (
          <span aria-hidden="true" className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface-raised text-sm font-semibold text-fg">{step}</span>
        )}
        <div className="min-w-0 space-y-1">
          <Heading id={id} className="text-lg font-semibold leading-snug text-fg">{title}</Heading>
          {description && <p className="text-sm text-fg-secondary">{description}</p>}
        </div>
      </div>
      <div className={step !== undefined ? "sm:pl-10" : undefined}>{children}</div>
    </section>
  );
}
