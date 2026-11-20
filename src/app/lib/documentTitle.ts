import { routeMeta, type ShellRole } from "../layouts/navigation.ts";

/**
 * The single source of truth for the browser tab title. The title is a pure function of the rendered route (and the configured system name),
 * so it can never be left behind by a route change, a logout, Back/Forward or a direct load. `components/DocumentTitle` applies it on every
 * navigation; no page sets `document.title` itself.
 *
 * Format (the project's existing convention): `Page · System name`. The Landing page, which has no page name of its own, is just the system name.
 */

const trim = (pathname: string) => pathname.replace(/\/+$/, "") || "/";

/** Page names of the routes outside the authenticated shell. Authenticated pages take their name from `routeMeta` (the same names as the sidebar). */
const PUBLIC_PAGE_TITLES: ReadonlyArray<readonly [string, string | null]> = [
  ["/", null],
  ["/login", "Management Login"],
  ["/view-map", "Public Map"],
  ["/access-denied", "Access Denied"],
  ["/password-change", "Change Password"],
  ["/research/claim", "Claim Research Access"],
  ["/researchers", "Research Data Portal"],
  ["/researchers/request", "Request Research Access"],
  ["/researchers/data", "Download Research Data"],
  ["/researchers/request-status", "Research Request Status"],
  ["/researchers/api-guide", "Research API Guide"],
];

/** The page name for a pathname, or `null` when the page is the system itself (Landing). Unknown routes are "Page Not Found". */
export function pageTitleFor(pathname: string, role?: ShellRole): string | null {
  const path = trim(pathname);
  const known = PUBLIC_PAGE_TITLES.find(([route]) => route === path);
  if (known) return known[1];
  if (path === "/dashboard" || path.startsWith("/dashboard/")) return routeMeta(path, role).title;
  return "Page Not Found";
}

export function formatDocumentTitle(page: string | null, systemName: string): string {
  return page ? `${page} · ${systemName}` : systemName;
}

export function documentTitleFor(pathname: string, systemName: string, role?: ShellRole): string {
  return formatDocumentTitle(pageTitleFor(pathname, role), systemName);
}
