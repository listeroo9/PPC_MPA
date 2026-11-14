import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { documentTitleFor, formatDocumentTitle, pageTitleFor } from "./documentTitle.ts";

const SYSTEM = "Puerto Princesa MPA Management System";

test("every public route has the right page title; the Landing page is just the system name", () => {
  assert.equal(documentTitleFor("/", SYSTEM), SYSTEM);
  assert.equal(documentTitleFor("/login", SYSTEM), `Management Login · ${SYSTEM}`);
  assert.equal(documentTitleFor("/view-map", SYSTEM), `Public Map · ${SYSTEM}`);
  assert.equal(documentTitleFor("/researchers", SYSTEM), `Research Data Portal · ${SYSTEM}`);
  assert.equal(documentTitleFor("/researchers/request", SYSTEM), `Request Research Access · ${SYSTEM}`);
  assert.equal(documentTitleFor("/researchers/data", SYSTEM), `Download Research Data · ${SYSTEM}`);
  assert.equal(documentTitleFor("/research/claim", SYSTEM), `Claim Research Access · ${SYSTEM}`);
  assert.equal(documentTitleFor("/access-denied", SYSTEM), `Access Denied · ${SYSTEM}`);
  assert.equal(documentTitleFor("/password-change", SYSTEM), `Change Password · ${SYSTEM}`);
});

test("authenticated pages use the sidebar names (role-aware) and unknown routes are Page Not Found", () => {
  assert.equal(pageTitleFor("/dashboard", "admin"), "Management Overview");
  assert.equal(pageTitleFor("/dashboard", "staff"), "Staff Overview");
  for (const [path, title] of [
    ["/dashboard/notifications", "Notifications"], ["/dashboard/map", "View Map"], ["/dashboard/map/edit", "Map Editor"],
    ["/dashboard/field-incidents", "Field Incident Management"], ["/dashboard/field-incident-log", "Field Incident Log"], ["/dashboard/ordinances", "Ordinances"],
    ["/dashboard/ecosystem", "Ecosystem Inventory"], ["/dashboard/effectiveness", "Management Effectiveness"], ["/dashboard/admin-approvals", "Admin Approvals"],
    ["/dashboard/reports", "Analytics & Reports"], ["/dashboard/user-management", "User Management"], ["/dashboard/system-settings", "System Settings"],
    ["/dashboard/audit-logs", "Audit Logs"], ["/dashboard/research-data-requests", "Research Data Requests"], ["/dashboard/research-data-requests/abc", "Request Detail"],
    ["/dashboard/research-api-access", "Research API Access"], ["/dashboard/profile", "Profile"],
  ] as const) assert.equal(pageTitleFor(path, "admin"), title, path);
  assert.equal(pageTitleFor("/no-such-page"), "Page Not Found");
  assert.equal(pageTitleFor("/login/"), "Management Login", "a trailing slash is the same page");
  assert.equal(formatDocumentTitle(null, SYSTEM), SYSTEM);
});

test("the title is set in ONE place: no layout or page writes document.title", () => {
  const files = ["../layouts/RootLayout.tsx", "../pages/Login.tsx", "../pages/Landing.tsx", "../pages/PublicMapViewer.tsx", "../pages/NotFound.tsx", "../pages/AccessDenied.tsx"];
  const offenders = files.filter((file) => /document\.title\s*=/.test(readFileSync(new URL(file, import.meta.url), "utf8")));
  assert.deepEqual(offenders, []);
  assert.match(readFileSync(new URL("../components/DocumentTitle.tsx", import.meta.url), "utf8"), /document\.title = title/);
  assert.match(readFileSync(new URL("../App.tsx", import.meta.url), "utf8"), /<DocumentTitle router=\{router\} \/>/, "mounted once, next to the router");
});
