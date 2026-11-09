import assert from "node:assert/strict";
import test from "node:test";
import {
  createEcosystemRecord,
  listEcosystemRecords,
  unverifyEcosystemRecord,
  updateEcosystemRecord,
  verifyEcosystemRecord,
} from "./ecosystems.ts";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function ecosystemRecord(id: string, overrides: Record<string, unknown> = {}) {
  return {
    ecosystem_record_id: id,
    mpa_id: "mpa-1",
    mpa_name: "Test MPA",
    ecosystem_type: "mangrove",
    area_value: "4.5000",
    area_unit: "hectares",
    record_kind: "baseline",
    observation_date: null,
    status: null,
    source_reference: null,
    source_document_id: null,
    recorded_by_id: "user-1",
    notes: null,
    verification_status: "unreviewed",
    verified_at: null,
    verified_by_id: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

test("ecosystem listing maps API fields and collects paginated records", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    const page = new URL(url).searchParams.get("page");
    return page === "1"
      ? jsonResponse({
        count: 2,
        next: "http://127.0.0.1:8000/api/v1/ecosystems/?page=2",
        previous: null,
        results: [ecosystemRecord("record-1")],
      })
      : jsonResponse({
        count: 2,
        next: null,
        previous: "http://127.0.0.1:8000/api/v1/ecosystems/?page=1",
        results: [ecosystemRecord("record-2", {
          mpa_id: "mpa-2",
          ecosystem_type: "coral-reef",
          area_value: "8.2500",
          record_kind: "monitoring",
          observation_date: "2026-02-01",
        })],
      });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await listEcosystemRecords({ mpa_id: " mpa-1 " });

  assert.equal(result.count, 2);
  assert.deepEqual(result.results.map((record) => [record.id, record.mpaId, record.ecosystemType]), [
    ["record-1", "mpa-1", "mangrove"],
    ["record-2", "mpa-2", "coral-reef"],
  ]);
  assert.equal(result.results[1].recordKind, "monitoring");
  assert.equal(result.results[1].observationDate, "2026-02-01");
  assert.equal(requests.length, 2);
  for (const [index, request] of requests.entries()) {
    const url = new URL(request);
    assert.equal(url.pathname, "/api/v1/ecosystems/");
    assert.equal(url.searchParams.get("mpa_id"), "mpa-1");
    assert.equal(url.searchParams.get("page"), String(index + 1));
  }
});

test("ecosystem create and update preserve payload fields including legacy unknown kind", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests: { method: string; url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = async (input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push({ method: init?.method ?? "GET", url: String(input), body });
    return jsonResponse(requests.length === 1
      ? ecosystemRecord("record-1", {
        ecosystem_type: "seagrass",
        area_value: "6.0000",
        record_kind: "baseline",
      })
      : ecosystemRecord("record-1", { record_kind: null }));
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const created = await createEcosystemRecord("mpa-1", {
    ecosystemType: "seagrass",
    areaValue: "6",
    areaUnit: "hectares",
    recordKind: "baseline",
    observationDate: null,
  });
  const updated = await updateEcosystemRecord("record-1", {
    recordKind: null,
  });

  assert.equal(created.ecosystemType, "seagrass");
  assert.equal(updated.recordKind, null);
  assert.deepEqual(requests.map(({ method, url }) => [method, new URL(url).pathname]), [
    ["POST", "/api/v1/mpas/mpa-1/ecosystems/"],
    ["PATCH", "/api/v1/ecosystems/record-1/"],
  ]);
  assert.deepEqual(requests[0].body, {
    ecosystem_type: "seagrass",
    area_value: "6",
    area_unit: "hectares",
    record_kind: "baseline",
    observation_date: null,
  });
  assert.deepEqual(requests[1].body, { record_kind: null });
});

test("verify and unverify post an empty body to the Admin commands and map the verification fields", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests: { method: string; url: string; body: unknown }[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ method: init?.method ?? "GET", url: String(input), body: JSON.parse(String(init?.body)) });
    return jsonResponse(requests.length === 1
      ? ecosystemRecord("record-1", { verification_status: "verified", verified_at: "2026-02-02T00:00:00Z", verified_by_id: "admin-1" })
      : ecosystemRecord("record-1"));
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const verified = await verifyEcosystemRecord("record-1");
  const returned = await unverifyEcosystemRecord("record-1");

  assert.deepEqual([verified.verificationStatus, verified.verifiedAt, verified.verifiedById], ["verified", "2026-02-02T00:00:00Z", "admin-1"]);
  assert.deepEqual([returned.verificationStatus, returned.verifiedAt, returned.verifiedById], ["unreviewed", null, null]);
  assert.deepEqual(requests.map(({ method, url }) => [method, new URL(url).pathname]), [
    ["POST", "/api/v1/ecosystems/record-1/verify/"],
    ["POST", "/api/v1/ecosystems/record-1/unverify/"],
  ]);
  assert.deepEqual(requests.map(({ body }) => body), [{}, {}]);
});

test("verification commands reject a different record, an empty id and responses without the release marker", async (t) => {
  const originalFetch = globalThis.fetch;
  let next: unknown = ecosystemRecord("other-record");
  globalThis.fetch = async () => jsonResponse(next);
  t.after(() => { globalThis.fetch = originalFetch; });

  await assert.rejects(() => verifyEcosystemRecord("record-1"), /different ecosystem record/);
  await assert.rejects(() => verifyEcosystemRecord("  "), /ecosystem record ID is required/);
  const { verification_status: _status, ...withoutMarker } = ecosystemRecord("record-1");
  next = withoutMarker;
  await assert.rejects(() => unverifyEcosystemRecord("record-1"), /invalid ecosystem record/);
  next = ecosystemRecord("record-1", { verification_status: "published" });
  await assert.rejects(() => verifyEcosystemRecord("record-1"), /invalid ecosystem record/);
});
