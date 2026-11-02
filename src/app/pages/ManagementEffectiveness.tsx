import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { Eye, Plus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog";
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
    Draft: "bg-slate-100 text-slate-700",
    Submitted: "bg-blue-100 text-blue-800",
    Reviewed: "bg-green-100 text-green-800",
    Returned: "bg-amber-100 text-amber-800",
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
      toast.error(`Unable to load the MEAT assessment: ${getApiErrorMessage(error)}`);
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
        toast.error(`Unable to load the MEAT assessment: ${getApiErrorMessage(error)}`);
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
      toast.success("MEAT assessment marked as Reviewed.");
    } catch (error) {
      toast.error(`Unable to review the MEAT assessment: ${getApiErrorMessage(error)}`);
    }
  };

  const returnAssessment = async () => {
    if (!isAdmin || !meatReturningId || !meatReturnReason.trim()) {
      toast.error("A return reason is required for the MEAT assessment.");
      return;
    }
    try {
      await returnMeatAssessment(meatReturningId, meatReturnReason.trim(), meatCatalog);
      await refreshMeatAssessments();
      setMeatReturningId(null);
      setMeatReturnReason("");
      toast.success("MEAT assessment returned to Staff.");
    } catch (error) {
      toast.error(`Unable to return the MEAT assessment: ${getApiErrorMessage(error)}`);
    }
  };

  const reviewerName = meatEditing?.reviewedByName;
  const selectedMpa = activeMpas.find((mpa) => mpa.id === meatEditing?.mpaId);
  const canCreateAssessment = isStaff && !isLoading && !loadError && meatCatalog.length > 0 && activeMpas.length > 0;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-slate-950">Management Effectiveness Tracking</h1>
          <p className="mt-1 text-slate-600">Backend-authoritative MPA MEAT assessments (2011 tool).</p>
        </div>
        {isStaff && (
          <Button
            disabled={!canCreateAssessment}
            onClick={() => {
              setMeatEditing(null);
              setMeatReadOnly(false);
              setMeatViewTab("details");
              setMeatFormOpen(true);
            }}
            className="bg-gradient-to-r from-blue-600 to-teal-600"
          >
            <Plus className="mr-2 h-4 w-4" />New Assessment
          </Button>
        )}
      </header>

      {loadError && <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" role="alert">Backend MEAT data is unavailable: {loadError}</p>}
      {!loadError && !isLoading && activeMpas.length === 0 && <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">No active backend MPA records are available for a new assessment.</p>}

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
                          {assessment.adminFeedback && <p className="mt-1 max-w-[220px] text-xs text-amber-800">{assessment.adminFeedback}</p>}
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
              <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4">
                <p className="text-sm font-semibold text-amber-900">Return MEAT assessment to Staff</p>
                <Textarea
                  value={meatReturnReason}
                  onChange={(event) => setMeatReturnReason(event.target.value)}
                  placeholder="Add a reason for the return so staff can revise the assessment."
                  rows={3}
                  className="mt-3"
                />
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
        <DialogContent className="manual-mpa-modal manual-mpa-dark flex h-[96vh] max-h-[96vh] w-[calc(100%-1rem)] !max-w-[96vw] flex-col gap-0 overflow-hidden p-0 sm:w-[96vw]">
          {meatEditing && (meatEditing.status === "Submitted" || meatEditing.status === "Reviewed") ? (
            <>
              <DialogHeader className="shrink-0 border-b border-slate-700 bg-slate-900 px-5 py-4 pr-14 text-left sm:px-7">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <DialogTitle className="text-xl font-semibold text-slate-100">MPA MEAT Assessment</DialogTitle>
                    <DialogDescription className="mt-1 text-sm text-slate-300">Calculated result summary and read-only assessment details.</DialogDescription>
                  </div>
                  {isAdmin && meatEditing.status === "Submitted" && (
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => { void reviewAssessment(meatEditing); closeMeatForm(); }}>Review</Button>
                      <Button size="sm" variant="secondary" onClick={() => { setMeatReturningId(meatEditing.id); setMeatReturnReason(""); closeMeatForm(); }}>Return</Button>
                    </div>
                  )}
                </div>
              </DialogHeader>
              <Tabs value={meatViewTab} onValueChange={(value) => setMeatViewTab(value as "results" | "details")} className="flex min-h-0 flex-1 flex-col space-y-3">
                <TabsList className="mx-4 mt-3 grid w-[calc(100%-2rem)] grid-cols-2 border border-slate-700 bg-slate-900 text-slate-300 sm:mx-6 sm:w-[calc(100%-3rem)]">
                  <TabsTrigger value="results">Results Summary</TabsTrigger>
                  <TabsTrigger value="details">Assessment Details</TabsTrigger>
                </TabsList>
                <TabsContent value="results" className="min-h-0 flex-1 overflow-hidden">
                  <MeatAssessmentResults
                    assessment={meatEditing}
                    reviewerName={reviewerName}
                    mpa={selectedMpa}
                    result={evaluateMeatAssessment(meatEditing.answers, meatEditing.assessmentDate, selectedMpa?.dateEstablished, meatCatalog)}
                    catalog={meatCatalog}
                  />
                </TabsContent>
                <TabsContent value="details" className="min-h-0 flex-1 overflow-hidden">
                  <MeatAssessmentForm
                    initial={meatEditing}
                    mpas={activeMpas}
                    catalog={meatCatalog}
                    readOnly
                    userId={user?.id || ""}
                    userName={user?.name || ""}
                    onSave={saveMeatAssessment}
                    onCancel={closeMeatForm}
                  />
                </TabsContent>
              </Tabs>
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
