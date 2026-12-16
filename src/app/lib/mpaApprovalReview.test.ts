import assert from "node:assert/strict";
import test from "node:test";
import type { MPA, MpaSpatialComponent } from "../data/mockData.ts";
import { getMpaSpatialApprovalReview } from "./mpaApprovalReview.ts";
import { ensureInitialBoundaryVersions, createBoundaryRevision, rejectPendingBoundaryVersion } from "./mpaBoundaryVersions.ts";
import { gisGeometryKey } from "./gisArea.ts";

/** Attaches a server-measured area to the component's present geometry (as the API mappers do). */
const measured = (item: MpaSpatialComponent, areaHa: number): MpaSpatialComponent => ({
  ...item,
  gisArea: { areaHa, geometryKey: gisGeometryKey(item.geometry) },
});

function component(
  id: string,
  offset: number,
  parentComponentId?: string,
  sourceOrdinanceId = "ordinance-establishing",
): MpaSpatialComponent {
  return {
    id,
    mpaId: "mpa-review-test",
    name: id === "child" ? "Sanctuary B" : "Overall Reserve",
    parentComponentId,
    displayOrder: id === "child" ? 1 : 0,
    sourceOrdinanceId,
    geometry: {
      type: "MultiPolygon",
      polygons: [{
        exterior: [
          [118 + offset, 9], [118.01 + offset, 9], [118 + offset, 9.01], [118 + offset, 9],
        ],
      }],
    },
    coordinateSource: {
      coordinateSourceType: "geographic-decimal",
      crsVerification: "verified",
      verification: "reviewed",
      rawCoordinateText: `current source ${id}`,
      points: [],
    },
  };
}

function mpa(components: MpaSpatialComponent[]): MPA {
  return {
    id: "mpa-review-test",
    name: "Review Test MPA",
    type: "core",
    ordinanceNumber: "ORD-TEST",
    dateEstablished: "2020-01-01",
    area: 0,
    coordinates: [],
    barangay: "Test",
    status: "active",
    ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
    spatialComponents: components,
  };
}

function request(
  proposed: MPA,
  previous: MPA,
  boundaryRevision?: { componentId: string; versionId: string; previousCurrentVersionId?: string },
) {
  return {
    id: "request-1",
    action: "update" as const,
    mpa: proposed,
    previousMpa: previous,
    status: "pending" as const,
    submittedBy: "staff",
    submittedByName: "Staff",
    submittedAt: "2026-01-01T00:00:00.000Z",
    boundaryRevision,
  };
}

function revision(
  original: MPA,
  componentId: string,
  offset: number,
  parentComponentId?: string,
) {
  const proposedGeometry = component(componentId, offset, parentComponentId).geometry;
  proposedGeometry.polygons[0].exterior = [
    [118 + offset, 9], [118.02 + offset, 9], [118 + offset, 9.02], [118 + offset, 9],
  ];
  const result = createBoundaryRevision(original, componentId, {
    geometry: proposedGeometry,
    coordinateSource: {
      coordinateSourceType: "projected-xy",
      epsgCode: "32651",
      crsVerification: "verified",
      verification: "reviewed",
      rawCoordinateText: "proposed source",
      points: [],
    },
    sourceOrdinanceId: "ordinance-revision",
    effectiveDate: "2026-05-01",
  }, "pending");
  const target = result.mpa.spatialComponents?.find((item) => item.id === componentId);
  const baseline = original.spatialComponents?.find((item) => item.id === componentId)
    ?.boundaryVersions?.find((version) => version.status === "current");
  return {
    proposed: result.mpa,
    request: request(result.mpa, original, {
      componentId,
      versionId: result.versionId,
      previousCurrentVersionId: baseline?.id,
    }),
    target,
  };
}

test("child revision compares actual current and proposed component areas and keeps MPA extent unchanged", () => {
  const reserve = component("reserve", 0);
  reserve.geometry.polygons[0].exterior = [
    [118, 9], [119, 9], [119, 10], [118, 10], [118, 9],
  ];
  const original = ensureInitialBoundaryVersions(mpa([
    measured(reserve, 12_000),
    measured(component("child", 0.1, "reserve"), 61.5),
  ]));
  const submitted = revision(original, "child", 0.2, "reserve");
  const review = getMpaSpatialApprovalReview(submitted.request, original);
  const change = review.changes[0];
  // Current: the server value of the approved version. Proposed (not yet saved by a server): a labelled estimate.
  assert.equal(change.currentAreaHa, 61.5);
  assert.equal(change.proposedAreaKind, "estimate");
  assert.ok(change.proposedAreaHa !== undefined && change.proposedAreaHa > 0);
  // An estimate is never subtracted from a server value.
  assert.equal(change.areaDifferenceHa, undefined);
  assert.equal(change.currentExtentHa, change.proposedExtentHa);
  assert.equal(change.parentComponentName, "Overall Reserve");
  assert.equal(review.canApprove, true);
});

