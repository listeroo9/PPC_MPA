import { useEffect, useMemo, useRef, useState } from "react";
import { Calendar, FileText, RefreshCw, ScrollText, Search } from "lucide-react";
import { useNavigate } from "react-router";
import {
  correctOrdinance,
  createOrdinanceAggregate,
  createOrdinanceLegalLayer,
  deleteOrdinance,
  forceDeleteOrdinance,
  listOrdinanceRules,
  type OrdinanceRelationship,
  type OrdinanceLegalStatus,
  type OrdinanceSummary,
  type OrdinanceAggregateInput,
  type OrdinanceRuleType,
  type OrdinanceDetail,
  type OrdinanceDeletionReason,
} from "../api/ordinances.ts";
import { getApiErrorMessage } from "../api/errors.ts";
import { asHistoricalOrdinance } from "../components/OrdinanceDetailsPresentation";
import {
  OrdinanceDeleteBlockedConfirmation,
  OrdinanceDeleteConfirmation,
  OrdinanceForceDeleteConfirmation,
} from "../components/OrdinanceDeleteConfirmation";
import { OrdinanceRecordEditor, ordinanceRulesDraft, type OrdinanceRuleGroup } from "../components/OrdinanceRecordEditor";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { useAuth } from "../contexts/AuthContext";
import { useOrdinances } from "../contexts/OrdinanceContext";
import { useMpa } from "../contexts/MpaContext";
import { useSpatial } from "../contexts/SpatialContext";
import type { Ordinance } from "../data/mockData";
import { hasValidPublishedPolygon } from "../lib/publicOrdinanceView";
import { toast } from "sonner";

type StatusFilter = "all" | OrdinanceLegalStatus;
type ActiveOrdinanceModal = "editor" | "delete-confirm" | "delete-blocked" | "force-delete-confirm" | null;

const statusLabels: Record<OrdinanceLegalStatus, string> = {
  active: "Active",
  amended: "Amended",
  replaced: "Replaced",
  repealed: "Repealed",
};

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
      // Adoption and approval live only in role-tagged dates, not the legacy scalar.
      dateEnacted: null,
      effectivityDate: ordinance.effectivity || null,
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

