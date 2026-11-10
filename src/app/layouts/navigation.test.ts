import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NAV_GROUPS, isNavActive, navLabel, routeMeta, visibleNavGroups } from "./navigation.ts";

const ROUTES = readFileSync(new URL("../routes.tsx", import.meta.url), "utf8");
const paths = (role: "admin" | "staff") => visibleNavGroups(role).flatMap((group) => group.items.map((item) => item.path));

/** The exact destinations each role saw in the sidebar BEFORE UI-3 (RootLayout navSections, filtered by role). */
const BEFORE_ADMIN = [
  "/dashboard", "/dashboard/notifications", "/dashboard/field-incidents", "/dashboard/map", "/dashboard/ecosystem", "/dashboard/effectiveness",
  "/dashboard/admin-approvals", "/dashboard/reports", "/dashboard/ordinances", "/dashboard/user-management", "/dashboard/system-settings",
  "/dashboard/audit-logs", "/dashboard/research-data-requests", "/dashboard/research-api-access",
];
const BEFORE_STAFF = [
  "/dashboard", "/dashboard/notifications", "/dashboard/field-incident-log", "/dashboard/field-incidents", "/dashboard/map", "/dashboard/ecosystem",
  "/dashboard/effectiveness", "/dashboard/ordinances",
];

test("regrouping did not change which destinations each role sees", () => {
  assert.deepEqual([...paths("admin")].sort(), [...BEFORE_ADMIN].sort());
  assert.deepEqual([...paths("staff")].sort(), [...BEFORE_STAFF].sort());
  assert.deepEqual(visibleNavGroups(undefined), [], "no role, no navigation");
});

test("the approved functional groups, in order; empty groups are hidden per role", () => {
  assert.deepEqual(NAV_GROUPS.map((group) => group.title), ["Overview", "Field & Spatial", "Records & Assessment", "Review & Reports", "Administration", "Research Access"]);
  assert.deepEqual(visibleNavGroups("staff").map((group) => group.title), ["Overview", "Field & Spatial", "Records & Assessment"]);
  assert.deepEqual(visibleNavGroups("admin").map((group) => group.title), NAV_GROUPS.map((group) => group.title));
  const allPaths = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.path));
  assert.equal(new Set(allPaths).size, allPaths.length, "no destination is listed twice");
});

test("labels are kept; only the Dashboard label depends on the role; badges are on the same two items", () => {
  const items = NAV_GROUPS.flatMap((group) => group.items);
  const dashboard = items.find((item) => item.path === "/dashboard")!;
  assert.equal(navLabel(dashboard, "admin"), "Management Overview");
  assert.equal(navLabel(dashboard, "staff"), "Staff Overview");
  assert.deepEqual(items.filter((item) => item.staffLabel).map((item) => item.path), ["/dashboard"]);
  assert.deepEqual(items.filter((item) => item.badge).map((item) => [item.path, item.badge]), [["/dashboard/notifications", "notifications"], ["/dashboard/admin-approvals", "approvals"]]);
  assert.deepEqual(items.map((item) => item.label).sort(), [
    "Admin Approvals", "Analytics & Reports", "Audit Logs", "Ecosystem Inventory", "Field Incident Log", "Field Incident Management", "Management Effectiveness",
    "Management Overview", "Notifications", "Ordinances", "Research API Access", "Research Data Requests", "System Settings", "User Management", "View Map",
  ].sort());
});

test("every nav destination is a real route, and admin-only items sit behind an Admin route guard", () => {
  for (const item of NAV_GROUPS.flatMap((group) => group.items)) {
    if (item.path === "/dashboard") continue;
    const segment = item.path.replace("/dashboard/", "");
    // The route's own block: from its `path:` up to the next route's `path:`.
    const start = ROUTES.search(new RegExp(`path:\\s*"${segment}"`));
    const next = start < 0 ? -1 : ROUTES.indexOf('path: "', start + 1);
    const block = start < 0 ? undefined : ROUTES.slice(start, next === -1 ? undefined : next);
    assert.ok(block, `${item.path} exists in routes.tsx`);
    const adminOnly = item.roles.length === 1 && item.roles[0] === "admin";
    assert.equal(/requiredRole="admin"/.test(block), adminOnly, `${item.path}: nav role list matches the route guard`);
  }
});

test("active matching: Dashboard is exact, everything else includes nested routes", () => {
  assert.equal(isNavActive("/dashboard", "/dashboard"), true);
  assert.equal(isNavActive("/dashboard/map", "/dashboard"), false);
  assert.equal(isNavActive("/dashboard/map/edit", "/dashboard/map"), true);
  assert.equal(isNavActive("/dashboard/field-incidents", "/dashboard/field-incident-log"), false);
  assert.equal(isNavActive("/dashboard/field-incident-log", "/dashboard/field-incidents"), false);
});

test("page titles and breadcrumbs: nested routes only, and every ancestor is a real route", () => {
  assert.deepEqual(routeMeta("/dashboard", "admin"), { title: "Management Overview", breadcrumbs: [], fullBleed: false });
  assert.equal(routeMeta("/dashboard", "staff").title, "Staff Overview");
  assert.equal(routeMeta("/dashboard/profile", "admin").title, "Profile");
  assert.equal(routeMeta("/dashboard/ordinances", "staff").breadcrumbs.length, 0, "no breadcrumbs on top-level pages");
  assert.equal(routeMeta("/dashboard/map", "admin").fullBleed, true, "the map keeps its own width");

  const detail = routeMeta("/dashboard/research-data-requests/abc123", "admin");
  assert.deepEqual(detail.breadcrumbs, [{ label: "Research Data Requests", to: "/dashboard/research-data-requests" }, { label: "Request Detail" }]);
  const editor = routeMeta("/dashboard/map/edit", "staff");
  assert.deepEqual(editor.breadcrumbs, [{ label: "View Map", to: "/dashboard/map" }, { label: "Map Editor" }]);
  assert.equal(editor.fullBleed, true);
  for (const crumb of [...detail.breadcrumbs, ...editor.breadcrumbs]) {
    if (crumb.to) assert.ok(new RegExp(`path:\\s*"${crumb.to.replace("/dashboard/", "")}"`).test(ROUTES), `${crumb.to} is a real route`);
  }
});
