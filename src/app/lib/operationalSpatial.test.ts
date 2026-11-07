import assert from "node:assert/strict";
import test from "node:test";
import { mapBoundaryDetail, mapSpatialComponent, type BoundaryDetailDto, type SpatialComponentDto } from "../api/spatial.ts";
import type { MPA } from "../data/mockData.ts";
import { getMpaComponentMapFeatures } from "./mpaComponentMap.ts";
import { projectMpaWithSpatialData, selectAdminDisplayBoundaryVersion } from "./operationalSpatial.ts";

const mpaId = "mpa-uuid-1";
const componentDto: SpatialComponentDto = {
  component_id: "backend-component",
  mpa_id: mpaId,
  name: "Core Zone",
  component_type: "reserve",
  parent_component_id: null,
  display_order: 2,
  status: "active",
  retired_at: null,
  retirement_reason: null,
  establishing_ordinance: null,
};

function localMpa(): MPA {
  return {
    id: mpaId,
    name: "Test MPA",
    type: "marine sanctuary",
    ordinanceNumber: "ORD-OLD",
    dateEstablished: "2020-01-01",
    area: 10,
    coordinates: [[10, 10], [10, 11], [11, 11], [10, 10]],
    barangay: "Test",
    status: "active",
    ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
    spatialComponents: [{
      ...mapSpatialComponent(componentDto),
      name: "Old Core Zone",
      geometry: {
        type: "MultiPolygon",
        polygons: [{
          exterior: [[1, 1], [1, 2], [2, 2], [1, 1]],
        }],
      },
    }],
  };
}

const boundaryDto: BoundaryDetailDto = {
  boundary_version_id: "backend-boundary",
  spatial_component_id: "backend-component",
  status: "current",
  verification_status: null,
  effective_date: null,
  source_ordinance: null,
  declared_area_ha: null,
  reviewer_id: null,
  reviewer_name: null,
  reviewed_at: null,
  verification_note: null,
  source_checked: null,
  created_at: "2025-01-01T00:00:00Z",
  updated_at: "2025-01-01T00:00:00Z",
  geometry: {
    type: "MultiPolygon",
    coordinates: [[[[122, 9], [123, 9], [123, 10], [122, 10], [122, 9]]]],
  },
}

test("authenticated MPA projection shows no legacy polygon when backend has no components", () => {
  const projected = projectMpaWithSpatialData(localMpa(), [], {});
  assert.deepEqual(projected.coordinates, []);
  assert.deepEqual(projected.spatialComponents, []);
  assert.deepEqual(getMpaComponentMapFeatures(projected), []);
});

test("backend current geometry wins over conflicting legacy component geometry", () => {
  const backendComponent = mapSpatialComponent(componentDto);
  const currentBoundary = mapBoundaryDetail(boundaryDto);
  const projected = projectMpaWithSpatialData(
    localMpa(),
    [backendComponent],
    { [backendComponent.id]: currentBoundary },
  );
  const [feature] = getMpaComponentMapFeatures(projected);
  assert.equal(feature.componentId, "backend-component");
  assert.equal(projected.spatialComponents?.[0].name, "Core Zone");
  assert.equal(projected.spatialComponents?.[0].boundaryVersions?.length, 1);
  assert.equal(projected.spatialComponents?.[0].boundaryVersions?.[0].status, "current");
  assert.deepEqual(feature.polygon.exterior[0], [122, 9]);
  assert.equal(feature.polygon.exterior[0][0], 122);
  assert.equal(feature.polygon.exterior[0][1], 9);
  assert.equal(projected.spatialComponents?.[0].verificationStatus, null);
  assert.equal(projected.spatialComponents?.[0].boundaryVersions?.[0].verificationStatus, null);
});

test("a backend component without a current version has no local boundary fallback", () => {
  const component = mapSpatialComponent(componentDto);
  const projected = projectMpaWithSpatialData(localMpa(), [component], {
    [component.id]: null,
  });
  assert.equal(projected.spatialComponents?.[0].id, componentDto.component_id);
  assert.equal(projected.spatialComponents?.[0].boundaryVersions?.length, 0);
  assert.deepEqual(getMpaComponentMapFeatures(projected), []);
});

test("Admin display prefers Current, then newest Pending, then newest Draft and ignores retired history", () => {
  const versions = [
    { ...boundaryDto, boundary_version_id: "draft-newest", status: "draft" as const },
    { ...boundaryDto, boundary_version_id: "pending-newest", status: "pending" as const },
    { ...boundaryDto, boundary_version_id: "historical", status: "historical" as const },
    { ...boundaryDto, boundary_version_id: "rejected", status: "rejected" as const },
    { ...boundaryDto, boundary_version_id: "pending-older", status: "pending" as const },
  ];

  assert.equal(selectAdminDisplayBoundaryVersion(versions)?.boundary_version_id, "pending-newest");
  assert.equal(
    selectAdminDisplayBoundaryVersion([
      versions[0],
      { ...boundaryDto, boundary_version_id: "current", status: "current" as const },
      versions[1],
    ])?.boundary_version_id,
    "current",
  );
  assert.equal(
    selectAdminDisplayBoundaryVersion([
      versions[2],
      versions[3],
      versions[0],
      { ...boundaryDto, boundary_version_id: "draft-older", status: "draft" as const },
    ])?.boundary_version_id,
    "draft-newest",
  );
  assert.equal(selectAdminDisplayBoundaryVersion([versions[2], versions[3]]), null);
});

test("Admin display projection preserves a pending lifecycle status without promoting it", () => {
  const component = mapSpatialComponent(componentDto);
  const pendingBoundary = mapBoundaryDetail({
    ...boundaryDto,
    status: "pending",
  });
  const projected = projectMpaWithSpatialData(localMpa(), [component], {
    [component.id]: pendingBoundary,
  });

  assert.equal(projected.spatialComponents?.[0].boundaryVersions?.[0].status, "pending");
  assert.equal(projected.spatialComponents?.[0].geometry.polygons.length, 1);
  assert.notEqual(projected.spatialComponents?.[0].boundaryVersions?.[0].status, "current");
});
