import assert from "node:assert/strict";
import test from "node:test";
import type { MPA, MpaSpatialComponent } from "../data/mockData.ts";
import {
  createBoundaryRevision,
  ensureInitialBoundaryVersions,
  getBoundaryRevisionPreviewMpa,
  promotePendingBoundaryVersion,
  rejectPendingBoundaryVersion,
  validateBoundaryVersions,
  withCurrentGeometryProjection,
} from "./mpaBoundaryVersions.ts";
import {
  estimateMpaSpatialComponentAreaHa,
  estimateMpaSpatialExtentAreaHa,
  getMpaCompatiblePolygonArrays,
} from "./mpaSpatialComponents.ts";
import {
  buildMpaSpatialComponent,
  evaluateManualBoundaryComponent,
  hydrateManualBoundaryComponentDrafts,
} from "./manualMpaSpatial.ts";

function component(id: string, order: number, offset = 0, parentComponentId?: string): MpaSpatialComponent {
  return {
    id,
    mpaId: "mpa-version-test",
    name: id,
    parentComponentId,
    displayOrder: order,
    geometry: {
      type: "MultiPolygon",
      polygons: [{
        exterior: [
          [118 + offset, 9], [118.01 + offset, 9], [118 + offset, 9.01], [118 + offset, 9],
        ],
      }],
    },
    gisArea: { areaHa: order + 2, geometryKey: "stored-geometry" },
    declaredAreaHa: order + 3,
    sourceOrdinanceId: "ordinance-establishing",
    coordinateSource: {
      coordinateSourceType: "geographic-decimal",
      crsVerification: "verified",
      verification: "reviewed",
      points: [{ pointNumber: 1, sourceLongitude: "118", sourceLatitude: "9", longitude: 118, latitude: 9 }],
    },
    verificationStatus: "verified",
  };
}

function mpa(components: MpaSpatialComponent[]): MPA {
  return {
    id: "mpa-version-test",
    name: "Version test MPA",
    type: "core",
    ordinanceNumber: "ORD-TEST",
    dateEstablished: "2020-01-01",
    area: 10,
    coordinates: [],
    barangay: "Test",
    status: "active",
    ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
    spatialComponents: components,
  };
}

function revisionInput(sourceOrdinanceId = "ordinance-revising", offset = 0.02) {
  const updated = component("unused", 0, offset);
  return {
    geometry: updated.geometry,
    coordinateSource: {
      ...updated.coordinateSource!,
      coordinateSourceType: "projected-xy" as const,
      epsgCode: "32651",
    },
    declaredAreaHa: 5,
    sourceOrdinanceId,
    effectiveDate: "2026-01-01",
    verificationStatus: "reviewed" as const,
    createdBy: "admin-1",
  };
}

test("new mapped components receive one initial current version", () => {
  const result = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  assert.equal(result.spatialComponents?.[0].boundaryVersions?.length, 1);
  assert.equal(result.spatialComponents?.[0].boundaryVersions?.[0].status, "current");
});

test("a revision gets a new version ID and preserves the stable component ID", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const result = createBoundaryRevision(initialized, "A", revisionInput(), "current");
  assert.equal(result.mpa.spatialComponents?.[0].id, "A");
  assert.notEqual(result.versionId, initialized.spatialComponents?.[0].boundaryVersions?.[0].id);
});

test("Admin revision makes the old version historical and leaves one current version", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const result = createBoundaryRevision(initialized, "A", revisionInput(), "current");
  const versions = result.mpa.spatialComponents?.[0].boundaryVersions || [];
  assert.deepEqual(versions.map((version) => version.status), ["historical", "current"]);
  assert.deepEqual(validateBoundaryVersions(result.mpa.spatialComponents || []), []);
});

test("revision changes only the selected component and preserves siblings", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0), component("B", 1, 0.1)]));
  const before = structuredClone(initialized.spatialComponents?.[1]);
  const result = createBoundaryRevision(initialized, "A", revisionInput(), "current");
  assert.deepEqual(result.mpa.spatialComponents?.[1], before);
});

test("revising a child component does not change the MPA top-level extent", () => {
  const reserve = component("reserve", 0);
  reserve.geometry.polygons[0].exterior = [
    [118, 9], [119, 9], [119, 10], [118, 10], [118, 9],
  ];
  const initialized = ensureInitialBoundaryVersions(mpa([
    reserve,
    component("sanctuary", 1, 0.1, "reserve"),
  ]));
  const result = createBoundaryRevision(initialized, "sanctuary", revisionInput(), "current");
  assert.equal(result.mpa.area, initialized.area);
  assert.deepEqual(result.mpa.spatialComponents?.[0], initialized.spatialComponents?.[0]);
});

