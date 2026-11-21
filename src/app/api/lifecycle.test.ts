import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import { ApiError } from "./errors.ts";
import { archiveMpa, reactivateMpa } from "./mpas.ts";
import { reactivateComponent, retireComponent } from "./spatial.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

function capture(status = 200, body: unknown = {}) {
  const requests: Array<{ url: URL; method: string; body: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: new URL(String(input), "http://localhost"), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return requests;
}

test("direct Admin lifecycle calls use the Admin endpoints and never the approvals endpoint", async () => {
  const requests = capture();
  await archiveMpa("mpa-1", "  Seasonal closure ended.  ");
  await reactivateMpa("mpa-1");
  await reactivateMpa("mpa-1", "Reopened");
  await retireComponent("comp-1", "Merged", { publicVisibilityAcknowledgement: { mpaId: "mpa-1" } });
  await retireComponent("comp-1", "Merged");
  await reactivateComponent("comp-1");
  assert.deepEqual(requests.map((request) => `${request.method} ${request.url.pathname}`), [
    "POST /api/v1/mpas/mpa-1/archive/",
    "POST /api/v1/mpas/mpa-1/reactivate/",
    "POST /api/v1/mpas/mpa-1/reactivate/",
    "POST /api/v1/components/comp-1/retire/",
    "POST /api/v1/components/comp-1/retire/",
    "POST /api/v1/components/comp-1/reactivate/",
  ]);
  assert.deepEqual(requests.map((request) => request.body), [
    { reason: "Seasonal closure ended." },
    {},
    { reason: "Reopened" },
    { reason: "Merged", public_visibility_acknowledgement: { mpa_id: "mpa-1" } },
    { reason: "Merged" },
    {},
  ]);
  assert.ok(requests.every((request) => !request.url.pathname.includes("/approvals/")));
});

test("archive and retirement refuse a blank reason before any request is sent", async () => {
  const requests = capture();
  await assert.rejects(() => archiveMpa("mpa-1", "   "), (error) => error instanceof ApiError && error.code === "LIFECYCLE_REASON_REQUIRED");
  await assert.rejects(() => retireComponent("comp-1", ""), (error) => error instanceof ApiError && error.code === "LIFECYCLE_REASON_REQUIRED");
  await assert.rejects(() => archiveMpa(" ", "x"), ApiError);
  assert.deepEqual(requests, []);
});

test("backend refusals surface as ApiError with the status", async () => {
  capture(403, { detail: "forbidden" });
  await assert.rejects(() => archiveMpa("mpa-1", "x"), (error) => error instanceof ApiError && error.status === 403);
  capture(409, { code: "approval_request_conflict", issues: [{ code: "unacknowledged_public_visibility_conflict", detail: "d", context: { mpa_id: "mpa-1" } }] });
  await assert.rejects(() => retireComponent("comp-1", "x"), (error) => error instanceof ApiError && error.status === 409);
});
