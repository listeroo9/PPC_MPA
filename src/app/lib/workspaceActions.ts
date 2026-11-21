/**
 * The single source of which management actions the Map Editor workspace offers for the selected MPA and component, by role and state
 * (Phase 2E-B; the separate Boundary Management view these rules came from was removed in Phase 2E-C). Every action still runs through
 * the existing handlers, dialogs and backend permission checks. This module only decides visibility, labels and why an action is
 * unavailable. It performs no writes.
 */

export type WorkspaceLifecycleKind = "mpa-archive" | "mpa-reactivate" | "component-retire" | "component-reactivate";

export interface WorkspaceMpaState {
  status: string;
  archived?: boolean;
}

export interface WorkspaceComponentState {
  status?: string;
}

/** The boundary-history fields the decision needs (the backend boundary-version list). */
export interface WorkspaceBoundaryVersion {
  boundary_version_id: string;
  status: string;
  created_by_id?: string | null;
}

export interface WorkspaceRole {
  isAdmin: boolean;
  isStaff: boolean;
  userId?: string | null;
}

export interface MpaWorkspaceActions {
  /**
   * The full MPA metadata dialog: a direct edit for Admins, an approval proposal for Staff. It covers fields the record's Edit form does
   * not (date established, the free-form location description, public description and history, every supported MPA type). Not offered
   * for an archived MPA, which must be reactivated first.
   */
  metadata: { label: string } | null;
  metadataUnavailableReason?: string;
  /** Archive or reactivate: done directly by an Admin (`direct`), requested for approval by Staff. */
  lifecycle: { kind: "mpa-archive" | "mpa-reactivate"; label: string; direct: boolean } | null;
  /** Add (Admin) or propose (Staff) a component; null with a reason when the MPA is not active. */
  addComponent: { label: string } | null;
  addComponentUnavailableReason?: string;
}

export type BoundaryRevisionAction =
  | { kind: "create"; label: string; disabled: boolean; notices: string[] }
  | { kind: "continue"; label: string; draftId: string; disabled: false; notices: string[] };

export interface ComponentWorkspaceActions {
  revision: BoundaryRevisionAction | null;
  metadata: { label: string } | null;
  lifecycle: { kind: "component-retire" | "component-reactivate"; label: string; direct: boolean } | null;
  /** Why nothing (or only lifecycle) is offered for this component. */
  note?: string;
}

const ARCHIVED_REASON = "Reactivate this MPA through its lifecycle workflow before editing its metadata or adding components.";
const isArchived = (mpa: WorkspaceMpaState) => Boolean(mpa.archived) || mpa.status === "archived";
const isEditableMpa = (mpa: WorkspaceMpaState) => mpa.status === "active" && !mpa.archived;

/** Admins may continue any draft; other users only their own (the same rule as `ownsDraft` in MapEditor). */
export function ownsBoundaryDraft(role: WorkspaceRole, createdBy: string | null | undefined): boolean {
  return role.isAdmin || (Boolean(createdBy) && createdBy === role.userId);
}

export function mpaWorkspaceActions(role: WorkspaceRole, mpa: WorkspaceMpaState): MpaWorkspaceActions {
  if (!role.isAdmin && !role.isStaff) return { metadata: null, lifecycle: null, addComponent: null };
  const archived = isArchived(mpa);
  return {
    metadata: archived ? null : { label: role.isAdmin ? "Edit MPA metadata" : "Propose metadata change" },
    metadataUnavailableReason: archived ? ARCHIVED_REASON : undefined,
    lifecycle: archived
      ? { kind: "mpa-reactivate", label: role.isAdmin ? "Reactivate MPA" : "Request reactivation", direct: role.isAdmin }
      : { kind: "mpa-archive", label: role.isAdmin ? "Archive MPA" : "Request archive", direct: role.isAdmin },
    addComponent: isEditableMpa(mpa) ? { label: role.isAdmin ? "Add component" : "Propose new component" } : null,
    addComponentUnavailableReason: isEditableMpa(mpa)
      ? undefined
      : archived
        ? ARCHIVED_REASON
        : "Components can only be created or edited on an active MPA.",
  };
}

export function componentWorkspaceActions(
  role: WorkspaceRole,
  mpa: WorkspaceMpaState,
  component: WorkspaceComponentState,
  boundary: { history: WorkspaceBoundaryVersion[] | undefined; historyLoading: boolean; hasCurrentBoundary: boolean },
): ComponentWorkspaceActions {
  if (!role.isAdmin && !role.isStaff) return { revision: null, metadata: null, lifecycle: null };
  if (!isEditableMpa(mpa)) {
    return {
      revision: null,
      metadata: null,
      lifecycle: null,
      note: "Components of an inactive or archived MPA are read-only. Reactivate the MPA through its lifecycle workflow first.",
    };
  }
  if (component.status !== "active") {
    return {
      revision: null,
      metadata: null,
      lifecycle: { kind: "component-reactivate", label: role.isAdmin ? "Reactivate component" : "Request component reactivation", direct: role.isAdmin },
      note: "Retired components are read-only.",
    };
  }
  const { history, historyLoading, hasCurrentBoundary } = boundary;
  const hasPending = history?.some((version) => version.status === "pending") ?? false;
  const draft = history?.find((version) => version.status === "draft");
  const notices: string[] = [];
  if (hasPending) notices.push("A boundary revision is already pending for this component.");
  let revision: BoundaryRevisionAction;
  if (draft && !hasPending && ownsBoundaryDraft(role, draft.created_by_id)) {
    // An open draft is continued (edited), never replaced by a second new draft.
    revision = { kind: "continue", label: "Continue boundary draft", draftId: draft.boundary_version_id, disabled: false, notices };
  } else {
    if (draft && !ownsBoundaryDraft(role, draft.created_by_id)) {
      notices.push("Another user owns the open boundary draft for this component. Only its author or an Admin can continue or submit it.");
    }
    revision = {
      kind: "create",
      label: hasCurrentBoundary
        ? role.isAdmin ? "Create boundary revision" : "Propose boundary revision"
        : role.isAdmin ? "Create boundary" : "Create initial boundary draft",
      disabled: !history || historyLoading || hasPending || Boolean(draft),
      notices,
    };
  }
  return {
    revision,
    metadata: { label: role.isAdmin ? "Edit component" : "Propose component change" },
    lifecycle: { kind: "component-retire", label: role.isAdmin ? "Retire component" : "Request retirement", direct: role.isAdmin },
  };
}
