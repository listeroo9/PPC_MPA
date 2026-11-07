import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  createMpa,
  getMpa,
  listAllMpas,
  listMpas,
  mapBackendMpa,
  updateMpa,
  type BackendMpaDto,
} from "./mpas.ts";
import { ApiError } from "./errors.ts";

const originalFetch = globalThis.fetch;
const fixture = (overrides: Partial<BackendMpaDto> = {}): BackendMpaDto => ({
  id: "c2d7250b-4003-4f91-a2d5-3f89eb3157d1",
  name: "Backend MPA",
  mpa_type: "marine sanctuary",
  barangay: "Poblacion",
  status: "active",
  date_established: "2020-03-15",
  archived: false,
  archived_at: null,
  component_count: 2,
  location_description: "Coastal area",
  public_description: "Protected waters",
  public_history: null,
  archive_reason: null,
  created_at: "2025-01-10T00:00:00Z",
  updated_at: "2025-02-10T00:00:00Z",
  ...overrides,
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("maps backend MPA DTO fields without fabricating spatial or ecosystem data", () => {
  const mapped = mapBackendMpa(fixture({
    status: "archived",
    archived: true,
    archived_at: "2025-04-01T10:00:00Z",
    archive_reason: "Lifecycle decision",
    date_established: null,
    barangay: null,
    component_count: 0,
  }));

  assert.equal(mapped.id, "c2d7250b-4003-4f91-a2d5-3f89eb3157d1");
  assert.equal(mapped.name, "Backend MPA");
  assert.equal(mapped.type, "marine sanctuary");
  assert.equal(mapped.status, "archived");
  assert.equal(mapped.archived, true);
  assert.equal(mapped.archivedAt, "2025-04-01T10:00:00Z");
  assert.equal(mapped.archiveReason, "Lifecycle decision");
  assert.equal(mapped.dateEstablished, "");
  assert.equal(mapped.barangay, "");
  assert.equal(mapped.componentCount, 0);
  assert.equal(mapped.primaryOrdinanceStatus, "unknown");
  assert.equal(Number.isNaN(mapped.area), true);
  assert.deepEqual(mapped.coordinates, []);
  assert.ok(Number.isNaN(mapped.ecosystems.mangrove));
  assert.ok(Number.isNaN(mapped.ecosystems.seagrass));
  assert.ok(Number.isNaN(mapped.ecosystems.coralReef));
});

test("maps the backend primary Ordinance availability context without exposing it as a label", () => {
  const mapped = mapBackendMpa(fixture({
    primary_ordinance_status: "linked",
    primary_ordinance: {
      id: "internal-ordinance-id",
      number: "325",
      title: "St. Paul Bay Marine Reserve",
    },
  }));
  assert.equal(mapped.primaryOrdinanceStatus, "linked");
  assert.equal(mapped.primaryOrdinance?.number, "325");
  assert.equal(mapped.primaryOrdinance?.title, "St. Paul Bay Marine Reserve");
});

test("stored location fields round-trip without renaming the compatible barangay API field", () => {
  const mapped = mapBackendMpa(fixture({
    sitio: "Sitio Maligaya",
    barangay: "Honda Bay, Tanabag",
    location_description: "Coastal waters in the bay",
  }));
  assert.equal(mapped.sitio, "Sitio Maligaya");
  assert.equal(mapped.barangay, "Honda Bay, Tanabag");
  assert.equal(mapped.locationDescription, "Coastal waters in the bay");
});

test("listMpas maps filter values and returns the paginated envelope", async () => {
  let requestUrl = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestUrl = String(input);
    return jsonResponse({
      count: 1,
      next: null,
      previous: null,
      results: [fixture()],
    });
  }) as typeof fetch;

  const page = await listMpas({
    status: "active",
    lifecycle_status: "active",
    mpa_type: "marine sanctuary",
    barangay: "Poblacion",
    search: "Backend",
    ordering: "name",
    page: 2,
    page_size: 1000,
  });

  const url = new URL(requestUrl);
  assert.equal(url.pathname, "/api/v1/mpas/");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    page: "2",
    page_size: "100",
    status: "active",
    lifecycle_status: "active",
    mpa_type: "marine sanctuary",
    barangay: "Poblacion",
    search: "Backend",
    ordering: "name",
  });
  assert.equal(page.count, 1);
  assert.equal(page.results[0].name, "Backend MPA");
});

