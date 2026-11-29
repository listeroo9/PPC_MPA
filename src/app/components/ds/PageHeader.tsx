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
  /** A control before the title (a back button). It belongs INSIDE the band: the band bleeds past the content edges and would cover a sibling beside it. */
  leading?: ReactNode;
}

/** Title (+ breadcrumbs on nested routes, + description and actions). Used by the shell bar and by every migrated page. */
export function PageHeader({ title, breadcrumbs = [], as: Title = "h1", description, actions, size = "bar", titleClassName, titleRef, titleTabIndex, className, leading }: PageHeaderProps) {
  const text = (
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
  const heading = leading ? <div className="flex min-w-0 items-start gap-3">{leading}{text}</div> : text;
  // The in-page heading is a glass band over the marine wallpaper (glass.css [data-glass-depth]): it extends 12-16px beyond the content edges so the
  // text stays aligned with the content below, and its padding is cancelled by a negative margin so the band adds NO height (a page that fit its viewport must still fit). The shell bar (`size="bar"`) is not a band.
  const band = size === "page" ? "-mx-3 -my-2.5 rounded-lg px-3 py-2.5 sm:-mx-4 sm:px-4" : undefined;
  const depth = size === "page" ? { "data-glass-depth": "" } : {};
  if (!actions) return <div {...depth} className={cn("min-w-0", band, className)}>{heading}</div>;
  return (
    <div {...depth} className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-3", band, className)}>
      {heading}
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </div>
  );
}
