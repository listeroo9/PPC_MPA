import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { CheckCircle2, Clock, RefreshCw, XCircle, MapPin, Waves, Layers, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { ApiError } from "../api/errors.ts";
import type { ApprovalRequestDetail, ApprovalStatus } from "../api/approvals.ts";
import { displayDate, isProposal, RequestDetail } from "../components/approvals/RequestDetail";
import { EmptyState } from "../components/ds/EmptyState";
import { Field, describedBy } from "../components/ds/Field";
import { FilterBar } from "../components/ds/FilterBar";
import { InlineAlert } from "../components/ds/InlineAlert";
import { PageHeader } from "../components/ds/PageHeader";
import { RowActions } from "../components/ds/RowActions";
import { Section } from "../components/ds/Section";
import { Stat, StatStrip } from "../components/ds/Stat";
import { StatusBadge } from "../components/ds/StatusBadge";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { useApprovals } from "../contexts/ApprovalContext";
import { useAuth } from "../contexts/AuthContext";
import { boundaryStatusLabel, verificationStatusLabel } from "../lib/boundaryStatusLabels.ts";
import {
  canDecideApprovalRequest,
  filterApprovalRequests,
  getPendingApprovalCountByType,
  type ApprovalRequestTypeFilter,
} from "../lib/approvalSelectors.ts";
import {
  actionLabel,
  classifyDecisionError,
  operationLabel,
  requestReasonFor,
  requestTitle,
  type DecisionProblem,
} from "../lib/approvalReview.ts";

type RequestFilter = ApprovalRequestTypeFilter;
type StatusFilter = ApprovalStatus;

/** Target-only lifecycle requests may be decided from the row menu; proposals and boundaries need the detail review first. */
const QUICK_DECISION_ACTIONS = new Set(["archive", "reactivate", "retire"]);
const STALE_REJECTION_REASON = "The official record changed after this proposal was submitted. Please submit a new proposal based on the current record.";

function approvalDescription(request: ApprovalRequestDetail | null): string {
  if (!request) return "The backend transaction will apply the supported domain change.";
  const key = `${request.requestType}:${request.action}`;
  if (key === "mpa:create") return "The backend re-validates the proposal and creates the MPA, its ordinance link, components and unverified baseline ecosystems in one transaction. Proposed geometry is saved as unpublished boundary drafts; publishing needs a separate boundary approval.";
  if (key === "ordinance:create" || key === "ordinance:update") return "The backend re-validates the proposal against the current ordinance record and applies it in one transaction. An outdated proposal is refused, never applied over newer data.";
  if (key === "ordinance:amend" || key === "ordinance:replace" || key === "ordinance:repeal") return "The backend re-validates the proposal and, in one transaction, creates the new ordinance and the legal relationship as proposed. It does not change any recorded legal status and does not verify the written citation, any document, or the relationship. An outdated or ambiguous proposal is refused, never applied.";
  if (isProposal(request)) return "The backend re-validates the proposal against the current record and applies it in one transaction. An outdated proposal is refused, never applied over newer data.";
  return "The backend transaction will apply the supported domain change.";
}

function DecisionProblemAlert({ problem, onRejectOutdated }: { problem: DecisionProblem; onRejectOutdated: () => void }) {
  const issues = problem.kind === "revalidation" || problem.kind === "invalid" ? problem.issues : [];
  return (
    <InlineAlert tone="danger" role="alert" motion="enter">
      <p className="font-semibold">{problem.kind === "stale" ? "This proposal is outdated" : problem.kind === "revalidation" ? "This proposal no longer passes validation" : "Approval was not applied"}</p>
      <p>{problem.message}</p>
      {problem.kind === "stale" && problem.changedFields.length > 0 && (
        <p className="text-sm">Changed since submission: {problem.changedFields.map((field) => field.replace(/_/g, " ")).join(", ")}.</p>
      )}
      {issues.length > 0 && <ul className="mt-1 list-disc pl-5 text-sm">{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
      {(problem.kind === "stale" || problem.kind === "revalidation") && (
        <Button type="button" size="sm" variant="secondary" className="mt-2" onClick={onRejectOutdated}>Reject as outdated</Button>
      )}
    </InlineAlert>
  );
}

interface VisibilityPrompt { requestId: string; mpaId: string; mpaName: string | null; message: string }
interface LegalImpactPrompt { requestId: string; confirmation: string; impacts: string[]; message: string }

export default function AdminApprovals() {
  const { isAdmin } = useAuth();
  const {
    requests,
    pendingCount,
    listLoading,
    listError,
    detail,
    detailLoading,
    detailError,
    decidingRequestId,
    refreshRequests,
    refreshRequest,
    approveRequest,
    rejectRequest,
    clearDetail,
  } = useApprovals();
  const [typeFilter, setTypeFilter] = useState<RequestFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("pending");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [decisionDialog, setDecisionDialog] = useState<"approve" | "reject" | null>(null);
  const [decisionText, setDecisionText] = useState("");
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [decisionProblem, setDecisionProblem] = useState<DecisionProblem | null>(null);
  const [visibilityPrompt, setVisibilityPrompt] = useState<VisibilityPrompt | null>(null);
  const [visibilityConfirmed, setVisibilityConfirmed] = useState(false);
  // UX-11B: the server's assessed legal-standing impact of an ordinance correction, confirmed by this reviewer for this request only.
  const [legalImpactPrompt, setLegalImpactPrompt] = useState<LegalImpactPrompt | null>(null);
  const [legalImpactConfirmed, setLegalImpactConfirmed] = useState(false);
  // A row-menu decision opens only the decision dialog: opening the detail dialog in the same tick would leave both modals hidden from
  // assistive technology (each hides the other).
  const [quickDecision, setQuickDecision] = useState(false);

  const pendingBoundaryCount = getPendingApprovalCountByType(requests, "mpa_boundary");
  const pendingMpaCount = getPendingApprovalCountByType(requests, "mpa");
  const pendingComponentCount = getPendingApprovalCountByType(requests, "mpa_component");
  const pendingOrdinanceCount = getPendingApprovalCountByType(requests, "ordinance");
  const reveal = useLoadReveal(listLoading);
  const visibleRequests = useMemo(() => {
    return filterApprovalRequests(requests, statusFilter, typeFilter, search);
  }, [requests, search, statusFilter, typeFilter]);
  const selectedSummary = requests.find((request) => request.id === selectedId);
  const selectedRequest = detail?.id === selectedId ? detail : null;
  const decisionBusy = Boolean(decidingRequestId);
  const filtersActive = typeFilter !== "all" || statusFilter !== "pending" || search.trim() !== "";
  const activePrompt = visibilityPrompt && visibilityPrompt.requestId === selectedId ? visibilityPrompt : null;
  const activeLegalImpact = legalImpactPrompt && legalImpactPrompt.requestId === selectedId ? legalImpactPrompt : null;

  useEffect(() => {
    // A confirmation is tied to one request and one server response; never carry it to another request.
    setVisibilityPrompt(null);
    setVisibilityConfirmed(false);
    setDecisionProblem(null);
    if (!selectedId) return;
    const controller = new AbortController();
    clearDetail();
    void refreshRequest(selectedId, controller.signal).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 404) {
        setSelectedId(null);
        toast.error("This approval request no longer exists; the backend queue was refreshed.");
        void refreshRequests();
      }
    });
    return () => controller.abort();
  }, [clearDetail, refreshRequest, refreshRequests, selectedId]);

  useEffect(() => {
    if (!selectedId) return;
    const updated = requests.find((request) => request.id === selectedId);
    if (updated && updated.status !== "pending" && statusFilter === "pending") {
      setSelectedId(null);
      setDecisionDialog(null);
      setDecisionText("");
      clearDetail();
    }
  }, [clearDetail, requests, selectedId, statusFilter]);

  const openDecision = (decision: "approve" | "reject") => {
    setDecisionText("");
    setDecisionError(null);
    setDecisionProblem(null);
    setDecisionDialog(decision);
  };

  const closeRequest = () => {
    setQuickDecision(false);
    setSelectedId(null);
    setDecisionDialog(null);
    setDecisionText("");
    clearDetail();
  };

  const cancelDecision = () => {
    if (quickDecision) closeRequest();
    else setDecisionDialog(null);
  };

  const rejectAsOutdated = () => {
    setDecisionProblem(null);
    setDecisionError(null);
    setVisibilityPrompt(null);
    setVisibilityConfirmed(false);
    setDecisionText(STALE_REJECTION_REASON);
    setDecisionDialog("reject");
  };

  const handleDecisionError = (error: unknown) => {
    const problem = classifyDecisionError(error);
    if (problem.kind === "visibility" && selectedId) {
      // The server found that approval would remove this MPA from the public map. Ask for an explicit confirmation of that MPA.
      setVisibilityPrompt({ requestId: selectedId, mpaId: problem.mpaId, mpaName: problem.mpaName, message: problem.message });
      setVisibilityConfirmed(false);
      setDecisionProblem(null);
      setDecisionError(null);
      return;
    }
    if (problem.kind === "legalImpact" && selectedId) {
      // The server reassessed the correction against the current record: confirm exactly this impact (a new one replaces any older one).
      setLegalImpactPrompt({ requestId: selectedId, confirmation: problem.confirmation, impacts: problem.impacts, message: problem.message });
      setLegalImpactConfirmed(false);
      setDecisionProblem(null);
      setDecisionError(null);
      return;
    }
    if (problem.kind === "acknowledgementUnexpected") {
      setVisibilityPrompt(null);
      setVisibilityConfirmed(false);
    }
    if (problem.kind === "finalized" || problem.kind === "notFound") {
      toast.error(problem.message);
      closeRequest();
      return;
    }
    if (problem.kind === "forbidden" || problem.kind === "other") {
      setDecisionError(problem.message);
      toast.error(problem.message);
      return;
    }
    setDecisionProblem(problem);
    if (selectedId) void refreshRequest(selectedId).catch(() => undefined);
  };

  const confirmDecision = async () => {
    if (!selectedId || !decisionDialog || decisionBusy) return;
    if (decisionDialog === "reject" && !decisionText.trim()) {
      setDecisionError("A rejection reason is required.");
      return;
    }
    if (decisionDialog === "approve" && activeLegalImpact && !legalImpactConfirmed) {
      setDecisionError("Confirm the change in legal standing described above, or cancel.");
      return;
    }
    if (decisionDialog === "approve" && activePrompt && !visibilityConfirmed) {
      setDecisionError(`Confirm that ${activePrompt.mpaName || "this MPA"} will be removed from the public map, or cancel.`);
      return;
    }
    setDecisionError(null);
    setDecisionProblem(null);
    try {
      if (decisionDialog === "approve") {
        const boundary = selectedRequest?.requestType === "mpa_boundary";
        await approveRequest(selectedId, {
          ...(decisionText.trim() ? { decision_note: decisionText.trim() } : {}),
          ...(boundary && decisionText.trim() ? { verification_note: decisionText.trim() } : {}),
          ...(boundary ? { source_checked: true } : {}),
          // Only after the Admin confirmed the exact MPA named by the server for this request.
          ...(activePrompt && visibilityConfirmed ? { public_visibility_acknowledgement: { mpa_id: activePrompt.mpaId } } : {}),
          // Only the impact this reviewer confirmed; the server refuses it if the current impact differs.
          ...(activeLegalImpact && legalImpactConfirmed ? { legal_impact_confirmation: activeLegalImpact.confirmation } : {}),
        });
        toast.success("Approval recorded by the backend.");
      } else {
        await rejectRequest(selectedId, decisionText);
        toast.success("Rejection recorded by the backend.");
      }
      setVisibilityPrompt(null);
      setVisibilityConfirmed(false);
      setLegalImpactPrompt(null);
      setLegalImpactConfirmed(false);
      closeRequest();
    } catch (error) {
      handleDecisionError(error);
    }
  };

  const figure = (value: number) => (listError ? "Unavailable" : listLoading ? "…" : value);
  const approveLabel = selectedRequest?.requestType === "mpa_boundary" ? "Approve Boundary" : "Approve";

  return (
    <div className="space-y-6">
      <PageHeader
        size="page"
        title="Admin Approvals"
        description="Requests and decisions are authoritative in the backend approval workflow."
        actions={(
          <Button type="button" variant="secondary" onClick={() => void refreshRequests()} disabled={listLoading}>
            <RefreshCw className={listLoading ? "animate-spin motion-reduce:animate-none" : ""} aria-hidden="true" />Refresh
          </Button>
        )}
        summary={(
          <StatStrip label="Pending requests by type" className="xl:grid-cols-5" embedded>
            <Stat label="Total pending" icon={Clock} value={figure(pendingCount)} tone="warning" />
            <Stat label="Boundary updates" icon={MapPin} value={figure(pendingBoundaryCount)} />
            <Stat label="MPA records" icon={Waves} value={figure(pendingMpaCount)} />
            <Stat label="Components" icon={Layers} value={figure(pendingComponentCount)} />
            <Stat label="Ordinances" icon={ScrollText} value={figure(pendingOrdinanceCount)} />
          </StatStrip>
        )}
      />

      {listError && (
        <InlineAlert tone="danger" role="alert" motion="enter">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>Backend approvals could not be loaded: {listError}</p>
            <Button size="sm" variant="secondary" onClick={() => void refreshRequests()}>Retry</Button>
          </div>
        </InlineAlert>
      )}

      <FilterBar
        search={{ label: "Search approval requests", placeholder: "Search request, MPA, component, ordinance, or requester", value: search, onChange: setSearch }}
        resetVisible={filtersActive}
        onReset={() => { setSearch(""); setTypeFilter("all"); setStatusFilter("pending"); }}
      >
        <Select value={typeFilter} onValueChange={(value) => setTypeFilter(value as RequestFilter)}>
          <SelectTrigger aria-label="Filter by request type" className="w-full sm:w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All request types</SelectItem>
            <SelectItem value="mpa_boundary">Boundary updates</SelectItem>
            <SelectItem value="mpa">MPA records</SelectItem>
            <SelectItem value="mpa_component">Spatial components</SelectItem>
            <SelectItem value="ordinance">Ordinances</SelectItem>
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as StatusFilter)}>
          <SelectTrigger aria-label="Filter by request status" className="w-full sm:w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="approved">Approved</SelectItem>
            <SelectItem value="rejected">Rejected</SelectItem>
          </SelectContent>
        </Select>
      </FilterBar>

      <Section
        variant="framed"
        title="Requests"
        description={`${visibleRequests.length} backend request${visibleRequests.length === 1 ? "" : "s"} in this view. Pending items retain backend ordering.`}
      >
        {listLoading && (
          <div role="status" aria-label="Loading backend approval requests" className="space-y-4 py-3">
            {[0, 1, 2].map((row) => <div key={row} className="space-y-2"><Skeleton className="h-5 w-1/2" /><Skeleton className="h-4 w-1/3" /></div>)}
          </div>
        )}
        {!listLoading && !listError && visibleRequests.length === 0 && (
          <EmptyState
            icon={Clock}
            title={statusFilter === "pending" && typeFilter === "all" && !search.trim() ? "No pending requests." : "No requests match the selected filters."}
            description={statusFilter === "pending" && typeFilter === "all" && !search.trim() ? "Requests submitted by Staff for Admin decision appear here." : undefined}
          />
        )}
        <ul className={`divide-y divide-line ${reveal}`}>
          {visibleRequests.map((request) => {
            const canDecide = canDecideApprovalRequest(request, isAdmin);
            const isUnsupported = request.status === "pending" && !canDecideApprovalRequest(request, true);
            const quickAllowed = canDecide && QUICK_DECISION_ACTIONS.has(request.action);
            return (
              <li key={request.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="break-words font-medium text-fg">{requestTitle(request)}</h3>
                    <StatusBadge status={request.status} />
                    <Badge variant="neutral">{operationLabel(request.requestType, request.action)}</Badge>
                    {isUnsupported && <Badge variant="danger">Unsupported action</Badge>}
                  </div>
                  <p className="text-sm text-fg-secondary">By {request.requesterName} · {displayDate(request.submittedAt)}</p>
                  {request.reason && <p className="max-w-3xl truncate text-sm text-fg-muted">{request.reason}</p>}
                  {canDecide && request.requestType === "mpa_boundary" && <p className="text-sm text-fg-muted">Review the submitted map before deciding</p>}
                  {canDecide && isProposal(request) && <p className="text-sm text-fg-muted">Review the proposed changes before deciding</p>}
                  {request.status === "pending" && isUnsupported && <p className="text-sm text-warning">Not supported</p>}
                </div>
                <RowActions
                  subject={requestTitle(request)}
                  primary={<Button type="button" size="sm" variant="secondary" onClick={() => { setQuickDecision(false); setSelectedId(request.id); }}>Review details</Button>}
                  items={quickAllowed ? [
                    { label: "Approve", icon: CheckCircle2, onSelect: () => { setQuickDecision(true); setSelectedId(request.id); openDecision("approve"); } },
                    { label: "Reject", icon: XCircle, onSelect: () => { setQuickDecision(true); setSelectedId(request.id); openDecision("reject"); } },
                  ] : []}
                />
              </li>
            );
          })}
        </ul>
      </Section>

      <Dialog open={selectedId !== null && !quickDecision} onOpenChange={(open) => {
        if (!open) { setSelectedId(null); clearDetail(); }
      }}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>Backend approval request</DialogTitle>
            <DialogDescription>Request snapshots and proposed changes are loaded from the backend.</DialogDescription>
          </DialogHeader>
          {/* The review content can be long and has no focusable controls, so the scrolling body itself is a labelled keyboard stop. */}
          <DialogBody tabIndex={0} role="region" aria-label="Request details">
            {detailLoading && (
              <div role="status" aria-label="Loading request details" className="space-y-3">
                <Skeleton className="h-5 w-1/2" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-24 w-full" />
              </div>
            )}
            {detailError && <InlineAlert tone="danger" role="alert" motion="enter"><p>Request details unavailable: {detailError}</p></InlineAlert>}
            {selectedRequest && <RequestDetail request={selectedRequest} />}
          </DialogBody>
          {selectedSummary && canDecideApprovalRequest(selectedSummary, isAdmin) && selectedRequest && (
            <DialogFooter className="gap-2">
              {/* Reject only OPENS the decision dialog (a required reason, Cancel, and a red confirm), so it is an attention-level secondary action; the red button is the confirmation. */}
              <Button type="button" variant="secondary" onClick={() => openDecision("reject")} disabled={decisionBusy || Boolean(decisionDialog)}><XCircle aria-hidden="true" />Reject</Button>
              <Button type="button" onClick={() => openDecision("approve")} disabled={decisionBusy || Boolean(decisionDialog)}>
                {approveLabel}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={decisionDialog !== null} onOpenChange={(open) => { if (!open && !decisionBusy) cancelDecision(); }}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{decisionDialog === "approve"
              ? selectedRequest?.requestType === "mpa_boundary" ? "Approve Boundary" : "Approve request"
              : "Reject request"}</DialogTitle>
            <DialogDescription>{decisionDialog === "approve" ? approvalDescription(selectedRequest) : "A rejection reason is required and will be stored by the backend. The official record is not changed."}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {decisionDialog === "approve" && activePrompt && (
              <InlineAlert tone="warning" role="alert" motion="enter">
                <p className="font-semibold">Public map impact: {activePrompt.mpaName || "this MPA"}</p>
                <p>{activePrompt.message}</p>
                <div className="mt-2 flex items-start gap-2">
                  <Checkbox
                    id="approval-visibility-confirm"
                    checked={visibilityConfirmed}
                    onCheckedChange={(checked) => { setVisibilityConfirmed(checked === true); if (decisionError) setDecisionError(null); }}
                    className="mt-0.5"
                  />
                  <label htmlFor="approval-visibility-confirm" className="text-sm text-fg">
                    I understand that approving removes {activePrompt.mpaName || "this MPA"} from the public map, as described above.
                  </label>
                </div>
              </InlineAlert>
            )}
            {decisionDialog === "approve" && activeLegalImpact && (
              <InlineAlert tone="warning" role="alert" motion="enter" data-testid="legal-impact-confirmation">
                <p className="font-semibold">Change in legal standing</p>
                <p>{activeLegalImpact.message}</p>
                {activeLegalImpact.impacts.length > 0 && (
                  <ul className="mt-1 list-disc pl-5 text-sm" aria-label="Legal-standing changes">
                    {activeLegalImpact.impacts.map((impact) => <li key={impact}>{impact}</li>)}
                  </ul>
                )}
                <div className="mt-2 flex items-start gap-2">
                  <Checkbox
                    id="approval-legal-impact-confirm"
                    checked={legalImpactConfirmed}
                    onCheckedChange={(checked) => { setLegalImpactConfirmed(checked === true); if (decisionError) setDecisionError(null); }}
                    className="mt-0.5"
                  />
                  <label htmlFor="approval-legal-impact-confirm" className="text-sm text-fg">
                    I have reviewed this change in legal standing and confirm the correction.
                  </label>
                </div>
              </InlineAlert>
            )}
            <Field
              id="approval-decision-note"
              label={decisionDialog === "reject" ? "Rejection reason" : selectedRequest?.requestType === "mpa_boundary" ? "Verification note (optional)" : "Decision note (optional)"}
              hint={selectedRequest?.requestType === "mpa_boundary" && decisionDialog === "approve" ? "The boundary source will be marked checked by this approval action." : undefined}
            >
              <Textarea
                id="approval-decision-note"
                value={decisionText}
                onChange={(event) => { setDecisionText(event.target.value); if (decisionError) setDecisionError(null); }}
                rows={4}
                maxLength={4000}
                aria-invalid={decisionError && decisionDialog === "reject" && !decisionText.trim() ? true : undefined}
                aria-describedby={describedBy("approval-decision-note", { hint: selectedRequest?.requestType === "mpa_boundary" && decisionDialog === "approve" })}
              />
            </Field>
            {decisionProblem && <DecisionProblemAlert problem={decisionProblem} onRejectOutdated={rejectAsOutdated} />}
            {decisionError && <InlineAlert tone="danger" role="alert" motion="enter"><p>{decisionError}</p></InlineAlert>}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={cancelDecision} disabled={decisionBusy}>Cancel</Button>
            <Button
              type="button"
              variant={decisionDialog === "reject" ? "destructive" : "default"}
              loading={decisionBusy}
              onClick={() => void confirmDecision()}
              disabled={decisionBusy
                || (decisionDialog === "reject" && !decisionText.trim())
                || (decisionDialog === "approve" && Boolean(activePrompt) && !visibilityConfirmed)
                || (decisionDialog === "approve" && Boolean(activeLegalImpact) && !legalImpactConfirmed)
                || (decisionDialog === "approve" && (decisionProblem?.kind === "stale" || decisionProblem?.kind === "revalidation"))}
            >
              {decisionBusy
                ? "Saving…"
                : decisionDialog === "approve"
                  ? selectedRequest?.requestType === "mpa_boundary"
                    ? "Confirm boundary approval"
                    : activePrompt ? "Confirm approval and public map change" : activeLegalImpact ? "Confirm approval and legal-standing change" : "Confirm approval"
                  : "Confirm rejection"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
