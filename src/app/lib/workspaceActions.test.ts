import assert from "node:assert/strict";
import test from "node:test";

import { componentWorkspaceActions, mpaWorkspaceActions, ownsBoundaryDraft } from "./workspaceActions.ts";

const admin = { isAdmin: true, isStaff: true, userId: "admin-1" };
const staff = { isAdmin: false, isStaff: true, userId: "staff-1" };
const nobody = { isAdmin: false, isStaff: false, userId: "viewer" };
const active = { status: "active", archived: false };
const archived = { status: "archived", archived: true };
const history = (...versions: Array<[string, string, string | null]>) =>
  versions.map(([id, status, createdBy]) => ({ boundary_version_id: id, status, created_by_id: createdBy }));
const loaded = (versions = history(["bv-cur", "current", "admin-1"]), hasCurrentBoundary = true) =>
  ({ history: versions, historyLoading: false, hasCurrentBoundary });

test("MPA lifecycle follows the MPA state, and adding components needs an active MPA", () => {
  assert.deepEqual(mpaWorkspaceActions(admin, active).lifecycle, { kind: "mpa-archive", label: "Archive MPA", direct: true });
  assert.deepEqual(mpaWorkspaceActions(admin, archived).lifecycle, { kind: "mpa-reactivate", label: "Reactivate MPA", direct: true });
  assert.deepEqual(mpaWorkspaceActions(staff, active).lifecycle, { kind: "mpa-archive", label: "Request archive", direct: false });
  assert.deepEqual(mpaWorkspaceActions(staff, archived).lifecycle, { kind: "mpa-reactivate", label: "Request reactivation", direct: false });
  assert.deepEqual(mpaWorkspaceActions(staff, { status: "active", archived: true }).lifecycle?.kind, "mpa-reactivate", "the archive flag wins");
  assert.equal(mpaWorkspaceActions(admin, active).addComponent?.label, "Add component");
  assert.equal(mpaWorkspaceActions(staff, active).addComponent?.label, "Propose new component");
  const blocked = mpaWorkspaceActions(admin, archived);
  assert.equal(blocked.addComponent, null);
  assert.match(blocked.addComponentUnavailableReason ?? "", /Reactivate this MPA/);
  assert.match(mpaWorkspaceActions(admin, { status: "pending" }).addComponentUnavailableReason ?? "", /only be created or edited on an active MPA/);
  assert.deepEqual(mpaWorkspaceActions(nobody, active), { metadata: null, lifecycle: null, addComponent: null });
});

test("the full MPA metadata dialog stays reachable: a direct edit for Admins, a proposal for Staff, not for an archived MPA", () => {
  assert.deepEqual(mpaWorkspaceActions(admin, active).metadata, { label: "Edit MPA metadata" });
  assert.deepEqual(mpaWorkspaceActions(staff, active).metadata, { label: "Propose metadata change" });
  assert.deepEqual(mpaWorkspaceActions(admin, { status: "pending" }).metadata, { label: "Edit MPA metadata" }, "only archiving blocks metadata");
  const archivedActions = mpaWorkspaceActions(staff, archived);
  assert.equal(archivedActions.metadata, null);
  assert.equal(archivedActions.metadataUnavailableReason, archivedActions.addComponentUnavailableReason, "one shared reason for an archived MPA");
  assert.match(archivedActions.metadataUnavailableReason ?? "", /before editing its metadata or adding components/);
});

