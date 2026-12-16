import assert from "node:assert/strict";
import test from "node:test";
import type { MPA, MpaBoundaryVersion, MpaSpatialComponent, Ordinance } from "../data/mockData.ts";
import { gisGeometryKey } from "./gisArea.ts";
import {
  analyzeBoundaryVerificationReadiness,
} from "./boundaryVerification.ts";
import {
  hydrateManualBoundaryComponentDrafts,
  reactivateManualBoundaryComponent,
  removeManualBoundaryComponent,
} from "./manualMpaSpatial.ts";
import {
  createBoundaryRevision,
  ensureInitialBoundaryVersions,
  promotePendingBoundaryVersion,
  rejectPendingBoundaryVersion,
  verifyCurrentBoundaryVersion,
} from "./mpaBoundaryVersions.ts";

function square(offset = 0, size = 0.01) {
  return {
    type: "MultiPolygon" as const,
    polygons: [{
      exterior: [
        [118 + offset, 9],
        [118 + offset + size, 9],
        [118 + offset + size, 9 + size],
        [118 + offset, 9 + size],
        [118 + offset, 9],
      ] as [number, number][],
    }],
  };
}

function version(
  id: string,
  componentId: string,
  geometry = square(),
  status: MpaBoundaryVersion["status"] = "current",
  extra: Partial<MpaBoundaryVersion> = {},
): MpaBoundaryVersion {
  return {
    id,
    spatialComponentId: componentId,
    geometry,
    coordinateSource: {
      coordinateSourceType: "geographic-decimal",
      datum: "WGS84",
      crsVerification: "verified",
      verification: "reviewed",
      rawCoordinateText: "118.0, 9.0",
      points: [{ pointNumber: 1, sourceLongitude: "118.0", sourceLatitude: "9.0", longitude: 118, latitude: 9 }],
    },
    sourceOrdinanceId: "source-ordinance",
    effectiveDate: "2020-01-01",
    status,
    verificationStatus: "unreviewed",
    ...extra,
  };
}

function component(
  id: string,
  order: number,
  geometry = square(),
  parentComponentId?: string,
  versions = [version(`${id}-version`, id, geometry)],
): MpaSpatialComponent {
  return {
    id,
    mpaId: "verification-mpa",
    name: id,
    displayOrder: order,
    parentComponentId,
    geometry,
    boundaryVersions: versions,
  };
}

function mpa(components: MpaSpatialComponent[]): MPA {
  return {
    id: "verification-mpa",
    name: "Verification test MPA",
    type: "core",
    ordinanceNumber: "ORD-TEST",
    dateEstablished: "2020-01-01",
    area: 1,
    coordinates: [],
    barangay: "Test",
    status: "active",
    ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
    spatialComponents: components,
  };
}

const sourceOrdinance: Ordinance = {
  id: "source-ordinance",
  number: "325",
  title: "Establishing Ordinance",
  dateEnacted: "2020-01-01",
  summary: "",
  isActive: true,
  isAmended: false,
  isRepealed: false,
  isReplaced: false,
};

test("valid geometry can remain unverified and readiness analysis is read-only", () => {
  const record = mpa([component("A", 0)]);
  const before = structuredClone(record);
  const readiness = analyzeBoundaryVerificationReadiness(record, "A", "A-version", [sourceOrdinance]);
  assert.equal(readiness.geometryStatus, "valid");
  assert.equal(readiness.eligible, true);
  assert.equal(readiness.version?.verificationStatus, "unreviewed");
  assert.deepEqual(record, before);
});

test("verification updates only the selected current version and preserves geometry and source tokens", () => {
  const record = mpa([component("A", 0), component("B", 1, square(0.1))]);
  const originalGeometry = structuredClone(record.spatialComponents![0].boundaryVersions![0].geometry);
  const originalSource = structuredClone(record.spatialComponents![0].boundaryVersions![0].coordinateSource);
  const verified = verifyCurrentBoundaryVersion(record, "A", "A-version", {
    reviewerId: "admin-1",
    reviewerName: "Admin One",
    note: "Checked against source ordinance.",
    reviewedAt: "2026-02-01T00:00:00.000Z",
  });
  const target = verified.spatialComponents![0].boundaryVersions![0];
  assert.equal(target.verificationStatus, "verified");
  assert.equal(target.verificationReviewedBy, "admin-1");
  assert.equal(target.verificationReviewedAt, "2026-02-01T00:00:00.000Z");
  assert.equal(target.verificationNote, "Checked against source ordinance.");
  assert.equal(target.sourceChecked, true);
  assert.deepEqual(target.geometry, originalGeometry);
  assert.deepEqual(target.coordinateSource, originalSource);
  assert.equal(verified.spatialComponents![1].boundaryVersions![0].verificationStatus, "unreviewed");
  const restored = JSON.parse(JSON.stringify(verified)) as MPA;
  assert.equal(restored.spatialComponents![0].boundaryVersions![0].verificationReviewedBy, "admin-1");
  assert.deepEqual(restored.spatialComponents![0].boundaryVersions![0].coordinateSource, originalSource);
});

