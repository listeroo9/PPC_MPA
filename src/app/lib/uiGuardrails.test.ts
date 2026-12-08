import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

/**
 * UI-0 ratchets. The UI is being moved from palette classes + `!important` overrides to semantic tokens. These tests
 * make sure the numbers only go DOWN and that files that are already clean stay clean. When a later phase migrates a
 * screen, lower the baseline in the same change (and add the file to CLEAN_FILES).
 */

const SRC = fileURLToPath(new URL("../..", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.tsx$/.test(name) && !/\.test\./.test(name)) out.push(path);
  }
  return out;
}

const PALETTE = /\b(?:bg|text|border|from|to|via|ring|divide|fill|stroke|outline|decoration|accent|caret|shadow|placeholder)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})(?:\/\d+)?\b/g;
const HEX = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g;

const files = walk(join(SRC, "app"));
const read = (path: string) => readFileSync(path, "utf8");
const count = (pattern: RegExp, text: string) => (text.match(pattern) ?? []).length;

/** Baselines measured at the end of UI-6 (!important lowered 243 -> 234 in UI-4B, then -> 157 in UI-6 when the legacy public/login/landing rules were removed, -> 132 in UI-7 when 25 declarations with no remaining selector users were deleted). They must never increase. */
const BASELINE = { paletteClasses: 3, hexColours: 25, importantInGlobals: 112 };

test("hard-coded palette classes and hex colours in components never increase", () => {
  const totals = files.reduce((sum, file) => { const text = read(file); return { palette: sum.palette + count(PALETTE, text), hex: sum.hex + count(HEX, text) }; }, { palette: 0, hex: 0 });
  assert.ok(totals.palette <= BASELINE.paletteClasses, `palette classes grew: ${totals.palette} > ${BASELINE.paletteClasses}`);
  assert.ok(totals.hex <= BASELINE.hexColours, `hex colours grew: ${totals.hex} > ${BASELINE.hexColours}`);
});

test("the !important override layer in globals.css never grows", () => {
  const important = count(/!important/g, read(join(SRC, "styles", "globals.css")));
  assert.ok(important <= BASELINE.importantInGlobals, `!important grew: ${important} > ${BASELINE.importantInGlobals}`);
});

/** UI-4: operational screens and forms migrated to semantic tokens. They must stay palette-free and hex-free. */
const UI4_FILES = [
  "pages/Dashboard", "pages/AdminApprovals", "pages/ResearchDataRequests", "pages/ResearchApiAccess", "pages/StaffNotifications", "pages/AuditLogs",
  "pages/UserManagement", "pages/BackendOrdinances", "pages/FieldIncidentManagement", "pages/SystemSettings", "pages/Profile", "pages/Reports",
  "pages/ManagementEffectiveness", "pages/FieldIncidentLog",
  "components/MeatAssessmentForm", "components/MeatAssessmentResults", "components/ManualMpaEntryForm", "components/OrdinanceRecordEditor",
  "components/OrdinanceDeleteConfirmation", "components/OrdinanceDetailsPresentation", "components/BackendOrdinanceReadDetails",
  "components/BackendOrdinanceAdminTools", "components/MpaBoundaryApprovalsTab", "components/MpaBoundaryRevisionDialog",
  "components/BackendBoundaryDraftDialog", "components/SubmitMpaRequestDialog", "components/ManualBoundaryComponentCard",
  "components/OrdinanceIconSelector", "components/OrdinanceIconLibraryManager", "components/ListPagination", "components/PasswordInput",
  // D5: the last legacy-palette holdouts, now on semantic tokens
  "pages/MapEditor", "components/PasswordChangeForm", "components/PublicMeatEffectivenessSummary",
].map((name) => `app/${name}.tsx`);

/** UI-5: the authenticated spatial workspace. (MapEditor.tsx moved to the token-only list in D5.) */
/** UI-6: public landing, public map and the login family. Token-only (no palette classes, hex or gradients). */
const UI6_FILES = [
  "pages/Landing", "pages/Login", "pages/AccessDenied", "pages/NotFound", "pages/RequiredPasswordChange", "pages/PublicMapViewer",
  "components/public/AuthShell", "components/public/HeroMedia", "components/public/PublicHeader",
  "components/SimpleMapView", "components/MpaBoundaryComponentsSection",
].map((name) => `app/${name}.tsx`);

const UI5_FILES = [
  "components/spatial/BasemapToggle", "components/spatial/MapLegend", "components/spatial/MpaListPanel",
  "components/spatial/SpatialSelectionPanel", "components/spatial/SpatialWorkspace",
  // POL-02: the shared map-interface pieces (one list, search, selected-MPA header and component marker for every map)
  "components/spatial/MapSearchField", "components/spatial/SelectedMpaHeader", "components/spatial/ComponentTypeMarker",
  "components/BackendSpatialDetails", "components/SpatialComponentMetadataDialog", "pages/AuthenticatedMap",
].map((name) => `app/${name}.tsx`);

