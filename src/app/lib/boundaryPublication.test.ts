import assert from "node:assert/strict";
import test from "node:test";
import type { MPA, MpaBoundaryVersion, MpaSpatialComponent } from "../data/mockData.ts";
import {
  projectMpaToPublishedBoundary,
  resolvePublishedBoundaryVersion,
} from "./boundaryPublication.ts";
import { resolveDisplayedArea } from "./displayedArea.ts";
import { gisGeometryKey } from "./gisArea.ts";
import {
  getMpaSpatialComponents,
  validateMpaSpatialGeometry,
} from "./mpaSpatialComponents.ts";
import { getPublicMpaProjections } from "./publicOrdinanceView.ts";

const firstGeometry = {
  type: "MultiPolygon" as const,
  polygons: [{ exterior: [[118, 9], [118.01, 9], [118, 9.01], [118, 9]] as [number, number][] }],
};
const secondGeometry = {
  type: "MultiPolygon" as const,
  polygons: [{ exterior: [[119, 9], [119.02, 9], [119, 9.02], [119, 9]] as [number, number][] }],
};

function version(
  id: string,
  geometry: typeof firstGeometry,
  status: MpaBoundaryVersion["status"],
  verificationStatus?: MpaBoundaryVersion["verificationStatus"],
  createdAt = id,
): MpaBoundaryVersion {
  return { id, spatialComponentId: "component-a", geometry, status, verificationStatus, createdAt };
}

function component(versions?: MpaBoundaryVersion[], verificationStatus?: MpaSpatialComponent["verificationStatus"]): MpaSpatialComponent {
  return {
    id: "component-a",
    mpaId: "mpa-a",
    displayOrder: 0,
    geometry: secondGeometry,
    verificationStatus,
    boundaryVersions: versions,
  };
}

function mpa(components: MpaSpatialComponent[], status: MPA["status"] = "active"): MPA {
  return {
    id: "mpa-a",
    name: "Publication test MPA",
    type: "core",
    ordinanceNumber: "TEST",
    dateEstablished: "2020-01-01",
    area: 123,
    coordinates: [[9, 119], [9, 119.02], [9.02, 119]],
    barangay: "Test",
    status,
    ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
    spatialComponents: components,
  };
}

test("verified current boundary is eligible for public publication", () => {
  const resolved = resolvePublishedBoundaryVersion(component([
    version("v1", firstGeometry, "current", "verified"),
  ]));
  assert.equal(resolved.source, "current");
  assert.equal(resolved.verificationState, "verified");
  assert.deepEqual(resolved.geometry, firstGeometry);
});

test("pending and rejected boundary versions are never public", () => {
  for (const status of ["pending", "rejected"] as const) {
    const resolved = resolvePublishedBoundaryVersion(component([
      version("v1", firstGeometry, status, status === "rejected" ? "rejected" : "unreviewed"),
    ]));
    assert.equal(resolved.geometry, undefined);
  }
});

test("explicitly unverified current geometry is distinct from legacy unknown", () => {
  const explicit = resolvePublishedBoundaryVersion(component([
    version("new", secondGeometry, "current", "unreviewed"),
  ]));
  const legacy = resolvePublishedBoundaryVersion(component([
    version("old", firstGeometry, "current"),
  ]));
  assert.equal(explicit.verificationState, "explicitly-unverified");
  assert.equal(explicit.geometry, undefined);
  assert.equal(legacy.verificationState, "legacy-unknown");
  assert.deepEqual(legacy.geometry, firstGeometry);
});

test("invalid current geometry falls back to the last usable published version", () => {
  const invalidGeometry = {
    type: "MultiPolygon" as const,
    polygons: [{ exterior: [[118, 9], [118.01, 9], [118, 9]] as [number, number][] }],
  };
  const resolved = resolvePublishedBoundaryVersion(component([
    version("v2", firstGeometry, "historical", "verified", "2024"),
    version("v3", invalidGeometry, "current", "verified", "2025"),
  ]));
  assert.equal(resolved.version?.id, "v2");
  assert.equal(resolved.source, "historical-fallback");
});

test("unverified current falls back to the last eligible historical boundary", () => {
  const resolved = resolvePublishedBoundaryVersion(component([
    version("v2", firstGeometry, "historical", "verified", "2024"),
    version("v3", secondGeometry, "current", "unreviewed", "2025"),
  ]));
  assert.equal(resolved.version?.id, "v2");
  assert.equal(resolved.source, "historical-fallback");
  assert.deepEqual(resolved.geometry, firstGeometry);
});

test("a verified revision takes publication precedence over verified history", () => {
  const resolved = resolvePublishedBoundaryVersion(component([
    version("v2", firstGeometry, "historical", "verified", "2024"),
    version("v3", secondGeometry, "current", "verified", "2025"),
  ]));
  assert.equal(resolved.version?.id, "v3");
  assert.equal(resolved.source, "current");
});