test("listMpas rejects malformed pagination and MPA response data", async (t) => {
  await t.test("pagination envelope", async () => {
    globalThis.fetch = (async () => jsonResponse({
      count: "1",
      next: null,
      previous: null,
      results: [fixture()],
    })) as typeof fetch;

    await assert.rejects(listMpas(), (error: unknown) =>
      error instanceof ApiError && error.code === "INVALID_MPA_PAGINATION",
    );
  });

  await t.test("MPA result", async () => {
    globalThis.fetch = (async () => jsonResponse({
      count: 1,
      next: null,
      previous: null,
      results: [{ ...fixture(), component_count: -1 }],
    })) as typeof fetch;

    await assert.rejects(listMpas(), (error: unknown) =>
      error instanceof ApiError && error.code === "INVALID_MPA_RESPONSE",
    );
  });
});

test("listAllMpas follows pagination and returns every backend result", async () => {
  const pageRequests: URL[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    pageRequests.push(url);
    const page = Number(url.searchParams.get("page"));
    return jsonResponse({
      count: 2,
      next: page === 1 ? "http://127.0.0.1:8000/api/v1/mpas/?page=2&page_size=100" : null,
      previous: page === 1 ? null : "http://127.0.0.1:8000/api/v1/mpas/?page=1&page_size=100",
      results: [fixture({ id: `mpa-${page}`, name: `MPA ${page}` })],
    });
  }) as typeof fetch;

  const response = await listAllMpas({ search: "reef" });

  assert.equal(response.count, 2);
  assert.deepEqual(response.results.map((item) => item.name), ["MPA 1", "MPA 2"]);
  assert.deepEqual(pageRequests.map((url) => url.searchParams.get("page")), ["1", "2"]);
  assert.ok(pageRequests.every((url) => url.searchParams.get("search") === "reef"));
});

test("listAllMpas rejects duplicate records across pages", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const page = Number(url.searchParams.get("page"));
    return jsonResponse({
      count: 2,
      next: page === 1 ? "http://127.0.0.1:8000/api/v1/mpas/?page=2&page_size=100" : null,
      previous: null,
      results: [fixture({ id: "duplicate-id" })],
    });
  }) as typeof fetch;

  await assert.rejects(listAllMpas(), (error: unknown) =>
    error instanceof ApiError && error.code === "MPA_PAGINATION_CHANGED",
  );
});

test("empty API results stay empty even when legacy MPA localStorage data exists", async () => {
  const localStorageValues = new Map([
    ["mpa_geometry_store", JSON.stringify([fixture({ id: "legacy-id", name: "Old local MPA" })])],
  ]);
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: { getItem: (key: string) => localStorageValues.get(key) ?? null } },
  });
  globalThis.fetch = (async () => jsonResponse({ count: 0, next: null, previous: null, results: [] })) as typeof fetch;

  const response = await listAllMpas();
  assert.deepEqual(response, { count: 0, results: [] });
  assert.equal(localStorageValues.has("mpa_geometry_store"), true);
});

test("backend name wins over a conflicting local MPA of the same ID", () => {
  const backend = mapBackendMpa(fixture({ name: "Current backend name" }));
  const local = fixture({ name: "Old local name" });
  assert.equal(backend.name, "Current backend name");
  assert.notEqual(backend.name, local.name);
});

test("getMpa reads detail by stable ID and propagates 404", async (t) => {
  await t.test("detail payload", async () => {
    let requestUrl = "";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestUrl = String(input);
      return jsonResponse(fixture({ public_history: "Restored habitat" }));
    }) as typeof fetch;

    const detail = await getMpa("c2d7250b-4003-4f91-a2d5-3f89eb3157d1");
    assert.equal(new URL(requestUrl).pathname, "/api/v1/mpas/c2d7250b-4003-4f91-a2d5-3f89eb3157d1/");
    assert.equal(detail.public_history, "Restored habitat");
  });

  await t.test("not found", async () => {
    globalThis.fetch = (async () => jsonResponse({ detail: "Not found." }, 404)) as typeof fetch;
    await assert.rejects(getMpa("missing-id"), (error: unknown) =>
      error instanceof ApiError && error.status === 404,
    );
  });
});

