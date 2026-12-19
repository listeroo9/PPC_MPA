import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { mapPublicMpa } from "../api/publicMpas.ts";
import { mapBoundaryDetail, mapSpatialComponent, type BoundaryDetailDto, type SpatialComponentDto } from "../api/spatial.ts";
import { mapBackendMpa } from "../api/mpas.ts";
import type { MPA, MpaBoundaryVersion, MpaSpatialComponent, MpaSpatialGeometry } from "../data/mockData.ts";
import { projectMpaToPublishedBoundary } from "./boundaryPublication.ts";
import { resolveDisplayedArea, resolveDisplayedExtent } from "./displayedArea.ts";
import { formatArea } from "./formatArea.ts";
import { type GisArea, gisAreaFromApi, gisGeometryKey } from "./gisArea.ts";
import {
  buildMpaSpatialComponent,
  evaluateManualBoundaryComponent,
  hydrateManualBoundaryComponentDrafts,
  recordedBoundaryArea,
  recordedBoundaryVersionForDisplay,
} from "./manualMpaSpatial.ts";
import { createBoundaryRevision } from "./mpaBoundaryVersions.ts";
import { getMpaSpatialComponents } from "./mpaSpatialComponents.ts";
import { projectMpaWithSpatialData } from "./operationalSpatial.ts";

// Reproduction case: "Site 4" (Turtle Bay and Binunsalian Bay, Marine Sanctuary), as published by GET /public/mpas/ on 2026-12-16.
// PostGIS ST_Area(geometry::geography)/10000 of this geometry is the canonical value (reference fixture); the declared area is 6.400 ha.
const areaReference = JSON.parse(readFileSync(new URL("../test-fixtures/areaReference.json", import.meta.url), "utf8")) as {
  cases: Array<{ name: string; geometry: unknown; postgisAreaHa: number }>;
};
const reference = (name: string) => {
  const found = areaReference.cases.find((item) => item.name === name);
  assert.ok(found, name);
  return found;
};
const SITE_4 = reference("real: Site 4");
const SITE_4_GEOJSON = SITE_4.geometry as { type: "MultiPolygon"; coordinates: number[][][][] };
const SITE_4_SERVER_HA = SITE_4.postgisAreaHa;
const SITE_4_DECLARED_HA = 6.4;

const geometryFrom = (coordinates: number[][][][]): MpaSpatialGeometry => ({
  type: "MultiPolygon",
  polygons: coordinates.map((rings) => ({
    exterior: rings[0].map(([lng, lat]) => [lng, lat] as [number, number]),
    ...(rings.length > 1 ? { holes: rings.slice(1).map((ring) => ring.map(([lng, lat]) => [lng, lat] as [number, number])) } : {}),
  })),
});
const SITE_4_GEOMETRY = geometryFrom(SITE_4_GEOJSON.coordinates);
/** A clearly different geometry; its "server" value is an arbitrary fixture (association, not measurement, is under test here). */
const OTHER_GEOMETRY: MpaSpatialGeometry = {
  type: "MultiPolygon",
  polygons: [{ exterior: [[118.72, 9.65], [118.73, 9.65], [118.73, 9.66], [118.72, 9.66], [118.72, 9.65]] }],
};
const OTHER_SERVER_HA = 121.234567;
const EMPTY_GEOMETRY: MpaSpatialGeometry = { type: "MultiPolygon", polygons: [] };
const serverArea = (geometry: MpaSpatialGeometry, areaHa: number | null): GisArea => ({ areaHa, geometryKey: gisGeometryKey(geometry) });

const baseMpa = (changes: Partial<MPA> = {}): MPA => ({
  id: "mpa-turtle-bay",
  name: "Turtle Bay and Binunsalian Bay Marine Sanctuary",
  type: "marine sanctuary",
  ordinanceNumber: "",
  dateEstablished: "",
  area: Number.NaN,
  coordinates: [],
  barangay: "",
  status: "active",
  ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
  ...changes,
});

