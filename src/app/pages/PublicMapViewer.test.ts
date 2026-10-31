import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const pageSource = readFileSync(new URL("./PublicMapViewer.tsx", import.meta.url), "utf8");
const globalStyles = readFileSync(new URL("../../styles/globals.css", import.meta.url), "utf8");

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

test("public map styles follow shared dark and light theme variables", () => {
  assert.match(globalStyles, /\.guest-map-shell\s*\{[^}]*var\(--app-bg\)/);
  assert.match(globalStyles, /\.guest-map-shell\s+\.leaflet-control-zoom a/);
  assert.match(globalStyles, /\.light-app\s+\.guest-map-details-panel/);
  assert.match(globalStyles, /\.guest-map-shell\s+\.mpa-popup--public/);
  assert.match(globalStyles, /:focus-visible/);
});