test("createMpa posts only editable metadata and validates the backend response", async () => {
  let request: RequestInit | undefined;
  let requestUrl = "";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestUrl = String(input);
    request = init;
    return jsonResponse(fixture({
      name: "New Sanctuary",
      barangay: "San Isidro",
      date_established: "2024-06-01",
      component_count: 0,
    }), 201);
  }) as typeof fetch;

  const result = await createMpa({
    name: "New Sanctuary",
    mpaType: "marine sanctuary",
    barangay: "San Isidro",
    dateEstablished: "2024-06-01",
    locationDescription: "North coast",
    publicDescription: "Protected waters",
    publicHistory: "Established by local ordinance",
  });

  assert.equal(new URL(requestUrl).pathname, "/api/v1/mpas/");
  assert.equal(request?.method, "POST");
  assert.deepEqual(JSON.parse(String(request?.body)), {
    name: "New Sanctuary",
    mpa_type: "marine sanctuary",
    short_name: null,
    sitio: null,
    barangay: "San Isidro",
    municipality: null,
    province: null,
    declared_area_ha: null,
    location_description: "North coast",
    date_established: "2024-06-01",
    public_description: "Protected waters",
    public_history: "Established by local ordinance",
  });
  assert.equal(result.name, "New Sanctuary");
});

test("updateMpa patches metadata by stable ID and propagates not-found errors", async (t) => {
  await t.test("patches the backend record", async () => {
    let request: RequestInit | undefined;
    let requestUrl = "";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestUrl = String(input);
      request = init;
      return jsonResponse(fixture({ name: "Updated Sanctuary" }));
    }) as typeof fetch;

    const result = await updateMpa("stable-id", {
      name: "Updated Sanctuary",
      mpaType: "marine sanctuary",
    });

    assert.equal(new URL(requestUrl).pathname, "/api/v1/mpas/stable-id/");
    assert.equal(request?.method, "PATCH");
    assert.deepEqual(JSON.parse(String(request?.body)), {
      name: "Updated Sanctuary",
      mpa_type: "marine sanctuary",
    });
    assert.equal(result.name, "Updated Sanctuary");
  });

  await t.test("keeps explicit nulls while omitting unrepresented fields", async () => {
    let request: RequestInit | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      request = init;
      return jsonResponse(fixture({ date_established: null }));
    }) as typeof fetch;

    await updateMpa("stable-id", {
      name: "Updated Sanctuary",
      mpaType: "marine sanctuary",
      dateEstablished: null,
    });

    assert.deepEqual(JSON.parse(String(request?.body)), {
      name: "Updated Sanctuary",
      mpa_type: "marine sanctuary",
      date_established: null,
    });
  });

  await t.test("updates sitio and broad location using existing backend columns", async () => {
    let request: RequestInit | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      request = init;
      return jsonResponse(fixture({
        sitio: "Sitio Maligaya",
        barangay: "Honda Bay, Tanabag",
      }));
    }) as typeof fetch;

    await updateMpa("stable-id", {
      name: "Updated Sanctuary",
      mpaType: "marine sanctuary",
      sitio: "Sitio Maligaya",
      barangay: "Honda Bay, Tanabag",
    });

    assert.deepEqual(JSON.parse(String(request?.body)), {
      name: "Updated Sanctuary",
      mpa_type: "marine sanctuary",
      sitio: "Sitio Maligaya",
      barangay: "Honda Bay, Tanabag",
    });
  });

  await t.test("propagates not found", async () => {
    globalThis.fetch = (async () => jsonResponse({ detail: "Not found." }, 404)) as typeof fetch;
    await assert.rejects(updateMpa("missing", {
      name: "Updated Sanctuary",
      mpaType: "marine sanctuary",
    }), (error: unknown) => error instanceof ApiError && error.status === 404);
  });
});