const version = (id: string, status: MpaBoundaryVersion["status"], geometry: MpaSpatialGeometry, changes: Partial<MpaBoundaryVersion> = {}): MpaBoundaryVersion => ({
  id,
  spatialComponentId: "site-4",
  geometry,
  status,
  verificationStatus: status === "current" || status === "historical" ? "verified" : "unreviewed",
  declaredAreaHa: SITE_4_DECLARED_HA,
  ...changes,
});

const site4Component = (changes: Partial<MpaSpatialComponent> = {}): MpaSpatialComponent => ({
  id: "site-4",
  mpaId: "mpa-turtle-bay",
  name: "Site 4",
  componentType: "sanctuary",
  displayOrder: 0,
  status: "active",
  geometry: SITE_4_GEOMETRY,
  ...changes,
});

/** What the Boundary Components card (MpaBoundaryComponentsSection) shows: the server value of the drawn geometry, or unavailable. */
const cardAreas = (mpa: MPA) => new Map(getMpaSpatialComponents(mpa)
  .filter((component) => component.status !== "retired")
  .map((component) => {
    const displayed = resolveDisplayedArea(component.geometry, component.gisArea, "saved");
    return [component.id, displayed.kind === "calculated" ? displayed.areaHa : undefined];
  }));

const publicDto = (componentArea: unknown) => ({
  id: "c2d7250b-4003-4f91-a2d5-3f89eb3157d1",
  name: "Turtle Bay and Binunsalian Bay Marine Sanctuary",
  mpa_type: "marine sanctuary",
  barangay: null,
  status: "active",
  date_established: null,
  public_description: null,
  public_history: null,
  area_ha: 91.517,
  geometry: SITE_4_GEOJSON,
  spatial_components: [{
    id: "2a8b7b69-c853-4135-a2d5-82d11b76cc5e",
    name: "Site 4",
    component_type: "sanctuary",
    parent_component_id: null,
    display_order: 0,
    geometry: SITE_4_GEOJSON,
    ...(componentArea === undefined ? {} : { calculated_area_ha: componentArea }),
  }],
}) as never;

const boundaryDto = (changes: Partial<BoundaryDetailDto> = {}): BoundaryDetailDto => ({
  boundary_version_id: "site-4-current",
  spatial_component_id: "site-4",
  status: "current",
  verification_status: "verified",
  effective_date: null,
  source_ordinance: null,
  declared_area_ha: "6.4000",
  reviewer_id: null,
  reviewer_name: null,
  reviewed_at: null,
  verification_note: null,
  source_checked: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  geometry: SITE_4_GEOJSON,
  calculated_area_ha: SITE_4_SERVER_HA,
  ...changes,
});
const componentDto: SpatialComponentDto = {
  component_id: "site-4",
  mpa_id: "mpa-turtle-bay",
  name: "Site 4",
  component_type: "sanctuary",
  parent_component_id: null,
  display_order: 0,
  status: "active",
  retired_at: null,
  retirement_reason: null,
  establishing_ordinance: null,
};

test("A1 Site 4: the canonical (PostGIS) value is 6.238 ha, distinct from the 6.400 ha declared area and the former Turf 6.264", () => {
  assert.equal(formatArea(SITE_4_SERVER_HA), "6.238");
  assert.notEqual(formatArea(SITE_4_SERVER_HA), formatArea(SITE_4_DECLARED_HA));
  assert.notEqual(formatArea(SITE_4_SERVER_HA), "6.264");
});

test("public map: components without boundary versions show the server value of the published geometry", () => {
  const mpa = mapPublicMpa(publicDto(SITE_4_SERVER_HA));
  const [component] = getMpaSpatialComponents(mpa);
  assert.equal(component.boundaryVersions, undefined);
  assert.equal(component.declaredAreaHa, undefined, "the public payload has no component declared area to substitute");
  assert.deepEqual(component.gisArea, { areaHa: SITE_4_SERVER_HA, geometryKey: gisGeometryKey(component.geometry) });
  assert.equal(formatArea(cardAreas(mpa).get(component.id)!), "6.238");
});

