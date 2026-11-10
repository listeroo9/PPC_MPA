import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../ui/utils";

/** Says what the empty state means and, only when the user can act, what to do next. */
export function EmptyState({ icon: Icon, title, description, action, className }: {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  /** Provide only when the current user can actually perform it. */
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center gap-2 px-4 py-10 text-center", className)}>
      {Icon && <Icon className="size-8 text-fg-muted" aria-hidden="true" />}
      <p className="text-base font-medium text-fg">{title}</p>
      {description && <p className="max-w-md text-sm text-fg-muted">{description}</p>}
      {action && <div className="pt-2">{action}</div>}
    </div>
  );
}
