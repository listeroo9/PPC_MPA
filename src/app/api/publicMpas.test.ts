import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { afterEach } from "node:test";
import { listPublicMpas } from "./publicMpas.ts";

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
