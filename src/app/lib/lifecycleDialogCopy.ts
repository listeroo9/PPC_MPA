/**
 * Wording for the MPA and component lifecycle dialog (Phase 2E-H), by operation and role. One place, so the dialog says exactly what
 * the role's action does: an Admin changes the record now (audited as a direct Admin action); Staff file an approval request and
 * nothing changes until an Admin decides. The effects describe what the backend actually does to public and research visibility.
 */
import type { WorkspaceLifecycleKind } from "./workspaceActions.ts";

export interface LifecycleDialogCopy {
  title: string;
  confirmLabel: string;
  busyLabel: string;
  successTitle: string;
  /** What the person is about to do, in one sentence. */
  summary: string;
  /** Consequences, shown as a list (for Staff, what happens if an Admin approves). */
  effects: string[];
  reasonRequired: boolean;
  reasonLabel: string;
  reasonHint: string;
  destructive: boolean;
}

const MPA_ARCHIVE_EFFECTS = [
  "The MPA leaves the public map and public MPA list.",
  "It is excluded from the Researcher API MPA and spatial datasets. Ecosystem, effectiveness and incident-statistics records stay available, flagged as unavailable for this MPA.",
  "Its metadata and components become read-only until it is reactivated.",
  "Boundaries, legal records and history are kept.",
  "Pending requests for this MPA are not cancelled; they fail as stale if approved.",
];
const MPA_REACTIVATE_EFFECTS = [
  "The MPA returns to active records and its metadata and components become editable again.",
  "It reappears on the public map only if every active top-level component has a verified, published boundary.",
  "Existing boundaries are restored as they are. No boundary is created, changed or published.",
  "It is included again in the Researcher API MPA and spatial datasets.",
];
const COMPONENT_RETIRE_EFFECTS = [
  "The component becomes read-only and is excluded from the public map and Researcher spatial data.",
  "Its boundary history is kept.",
  "A component with active child components cannot be retired.",
  "If it is the MPA's last active top-level component, the MPA also leaves the public map and that must be acknowledged.",
];
const COMPONENT_REACTIVATE_EFFECTS = [
  "The component becomes active and editable again.",
  "Its existing current verified boundary becomes eligible again. No boundary is created or published.",
  "Its parent must be active and must contain its boundary.",
];

export const MAX_LIFECYCLE_REASON = 4000;

export function lifecycleDialogCopy(kind: WorkspaceLifecycleKind, direct: boolean): LifecycleDialogCopy {
  const archive = kind === "mpa-archive";
  const retire = kind === "component-retire";
  const mpa = kind === "mpa-archive" || kind === "mpa-reactivate";
  const effects = archive ? MPA_ARCHIVE_EFFECTS : mpa ? MPA_REACTIVATE_EFFECTS : retire ? COMPONENT_RETIRE_EFFECTS : COMPONENT_REACTIVATE_EFFECTS;
  const reasonRequired = archive || retire;
  const noun = mpa ? "MPA" : "component";
  const verb = archive ? "Archive" : retire ? "Retire" : "Reactivate";
  const past = archive ? "archived" : retire ? "retired" : "reactivated";
  const progressive = archive ? "Archiving…" : retire ? "Retiring…" : "Reactivating…";
  const requestTitle = archive ? "Request MPA archive"
    : kind === "mpa-reactivate" ? "Request MPA reactivation"
      : retire ? "Request component retirement" : "Request component reactivation";
  return {
    title: direct ? `${verb} ${noun}` : requestTitle,
    confirmLabel: direct ? `${verb} ${noun}` : "Submit request",
    busyLabel: direct ? progressive : "Submitting…",
    successTitle: direct ? `${noun === "MPA" ? "MPA" : "Component"} ${past}.` : "Lifecycle request submitted.",
    summary: direct
      ? "This takes effect immediately and is recorded in the audit log as a direct Admin action. No approval request is created and it is not independently reviewed."
      : "Submitted to Admins for review. Nothing changes until an Admin approves it. If approved:",
    effects,
    reasonRequired,
    reasonLabel: reasonRequired ? "Reason (required)" : "Reason (optional)",
    reasonHint: archive
      ? "Kept with the archived record and its audit entry."
      : retire
        ? "Kept with the retired component and its audit entry."
        : "Recorded with the decision.",
    destructive: direct && reasonRequired,
  };
}
