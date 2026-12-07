import { useEffect, useMemo, useRef, useState } from "react";
import { DialogPresence, useModalHandoff } from "../components/ds/DialogPresence";
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { LoadingState } from "../components/ds/LoadingState";
import { Calendar, FileText, Pencil, RefreshCw, ScrollText, FilePlus2, Replace, Ban, FilePen, CalendarClock, CircleHelp } from "lucide-react";
import { useNavigate } from "react-router";
import {
  aggregatePayload,
  correctionPayload,
  correctOrdinance,
  createOrdinanceAggregate,
  listOrdinanceSourceDocuments,
  type OrdinanceCorrectionInput,
  type OrdinanceSourceDocument,
  createOrdinanceLegalLayer,
  deleteOrdinance,
  forceDeleteOrdinance,
  listOrdinanceRules,
  type OrdinanceRelationship,
  type OrdinanceLegalEffectFilter,
  type OrdinanceLegalStatus,
  type OrdinanceSummary,
  type OrdinanceAggregateInput,
  type OrdinanceRuleType,
  type OrdinanceDetail,
  type OrdinanceDeletionReason,
} from "../api/ordinances.ts";
import { LegalEffectBadge } from "../components/OrdinanceLegalStandingPanel";
import { legalEffectCounts, recordedStatusNotice } from "../lib/ordinanceLegalEffect.ts";
import { legalLifecycleNoun, legalScopeAssociations, type LegalScopeMpa } from "../lib/ordinanceLegalLifecycle.ts";
import { getApiErrorMessage } from "../api/errors.ts";
import { useSafeguardPrompts } from "../components/approvals/SafeguardPrompts";
import { useApprovals } from "../contexts/ApprovalContext";
import { proposalRefused, SafeguardCancelled } from "../lib/proposalSafeguards.ts";
import { ApiError } from "../api/errors.ts";
import { asHistoricalOrdinance } from "../components/OrdinanceDetailsPresentation";
import {
  OrdinanceDeleteBlockedConfirmation,
  OrdinanceDeleteConfirmation,
  OrdinanceForceDeleteConfirmation,
} from "../components/OrdinanceDeleteConfirmation";
import { OrdinanceRecordEditor, ordinanceRulesDraft, type LinkedMpaEstablishment, type OrdinanceRuleGroup } from "../components/OrdinanceRecordEditor";
import { ManualMpaEntryForm } from "../components/ManualMpaEntryForm";
import { getMpa, mapBackendMpa, updateMpaFields } from "../api/mpas.ts";
import { metadataInputFor, submitMpaMetadataChanges } from "../lib/mpaMetadataChanges.ts";
import { recordMetadataChanges } from "../lib/recordMetadataPatch.ts";
import { EmptyState } from "../components/ds/EmptyState";
import { FilterBar } from "../components/ds/FilterBar";
import { InlineAlert } from "../components/ds/InlineAlert";
import { PageHeader } from "../components/ds/PageHeader";
import { PagedRegion, type PagedDirection } from "../components/ds/PagedRegion";
import { ListPagination } from "../components/ListPagination";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { RowActions, type RowAction } from "../components/ds/RowActions";
import { Stat, StatStrip } from "../components/ds/Stat";
import { StatusBadge } from "../components/ds/StatusBadge";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { useAuth } from "../contexts/AuthContext";
import { useOrdinances } from "../contexts/OrdinanceContext";
import { useMpa } from "../contexts/MpaContext";
import { useSpatial, useSpatialDemand } from "../contexts/SpatialContext";
import type { MPA, Ordinance } from "../data/mockData";
import { hasValidPublishedPolygon } from "../lib/publicOrdinanceView";
import { toast } from "sonner";

type StatusFilter = "all" | OrdinanceLegalStatus;
type EffectFilter = "all" | OrdinanceLegalEffectFilter;
type ActiveOrdinanceModal = "editor" | "delete-confirm" | "delete-blocked" | "force-delete-confirm" | "mpa-metadata" | null;

const statusLabels: Record<OrdinanceLegalStatus, string> = {
  active: "Active",
  amended: "Amended",
  replaced: "Replaced",
  repealed: "Repealed",
};

/** Ordinance cards per displayed page (they are tall; the page shows a slice of the complete loaded result set). */
const ORDINANCE_PAGE_SIZE = 5;

const effectFilterOptions: Array<{ value: EffectFilter; label: string }> = [
  { value: "all", label: "Any effect" },
  { value: "amended", label: "Amended" },
  { value: "replaced", label: "Replaced" },
  { value: "repealed", label: "Repealed" },
  { value: "scheduled", label: "Change scheduled" },
  { value: "ambiguous", label: "Ambiguous" },
  { value: "no_effect", label: "No legal event" },
];

const ruleGroups: Array<[OrdinanceRuleGroup, OrdinanceRuleType]> = [
  ["permittedActivities", "permitted"],
  ["prohibitedActivities", "prohibited"],
  ["restrictions", "conditional"],
  ["penalties", "penalty"],
];

function aggregateInput(
  ordinance: Ordinance,
  mode: "create" | "amend" | "replace" | "repeal",
  effectiveDate: string,
  relationshipNote: string,
): OrdinanceAggregateInput {
  const drafts = ordinanceRulesDraft(ordinance);
  const rules = ruleGroups.flatMap(([group, type]) => drafts[group].map((rule) => ({
    type,
    label: rule.name.trim(),
    description: rule.description.trim(),
    scopeType: rule.scopeType === "component" ? "component" as const : "entire_mpa" as const,
    scope: null,
    spatialComponentId: rule.scopeType === "component" ? rule.spatialComponentId ?? null : null,
    iconKey: rule.iconKey ?? null,
    penaltyAmount: type === "penalty" ? rule.amount ?? null : null,
    penaltyCurrency: type === "penalty" ? rule.penaltyCurrency ?? null : null,
  })));
  return {
    metadata: {
      number: ordinance.number.trim(),
      title: ordinance.title.trim(),
      issuingBody: ordinance.issuingBody?.trim() ?? "",
      summary: ordinance.summary.trim() || null,
      // UX-11B: enactment and effectivity are recorded as entered (blank stays null). Adoption and approval are separate role-tagged
      // dates below; no date is ever copied from another.
      dateEnacted: ordinance.dateEnacted?.trim() || null,
      effectivityDate: ordinance.effectivity?.trim() || null,
      sourceReference: ordinance.sourceReference?.trim() || null,
    },
    dateRoles: [
      ...(ordinance.adoptionDate ? [{ role: "adoption" as const, value: ordinance.adoptionDate }] : []),
      ...(ordinance.approvalDate ? [{ role: "approval" as const, value: ordinance.approvalDate }] : []),
    ],
    ...(ordinance.mpaId ? {
      mpaAssociations: [{ mpaId: ordinance.mpaId, relationshipScope: "primary", isPrimary: true }],
    } : {}),
    rules,
    ...(mode !== "create" ? {
      effectiveDate: effectiveDate || null,
      relationshipNote: relationshipNote || null,
    } : {}),
  };
}

