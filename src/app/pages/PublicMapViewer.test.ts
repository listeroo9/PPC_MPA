import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const pageSource = readFileSync(new URL("./PublicMapViewer.tsx", import.meta.url), "utf8");
const mapSource = readFileSync(new URL("../components/SimpleMapView.tsx", import.meta.url), "utf8");
const compassSource = readFileSync(new URL("../components/NorthArrow.tsx", import.meta.url), "utf8");
const globalStyles = readFileSync(new URL("../../styles/globals.css", import.meta.url), "utf8");
const viewportHookSource = readFileSync(new URL("../hooks/usePublicMapVisualViewport.ts", import.meta.url), "utf8");

test("public map no longer renders or wires public issue reporting", () => {
  assert.doesNotMatch(pageSource, /Sign in to report issues|handleReportClick|showLoginPrompt|dashboard\/report-issue|report environmental issues/i);
});

test("public map keeps Back to Home navigation", () => {
  assert.match(pageSource, /navigate\('\//);
  assert.match(pageSource, /Back to Home/);
});

test("public map enables themed map controls and overlay surfaces", () => {
  assert.match(pageSource, /<SimpleMapView[\s\S]*?darkControls/);
  assert.match(pageSource, /map-ui-control/);
  assert.match(pageSource, /map-ui-panel/);
  assert.match(pageSource, /guest-map-search/);
});

test("public map uses Map Options and organizes controls and reporting contact", () => {
  const optionsSheet = pageSource.slice(pageSource.indexOf('<Sheet open={mapOptionsOpen}'));
  assert.match(pageSource, /aria-label="Map Options"/);
  assert.match(pageSource, /Map Options/);
  assert.doesNotMatch(pageSource, /<span>Layers<\/span>/);
  assert.match(optionsSheet, /Map Layers/);
  assert.match(optionsSheet, /MPA Types/);
  assert.match(optionsSheet, /Basemap/);
  assert.match(optionsSheet, /Reporting Info/);
  assert.ok(optionsSheet.indexOf("Map Layers") < optionsSheet.indexOf("MPA Types"));
  assert.ok(optionsSheet.indexOf("MPA Types") < optionsSheet.indexOf("Basemap"));
  assert.ok(optionsSheet.indexOf("Basemap") < optionsSheet.indexOf("Reporting Info"));
  assert.match(optionsSheet, /Management Effectiveness/);
  assert.match(optionsSheet, /Approved Incidents/);
  assert.match(optionsSheet, /PublicMpaTypeLegend/);
  assert.match(optionsSheet, /PublicIncidentContact/);
});

test("reporting contact is in desktop header and remains available in responsive options", () => {
  assert.match(pageSource, /public-map-utility[\s\S]*?Reporting Info/);
  assert.match(pageSource, /hidden lg:block/);
  assert.match(pageSource, /className="public-map-utility[^"]*"/);
  assert.match(pageSource, /Report an Incident/);
  assert.doesNotMatch(pageSource, /className="map-ui-control h-11 gap-2 shadow-lg"[\s\S]*?Report an Incident/);
});

test("responsive map uses a centralized container-relative control grid", () => {
  assert.match(mapSource, /responsivePublicControls/);
  assert.match(mapSource, /map\.zoomControl\.setPosition\("bottomright"\)/);
  assert.match(mapSource, /map\.attributionControl\.setPosition\("bottomleft"\)/);
  assert.match(mapSource, /public-map-compass/);
  assert.match(mapSource, /public-map-basemap-controls/);
  assert.match(pageSource, /public-map-toolbar absolute z-20/);
  assert.match(globalStyles, /--public-map-edge-x/);
  assert.match(globalStyles, /--public-map-top-inset/);
  assert.match(globalStyles, /--public-map-control-gap/);
  assert.match(globalStyles, /--public-map-bottom-clearance/);
  assert.match(globalStyles, /--public-map-basemap-right/);
  assert.match(globalStyles, /--public-map-compass-right/);
  assert.match(globalStyles, /--public-map-zoom-right/);
  assert.match(globalStyles, /calc\(var\(--public-map-bottom-clearance\) \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(globalStyles, /\.public-map-basemap-controls\s*\{[^}]*right: calc\(var\(--public-map-basemap-right\)/s);
  assert.match(globalStyles, /\.public-map-compass\s*\{[^}]*right: calc\(var\(--public-map-compass-right\)/s);
  assert.match(globalStyles, /\.leaflet-control-zoom\s*\{[^}]*var\(--public-map-zoom-right\)/s);
  assert.match(globalStyles, /@media \(min-width: 700px\) and \(max-width: 1100px\) and \(orientation: portrait\) and \(hover: none\) and \(pointer: coarse\)/);
  assert.match(globalStyles, /@media \(min-width: 640px\) and \(max-width: 1279px\) and \(orientation: landscape\)/);
  assert.match(globalStyles, /@media \(max-width: 639px\)/);
  assert.match(globalStyles, /--public-map-visible-height, 100dvh/);
  assert.match(globalStyles, /--public-map-visible-bottom-gap/);
  assert.match(globalStyles, /@media \(max-width: 1279px\) and \(hover: none\) and \(pointer: coarse\)/);
  assert.match(viewportHookSource, /visualViewport/);
  assert.match(viewportHookSource, /addEventListener\("scroll"/);
  assert.match(viewportHookSource, /removeEventListener\("scroll"/);
  assert.match(mapSource, /public-map-desktop-legend/);
  assert.match(compassSource, /role="img"/);
  assert.match(compassSource, /Compass rose, north is up/);
  assert.match(compassSource, /<svg/);
  assert.match(globalStyles, /\.public-map-responsive-stage\s*\{[^}]*isolation:\s*isolate/s);
  assert.match(globalStyles, /public-map-desktop-legend/);
  assert.match(pageSource, /max-h-\[82dvh\][\s\S]*overscroll-contain/);
  assert.match(pageSource, /h-dvh/);
  assert.match(pageSource, /usePublicMapVisualViewport/);
  assert.match(pageSource, /style=\{visualViewportStyle\}/);
  assert.match(pageSource, /guest-map-reporting-sheet[^>]*style=\{visualViewportStyle\}/);
  assert.match(globalStyles, /\.guest-map-reporting-sheet\s*\{[^}]*--public-map-visible-height/s);
  assert.match(globalStyles, /@media \(min-width: 700px\) and \(max-width: 1100px\) and \(orientation: portrait\) and \(hover: none\) and \(pointer: coarse\)/);
  assert.match(globalStyles, /\.guest-map-shell \.public-map-desktop-identity,[\s\S]*?\.guest-map-shell \.public-map-desktop-legend-control\s*\{[^}]*display: none !important/s);
  assert.match(globalStyles, /\.guest-map-shell \.public-map-compact-identity\s*\{[^}]*display: block !important/s);
  assert.match(globalStyles, /\.guest-map-shell \.public-map-options-trigger\s*\{[^}]*display: flex !important/s);
  assert.match(pageSource, /public-map-options-header/);
  assert.match(pageSource, /public-map-options-scroll[^"]*overflow-y-auto/);
  assert.match(pageSource, /public-map-options-trigger public-map-action/);
  assert.match(pageSource, /public-map-desktop-actions/);
  assert.match(pageSource, /public-map-desktop-identity/);
  assert.match(pageSource, /public-map-compact-identity/);
  assert.match(pageSource, /public-map-header-reporting/);
  assert.match(globalStyles, /\.public-map-options-header\s*\{[^}]*position: sticky/s);
  assert.match(pageSource, /guest-map-options-sheet--tablet-dialog/);
  assert.match(pageSource, /guest-map-options-sheet--phone-sheet/);
  assert.match(globalStyles, /\.guest-map-options-sheet--tablet-dialog\s*\{[^}]*top: 50% !important;[^}]*left: 50% !important;[^}]*height: min\(70dvh, 760px\) !important/s);
  assert.match(globalStyles, /\.guest-map-options-sheet--phone-sheet\s*\{[^}]*max-height: calc\(var\(--public-map-visible-height, 100dvh\) - 1rem - env\(safe-area-inset-bottom, 0px\)\) !important/s);
  assert.match(globalStyles, /@media \(max-width: 699px\) and \(orientation: portrait\)/);
  assert.match(globalStyles, /\.guest-map-options-sheet--phone-sheet \.public-map-options-header\s*\{[^}]*flex: 0 0 auto/s);
  assert.match(globalStyles, /\.guest-map-options-sheet--phone-sheet \.public-map-options-scroll\s*\{[^}]*flex: 1 1 auto;[^}]*min-height: 0;[^}]*overflow-y: auto;[^}]*padding-bottom: calc\(72px \+ env\(safe-area-inset-bottom, 0px\)\)/s);
  assert.match(pageSource, /public-map-options-grid/);
  assert.doesNotMatch(pageSource, /public-map-tablet-portrait-bottom-spacer/);
  assert.doesNotMatch(globalStyles, /public-map-tablet-portrait-bottom-spacer/);
  assert.match(pageSource, /guest-map-options-sheet/);
  assert.match(pageSource, /guest-map-options-sheet[^"]*overflow-hidden/);
  assert.match(pageSource, /<SheetHeader[\s\S]*?<\/SheetHeader>\s*<div className="public-map-options-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain/);
});

test("map utilities have blue navigation and navy map-action styling", () => {
  assert.match(globalStyles, /\.guest-map-shell \.public-map-utility\s*\{[^}]*#2563eb/s);
  assert.match(globalStyles, /\.guest-map-shell \.public-map-action\s*\{[^}]*#102a3d/s);
});

test("public incident contact uses configured phone and email actions without a submission workflow", () => {
  assert.match(pageSource, /getPublicContactLinks\(phone, email\)/);
  assert.match(pageSource, /This map does not submit reports/);
  assert.match(pageSource, /href=\{links\.phoneHref\}/);
  assert.match(pageSource, /href=\{links\.emailHref\}/);
  assert.doesNotMatch(pageSource, /localStorage|sessionStorage|indexedDB/i);
  assert.doesNotMatch(pageSource, /<form[\s>]/i);
});

test("public map styles follow shared dark and light theme variables", () => {
  assert.match(globalStyles, /\.guest-map-shell\s*\{[^}]*var\(--app-bg\)/);
  assert.match(globalStyles, /\.guest-map-shell\s+\.leaflet-control-zoom a/);
  assert.match(globalStyles, /\.light-app\s+\.guest-map-details-panel/);
  assert.match(globalStyles, /\.guest-map-shell\s+\.mpa-popup--public/);
  assert.match(globalStyles, /:focus-visible/);
});
