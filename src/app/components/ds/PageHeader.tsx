import type { ReactNode, Ref } from "react";

import type { Crumb } from "../../layouts/navigation";
import { cn } from "../ui/utils";
import { Breadcrumbs } from "./Breadcrumbs";

export interface PageHeaderProps {
  title: string;
  breadcrumbs?: Crumb[];
  /** Heading level. The shell bar uses `p` because each page renders its own <h1> through this component. */
  as?: "h1" | "h2" | "p";
  /** Supporting line under the title. */
  description?: ReactNode;
  /** The page's primary (and at most one secondary) action, right-aligned and wrapping on narrow screens. */
  actions?: ReactNode;
  /** `bar` is the compact shell-bar title; `page` is the in-page heading. */
  size?: "bar" | "page";
  /** Extra classes for the title element (e.g. `lg:hidden` when the page repeats its own heading on desktop). */
  titleClassName?: string;
  /** For pages that move focus to their heading after an action (give it tabIndex -1). */
  titleRef?: Ref<HTMLHeadingElement>;
  titleTabIndex?: number;
  className?: string;
}

/** Title (+ breadcrumbs on nested routes, + description and actions). Used by the shell bar and by every migrated page. */
export function PageHeader({ title, breadcrumbs = [], as: Title = "h1", description, actions, size = "bar", titleClassName, titleRef, titleTabIndex, className }: PageHeaderProps) {
  const heading = (
    <div className="min-w-0 space-y-1">
      <Breadcrumbs items={breadcrumbs} />
      {breadcrumbs.length === 0 && (
        <Title
          ref={titleRef as Ref<never>}
          tabIndex={titleTabIndex}
          className={cn("font-semibold leading-tight text-fg", size === "page" ? "break-words text-2xl md:text-[1.625rem]" : "truncate text-lg", titleClassName)}
          title={size === "bar" ? title : undefined}
        >
          {title}
        </Title>
      )}
      {description && <p className={cn("text-fg-secondary", size === "page" ? "max-w-3xl text-[0.9375rem]" : "text-sm")}>{description}</p>}
    </div>
  );
  if (!actions) return <div className={cn("min-w-0", className)}>{heading}</div>;
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-3", className)}>
      {heading}
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </div>
  );
}
