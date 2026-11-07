import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  applyBoundaryAsAdmin,
  applyBoundaryDraftAsAdmin,
  createBoundaryDraft,
  createComponent,
  getBoundaryVersion,
  getComponent,
  getCurrentBoundary,
  listMpaComponentsWithBoundaryVersions,
  listBoundaryVersions,
  listMpaComponents,
  mapBoundaryDetail,
  mapMpaGeometryToGeoJson,
  mapSpatialComponent,
  submitBoundaryDraft,
  updateComponent,
  updateBoundaryDraft,
  type BoundaryDraftInput,
  type BoundaryDetailDto,
  type BoundaryHistoryDto,
  type GeoJsonGeometryDto,
  type SpatialComponentDto,
} from "./spatial.ts";
import { ApiError } from "./errors.ts";

test("Admin boundary application uses direct apply endpoints and requires Current / Verified", async () => {
  const requests: Array<{ url: URL; method: string; body: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) as unknown : null;
    requests.push({ url, method: init?.method ?? "GET", body });
    return jsonResponse(boundaryFixture({
      status: "current",
      verification_status: "verified",
    }), url.pathname.endsWith("/boundaries/apply/") ? 201 : 200);
  }) as typeof fetch;
  const input: BoundaryDraftInput & { geometry: GeoJsonGeometryDto } = {
    geometry: polygonWithHoleAndSecondPolygon,
    sourceOrdinanceId: "ordinance-uuid",
    declaredAreaHa: "18.2500",
  };

  await applyBoundaryAsAdmin("component-uuid-1", input);
  await applyBoundaryDraftAsAdmin("boundary-uuid-1", input);

  assert.deepEqual(requests.map(({ url, method }) => [url.pathname, method]), [
    ["/api/v1/components/component-uuid-1/boundaries/apply/", "POST"],
    ["/api/v1/boundaries/boundary-uuid-1/apply/", "POST"],
  ]);
  assert.deepEqual(requests[0].body, {
    geometry: polygonWithHoleAndSecondPolygon,
    source_ordinance_id: "ordinance-uuid",
    declared_area_ha: "18.2500",
  });
  assert.deepEqual(requests[1].body, requests[0].body);
});

const originalFetch = globalThis.fetch;
const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const componentFixture = (overrides: Partial<SpatialComponentDto> = {}): SpatialComponentDto => ({
  component_id: "component-uuid-1",
  mpa_id: "mpa-uuid-1",
  name: "Outer Reef",
  component_type: "reserve",
  parent_component_id: null,
  display_order: 0,
  status: "active",
  retired_at: null,
  retirement_reason: null,
  establishing_ordinance: {
    ordinance_id: "ordinance-uuid",
    ordinance_number: "ORD-1",
    title: "Reef Establishment",
  },
  ...overrides,
});

const historyFixture = (overrides: Partial<BoundaryHistoryDto> = {}): BoundaryHistoryDto => ({
  boundary_version_id: "boundary-uuid-1",
  spatial_component_id: "component-uuid-1",
  status: "current",
  verification_status: "unreviewed",
  effective_date: "2025-01-15",
  source_ordinance: null,
  declared_area_ha: "12.5000",
  reviewer_id: null,
  reviewer_name: null,
  reviewed_at: null,
  verification_note: null,
  source_checked: null,
  created_at: "2025-01-01T10:00:00Z",
  updated_at: "2025-01-01T10:00:00Z",
  ...overrides,
});

const polygonWithHoleAndSecondPolygon: GeoJsonGeometryDto = {
  type: "MultiPolygon",
  coordinates: [
    [
      [[121, 9], [122, 9], [122, 10], [121, 10], [121, 9]],
      [[121.2, 9.2], [121.4, 9.2], [121.4, 9.4], [121.2, 9.2]],
    ],
    [
      [[123, 11], [124, 11], [124, 12], [123, 12], [123, 11]],
    ],
  ],
};

