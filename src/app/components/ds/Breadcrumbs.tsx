import { ChevronRight } from "lucide-react";
import { Link } from "react-router";

import type { Crumb } from "../../layouts/navigation";

/** Orientation for nested routes only. Ancestors are real links; the last crumb is the current page. */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
  if (items.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex min-w-0 flex-wrap items-center gap-x-1 text-sm text-fg-muted">
        {items.map((crumb, index) => {
          const last = index === items.length - 1;
          return (
            <li key={`${crumb.label}-${index}`} className="flex min-w-0 items-center gap-1">
              {crumb.to && !last ? (
                <Link to={crumb.to} className="inline-flex min-h-6 items-center truncate rounded-sm text-fg-secondary underline-offset-2 hover:text-fg hover:underline pointer-coarse:min-h-11">
                  {crumb.label}
                </Link>
              ) : (
                <span aria-current={last ? "page" : undefined} className="truncate text-fg">{crumb.label}</span>
              )}
              {!last && <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
