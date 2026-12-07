import assert from "node:assert/strict";
import test from "node:test";

import { ApiError } from "../api/errors.ts";
import type { ApprovalSubmission } from "../api/approvals.ts";
import type { RecordProposalPlan } from "./recordProposalPlan.ts";
import { SafeguardCancelled } from "./proposalSafeguards.ts";
import { mapMpaMetadataPatch } from "../api/mpas.ts";
import {
  describeProposalStop,
  executeRecordProposal,
  isAmbiguousFailure,
  payloadMatches,
  ProposalRetryBlocked,
  reconcileAmbiguousSubmission,
  type PendingRequestRef,
  type ProposalLedger,
  type RecordProposalDeps,
} from "./recordProposalSubmission.ts";

const plan: RecordProposalPlan = {
  steps: [
    { key: "mpa-update", kind: "mpa-update", label: "MPA details", changes: { name: "Renamed" } },
    { key: "component-update:c1", kind: "component-update", label: "Component “Core”", componentId: "c1", payload: { name: "Core 2" } },
    { key: "boundary:c2", kind: "boundary", label: "Boundary correction for “Buffer”", componentId: "c2", input: { geometry: { type: "MultiPolygon", coordinates: [] } } },
  ],
};

type StoredRequest = PendingRequestRef & { payload: unknown };

interface Harness {
  deps: RecordProposalDeps;
  sent: string[];
  store: StoredRequest[];
}

interface Failure {
  error: unknown;
  /** The request reached the server and was stored before the response was lost. */
  stored?: boolean;
  /** Requests filed meanwhile by the same account elsewhere (another tab, device or session). */
  foreign?: Omit<StoredRequest, "id">[];
}

/** A fake backend: `fail` decides, per call label, whether to throw (and whether the request was stored first). */
function harness(fail: (call: string, attempt: number) => Failure | null = () => null): Harness {
  const sent: string[] = [];
  const store: StoredRequest[] = [];
  const attempts = new Map<string, number>();
  let counter = 0;
  const file = (request: Omit<StoredRequest, "id">) => { const id = `r${++counter}`; store.push({ id, ...request }); return id; };
  const call = async <T,>(label: string, request: Omit<StoredRequest, "id"> | null, result: (id: string) => T): Promise<T> => {
    const attempt = (attempts.get(label) ?? 0) + 1;
    attempts.set(label, attempt);
    const failure = fail(label, attempt);
    if (failure) {
      for (const other of failure.foreign ?? []) file(other);
      if (failure.stored) { sent.push(label); if (request) file(request); }
      throw failure.error;
    }
    sent.push(label);
    return result(request ? file(request) : `r${++counter}`);
  };
  const draftStatuses = new Map<string, string>();
  return {
    sent,
    store,
    deps: {
      submitMetadata: (changes, reason) => call(`mpa/update ${JSON.stringify(changes)} ${reason}`,
        { requestType: "mpa", action: "update", targetMpaId: "mpa-1", targetSpatialComponentId: null, reason: reason || null, payload: mapMpaMetadataPatch(changes) },
        (requestId) => ({ requestId })),
      submitProposal: (submission: ApprovalSubmission) => {
        const s = submission as { request_type: string; action: string; target_mpa_id?: string; target_spatial_component_id?: string; reason?: string; proposed_payload?: unknown };
        return call(`${s.request_type}/${s.action} ${s.reason ?? ""}`,
          { requestType: s.request_type, action: s.action, targetMpaId: s.target_mpa_id ?? null, targetSpatialComponentId: s.target_spatial_component_id ?? null, reason: s.reason ?? null, payload: s.proposed_payload },
          (requestId) => ({ requestId }));
      },
      saveDraft: (componentId, _input, ownDraftId) => call(`draft ${componentId} ${ownDraftId ?? "new"}`, null, () => { draftStatuses.set("d1", "draft"); return { draftId: "d1" }; }),
      submitDraft: (draftId) => call(`submit ${draftId}`, null, (requestId) => { draftStatuses.set(draftId, "pending"); return { requestId }; }),
      draftStatus: async (draftId) => draftStatuses.get(draftId) ?? "draft",
      pendingRequests: async (requestType, action, target) => store.filter((request) => request.requestType === requestType && request.action === action
        && (target.componentId ? request.targetSpatialComponentId === target.componentId : request.targetMpaId === target.mpaId)),
      requestPayload: async (requestId) => store.find((request) => request.id === requestId)?.payload,
    },
  };
}