const boundaryFixture = (overrides: Partial<BoundaryDetailDto> = {}): BoundaryDetailDto => ({
  ...historyFixture(),
  geometry: polygonWithHoleAndSecondPolygon,
  ...overrides,
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function page<T>(results: T[], count = results.length, next: string | null = null) {
  return { count, next, previous: null, results };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindowDescriptor) Object.defineProperty(globalThis, "window", originalWindowDescriptor);
  else Reflect.deleteProperty(globalThis, "window");
  if (originalLocalStorageDescriptor) Object.defineProperty(globalThis, "localStorage", originalLocalStorageDescriptor);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

test("component list follows pagination and preserves stable hierarchy and retired state", async () => {
  const requests: URL[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    requests.push(url);
    const pageNumber = Number(url.searchParams.get("page"));
    return pageNumber === 1
      ? jsonResponse(page(
        [componentFixture()],
        2,
        "http://127.0.0.1:8000/api/v1/mpas/mpa-uuid-1/components/?page=2&page_size=100",
      ))
      : jsonResponse(page([componentFixture({
        component_id: "component-uuid-2",
        parent_component_id: "component-uuid-1",
        status: "retired",
        retired_at: "2025-02-01T00:00:00Z",
        retirement_reason: "Lifecycle decision",
        display_order: 1,
      })], 2));
  }) as typeof fetch;

  const components = await listMpaComponents("mpa-uuid-1");
  assert.deepEqual(requests.map((url) => url.searchParams.get("page")), ["1", "2"]);
  assert.equal(components[1].parent_component_id, "component-uuid-1");
  assert.equal(components[1].status, "retired");
  assert.equal(components[1].retired_at, "2025-02-01T00:00:00Z");
  const mappedRetiredComponent = mapSpatialComponent(components[1]);
  assert.equal(mappedRetiredComponent.parentComponentId, "component-uuid-1");
  assert.equal(mappedRetiredComponent.retiredAt, "2025-02-01T00:00:00Z");
  assert.equal(mappedRetiredComponent.retirementReason, "Lifecycle decision");
  assert.deepEqual(mappedRetiredComponent.establishingOrdinance, {
    id: "ordinance-uuid",
    number: "ORD-1",
    title: "Reef Establishment",
  });

  test("boundary draft commands preserve GeoJSON topology and use server-generated IDs", async () => {
    const requests: Array<{ url: URL; method: string; body: unknown }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) as unknown : null;
      requests.push({ url, method, body });
      if (url.pathname.endsWith("/submit/")) {
        return jsonResponse({
          approval_request_id: "approval-uuid-1",
          request_type: "mpa_boundary",
          action: "update",
          status: "pending",
          target_boundary_version_id: "server-boundary-uuid",
        }, 201);
      }
      return jsonResponse(boundaryFixture({
        boundary_version_id: "server-boundary-uuid",
        status: "draft",
      }), method === "POST" ? 201 : 200);
    }) as typeof fetch;

    const geometry = polygonWithHoleAndSecondPolygon;
    const input: BoundaryDraftInput & { geometry: GeoJsonGeometryDto } = {
      geometry,
      sourceOrdinanceId: "ordinance-uuid",
      effectiveDate: "2025-03-15",
      declaredAreaHa: "18.2500",
    };
    const created = await createBoundaryDraft("component-uuid-1", input);
    assert.equal(created.boundary_version_id, "server-boundary-uuid");
    assert.deepEqual(requests[0].body, {
      geometry,
      source_ordinance_id: "ordinance-uuid",
      effective_date: "2025-03-15",
      declared_area_ha: "18.2500",
    });
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url.pathname.endsWith("/components/component-uuid-1/boundaries/"), true);

    await updateBoundaryDraft("server-boundary-uuid", {
      geometry,
      sourceOrdinanceId: null,
    });
    assert.equal(requests[1].method, "PATCH");
    assert.deepEqual(requests[1].body, {
      geometry,
      source_ordinance_id: null,
    });
    const submitted = await submitBoundaryDraft("server-boundary-uuid");
    assert.deepEqual(submitted, {
      approvalRequestId: "approval-uuid-1",
      boundaryVersionId: "server-boundary-uuid",
    });
    assert.equal(requests[2].url.pathname.endsWith("/boundaries/server-boundary-uuid/submit/"), true);
  });

  test("boundary draft API rejects responses that do not match the submitted target", async () => {
    globalThis.fetch = (async () => jsonResponse(boundaryFixture({
      boundary_version_id: "different-boundary-uuid",
      status: "current",
    }))) as typeof fetch;
    await assert.rejects(
      updateBoundaryDraft("server-boundary-uuid", { declaredAreaHa: "10.0000" }),
      (error: unknown) => error instanceof ApiError && error.code === "INVALID_BOUNDARY_VERSION",
    );
  });
});

