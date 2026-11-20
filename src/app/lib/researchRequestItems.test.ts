import assert from "node:assert/strict";
import test from "node:test";

import type { ResearchRequestItem } from "../api/researchRequests.ts";
import {
  changeMode,
  decisionsToPayload,
  draftsToPayload,
  emptyDraft,
  initialDecision,
  needsResearcherConfirmation,
  summarizeDecision,
  validateDecisions,
  validateDrafts,
  type DatasetDraft,
} from "./researchRequestItems.ts";

const A = { id: "00000000-0000-0000-0000-00000000000a", label: "MPA A" };
const B = { id: "00000000-0000-0000-0000-00000000000b", label: "MPA B" };
const X = { id: "00000000-0000-0000-0000-0000000000aa", label: "ORD X" };
const direct = (scope: string) => scope !== "ordinances:read";

test("one and several both become 'selected'; datasets keep independent targets", () => {
  const drafts: DatasetDraft[] = [
    { ...emptyDraft("mpas:read"), mode: "several", targets: [A, B] },
    { ...emptyDraft("ecosystems:read"), mode: "one", targets: [A] },
    { ...emptyDraft("ordinances:read"), mode: "assisted", description: "  The ordinance of A  ", targets: [] },
    { ...emptyDraft("incident-stats:read"), mode: "all" },
  ];
  assert.deepEqual(validateDrafts(drafts, { directSelection: direct }), []);
  assert.deepEqual(draftsToPayload(drafts), [
    { scope: "mpas:read", targetMode: "selected", targetIds: [A.id, B.id] },
    { scope: "ecosystems:read", targetMode: "selected", targetIds: [A.id] },
    { scope: "ordinances:read", targetMode: "assisted", description: "The ordinance of A" },
    { scope: "incident-stats:read", targetMode: "all" },
  ]);
});

test("assisted keeps optional picks and is never converted to all", () => {
  const draft = { ...emptyDraft("spatial:read"), mode: "assisted" as const, description: "A and its reef", targets: [A] };
  assert.deepEqual(draftsToPayload([draft]), [{ scope: "spatial:read", targetMode: "assisted", targetIds: [A.id], description: "A and its reef" }]);
  assert.equal(changeMode(draft, "all").targets.length, 0);
  assert.deepEqual(changeMode({ ...draft, mode: "several", targets: [A, B] }, "one").targets, [A]);
});

test("draft validation catches every invalid shape", () => {
  const cases: Array<[DatasetDraft, RegExp]> = [
    [emptyDraft("mpas:read"), /Choose which records/],
    [{ ...emptyDraft("mpas:read"), mode: "one", targets: [] }, /Select one record/],
    [{ ...emptyDraft("mpas:read"), mode: "one", targets: [A, B] }, /Select one record/],
    [{ ...emptyDraft("mpas:read"), mode: "several", targets: [] }, /at least one/],
    [{ ...emptyDraft("mpas:read"), mode: "several", targets: [A, A] }, /selected twice/],
    [{ ...emptyDraft("ordinances:read"), mode: "one", targets: [X] }, /Describe them instead/],
    [{ ...emptyDraft("mpas:read"), mode: "assisted", description: "   " }, /Describe the records/],
    [{ ...emptyDraft("mpas:read"), mode: "assisted", description: "x".repeat(1001) }, /under 1000/],
    [{ ...emptyDraft("mpas:read"), mode: "all", targets: [A] }, /cannot also list/],
  ];
  for (const [draft, message] of cases) {
    const problems = validateDrafts([draft], { directSelection: direct });
    assert.ok(problems.some((problem) => message.test(problem.message)), `${JSON.stringify(draft)} -> ${JSON.stringify(problems)}`);
  }
  const many = Array.from({ length: 3 }, (_, index) => ({ id: `id-${index}`, label: `M${index}` }));
  assert.ok(validateDrafts([{ ...emptyDraft("mpas:read"), mode: "several", targets: many }], { directSelection: direct, maxTargets: 2 }).length);
});

function item(overrides: Partial<ResearchRequestItem>): ResearchRequestItem {
  return {
    id: "item-1", scope: "mpas:read", targetKind: "mpa", targetMode: "selected", assistedDescription: null,
    decision: "pending", resolutionNote: null,
    targets: [
      { id: A.id, label: "MPA A", origin: "researcher", currentlyAvailable: true },
      { id: B.id, label: "MPA B", origin: "researcher", currentlyAvailable: true },
    ],
    ...overrides,
  };
}

test("Admin decisions narrow only and build the item payload", () => {
  const selected = item({});
  const all = item({ id: "item-2", scope: "ecosystems:read", targetMode: "all", targets: [] });
  const assisted = item({ id: "item-3", scope: "ordinances:read", targetKind: "ordinance", targetMode: "assisted", assistedDescription: "The ordinance", targets: [] });
  const rejected = item({ id: "item-4", scope: "spatial:read", targetMode: "all", targets: [] });
  const drafts = [
    { ...initialDecision(selected), keepIds: [A.id] },
    { ...initialDecision(all), narrowAll: true, narrowedTargets: [B] },
    { ...initialDecision(assisted), matchedTargets: [X], resolutionNote: "Matched by number" },
    { ...initialDecision(rejected), decision: "rejected" as const },
  ];
  assert.deepEqual(validateDecisions(drafts, [selected, all, assisted, rejected]), []);
  assert.deepEqual(decisionsToPayload(drafts), [
    { requestItemId: "item-1", decision: "approved", targetMode: "selected", targetIds: [A.id] },
    { requestItemId: "item-2", decision: "approved", targetMode: "selected", targetIds: [B.id] },
    { requestItemId: "item-3", decision: "approved", targetMode: "selected", targetIds: [], matchedTargetIds: [X.id], resolutionNote: "Matched by number" },
    { requestItemId: "item-4", decision: "rejected" },
  ]);
  assert.equal(needsResearcherConfirmation(drafts), true);
  assert.match(summarizeDecision(drafts[0], 2), /1 of 2 selected record/);
  assert.match(summarizeDecision(drafts[2], 0), /researcher must confirm/);
});

test("Admin decision validation refuses widening and incomplete matches", () => {
  const selected = item({});
  const assisted = item({ id: "item-3", targetMode: "assisted", assistedDescription: "d", targets: [] });
  const widen = [{ ...initialDecision(selected), keepIds: [A.id, "foreign-id"] }, initialDecision(assisted)];
  const messages = validateDecisions(widen, [selected, assisted]).map((problem) => problem.message).join(" | ");
  assert.match(messages, /Only the researcher's own selections/);
  assert.match(messages, /Match at least one record/);
  const noNote = [initialDecision(selected), { ...initialDecision(assisted), matchedTargets: [X] }];
  assert.match(validateDecisions(noNote, [selected, assisted]).map((p) => p.message).join(" "), /Explain how the matched records/);
  const everythingRejected = [{ ...initialDecision(selected), decision: "rejected" as const }];
  assert.match(validateDecisions(everythingRejected, [selected]).map((p) => p.message).join(" "), /Use Reject request instead/);
});