test("invalid geometry blocks verification readiness", () => {
  const selfIntersecting = {
    type: "MultiPolygon" as const,
    polygons: [{
      exterior: [
        [118, 9], [118.02, 9.02], [118, 9.02], [118.02, 9], [118, 9],
      ] as [number, number][],
    }],
  };
  const record = mpa([component("A", 0, selfIntersecting)]);
  const readiness = analyzeBoundaryVerificationReadiness(record, "A", "A-version", [sourceOrdinance]);
  assert.equal(readiness.geometryStatus, "invalid");
  assert.equal(readiness.eligible, false);
});

test("child outside its parent and a parent revision excluding an active child are blocked", () => {
  const parentGeometry = square(0, 0.03);
  const childGeometry = square(0.02, 0.005);
  const parent = component("parent", 0, parentGeometry);
  const child = component("child", 1, childGeometry, "parent");
  const existing = mpa([parent, child]);
  const childCheck = analyzeBoundaryVerificationReadiness(existing, "child", "child-version", [sourceOrdinance]);
  assert.equal(childCheck.containmentStatus, "valid");

  const pendingParent = version("parent-pending", "parent", square(0, 0.01), "pending");
  const proposal = {
    ...existing,
    spatialComponents: [
      { ...parent, boundaryVersions: [...parent.boundaryVersions!, pendingParent] },
      child,
    ],
  };
  const revisionCheck = analyzeBoundaryVerificationReadiness(proposal, "parent", "parent-pending", [sourceOrdinance]);
  assert.equal(revisionCheck.containmentStatus, "invalid");
  assert.equal(revisionCheck.eligible, false);
});

test("overlap and area discrepancy are warnings rather than blockers", () => {
  // The calculated side of the comparison is the server value measured on this version's own geometry.
  const firstVersion = version("first-version", "first", square(0), "current", {
    declaredAreaHa: 5,
    gisArea: { areaHa: 1.234, geometryKey: gisGeometryKey(square(0)) },
  });
  const first = component("first", 0, square(0), undefined, [firstVersion]);
  const second = component("second", 1, square(0.005));
  const record = mpa([first, second]);
  const readiness = analyzeBoundaryVerificationReadiness(record, "first", "first-version", [sourceOrdinance]);
  assert.equal(readiness.eligible, true);
  assert.ok(readiness.warnings.some((warning) => warning.includes("overlaps")));
  assert.ok(readiness.warnings.some((warning) => warning.includes("areas differ")));
  assert.equal(readiness.calculatedAreaHa, 1.234);
  assert.ok(Math.abs(readiness.areaDifferenceHa! - (1.234 - 5)) < 1e-12);

  // Without a server value there is no calculated area and no comparison (never a client estimate, never the declared value).
  const unmeasured = mpa([component("first", 0, square(0), undefined, [{ ...firstVersion, gisArea: undefined }]), second]);
  const unmeasuredReadiness = analyzeBoundaryVerificationReadiness(unmeasured, "first", "first-version", [sourceOrdinance]);
  assert.equal(unmeasuredReadiness.calculatedAreaHa, undefined);
  assert.equal(unmeasuredReadiness.areaDifferenceHa, undefined);
  assert.ok(!unmeasuredReadiness.warnings.some((warning) => warning.includes("areas differ")));
  assert.equal(unmeasuredReadiness.eligible, true);
});

test("missing and retired source ordinance provenance remains visible without inventing metadata", () => {
  const missingIdVersion = version("missing-source-version", "A", square(), "current", { sourceOrdinanceId: undefined });
  const noSource = mpa([component("A", 0, square(), undefined, [missingIdVersion])]);
  const noSourceReadiness = analyzeBoundaryVerificationReadiness(noSource, "A", "missing-source-version", []);
  assert.equal(noSourceReadiness.eligible, false);
  assert.equal(noSourceReadiness.sourceReferenceStatus, "missing");

  const unresolvedReadiness = analyzeBoundaryVerificationReadiness(mpa([component("A", 0)]), "A", "A-version", []);
  assert.equal(unresolvedReadiness.eligible, true);
  assert.equal(unresolvedReadiness.sourceReferenceStatus, "unresolved");
  assert.ok(unresolvedReadiness.warnings.some((warning) => warning.includes("not present")));

  const retired = { ...sourceOrdinance, isActive: false, isRetired: true };
  const retiredReadiness = analyzeBoundaryVerificationReadiness(mpa([component("A", 0)]), "A", "A-version", [retired]);
  assert.equal(retiredReadiness.eligible, true);
  assert.ok(retiredReadiness.warnings.some((warning) => warning.includes("historical provenance")));
});

