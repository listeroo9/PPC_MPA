import { Link } from "react-router";
import { setNavigationSource, usePendingPath } from "../../lib/pageTransition";

import { Badge } from "../../components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../components/ui/utils";
import { isNavActive, navLabel, type NavBadge, type NavGroup, type ShellRole } from "../navigation";

export type NavCounts = Record<NavBadge, number | string>;

/** A count of 0 (or no count) shows nothing; "!" (load error) and "…" (loading) are shown as-is. */
function hasCount(value: number | string | undefined): value is number | string {
  return value !== undefined && value !== 0;
}

function badgeVariant(value: number | string, kind: NavBadge): "danger" | "warning" | "info" {
  if (value === "!") return "danger";
  return kind === "approvals" ? "warning" : "info";
}

/**
 * The grouped navigation list, shared by the desktop sidebar and the mobile drawer. `collapsed` renders the
 * icon rail (section titles hidden, tooltips for names). `touch` raises targets to 44px for the drawer.
 */
export function SidebarNav({
  groups,
  role,
  pathname,
  counts,
  collapsed = false,
  touch = false,
  onNavigate,
}: {
  groups: NavGroup[];
  role: ShellRole | undefined;
  pathname: string;
  counts: NavCounts;
  collapsed?: boolean;
  touch?: boolean;
  onNavigate?: () => void;
}) {
  const pendingPath = usePendingPath();
  return (
    <nav aria-label={touch ? "Main navigation (menu)" : "Main navigation"} className="flex flex-col gap-5">
      {groups.map((group, index) => (
        <div key={group.id} role="group" aria-labelledby={`nav-group-${group.id}${touch ? "-menu" : ""}`} className="flex flex-col gap-1">
          {collapsed ? (
            <>
              <span id={`nav-group-${group.id}`} className="sr-only">{group.title}</span>
              {index > 0 && <div aria-hidden="true" className="mx-2 mb-1 border-t border-line" />}
            </>
          ) : (
            <p id={`nav-group-${group.id}${touch ? "-menu" : ""}`} className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-fg-muted">{group.title}</p>
          )}
          <ul className="flex flex-col gap-0.5">
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = isNavActive(pathname, item.path);
              // The page the user just chose looks selected at once (before the old page has finished closing); aria-current still follows the real route.
              const visuallyActive = isNavActive(pendingPath ?? pathname, item.path);
              const label = navLabel(item, role);
              const count = item.badge ? counts[item.badge] : undefined;
              const showCount = hasCount(count);
              const accessibleName = showCount ? `${label}, ${count === "!" ? "could not load count" : count === "…" ? "loading count" : `${count}`}` : label;
              const link = (
                <Link
                  to={item.path}
                  onClick={() => { setNavigationSource("sidebar"); onNavigate?.(); }}
                  aria-current={active ? "page" : undefined}
                  aria-label={collapsed ? accessibleName : undefined}
                  className={cn(
                    "relative flex items-center gap-3 rounded-md px-3 text-sm font-medium transition-colors",
                    touch ? "min-h-11" : "min-h-10",
                    collapsed && "justify-center px-0",
                    visuallyActive ? "bg-selected text-fg" : "text-fg-secondary hover:bg-hover hover:text-fg",
                    visuallyActive && "before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-brand",
                  )}
                >
                  <Icon className={cn("size-[18px] shrink-0", visuallyActive ? "text-link" : "text-fg-muted")} aria-hidden="true" />
                  {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
                  {showCount && !collapsed && (
                    <Badge variant={badgeVariant(count, item.badge!)} className="ml-auto min-w-5 px-1.5">{count}</Badge>
                  )}
                  {showCount && collapsed && (
                    <span aria-hidden="true" className={cn("absolute right-2 top-2 size-2 rounded-full", count === "!" ? "bg-danger" : item.badge === "approvals" ? "bg-warning" : "bg-info")} />
                  )}
                </Link>
              );
              return (
                <li key={item.path}>
                  {collapsed ? (
                    <Tooltip>
                      <TooltipTrigger asChild>{link}</TooltipTrigger>
                      <TooltipContent side="right">{showCount && count !== "!" && count !== "…" ? `${label} (${count})` : label}</TooltipContent>
                    </Tooltip>
                  ) : link}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
