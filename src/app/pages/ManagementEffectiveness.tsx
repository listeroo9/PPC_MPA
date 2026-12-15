import { PageHeader } from "../components/ds/PageHeader";
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { InlineAlert } from "../components/ds/InlineAlert";
import { FilterBar } from "../components/ds/FilterBar";
import { Skeleton } from "../components/ui/skeleton";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { Eye, Plus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { StatusBadge } from "../components/ds/StatusBadge";
import { Textarea } from "../components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { useAuth } from "../contexts/AuthContext";
import { useMpa } from "../contexts/MpaContext";
import { getApiErrorMessage } from "../api/errors";
import {
  createMeatDraft,
  deactivateMeatAssessment,
  getMeatAssessment,
  listMeatAssessments,
  listMeatItems,
  reactivateMeatAssessment,
  returnMeatAssessment,
  reviewMeatAssessment,
  saveMeatResponses,
  submitMeatAssessment,
  updateMeatDraft,
  type MeatAssessmentWriteInput,
  type MeatLifecycleFilter,
} from "../api/meat";
import { MeatAssessmentForm } from "../components/MeatAssessmentForm";
import { MeatLifecycleDialog, type MeatLifecycleAction } from "../components/MeatLifecycleDialog";
import { MeatAssessmentResults } from "../components/MeatAssessmentResults";
import { ListPagination } from "../components/ListPagination";
import { PagedRegion } from "../components/ds/PagedRegion";
import { pagerProps, usePagedList, usePagedView } from "../lib/usePagedList";
import {
  countAnsweredMeatItems,
  evaluateMeatAssessment,
  isMeatAssessmentActive,
  type MeatAssessment,
  type MeatItemDefinition,
} from "../lib/meatAssessment";

function statusBadge(status: MeatAssessment["status"]) {
  const colors: Record<MeatAssessment["status"], string> = {
    Draft: "bg-surface-raised text-fg-secondary",
    Submitted: "bg-info-bg text-info",
    Reviewed: "bg-success-bg text-success",
    Returned: "bg-warning-bg text-warning",
  };
  return <Badge className={colors[status]}>{status}</Badge>;
}

/** Submitted and Reviewed assessments are complete, so their calculated summary is meaningful. */
function hasResultSummary(assessment: MeatAssessment): boolean {
  return assessment.status === "Submitted" || assessment.status === "Reviewed";
}

const LIFECYCLE_FILTERS: Array<[MeatLifecycleFilter, string]> = [["active", "Active"], ["inactive", "Inactive"], ["all", "All"]];

function lifecycleCountLabel(count: number, filter: MeatLifecycleFilter): string {
  const noun = filter === "all" ? "" : `${filter} `;
  return `${count} ${noun}MEAT assessment${count === 1 ? "" : "s"}`;
}

/** Who, when and why for the latest lifecycle action (shown on inactive records, and on reactivated ones for context). */
function LifecycleNotice({ assessment }: { assessment: MeatAssessment }) {
  const inactive = !isMeatAssessmentActive(assessment);
  if (!inactive && !assessment.lifecycleChangedAt) return null;
  const when = assessment.lifecycleChangedAt ? new Date(assessment.lifecycleChangedAt).toLocaleString() : "";
  return (
    <InlineAlert tone={inactive ? "warning" : "info"} role="status" data-testid="meat-lifecycle-notice">
      <p className="font-medium">
        {inactive
          ? "Inactive: kept for history only. Excluded from recognized results, maps, dashboards, reports and the Researcher API."
          : "Reactivated: this assessment was previously inactive."}
      </p>
      <p className="mt-1">
        {inactive ? "Deactivated" : "Reactivated"}{assessment.lifecycleChangedByName ? ` by ${assessment.lifecycleChangedByName}` : ""}{when ? ` on ${when}` : ""}.
        {assessment.lifecycleReason ? ` Reason: ${assessment.lifecycleReason}` : ""}
      </p>
    </InlineAlert>
  );
}

export function ManagementEffectiveness() {
  const { user, isStaff, isAdmin } = useAuth();
  const { activeMpas } = useMpa();
  const [searchParams, setSearchParams] = useSearchParams();
  const [meatCatalog, setMeatCatalog] = useState<MeatItemDefinition[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [meatFormOpen, setMeatFormOpen] = useState(false);
  const [meatEditing, setMeatEditing] = useState<MeatAssessment | null>(null);
  const [meatReadOnly, setMeatReadOnly] = useState(false);
  const [meatViewTab, setMeatViewTab] = useState<"results" | "details">("results");
  const [meatReturningId, setMeatReturningId] = useState<string | null>(null);
  const [meatReturnReason, setMeatReturnReason] = useState("");
  const [lifecycleFilter, setLifecycleFilter] = useState<MeatLifecycleFilter>("active");
  const [lifecycleTarget, setLifecycleTarget] = useState<{ assessment: MeatAssessment; action: MeatLifecycleAction } | null>(null);
  const assessmentPageSize = 25;

  // Server pagination stays. Assessments are read-mostly, so pages are cached briefly and the neighbours prefetched. Save / submit / review /
  // return / deactivate / reactivate call `refreshMeatAssessments` (= `list.reload()`, which drops the cache); the list is a new query once the
  // item catalog arrives (assessment scores are computed from it) and whenever the lifecycle filter changes (filtered by the backend).
  const list = usePagedList<MeatAssessment>({
    queryKey: `${meatCatalog.length}:${lifecycleFilter}`,
    pageSize: assessmentPageSize,
    ttlMs: 45_000,
    prefetch: { next: true, previous: true },
    fetchPage: ({ page, pageSize, signal }) => meatCatalog.length === 0
      ? Promise.resolve({ count: 0, next: null, previous: null, results: [] })
      : listMeatAssessments(meatCatalog, { page, pageSize, signal, lifecycle: lifecycleFilter }),
  });
  const meatAssessments = useMemo(() => list.data?.results ?? [], [list.data]);
  const assessmentCount = list.count;
  // placeholders only until the FIRST rows arrive; paging keeps the rows on screen
  const isLoading = catalogLoading || (meatCatalog.length > 0 && list.data === null && list.error === null);
  const loadError = catalogError ?? (list.error ? getApiErrorMessage(list.error) : null);
  const reveal = useLoadReveal(isLoading);
  const view = usePagedView(list);
  const refreshMeatAssessments = async () => { list.reload(); };

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const loadCatalog = async () => {
      setCatalogLoading(true);
      setCatalogError(null);
      try {
        const catalog = await listMeatItems(controller.signal);
        if (active) {
          setMeatCatalog(catalog);
        }
      } catch (error) {
        if (active && !controller.signal.aborted) {
          setMeatCatalog([]);
          setCatalogError(getApiErrorMessage(error));
        }
      } finally {
        if (active) setCatalogLoading(false);
      }
    };
    void loadCatalog();
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (isStaff && searchParams.get("new") === "1" && activeMpas.length && meatCatalog.length > 0) {
      setMeatEditing(null);
      setMeatReadOnly(false);
      setMeatViewTab("details");
      setMeatFormOpen(true);
      setSearchParams({}, { replace: true });
    }
  }, [activeMpas, isStaff, meatCatalog.length, searchParams, setSearchParams]);

  const closeMeatForm = () => {
    setMeatFormOpen(false);
    setMeatEditing(null);
    setMeatReadOnly(false);
  };

  const saveMeatAssessment = async (
    record: MeatAssessment,
    submit: boolean,
    onDraftCreated: (assessment: MeatAssessment) => void,
  ) => {
    const input: MeatAssessmentWriteInput = {
      mpaId: record.mpaId,
      assessmentDate: record.assessmentDate,
      evaluatorName: record.evaluatorName,
      evaluatorOrganization: record.evaluatorOrganization,
      evaluatorRole: record.evaluatorRole,
      notes: record.remarks,
    };
    const metadata = record.id
      ? await updateMeatDraft(record.id, input, meatCatalog)
      : await createMeatDraft(input, meatCatalog);
    onDraftCreated(metadata);
    await saveMeatResponses(metadata.id, record.answers, meatCatalog);
    if (submit) await submitMeatAssessment(metadata.id, meatCatalog);
    await refreshMeatAssessments();
    setMeatFormOpen(false);
    setMeatEditing(null);
    setMeatReadOnly(false);
    setMeatViewTab("results");
    toast.success(submit ? "MEAT assessment submitted for Admin review." : "MEAT assessment saved as Draft.");
  };

  const openMeatAssessment = useCallback(async (assessment: MeatAssessment, readOnly: boolean) => {
    try {
      const detailed = await getMeatAssessment(assessment.id, meatCatalog);
      setMeatEditing(detailed);
      setMeatReadOnly(readOnly);
      setMeatViewTab("results");
      setMeatFormOpen(true);
    } catch (error) {
      setActionError(`Unable to load the MEAT assessment: ${getApiErrorMessage(error)}`);
    }
  }, [meatCatalog]);

  useEffect(() => {
    const assessmentId = searchParams.get("meatAssessmentId");
    if (!assessmentId || meatCatalog.length === 0) return;
    const assessment = meatAssessments.find((item) => item.id === assessmentId);
    const readOnly = searchParams.get("meatAssessmentMode") !== "edit";
    if (assessment) {
      void openMeatAssessment(assessment, readOnly);
    } else {
      void getMeatAssessment(assessmentId, meatCatalog).then((details) => {
        setMeatEditing(details);
        setMeatReadOnly(readOnly);
        setMeatViewTab("results");
        setMeatFormOpen(true);
      }).catch((error: unknown) => {
        setActionError(`Unable to load the MEAT assessment: ${getApiErrorMessage(error)}`);
      });
    }
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("meatAssessmentId");
    nextParams.delete("meatAssessmentMode");
    setSearchParams(nextParams, { replace: true });
  }, [meatAssessments, meatCatalog.length, openMeatAssessment, searchParams, setSearchParams]);

  const reviewAssessment = async (assessment: MeatAssessment) => {
    if (!isAdmin || assessment.status !== "Submitted" || !isMeatAssessmentActive(assessment)) return;
    try {
      await reviewMeatAssessment(assessment.id, meatCatalog);
      await refreshMeatAssessments();
      setActionError(null);
      toast.success("MEAT assessment marked as Reviewed.");
    } catch (error) {
      setActionError(`Unable to review the MEAT assessment: ${getApiErrorMessage(error)}`);
    }
  };

  const returnAssessment = async () => {
    if (!isAdmin || !meatReturningId || !meatReturnReason.trim()) {
      setActionError("A return reason is required for the MEAT assessment.");
      return;
    }
    try {
      await returnMeatAssessment(meatReturningId, meatReturnReason.trim(), meatCatalog);
      await refreshMeatAssessments();
      setMeatReturningId(null);
      setMeatReturnReason("");
      setActionError(null);
      toast.success("MEAT assessment returned to Staff.");
    } catch (error) {
      setActionError(`Unable to return the MEAT assessment: ${getApiErrorMessage(error)}`);
    }
  };

  const changeLifecycle = async (assessment: MeatAssessment, action: MeatLifecycleAction, reason: string) => {
    const updated = action === "deactivate"
      ? await deactivateMeatAssessment(assessment.id, reason, meatCatalog)
      : await reactivateMeatAssessment(assessment.id, reason, meatCatalog);
    setLifecycleTarget(null);
    setActionError(null);
    if (meatReturningId === assessment.id) {
      setMeatReturningId(null);
      setMeatReturnReason("");
    }
    // An open detail view shows the new lifecycle at once; the list (and its cached pages) is refetched.
    setMeatEditing((current) => (current && current.id === updated.id ? updated : current));
    await refreshMeatAssessments();
    toast.success(action === "deactivate"
      ? "MEAT assessment deactivated. It is excluded from recognized results."
      : `MEAT assessment reactivated with its ${updated.status} status.`);
  };

  const lifecycleButton = (assessment: MeatAssessment) => isAdmin && (
    isMeatAssessmentActive(assessment)
      ? <Button size="sm" variant="secondary" onClick={() => setLifecycleTarget({ assessment, action: "deactivate" })}>Deactivate</Button>
      : <Button size="sm" variant="secondary" onClick={() => setLifecycleTarget({ assessment, action: "reactivate" })}>Reactivate</Button>
  );

  const reviewerName = meatEditing?.reviewedByName;
  const selectedMpa = activeMpas.find((mpa) => mpa.id === meatEditing?.mpaId);
  const canCreateAssessment = isStaff && !isLoading && !loadError && meatCatalog.length > 0 && activeMpas.length > 0;

  return (
    <div className="space-y-6">
      <PageHeader
        size="page"
        title="Management Effectiveness Tracking"
        description="Backend-authoritative MPA MEAT assessments (2011 tool)."
        actions={isStaff ? (
          <Button
            disabled={!canCreateAssessment}
            onClick={() => {
              setMeatEditing(null);
              setMeatReadOnly(false);
              setMeatViewTab("details");
              setMeatFormOpen(true);
            }}
          >
            <Plus aria-hidden="true" />New Assessment
          </Button>
        ) : undefined}
      />

      {loadError && <p className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert">Backend MEAT data is unavailable: {loadError}</p>}
      {actionError && !meatReturningId && <InlineAlert tone="danger" role="alert" motion="enter">{actionError}</InlineAlert>}
      {!loadError && !isLoading && activeMpas.length === 0 && <p className="rounded-md border border-warning-line bg-warning-bg p-3 text-sm text-warning">No active backend MPA records are available for a new assessment.</p>}

      <FilterBar resultCount={isLoading || loadError ? undefined : lifecycleCountLabel(assessmentCount, lifecycleFilter)}>
        <div role="group" aria-label="Filter assessments by lifecycle" className="flex flex-wrap gap-2">
          {LIFECYCLE_FILTERS.map(([filter, label]) => (
            <Button key={filter} size="sm" variant={lifecycleFilter === filter ? "default" : "secondary"} aria-pressed={lifecycleFilter === filter} onClick={() => setLifecycleFilter(filter)}>
              {label}
            </Button>
          ))}
        </div>
        <p className="text-sm text-fg-muted">Inactive assessments are kept for history and never count as recognized results.</p>
      </FilterBar>

      <Card>
        <CardHeader>
          <CardTitle>MPA MEAT Assessments (2011 Tool)</CardTitle>
          <CardDescription>
            {isLoading
              ? "Loading the backend MEAT catalog and assessments…"
              : loadError
                ? "Assessment data could not be loaded from the backend."
                : assessmentCount === 0
                  ? lifecycleFilter === "inactive"
                    ? "No inactive MEAT assessments."
                    : lifecycleFilter === "active" ? "No active MEAT assessments are available yet." : "No backend MEAT assessments are available yet."
                  : `${lifecycleCountLabel(assessmentCount, lifecycleFilter)}.`}
          </CardDescription>
        </CardHeader>
        {isLoading && (
          <CardContent className="space-y-2" role="status" aria-label="Loading MEAT assessments">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </CardContent>
        )}
        {!isLoading && !loadError && meatAssessments.length > 0 && (
          <CardContent className={reveal}>
            <div className="overflow-x-auto">
              <PagedRegion pageKey={view.pageKey} direction={view.direction} className="w-max min-w-full">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="px-3 py-3">MPA</th>
                    <th className="px-3 py-3">Evaluation Date</th>
                    <th className="px-3 py-3">Evaluator</th>
                    <th className="px-3 py-3">Progress</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-3 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {meatAssessments.map((assessment) => {
                    const progress = countAnsweredMeatItems(assessment, meatCatalog);
                    const active = isMeatAssessmentActive(assessment);
                    return (
                      <tr key={assessment.id} className="border-b align-top" data-lifecycle={assessment.lifecycleStatus}>
                        <td className="px-3 py-3 font-medium">{assessment.mpaName}</td>
                        <td className="whitespace-nowrap px-3 py-3">{assessment.assessmentDate}</td>
                        <td className="px-3 py-3">{assessment.evaluatorName || assessment.submittedByName}</td>
                        <td className="px-3 py-3">{progress.answered} / {progress.total} items</td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap gap-1">
                            {statusBadge(assessment.status)}
                            {!active && <StatusBadge status="inactive" />}
                          </div>
                          {assessment.adminFeedback && <p className="mt-1 max-w-[220px] text-xs text-warning">{assessment.adminFeedback}</p>}
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap gap-1">
                            {isStaff && active && (assessment.status === "Draft" || assessment.status === "Returned") && (
                              <Button size="sm" variant="secondary" onClick={() => { void openMeatAssessment(assessment, false); }}>Continue</Button>
                            )}
                            {isAdmin && active && assessment.status === "Submitted" && (
                              <>
                                <Button size="sm" variant="secondary" onClick={() => { void reviewAssessment(assessment); }}>Review</Button>
                                <Button size="sm" variant="secondary" onClick={() => { setMeatReturningId(assessment.id); setMeatReturnReason(""); }}>Return</Button>
                              </>
                            )}
                            <Button size="sm" variant="ghost" onClick={() => { void openMeatAssessment(assessment, true); }}>
                              <Eye className="mr-1 h-3 w-3" />View
                            </Button>
                            {lifecycleButton(assessment)}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </PagedRegion>
            </div>
            <ListPagination {...pagerProps(list)} />
            {meatReturningId && (
              <div className="mt-4 rounded-lg border border-warning-line bg-warning-bg p-4">
                <p className="text-sm font-semibold text-warning">Return MEAT assessment to Staff</p>
                <Textarea
                  value={meatReturnReason}
                  onChange={(event) => setMeatReturnReason(event.target.value)}
                  placeholder="Add a reason for the return so staff can revise the assessment."
                  rows={3}
                  className="mt-3"
                />
                {actionError && <InlineAlert tone="danger" role="alert" motion="enter" className="mt-3">{actionError}</InlineAlert>}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => { void returnAssessment(); }}>Return Assessment</Button>
                  <Button size="sm" variant="secondary" onClick={() => { setMeatReturningId(null); setMeatReturnReason(""); }}>Cancel</Button>
                </div>
              </div>
            )}
          </CardContent>
        )}
      </Card>

      <Dialog open={meatFormOpen} onOpenChange={(open) => { if (!open) closeMeatForm(); }}>
        {/* The assessment is opened from the top-right action of this page: it drops in from above and lifts away upward (layer motion). */}
        <DialogContent size="lg" motion="layer" className="manual-mpa-modal manual-mpa-dark sm:h-[92dvh] sm:!max-w-[1100px]">
          {meatEditing && (meatEditing.status === "Submitted" || meatEditing.status === "Reviewed" || !isMeatAssessmentActive(meatEditing)) ? (
            <>
              <DialogHeader className="text-left">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <DialogTitle className="text-lg font-semibold leading-snug text-fg">MPA MEAT Assessment</DialogTitle>
                    <DialogDescription className="mt-1 text-sm text-fg-secondary">{hasResultSummary(meatEditing) ? "Calculated result summary and read-only assessment details." : "Read-only assessment details."}</DialogDescription>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={meatEditing.status} />
                    {!isMeatAssessmentActive(meatEditing) && <StatusBadge status="inactive" />}
                    <span className="text-sm text-fg-secondary">Read-only</span>
                  </div>
                </div>
                <LifecycleNotice assessment={meatEditing} />
                {isAdmin && (
                  <div className="flex flex-wrap gap-2">
                    {isMeatAssessmentActive(meatEditing) && meatEditing.status === "Submitted" && (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => { void reviewAssessment(meatEditing); closeMeatForm(); }}>Review</Button>
                        <Button size="sm" variant="secondary" onClick={() => { setMeatReturningId(meatEditing.id); setMeatReturnReason(""); closeMeatForm(); }}>Return</Button>
                      </>
                    )}
                    {isMeatAssessmentActive(meatEditing)
                      ? <Button size="sm" variant="secondary" onClick={() => setLifecycleTarget({ assessment: meatEditing, action: "deactivate" })}>Deactivate Assessment</Button>
                      : <Button size="sm" variant="secondary" onClick={() => setLifecycleTarget({ assessment: meatEditing, action: "reactivate" })}>Reactivate Assessment</Button>}
                  </div>
                )}
              </DialogHeader>
              {/* An inactive Draft/Returned record is shown read-only without a Results tab: its answers may be incomplete, and a
                  calculated summary would look like a result that never existed. */}
              <Tabs value={hasResultSummary(meatEditing) ? meatViewTab : "details"} onValueChange={(value) => setMeatViewTab(value as "results" | "details")} className="flex min-h-0 flex-1 flex-col gap-0">
                {hasResultSummary(meatEditing) && (
                <TabsList className="mx-4 mt-3 grid w-[calc(100%-2rem)] shrink-0 grid-cols-2 border border-line bg-surface-raised text-fg-secondary sm:mx-6 sm:w-[calc(100%-3rem)]">
                  <TabsTrigger value="results" className="min-h-9 pointer-coarse:min-h-11">Results Summary</TabsTrigger>
                  <TabsTrigger value="details" className="min-h-9 pointer-coarse:min-h-11">Assessment Details</TabsTrigger>
                </TabsList>
                )}
                {hasResultSummary(meatEditing) && (
                <TabsContent value="results" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                  <MeatAssessmentResults
                    assessment={meatEditing}
                    reviewerName={reviewerName}
                    mpa={selectedMpa}
                    result={evaluateMeatAssessment(meatEditing.answers, meatEditing.assessmentDate, selectedMpa?.dateEstablished, meatCatalog)}
                    catalog={meatCatalog}
                  />
                </TabsContent>
                )}
                <TabsContent value="details" className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
                  <MeatAssessmentForm
                    initial={meatEditing}
                    mpas={activeMpas}
                    catalog={meatCatalog}
                    readOnly
                    embedded
                    userId={user?.id || ""}
                    userName={user?.name || ""}
                    onSave={saveMeatAssessment}
                    onCancel={closeMeatForm}
                  />
                </TabsContent>
              </Tabs>
              {/* read-only results: the X and Escape close it; a footer holding only Close would be a duplicate choice */}
            </>
          ) : (
            <MeatAssessmentForm
              initial={meatEditing}
              mpas={activeMpas}
              catalog={meatCatalog}
              readOnly={meatReadOnly || !isStaff}
              userId={user?.id || ""}
              userName={user?.name || ""}
              onSave={saveMeatAssessment}
              onCancel={closeMeatForm}
            />
          )}
        </DialogContent>
      </Dialog>

      <MeatLifecycleDialog target={lifecycleTarget} onCancel={() => setLifecycleTarget(null)} onConfirm={changeLifecycle} />
    </div>
  );
}