test("every step is filed in order, with the reason on each proposal that carries one", async () => {
  const h = harness();
  const result = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger: new Map(), reason: " typo ", deps: h.deps });
  assert.equal(result.complete, true);
  assert.deepEqual(h.sent, ['mpa/update {"name":"Renamed"} typo', "mpa_component/update typo", "draft c2 new", "submit d1"]);
  assert.deepEqual(result.outcomes.map((outcome) => outcome.status), ["submitted", "submitted", "submitted"]);
  // The boundary submission carries no reason (existing API): the outcome says so instead of implying it was attached.
  assert.equal(result.outcomes[1].detail, undefined);
  assert.match(result.outcomes[2].detail ?? "", /Submitted without your reason: a boundary submission does not carry one\./);
  const withoutReason = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger: new Map(), reason: "", deps: harness().deps });
  assert.equal(withoutReason.outcomes[2].detail, undefined, "no note when no reason was given");
});

test("a definitive refusal stops the run: earlier requests stay filed, later ones are not attempted, and a retry never re-sends a filed one", async () => {
  const refused = new ApiError("Component name already used.", { status: 400, code: "validation_error" });
  const h = harness((label, attempt) => label.startsWith("mpa_component/update") && attempt === 1 ? { error: refused } : null);
  const ledger: ProposalLedger = new Map();
  const first = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger, reason: "", deps: h.deps });
  assert.equal(first.complete, false);
  assert.deepEqual(first.outcomes.map((outcome) => outcome.status), ["submitted", "failed", "not-attempted"]);
  assert.match(describeProposalStop(first), /Already filed and waiting for Admin review: MPA details/);

  const retry = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger, reason: "", deps: h.deps });
  assert.equal(retry.complete, true);
  assert.equal(h.sent.filter((label) => label.startsWith("mpa/update")).length, 1, "the filed metadata proposal is not sent again");
});

test("an ambiguous failure that DID reach the server is reconciled as filed (the new request holds exactly what was sent)", async () => {
  const lost = new ApiError("Network error", { code: "NETWORK_ERROR" });
  const h = harness((label, attempt) => label.startsWith("mpa/update") && attempt === 1 ? { error: lost, stored: true } : null);
  const result = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger: new Map(), reason: "", deps: h.deps });
  assert.equal(result.complete, true);
  assert.match(result.outcomes[0].detail ?? "", /^Confirmed after a connection problem: the new request holds exactly these changes\./);
});

test("an ambiguous failure that cannot be reconciled is uncertain and blocks every retry", async () => {
  const lost = new ApiError("Network error", { code: "NETWORK_ERROR" });
  const h = harness((label) => label.startsWith("mpa_component/update") ? { error: lost } : null);
  const ledger: ProposalLedger = new Map();
  const result = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger, reason: "", deps: h.deps });
  assert.deepEqual(result.outcomes.map((outcome) => outcome.status), ["submitted", "uncertain", "not-attempted"]);
  await assert.rejects(executeRecordProposal({ mpaId: "mpa-1", plan, ledger, reason: "", deps: h.deps }), ProposalRetryBlocked);
});

test("a 5xx with no new request visible is NOT proof that nothing was filed: uncertain, never re-sent; a 4xx refusal is a failure; a cancelled safeguard sends nothing", async () => {
  const serverError = new ApiError("Server error", { status: 500 });
  const h = harness((label, attempt) => label.startsWith("mpa_component/update") && attempt === 1 ? { error: serverError } : null);
  const ledger: ProposalLedger = new Map();
  const first = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger, reason: "", deps: h.deps });
  assert.equal(first.outcomes[1].status, "uncertain");
  assert.match(first.outcomes[1].detail ?? "", /no matching request is visible yet\. It may still have been filed/);
  await assert.rejects(executeRecordProposal({ mpaId: "mpa-1", plan, ledger, reason: "", deps: h.deps }), ProposalRetryBlocked);
  assert.equal(h.sent.filter((label) => label.startsWith("mpa_component/update")).length, 0, "never re-sent");

  // A boundary draft save that fails with a 5xx may still have stored the draft: uncertain too.
  const draftLost = harness((label) => label.startsWith("draft ") ? { error: new ApiError("Server error", { status: 503 }) } : null);
  const boundary = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger: new Map(), reason: "", deps: draftLost.deps });
  assert.equal(boundary.outcomes[2].status, "uncertain");

  const refused = harness((label) => label.startsWith("mpa_component/update") ? { error: new ApiError("Invalid.", { status: 400, code: "validation_error" }) } : null);
  assert.equal((await executeRecordProposal({ mpaId: "mpa-1", plan, ledger: new Map(), reason: "", deps: refused.deps })).outcomes[1].status, "failed");

  const cancelled = harness((label) => label.startsWith("mpa/update") ? { error: new SafeguardCancelled() } : null);
  const stopped = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger: new Map(), reason: "", deps: cancelled.deps });
  assert.deepEqual(stopped.outcomes.map((outcome) => outcome.status), ["failed", "not-attempted", "not-attempted"]);
  assert.match(describeProposalStop(stopped), /No proposal was filed/);
  assert.equal(isAmbiguousFailure(new SafeguardCancelled()), false);
});

