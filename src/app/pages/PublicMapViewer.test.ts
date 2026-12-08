import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const pageSource = readFileSync(new URL("./PublicMapViewer.tsx", import.meta.url), "utf8");
const controllerSource = readFileSync(new URL("../hooks/usePublicMapController.ts", import.meta.url), "utf8");
const mapSource = readFileSync(new URL("../components/SimpleMapView.tsx", import.meta.url), "utf8");
const compassSource = readFileSync(new URL("../components/NorthArrow.tsx", import.meta.url), "utf8");
const globalStyles = readFileSync(new URL("../../styles/globals.css", import.meta.url), "utf8");
const spatialStyles = readFileSync(new URL("../../styles/spatial.css", import.meta.url), "utf8");
const headerSource = readFileSync(new URL("../components/public/PublicHeader.tsx", import.meta.url), "utf8");
const workspaceSource = readFileSync(new URL("../components/spatial/SpatialWorkspace.tsx", import.meta.url), "utf8");
// POL-02: the public map uses the one shared list, search field, selected-MPA header and colour-mode state of every map
const listSource = readFileSync(new URL("../components/spatial/MpaListPanel.tsx", import.meta.url), "utf8");
const searchSource = readFileSync(new URL("../components/spatial/MapSearchField.tsx", import.meta.url), "utf8");
const headerAreaSource = readFileSync(new URL("../components/spatial/SelectedMpaHeader.tsx", import.meta.url), "utf8");
const colorModeSource = readFileSync(new URL("../components/spatial/useMapColorMode.ts", import.meta.url), "utf8");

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
  assert.match(pageSource, /<MpaListPanel/);
  assert.doesNotMatch(pageSource, /PublicMpaList/, "the public-only list copy is gone");
  assert.match(pageSource, /usePublicMapController\(/);
  // the page no longer fetches; the controller fetches the published list exactly once per mount
  assert.doesNotMatch(pageSource, /usePublicMpas/);
  assert.equal((controllerSource.match(/usePublicMpas\(\)/g) ?? []).length, 1);
  // read-only: nothing from the authenticated/operational side is imported or offered
  assert.doesNotMatch(pageSource, /useMpa\b|useSpatial|useApprovals|MapEditor|Open MPA record|Add MPA|bApproveb|Apply Boundary|Edit map/);
  assert.match(pageSource, /This map is read-only/);
});