test("parent boundary revision is blocked when it would leave an active child outside", () => {
  const reserve = component("reserve", 0);
  reserve.geometry.polygons[0].exterior = [
    [118, 9], [119, 9], [119, 10], [118, 10], [118, 9],
  ];
  const original = ensureInitialBoundaryVersions(mpa([
    reserve,
    component("child", 0.1, "reserve"),
  ]));
  const reducedParent = component("reserve", 0);
  reducedParent.geometry.polygons[0].exterior = [
    [118, 9], [118.05, 9], [118.05, 9.05], [118, 9.05], [118, 9],
  ];
  const pending = createBoundaryRevision(original, "reserve", {
    geometry: reducedParent.geometry,
    sourceOrdinanceId: "ordinance-revision",
    effectiveDate: "2026-06-01",
  }, "pending");
  const baseline = original.spatialComponents?.[0].boundaryVersions?.find((version) => version.status === "current");
  const review = getMpaSpatialApprovalReview(request(pending.mpa, original, {
    componentId: "reserve",
    versionId: pending.versionId,
    previousCurrentVersionId: baseline?.id,
  }), original);
  assert.equal(review.canApprove, false);
  assert.ok(review.blockingReasons.some((reason) => /extends outside/i.test(reason)));
});

test("proposed geometry is read from the request payload, not the persisted MPA", () => {
  const original = ensureInitialBoundaryVersions(mpa([component("reserve", 0)]));
  const submitted = revision(original, "reserve", 0.2);
  const review = getMpaSpatialApprovalReview(submitted.request, original);
  assert.deepEqual(review.changes[0].proposedBoundary?.geometry, submitted.target?.boundaryVersions?.find((item) => item.status === "pending")?.geometry);
  assert.notDeepEqual(review.changes[0].proposedBoundary?.geometry, original.spatialComponents?.[0].geometry);
});

test("current geometry comes from its current approved version", () => {
  const original = ensureInitialBoundaryVersions(mpa([component("reserve", 0)]));
  const submitted = revision(original, "reserve", 0.2);
  const deliberatelyStaleProjection = {
    ...original,
    spatialComponents: original.spatialComponents?.map((item) => ({
      ...item,
      geometry: component("reserve", 0.4).geometry,
    })),
  };
  const review = getMpaSpatialApprovalReview(submitted.request, deliberatelyStaleProjection);
  assert.deepEqual(review.changes[0].currentBoundary?.geometry, original.spatialComponents?.[0].boundaryVersions?.find((item) => item.status === "current")?.geometry);
});

test("top-level revision reports a recalculated proposed MPA extent", () => {
  const original = ensureInitialBoundaryVersions(mpa([component("reserve", 0)]));
  const submitted = revision(original, "reserve", 0.2);
  const review = getMpaSpatialApprovalReview(submitted.request, original);
  const change = review.changes[0];
  assert.equal(change.isTopLevel, true);
  assert.notEqual(change.currentExtentHa, change.proposedExtentHa);
  assert.equal(change.proposedAreaHa, change.proposedExtentHa);
});

test("component counts preserve MultiPolygon parts and hole topology", () => {
  const original = ensureInitialBoundaryVersions(mpa([component("reserve", 0)]));
  const complicated = component("reserve", 0.2);
  complicated.geometry.polygons[0].holes = [[
    [118.204, 9.002], [118.205, 9.002], [118.204, 9.003], [118.204, 9.002],
  ]];
  complicated.geometry.polygons.push({
    exterior: [[118.3, 9], [118.31, 9], [118.3, 9.01], [118.3, 9]],
  });
  const revised = createBoundaryRevision(original, "reserve", {
    geometry: complicated.geometry,
    sourceOrdinanceId: "ordinance-revision",
    effectiveDate: "2026-05-01",
  }, "pending");
  const currentId = original.spatialComponents?.[0].boundaryVersions?.[0].id;
  const review = getMpaSpatialApprovalReview(request(revised.mpa, original, {
    componentId: "reserve",
    versionId: revised.versionId,
    previousCurrentVersionId: currentId,
  }), original);
  assert.deepEqual(review.changes[0].proposedCounts, {
    polygonParts: 2,
    exteriorVertices: 6,
    holes: 1,
  });
  assert.equal(review.changes[0].proposedBoundary?.geometry.polygons[0].holes?.length, 1);
});