/** Files that are already token-only. They must stay free of palette classes and raw hex values. */
const CLEAN_FILES = [
  ...readdirSync(join(SRC, "app", "components", "ui")).filter((name) => name.endsWith(".tsx")).map((name) => `app/components/ui/${name}`),
  ...readdirSync(join(SRC, "app", "components", "ds")).filter((name) => name.endsWith(".tsx")).map((name) => `app/components/ds/${name}`),
  // UI-2: the Researcher Portal is fully on semantic tokens.
  "app/components/ResearcherPortalShell.tsx",
  "app/pages/ResearcherPortal.tsx",
  "app/pages/ResearcherRequestAccess.tsx",
  "app/pages/ResearcherDataAccess.tsx",
  "app/pages/ResearchClaim.tsx",
  // UI-3: the authenticated shell.
  "app/layouts/RootLayout.tsx",
  ...UI4_FILES, ...UI5_FILES, ...UI6_FILES,
  ...readdirSync(join(SRC, "app", "layouts", "shell")).filter((name) => name.endsWith(".tsx")).map((name) => `app/layouts/shell/${name}`),
].filter((rel) => count(PALETTE, read(join(SRC, rel))) === 0 && count(HEX, read(join(SRC, rel))) === 0);

/** Migrated screens must be token-only OUTRIGHT (not just "currently clean"), so a regression cannot drop out of the list. */
const MIGRATED = [
  "app/components/ResearcherPortalShell.tsx", "app/pages/ResearcherPortal.tsx", "app/pages/ResearcherRequestAccess.tsx", "app/pages/ResearcherDataAccess.tsx", "app/pages/ResearchClaim.tsx",
  "app/layouts/RootLayout.tsx", "app/layouts/navigation.ts", ...UI4_FILES, ...UI5_FILES, ...UI6_FILES,
  ...readdirSync(join(SRC, "app", "layouts", "shell")).filter((name) => name.endsWith(".tsx")).map((name) => `app/layouts/shell/${name}`),
];

test("migrated screens (Researcher Portal, authenticated shell) use semantic tokens only: no palette classes, raw hex or gradients", () => {
  for (const rel of [...MIGRATED, ...readdirSync(join(SRC, "app", "components", "ds")).filter((name) => name.endsWith(".tsx")).map((name) => `app/components/ds/${name}`)]) {
    const text = read(join(SRC, rel));
    assert.equal(count(PALETTE, text), 0, `${rel} uses palette classes`);
    assert.equal(count(HEX, text), 0, `${rel} uses raw hex`);
    assert.equal(/bg-gradient-|from-[a-z]+-\d|via-[a-z]+-\d|to-[a-z]+-\d/.test(text), false, `${rel} uses a gradient`);
  }
});

test("token-only files stay token-only (shared primitives, status badge)", () => {
  assert.ok(CLEAN_FILES.length >= 48, `expected the shared primitives to be clean (found ${CLEAN_FILES.length})`);
  for (const rel of ["app/components/ds/StatusBadge.tsx", "app/components/ui/button.tsx", "app/components/ui/badge.tsx", "app/components/ui/card.tsx", "app/components/ui/input.tsx", "app/components/ui/alert.tsx", "app/components/ui/skeleton.tsx"]) {
    const text = read(join(SRC, rel));
    assert.equal(count(PALETTE, text), 0, `${rel} uses palette classes`);
    assert.equal(count(HEX, text), 0, `${rel} uses raw hex`);
  }
  const statusStyles = read(join(SRC, "app", "lib", "statusStyles.ts"));
  assert.equal(count(PALETTE, statusStyles) + count(HEX, statusStyles), 0, "statusStyles.ts chooses semantic variants only");
});

test("removed dependencies stay removed and the new foundations are declared", () => {
  const pkg = JSON.parse(read(join(ROOT, "package.json")));
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const name of ["@mui/material", "@mui/icons-material", "@emotion/react", "@emotion/styled", "motion", "canvas-confetti", "react-slick", "react-responsive-masonry", "react-dnd", "react-dnd-html5-backend", "react-popper", "@popperjs/core"]) {
    assert.equal(name in all, false, `${name} was removed (no source imports it) and must not come back unused`);
  }
  assert.ok("@fontsource-variable/source-sans-3" in pkg.dependencies, "Source Sans 3 is a self-hosted dependency");
  assert.ok("@axe-core/playwright" in pkg.devDependencies, "axe is a dev dependency");
});

test("no source file imports a removed package", () => {
  const banned = /from\s+["'](?:@mui\/|@emotion\/|motion(?:\/|["'])|canvas-confetti|react-slick|react-responsive-masonry|react-dnd|react-popper|@popperjs\/)/;
  const offenders = [...files, ...walk(join(SRC, "app"))].filter((file) => banned.test(read(file))).map((file) => relative(ROOT, file));
  assert.deepEqual(offenders, []);
});

test("UI-5 spatial chrome stylesheet uses semantic tokens only (the basemap and polygon colours are untouched)", () => {
  const css = read(join(SRC, "styles", "spatial.css"));
  assert.equal(count(HEX, css), 0, "spatial.css uses raw hex");
  assert.equal(/rgba?\(|!important/.test(css), false, "spatial.css uses raw colours or !important");
  assert.match(css, /\.spatial-workspace \.leaflet-control-attribution/, "attribution stays styled, never hidden");
  assert.doesNotMatch(css, /leaflet-control-attribution[^}]*display:\s*none/);
});