test("component list sends backend lifecycle filter and reports API errors", async (t) => {
  await t.test("lifecycle filter", async () => {
    let requestUrl = "";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestUrl = String(input);
      return jsonResponse(page([componentFixture({ status: "retired" })]));
    }) as typeof fetch;
    await listMpaComponents("mpa-uuid-1", { lifecycle_status: "retired" });
    assert.equal(new URL(requestUrl).searchParams.get("lifecycle_status"), "retired");
  });
  await t.test("not found", async () => {
    globalThis.fetch = (async () => jsonResponse({ detail: "Not found." }, 404)) as typeof fetch;
    await assert.rejects(listMpaComponents("missing-mpa"), (error: unknown) =>
      error instanceof ApiError && error.status === 404,
    );
  });
});

test("backend component data wins over conflicting legacy local component data", async () => {
  const legacyComponent = componentFixture({
    name: "Old Core Zone",
  });
  let localStorageReads = 0;
  let localStorageWrites = 0;
  const legacyStore = JSON.stringify([{
    id: "mpa-uuid-1",
    spatialComponents: [legacyComponent],
  }]);
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => {
          if (key !== "mpa_geometry_store") return null;
          localStorageReads += 1;
          return legacyStore;
        },
        setItem: () => { localStorageWrites += 1; },
      },
    },
  });
  const localStorage = (globalThis as typeof globalThis & {
    localStorage?: Storage;
  }).window.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: localStorage,
  });

  globalThis.fetch = (async () => jsonResponse(page([
    componentFixture({ name: "Core Zone" }),
  ]))) as typeof fetch;
  const components = await listMpaComponents("mpa-uuid-1");
  assert.equal(mapSpatialComponent(components[0]).name, "Core Zone");
  assert.equal(components.some((component) => component.name === "Old Core Zone"), false);
  assert.equal(localStorageReads, 0);
  assert.equal(localStorageWrites, 0);

  globalThis.fetch = (async () => jsonResponse(page([]))) as typeof fetch;
  assert.deepEqual(await listMpaComponents("mpa-uuid-1"), []);
  assert.equal(localStorageReads, 0);
});

test("failed component create and update do not write local component authority", async () => {
  let localStorageWrites = 0;
  const localStorage = {
    getItem: () => null,
    setItem: () => { localStorageWrites += 1; },
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: localStorage,
  });
  globalThis.fetch = (async () => jsonResponse({
    code: "lifecycle_validation_error",
    detail: "The component command was rejected.",
  }, 400)) as typeof fetch;
  await assert.rejects(createComponent("mpa-uuid-1", {
    name: "Rejected component",
    componentType: "zone",
    displayOrder: 0,
  }), (error: unknown) => error instanceof ApiError && error.status === 400);
  await assert.rejects(updateComponent("component-uuid-1", {
    name: "Rejected update",
  }), (error: unknown) => error instanceof ApiError && error.status === 400);
  assert.equal(localStorageWrites, 0);
});

test("component detail reads the backend detail endpoint", async () => {
  let requestUrl = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestUrl = String(input);
    return jsonResponse({
      ...componentFixture(),
      zone_name: "No-take",
      site_name: "North Reef",
      boundary_description: "Outer reef boundary",
      created_at: "2025-01-01T00:00:00Z",
      updated_at: "2025-01-02T00:00:00Z",
    });
  }) as typeof fetch;
  const detail = await getComponent("component-uuid-1");
  assert.equal(new URL(requestUrl).pathname, "/api/v1/components/component-uuid-1/");
  assert.equal(detail.zone_name, "No-take");
});