test("revising a top-level component recalculates the extent and compatibility projection", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const result = createBoundaryRevision(initialized, "A", revisionInput(), "current");
  // A local projection never carries a stored total: whole-MPA areas come from the server or a labelled estimate at display time.
  assert.ok(Number.isNaN(result.mpa.area));
  const before = estimateMpaSpatialExtentAreaHa(initialized.spatialComponents || []);
  const after = estimateMpaSpatialExtentAreaHa(result.mpa.spatialComponents || []);
  assert.ok(before !== undefined && after !== undefined && before !== after);
  assert.equal(result.mpa.coordinates[0][0], 9);
  assert.equal(result.mpa.coordinates[0][1], 118.02);
});

test("coordinate provenance remains independent per boundary version", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const originalSource = structuredClone(initialized.spatialComponents?.[0].boundaryVersions?.[0].coordinateSource);
  const result = createBoundaryRevision(initialized, "A", revisionInput(), "current");
  const versions = result.mpa.spatialComponents?.[0].boundaryVersions || [];
  assert.deepEqual(versions[0].coordinateSource, originalSource);
  assert.equal(versions[1].coordinateSource?.coordinateSourceType, "projected-xy");
});

test("revision ordinance does not replace the component establishing ordinance", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const result = createBoundaryRevision(initialized, "A", revisionInput("ordinance-revising"), "current");
  assert.equal(result.mpa.spatialComponents?.[0].sourceOrdinanceId, "ordinance-establishing");
  assert.equal(result.mpa.spatialComponents?.[0].boundaryVersions?.[1].sourceOrdinanceId, "ordinance-revising");
});

test("Edit Record requires an explicit correction marker to update current geometry in place", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const hydrated = hydrateManualBoundaryComponentDrafts(initialized)[0];
  const coordinateRows = [
    { ...hydrated.coordinateRows[0], longitude: "118", latitude: "9" },
    { ...hydrated.coordinateRows[1], longitude: "118.02", latitude: "9" },
    { ...hydrated.coordinateRows[2], longitude: "118", latitude: "9.01" },
  ];
  const edited = { ...hydrated, coordinateRows };
  const evaluate = (draft: typeof edited) => evaluateManualBoundaryComponent(draft);
  assert.match(evaluate(edited).error || "", /boundary revision/i);

  const corrected = buildMpaSpatialComponent(
    evaluate({ ...edited, isCurrentVersionCorrection: true }),
    initialized.id,
  );
  assert.equal(corrected.boundaryVersions?.length, 1);
  assert.equal(corrected.boundaryVersions?.[0].status, "current");
  assert.equal(corrected.geometry.polygons[0].exterior[1][0], 118.02);
});

test("Staff pending revision does not replace the current boundary before approval", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const result = createBoundaryRevision(initialized, "A", revisionInput(), "pending");
  const versions = result.mpa.spatialComponents?.[0].boundaryVersions || [];
  assert.deepEqual(versions.map((version) => version.status), ["current", "pending"]);
  assert.deepEqual(result.mpa.spatialComponents?.[0].geometry, initialized.spatialComponents?.[0].geometry);
  assert.deepEqual(validateBoundaryVersions(result.mpa.spatialComponents || []), []);
});

test("pending revision preview uses proposed geometry without changing persisted MPA state", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const pending = createBoundaryRevision(initialized, "A", revisionInput(), "pending");
  const preview = getBoundaryRevisionPreviewMpa(pending.mpa, "A", pending.versionId);
  assert.ok(preview);
  assert.equal(preview.coordinates[0][1], 118.02);
  assert.deepEqual(pending.mpa.coordinates, initialized.coordinates);
  assert.deepEqual(pending.mpa.spatialComponents?.[0].boundaryVersions?.map((version) => version.status), ["current", "pending"]);
});

test("Staff approval atomically promotes pending and demotes the prior current version", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const pending = createBoundaryRevision(initialized, "A", revisionInput(), "pending");
  const approved = promotePendingBoundaryVersion(pending.mpa, "A", pending.versionId);
  assert.deepEqual(approved.spatialComponents?.[0].boundaryVersions?.map((version) => version.status), ["historical", "current"]);
  assert.deepEqual(approved.spatialComponents?.[0].geometry, revisionInput().geometry);
  assert.deepEqual(validateBoundaryVersions(approved.spatialComponents || []), []);
});

test("Staff rejection retains the old current and marks the revision rejected", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const pending = createBoundaryRevision(initialized, "A", revisionInput(), "pending");
  const rejected = rejectPendingBoundaryVersion(pending.mpa, "A", pending.versionId);
  assert.deepEqual(rejected.spatialComponents?.[0].boundaryVersions?.map((version) => version.status), ["current", "rejected"]);
  assert.deepEqual(rejected.spatialComponents?.[0].geometry, initialized.spatialComponents?.[0].geometry);
});