test("C2 public map against an older backend (no field), null, or an invalid value: unavailable, never estimated", () => {
  for (const value of [undefined, null, -1, Number.POSITIVE_INFINITY, "6.2", Number.NaN]) {
    const mpa = mapPublicMpa(publicDto(value));
    assert.equal(cardAreas(mpa).get("2a8b7b69-c853-4135-a2d5-82d11b76cc5e"), undefined, String(value));
  }
});

test("authenticated map: components with an attached current version show that version's own server value", () => {
  const boundary = mapBoundaryDetail(boundaryDto());
  const mpa = projectMpaWithSpatialData(baseMpa(), [mapSpatialComponent(componentDto)], { "site-4": boundary });
  const [component] = getMpaSpatialComponents(mpa);
  assert.equal(component.declaredAreaHa, SITE_4_DECLARED_HA);
  assert.equal(cardAreas(mpa).get("site-4"), SITE_4_SERVER_HA);
  assert.notEqual(cardAreas(mpa).get("site-4"), SITE_4_DECLARED_HA);
  // C2: the same detail from a backend without the field.
  const { calculated_area_ha: _omitted, ...withoutField } = boundaryDto();
  const older = projectMpaWithSpatialData(baseMpa(), [mapSpatialComponent(componentDto)], { "site-4": mapBoundaryDetail(withoutField as BoundaryDetailDto) });
  assert.equal(cardAreas(older).get("site-4"), undefined);
});

test("A9 a server value is never shown beside a geometry it did not measure", () => {
  const stale = baseMpa({
    spatialComponents: [site4Component({
      geometry: OTHER_GEOMETRY,
      gisArea: serverArea(SITE_4_GEOMETRY, SITE_4_SERVER_HA),
    })],
  });
  assert.equal(cardAreas(stale).get("site-4"), undefined);
  // An edited (unsaved) geometry with the old value attached is estimated from its own coordinates, never shown as calculated.
  const edited = resolveDisplayedArea(OTHER_GEOMETRY, serverArea(SITE_4_GEOMETRY, SITE_4_SERVER_HA), "unsaved");
  assert.equal(edited.kind, "estimate");
  assert.notEqual(edited.kind === "estimate" && edited.areaHa, SITE_4_SERVER_HA);
});

test("A9 local revisions and replaced form geometry carry no server value until saved", () => {
  const mpa = baseMpa({
    spatialComponents: [site4Component({
      gisArea: serverArea(SITE_4_GEOMETRY, SITE_4_SERVER_HA),
      boundaryVersions: [version("cur", "current", SITE_4_GEOMETRY, { gisArea: serverArea(SITE_4_GEOMETRY, SITE_4_SERVER_HA) })],
    })],
  });
  const { mpa: revised, versionId } = createBoundaryRevision(mpa, "site-4", {
    geometry: OTHER_GEOMETRY,
    sourceOrdinanceId: "ord-1",
    effectiveDate: "2026-12-01",
  }, "pending");
  const revision = revised.spatialComponents![0].boundaryVersions!.find((item) => item.id === versionId)!;
  assert.equal(revision.gisArea, undefined);
  assert.equal(resolveDisplayedArea(revision.geometry, revision.gisArea, "saved").kind, "unavailable");
  assert.equal(resolveDisplayedArea(revision.geometry, revision.gisArea, "unsaved").kind, "estimate");
  // The current version keeps its own value.
  assert.equal(cardAreas(revised).get("site-4"), SITE_4_SERVER_HA);
});