function legalScopeLinks(detail: OrdinanceDetail): LegalScopeMpa[] {
  return detail.linkedMpas.map((link) => ({ id: link.mpa.id, name: link.mpa.name, relationshipScope: link.relationshipScope, isPrimary: link.isPrimary }));
}

/** The metadata-scope record form shows no boundaries, so it never calculates an area, previews a boundary or proposes a new MPA. */
const noArea = () => 0;
const ignoreMetadataCallback = () => {};

export function BackendOrdinances() {
  const { user, isAdmin } = useAuth();
  // Staff prepare proposals (create / correction) that an Admin approves; they never write ordinance records directly.
  const isStaffOnly = !isAdmin && user?.role === "staff";
  const { submitRequest: submitApprovalRequest, refreshRequests: refreshApprovalRequests } = useApprovals();
  const { prompts: safeguardPrompts, run: runSafeguarded } = useSafeguardPrompts();
  const [editorSourceDocuments, setEditorSourceDocuments] = useState<OrdinanceSourceDocument[]>([]);
  const { allMpas, isLoadingMpas, mpaError, refreshMpas } = useMpa();
  const { spatialMpas } = useSpatial();
  useSpatialDemand();
  const navigate = useNavigate();
  const {
    ordinances,
    ordinanceCount,
    listLoading,
    listError,
    details,
    detailLoading,
    detailErrors,
    relationships,
    relationshipErrors,
    refreshOrdinances,
    refreshOrdinance,
    refreshRelationships,
    refreshMpaLegalData,
  } = useOrdinances();
  const reveal = useLoadReveal(listLoading);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [effectFilter, setEffectFilter] = useState<EffectFilter>("all");
  const [activeModal, setActiveModal] = useState<ActiveOrdinanceModal>(null);
  const [editorMode, setEditorMode] = useState<"view" | "create" | "correct" | "amend" | "replace" | "repeal">("view");
  const [editorRecord, setEditorRecord] = useState<Ordinance | null>(null);
  const [editorTarget, setEditorTarget] = useState<Ordinance | undefined>();
  const [editorDetail, setEditorDetail] = useState<OrdinanceDetail | null>(null);
  const [editorRelationships, setEditorRelationships] = useState<OrdinanceRelationship[]>([]);
  const [editorLoading, setEditorLoading] = useState(false);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [deleteReason, setDeleteReason] = useState<OrdinanceDeletionReason | "">("");
  const [forceDeleteReason, setForceDeleteReason] = useState<OrdinanceDeletionReason | "">("");
  const [focusDeleteButton, setFocusDeleteButton] = useState(false);
  // UX-11: the MPA whose metadata dialog was opened from the Ordinance details (a stable snapshot of what the dialog shows), where focus
  // returns afterwards, and MPA records confirmed by a successful save while the MPA list could not yet be reloaded.
  const [metadataMpa, setMetadataMpa] = useState<MPA | null>(null);
  /** Persistent failure shown inside the metadata form (its entries are kept). */
  const [metadataError, setMetadataError] = useState<string | null>(null);
  const [focusMpaActionId, setFocusMpaActionId] = useState<string | null>(null);
  const [savedMpas, setSavedMpas] = useState<Record<string, MPA>>({});
  const ordinanceListHeadingRef = useRef<HTMLHeadingElement>(null);
  const editorOpen = activeModal === "editor";
  // View -> Correct, Editor -> Delete confirmation and back are hand-offs: the current dialog finishes its exit, then the next one opens
  const handoff = useModalHandoff<ActiveOrdinanceModal>(activeModal, setActiveModal);

  const filters = useMemo(() => ({
    ...(statusFilter === "all" ? {} : { legal_status: statusFilter }),
    ...(effectFilter === "all" ? {} : { legal_effect: effectFilter }),
    ...(search.trim() ? { search: search.trim() } : {}),
  }), [search, statusFilter, effectFilter]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void refreshOrdinances(filters, controller.signal);
    }, search.trim() ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [filters, refreshOrdinances]);

  // Display pagination over the complete matching result set that is already loaded (the legal-effect counts keep using all of it).
  // A page change never fetches; search or a filter change returns to page 1; a Refresh keeps the page unless the result set shrank below it.
  const [ordinancePage, setOrdinancePage] = useState(1);
  const [ordinancePageDirection, setOrdinancePageDirection] = useState<PagedDirection>("none");
  const ordinanceListRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setOrdinancePage(1);
    setOrdinancePageDirection("none");
  }, [filters]);
  const ordinancePageCount = Math.max(1, Math.ceil(ordinances.length / ORDINANCE_PAGE_SIZE));
  const shownOrdinancePage = Math.min(ordinancePage, ordinancePageCount);
  useEffect(() => {
    if (!listLoading && ordinancePage > ordinancePageCount) {
      setOrdinancePageDirection("none");
      setOrdinancePage(ordinancePageCount);
    }
  }, [listLoading, ordinancePage, ordinancePageCount]);
  const visibleOrdinances = ordinances.slice((shownOrdinancePage - 1) * ORDINANCE_PAGE_SIZE, shownOrdinancePage * ORDINANCE_PAGE_SIZE);
  const goToOrdinancePage = (next: number) => {
    const target = Math.min(Math.max(1, next), ordinancePageCount);
    if (target === shownOrdinancePage) return;
    setOrdinancePageDirection(target > shownOrdinancePage ? "next" : "previous");
    setOrdinancePage(target);
  };

  if (user && user.role !== "admin" && user.role !== "staff") {
    navigate("/dashboard", { replace: true });
    return null;
  }

  const count = ordinanceCount;
  // Counts use the DERIVED legal effect of the loaded result set; the recorded status is only used to flag mismatches.
  const legalCounts = legalEffectCounts(ordinances);

  const availableMpas = useMemo(() => {
    const spatialById = new Map(spatialMpas.map((mpa) => [mpa.id, mpa]));
    return allMpas.map((mpa) => {
      const spatialMpa = spatialById.get(mpa.id);
      return spatialMpa
        ? { ...mpa, spatialComponents: spatialMpa.spatialComponents }
        : mpa;
    });
  }, [allMpas, spatialMpas]);

  // The MPA record behind a linked MPA: a record confirmed by a save that the list has not yet reloaded wins; otherwise the loaded list.
  // An MPA that cannot be resolved stays unresolved (never another MPA's record).
  const resolveMpa = (id: string): MPA | undefined => savedMpas[id] ?? availableMpas.find((mpa) => mpa.id === id);
  const linkedMpaEstablishment: LinkedMpaEstablishment[] | undefined = editorDetail?.linkedMpas.map((link) => ({
    id: link.mpa.id,
    name: link.mpa.name,
    relationshipScope: link.relationshipScope,
    isPrimary: link.isPrimary,
    mpa: resolveMpa(link.mpa.id),
  }));
  const canUseMpaMetadata = isAdmin || isStaffOnly;

  /** Reload the MPA list; once it succeeds, the list is authoritative again and saved snapshots are dropped. */
  const reloadMpas = async () => {
    const reloaded = await refreshMpas().catch(() => false);
    if (reloaded) setSavedMpas({});
    return reloaded;
  };

  // Ordinance details -> MPA metadata dialog -> back to the same details: one dialog at a time through the existing hand-off.
  const openMpaMetadata = (mpaId: string) => {
    const mpa = resolveMpa(mpaId);
    if (!mpa || !editorRecord || !canUseMpaMetadata) return;
    setMetadataError(null);
    setMetadataMpa(mpa);
    setFocusMpaActionId(mpaId);
    handoff.goTo("mpa-metadata");
  };
  const returnToOrdinanceDetails = () => {
    setMetadataMpa(null);
    setEditorMode("view");
    handoff.goTo(editorRecord ? "editor" : null);
  };

  /**
   * A server or network failure is reported in plain words (the dialog shows the message; server detail stays out of the page). A refusal
   * the user can act on (validation, a cancelled safeguard) keeps its own message.
   */
  const metadataFailure = (error: unknown, what: string) => (
    error instanceof SafeguardCancelled || (error instanceof ApiError && error.status !== undefined && error.status > 0 && error.status < 500)
      ? error
      : new ApiError(`${what} Your entries are kept; try again.`, { code: "MPA_METADATA_SAVE_FAILED" })
  );

  /**
   * Saves the MPA metadata opened from the Ordinance details, in the shared record form's metadata scope (POL-03). Only the fields changed in
   * the form are sent (compared with what it showed), to the one MPA it was opened for, through the same submission as the Map Editor:
   * the same-field conflict check, then Admin: the PATCH with its declared-area safeguard; Staff: a separate `mpa/update` approval request
   * with the optional reason, never combined with an ordinance proposal. A refused save or proposal keeps the form and its values.
   */
  const saveOrdinanceSideMetadata = async (edited: MPA, options: { reason: string }) => {
    setMetadataError(null);
    try {
      await saveOrdinanceSideMetadataChanges(edited, options);
    } catch (error) {
      const message = getApiErrorMessage(error);
      // A same-field conflict already says what to do; other 409s get the refresh hint (as the retired metadata dialog did).
      setMetadataError(error instanceof ApiError && error.status === 409 && error.code !== "MPA_METADATA_CONFLICT"
        ? `${message} Refresh the MPA record and try again.`
        : message);
    }
  };
  const saveOrdinanceSideMetadataChanges = async (edited: MPA, options: { reason: string }) => {
    const target = metadataMpa;
    if (!target) throw new ApiError("The MPA to update is no longer selected. Close this form and open it again from the ordinance.");
    const ordinanceId = editorRecord?.id;
    const changes = recordMetadataChanges(target, edited);
    if (Object.keys(changes).length === 0) {
      throw new ApiError(isStaffOnly ? "No metadata changes to propose." : "No MPA metadata changes to save.");
    }
    const submission = {
      mpaId: target.id,
      displayed: metadataInputFor(target),
      changes,
      reason: options.reason,
      deps: { getMpa, runSafeguarded, submitApprovalRequest, updateMpaFields },
      // Reload the list so the form, opened again, shows the current values instead of the same stale ones.
      onConflict: () => { void reloadMpas(); },
    };
    if (isStaffOnly) {
      try {
        await submitMpaMetadataChanges({ ...submission, proposal: true });
      } catch (error) {
        throw metadataFailure(error, "The MPA metadata change could not be proposed.");
      }
      // The MPA record (and its date established) stays as it is until an Admin approves the proposal.
      returnToOrdinanceDetails();
      toast.success("MPA metadata change proposed.", {
        description: "It is separate from any ordinance proposal and requires Admin approval. The MPA record is unchanged until an Admin approves it.",
      });
      void refreshApprovalRequests().catch(() => undefined);
      return;
    }
    let saved: Awaited<ReturnType<typeof updateMpaFields>>;
    try {
      const result = await submitMpaMetadataChanges({ ...submission, proposal: false });
      if (result.kind !== "saved") throw new ApiError("The MPA metadata could not be saved.");
      saved = result.mpa;
    } catch (error) {
      throw metadataFailure(error, "The MPA metadata could not be saved.");
    }
    // Saved. Show the server's record at once; reloading the lists is a separate step whose failure does not undo or repeat the save.
    setSavedMpas((current) => ({ ...current, [target.id]: mapBackendMpa(saved) }));
    const [mpasReloaded, ordinanceReload] = await Promise.all([
      reloadMpas(),
      ordinanceId
        ? refreshOrdinance(ordinanceId).then((detail) => ({ detail, error: null as unknown }), (error: unknown) => ({ detail: null, error }))
        : Promise.resolve({ detail: null, error: null as unknown }),
    ]);
    if (ordinanceReload.error instanceof ApiError && ordinanceReload.error.status === 404) {
      setMetadataMpa(null);
      setEditorRecord(null);
      setEditorDetail(null);
      handoff.goTo(null);
      toast.success("MPA metadata updated.", { description: "The ordinance you were viewing is no longer available, so its details were closed." });
      return;
    }
    if (ordinanceReload.detail) setEditorDetail(ordinanceReload.detail);
    returnToOrdinanceDetails();
    if (mpasReloaded && !ordinanceReload.error) {
      toast.success("MPA metadata updated.");
    } else {
      toast.warning("MPA metadata updated, but the displayed information could not be refreshed.", {
        description: "The saved values are shown. Retry the refresh to load the latest records.",
        action: {
          label: "Retry refresh",
          // Reloads the shared data only: by the time it is pressed another ordinance may be open, so no dialog state is replaced here.
          onClick: () => {
            void reloadMpas();
            if (ordinanceId) void refreshOrdinance(ordinanceId).catch(() => undefined);
          },
        },
      });
    }
  };

  const loadEditorRecord = async (id: string, mode: "view" | "correct" = "view", open = true) => {
    setEditorLoading(true);
    setEditorError(null);
    try {
      const [detail, rules, related] = await Promise.all([
        refreshOrdinance(id),
        listOrdinanceRules(id),
        refreshRelationships(id),
      ]);
      const record = asHistoricalOrdinance(detail, rules);
      setEditorSourceDocuments(await listOrdinanceSourceDocuments(id).catch(() => []));
      setEditorDetail(detail);
      setEditorRecord(record);
      setEditorTarget(undefined);
      setEditorRelationships(related);
      if (open) {
        setFocusDeleteButton(false);
        setFocusMpaActionId(null);
        setEditorMode(mode);
        setActiveModal("editor");
      }
      return { detail, rules, related, record };
    } catch (error) {
      setEditorError(getApiErrorMessage(error));
      toast.error(`Ordinance details could not be loaded: ${getApiErrorMessage(error)}`);
      return null;
    } finally {
      setEditorLoading(false);
    }
  };

  const openLegalOperation = async (id: string, mode: "amend" | "replace" | "repeal") => {
    const loaded = await loadEditorRecord(id, "view", false);
    if (!loaded) return;
    setEditorTarget(loaded.record);
    setEditorRecord(null);
    setFocusDeleteButton(false);
    setFocusMpaActionId(null);
    setEditorMode(mode);
    setActiveModal("editor");
  };

  const openCreate = () => {
    setEditorRecord(null);
    setEditorTarget(undefined);
    setEditorDetail(null);
    setEditorRelationships([]);
    setEditorError(null);
    setFocusDeleteButton(false);
    setFocusMpaActionId(null);
    setEditorMode("create");
    setActiveModal("editor");
  };

  const submitOrdinanceProposal = async (
    submission: { action: "create"; payload: Record<string, unknown> }
      | { action: "update" | "amend" | "replace" | "repeal"; ordinanceId: string; payload: Record<string, unknown> },
  ) => {
    try {
      await runSafeguarded((extras) => submitApprovalRequest(submission.action === "create"
        ? {
          request_type: "ordinance",
          action: "create",
          proposed_payload: { ...submission.payload, ...(extras.confirmDistinctInstrument ? { confirm_distinct_instrument: true } : {}) },
        }
        : {
          request_type: "ordinance",
          action: submission.action,
          target_ordinance_id: submission.ordinanceId,
          proposed_payload: {
            ...submission.payload,
            ...(extras.confirmDistinctInstrument ? { confirm_distinct_instrument: true } : {}),
            // A Staff acknowledgement of a correction's legal impact; the reviewing Admin confirms the current impact separately.
            ...(submission.action === "update" && extras.legalImpactConfirmation ? { legal_impact_confirmation: extras.legalImpactConfirmation } : {}),
          },
        }));
    } catch (error) {
      throw proposalRefused(error);
    }
    setActiveModal(null);
    setEditorMode("view");
    toast.success(submission.action === "create" ? "New Ordinance proposed."
      : submission.action === "update" ? "Ordinance correction proposed."
        : `Ordinance ${legalLifecycleNoun(submission.action)} proposed.`, {
      description: "Submitted for Admin review. The official Ordinance record is unchanged until an Admin approves it. Track it under Notifications.",
    });
    void refreshApprovalRequests();
  };

  const handleEditorSave = async (updated: Ordinance, correctionReason: string, effectiveDate: string, relationshipNote: string, sourceDocumentId?: string, scopeMpaIds?: string[]) => {
    if (editorSaving) return;
    setEditorSaving(true);
    setEditorError(null);
    try {
      let saved: OrdinanceDetail;
      if (editorMode === "correct") {
        if (!editorRecord || !editorDetail) throw new Error("The Ordinance being corrected is no longer loaded.");
        const oldRules = ordinanceRulesDraft(editorRecord);
        const updatedRules = ordinanceRulesDraft(updated);
        const changedRules: NonNullable<Parameters<typeof correctOrdinance>[1]["rules"]> = [];
        for (const [group] of ruleGroups) {
          const beforeRows = oldRules[group];
          const afterRows = updatedRules[group];
          for (const after of afterRows) {
            const before = beforeRows.find((candidate) => candidate.id === after.id);
            if (!before) continue;
            const change: NonNullable<Parameters<typeof correctOrdinance>[1]["rules"]>[number] = { ruleId: after.id };
            const beforeLabel = before.name;
            const afterLabel = after.name;
            if (beforeLabel !== afterLabel) change.label = afterLabel || null;
            if ((before.description ?? "") !== (after.description ?? "")) change.description = after.description ?? "";
            const beforeScope = before.scopeType === "component" ? "component" : "entire_mpa";
            const afterScope = after.scopeType === "component" ? "component" : "entire_mpa";
            if (beforeScope !== afterScope || before.spatialComponentId !== after.spatialComponentId) {
              change.scopeType = afterScope;
              change.spatialComponentId = afterScope === "component" ? after.spatialComponentId ?? null : null;
              change.scope = null;
            }
            if ((before.iconKey ?? null) !== (after.iconKey ?? null)) change.iconKey = after.iconKey ?? null;
            if (before.amount !== after.amount) change.penaltyAmount = after.amount ?? null;
            if ((before.penaltyCurrency ?? null) !== (after.penaltyCurrency ?? null)) {
              change.penaltyCurrency = after.penaltyCurrency ?? null;
            }
            if (Object.keys(change).length > 1) changedRules.push(change);
          }
        }
        const metadata: NonNullable<Parameters<typeof correctOrdinance>[1]["metadata"]> = {};
        if (updated.number !== editorRecord.number) metadata.number = updated.number;
        if (updated.title !== editorRecord.title) metadata.title = updated.title;
        if ((updated.issuingBody ?? "") !== (editorRecord.issuingBody ?? "")) metadata.issuingBody = updated.issuingBody ?? "";
        if (updated.summary !== editorRecord.summary) metadata.summary = updated.summary;
        if (updated.dateEnacted !== editorRecord.dateEnacted) metadata.dateEnacted = updated.dateEnacted || null;
        if (updated.effectivity !== editorRecord.effectivity) metadata.effectivityDate = updated.effectivity || null;
        if (updated.sourceReference !== editorRecord.sourceReference) metadata.sourceReference = updated.sourceReference || null;

        const associationChanges: NonNullable<Parameters<typeof correctOrdinance>[1]["mpaAssociations"]> = [];
        const existingPrimary = editorDetail.linkedMpas.find((link) => link.isPrimary);
        if (updated.mpaId !== (existingPrimary?.mpa.id ?? undefined)) {
          if (existingPrimary && updated.mpaId) {
            associationChanges.push({
              action: "replace",
              mpaId: existingPrimary.mpa.id,
              replacementMpaId: updated.mpaId,
              relationshipScope: existingPrimary.relationshipScope,
              isPrimary: true,
            });
          } else if (existingPrimary) {
            associationChanges.push({ action: "remove", mpaId: existingPrimary.mpa.id });
          } else if (updated.mpaId) {
            associationChanges.push({
              action: "add",
              mpaId: updated.mpaId,
              relationshipScope: "primary",
              isPrimary: true,
            });
          }
        }
        const correctionInput: OrdinanceCorrectionInput = {
          correctionReason,
          sourceReference: updated.sourceReference ?? "",
          ...(sourceDocumentId ? { sourceDocumentId } : {}),
          ...(Object.keys(metadata).length ? { metadata } : {}),
          ...(changedRules.length ? { rules: changedRules } : {}),
          ...(associationChanges.length ? { mpaAssociations: associationChanges } : {}),
        };
        if (isStaffOnly) {
          if (!correctionInput.metadata && !correctionInput.rules && !correctionInput.mpaAssociations) {
            throw new ApiError("No changes to propose.");
          }
          await submitOrdinanceProposal({ action: "update", ordinanceId: editorRecord.id, payload: correctionPayload(correctionInput) });
          return;
        }
        // UX-11B: the server checks a date correction against the legal relationships; a valid change in legal standing is saved
        // only after the user confirms the impact it reported (an invalid correction is refused and the form keeps its entries).
        const correctionId = editorRecord.id;
        saved = await runSafeguarded((extras) => correctOrdinance(correctionId, {
          ...correctionInput,
          ...(extras.legalImpactConfirmation ? { legalImpactConfirmation: extras.legalImpactConfirmation } : {}),
        }));
      } else {
        if (editorMode === "view") {
          throw new Error("Choose a supported Ordinance operation before saving.");
        }
        const input = aggregateInput(updated, editorMode, effectiveDate, relationshipNote);
        if (isStaffOnly) {
          if (editorMode === "create") {
            await submitOrdinanceProposal({ action: "create", payload: aggregatePayload(input) });
            return;
          }
          // Amendment, replacement or repeal: only a proposal through /approvals/ (never the Admin-only legal-layer routes).
          if (!editorTarget) throw new ApiError("The ordinance this proposal affects is no longer loaded.");
          // The affected MPAs are exactly the ones ticked in the form (among the target's own links); never an implicit primary-only link.
          const scopedInput = scopeMpaIds && editorDetail && editorDetail.id === editorTarget.id
            ? { ...input, mpaAssociations: legalScopeAssociations(legalScopeLinks(editorDetail), scopeMpaIds) }
            : input;
          await submitOrdinanceProposal({
            action: editorMode,
            ordinanceId: editorTarget.id,
            payload: aggregatePayload(scopedInput),
          });
          return;
        }
        if (editorMode === "create") {
          saved = await createOrdinanceAggregate(input);
        } else {
          if (!editorTarget) throw new Error("The legal-operation target is no longer loaded.");
          const operation = editorMode === "amend" ? "amendments" : editorMode === "replace" ? "replacements" : "repeals";
          saved = await createOrdinanceLegalLayer(editorTarget.id, operation, input);
        }
      }

      const savedRelationships = await refreshRelationships(saved.id);
      await Promise.all([
        refreshOrdinances(filters),
        refreshOrdinance(saved.id),
        refreshMpas(),
        ...saved.linkedMpas.map((link) => refreshMpaLegalData(link.mpa.id)),
      ]);
      const [savedRules] = await Promise.all([
        listOrdinanceRules(saved.id),
      ]);
      setEditorDetail(saved);
      setEditorRecord(asHistoricalOrdinance(saved, savedRules));
      setEditorRelationships(savedRelationships);
      setEditorTarget(undefined);
      setEditorMode("view");
      setFocusDeleteButton(false);
      setFocusMpaActionId(null);
      setActiveModal("editor");
      toast.success(editorMode === "correct" ? "Ordinance correction saved." : "Ordinance saved.");
    } catch (error) {
      const message = getApiErrorMessage(error);
      setEditorError(message);
    } finally {
      setEditorSaving(false);
    }
  };

  const handleEditorDelete = async (
    currentPassword: string,
    reason: OrdinanceDeletionReason,
    mergeIntoOrdinanceId?: string,
  ) => {
    if (!editorRecord) throw new Error("The Ordinance to delete is no longer loaded.");
    setEditorSaving(true);
    setEditorError(null);
    const affectedMpaIds = editorDetail?.linkedMpas.map((link) => link.mpa.id) ?? [];
    try {
      await deleteOrdinance(
        editorRecord.id,
        currentPassword,
        reason,
        mergeIntoOrdinanceId,
      );
    } catch (error) {
      throw error;
    } finally {
      setEditorSaving(false);
    }
    setActiveModal(null);
    setEditorMode("view");
    setEditorRecord(null);
    setEditorTarget(undefined);
    setEditorDetail(null);
    setEditorRelationships([]);
    setEditorError(null);
    setDeleteReason("");
    setForceDeleteReason("");
    void Promise.all([
      refreshOrdinances(filters),
      ...affectedMpaIds.map((mpaId) => refreshMpaLegalData(mpaId)),
    ]).then(() => {
      window.requestAnimationFrame(() => ordinanceListHeadingRef.current?.focus());
      toast.success("Ordinance deleted and registry refreshed.");
    }).catch((error: unknown) => {
      window.requestAnimationFrame(() => ordinanceListHeadingRef.current?.focus());
      toast.warning(`Ordinance was deleted, but related data could not be refreshed: ${getApiErrorMessage(error)}`);
    });
  };

  const handleForceDelete = async (currentPassword: string, reason: OrdinanceDeletionReason) => {
    if (!editorRecord) throw new Error("The Ordinance to force-delete is no longer loaded.");
    setEditorSaving(true);
    setEditorError(null);
    const affectedMpaIds = editorDetail?.linkedMpas.map((link) => link.mpa.id) ?? [];
    try {
      await forceDeleteOrdinance(
        editorRecord.id,
        currentPassword,
        reason,
      );
    } catch (error) {
      throw error;
    } finally {
      setEditorSaving(false);
    }
    setActiveModal(null);
    setEditorMode("view");
    setEditorRecord(null);
    setEditorTarget(undefined);
    setEditorDetail(null);
    setEditorRelationships([]);
    setEditorError(null);
    setForceDeleteReason("");
    setDeleteReason("");
    void Promise.all([
      refreshOrdinances(filters),
      ...affectedMpaIds.map((mpaId) => refreshMpaLegalData(mpaId)),
    ]).then(() => {
      window.requestAnimationFrame(() => ordinanceListHeadingRef.current?.focus());
      toast.success("Erroneous Ordinance record force-deleted and registry refreshed.");
    }).catch((error: unknown) => {
      window.requestAnimationFrame(() => ordinanceListHeadingRef.current?.focus());
      toast.warning(`The record was force-deleted, but related data could not be refreshed: ${getApiErrorMessage(error)}`);
    });
  };

  const filtersActive = search.trim() !== "" || statusFilter !== "all" || effectFilter !== "all";

  return (
    <div className="space-y-6">
      <PageHeader
        size="page"
        title="Legal Ordinances Repository"
        titleRef={ordinanceListHeadingRef}
        titleTabIndex={-1}
        titleClassName="focus:outline-none"
        description="Authenticated ordinance and legal data from the management service."
        actions={(
          <>
            {/* Page-wide: reloads the complete filtered result set, and with it the counts below */}
            <Button type="button" variant="secondary" onClick={() => void refreshOrdinances(filters)} disabled={listLoading}>
              <RefreshCw className={listLoading ? "animate-spin motion-reduce:animate-none" : ""} aria-hidden="true" />
              Refresh
            </Button>
            {isAdmin ? (
              <Button type="button" onClick={openCreate}>Register Ordinance</Button>
            ) : isStaffOnly ? (
              <Button type="button" onClick={openCreate}>Propose Ordinance</Button>
            ) : (
              <Badge variant="neutral" className="w-fit">Read-only · ordinance changes require Admin access</Badge>
            )}
          </>
        )}
        summary={(
          <StatStrip label="Ordinance totals" className="xl:grid-cols-6" embedded>
            <Stat label="Matching ordinances" icon={ScrollText} value={count} description="Backend result count across all pages" />
            <Stat label="Amended" icon={FilePen} value={legalCounts.amended} tone="warning" description="Relationship effect, current result set" />
            <Stat label="Replaced" icon={Replace} value={legalCounts.replaced} description="Relationship effect, current result set" />
            <Stat label="Repealed" icon={Ban} value={legalCounts.repealed} tone="danger" description="Relationship effect, current result set" />
            <Stat label="Change scheduled" icon={CalendarClock} value={legalCounts.scheduled} description="Future-dated, not yet in effect" />
            <Stat label="Ambiguous" icon={CircleHelp} value={legalCounts.ambiguous} description="Needs legal review" />
          </StatStrip>
        )}
      />
      {/* The note explains the counts above it, so it stays directly under the header. */}
      <p className="text-xs text-fg-secondary" data-testid="legal-effect-counts-note">
        Counts show each ordinance's relationship effect, derived from its recorded amendment, replacement and repeal relationships as of today. It is not a universal status: an ordinance can be amended or replaced in one MPA and current in another, so legal standing is shown per MPA in the details. The recorded status is shown separately
        {legalCounts.recordedMismatch > 0 ? ` and differs from the relationships for ${legalCounts.recordedMismatch} ordinance${legalCounts.recordedMismatch === 1 ? "" : "s"} in this result` : ""}.
      </p>

      <FilterBar
        search={{ label: "Search ordinances", placeholder: "Search ordinance number, title, or issuing body", value: search, onChange: setSearch }}
        resetVisible={filtersActive}
        onReset={() => { setSearch(""); setStatusFilter("all"); setEffectFilter("all"); }}
      >
        {/* Two separate legal concepts, two separate controls: the DERIVED relationship effect (legal_effect) and the RECORDED status (legal_status) */}
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <label htmlFor="ordinance-effect-filter" className="shrink-0 text-xs font-medium text-fg-secondary">Relationship effect</label>
          <Select value={effectFilter} onValueChange={(value) => setEffectFilter(value as EffectFilter)}>
            <SelectTrigger id="ordinance-effect-filter" className="w-full sm:w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              {effectFilterOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <label htmlFor="ordinance-status-filter" className="shrink-0 text-xs font-medium text-fg-secondary">Recorded status</label>
          <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as StatusFilter)}>
            <SelectTrigger id="ordinance-status-filter" className="w-full sm:w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              {(["all", "active", "amended", "repealed", "replaced"] as const).map((status) => (
                <SelectItem key={status} value={status}>{status === "all" ? "All" : statusLabels[status]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </FilterBar>

      {listError && (
        <InlineAlert tone="danger" role="alert" motion="enter">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>Ordinances could not be loaded: {listError}</p>
            <Button type="button" size="sm" variant="secondary" onClick={() => { void refreshOrdinances(filters); }}>Retry</Button>
          </div>
        </InlineAlert>
      )}
      {editorError && !editorOpen && (
        <InlineAlert tone="danger" role="alert" motion="enter"><p>Ordinance details could not be loaded: {editorError}</p></InlineAlert>
      )}

      <div aria-live="polite" className={reveal}>
        {listLoading && (
          <div role="status" aria-label="Loading ordinances from the backend" className="space-y-3">
            {[0, 1, 2].map((row) => <Skeleton key={row} className="h-32 w-full" />)}
          </div>
        )}
        {!listLoading && !listError && ordinances.length === 0 && (
          <div className="rounded-lg border border-line bg-surface">
            <EmptyState
              icon={FileText}
              title={filtersActive ? "No backend ordinances match these filters." : "No ordinances are recorded in the backend."}
              description={filtersActive ? "Try clearing the search or status filter." : isAdmin ? "Register an ordinance to add the first legal record." : "Ordinance records added by Admins appear here."}
              action={!filtersActive && isAdmin ? <Button type="button" size="sm" onClick={openCreate}>Register Ordinance</Button> : undefined}
            />
          </div>
        )}
        {ordinances.length > 0 && (
          <div ref={ordinanceListRef} className="scroll-mt-4">
          <PagedRegion
            pageKey={`${JSON.stringify(filters)}|${shownOrdinancePage}`}
            direction={ordinancePageDirection}
            onPageShown={() => {
              // a page change from the controls under a long list brings the new page's first card into view (never on load or filter changes)
              const list = ordinanceListRef.current;
              if (ordinancePageDirection !== "none" && list && list.getBoundingClientRect().top < 0) {
                list.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
              }
            }}
          >
          <ul className="space-y-3">
            {visibleOrdinances.map((ordinance) => (
              <li key={ordinance.id}>
                <OrdinanceSummaryCard
                  ordinance={ordinance}
                  summary={details[ordinance.id]?.summary}
                  detailLoading={Boolean(detailLoading[ordinance.id])}
                  detailError={detailErrors[ordinance.id]}
                  relationships={relationships[ordinance.id]}
                  relationshipError={relationshipErrors[ordinance.id]}
                  isAdmin={isAdmin}
                  canProposeCorrection={isStaffOnly}
                  onViewDetails={() => void loadEditorRecord(ordinance.id, "view")}
                  onEdit={() => void loadEditorRecord(ordinance.id, "correct")}
                  onAmend={() => void openLegalOperation(ordinance.id, "amend")}
                  onReplace={() => void openLegalOperation(ordinance.id, "replace")}
                  onRepeal={() => void openLegalOperation(ordinance.id, "repeal")}
                  onLoadDetails={() => {
                    if (!details[ordinance.id]) {
                      void refreshOrdinance(ordinance.id).catch(() => undefined);
                    }
                    if (!relationships[ordinance.id] && !relationshipErrors[ordinance.id]) {
                      void refreshRelationships(ordinance.id).catch(() => undefined);
                    }
                  }}
                />
              </li>
            ))}
          </ul>
          </PagedRegion>
          <ListPagination
            count={ordinances.length}
            page={shownOrdinancePage}
            pageSize={ORDINANCE_PAGE_SIZE}
            hasPrevious={shownOrdinancePage > 1}
            hasNext={shownOrdinancePage < ordinancePageCount}
            onPageChange={goToOrdinancePage}
          />
          </div>
        )}
      </div>

      {editorMode === "view" && editorLoading && (
        <LoadingState label="Loading Ordinance details…" rows={2} />
      )}
      {editorError && editorOpen && (
        <InlineAlert tone="danger" role="alert" motion="enter"><p>{editorError}</p></InlineAlert>
      )}
      <DialogPresence show={editorOpen} onExited={handoff.flush}><OrdinanceRecordEditor
        open
        mode={editorMode}
        ordinance={editorRecord}
        targetOrdinance={editorTarget}
        mpas={availableMpas}
        mpaLoading={isLoadingMpas}
        mpaError={mpaError}
        onRetryMpaLoad={() => { void refreshMpas(); }}
        ordinances={editorRecord ? [editorRecord] : editorTarget ? [editorTarget] : []}
        relationships={[]}
        legalRelationships={editorRelationships}
        role={user?.role ?? "staff"}
        actorId={user?.id}
        saving={editorSaving}
        apiError={editorError}
        focusDeleteButton={focusDeleteButton}
        linkedMpa={editorDetail
          ? availableMpas.find((mpa) => mpa.id === editorDetail.linkedMpas.find((link) => link.isPrimary)?.mpa.id)
          : undefined}
        boundaryMpa={editorDetail
          ? availableMpas.find((mpa) => mpa.id === editorDetail.linkedMpas.find((link) => link.isPrimary)?.mpa.id
            && mpa.status === "active" && !mpa.archived && !mpa.archivedAt && hasValidPublishedPolygon(mpa))
          : undefined}
        linkedMpaName={editorDetail?.linkedMpas.map((link) => link.mpa.name).join(", ")}
        resolutionState={editorDetail
          ? editorDetail.legalResolution[editorDetail.linkedMpas.find((link) => link.isPrimary)?.mpa.id ?? ""]?.state
          : undefined}
        legalScope={isStaffOnly && ["amend", "replace", "repeal"].includes(editorMode) && editorDetail && editorTarget?.id === editorDetail.id ? legalScopeLinks(editorDetail) : undefined}
        legalEffect={editorDetail?.legalEffect}
        mpaLegalStanding={editorDetail?.mpaLegalStanding}
        lifecycleStatus={editorDetail?.lifecycleStatus}
        proposal={isStaffOnly}
        sourceDocuments={editorSourceDocuments}
        onRequestCorrect={isAdmin || isStaffOnly ? () => {
          setEditorError(null);
          setFocusMpaActionId(null);
          setEditorMode("correct");
          handoff.goTo("editor");
        } : undefined}
        onRequestDelete={isAdmin ? () => {
          setEditorError(null);
          setFocusDeleteButton(false);
          setFocusMpaActionId(null);
          setDeleteReason("");
          setForceDeleteReason("");
          handoff.goTo("delete-confirm");
        } : undefined}
        onCancelEdit={() => {
          setEditorError(null);
          setEditorMode("view");
          handoff.goTo("editor");
        }}
        onClose={() => {
          if (!editorSaving) {
            setFocusDeleteButton(false);
            setFocusMpaActionId(null);
            setActiveModal(null);
            setEditorError(null);
          }
        }}
        onSave={handleEditorSave}
        linkedMpas={linkedMpaEstablishment}
        onMpaMetadataAction={canUseMpaMetadata ? openMpaMetadata : undefined}
        mpaMetadataActionLabel={isAdmin ? "Edit MPA metadata" : "Propose MPA metadata change"}
        focusMpaActionId={focusMpaActionId}
      /></DialogPresence>
      <DialogPresence show={activeModal === "mpa-metadata" && Boolean(metadataMpa)} onExited={handoff.flush}>
        {metadataMpa ? (
          <ManualMpaEntryForm
            key={metadataMpa.id}
            scope="metadata"
            mode="edit"
            existingMpa={metadataMpa}
            isStaff={isStaffOnly}
            role={user?.role || "staff"}
            actorId={user?.id}
            calculateArea={noArea}
            onPreviewChange={ignoreMetadataCallback}
            onSaveDraft={ignoreMetadataCallback}
            onSaveMpa={(mpa) => saveOrdinanceSideMetadata(mpa, { reason: "" })}
            onSubmitForApproval={ignoreMetadataCallback}
            onSubmitRecordProposal={isStaffOnly ? saveOrdinanceSideMetadata : undefined}
            submitError={metadataError}
            onCancel={returnToOrdinanceDetails}
          />
        ) : null}
      </DialogPresence>
      {safeguardPrompts}
      <DialogPresence show={activeModal === "delete-confirm" && Boolean(editorRecord) && isAdmin} onExited={handoff.flush}>
        <OrdinanceDeleteConfirmation
          open
          ordinance={editorRecord as Ordinance}
          reason={deleteReason}
          onReasonChange={setDeleteReason}
          onOpenChange={(open) => {
            if (!open) {
              setFocusDeleteButton(true);
              setDeleteReason("");
              handoff.goTo("editor");
            }
          }}
          onDelete={handleEditorDelete}
          onDeleteBlocked={(reason) => {
            setDeleteReason(reason);
            handoff.goTo("delete-blocked");
          }}
        />
      </DialogPresence>
      <DialogPresence show={activeModal === "delete-blocked" && Boolean(editorRecord) && isAdmin} onExited={handoff.flush}>
        <OrdinanceDeleteBlockedConfirmation
          open
          onOpenChange={(open) => {
            if (!open) {
              setDeleteReason("");
              setFocusDeleteButton(true);
              handoff.goTo("editor");
            }
          }}
          onBack={() => handoff.goTo("delete-confirm")}
          onContinue={() => {
            if (!deleteReason) return;
            setForceDeleteReason(deleteReason);
            handoff.goTo("force-delete-confirm");
          }}
        />
      </DialogPresence>
      <DialogPresence show={activeModal === "force-delete-confirm" && Boolean(editorRecord) && isAdmin} onExited={handoff.flush}>
        <OrdinanceForceDeleteConfirmation
          open
          ordinance={editorRecord as Ordinance}
          reason={forceDeleteReason || "erroneous"}
          onOpenChange={(open) => {
            if (!open) {
              handoff.goTo("delete-confirm");
            }
          }}
          onForceDelete={async (currentPassword) => {
            await handleForceDelete(currentPassword, forceDeleteReason || "erroneous");
          }}
        />
      </DialogPresence>
    </div>
  );
}