test("current and proposed provenance and revision ordinance remain separate", () => {
  const initialized = ensureInitialBoundaryVersions(mpa([component("reserve", 0)]));
  const original = {
    ...initialized,
    spatialComponents: initialized.spatialComponents?.map((item) => ({
      ...item,
      boundaryVersions: item.boundaryVersions?.map((version) => ({
        ...version,
        sourceOrdinanceId: "ordinance-current-boundary",
        coordinateSource: { ...version.coordinateSource!, rawCoordinateText: "current source reserve" },
      })),
    })),
  };
  const submitted = revision(original, "reserve", 0.2);
  const change = getMpaSpatialApprovalReview(submitted.request, original).changes[0];
  assert.equal(change.currentBoundary?.coordinateSource?.rawCoordinateText, "current source reserve");
  assert.equal(change.proposedBoundary?.coordinateSource?.rawCoordinateText, "proposed source");
  assert.equal(change.establishingOrdinanceId, "ordinance-establishing");
  assert.equal(change.currentSourceOrdinanceId, "ordinance-current-boundary");
  assert.equal(change.proposedSourceOrdinanceId, "ordinance-revision");
  assert.equal(change.effectiveDate, "2026-05-01");
});

test("retirement is summarized without a proposed polygon and leaves child MPA extent unchanged", () => {
  const original = ensureInitialBoundaryVersions(mpa([
    component("reserve", 0),
    component("child", 0.1, "reserve"),
  ]));
  const proposed = {
    ...original,
    spatialComponents: original.spatialComponents?.map((item) => item.id === "child"
      ? { ...item, status: "retired" as const }
      : item),
  };
  const review = getMpaSpatialApprovalReview(request(proposed, original), original);
  const change = review.changes.find((item) => item.componentId === "child");
  assert.equal(change?.kind, "component-retirement");
  assert.equal(change?.proposedBoundary, undefined);
  assert.equal(change?.currentExtentHa, change?.proposedExtentHa);
});

test("retiring a top-level component calculates the resulting MPA extent", () => {
  const original = ensureInitialBoundaryVersions(mpa([
    component("reserve", 0),
    component("second", 0.2),
  ]));
  const proposed = {
    ...original,
    spatialComponents: original.spatialComponents?.map((item) => item.id === "second"
      ? { ...item, status: "retired" as const }
      : item),
  };
  const change = getMpaSpatialApprovalReview(request(proposed, original), original)
    .changes.find((item) => item.componentId === "second");
  assert.equal(change?.kind, "component-retirement");
  assert.notEqual(change?.currentExtentHa, change?.proposedExtentHa);
});

test("a missing or stale revision target cannot be approved", () => {
  const original = ensureInitialBoundaryVersions(mpa([component("reserve", 0)]));
  const submitted = revision(original, "reserve", 0.2);
  const missing = getMpaSpatialApprovalReview(submitted.request, mpa([]));
  assert.equal(missing.canApprove, false);
  assert.match(missing.blockingReasons[0], /no longer exists/i);
  const missingProposedTarget = getMpaSpatialApprovalReview({
    ...submitted.request,
    mpa: { ...submitted.request.mpa, spatialComponents: [] },
  }, original);
  assert.equal(missingProposedTarget.canApprove, false);
  assert.match(missingProposedTarget.blockingReasons[0], /missing from the submitted revision payload/i);
  const newer = createBoundaryRevision(original, "reserve", {
    geometry: component("reserve", 0.4).geometry,
    sourceOrdinanceId: "ordinance-newer",
    effectiveDate: "2026-06-01",
  }, "current").mpa;
  const stale = getMpaSpatialApprovalReview(submitted.request, newer);
  assert.equal(stale.canApprove, false);
  assert.equal(stale.changes[0].stale, true);
  assert.match(stale.blockingReasons[0], /changed since this request/i);
});

test("persisted component removal is explicitly blocked until deletion review is supported", () => {
  const original = ensureInitialBoundaryVersions(mpa([component("reserve", 0)]));
  const proposed = { ...original, spatialComponents: [] };
  const review = getMpaSpatialApprovalReview(request(proposed, original), original);
  assert.equal(review.canApprove, false);
  assert.equal(review.changes[0].kind, "component-removed");
  assert.match(review.blockingReasons[0], /deletion is not available/i);
});

test("rejecting a request leaves its current boundary unchanged", () => {
  const original = ensureInitialBoundaryVersions(mpa([component("reserve", 0)]));
  const submitted = revision(original, "reserve", 0.2);
  const rejected = rejectPendingBoundaryVersion(submitted.proposed, "reserve", submitted.request.boundaryRevision!.versionId);
  const componentAfter = rejected.spatialComponents?.[0];
  assert.equal(componentAfter?.boundaryVersions?.filter((version) => version.status === "current").length, 1);
  assert.deepEqual(
    componentAfter?.boundaryVersions?.find((version) => version.status === "current")?.geometry,
    original.spatialComponents?.[0].boundaryVersions?.find((version) => version.status === "current")?.geometry,
  );
});