test("geometry-key stability: the key survives mapper -> projection -> publication -> unchanged Record-modal edit", () => {
  const boundary = mapBoundaryDetail(boundaryDto());
  const operational = projectMpaWithSpatialData(baseMpa(), [mapSpatialComponent(componentDto)], { "site-4": boundary });
  const [projected] = getMpaSpatialComponents(operational);
  assert.equal(resolveDisplayedArea(projected.geometry, projected.gisArea, "saved").kind, "calculated");
  const published = projectMpaToPublishedBoundary(operational)!;
  assert.equal(cardAreas(published).get("site-4"), SITE_4_SERVER_HA);
  // Record modal: hydrate the saved component, leave its coordinates untouched -> its own server value, not an estimate.
  const [draft] = hydrateManualBoundaryComponentDrafts(operational);
  const evaluation = evaluateManualBoundaryComponent({ ...draft, name: "Site 4 (renamed)" });
  assert.deepEqual(evaluation.boundaryArea, { kind: "calculated", areaHa: SITE_4_SERVER_HA });
  const saved = buildMpaSpatialComponent(evaluation, operational.id);
  assert.equal(resolveDisplayedArea(saved.geometry, saved.gisArea, "saved").kind, "calculated");
});

test("A6 current, historical-fallback and legacy geometry: each shows the server value of the geometry actually published", () => {
  const current = baseMpa({
    spatialComponents: [site4Component({
      boundaryVersions: [version("cur", "current", SITE_4_GEOMETRY, { gisArea: serverArea(SITE_4_GEOMETRY, SITE_4_SERVER_HA) })],
    })],
  });
  assert.equal(cardAreas(projectMpaToPublishedBoundary(current)!).get("site-4"), SITE_4_SERVER_HA);

  // The current version is unverified, so the latest verified historical version is what the public map draws.
  const historicalFallback = baseMpa({
    spatialComponents: [site4Component({
      geometry: EMPTY_GEOMETRY,
      boundaryVersions: [
        version("cur", "current", SITE_4_GEOMETRY, { verificationStatus: "unreviewed", createdAt: "2026-02-01", gisArea: serverArea(SITE_4_GEOMETRY, SITE_4_SERVER_HA) }),
        version("old", "historical", OTHER_GEOMETRY, { createdAt: "2025-01-01", gisArea: serverArea(OTHER_GEOMETRY, OTHER_SERVER_HA) }),
      ],
    })],
  });
  const published = projectMpaToPublishedBoundary(historicalFallback)!;
  assert.equal(cardAreas(published).get("site-4"), OTHER_SERVER_HA);
  assert.ok(Number.isNaN(published.area), "a substituted geometry never keeps the incoming whole-MPA area");

  // Legacy component geometry (no boundary versions) with its own server value.
  const legacyComponent = baseMpa({ spatialComponents: [site4Component({ gisArea: serverArea(SITE_4_GEOMETRY, SITE_4_SERVER_HA) })] });
  assert.equal(cardAreas(legacyComponent).get("site-4"), SITE_4_SERVER_HA);
  // Legacy whole-MPA rings (no explicit components, no server value): unavailable, never a client figure.
  const legacyRings = baseMpa({ coordinates: SITE_4_GEOJSON.coordinates[0][0].map(([lng, lat]) => [lat, lng] as [number, number]) });
  assert.equal(cardAreas(legacyRings).get("mpa-turtle-bay:legacy-geometry"), undefined);
});

test("Map Editor version history: each version shows its own server value, not the current one's", () => {
  const versions = [
    version("cur", "current", SITE_4_GEOMETRY, { gisArea: serverArea(SITE_4_GEOMETRY, SITE_4_SERVER_HA) }),
    version("pending", "pending", OTHER_GEOMETRY, { gisArea: serverArea(OTHER_GEOMETRY, OTHER_SERVER_HA) }),
    version("draft-empty", "draft", EMPTY_GEOMETRY, { gisArea: serverArea(EMPTY_GEOMETRY, null) }),
    version("no-field", "historical", OTHER_GEOMETRY),
  ];
  const shown = versions.map((item) => resolveDisplayedArea(item.geometry, item.gisArea, "saved"));
  assert.deepEqual(shown, [
    { kind: "calculated", areaHa: SITE_4_SERVER_HA },
    { kind: "calculated", areaHa: OTHER_SERVER_HA },
    { kind: "unavailable" },
    { kind: "unavailable" },
  ]);
});