function OrdinanceSummaryCard({
  ordinance,
  summary,
  detailLoading,
  detailError,
  relationships,
  relationshipError,
  isAdmin,
  canProposeCorrection = false,
  onViewDetails,
  onEdit,
  onAmend,
  onReplace,
  onRepeal,
  onLoadDetails,
}: {
  ordinance: OrdinanceSummary;
  summary?: string | null;
  detailLoading: boolean;
  detailError?: string;
  relationships?: OrdinanceRelationship[];
  relationshipError?: string;
  isAdmin: boolean;
  canProposeCorrection?: boolean;
  onViewDetails: () => void;
  onEdit: () => void;
  onAmend: () => void;
  onReplace: () => void;
  onRepeal: () => void;
  onLoadDetails: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const loadRequestedRef = useRef(false);

  useEffect(() => {
    const element = cardRef.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      if (loadRequestedRef.current) return;
      loadRequestedRef.current = true;
      onLoadDetails();
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (!loadRequestedRef.current && entries.some((entry) => entry.isIntersecting)) {
        loadRequestedRef.current = true;
        observer.disconnect();
        onLoadDetails();
      }
    }, { rootMargin: "200px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [onLoadDetails]);

  const recordedNotice = recordedStatusNotice(ordinance.legalEffect, statusLabels[ordinance.legalStatus]);
  const relationshipBadges = (relationships ?? []).map((relationship) => {
    const related = relationship.direction === "outgoing"
      ? relationship.targetOrdinance
      : relationship.sourceOrdinance;
    const verb = relationship.type.charAt(0).toLocaleUpperCase() + relationship.type.slice(1);
    return `${verb}${relationship.direction === "incoming" ? " by" : ""} ${related.number}`.trim();
  });

  const secondaryActions: RowAction[] = isAdmin ? [
    { label: "Edit", icon: Pencil, onSelect: onEdit },
    { label: "Amend Ordinance", icon: FilePlus2, onSelect: onAmend },
    { label: "Replace Ordinance", icon: Replace, onSelect: onReplace },
    { label: "Repeal Ordinance", icon: Ban, destructive: true, onSelect: onRepeal },
  ] : canProposeCorrection ? [
    // Staff: corrections and legal lifecycle operations, as proposals only (submitted through /approvals/ and decided by an Admin).
    // Direct amend/replace/repeal and deletion stay Admin-only.
    { label: "Propose correction", icon: Pencil, onSelect: onEdit },
    ...(ordinance.lifecycleStatus === "active" ? [
      { label: "Propose amendment", icon: FilePlus2, onSelect: onAmend },
      { label: "Propose replacement", icon: Replace, onSelect: onReplace },
      { label: "Propose repeal", icon: Ban, destructive: true, onSelect: onRepeal },
    ] : []),
  ] : [];

  return (
    <div ref={cardRef}>
      <article
        data-testid="ordinance-summary-card"
        className="rounded-lg border border-line bg-surface p-4 transition-colors hover:bg-hover sm:p-5"
      >
        <div className="flex items-start gap-4">
          <span className="hidden size-11 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-raised sm:flex">
            <ScrollText className="size-5 text-link" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold text-fg">{ordinance.number}</h2>
              <StatusBadge
                status={ordinance.legalStatus}
                label={`Recorded: ${statusLabels[ordinance.legalStatus]}`}
                title="Status as recorded on the ordinance. It is not updated from amendments, replacements or repeals."
              />
              {ordinance.legalEffect && <LegalEffectBadge effect={ordinance.legalEffect} />}
              {ordinance.legalEffect && ordinance.legalEffect.scheduledIncomingCount > 0 && (
                <Badge variant="info" className="whitespace-normal text-left">
                  Change scheduled{ordinance.legalEffect.nextTransitionDate ? ` ${ordinance.legalEffect.nextTransitionDate}` : ""}
                </Badge>
              )}
              {ordinance.lifecycleStatus === "retired" && <Badge variant="muted">Retired from the system</Badge>}
              {relationshipBadges.map((label, index) => (
                <Badge key={`${ordinance.id}-relationship-${index}`} variant="neutral">
                  {label}
                </Badge>
              ))}
            </div>
            <h3 className="text-base font-medium text-fg-secondary">{ordinance.title}</h3>
            {recordedNotice && <p className="text-xs text-warning" role="status" data-testid="recorded-status-notice">{recordedNotice}</p>}
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-fg-secondary">
              {summary?.trim() || (detailLoading ? "Loading ordinance summary…" : detailError ? "Summary unavailable." : "Summary not recorded.")}
            </p>
            <p className="inline-flex items-center gap-2 text-sm text-fg-muted">
              <Calendar className="size-4" aria-hidden="true" />
              Enacted: {ordinance.dateEnacted || "Not recorded"}
            </p>
            {relationshipError && (
              <p className="text-xs text-warning" role="status">Legal relationship badges are unavailable.</p>
            )}
            <RowActions
              className="flex flex-wrap items-center gap-2 pt-2"
              subject={`Ordinance ${ordinance.number}`}
              primary={<Button type="button" size="sm" variant="secondary" onClick={onViewDetails}>View Details</Button>}
              items={secondaryActions}
            />
          </div>
        </div>
      </article>
    </div>
  );
}