test("component commands map metadata without sending geometry or lifecycle fields", async (t) => {
  const detailFixture = (overrides: Partial<SpatialComponentDto> = {}) => ({
    ...componentFixture(overrides),
    zone_name: "No-take",
    site_name: "North Reef",
    boundary_description: "Northern sector",
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-01-02T00:00:00Z",
  });

  await t.test("creates using the backend-generated component ID", async () => {
    let requestUrl = "";
    let request: RequestInit | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestUrl = String(input);
      request = init;
      return jsonResponse(detailFixture({ component_id: "backend-generated-id" }), 201);
    }) as typeof fetch;
    const result = await createComponent("mpa-uuid-1", {
      name: "New Core Zone",
      componentType: "zone",
      parentComponentId: null,
      displayOrder: 3,
      zoneName: "Core",
      siteName: "North Reef",
      boundaryDescription: "Northern sector",
    });

    assert.equal(new URL(requestUrl).pathname, "/api/v1/mpas/mpa-uuid-1/components/");
    assert.equal(request?.method, "POST");
    const payload = JSON.parse(String(request?.body)) as Record<string, unknown>;
    assert.deepEqual(payload, {
      name: "New Core Zone",
      component_type: "zone",
      parent_component_id: null,
      display_order: 3,
      zone_name: "Core",
      site_name: "North Reef",
      boundary_description: "Northern sector",
    });
    assert.equal("geometry" in payload, false);
    assert.equal("status" in payload, false);
    assert.equal(result.component_id, "backend-generated-id");
  });

  await t.test("updates only provided metadata", async () => {
    let request: RequestInit | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      request = init;
      return jsonResponse(detailFixture({ name: "Renamed Core" }));
    }) as typeof fetch;
    const result = await updateComponent("component-uuid-1", {
      name: "Renamed Core",
      parentComponentId: "parent-uuid",
    });
    assert.equal(request?.method, "PATCH");
    assert.deepEqual(JSON.parse(String(request?.body)), {
      name: "Renamed Core",
      parent_component_id: "parent-uuid",
    });
    assert.equal(result.name, "Renamed Core");
  });

  await t.test("propagates validation, permission, and network errors", async () => {
    globalThis.fetch = (async () => jsonResponse({
      code: "lifecycle_validation_error",
      detail: "The proposed parent assignment would create a component hierarchy cycle.",
    }, 400)) as typeof fetch;
    await assert.rejects(updateComponent("component-uuid-1", {
      parentComponentId: "descendant-id",
    }), (error: unknown) => error instanceof ApiError && error.status === 400);

    globalThis.fetch = (async () => jsonResponse({ detail: "Forbidden." }, 403)) as typeof fetch;
    await assert.rejects(createComponent("mpa-uuid-1", {
      name: "Not allowed",
      componentType: "zone",
      displayOrder: 0,
    }), (error: unknown) => error instanceof ApiError && error.status === 403);

    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    await assert.rejects(createComponent("mpa-uuid-1", {
      name: "Network failure",
      componentType: "zone",
      displayOrder: 0,
    }), (error: unknown) => error instanceof ApiError && error.code === "NETWORK_ERROR");
  });
});

test("boundary history preserves separate lifecycle and nullable verification state", async () => {
  const history = [
    historyFixture({ status: "rejected", verification_status: "rejected" }),
    historyFixture({
      boundary_version_id: "boundary-uuid-2",
      status: "historical",
      verification_status: "verified",
    }),
    historyFixture({
      boundary_version_id: "boundary-uuid-3",
      status: "pending",
      verification_status: null,
    }),
  ];
  globalThis.fetch = (async () => jsonResponse(page(history))) as typeof fetch;
  const result = await listBoundaryVersions("component-uuid-1");
  assert.deepEqual(result.map((version) => version.status), ["rejected", "historical", "pending"]);
  assert.equal(result[2].verification_status, null);
});

test("MPA record spatial readback loads draft geometry without promoting its lifecycle", async () => {
  const requests: string[] = [];
  const draftGeometry: GeoJsonGeometryDto = {
    type: "Polygon",
    coordinates: [[
      [118.7, 9.7],
      [118.71, 9.7],
      [118.71, 9.71],
      [118.705, 9.72],
      [118.7, 9.7],
    ]],
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    requests.push(url.pathname);
    if (url.pathname === "/api/v1/mpas/mpa-uuid-1/components/") {
      return jsonResponse(page([componentFixture()]));
    }
    if (url.pathname === "/api/v1/components/component-uuid-1/boundaries/") {
      return jsonResponse(page([historyFixture({
        boundary_version_id: "draft-version",
        status: "draft",
        verification_status: null,
        created_at: "2025-02-01T00:00:00Z",
        updated_at: "2025-02-01T00:00:00Z",
      })]));
    }
    if (url.pathname === "/api/v1/boundaries/draft-version/") {
      return jsonResponse(boundaryFixture({
        boundary_version_id: "draft-version",
        status: "draft",
        verification_status: null,
        geometry: draftGeometry,
        coordinate_source: {
          coordinateSourceType: "geographic-ddm",
          crsVerification: "verified",
          verification: "reviewed",
          points: [{
            sourceLatitude: "9° 59.15' N",
            sourceLongitude: "118° 59.22' E",
            latitude: 9.9858333333,
            longitude: 118.987,
          }],
        },
      }));
    }
    return jsonResponse({ detail: "Not found." }, 404);
  }) as typeof fetch;

  const [component] = await listMpaComponentsWithBoundaryVersions("mpa-uuid-1");
  assert.equal(component.boundaryVersions?.length, 1);
  assert.equal(component.boundaryVersions?.[0].status, "draft");
  assert.equal(component.boundaryVersions?.[0].verificationStatus, null);
  assert.equal(component.boundaryVersions?.[0].geometry.polygons[0].exterior.length, 5);
  assert.equal(component.boundaryVersions?.[0].coordinateSource?.points[0].sourceLatitude, "9° 59.15' N");
  assert.equal(component.boundaryVersions?.some((version) => version.status === "current"), false);
  assert.equal(component.geometry.polygons.length, 0);
  assert.equal(requests.some((path) => path.endsWith("/current-boundary/")), false);
});

