/**
 * Route code-splitting in one place: the dynamic imports behind every lazily loaded route, and the (optional, idle-time) preloading
 * that keeps in-app navigation from showing a loading state. Loaders are plain `() => import(...)` calls, so Vite emits one chunk per
 * module and calling a loader twice only fetches it once.
 *
 * Preloading never runs for data: it only warms JavaScript that the user is very likely to need next (the Researcher pages from the
 * Researcher portal, the dashboard shell from the login page, every dashboard page once the shell is up). It waits for idle time,
 * skips when the browser asks for data saving or the connection is very slow, and ignores failures (a real navigation retries).
 */

export const routeLoaders = {
  rootLayout: () => import("../layouts/RootLayout").then((m) => ({ default: m.RootLayout })),
  dashboard: () => import("../pages/Dashboard").then((m) => ({ default: m.Dashboard })),
  authenticatedMap: () => import("../pages/AuthenticatedMap").then((m) => ({ default: m.AuthenticatedMap })),
  mapEditor: () => import("../pages/MapEditor").then((m) => ({ default: m.MapEditor })),
  ecosystem: () => import("../pages/EcosystemInventory").then((m) => ({ default: m.EcosystemInventory })),
  effectiveness: () => import("../pages/ManagementEffectiveness").then((m) => ({ default: m.ManagementEffectiveness })),
  reports: () => import("../pages/Reports").then((m) => ({ default: m.Reports })),
  ordinances: () => import("../pages/BackendOrdinances").then((m) => ({ default: m.BackendOrdinances })),
  adminApprovals: () => import("../pages/AdminApprovals"),
  fieldIncidentLog: () => import("../pages/FieldIncidentLog"),
  fieldIncidents: () => import("../pages/FieldIncidentManagement"),
  notifications: () => import("../pages/StaffNotifications"),
  userManagement: () => import("../pages/UserManagement"),
  systemSettings: () => import("../pages/SystemSettings"),
  auditLogs: () => import("../pages/AuditLogs"),
  researchApiAccess: () => import("../pages/ResearchApiAccess"),
  researchDataRequests: () => import("../pages/ResearchDataRequests"),
  profile: () => import("../pages/Profile").then((m) => ({ default: m.Profile })),
  publicMap: () => import("../pages/PublicMapViewer"),
  researcherPortal: () => import("../pages/ResearcherPortal"),
  researcherRequest: () => import("../pages/ResearcherRequestAccess"),
  researcherData: () => import("../pages/ResearcherDataAccess"),
  researcherStatus: () => import("../pages/ResearcherRequestStatus"),
  researcherGuide: () => import("../pages/ResearcherApiGuide"),
  researchClaim: () => import("../pages/ResearchClaim"),
} as const;

type LoaderName = keyof typeof routeLoaders;

const DASHBOARD_PAGES: LoaderName[] = [
  "dashboard", "authenticatedMap", "ordinances", "ecosystem", "effectiveness", "fieldIncidentLog", "fieldIncidents", "notifications",
  "profile", "userManagement", "auditLogs", "systemSettings", "researchApiAccess", "researchDataRequests", "adminApprovals",
]; // Reports (charts, export) and the Map Editor are large and used rarely, so they load on demand instead of being warmed.
const RESEARCHER_PAGES: LoaderName[] = ["researcherPortal", "researcherRequest", "researcherStatus", "researcherGuide", "researcherData", "researchClaim"];

/** Which chunks a URL path needs first (used on a direct load, so the page chunk downloads in parallel with the auth check). */
const PATH_CHUNKS: Array<[string, LoaderName[]]> = [
  ["/dashboard/map/edit", ["rootLayout", "mapEditor"]],
  ["/dashboard/map", ["rootLayout", "authenticatedMap"]],
  ["/dashboard/ordinances", ["rootLayout", "ordinances"]],
  ["/dashboard/ecosystem", ["rootLayout", "ecosystem"]],
  ["/dashboard/effectiveness", ["rootLayout", "effectiveness"]],
  ["/dashboard/reports", ["rootLayout", "reports"]],
  ["/dashboard/admin-approvals", ["rootLayout", "adminApprovals"]],
  ["/dashboard/field-incident-log", ["rootLayout", "fieldIncidentLog"]],
  ["/dashboard/field-incidents", ["rootLayout", "fieldIncidents"]],
  ["/dashboard/notifications", ["rootLayout", "notifications"]],
  ["/dashboard/user-management", ["rootLayout", "userManagement"]],
  ["/dashboard/system-settings", ["rootLayout", "systemSettings"]],
  ["/dashboard/audit-logs", ["rootLayout", "auditLogs"]],
  ["/dashboard/research-api-access", ["rootLayout", "researchApiAccess"]],
  ["/dashboard/research-data-requests", ["rootLayout", "researchDataRequests"]],
  ["/dashboard/profile", ["rootLayout", "profile"]],
  ["/dashboard", ["rootLayout", "dashboard"]],
  ["/view-map", ["publicMap"]],
  ["/research/claim", ["researchClaim"]],
  ["/researchers/request-status", ["researcherStatus"]],
  ["/researchers/request", ["researcherRequest"]],
  ["/researchers/data", ["researcherData"]],
  ["/researchers/api-guide", ["researcherGuide"]],
  ["/researchers", ["researcherPortal"]],
];

function load(names: LoaderName[]) {
  for (const name of names) void routeLoaders[name]().catch(() => undefined);
}

/** Start downloading the chunks a direct load of `pathname` will render. */
export function preloadForPath(pathname: string) {
  const match = PATH_CHUNKS.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  if (match) load(match[1]);
}

function saveData(): boolean {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return Boolean(connection?.saveData) || /(^|-)2g$/.test(connection?.effectiveType ?? "");
}

/** Idle-time preload. Returns a cancel function for effect cleanup. */
function whenIdle(names: LoaderName[]): () => void {
  // The dev server serves every module separately (hundreds of requests per page), so warming chunks there only slows development down.
  if (typeof window === "undefined" || import.meta.env.DEV || saveData()) return () => undefined;
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void });
  if (idle.requestIdleCallback) {
    const id = idle.requestIdleCallback(() => load(names), { timeout: 4000 });
    return () => idle.cancelIdleCallback?.(id);
  }
  const timer = window.setTimeout(() => load(names), 1500);
  return () => window.clearTimeout(timer);
}

/** What is worth warming while the user is on `pathname` (public and authentication routes). */
export function preloadWhenIdleFor(pathname: string): () => void {
  if (pathname === "/") return whenIdle(["researcherPortal"]);
  if (pathname === "/login") return whenIdle(["rootLayout", "dashboard"]);
  if (pathname.startsWith("/researchers")) return whenIdle(RESEARCHER_PAGES);
  return () => undefined;
}

/** Once the dashboard shell is up, warm every dashboard page so in-app navigation never waits for a chunk. */
export function preloadDashboardWhenIdle(): () => void {
  return whenIdle(DASHBOARD_PAGES);
}
