import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getParentBoundaryAvailability } from "./manualMpaSpatial.ts";
import { getParentApplyDependency, parentApplyBlockedReason } from "./parentApplyDependency.ts";

const draftVersion = { id: "draft", status: "draft" as const, verificationStatus: "unreviewed" as const, createdAt: "2026-11-01" };
const currentVersion = { id: "current", status: "current" as const, verificationStatus: "verified" as const, createdAt: "2026-11-02" };

function parentOption(boundaryVersions: Array<typeof draftVersion | typeof currentVersion>) {
  const availability = getParentBoundaryAvailability({ boundaryVersions } as never);
  return {
    id: "main-reserve",
    name: "Main Reserve Boundary",
    boundaryStatus: availability.statusLabel,
    hasCurrentBoundary: availability.hasCurrentBoundary,
  };
}

test("top-level components have no parent dependency and are never blocked", () => {
  assert.equal(getParentApplyDependency(undefined, [parentOption([draftVersion])]), undefined);
  assert.equal(getParentApplyDependency("", [parentOption([draftVersion])]), undefined);
  assert.equal(parentApplyBlockedReason({ parentComponentId: null, parentCurrentBoundary: null }), undefined);
});

test("child Draft with a Draft-only parent is blocked with the parent's actual name", () => {
  const dependency = getParentApplyDependency("main-reserve", [parentOption([draftVersion])]);
  assert.deepEqual(dependency, {
    parentName: "Main Reserve Boundary",
    parentBoundaryStatus: "Draft / Unreviewed",
    blocked: true,
    message: "Apply Main Reserve Boundary first.",
  });
});

test("child with a parent that has no recorded boundary is blocked", () => {
  const dependency = getParentApplyDependency("main-reserve", [parentOption([])]);
  assert.equal(dependency?.blocked, true);
  assert.equal(dependency?.parentBoundaryStatus, "No recorded boundary");
});

test("parent becoming Current clears the parent-dependency block", () => {
  const before = getParentApplyDependency("main-reserve", [parentOption([draftVersion])]);
  const after = getParentApplyDependency("main-reserve", [parentOption([draftVersion, currentVersion])]);
  assert.equal(before?.blocked, true);
  assert.deepEqual(after, {
    parentName: "Main Reserve Boundary",
    parentBoundaryStatus: "Current / Verified",
    blocked: false,
  });
});

test("a missing or retired parent blocks Apply", () => {
  assert.equal(getParentApplyDependency("gone", [parentOption([currentVersion])])?.blocked, true);
  assert.match(
    parentApplyBlockedReason({
      parentComponentId: "p",
      parent: { name: "Main Reserve Boundary", status: "retired" },
      parentCurrentBoundary: { id: "current" },
    }) ?? "",
    /not active/,
  );
});

test("Map Editor reason distinguishes loading, missing, error and Current parent states", () => {
  const parent = { name: "Main Reserve Boundary", status: "active" };
  assert.equal(
    parentApplyBlockedReason({ parentComponentId: "p", parent, parentCurrentBoundary: null }),
    "Apply Main Reserve Boundary first.",
  );
  assert.match(
    parentApplyBlockedReason({ parentComponentId: "p", parent, parentCurrentBoundary: undefined }) ?? "",
    /Checking the Current boundary of Main Reserve Boundary/,
  );
  assert.match(
    parentApplyBlockedReason({ parentComponentId: "p", parent, parentCurrentBoundary: null, parentBoundaryError: "Network down" }) ?? "",
    /could not be confirmed: Network down/,
  );
  assert.equal(
    parentApplyBlockedReason({ parentComponentId: "p", parent, parentCurrentBoundary: { id: "current" } }),
    undefined,
  );
});

test("boundary dialog disables Apply (not Save Draft) when a parent block reason is supplied", () => {
  const dialog = readFileSync(new URL("../components/BackendBoundaryDraftDialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /if \(!canApply \|\| !onApply \|\| applyBlockedReason\) return;/);
  assert.match(dialog, /!geometry\.trim\(\) \|\| Boolean\(applyBlockedReason\)/);
  assert.match(dialog, /\{saving \? "Saving…" : "Save Draft"\}/);
  const saveButton = dialog.slice(dialog.indexOf("handleSave()} disabled="), dialog.indexOf('"Save Draft"'));
  assert.doesNotMatch(saveButton, /applyBlockedReason/);

  const editor = readFileSync(new URL("../pages/MapEditor.tsx", import.meta.url), "utf8");
  const wiring = editor.match(/applyBlockedReason=\{isAdmin \? boundaryApplyBlockedReason\(boundaryDraftComponent\) : undefined\}/g) ?? [];
  // Phase 2E-B/C: the Map Editor renders ONE shared boundary dialog (Boundary Management, which had a second copy, was removed), so
  // every boundary dialog in the editor passes the parent dependency exactly when this single element does.
  assert.equal((editor.match(/<BackendBoundaryDraftDialog\b/g) ?? []).length, 1, "the Map Editor has one boundary dialog element");
  assert.equal(wiring.length, 1, "the Map Editor boundary dialog must pass the parent dependency");
  assert.match(editor, /parentCurrentBoundary: currentBoundaries\[component\.parentComponentId\]/);
});

test("record card keeps Staff on Submit for Approval and shows Apply only for Draft boundaries", () => {
  const card = readFileSync(new URL("../components/ManualBoundaryComponentCard.tsx", import.meta.url), "utf8");
  assert.match(card, /recordedBoundary\?\.status === "draft" && recordedBoundary\.id/);
  assert.match(card, /isAdmin && onApplyDraft && \(/);
  assert.match(card, /!isAdmin && onSubmitDraft/);
  assert.match(card, /\{parentDependency\.message\}/);
});
