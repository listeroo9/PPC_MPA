import assert from "node:assert/strict";
import test from "node:test";
import { listAuditLogs } from "./audit.ts";
import { listMeatAssessments } from "./meat.ts";
import { listUsers } from "./identity.ts";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("MEAT list parses its page envelope and sends page parameters", async (t) => {
  const originalFetch = globalThis.fetch;
  const requested = { url: null as URL | null };
  globalThis.fetch = async (input) => {
    requested.url = new URL(String(input));
    return response({ count: 0, next: null, previous: null, results: [] });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await listMeatAssessments([], { page: 3, pageSize: 40 });

  assert.equal(result.count, 0);
  assert.deepEqual(result.results, []);
  assert.equal(requested.url?.searchParams.get("page"), "3");
  assert.equal(requested.url?.searchParams.get("page_size"), "40");
});

test("user list retains ordering and server filters while paging", async (t) => {
  const originalFetch = globalThis.fetch;
  const requested = { url: null as URL | null };
  globalThis.fetch = async (input) => {
    requested.url = new URL(String(input));
    return response({ count: 0, next: null, previous: null, results: [] });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await listUsers({
    page: 2,
    pageSize: 25,
    ordering: "-display_name",
    search: "alex",
    role: "staff",
    status: "active",
  });

  assert.equal(requested.url?.searchParams.get("page"), "2");
  assert.equal(requested.url?.searchParams.get("page_size"), "25");
  assert.equal(requested.url?.searchParams.get("ordering"), "-display_name");
  assert.equal(requested.url?.searchParams.get("search"), "alex");
  assert.equal(requested.url?.searchParams.get("role"), "staff");
  assert.equal(requested.url?.searchParams.get("status"), "active");
});

test("audit list retains filters when paging and forwards API failures", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const requested = { url: null as URL | null };
  globalThis.fetch = async (input) => {
    requested.url = new URL(String(input));
    return response({ count: 0, next: null, previous: null, results: [] });
  };
  const result = await listAuditLogs({
    page: 2,
    pageSize: 25,
    search: "boundary",
    status: "failed",
    user: "staff@example.invalid",
    action: "approve",
    module: "incidents",
    mpaId: "mpa-1",
    role: "staff",
    dateFrom: "2026-01-01",
    dateTo: "2026-01-31",
  });
  assert.equal(result.count, 0);
  assert.equal(requested.url?.searchParams.get("page"), "2");
  assert.equal(requested.url?.searchParams.get("page_size"), "25");
  assert.equal(requested.url?.searchParams.get("search"), "boundary");
  assert.equal(requested.url?.searchParams.get("status"), "failed");
  assert.equal(requested.url?.searchParams.get("user"), "staff@example.invalid");
  assert.equal(requested.url?.searchParams.get("action"), "approve");
  assert.equal(requested.url?.searchParams.get("module"), "incidents");
  assert.equal(requested.url?.searchParams.get("mpa_id"), "mpa-1");
  assert.equal(requested.url?.searchParams.get("role"), "staff");
  assert.equal(requested.url?.searchParams.get("date_from"), "2026-01-01");
  assert.equal(requested.url?.searchParams.get("date_to"), "2026-01-31");

  globalThis.fetch = async () => response({ detail: "Audit service unavailable." }, 503);
  await assert.rejects(listAuditLogs(), /Audit service unavailable/);
});

test("audit list maps the backend Failure status to Failed", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => response({
    count: 1,
    next: null,
    previous: null,
    results: [{
      id: "audit-1",
      timestamp: "2026-11-02T03:00:00Z",
      user: "admin@example.invalid",
      role: "admin",
      action: "Authentication failed",
      target: null,
      mpaId: null,
      mpaName: null,
      details: null,
      status: "Failure",
      ipAddress: null,
      device: null,
      browser: null,
      severity: null,
      module: "identity",
    }],
  });

  const result = await listAuditLogs();
  assert.equal(result.results[0].status, "Failed");
});

function auditRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "audit-x", timestamp: "2026-11-02T03:00:00Z", user: "admin@example.invalid", role: "admin",
    action: "a", target: null, mpaId: null, mpaName: null, details: null, status: "Success",
    ipAddress: null, device: null, browser: null, severity: null, module: "Approvals", ...overrides,
  };
}

test("audit list keeps approval decisions distinct from execution failures and never hides unknown statuses", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const statuses = ["Success", "success", "Failure", "failed", "approved", "rejected", "Quarantined"];
  globalThis.fetch = async () => response({
    count: statuses.length, next: null, previous: null,
    results: statuses.map((status, i) => auditRow({ id: `audit-${i}`, status })),
  });
  const result = await listAuditLogs();
  assert.deepEqual(result.results.map((r) => r.status), ["Success", "Success", "Failed", "Failed", "Approved", "Rejected", "Other"]);
  assert.equal(result.results[6].rawStatus, "Quarantined");
  assert.equal(result.results[4].rawStatus, "approved");
});

test("audit list still rejects genuinely malformed entries", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  for (const bad of [{ status: "" }, { status: null }, { status: 5 }, { id: 7 }, { module: 3 }]) {
    globalThis.fetch = async () => response({ count: 1, next: null, previous: null, results: [auditRow(bad)] });
    await assert.rejects(listAuditLogs(), /invalid audit log entry/);
  }
});

test("audit list forwards approved and rejected status filters", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let seen = "";
  globalThis.fetch = async (input) => { seen = String(input); return response({ count: 0, next: null, previous: null, results: [] }); };
  await listAuditLogs({ status: "rejected" });
  assert.match(seen, /status=rejected/);
});
