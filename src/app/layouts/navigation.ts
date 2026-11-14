import {
  AlertCircle,
  BarChart3,
  Bell,
  CheckCircle,
  FileText,
  History,
  Inbox,
  KeyRound,
  LayoutDashboard,
  Map,
  ScrollText,
  Settings,
  Shield,
  Sprout,
  Users,
  User as UserIcon,
  type LucideIcon,
} from "lucide-react";

/**
 * Single source of truth for the authenticated shell: navigation groups, per-role visibility, page titles and
 * breadcrumbs. Role arrays are the same ones the sidebar has always used; this file only regroups them.
 * Route guards live in routes.tsx and are NOT changed here (this list controls what is shown, not what is allowed).
 */

export type ShellRole = "admin" | "staff";
export type NavBadge = "approvals" | "notifications";

export interface NavItem {
  path: string;
  label: string;
  /** Overrides `label` for Staff (the Dashboard is "Staff Overview" for them). */
  staffLabel?: string;
  icon: LucideIcon;
  roles: ShellRole[];
  badge?: NavBadge;
}

export interface NavGroup {
  id: string;
  title: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    id: "overview",
    title: "Overview",
    items: [
      { path: "/dashboard", label: "Management Overview", staffLabel: "Staff Overview", icon: LayoutDashboard, roles: ["admin", "staff"] },
      { path: "/dashboard/notifications", label: "Notifications", icon: Bell, roles: ["admin", "staff"], badge: "notifications" },
    ],
  },
  {
    id: "field-spatial",
    title: "Field & Spatial",
    items: [
      { path: "/dashboard/map", label: "View Map", icon: Map, roles: ["admin", "staff"] },
      { path: "/dashboard/field-incident-log", label: "Field Incident Log", icon: Shield, roles: ["staff"] },
      { path: "/dashboard/field-incidents", label: "Field Incident Management", icon: AlertCircle, roles: ["admin", "staff"] },
    ],
  },
  {
    id: "records-assessment",
    title: "Records & Assessment",
    items: [
      { path: "/dashboard/ordinances", label: "Ordinances", icon: ScrollText, roles: ["staff", "admin"] },
      { path: "/dashboard/ecosystem", label: "Ecosystem Inventory", icon: Sprout, roles: ["admin", "staff"] },
      { path: "/dashboard/effectiveness", label: "Management Effectiveness", icon: BarChart3, roles: ["admin", "staff"] },
    ],
  },
  {
    id: "review-reports",
    title: "Review & Reports",
    items: [
      { path: "/dashboard/admin-approvals", label: "Admin Approvals", icon: CheckCircle, roles: ["admin"], badge: "approvals" },
      { path: "/dashboard/reports", label: "Analytics & Reports", icon: FileText, roles: ["admin"] },
    ],
  },
  {
    id: "administration",
    title: "Administration",
    items: [
      { path: "/dashboard/user-management", label: "User Management", icon: Users, roles: ["admin"] },
      { path: "/dashboard/system-settings", label: "System Settings", icon: Settings, roles: ["admin"] },
      { path: "/dashboard/audit-logs", label: "Audit Logs", icon: History, roles: ["admin"] },
    ],
  },
  {
    id: "research-access",
    title: "Research Access",
    items: [
      { path: "/dashboard/research-data-requests", label: "Research Data Requests", icon: Inbox, roles: ["admin"] },
      { path: "/dashboard/research-api-access", label: "Research API Access", icon: KeyRound, roles: ["admin"] },
    ],
  },
];

export function navLabel(item: NavItem, role: ShellRole | undefined): string {
  return role === "staff" && item.staffLabel ? item.staffLabel : item.label;
}

/** Groups and items the given role may see (empty groups are dropped). `undefined` role sees nothing. */
export function visibleNavGroups(role: ShellRole | undefined): NavGroup[] {
  if (!role) return [];
  return NAV_GROUPS
    .map((group) => ({ ...group, items: group.items.filter((item) => item.roles.includes(role)) }))
    .filter((group) => group.items.length > 0);
}

/** The Dashboard matches exactly; every other item also matches its nested routes. */
export function isNavActive(pathname: string, path: string): boolean {
  if (path === "/dashboard") return pathname === "/dashboard";
  return pathname === path || pathname.startsWith(`${path}/`);
}

export interface Crumb {
  label: string;
  /** Present for ancestors (real routes); absent for the current page. */
  to?: string;
}

export interface RouteMeta {
  title: string;
  /** Only nested routes have breadcrumbs. */
  breadcrumbs: Crumb[];
  /** Map pages manage their own width and height; they are not capped by the page container. */
  fullBleed: boolean;
}

interface NestedRoute {
  pattern: RegExp;
  parent: { label: string; to: string };
  label: string;
  fullBleed?: boolean;
}

/** The nested/deep routes that exist in routes.tsx. Every `to` below is a real route. */
const NESTED_ROUTES: NestedRoute[] = [
  { pattern: /^\/dashboard\/map\/edit\/?$/, parent: { label: "View Map", to: "/dashboard/map" }, label: "Map Editor", fullBleed: true },
  { pattern: /^\/dashboard\/research-data-requests\/[^/]+\/?$/, parent: { label: "Research Data Requests", to: "/dashboard/research-data-requests" }, label: "Request Detail" },
];

const MAP_ROUTES = /^\/dashboard\/map\/?$/;

export function routeMeta(pathname: string, role: ShellRole | undefined): RouteMeta {
  const nested = NESTED_ROUTES.find((route) => route.pattern.test(pathname));
  if (nested) {
    return { title: nested.label, breadcrumbs: [{ label: nested.parent.label, to: nested.parent.to }, { label: nested.label }], fullBleed: nested.fullBleed ?? false };
  }
  if (/^\/dashboard\/profile\/?$/.test(pathname)) return { title: "Profile", breadcrumbs: [], fullBleed: false };
  const item = NAV_GROUPS.flatMap((group) => group.items).find((candidate) => isNavActive(pathname, candidate.path));
  return { title: item ? navLabel(item, role) : "Dashboard", breadcrumbs: [], fullBleed: MAP_ROUTES.test(pathname) };
}

/**
 * Position of a page in the sidebar, as one flat index over the FULL group order. The order is shared by both roles (the staff list is a
 * subsequence of the admin list, plus the staff-only Field Incident Log), so the relative order is the same for everyone and no role is
 * needed. Nested routes resolve to their parent item (`/dashboard/map/edit` is "View Map"). Pages with no sidebar item return `null`.
 */
export function navIndex(pathname: string): number | null {
  const index = NAV_GROUPS.flatMap((group) => group.items).findIndex((item) => isNavActive(pathname, item.path));
  return index === -1 ? null : index;
}

/**
 * Genuine parent -> child relationships between pages (used for horizontal forward/back motion). Research list/detail is intentionally NOT
 * here: both render one page (the detail is a dialog) and never transition.
 */
export const HIERARCHY: ReadonlyArray<{ parent: string; child: string }> = [
  { parent: "/dashboard/map", child: "/dashboard/map/edit" },
  { parent: "/dashboard/field-incidents", child: "/dashboard/field-incident-log" },
];

export const ACCOUNT_ICON = UserIcon;