test("Record modal: a recorded draft that differs from the authoritative boundary shows the draft's own value", () => {
  const component = site4Component({
    boundaryVersions: [
      version("cur", "current", SITE_4_GEOMETRY, { createdAt: "2026-01-01", gisArea: serverArea(SITE_4_GEOMETRY, SITE_4_SERVER_HA) }),
      version("draft", "draft", OTHER_GEOMETRY, { createdAt: "2026-03-01", gisArea: serverArea(OTHER_GEOMETRY, OTHER_SERVER_HA) }),
    ],
  });
  const recorded = recordedBoundaryVersionForDisplay(component);
  assert.equal(recorded?.id, "draft");
  assert.deepEqual(recordedBoundaryArea(recorded), { kind: "calculated", areaHa: OTHER_SERVER_HA });
});

test("Record modal: the recorded-boundary selection itself is unchanged", () => {
  const withPending = site4Component({
    boundaryVersions: [
      version("cur", "current", SITE_4_GEOMETRY, { createdAt: "2026-01-01" }),
      version("pending", "pending", OTHER_GEOMETRY, { createdAt: "2026-03-01" }),
    ],
  });
  assert.equal(recordedBoundaryVersionForDisplay(withPending)?.id, "cur", "current is preferred over a pending version (existing rule)");
  const pendingOnly = site4Component({ boundaryVersions: [version("pending", "pending", OTHER_GEOMETRY, { gisArea: serverArea(OTHER_GEOMETRY, OTHER_SERVER_HA) })] });
  assert.deepEqual(recordedBoundaryArea(recordedBoundaryVersionForDisplay(pendingOnly)), { kind: "calculated", areaHa: OTHER_SERVER_HA });
  const draftsNewestFirst = site4Component({
    boundaryVersions: [
      version("d1", "draft", SITE_4_GEOMETRY, { createdAt: "2026-01-01" }),
      version("d2", "draft", OTHER_GEOMETRY, { createdAt: "2026-02-01" }),
    ],
  });
  assert.equal(recordedBoundaryVersionForDisplay(draftsNewestFirst)?.id, "d2");
  assert.equal(recordedBoundaryVersionForDisplay(site4Component()), undefined);
  assert.deepEqual(recordedBoundaryArea(undefined), { kind: "unavailable" });
});

test("A8 missing, invalid, non-finite and unsupported geometry: never 0, never the declared area, never an estimate of invalid input", () => {
  const cases: Array<[string, unknown]> = [
    ["undefined", undefined],
    ["null", null],
    ["no polygons", EMPTY_GEOMETRY],
    ["unsupported type", { type: "Polygon", polygons: SITE_4_GEOMETRY.polygons }],
    ["polygons not an array", { type: "MultiPolygon", polygons: "x" }],
    ["fewer than three points", { type: "MultiPolygon", polygons: [{ exterior: [[118, 9], [118.1, 9]] }] }],
    ["non-finite coordinate", { type: "MultiPolygon", polygons: [{ exterior: [[118, 9], [Number.NaN, 9], [118, 9.1]] }] }],
    ["infinite coordinate", { type: "MultiPolygon", polygons: [{ exterior: [[118, 9], [Infinity, 9], [118, 9.1]] }] }],
    ["out-of-range coordinate", { type: "MultiPolygon", polygons: [{ exterior: [[218, 9], [218.1, 9], [218, 9.1]] }] }],
    ["self-intersecting", { type: "MultiPolygon", polygons: [{ exterior: [[118, 9], [118.1, 9.1], [118.1, 9], [118, 9.1], [118, 9]] }] }],
  ];
  for (const [label, geometry] of cases) {
    assert.deepEqual(resolveDisplayedArea(geometry as MpaSpatialGeometry, undefined, "saved"), { kind: "unavailable" }, `saved ${label}`);
    assert.deepEqual(resolveDisplayedArea(geometry as MpaSpatialGeometry, undefined, "unsaved"), { kind: "unavailable" }, `unsaved ${label}`);
  }
  // A server null (it could not measure the geometry) stays unavailable even when the key matches.
  assert.deepEqual(resolveDisplayedArea(SITE_4_GEOMETRY, serverArea(SITE_4_GEOMETRY, null), "saved"), { kind: "unavailable" });
  // The mapper rejects anything but a finite, non-negative number (or null).
  for (const value of [-0.5, Number.NaN, Number.POSITIVE_INFINITY, "1.0", {}, true]) {
    assert.equal(gisAreaFromApi(value, SITE_4_GEOMETRY), undefined, String(value));
  }
  // A component with a declared area but no usable geometry: "not available", not the declared 6.400 ha.
  const mpa = baseMpa({
    spatialComponents: [site4Component({
      geometry: EMPTY_GEOMETRY,
      declaredAreaHa: SITE_4_DECLARED_HA,
      boundaryVersions: [version("cur", "current", EMPTY_GEOMETRY)],
    })],
  });
  assert.equal(getMpaSpatialComponents(mpa)[0].declaredAreaHa, SITE_4_DECLARED_HA);
  assert.equal(cardAreas(mpa).get("site-4"), undefined);
});