test("legacy components remain readable and are not migrated until save", () => {
  const legacyMpa = mpa([component("A", 0)]);
  assert.equal(legacyMpa.spatialComponents?.[0].boundaryVersions, undefined);
  const saved = ensureInitialBoundaryVersions(legacyMpa);
  assert.equal(saved.spatialComponents?.[0].boundaryVersions?.[0].status, "current");
  assert.equal(legacyMpa.spatialComponents?.[0].boundaryVersions, undefined);
});

test("initial history uses the saved geometry and metadata as migration-on-save", () => {
  const original = component("A", 0);
  const saved = ensureInitialBoundaryVersions(mpa([original]));
  const version = saved.spatialComponents?.[0].boundaryVersions?.[0];
  assert.deepEqual(version?.geometry, original.geometry);
  assert.deepEqual(version?.coordinateSource, original.coordinateSource);
  assert.deepEqual(version?.gisArea, original.gisArea);
  assert.equal(version?.declaredAreaHa, original.declaredAreaHa);
  assert.equal(version?.sourceOrdinanceId, original.sourceOrdinanceId);
});

test("legacy map projection uses only current versions and excludes historical geometry", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const originalCoordinates = structuredClone(initialized.coordinates);
  const result = createBoundaryRevision(initialized, "A", revisionInput(), "current");
  assert.notDeepEqual(result.mpa.coordinates, originalCoordinates);
  assert.equal(result.mpa.coordinates[0][1], 118.02);
});

test("public-map compatible geometry renders only the current boundary version", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const result = createBoundaryRevision(initialized, "A", revisionInput(), "current");
  const rings = getMpaCompatiblePolygonArrays(result.mpa);
  assert.equal(rings.length, 1);
  assert.equal(rings[0][0][1], 118.02);
  assert.notEqual(rings[0][0][1], 118);
});

test("revisions preserve multi-polygon and hole topology", () => {
  const complex = component("A", 0);
  complex.geometry.polygons[0].holes = [[
    [118.002, 9.002], [118.003, 9.002], [118.002, 9.003], [118.002, 9.002],
  ]];
  complex.geometry.polygons.push({
    exterior: [[118.2, 9], [118.21, 9], [118.2, 9.01], [118.2, 9]],
  });
  const initialized = ensureInitialBoundaryVersions(mpa([complex]));
  const result = createBoundaryRevision(initialized, "A", {
    ...revisionInput(),
    geometry: complex.geometry,
  }, "current");
  assert.equal(result.mpa.spatialComponents?.[0].geometry.polygons.length, 2);
  assert.equal(result.mpa.spatialComponents?.[0].geometry.polygons[0].holes?.length, 1);
});

test("a component cannot acquire a second pending revision", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const pending = createBoundaryRevision(initialized, "A", revisionInput(), "pending");
  assert.throws(
    () => createBoundaryRevision(pending.mpa, "A", revisionInput("another-ordinance"), "pending"),
    /already has a pending/,
  );
});

test("a legal boundary revision cannot be saved without its supporting ordinance", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  assert.throws(
    () => createBoundaryRevision(initialized, "A", revisionInput(""), "current"),
    /ordinance supporting/,
  );
});

test("invalid boundary geometry cannot be saved as a current revision", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("A", 0)]));
  const invalid = revisionInput();
  invalid.geometry.polygons[0].exterior = [
    [118, 9], [119, 10], [118, 10], [119, 9], [118, 9],
  ];
  assert.throws(() => createBoundaryRevision(initialized, "A", invalid, "current"), /invalid/i);
});

test("an unavailable union does not reuse a stale MPA area", () => {
  const invalid = component("invalid", 0);
  invalid.geometry.polygons[0].exterior = [
    [118, 9], [119, 10], [118, 10], [119, 9], [118, 9],
  ];
  const projected = withCurrentGeometryProjection(mpa([invalid]), [invalid]);
  assert.equal(Number.isNaN(projected.area), true);
});

test("explicit components without boundary history project the union extent without creating history", () => {
  const first = component("first", 0);
  first.geometry.polygons[0].exterior = [
    [118, 9], [118.1, 9], [118.1, 9.1], [118, 9.1], [118, 9],
  ];
  const second = component("second", 1);
  second.geometry.polygons[0].exterior = [
    [118.05, 9], [118.15, 9], [118.15, 9.1], [118.05, 9.1], [118.05, 9],
  ];
  const original = mpa([first, second]);
  const projected = withCurrentGeometryProjection(original, original.spatialComponents || []);
  const summedAreas = (estimateMpaSpatialComponentAreaHa(first) || 0)
    + (estimateMpaSpatialComponentAreaHa(second) || 0);
  // Overlap is counted once (union), and the projection itself stores no total.
  assert.ok(Number.isNaN(projected.area));
  assert.ok(estimateMpaSpatialExtentAreaHa(projected.spatialComponents || [])! < summedAreas);
  assert.ok(projected.spatialComponents?.every((item) => item.boundaryVersions === undefined));
  assert.ok(original.spatialComponents?.every((item) => item.boundaryVersions === undefined));
});