test("a boundary draft saved but not submitted is reported as a draft (never as filed); a retry only submits it", async () => {
  const refused = new ApiError("A pending boundary request already exists.", { status: 409 });
  const h = harness((label, attempt) => label === "submit d1" && attempt === 1 ? { error: refused } : null);
  const ledger: ProposalLedger = new Map();
  const first = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger, reason: "", deps: h.deps });
  assert.equal(first.outcomes[2].status, "draft-saved");
  assert.match(first.outcomes[2].detail ?? "", /saved but NOT submitted/);
  const retry = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger, reason: "", deps: h.deps });
  assert.equal(retry.complete, true);
  assert.equal(h.sent.filter((label) => label.startsWith("draft ")).length, 1, "the draft is not saved twice");
});

test("a lost response to the draft submission is confirmed by re-reading the draft's status", async () => {
  const lost = new ApiError("Network error", { code: "NETWORK_ERROR" });
  const h = harness((label, attempt) => label === "submit d1" && attempt === 1 ? { error: lost, stored: true } : null);
  // the fake stores the submission (status pending) only on success, so mark it here as the server would have
  const deps = { ...h.deps, draftStatus: async () => "pending" };
  const result = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger: new Map(), reason: "", deps });
  assert.equal(result.complete, true);
});

// POL-03 correction: a new request is this submission only when its content matches; the count of new requests alone proves nothing.
const lost = () => new ApiError("Network error", { code: "NETWORK_ERROR" });
const unrelatedComponentUpdate = { requestType: "mpa_component", action: "update", targetMpaId: "mpa-1", targetSpatialComponentId: "c1", reason: null, payload: { name: "Typed in another tab" } };

test("an unrelated request appearing during an ambiguous failure is never taken for this one: uncertain, not re-sent, retry blocked", async () => {
  // The request was lost before the server stored it; meanwhile the same account filed a different change from another tab.
  const h = harness((label) => label.startsWith("mpa_component/update") ? { error: lost(), foreign: [unrelatedComponentUpdate] } : null);
  const ledger: ProposalLedger = new Map();
  const result = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger, reason: "", deps: h.deps });
  assert.deepEqual(result.outcomes.map((outcome) => outcome.status), ["submitted", "uncertain", "not-attempted"]);
  assert.match(result.outcomes[1].detail ?? "", /could not be matched to these changes/);
  assert.equal(ledger.get("component-update:c1")?.requestId, undefined, "the unrelated request is not recorded as this one");
  assert.equal(h.sent.filter((label) => label.startsWith("mpa_component/update")).length, 0, "nothing reached the server for this step, and nothing was re-sent");
  await assert.rejects(executeRecordProposal({ mpaId: "mpa-1", plan, ledger, reason: "", deps: h.deps }), ProposalRetryBlocked);
  assert.equal(h.sent.filter((label) => label.startsWith("mpa_component/update")).length, 0, "a blocked retry sends nothing");
});

test("when this request AND an unrelated one appear, the one holding exactly these changes is identified", async () => {
  const h = harness((label, attempt) => label.startsWith("mpa_component/update") && attempt === 1
    ? { error: lost(), stored: true, foreign: [{ ...unrelatedComponentUpdate, reason: "Other tab" }] } : null);
  const ledger: ProposalLedger = new Map();
  const result = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger, reason: "", deps: h.deps });
  assert.equal(result.complete, true);
  const ours = h.store.find((request) => request.requestType === "mpa_component" && (request.payload as { name?: string }).name === "Core 2");
  assert.equal(ledger.get("component-update:c1")?.requestId, ours?.id);
});

test("a 5xx while an unrelated request appeared is uncertain, not a definite failure (it may have been stored)", async () => {
  const h = harness((label) => label.startsWith("mpa_component/update") ? { error: new ApiError("Server error", { status: 502 }), foreign: [unrelatedComponentUpdate] } : null);
  const result = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger: new Map(), reason: "", deps: h.deps });
  assert.equal(result.outcomes[1].status, "uncertain");
});

