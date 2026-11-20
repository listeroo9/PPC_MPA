import type { ResearchScope } from "../api/researchClients.ts";
import type {
  ResearchItemDecisionInput,
  ResearchRequestItem,
  ResearchRequestItemInput,
} from "../api/researchRequests.ts";

/**
 * Pure request-item logic shared by the researcher request builder and the Admin review panel
 * (Phase 2C-E). The backend stays authoritative and re-validates everything; these checks only
 * give fast, specific feedback and guarantee the UI never builds a widening payload.
 */

export const MAX_TARGETS_PER_DATASET = 100;
export const DESCRIPTION_MAX = 1000;
export const RESOLUTION_NOTE_MAX = 2000;

/** Researcher-facing choice. "one" and "several" both become target_mode "selected". */
export type PickMode = "one" | "several" | "assisted" | "all";

export interface PickedTarget {
  id: string;
  label: string;
}

export interface DatasetDraft {
  scope: ResearchScope;
  mode: PickMode | null;
  targets: PickedTarget[];
  description: string;
}

export function emptyDraft(scope: ResearchScope): DatasetDraft {
  return { scope, mode: null, targets: [], description: "" };
}

/** Changing mode keeps what still makes sense and never invents targets. */
export function changeMode(draft: DatasetDraft, mode: PickMode): DatasetDraft {
  if (mode === "all") return { ...draft, mode, targets: [] };
  if (mode === "one") return { ...draft, mode, targets: draft.targets.slice(0, 1) };
  return { ...draft, mode };
}

export function draftTargetMode(draft: DatasetDraft): "selected" | "assisted" | "all" | null {
  if (draft.mode === "one" || draft.mode === "several") return "selected";
  return draft.mode;
}

export interface DraftProblem {
  scope: ResearchScope;
  message: string;
}

export function validateDrafts(
  drafts: DatasetDraft[],
  options: { directSelection: (scope: ResearchScope) => boolean; maxTargets?: number },
): DraftProblem[] {
  const max = options.maxTargets ?? MAX_TARGETS_PER_DATASET;
  const problems: DraftProblem[] = [];
  const seen = new Set<ResearchScope>();
  for (const draft of drafts) {
    const problem = (message: string) => problems.push({ scope: draft.scope, message });
    if (seen.has(draft.scope)) { problem("This dataset is listed twice."); continue; }
    seen.add(draft.scope);
    if (!draft.mode) { problem("Choose which records you need for this dataset."); continue; }
    const ids = draft.targets.map((target) => target.id);
    if (new Set(ids).size !== ids.length) problem("A record is selected twice.");
    if (ids.length > max) problem(`Select at most ${max} records for one dataset.`);
    if ((draft.mode === "one" || draft.mode === "several") && !options.directSelection(draft.scope)) {
      problem("Records of this dataset cannot be picked from the list. Describe them instead.");
    } else if (draft.mode === "one" && ids.length !== 1) {
      problem("Select one record.");
    } else if (draft.mode === "several" && ids.length < 1) {
      problem("Select at least one record.");
    }
    if (draft.mode === "assisted") {
      const text = draft.description.trim();
      if (!text) problem("Describe the records you need.");
      else if (text.length > DESCRIPTION_MAX) problem(`Keep the description under ${DESCRIPTION_MAX} characters.`);
    }
    if (draft.mode === "all" && ids.length > 0) problem("All eligible records cannot also list specific records.");
  }
  return problems;
}

export function draftsToPayload(drafts: DatasetDraft[]): ResearchRequestItemInput[] {
  return drafts.map((draft) => {
    const targetMode = draftTargetMode(draft);
    if (!targetMode) throw new Error(`Dataset ${draft.scope} has no target mode.`);
    return {
      scope: draft.scope,
      targetMode,
      ...(targetMode !== "all" && draft.targets.length ? { targetIds: draft.targets.map((target) => target.id) } : {}),
      ...(targetMode === "assisted" ? { description: draft.description.trim() } : {}),
    };
  });
}

// ------------------------------------------------------------------- Admin decisions

export interface DecisionDraft {
  itemId: string;
  scope: ResearchScope;
  requestedMode: "selected" | "assisted" | "all";
  decision: "approved" | "rejected";
  /** Researcher picks kept (selected / assisted). Only ever a subset of the researcher's picks. */
  keepIds: string[];
  /** "all" requests: keep all, or narrow to specific records. */
  narrowAll: boolean;
  narrowedTargets: PickedTarget[];
  /** Assisted requests: records matched to the description (new, need researcher confirmation). */
  matchedTargets: PickedTarget[];
  resolutionNote: string;
}

