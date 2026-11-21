import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const pageSource = readFileSync(new URL("./PublicMapViewer.tsx", import.meta.url), "utf8");
const mapSource = readFileSync(new URL("../components/SimpleMapView.tsx", import.meta.url), "utf8");
const compassSource = readFileSync(new URL("../components/NorthArrow.tsx", import.meta.url), "utf8");
const globalStyles = readFileSync(new URL("../../styles/globals.css", import.meta.url), "utf8");
const spatialStyles = readFileSync(new URL("../../styles/spatial.css", import.meta.url), "utf8");
const headerSource = readFileSync(new URL("../components/public/PublicHeader.tsx", import.meta.url), "utf8");
const workspaceSource = readFileSync(new URL("../components/spatial/SpatialWorkspace.tsx", import.meta.url), "utf8");
const listSource = readFileSync(new URL("../components/public/PublicMpaList.tsx", import.meta.url), "utf8");

test("public map no longer renders or wires public issue reporting", () => {
  assert.doesNotMatch(pageSource, /Sign in to report issues|handleReportClick|showLoginPrompt|dashboard\/report-issue|report environmental issues/i);
});

test("public map keeps a way back to Home and only links existing routes", () => {
  assert.match(pageSource, /<PublicHeader[\s\S]*?current="map"/);
  assert.match(headerSource, /\{ key: "home", label: "Home", to: "\/" \}/);
  assert.match(headerSource, /\{ key: "map", label: "Explore MPAs", to: "\/view-map" \}/);
  assert.match(headerSource, /\{ key: "researchers", label: "Researcher Portal", to: "\/researchers" \}/);
  assert.match(headerSource, /aria-label="Open menu"/, "phones get a real menu");
});

test("public map composes the shared workspace with public-only data and actions", () => {
  assert.match(pageSource, /<SpatialWorkspace/);
  assert.match(pageSource, /<PublicMpaList/);
  assert.match(pageSource, /usePublicMpas\(\)/);
  // read-only: nothing from the authenticated/operational side is imported or offered
  assert.doesNotMatch(pageSource, /useMpa\b|useSpatial|useApprovals|MapEditor|Open MPA record|Add MPA|bApproveb|Apply Boundary|Edit map/);
  assert.match(pageSource, /This map is read-only/);
});

test("every public map control has a real handler", () => {
  assert.match(pageSource, /aria-label="Fit all public MPAs"[^>]*onClick=\{\(\) => setFitAllRequest/);
  // one map-colour selector (MPA Classification | Management Effectiveness); the old independent Effectiveness toggle is gone
  assert.match(pageSource, /<MapColorModeSelector value=\{colorMode\} onChange=\{setColorMode\} \/>/);
  assert.doesNotMatch(pageSource, /\bshowEffectiveness\b|setShowEffectiveness/);
  assert.match(pageSource, /aria-pressed=\{showIncidents\}[\s\S]*?onClick=\{\(\) => setShowIncidents/);
  assert.match(pageSource, /onBasemapChange=\{setPublicBasemapOverride\}/);
  assert.match(pageSource, /id="public-map-search"[\s\S]*?onChange=\{\(event\) => setQuery/);
  assert.match(pageSource, /Reporting Info/);
  assert.match(pageSource, /onClick=\{retryPublicMpas\}/, "a failed public load can be retried inline");
});

test("component letters follow the selected-MPA rule on the public map too", () => {
  assert.match(pageSource, /componentLabelMode="selected-multi"/);
  assert.match(mapSource, /componentLabelMode = "all"/);
});

test("public map is token-only and the legacy guest-map stylesheet is gone", () => {
  assert.doesNotMatch(globalStyles, /guest-map|public-map-|\.mpa-home|\.mpa-login|\.mpa-public/);
  assert.doesNotMatch(mapSource, /responsivePublicControls|darkControls|guest-map|public-map/);
  assert.doesNotMatch(pageSource, /bg-(?:blue|red|teal|slate|gray)-\d|text-(?:blue|red|slate|gray)-\d|#[0-9a-f]{6}\b/i);
});

test("map chrome stays readable and attribution is never hidden", () => {
  assert.match(spatialStyles, /\.spatial-workspace\s+\.leaflet-control-zoom a/);
  assert.match(spatialStyles, /\.spatial-workspace\s+\.leaflet-control-attribution/);
  assert.doesNotMatch(spatialStyles, /attribution[^}]*display:\s*none/);
  assert.match(spatialStyles, /:focus-visible/);
  assert.match(compassSource, /role="img"/);
  assert.match(compassSource, /Compass rose, north is up/);
  assert.match(compassSource, /<svg/);
  assert.match(workspaceSource, /pb-\[var\(--safe-bottom\)\]/);
  assert.match(workspaceSource, /aria-expanded=\{listOpen\}/);
  assert.match(listSource, /aria-pressed=\{selected\}/);
});

test("public incident contact uses configured phone and email actions without a submission workflow", () => {
  assert.match(pageSource, /getPublicContactLinks\(phone, email\)/);
  assert.match(pageSource, /This map does not submit reports/);
  assert.match(pageSource, /href=\{links\.phoneHref\}/);
  assert.match(pageSource, /href=\{links\.emailHref\}/);
  assert.doesNotMatch(pageSource, /localStorage|sessionStorage|indexedDB/i);
  assert.doesNotMatch(pageSource, /<form[\s>]/i);
});

test("public details label calculated GIS area and declared legal area separately", () => {
  assert.match(pageSource, /Calculated GIS area/);
  assert.match(pageSource, /Declared legal area/);
  assert.match(pageSource, /Stated in the ordinance; not derived from the map/);
});
