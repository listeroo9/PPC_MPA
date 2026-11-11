import { PageHeader } from "../components/ds/PageHeader";
import { InlineAlert } from "../components/ds/InlineAlert";
import { Skeleton } from "../components/ui/skeleton";
import { useCallback, useEffect, useState } from "react";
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
  getMeatAssessment,
  listMeatAssessments,
  listMeatItems,
  returnMeatAssessment,
  reviewMeatAssessment,
  saveMeatResponses,
  submitMeatAssessment,
  updateMeatDraft,
  type MeatAssessmentWriteInput,
} from "../api/meat";
import { MeatAssessmentForm } from "../components/MeatAssessmentForm";
import { MeatAssessmentResults } from "../components/MeatAssessmentResults";
import { ListPagination } from "../components/ListPagination";
import {
  countAnsweredMeatItems,
  evaluateMeatAssessment,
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

export function ManagementEffectiveness() {
  const { user, isStaff, isAdmin } = useAuth();
  const { activeMpas } = useMpa();
  const [searchParams, setSearchParams] = useSearchParams();
  const [meatAssessments, setMeatAssessments] = useState<MeatAssessment[]>([]);
  const [assessmentCount, setAssessmentCount] = useState(0);
  const [assessmentPage, setAssessmentPage] = useState(1);
  const [assessmentHasPrevious, setAssessmentHasPrevious] = useState(false);
  const [assessmentHasNext, setAssessmentHasNext] = useState(false);
  const [meatCatalog, setMeatCatalog] = useState<MeatItemDefinition[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [meatFormOpen, setMeatFormOpen] = useState(false);
  const [meatEditing, setMeatEditing] = useState<MeatAssessment | null>(null);
  const [meatReadOnly, setMeatReadOnly] = useState(false);
  const [meatViewTab, setMeatViewTab] = useState<"results" | "details">("results");
  const [meatReturningId, setMeatReturningId] = useState<string | null>(null);
  const [meatReturnReason, setMeatReturnReason] = useState("");
  const assessmentPageSize = 25;

  const refreshMeatAssessments = useCallback(async () => {
    const response = await listMeatAssessments(meatCatalog, {
      page: assessmentPage,
      pageSize: assessmentPageSize,
    });
    setMeatAssessments(response.results);
    setAssessmentCount(response.count);
    setAssessmentHasPrevious(response.previous !== null);
    setAssessmentHasNext(response.next !== null);
    setLoadError(null);
    return response.results;
  }, [assessmentPage, meatCatalog]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const loadCatalog = async () => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const catalog = await listMeatItems(controller.signal);
        if (active) {
          setMeatCatalog(catalog);
        }
      } catch (error) {
        if (active && !controller.signal.aborted) {
          setMeatCatalog([]);
          setMeatAssessments([]);
          setLoadError(getApiErrorMessage(error));
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void loadCatalog();
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (meatCatalog.length === 0) return;
    const controller = new AbortController();
    setIsLoading(true);
    setLoadError(null);
    listMeatAssessments(meatCatalog, {
      page: assessmentPage,
      pageSize: assessmentPageSize,
      signal: controller.signal,
    }).then((response) => {
      if (controller.signal.aborted) return;
      setMeatAssessments(response.results);
      setAssessmentCount(response.count);
      setAssessmentHasPrevious(response.previous !== null);
      setAssessmentHasNext(response.next !== null);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setMeatAssessments([]);
        setAssessmentCount(0);
        setLoadError(getApiErrorMessage(error));
      }
    }).finally(() => {
      if (!controller.signal.aborted) setIsLoading(false);
    });
    return () => controller.abort();
  }, [assessmentPage, meatCatalog]);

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
    if (!isAdmin || assessment.status !== "Submitted") return;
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
      {actionError && !meatReturningId && <InlineAlert tone="danger" role="alert">{actionError}</InlineAlert>}
      {!loadError && !isLoading && activeMpas.length === 0 && <p className="rounded-md border border-warning-line bg-warning-bg p-3 text-sm text-warning">No active backend MPA records are available for a new assessment.</p>}

      <Card>
        <CardHeader>
          <CardTitle>MPA MEAT Assessments (2011 Tool)</CardTitle>
          <CardDescription>
            {isLoading
              ? "Loading the backend MEAT catalog and assessments…"
              : loadError
                ? "Assessment data could not be loaded from the backend."
                : assessmentCount === 0
                  ? "No backend MEAT assessments are available yet."
                  : `${assessmentCount} backend MEAT assessment(s).`}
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
          <CardContent>
            <div className="overflow-x-auto">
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
                    return (
                      <tr key={assessment.id} className="border-b align-top">
                        <td className="px-3 py-3 font-medium">{assessment.mpaName}</td>
                        <td className="whitespace-nowrap px-3 py-3">{assessment.assessmentDate}</td>
                        <td className="px-3 py-3">{assessment.evaluatorName || assessment.submittedByName}</td>
                        <td className="px-3 py-3">{progress.answered} / {progress.total} items</td>
                        <td className="px-3 py-3">
                          {statusBadge(assessment.status)}
                          {assessment.adminFeedback && <p className="mt-1 max-w-[220px] text-xs text-warning">{assessment.adminFeedback}</p>}
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap gap-1">
                            {isStaff && (assessment.status === "Draft" || assessment.status === "Returned") && (
                              <Button size="sm" variant="outline" onClick={() => { void openMeatAssessment(assessment, false); }}>Continue</Button>
                            )}
                            {isAdmin && assessment.status === "Submitted" && (
                              <>
                                <Button size="sm" variant="outline" onClick={() => { void reviewAssessment(assessment); }}>Review</Button>
                                <Button size="sm" variant="secondary" onClick={() => { setMeatReturningId(assessment.id); setMeatReturnReason(""); }}>Return</Button>
                              </>
                            )}
                            <Button size="sm" variant="ghost" onClick={() => { void openMeatAssessment(assessment, true); }}>
                              <Eye className="mr-1 h-3 w-3" />View
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <ListPagination
              count={assessmentCount}
              page={assessmentPage}
              pageSize={assessmentPageSize}
              hasPrevious={assessmentHasPrevious}
              hasNext={assessmentHasNext}
              onPageChange={setAssessmentPage}
            />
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
                {actionError && <InlineAlert tone="danger" role="alert" className="mt-3">{actionError}</InlineAlert>}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => { void returnAssessment(); }}>Return Assessment</Button>
                  <Button size="sm" variant="outline" onClick={() => { setMeatReturningId(null); setMeatReturnReason(""); }}>Cancel</Button>
                </div>
              </div>
            )}
          </CardContent>
        )}
      </Card>

      <Dialog open={meatFormOpen} onOpenChange={(open) => { if (!open) closeMeatForm(); }}>
        <DialogContent size="lg" className="manual-mpa-modal manual-mpa-dark sm:h-[92dvh] sm:!max-w-[1100px]">
          {meatEditing && (meatEditing.status === "Submitted" || meatEditing.status === "Reviewed") ? (
            <>
              <DialogHeader className="text-left">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <DialogTitle className="text-lg font-semibold leading-snug text-fg">MPA MEAT Assessment</DialogTitle>
                    <DialogDescription className="mt-1 text-sm text-fg-secondary">Calculated result summary and read-only assessment details.</DialogDescription>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={meatEditing.status} />
                    <span className="text-sm text-fg-secondary">Read-only</span>
                  </div>
                </div>
                {isAdmin && meatEditing.status === "Submitted" && (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => { void reviewAssessment(meatEditing); closeMeatForm(); }}>Review</Button>
                    <Button size="sm" variant="secondary" onClick={() => { setMeatReturningId(meatEditing.id); setMeatReturnReason(""); closeMeatForm(); }}>Return</Button>
                  </div>
                )}
              </DialogHeader>
              <Tabs value={meatViewTab} onValueChange={(value) => setMeatViewTab(value as "results" | "details")} className="flex min-h-0 flex-1 flex-col gap-0">
                <TabsList className="mx-4 mt-3 grid w-[calc(100%-2rem)] shrink-0 grid-cols-2 border border-line bg-surface-raised text-fg-secondary sm:mx-6 sm:w-[calc(100%-3rem)]">
                  <TabsTrigger value="results" className="min-h-9 pointer-coarse:min-h-11">Results Summary</TabsTrigger>
                  <TabsTrigger value="details" className="min-h-9 pointer-coarse:min-h-11">Assessment Details</TabsTrigger>
                </TabsList>
                <TabsContent value="results" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                  <MeatAssessmentResults
                    assessment={meatEditing}
                    reviewerName={reviewerName}
                    mpa={selectedMpa}
                    result={evaluateMeatAssessment(meatEditing.answers, meatEditing.assessmentDate, selectedMpa?.dateEstablished, meatCatalog)}
                    catalog={meatCatalog}
                  />
                </TabsContent>
                <TabsContent value="details" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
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
              <DialogFooter>
                <Button variant="outline" onClick={closeMeatForm}>Close</Button>
              </DialogFooter>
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
    </div>
  );
}