test("A1/A2 identical geometry gives one identical value on the public map, authenticated map, Record modal and Map Editor", () => {
  const publicValue = cardAreas(mapPublicMpa(publicDto(SITE_4_SERVER_HA))).get("2a8b7b69-c853-4135-a2d5-82d11b76cc5e");
  const detail = mapBoundaryDetail(boundaryDto());
  const authenticatedValue = cardAreas(projectMpaWithSpatialData(baseMpa(), [mapSpatialComponent(componentDto)], { "site-4": detail })).get("site-4");
  const recordModal = recordedBoundaryArea(recordedBoundaryVersionForDisplay(site4Component({ boundaryVersions: [detail] })));
  const mapEditorVersion = resolveDisplayedArea(detail.geometry, detail.gisArea, "saved");
  const values = [
    publicValue,
    authenticatedValue,
    recordModal.kind === "calculated" ? recordModal.areaHa : undefined,
    mapEditorVersion.kind === "calculated" ? mapEditorVersion.areaHa : undefined,
  ];
  assert.ok(values.every((value) => value === SITE_4_SERVER_HA), JSON.stringify(values));
  assert.ok(values.every((value) => formatArea(value!) === "6.238"));
});

test("A3/A10 whole-MPA extent: server value only when it measured exactly the drawn current versions", () => {
  const lacson = reference("real: Lacson Reef Marine Sanctuary");
  const lacsonGeometry = geometryFrom((lacson.geometry as { coordinates: number[][][][] }).coordinates);
  const lacsonDetail = { ...version("lacson-v1", "current", lacsonGeometry), spatialComponentId: "lacson", gisArea: serverArea(lacsonGeometry, lacson.postgisAreaHa) };
  const listed = mapBackendMpa({
    id: "mpa-lacson", name: "Lacson Reef Marine Sanctuary", mpa_type: "marine sanctuary", barangay: null, status: "active",
    date_established: null, archived: false, archived_at: null, component_count: 1,
    calculated_extent: { area_ha: lacson.postgisAreaHa, complete: true, boundary_version_ids: ["lacson-v1"] },
  });
  const lacsonComponent = { ...site4Component({ id: "lacson", mpaId: "mpa-lacson", name: "Lacson Reef" }), geometry: EMPTY_GEOMETRY };
  const drawn = projectMpaWithSpatialData(listed, [lacsonComponent], { lacson: lacsonDetail });
  // Single-component MPA: the component card and the whole-MPA figure are the same server value.
  assert.deepEqual(resolveDisplayedExtent(drawn, { allowEstimate: false }), { kind: "calculated", areaHa: lacson.postgisAreaHa });
  assert.equal(cardAreas(drawn).get("lacson"), lacson.postgisAreaHa);
  assert.equal(formatArea(lacson.postgisAreaHa), "21.829");

  // Stale: the server measured another version id -> unavailable, not an estimate.
  const stale = { ...drawn, gisExtent: { ...drawn.gisExtent!, boundaryVersionIds: ["lacson-v0"] } };
  assert.deepEqual(resolveDisplayedExtent(stale, { allowEstimate: true }), { kind: "unavailable" });
  // Incomplete or missing server extent -> unavailable.
  assert.deepEqual(resolveDisplayedExtent({ ...drawn, gisExtent: { areaHa: null, complete: false, boundaryVersionIds: [] } }, { allowEstimate: true }), { kind: "unavailable" });
  assert.deepEqual(resolveDisplayedExtent({ ...drawn, gisExtent: undefined }, { allowEstimate: true }), { kind: "unavailable" });
  // Components not loaded yet -> unavailable (never 0.000).
  assert.deepEqual(resolveDisplayedExtent({ ...listed, spatialComponents: [] }, { allowEstimate: true }), { kind: "unavailable" });

  // Admin display of a pending version: hypothetical -> a labelled estimate only where allowed, never the current-only server value.
  const pendingDisplay = projectMpaWithSpatialData(listed, [lacsonComponent], { lacson: { ...lacsonDetail, id: "lacson-p", status: "pending" } });
  const estimate = resolveDisplayedExtent(pendingDisplay, { allowEstimate: true });
  assert.equal(estimate.kind, "estimate");
  assert.ok(estimate.kind === "estimate" && Math.abs(estimate.areaHa - lacson.postgisAreaHa) <= Math.max(1e-5 * lacson.postgisAreaHa, 1e-6));
  assert.deepEqual(resolveDisplayedExtent(pendingDisplay, { allowEstimate: false }), { kind: "unavailable" });
});