export function researcherPicks(item: ResearchRequestItem): string[] {
  return item.targets.filter((target) => target.origin === "researcher").map((target) => target.id);
}

export function initialDecision(item: ResearchRequestItem): DecisionDraft {
  return {
    itemId: item.id,
    scope: item.scope,
    requestedMode: item.targetMode,
    decision: "approved",
    keepIds: researcherPicks(item),
    narrowAll: false,
    narrowedTargets: [],
    matchedTargets: [],
    resolutionNote: "",
  };
}

export function validateDecisions(
  drafts: DecisionDraft[],
  items: ResearchRequestItem[],
  maxTargets = MAX_TARGETS_PER_DATASET,
): DraftProblem[] {
  const problems: DraftProblem[] = [];
  const byId = new Map(items.map((item) => [item.id, item]));
  if (drafts.length !== items.length || drafts.some((draft) => !byId.has(draft.itemId))) {
    problems.push({ scope: drafts[0]?.scope ?? "mpas:read", message: "Decide every requested dataset." });
  }
  for (const draft of drafts) {
    if (draft.decision === "rejected") continue;
    const item = byId.get(draft.itemId);
    const problem = (message: string) => problems.push({ scope: draft.scope, message });
    const picks = new Set(item ? researcherPicks(item) : []);
    if (draft.keepIds.some((id) => !picks.has(id))) problem("Only the researcher's own selections can be kept.");
    if (draft.requestedMode === "selected" && draft.keepIds.length === 0) problem("Keep at least one selected record, or reject this dataset.");
    if (draft.requestedMode === "all" && draft.narrowAll) {
      if (draft.narrowedTargets.length === 0) problem("Choose the records to allow, or keep all eligible records.");
      if (draft.narrowedTargets.length > maxTargets) problem(`Allow at most ${maxTargets} records.`);
    }
    if (draft.requestedMode === "assisted") {
      const matched = draft.matchedTargets.map((target) => target.id);
      if (matched.some((id) => picks.has(id))) problem("A matched record was already selected by the researcher.");
      if (draft.keepIds.length + matched.length === 0) problem("Match at least one record to the description, or reject this dataset.");
      if (draft.keepIds.length + matched.length > maxTargets) problem(`At most ${maxTargets} records per dataset.`);
      if (matched.length > 0 && !draft.resolutionNote.trim()) problem("Explain how the matched records fit the researcher's description.");
      if (draft.resolutionNote.trim().length > RESOLUTION_NOTE_MAX) problem(`Keep the matching note under ${RESOLUTION_NOTE_MAX} characters.`);
    }
  }
  if (drafts.length > 0 && drafts.every((draft) => draft.decision === "rejected")) {
    problems.push({ scope: drafts[0].scope, message: "Every dataset is rejected. Use Reject request instead." });
  }
  return problems;
}

export function decisionsToPayload(drafts: DecisionDraft[]): ResearchItemDecisionInput[] {
  return drafts.map((draft) => {
    if (draft.decision === "rejected") return { requestItemId: draft.itemId, decision: "rejected" };
    if (draft.requestedMode === "all") {
      return draft.narrowAll
        ? { requestItemId: draft.itemId, decision: "approved", targetMode: "selected", targetIds: draft.narrowedTargets.map((t) => t.id) }
        : { requestItemId: draft.itemId, decision: "approved", targetMode: "all" };
    }
    return {
      requestItemId: draft.itemId,
      decision: "approved",
      targetMode: "selected",
      targetIds: [...draft.keepIds],
      ...(draft.requestedMode === "assisted" && draft.matchedTargets.length
        ? { matchedTargetIds: draft.matchedTargets.map((t) => t.id), resolutionNote: draft.resolutionNote.trim() }
        : {}),
    };
  });
}

/** One plain sentence per decision, for the final approval summary. */
export function summarizeDecision(draft: DecisionDraft, requestedCount: number): string {
  if (draft.decision === "rejected") return "Rejected";
  if (draft.requestedMode === "all") {
    return draft.narrowAll ? `Approved for ${draft.narrowedTargets.length} chosen record(s) (narrowed from all)` : "Approved: all eligible records";
  }
  const kept = draft.keepIds.length;
  const parts = [`${kept} of ${requestedCount} selected record(s) kept`];
  if (draft.matchedTargets.length) parts.push(`${draft.matchedTargets.length} matched record(s) — researcher must confirm`);
  return `Approved: ${parts.join("; ")}`;
}

export function needsResearcherConfirmation(drafts: DecisionDraft[]): boolean {
  return drafts.some((draft) => draft.decision === "approved" && draft.requestedMode === "assisted" && draft.matchedTargets.length > 0);
}