test("current boundary preserves topology, ordinance provenance, source-check state, and lifecycle metadata", async () => {
  let requestUrl = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestUrl = String(input);
    return jsonResponse(boundaryFixture({
      source_ordinance: {
        ordinance_id: "ordinance-uuid",
        ordinance_number: "ORD-1",
        title: "Reef Establishment",
      },
    }));
  }) as typeof fetch;

  const dto = await getCurrentBoundary("component-uuid-1");
  const mapped = mapBoundaryDetail(dto);
  assert.equal(new URL(requestUrl).pathname, "/api/v1/components/component-uuid-1/current-boundary/");
  assert.equal(mapped.id, "boundary-uuid-1");
  assert.equal(mapped.geometry.type, "MultiPolygon");
  assert.equal(mapped.geometry.polygons.length, 2);
  assert.equal(mapped.geometry.polygons[0].holes?.length, 1);
  assert.deepEqual(mapMpaGeometryToGeoJson(mapped.geometry), polygonWithHoleAndSecondPolygon);
  assert.deepEqual(mapped.geometry.polygons[0].exterior[0], [121, 9]);
  assert.equal(mapped.geometry.polygons[0].holes?.[0][0][0], 121.2);
  assert.equal(mapped.declaredAreaHa, 12.5);
  assert.equal(mapped.verificationStatus, "unreviewed");
  assert.equal(mapped.sourceChecked, null);
  assert.equal(mapped.createdAt, "2025-01-01T10:00:00Z");
  assert.equal(mapped.updatedAt, "2025-01-01T10:00:00Z");
  assert.deepEqual(mapped.sourceOrdinance, {
    id: "ordinance-uuid",
    number: "ORD-1",
    title: "Reef Establishment",
  });
});

test("a missing current boundary remains an explicit 404 and non-current response is rejected", async (t) => {
  await t.test("no current version", async () => {
    globalThis.fetch = (async () => jsonResponse({ detail: "Not found." }, 404)) as typeof fetch;
    await assert.rejects(getCurrentBoundary("component-without-current"), (error: unknown) =>
      error instanceof ApiError && error.status === 404,
    );
  });
  await t.test("unexpected historical version", async () => {
    globalThis.fetch = (async () => jsonResponse(boundaryFixture({ status: "historical" }))) as typeof fetch;
    await assert.rejects(getCurrentBoundary("component-uuid-1"), (error: unknown) =>
      error instanceof ApiError && error.code === "INVALID_CURRENT_BOUNDARY",
    );
  });
});

test("boundary detail fetches the requested historical version rather than current geometry", async () => {
  let requestUrl = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestUrl = String(input);
    return jsonResponse(boundaryFixture({
      boundary_version_id: "historical-version",
      status: "historical",
      geometry: {
        type: "Polygon",
        coordinates: [[[120, 8], [121, 8], [121, 9], [120, 8]]],
      },
    }));
  }) as typeof fetch;
  const detail = await getBoundaryVersion("historical-version");
  const mapped = mapBoundaryDetail(detail);
  assert.equal(new URL(requestUrl).pathname, "/api/v1/boundaries/historical-version/");
  assert.equal(mapped.status, "historical");
  assert.equal(mapped.geometry.polygons.length, 1);
  assert.deepEqual(mapped.geometry.polygons[0].exterior[0], [120, 8]);
});

test("malformed coordinates are rejected instead of silently normalized", async () => {
  globalThis.fetch = (async () => jsonResponse(boundaryFixture({
    geometry: {
      type: "MultiPolygon",
      coordinates: [[[[181, 9], [122, 9], [122, 10], [181, 9]]]],
    },
  }))) as typeof fetch;
  await assert.rejects(getBoundaryVersion("boundary-uuid-1"), (error: unknown) =>
    error instanceof ApiError && error.code === "INVALID_BOUNDARY_GEOMETRY",
  );
});