test("guards: saved-geometry display paths read server values through the resolver and never compute or fabricate an area", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const clientArea = /estimateMpaSpatial(Geometry|Component|Extent)AreaHa|estimateGeometryAreaHa|calculateMpaSpatial\w*AreaHa|\barea\(/;
  const section = read("../components/MpaBoundaryComponentsSection.tsx");
  assert.match(section, /resolveDisplayedArea\(component\.geometry, component\.gisArea, "saved"\)/);
  assert.doesNotMatch(section, clientArea);
  assert.match(section, /"Calculated area not available"/);

  const card = read("../components/ManualBoundaryComponentCard.tsx");
  assert.match(card, /recordedBoundaryArea\(recordedBoundary\)/);
  assert.doesNotMatch(card, clientArea);

  const editor = read("../pages/MapEditor.tsx");
  assert.match(editor, /resolveDisplayedArea\(version\.geometry, version\.gisArea, "saved"\)/);
  assert.match(editor, /resolveDisplayedArea\(component\.geometry, component\.gisArea, "saved"\)/);
  assert.doesNotMatch(editor, /AreaHa\([^)]*\)\s*\|\|\s*0\)/);

  for (const path of ["./reportSpatial.ts", "./dashboardReportSelectors.ts", "./boundaryPublication.ts", "../components/BackendSpatialDetails.tsx"]) {
    assert.doesNotMatch(read(path), clientArea, path);
  }

  // The Map Editor / View Map "Spatial components & boundary history" panel: saved-geometry resolver only, every declared and
  // calculated figure formatted, and a history row shows a value only from a version detail loaded for that same version id.
  const panel = read("../components/BackendSpatialDetails.tsx");
  assert.match(panel, /resolveDisplayedArea\(version\.geometry, version\.gisArea, "saved"\)/);
  assert.doesNotMatch(panel, /"unsaved"|allowEstimate/);
  for (const target of ["boundary", "selectedCurrentBoundary", "selectedVersion"]) {
    assert.match(panel, new RegExp(`Calculated GIS area: \\{calculatedAreaText\\(${target}\\)\\}`), target);
  }
  assert.doesNotMatch(panel, /Declared legal area: \{[\w.]+\} ha/, "no unformatted declared area");
  assert.match(panel, /selectedCurrentBoundary\?\.id === version\.boundary_version_id/);
  assert.match(panel, /selectedVersion\?\.id === version\.boundary_version_id/);
  assert.match(panel, /loadedDetail \? calculatedAreaText\(loadedDetail\) : "open version details to load"/);
});