test("a declared-area change is never matched after an ambiguous failure (its legal source cannot be compared): uncertain", async () => {
  const areaPlan: RecordProposalPlan = { steps: [{ key: "mpa-update", kind: "mpa-update", label: "MPA details", changes: { declaredAreaHa: 12 } }] };
  const h = harness((label) => label.startsWith("mpa/update") ? { error: lost(), stored: true } : null);
  const ledger: ProposalLedger = new Map();
  const result = await executeRecordProposal({ mpaId: "mpa-1", plan: areaPlan, ledger, reason: "", deps: h.deps });
  assert.equal(h.store.length, 1, "the request did reach the server");
  assert.equal(result.outcomes[0].status, "uncertain", "but it is not asserted as an exact match");
  assert.equal(ledger.get("mpa-update")?.status, "uncertain");
});

test("an ambiguous submission whose new request cannot be read stays uncertain", async () => {
  const h = harness((label) => label.startsWith("mpa/update") ? { error: lost(), stored: true } : null);
  const deps = { ...h.deps, requestPayload: async () => { throw new ApiError("Network error", { code: "NETWORK_ERROR" }); } };
  const result = await executeRecordProposal({ mpaId: "mpa-1", plan, ledger: new Map(), reason: "", deps });
  assert.deepEqual(result.outcomes.map((outcome) => outcome.status), ["uncertain", "not-attempted", "not-attempted"]);
  assert.match(describeProposalStop(result), /check My Requests/);
});

test("reconciliation compares type, action, target, reason and the exact payload; two identical matches are unresolved", async () => {
  const expected = { requestType: "mpa_component" as const, action: "update" as const, targetComponentId: "c1", reason: "typo", payload: { name: "Core 2", display_order: 2 } };
  const ref = (id: string, overrides: Partial<PendingRequestRef> = {}): PendingRequestRef => ({ id, requestType: "mpa_component", action: "update", targetMpaId: "mpa-1", targetSpatialComponentId: "c1", reason: "typo", ...overrides });
  const payloads: Record<string, unknown> = {
    same: { display_order: 2, name: "Core 2" },
    extra: { name: "Core 2", display_order: 2, parent_component_id: null },
    otherTarget: { name: "Core 2", display_order: 2 },
    otherReason: { name: "Core 2", display_order: 2 },
    twin: { name: "Core 2", display_order: 2 },
  };
  const read = async (id: string) => payloads[id];
  const run = (after: PendingRequestRef[], before = new Set<string>()) => reconcileAmbiguousSubmission({ expected, before, after, requestPayload: read });
  assert.deepEqual(await run([]), { kind: "none-new" });
  assert.deepEqual(await run([ref("same")]), { kind: "filed", requestId: "same" }, "key order does not matter");
  assert.deepEqual(await run([ref("same")], new Set(["same"])), { kind: "none-new" }, "a request that existed before is not new");
  assert.deepEqual(await run([ref("extra")]), { kind: "unresolved", newRequests: 1 }, "an extra field means other content");
  assert.deepEqual(await run([ref("otherTarget", { targetSpatialComponentId: "c9" })]), { kind: "unresolved", newRequests: 1 });
  assert.deepEqual(await run([ref("otherReason", { reason: "something else" })]), { kind: "unresolved", newRequests: 1 });
  assert.deepEqual(await run([ref("otherReason", { action: "create" })]), { kind: "unresolved", newRequests: 1 });
  assert.deepEqual(await run([ref("same"), ref("twin")]), { kind: "unresolved", newRequests: 2 }, "two identical candidates cannot be told apart");
  assert.deepEqual(await run([ref("same"), ref("otherReason", { reason: "x" })]), { kind: "filed", requestId: "same" });

  // Any stored key that was not sent from here means other content.
  assert.equal(payloadMatches({ declared_area_ha: 12 }, { declared_area_ha: 12, declared_area_source: { justification: "x" } }), false);
  // A request whose supporting information is not known here (the declared-area source) is never matched, even with one candidate.
  assert.deepEqual(await reconcileAmbiguousSubmission({ expected: { ...expected, comparable: false }, before: new Set(), after: [ref("same")], requestPayload: read }),
    { kind: "unresolved", newRequests: 1 });
  assert.equal(payloadMatches({ declared_area_ha: 12 }, { declared_area_ha: 12.5 }), false);
  assert.equal(payloadMatches({ description: null }, { description: null }), true);
  assert.equal(payloadMatches({ description: null }, {}), false);
  assert.equal(payloadMatches({ name: "A" }, null), false);
});

test("a retry whose changes differ from what was filed is refused", async () => {
  const ledger: ProposalLedger = new Map([["mpa-update", { fingerprint: "something else", status: "submitted" }]]);
  await assert.rejects(executeRecordProposal({ mpaId: "mpa-1", plan, ledger, reason: "", deps: harness().deps }), ProposalRetryBlocked);
});
