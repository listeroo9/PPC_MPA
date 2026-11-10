import type { ReactNode } from "react";

import type { Crumb } from "../../layouts/navigation";
import { cn } from "../ui/utils";
import { Breadcrumbs } from "./Breadcrumbs";

export interface PageHeaderProps {
  title: string;
  breadcrumbs?: Crumb[];
  /** Heading level. The shell bar uses `p` because each page already renders its own <h1>. */
  as?: "h1" | "h2" | "p";
  /** Supporting line under the title. */
  description?: ReactNode;
  /** Extra classes for the title element (e.g. `lg:hidden` when the page repeats its own heading on desktop). */
  titleClassName?: string;
  className?: string;
}

/** Title (+ breadcrumbs on nested routes). Used by the shell bar today and by pages as they are migrated. */
export function PageHeader({ title, breadcrumbs = [], as: Title = "h1", description, titleClassName, className }: PageHeaderProps) {
  return (
    <div className={cn("min-w-0 space-y-0.5", className)}>
      <Breadcrumbs items={breadcrumbs} />
      {breadcrumbs.length === 0 && (
        <Title className={cn("truncate text-lg font-semibold leading-tight text-fg", titleClassName)} title={title}>{title}</Title>
      )}
      {description && <p className="text-sm text-fg-secondary">{description}</p>}
    </div>
  );
}
