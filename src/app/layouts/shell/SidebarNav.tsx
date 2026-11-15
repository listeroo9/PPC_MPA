import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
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
  const navRef = useRef<HTMLElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);
  const selectedPath = pendingPath ?? pathname;

  /** Put the one selection surface over the selected link, from the link's real geometry (groups and headings make the spacing uneven). */
  const place = useCallback((animate: boolean) => {
    const nav = navRef.current;
    const indicator = indicatorRef.current;
    if (!nav || !indicator) return;
    const target = nav.querySelector<HTMLElement>('[data-nav-selected="true"]');
    if (!target) { indicator.style.opacity = "0"; placed.current = false; return; }
    const navBox = nav.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    // first placement, collapse/expand and resize jump (no travel from a stale or initial position); only a route change slides
    indicator.style.transition = animate && placed.current && !reduced ? "" : "none";
    indicator.style.width = `${box.width}px`;
    indicator.style.height = `${box.height}px`;
    indicator.style.transform = `translate(${box.left - navBox.left}px, ${box.top - navBox.top}px)`;
    indicator.style.opacity = "1";
    placed.current = true;
  }, []);

  useLayoutEffect(() => { place(true); }, [place, selectedPath, groups, role]);
  useLayoutEffect(() => { place(false); }, [place, collapsed, touch]);
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => place(false)) : null;
    observer?.observe(nav);
    void document.fonts?.ready.then(() => place(false));
    return () => observer?.disconnect();
  }, [place]);

  return (
    <nav ref={navRef} aria-label={touch ? "Main navigation (menu)" : "Main navigation"} className="relative flex flex-col gap-5">
      <span ref={indicatorRef} aria-hidden="true" data-nav-indicator="" data-collapsed={collapsed || undefined} className="nav-indicator" />
      {groups.map((group, index) => (
        <div key={group.id} role="group" aria-labelledby={`nav-group-${group.id}${touch ? "-menu" : ""}`} className="flex flex-col gap-1">
          {collapsed ? (
            <>
              <span id={`nav-group-${group.id}`} className="sr-only">{group.title}</span>
              {index > 0 && <div aria-hidden="true" data-shell-divider="" className="mx-2 border-t" />}
            </>
          ) : (
            <p id={`nav-group-${group.id}${touch ? "-menu" : ""}`} data-shell-label="" className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-fg-muted">{group.title}</p>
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
                  data-nav-selected={visuallyActive || undefined}
                  aria-label={collapsed ? accessibleName : undefined}
                  className={cn(
                    "relative z-10 flex items-center gap-3 rounded-[11px] px-3 text-sm font-medium transition-colors",
                    touch ? "min-h-11" : "min-h-10",
                    collapsed && "mx-auto size-11 justify-center px-0",
                    visuallyActive ? "text-fg" : "text-fg-secondary hover:bg-[var(--nav-hover)] hover:text-fg",
                  )}
                >
                  <Icon className={cn("size-[18px] shrink-0", visuallyActive ? "text-link" : "text-fg-secondary")} aria-hidden="true" />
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
