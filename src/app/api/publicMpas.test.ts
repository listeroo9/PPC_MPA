import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { afterEach } from "node:test";
import { declaredAreaFromApi, listPublicMpas, mapPublicMpa } from "./publicMpas.ts";

const originalFetch = globalThis.fetch;
const polygon = {
  type: "MultiPolygon",
  coordinates: [[[[118, 9], [118.01, 9], [118.01, 9.01], [118, 9.01], [118, 9]]]],
};
const publicMpa = {
  id: "c2d7250b-4003-4f91-a2d5-3f89eb3157d1",
  name: "Published MPA",
  mpa_type: "marine sanctuary",
  barangay: "Poblacion",
  status: "active",
  date_established: "2020-03-15",
  public_description: "Public summary",
  public_history: null,
  area_ha: 12.5,
  geometry: polygon,
  spatial_components: [{
    id: "2a8b7b69-c853-4135-a2d5-82d11b76cc5e",
    name: "Sanctuary boundary",
    component_type: "reserve",
    parent_component_id: null,
    display_order: 0,
    geometry: polygon,
  }],
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("public MPA list uses the anonymous public endpoint and maps server geometry", async () => {
  let requestUrl = "";
  let authorization: string | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestUrl = String(input);
    authorization = new Headers(init?.headers).get("Authorization");
    return jsonResponse([publicMpa]);
  }) as typeof fetch;

  const mpas = await listPublicMpas();

  assert.equal(new URL(requestUrl).pathname, "/api/v1/public/mpas/");
  assert.equal(authorization, null);
  assert.equal(mpas.length, 1);
  assert.equal(mpas[0].name, "Published MPA");
  assert.equal(mpas[0].area, 12.5);
  assert.equal(mpas[0].spatialComponents?.[0].geometry.polygons[0].exterior[0][0], 118);
});

test("empty public response remains empty without any browser-domain fallback", async () => {
  globalThis.fetch = (async () => jsonResponse([])) as typeof fetch;
  assert.deepEqual(await listPublicMpas(), []);
});

test("the public map page uses the public MPA hook rather than the private context list", () => {
  // Phase 2F-I-B: the page reads the published list through its controller, which is what calls the public hook
  for (const filename of ["../pages/PublicMapViewer.tsx", "../hooks/usePublicMapController.ts"]) {
    const source = readFileSync(new URL(filename, import.meta.url), "utf8");
    assert.doesNotMatch(source, /useMpa\(|getPublicMpaProjections/, filename);
  }
  const viewer = readFileSync(new URL("../pages/PublicMapViewer.tsx", import.meta.url), "utf8");
  const controller = readFileSync(new URL("../hooks/usePublicMapController.ts", import.meta.url), "utf8");
  assert.match(controller, /usePublicMpas/);
  assert.match(viewer, /usePublicMapController/);
  assert.match(viewer, /<SimpleMapView[\s\S]*?mpas=\{publishedMpas\}/);
  assert.match(controller, /publishedMpas\.filter/);
});

test("declared areas map as recorded and stay separate from the calculated area; missing or invalid values are never shown", () => {
  const mapped = mapPublicMpa({
    ...publicMpa,
    area_ha: 6.238390139769391,
    declared_area_ha: "91.5000",
    spatial_components: [{ ...publicMpa.spatial_components[0], calculated_area_ha: 6.238390139769391, declared_area_ha: "6.4000" }],
  } as never);
  assert.equal(mapped.declaredAreaHa, 91.5);
  assert.equal(mapped.area, 6.238390139769391, "the calculated whole-MPA area is untouched");
  const component = mapped.spatialComponents?.[0];
  assert.equal(component?.declaredAreaHa, 6.4);
  assert.equal(component?.gisArea?.areaHa, 6.238390139769391, "the calculated component area is untouched");

  // An older backend (no field) and an unrecorded value (null): nothing to show, never zero, never derived.
  const older = mapPublicMpa(publicMpa as never);
  assert.equal(older.declaredAreaHa, undefined);
  assert.equal(older.spatialComponents?.[0].declaredAreaHa, undefined);
  const unrecorded = mapPublicMpa({ ...publicMpa, declared_area_ha: null, spatial_components: [{ ...publicMpa.spatial_components[0], declared_area_ha: null }] } as never);
  assert.equal(unrecorded.declaredAreaHa, undefined);
  assert.equal(unrecorded.spatialComponents?.[0].declaredAreaHa, undefined);

  for (const invalid of ["", "  ", "abc", "-1", "NaN", "Infinity", Number.NaN, Number.POSITIVE_INFINITY, -0.5, true, {}, []]) {
    assert.equal(declaredAreaFromApi(invalid), undefined, String(invalid));
  }
  assert.equal(declaredAreaFromApi("0.0000"), 0, "an officially recorded zero is a value, not a missing one");
  assert.equal(declaredAreaFromApi(12.25), 12.25);
});