test("rejected revision keeps the prior verified publication and no-candidate returns unavailable", () => {
  const fallback = resolvePublishedBoundaryVersion(component([
    version("v2", firstGeometry, "historical", "verified", "2024"),
    version("v3", secondGeometry, "rejected", "rejected", "2025"),
  ]));
  const noCandidate = resolvePublishedBoundaryVersion(component([
    version("v3", secondGeometry, "current", "unreviewed"),
  ]));
  assert.equal(fallback.version?.id, "v2");
  assert.equal(noCandidate.geometry, undefined);
});

/** A version carrying its own server-measured area (keyed to its geometry). */
const measured = (item: MpaBoundaryVersion, areaHa: number): MpaBoundaryVersion => ({
  ...item,
  gisArea: { areaHa, geometryKey: gisGeometryKey(item.geometry) },
});
const shownArea = (component: MpaSpatialComponent) => resolveDisplayedArea(component.geometry, component.gisArea, "saved");

test("public projection uses the same published geometry for component rendering and area", () => {
  const source = mpa([component([
    measured(version("v2", firstGeometry, "historical", "verified", "2024"), 12.5),
    measured(version("v3", secondGeometry, "current", "unreviewed", "2025"), 48.25),
  ])]);
  const published = projectMpaToPublishedBoundary(source)!;
  const publishedComponent = published.spatialComponents![0];
  assert.deepEqual(publishedComponent.geometry, firstGeometry);
  // The component shows the server value of the geometry it draws (the historical fallback), never the current version's.
  assert.deepEqual(shownArea(publishedComponent), { kind: "calculated", areaHa: 12.5 });
  // The incoming whole-MPA area described other geometry, so it is not reused (and not re-estimated).
  assert.ok(Number.isNaN(published.area));
  assert.equal(source.spatialComponents![0].boundaryVersions![1].status, "current");
});

test("public area updates when a new current version is verified", () => {
  const published = projectMpaToPublishedBoundary(mpa([component([
    measured(version("v2", firstGeometry, "historical", "verified", "2024"), 12.5),
    measured(version("v3", secondGeometry, "current", "verified", "2025"), 48.25),
  ])]))!;
  assert.deepEqual(published.spatialComponents![0].geometry, secondGeometry);
  assert.deepEqual(shownArea(published.spatialComponents![0]), { kind: "calculated", areaHa: 48.25 });
});

test("archived MPA and retired components remain excluded", () => {
  const verified = component([version("v1", firstGeometry, "current", "verified")]);
  assert.equal(projectMpaToPublishedBoundary(mpa([verified], "archived")), undefined);
  assert.deepEqual(projectMpaToPublishedBoundary(mpa([{ ...verified, status: "retired" }]))?.spatialComponents, []);
});

test("reactivated MPA restores its eligible public boundary", () => {
  const restored = projectMpaToPublishedBoundary(mpa([
    component([version("v1", firstGeometry, "current", "verified")]),
  ], "active"));
  assert.deepEqual(restored?.spatialComponents?.[0].geometry, firstGeometry);
});

test("legacy MPA geometry remains public without fabricated verification metadata", () => {
  const legacy = mpa([]);
  delete legacy.spatialComponents;
  const projected = projectMpaToPublishedBoundary(legacy)!;
  assert.equal(projected.spatialComponents, undefined);
  assert.equal(projected.area, legacy.area);
  assert.equal(validateMpaSpatialGeometry(getMpaSpatialComponents(projected)[0].geometry).length, 0);
});

test("legacy explicit component retains unknown verification state without creating history", () => {
  const legacyComponent = component();
  delete legacyComponent.boundaryVersions;
  const source = mpa([legacyComponent]);
  const projected = projectMpaToPublishedBoundary(source)!;
  assert.equal(projected.spatialComponents?.[0].verificationStatus, undefined);
  assert.equal(projected.spatialComponents?.[0].boundaryVersions, undefined);
  assert.equal(source.spatialComponents?.[0].boundaryVersions, undefined);
});

test("explicitly unverified geometry without an eligible predecessor has no public polygon", () => {
  const projected = projectMpaToPublishedBoundary(mpa([
    component([version("v1", firstGeometry, "current", "unreviewed")]),
  ]))!;
  assert.equal(projected.spatialComponents?.length, 0);
  assert.equal(Number.isNaN(projected.area), true);
  assert.notEqual(validateMpaSpatialGeometry(getMpaSpatialComponents(projected)[0].geometry).length, 0);
});

test("public MPA selection excludes unavailable and archived boundaries", () => {
  const resolved = getPublicMpaProjections([
    mpa([component([version("v1", firstGeometry, "current", "verified")])]),
    mpa([component([version("v1", secondGeometry, "current", "unreviewed")])]),
    mpa([component([version("v1", firstGeometry, "current", "verified")])], "archived"),
  ]);
  assert.equal(resolved.length, 1);
  assert.deepEqual(resolved[0].spatialComponents?.[0].geometry, firstGeometry);
});