export function BackendOrdinances() {
  const { user, isAdmin } = useAuth();
  const { allMpas, isLoadingMpas, mpaError, refreshMpas } = useMpa();
  const { spatialMpas } = useSpatial();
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
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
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
  const ordinanceListHeadingRef = useRef<HTMLHeadingElement>(null);
  const editorOpen = activeModal === "editor";

  const filters = useMemo(() => ({
    ...(statusFilter === "all" ? {} : { legal_status: statusFilter }),
    ...(search.trim() ? { search: search.trim() } : {}),
  }), [search, statusFilter]);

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

  if (user && user.role !== "admin" && user.role !== "staff") {
    navigate("/dashboard", { replace: true });
    return null;
  }

  const count = ordinanceCount;
  const legalCounts = ordinances.reduce<Record<OrdinanceLegalStatus, number>>((totals, ordinance) => {
    totals[ordinance.legalStatus] += 1;
    return totals;
  }, { active: 0, amended: 0, replaced: 0, repealed: 0 });

  const availableMpas = useMemo(() => {
    const spatialById = new Map(spatialMpas.map((mpa) => [mpa.id, mpa]));
    return allMpas.map((mpa) => {
      const spatialMpa = spatialById.get(mpa.id);
      return spatialMpa
        ? { ...mpa, spatialComponents: spatialMpa.spatialComponents }
        : mpa;
    });
  }, [allMpas, spatialMpas]);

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
      setEditorDetail(detail);
      setEditorRecord(record);
      setEditorTarget(undefined);
      setEditorRelationships(related);
      if (open) {
        setFocusDeleteButton(false);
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
    setEditorMode("create");
    setActiveModal("editor");
  };

  const handleEditorSave = async (updated: Ordinance, correctionReason: string, effectiveDate: string, relationshipNote: string) => {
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
        saved = await correctOrdinance(editorRecord.id, {
          correctionReason,
          sourceReference: updated.sourceReference ?? "",
          ...(Object.keys(metadata).length ? { metadata } : {}),
          ...(changedRules.length ? { rules: changedRules } : {}),
          ...(associationChanges.length ? { mpaAssociations: associationChanges } : {}),
        });
      } else {
        if (editorMode === "view") {
          throw new Error("Choose a supported Ordinance operation before saving.");
        }
        const input = aggregateInput(updated, editorMode, effectiveDate, relationshipNote);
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
      setActiveModal("editor");
      toast.success(editorMode === "correct" ? "Ordinance correction saved." : "Ordinance saved.");
    } catch (error) {
      const message = getApiErrorMessage(error);
      setEditorError(message);
      toast.error(`Ordinance could not be saved: ${message}`);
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
      toast.error(`Ordinance was deleted, but related data could not be refreshed: ${getApiErrorMessage(error)}`);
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
      toast.error(`The record was force-deleted, but related data could not be refreshed: ${getApiErrorMessage(error)}`);
    });
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 ref={ordinanceListHeadingRef} tabIndex={-1} className="text-3xl font-bold text-gray-900">Legal Ordinances Repository</h1>
          <p className="mt-1 text-gray-600">Authenticated ordinance and legal data from the management service.</p>
        </div>
        {isAdmin ? (
          <Button type="button" onClick={openCreate}>Register Ordinance</Button>
        ) : (
          <Badge variant="outline" className="w-fit">Read-only · ordinance changes require Admin access</Badge>
        )}
      </header>

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5" aria-label="Ordinance totals">
        <Card className="border-l-4 border-l-blue-600">
          <CardHeader className="pb-3">          <CardDescription>Matching ordinances</CardDescription><CardTitle className="text-3xl">{count}</CardTitle></CardHeader>
          <CardContent><p className="text-sm text-gray-600">Backend result count across all pages</p></CardContent>
        </Card>
        {(["active", "amended", "repealed", "replaced"] as const).map((status) => (
          <Card key={status} className="border-l-4 border-l-slate-500">
            <CardHeader className="pb-3"><CardDescription>{statusLabels[status]}</CardDescription><CardTitle className="text-3xl">{legalCounts[status]}</CardTitle></CardHeader>
            <CardContent><p className="text-sm text-gray-600">Current result set</p></CardContent>
          </Card>
        ))}
      </section>

      <Card>
        <CardContent className="space-y-4 pt-6">
          <div className="flex flex-col gap-3 lg:flex-row">
            <div className="relative min-w-0 flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" aria-hidden="true" />
              <Input
                placeholder="Search ordinance number, title, or issuing body"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="pl-10"
                aria-label="Search ordinances"
              />
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by legal status">
              {(["all", "active", "amended", "repealed", "replaced"] as const).map((status) => (
                <Button
                  key={status}
                  type="button"
                  size="sm"
                  variant={statusFilter === status ? "default" : "outline"}
                  aria-pressed={statusFilter === status}
                  onClick={() => setStatusFilter(status)}
                >
                  {status === "all" ? "All" : statusLabels[status]}
                </Button>
              ))}
            </div>
            <Button type="button" variant="outline" onClick={() => void refreshOrdinances(filters)} disabled={listLoading}>
              <RefreshCw className={`mr-2 h-4 w-4 ${listLoading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>
          {listLoading && <p className="text-sm text-slate-600" role="status">Loading ordinances from the backend…</p>}
          {listError && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
              Ordinances could not be loaded: {listError}
            </div>
          )}
          {editorError && !editorOpen && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
              Ordinance details could not be loaded: {editorError}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="space-y-4" aria-live="polite">
        {!listLoading && !listError && ordinances.length === 0 && (
          <Card><CardContent className="py-12 text-center">
            <FileText className="mx-auto mb-4 h-12 w-12 text-gray-400" aria-hidden="true" />
            <p className="text-gray-700">{search.trim() || statusFilter !== "all" ? "No backend ordinances match these filters." : "No ordinances are recorded in the backend."}</p>
          </CardContent></Card>
        )}
        {ordinances.map((ordinance) => (
          <OrdinanceSummaryCard
            key={ordinance.id}
            ordinance={ordinance}
            summary={details[ordinance.id]?.summary}
            detailLoading={Boolean(detailLoading[ordinance.id])}
            detailError={detailErrors[ordinance.id]}
            relationships={relationships[ordinance.id]}
            relationshipError={relationshipErrors[ordinance.id]}
            isAdmin={isAdmin}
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
        ))}
      </div>

      {editorMode === "view" && editorLoading && (
        <p className="text-sm text-slate-600" role="status">Loading Ordinance details…</p>
      )}
      {editorError && editorOpen && (
        <p className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">{editorError}</p>
      )}
      {editorOpen && <OrdinanceRecordEditor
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
        onRequestCorrect={isAdmin ? () => {
          setEditorError(null);
          setEditorMode("correct");
        } : undefined}
        onRequestDelete={isAdmin ? () => {
          setEditorError(null);
          setFocusDeleteButton(false);
          setDeleteReason("");
          setForceDeleteReason("");
          setActiveModal("delete-confirm");
        } : undefined}
        onCancelEdit={() => {
          setEditorError(null);
          setEditorMode("view");
        }}
        onClose={() => {
          if (!editorSaving) {
            setFocusDeleteButton(false);
            setActiveModal(null);
            setEditorError(null);
          }
        }}
        onSave={handleEditorSave}
      />}
      {activeModal === "delete-confirm" && editorRecord && isAdmin && (
        <OrdinanceDeleteConfirmation
          open
          ordinance={editorRecord}
          reason={deleteReason}
          onReasonChange={setDeleteReason}
          onOpenChange={(open) => {
            if (!open) {
              setFocusDeleteButton(true);
              setDeleteReason("");
              setActiveModal("editor");
            }
          }}
          onDelete={handleEditorDelete}
          onDeleteBlocked={(reason) => {
            setDeleteReason(reason);
            setActiveModal("delete-blocked");
          }}
        />
      )}
      {activeModal === "delete-blocked" && editorRecord && isAdmin && (
        <OrdinanceDeleteBlockedConfirmation
          open
          onOpenChange={(open) => {
            if (!open) {
              setDeleteReason("");
              setFocusDeleteButton(true);
              setActiveModal("editor");
            }
          }}
          onBack={() => setActiveModal("delete-confirm")}
          onContinue={() => {
            if (!deleteReason) return;
            setForceDeleteReason(deleteReason);
            setActiveModal("force-delete-confirm");
          }}
        />
      )}
      {activeModal === "force-delete-confirm" && editorRecord && isAdmin && (
        <OrdinanceForceDeleteConfirmation
          open
          ordinance={editorRecord}
          reason={forceDeleteReason || "erroneous"}
          onOpenChange={(open) => {
            if (!open) {
              setActiveModal("delete-confirm");
            }
          }}
          onForceDelete={async (currentPassword) => {
            await handleForceDelete(currentPassword, forceDeleteReason || "erroneous");
          }}
        />
      )}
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

  const relationshipBadges = (relationships ?? []).map((relationship) => {
    const related = relationship.direction === "outgoing"
      ? relationship.targetOrdinance
      : relationship.sourceOrdinance;
    const verb = relationship.type.charAt(0).toLocaleUpperCase() + relationship.type.slice(1);
    return `${verb}${relationship.direction === "incoming" ? " by" : ""} ${related.number}`.trim();
  });

  return (
    <div ref={cardRef}>
    <Card
      data-testid="ordinance-summary-card"
      className="rounded-lg border border-slate-700 bg-slate-900 text-slate-100 shadow-sm transition-shadow hover:shadow-lg"
    >
      <CardContent className="p-5 sm:p-6">
        <div className="flex items-start gap-4">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-800">
            <ScrollText className="size-6 text-sky-300" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold text-slate-100">{ordinance.number}</h2>
              <Badge className="border border-emerald-700 bg-emerald-950 text-emerald-200">
                {statusLabels[ordinance.legalStatus]}
              </Badge>
              {relationshipBadges.map((label, index) => (
                <Badge key={`${ordinance.id}-relationship-${index}`} variant="outline" className="border-slate-600 text-slate-200">
                  {label}
                </Badge>
              ))}
            </div>
            <h3 className="mt-2 text-lg font-semibold text-slate-200">{ordinance.title}</h3>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-300">
              {summary?.trim() || (detailLoading ? "Loading ordinance summary…" : detailError ? "Summary unavailable." : "Summary not recorded.")}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-slate-300">
              <span className="inline-flex items-center gap-2">
                <Calendar className="size-4 text-slate-400" aria-hidden="true" />
                Enacted: {ordinance.dateEnacted || "Not recorded"}
              </span>
            </div>
            {relationshipError && (
              <p className="mt-2 text-xs text-amber-300" role="status">Legal relationship badges are unavailable.</p>
            )}
            <div className="mt-5 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" className="border-slate-600 bg-slate-800 text-slate-100 hover:!bg-slate-700 hover:!text-white" onClick={onViewDetails}>
                View Details
              </Button>
              {isAdmin && (
                <>
                  <Button type="button" size="sm" variant="outline" className="border-slate-600 bg-slate-800 text-slate-100 hover:!bg-slate-700 hover:!text-white" onClick={onEdit}>
                    Edit
                  </Button>
                  <Button type="button" size="sm" variant="outline" className="border-slate-600 bg-slate-800 text-slate-100 hover:!bg-slate-700 hover:!text-white" onClick={onAmend}>
                    Amend Ordinance
                  </Button>
                  <Button type="button" size="sm" variant="outline" className="border-slate-600 bg-slate-800 text-slate-100 hover:!bg-slate-700 hover:!text-white" onClick={onReplace}>
                    Replace Ordinance
                  </Button>
                  <Button type="button" size="sm" variant="outline" className="border-slate-600 bg-slate-800 text-slate-100 hover:!bg-slate-700 hover:!text-white" onClick={onRepeal}>
                    Repeal Ordinance
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
    </div>
  );
}