test("every public map control has a real handler", () => {
  assert.match(pageSource, /aria-label="Fit all public MPAs"[^>]*onClick=\{requestFitAll\}/);
  assert.match(controllerSource, /requestFitAll = useCallback\(\(\) => setFitAllRequest\(\(value\) => value \+ 1\)/);
  // one map-colour selector (Component Type | MPA Classification | Management Effectiveness); the old independent Effectiveness toggle is gone
  assert.match(pageSource, /<MapColorModeSelector value=\{colorMode\} onChange=\{setColorMode\} \/>/);
  assert.doesNotMatch(pageSource, /\bshowEffectiveness\b|setShowEffectiveness/);
  assert.match(pageSource, /aria-pressed=\{showIncidents\}[\s\S]*?onClick=\{toggleIncidents\}/);
  assert.match(controllerSource, /toggleIncidents = useCallback\(\(\) => setShowIncidents\(\(value\) => !value\)/);
  assert.match(pageSource, /onBasemapChange=\{setBasemap\}/);
  assert.match(controllerSource, /basemapOverride \?\? defaultBasemap/, "the visitor's choice wins over the system default; colour mode never touches it");
  assert.match(pageSource, /<MapSearchField id=\{searchId\}[^>]*onChange=\{setQuery\}/);
  assert.match(searchSource, /<Input id=\{id\}[^>]*onChange=\{\(event\) => onChange\(event\.target\.value\)\}/);
  assert.match(pageSource, /placement === "panel" \? "public-map-search-panel" : "public-map-search"/, "each rendered copy of the list gets its own search id");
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
  assert.match(pageSource, /<SelectedMpaHeader/);
  assert.match(headerAreaSource, /Calculated GIS area/);
  assert.match(headerAreaSource, /Declared legal area/);
  assert.match(headerAreaSource, /Stated in the ordinance; not derived from the map/);
});

test("Phase 2F-I-B: one controller owns the public map's selection, search, camera requests, colours, basemap and incidents", () => {
  // state moved out of the page: the page holds no second copy
  assert.doesNotMatch(pageSource, /useState<MPA \| null>|setSelectedMpa|setFitAllRequest|setFocusMpaId|setFocusComponentRequest|setMapSelectionRequest|setColorMode\(|setPublicBasemapOverride/);
  assert.doesNotMatch(pageSource, /useEffectivenessAssessments|usePublicMpas/);
  // the controller owns exactly the state the audit named
  for (const name of ["selectedMpa", "selectedComponentId", "query", "fitAllRequest", "focusMpaId", "focusComponentRequest", "selectionPulseToken", "mapSelectionRequest", "showIncidents", "basemapOverride"]) {
    assert.match(controllerSource, new RegExp(`const \\[${name}, set`), `${name} lives in the controller`);
  }
  // POL-02: the colour mode is the shared map-colour state of every map, owned through the controller
  assert.match(controllerSource, /const \{ colorMode, setColorMode, effectiveMode, effectiveness, effectivenessFor \} = useMapColorMode\(\)/);
  assert.match(colorModeSource, /const \[colorMode, setMode\] = useState<MapColorMode>\(DEFAULT_MAP_COLOR_MODE\)/);
  // map and list select through the same handlers; the map variants only add the open request
  assert.match(controllerSource, /selectMpaFromMap = useCallback\(\(mpa: MPA\) => \{\s*selectMpa\(mpa\);\s*setMapSelectionRequest/);
  assert.match(controllerSource, /selectComponentFromMap = useCallback\(\(mpa: MPA, componentId: string\) => \{\s*selectComponent\(mpa, componentId\);\s*setMapSelectionRequest/);
  assert.match(pageSource, /selectMpaFromMap/);
  assert.match(pageSource, /onMpaSelect=\{phone \? selectPhoneMpaFromMap : selectMpaFromMap\}/);
  assert.match(pageSource, /onSelect=\{phone \? selectPhoneMpaFromList : selectMpa\}/);
  assert.match(pageSource, /detailOpenRequest=\{mapSelectionRequest\}/);
  // effectiveness: reviewed-only projections through the existing hook; the previous colouring until loaded; reverts on error
  assert.match(colorModeSource, /useEffectivenessAssessments\(colorMode === "effectiveness" \|\| loadEffectiveness\)/);
  assert.match(colorModeSource, /return assessments \? "effectiveness" : fallback;/);
  assert.match(colorModeSource, /if \(effectiveness\.error\) setMode\(\(mode\) => \(mode === "effectiveness" \? lastBaseMode\.current : mode\)\)/);
  // search filters name and barangay in memory
  assert.match(controllerSource, /`\$\{mpa\.name\} \$\{mpa\.barangay\}`\.toLowerCase\(\)\.includes\(normalized\)/);
  // no layout knowledge, no map instance, no second fetch path, no new library
  const controllerCode = controllerSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(controllerCode, /matchMedia|innerWidth|userAgent|leaflet|from "react-router|fetch\(|localStorage|sessionStorage/i);
  // a single map element in the page: no conditional second map tree
  assert.equal((pageSource.match(/<SimpleMapView/g) ?? []).length, 1);
});

test("Phase 2F-I-C: the phone shell holds no state, sniffs no user agent, and changes only the controls around the single map", () => {
  const chrome = readFileSync(new URL("../components/public/PublicPhoneChrome.tsx", import.meta.url), "utf8");
  const media = readFileSync(new URL("../hooks/useMediaQuery.ts", import.meta.url), "utf8");
  // controlled by the controller through props only: no state of its own, no fetching, no map
  assert.doesNotMatch(chrome, /useState|useEffect|useRef|fetch\(|usePublicMpas|leaflet|localStorage|sessionStorage/i);
  assert.match(chrome, /id="public-map-search"/);
  assert.doesNotMatch(chrome, /bg-(?:blue|red|teal|slate|gray)-\d|text-(?:blue|red|slate|gray)-\d|#[0-9a-f]{6}\b|backdrop-blur/i);
  // layout decisions use capabilities, never the user agent
  const mediaCode = media.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(mediaCode, /userAgent|navigator\./);
  assert.match(mediaCode, /PHONE_MAP_QUERY = "\(max-width: 639px\), \(pointer: coarse\) and \(max-height: 500px\)"/);
  // one workspace and one map element at every size; the phone differs only through props
  assert.equal((pageSource.match(/<SpatialWorkspace/g) ?? []).length, 1);
  assert.equal((pageSource.match(/<SimpleMapView/g) ?? []).length, 1);
  assert.match(pageSource, /compact=\{phone\}/);
  assert.match(pageSource, /onSearchActive=\{sheet\.showList\}/);
  assert.match(pageSource, /\{!phone && <MapSearchField /, "the list's own search field is not drawn next to the phone search field");
  // the shared workspace stays additive: both new props default to the previous behaviour
  assert.match(workspaceSource, /compact = false, phoneSheet/);
  assert.doesNotMatch(workspaceSource, /listOpenRequest/, "the retired phone list-open request is gone");
  assert.match(workspaceSource, /!expanded && !compact && \(/, "Expand map is not offered in the phone presentation");
});

test("Phase 2F-I-D: the phone bottom sheet is presentation-only, replaces the interim peek bar and modal on phones, and leaves tablets and desktop on the existing layout", () => {
  const sheetSource = readFileSync(new URL("../components/public/PublicPhoneSheet.tsx", import.meta.url), "utf8");
  const mapViewSource = mapSource;
  // the sheet owns only position and view; selection, search and data never live in it
  const sheetCode = sheetSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(sheetCode, /usePublicMpas|usePublicMapController|fetch\(|leaflet|localStorage|sessionStorage|userAgent|backdrop-blur|#[0-9a-f]{6}\b/i);
  assert.match(sheetSource, /"collapsed" \| "half" \| "full"/);
  // the page mounts it only in the phone layout, with the controller's selection; one list node and one details node are reused
  assert.match(pageSource, /phoneSheet=\{phone \? \(\s*<PublicPhoneSheet/);
  assert.match(pageSource, /list=\{renderMpaList\("sheet"\)\}/);
  assert.match(pageSource, /details=\{detailPanel\}/);
  assert.match(pageSource, /onMpaSelect=\{phone \? selectPhoneMpaFromMap : selectMpaFromMap\}/);
  assert.equal((pageSource.match(/<SimpleMapView/g) ?? []).length, 1);
  // the workspace slot is opt-in and additive: without phoneSheet the peek bar, modal sheet and aside are exactly as before
  assert.match(workspaceSource, /const sheetMode = compact && phoneSheet !== undefined/);
  assert.match(workspaceSource, /\{!sheetMode && \(\s*<div ref=\{peekRef\}/);
  assert.match(workspaceSource, /data-map-bottom-obstruction/);
  // the camera leaves room for the sheet by reading its real height when a focus request is answered
  assert.match(mapViewSource, /function bottomObstruction\(map: L\.Map\)/);
  assert.match(mapViewSource, /autoPanPaddingBottomRight: \[5, 5 \+ bottomObstruction\(map\)\]/);
  // full details reuse the existing Radix sheet (real dialog semantics), never a hand-made focus trap
  assert.match(sheetSource, /from "\.\.\/ui\/sheet"/);
  assert.doesNotMatch(sheetCode, /inert|focus-trap|FocusTrap|addEventListener\("keydown"/);
});

test("Phase 2F-I-E: the camera checks selection visibility only after meaningful sheet transitions and never zooms", () => {
  assert.match(mapSource, /ensureVisibleRequest\?: number/);
  const effect = mapSource.slice(mapSource.indexOf("if (!map || !ensureVisibleRequest) return;"));
  const body = effect.slice(0, effect.indexOf("[ensureVisibleRequest]"));
  assert.match(body, /map\.panBy\(/);
  assert.doesNotMatch(body, /fitBounds|setView|flyTo|setZoom/, "visibility correction pans only");
  assert.match(pageSource, /previous\.key === selectionKey/, "a transition that comes with a new selection is left to that selection's focus request");
  assert.match(pageSource, /ensureVisibleRequest=\{phone \? visibleRequest : undefined\}/);
});