test("MOBILE-01 guards: the phone summary shows each component's own server value and recorded declared area, never the whole-MPA total", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const page = read("../pages/PublicMapViewer.tsx");
  const helper = page.slice(page.indexOf("const componentAreaText"), page.indexOf("const componentTitle"));
  assert.ok(helper.length > 0, "the phone component-area helper exists");
  assert.match(helper, /resolveDisplayedArea\(component\.geometry, component\.gisArea, "saved"\)/);
  assert.match(helper, /"Calculated area not available"/);
  assert.match(helper, /component\.declaredAreaHa !== undefined \?/, "declared shown only when recorded");
  assert.doesNotMatch(helper, /selectedMpa|\.area\b|"unsaved"|estimate/i, "never the whole-MPA figure or a client estimate");
  // the whole-MPA figures are labelled as such, in their own block
  assert.match(page, /<h3 className="text-xs font-medium text-fg-secondary">Whole MPA<\/h3>/);
  // a touch-only zoom size that outranks Leaflet's own ".leaflet-touch .leaflet-bar a"; the fine-pointer (desktop) rule is unchanged
  const css = read("../../styles/spatial.css");
  assert.match(css, /@media \(pointer: coarse\) \{[\s\S]*?\.spatial-workspace \.leaflet-container \.leaflet-control-zoom a \{\s*width: 2\.75rem;/);
  assert.match(css, /\.spatial-workspace \.leaflet-control-zoom a \{\s*width: 2\.25rem;/);
});

test("MOBILE-01 (D) guards: the phone layout keeps controls and the half sheet clear of the measured map credit; the lead reuses the component's own figures", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const workspace = read("../components/spatial/SpatialWorkspace.tsx");
  assert.match(workspace, /querySelector<HTMLElement>\("\.leaflet-control-attribution"\)/, "the credit is measured");
  assert.match(workspace, /\["--spatial-attr-h" as string\]: `\$\{attributionHeight\}px`/, "and exposed to the layout");
  assert.match(workspace, /bottom-\[calc\(var\(--spatial-attribution-offset,var\(--spatial-peek\)\)\+var\(--spatial-attr-h,0px\)\+0\.5rem\)\]/, "one-row controls (and an open Legend) end above the credit");
  assert.match(workspace, /Math\.max\(0, rect\.bottom - window\.innerHeight\)/, "the credit is lifted to the bottom of the visible map when the map runs past the screen");
  assert.match(workspace, /addEventListener\("scroll", schedule, \{ passive: true, capture: true \}\)/, "the lift follows scrolling without blocking map gestures");
  assert.match(read("../components/public/PublicPhoneSheet.tsx"), /calc\(var\(--spatial-map-h,100dvh\)-max\(4\.75rem,3\.75rem\+var\(--spatial-attr-h,0px\)\)\)/, "the half sheet leaves room for the credit");
  const page = read("../pages/PublicMapViewer.tsx");
  const lead = page.slice(page.indexOf("const phoneSummaryLead"), page.indexOf("const phoneSummary = "));
  assert.match(lead, /componentAreaText\(selectedPhoneComponent\)/, "the lead shows exactly the row's figures (server value + recorded declared)");
  assert.doesNotMatch(lead, /selectedMpa\.area|declaredAreaHa|unsaved|estimate/i, "never the whole-MPA total or an estimate");
});
