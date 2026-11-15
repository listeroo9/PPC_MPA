import { MoreHorizontal, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

export interface RowAction {
  label: string;
  onSelect: () => void;
  icon?: LucideIcon;
  disabled?: boolean;
  /** Destructive items are separated from the rest and styled as danger. They must keep their existing confirmation. */
  destructive?: boolean;
}

/**
 * One visible primary action plus an overflow menu for the rest. `subject` names the row for assistive tech
 * ("More actions for Ordinance 325"). Nothing here changes who may do what: callers pass only permitted actions.
 */
export function RowActions({ subject, primary, items = [], className }: {
  subject: string;
  primary?: ReactNode;
  items?: RowAction[];
  className?: string;
}) {
  const regular = items.filter((item) => !item.destructive);
  const destructive = items.filter((item) => item.destructive);
  return (
    <div className={className ?? "flex items-center justify-end gap-2"}>
      {primary}
      {items.length > 0 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="secondary" size="icon" aria-label={`More actions for ${subject}`}>
              <MoreHorizontal aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            {regular.map((item) => (
              <DropdownMenuItem key={item.label} disabled={item.disabled} onSelect={item.onSelect} className="min-h-9 pointer-coarse:min-h-11">
                {item.icon && <item.icon aria-hidden="true" />}
                {item.label}
              </DropdownMenuItem>
            ))}
            {regular.length > 0 && destructive.length > 0 && <DropdownMenuSeparator />}
            {destructive.map((item) => (
              <DropdownMenuItem key={item.label} variant="destructive" disabled={item.disabled} onSelect={item.onSelect} className="min-h-9 pointer-coarse:min-h-11">
                {item.icon && <item.icon aria-hidden="true" />}
                {item.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