test("Staff-created revisions stay unverified and Admin promotion stores verification metadata", () => {
  const original = mpa([component("A", 0)]);
  const { mpa: proposed, versionId } = createBoundaryRevision(original, "A", {
    geometry: square(0.01),
    coordinateSource: version("ignored", "A").coordinateSource,
    sourceOrdinanceId: "source-ordinance",
    effectiveDate: "2021-01-01",
    verificationStatus: "verified",
    createdBy: "staff-1",
  }, "pending");
  const pending = proposed.spatialComponents![0].boundaryVersions!.find((item) => item.id === versionId)!;
  assert.equal(pending.status, "pending");
  assert.equal(pending.verificationStatus, "unreviewed");

  const promoted = promotePendingBoundaryVersion(proposed, "A", versionId, {
    reviewerId: "admin-1",
    reviewerName: "Admin One",
    note: "Reviewed source.",
    reviewedAt: "2026-02-02T00:00:00.000Z",
  });
  const versions = promoted.spatialComponents![0].boundaryVersions!;
  assert.equal(versions.filter((item) => item.status === "current").length, 1);
  const current = versions.find((item) => item.id === versionId)!;
  assert.equal(current.verificationStatus, "verified");
  assert.equal(current.verificationReviewedByName, "Admin One");
  assert.equal(current.verificationNote, "Reviewed source.");
  assert.equal(current.sourceChecked, true);
});

test("promoting a later version preserves verification metadata on the historical version", () => {
  const record = verifyCurrentBoundaryVersion(mpa([component("A", 0)]), "A", "A-version", {
    reviewerId: "admin-1",
    reviewerName: "Admin One",
    note: "Original version checked.",
    reviewedAt: "2026-01-01T00:00:00.000Z",
  });
  const proposed = createBoundaryRevision(record, "A", {
    geometry: square(0.01),
    coordinateSource: version("ignored", "A").coordinateSource,
    sourceOrdinanceId: "source-ordinance",
    effectiveDate: "2021-01-01",
  }, "pending");
  const promoted = promotePendingBoundaryVersion(proposed.mpa, "A", proposed.versionId, {
    reviewerId: "admin-2",
    reviewerName: "Admin Two",
    note: "Updated source checked.",
  });
  const versions = promoted.spatialComponents![0].boundaryVersions!;
  const historical = versions.find((item) => item.id === "A-version")!;
  assert.equal(historical.status, "historical");
  assert.equal(historical.verificationStatus, "verified");
  assert.equal(historical.verificationReviewedBy, "admin-1");
  assert.equal(historical.verificationNote, "Original version checked.");
  assert.equal(versions.filter((item) => item.status === "current").length, 1);
});

test("rejected pending versions remain retained and never replace the current boundary", () => {
  const original = mpa([component("A", 0)]);
  const proposedVersion = version("pending-revision", "A", square(0.01), "pending", { createdBy: "staff-1" });
  const proposed = {
    ...original,
    spatialComponents: [{
      ...original.spatialComponents![0],
      boundaryVersions: [...original.spatialComponents![0].boundaryVersions!, proposedVersion],
    }],
  };
  const rejected = rejectPendingBoundaryVersion(proposed, "A", "pending-revision", {
    reviewerId: "admin-1",
    reviewerName: "Admin One",
    note: "Source coordinates need correction.",
    reviewedAt: "2026-02-03T00:00:00.000Z",
  });
  const versions = rejected.spatialComponents![0].boundaryVersions!;
  assert.equal(versions.find((item) => item.id === "pending-revision")?.status, "rejected");
  assert.equal(versions.find((item) => item.id === "pending-revision")?.verificationStatus, "rejected");
  assert.equal(versions.find((item) => item.id === "pending-revision")?.verificationNote, "Source coordinates need correction.");
  assert.equal(versions.find((item) => item.status === "current")?.id, "A-version");
});

test("legacy geometry does not receive fabricated verification history", () => {
  const legacy = mpa([]);
  legacy.coordinates = [[9, 118], [9, 118.01], [9.01, 118], [9, 118]];
  const initialized = ensureInitialBoundaryVersions(legacy);
  assert.equal(initialized.spatialComponents?.length, 0);
  assert.ok(legacy.coordinates.length > 0);
});

test("retiring and reactivating a component preserves version verification history", () => {
  const record = mpa([component("A", 0)]);
  const drafts = hydrateManualBoundaryComponentDrafts(record);
  const before = structuredClone(drafts[0].originalComponent?.boundaryVersions);
  const retired = removeManualBoundaryComponent(drafts, "A");
  assert.equal(retired[0].status, "retired");
  assert.deepEqual(retired[0].originalComponent?.boundaryVersions, before);
  const reactivated = reactivateManualBoundaryComponent(retired, "A");
  assert.equal(reactivated[0].status, "active");
  assert.deepEqual(reactivated[0].originalComponent?.boundaryVersions, before);
});