test("component actions: role labels, retirement for active components, reactivation only for retired ones", () => {
  const forAdmin = componentWorkspaceActions(admin, active, { status: "active" }, loaded());
  assert.equal(forAdmin.metadata?.label, "Edit component");
  assert.deepEqual(forAdmin.lifecycle, { kind: "component-retire", label: "Retire component", direct: true });
  assert.equal(forAdmin.revision?.label, "Create boundary revision");
  const forStaff = componentWorkspaceActions(staff, active, { status: "active" }, loaded());
  assert.deepEqual(forStaff.lifecycle, { kind: "component-retire", label: "Request retirement", direct: false });
  assert.deepEqual(componentWorkspaceActions(admin, active, { status: "retired" }, loaded()).lifecycle, { kind: "component-reactivate", label: "Reactivate component", direct: true });
  assert.equal(forStaff.metadata?.label, "Propose component change");
  assert.equal(forStaff.revision?.label, "Propose boundary revision");
  const retired = componentWorkspaceActions(staff, active, { status: "retired" }, loaded());
  assert.deepEqual(retired, { revision: null, metadata: null, lifecycle: { kind: "component-reactivate", label: "Request component reactivation", direct: false }, note: "Retired components are read-only." });
  const inactiveMpa = componentWorkspaceActions(admin, archived, { status: "active" }, loaded());
  assert.equal(inactiveMpa.revision, null);
  assert.equal(inactiveMpa.metadata, null);
  assert.equal(inactiveMpa.lifecycle, null);
  assert.match(inactiveMpa.note ?? "", /read-only/);
  assert.deepEqual(componentWorkspaceActions(nobody, active, { status: "active" }, loaded()), { revision: null, metadata: null, lifecycle: null });
});

test("a new boundary revision can start without a draft; an own draft is continued, never duplicated", () => {
  const noBoundary = componentWorkspaceActions(staff, active, { status: "active" }, loaded([], false));
  assert.deepEqual(noBoundary.revision, { kind: "create", label: "Create initial boundary draft", disabled: false, notices: [] });
  assert.equal(componentWorkspaceActions(admin, active, { status: "active" }, loaded([], false)).revision?.label, "Create boundary");
  const own = componentWorkspaceActions(staff, active, { status: "active" }, loaded(history(["bv-cur", "current", "admin-1"], ["bv-own", "draft", "staff-1"])));
  assert.deepEqual(own.revision, { kind: "continue", label: "Continue boundary draft", draftId: "bv-own", disabled: false, notices: [] });
  const adminOnStaffDraft = componentWorkspaceActions(admin, active, { status: "active" }, loaded(history(["bv-own", "draft", "staff-1"]), false));
  assert.equal(adminOnStaffDraft.revision?.kind, "continue", "an Admin may continue any draft");
});

test("revision creation is disabled while history loads, while a revision is pending, and for another user's draft", () => {
  const loading = componentWorkspaceActions(staff, active, { status: "active" }, { history: undefined, historyLoading: true, hasCurrentBoundary: true });
  assert.equal(loading.revision?.disabled, true);
  const pending = componentWorkspaceActions(staff, active, { status: "active" }, loaded(history(["bv-cur", "current", "admin-1"], ["bv-p", "pending", "staff-1"])));
  assert.equal(pending.revision?.kind, "create");
  assert.equal(pending.revision?.disabled, true);
  assert.deepEqual(pending.revision?.notices, ["A boundary revision is already pending for this component."]);
  const pendingWithOwnDraft = componentWorkspaceActions(staff, active, { status: "active" }, loaded(history(["bv-p", "pending", "staff-1"], ["bv-own", "draft", "staff-1"])));
  assert.equal(pendingWithOwnDraft.revision?.disabled, true, "a pending revision blocks continuing a draft too");
  const otherDraft = componentWorkspaceActions(staff, active, { status: "active" }, loaded(history(["bv-other", "draft", "other-staff"])));
  assert.equal(otherDraft.revision?.kind, "create");
  assert.equal(otherDraft.revision?.disabled, true);
  assert.match(otherDraft.revision?.notices[0] ?? "", /Another user owns the open boundary draft/);
});

test("draft ownership matches the Map Editor rule", () => {
  assert.equal(ownsBoundaryDraft(admin, "someone"), true);
  assert.equal(ownsBoundaryDraft(staff, "staff-1"), true);
  assert.equal(ownsBoundaryDraft(staff, "other"), false);
  assert.equal(ownsBoundaryDraft(staff, null), false);
  assert.equal(ownsBoundaryDraft({ isAdmin: false, isStaff: true, userId: null }, null), false);
});
