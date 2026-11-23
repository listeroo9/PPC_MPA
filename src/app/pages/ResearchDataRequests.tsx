import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { Inbox } from "lucide-react";
import { useNavigate, useParams } from "react-router";
import { ApiError, getApiErrorMessage } from "../api/errors";
import { RESEARCH_SCOPES, RESEARCH_SCOPE_DETAILS, type ResearchScope } from "../api/researchClients";
import {
  CLAIM_LIFETIME_DEFAULT,
  CLAIM_LIFETIME_OPTIONS,
  TOKEN_LIFETIME_DEFAULT,
  TOKEN_LIFETIME_OPTIONS,
  approveResearchAccessRequest,
  getResearchAccessRequest,
  listResearchAccessRequests,
  reissueResearchClaim,
  rejectResearchAccessRequest,
  type ResearchAccessRequestRecord,
  type ResearchClaimState,
  type ResearchRequestDecisionResult,
  type ResearchRequestStatus,
} from "../api/researchRequests";
import { ListPagination } from "../components/ListPagination";
import { RequestDecisionPanel, RequestItemsView, datasetName } from "../components/research/RequestDecisionPanel";
import {
  decisionsToPayload,
  initialDecision,
  needsResearcherConfirmation,
  summarizeDecision,
  validateDecisions,
  type DecisionDraft,
  type DraftProblem,
} from "../lib/researchRequestItems";
import { PagedRegion } from "../components/ds/PagedRegion";
import { pagerProps, usePagedList, usePagedView } from "../lib/usePagedList";
import { DataTable, TBody, TableMessageRow, TableSkeletonRows, Td, Th, THead, Tr } from "../components/ds/DataTable";
import { EmptyState } from "../components/ds/EmptyState";
import { Field } from "../components/ds/Field";
import { FilterBar } from "../components/ds/FilterBar";
import { InlineAlert } from "../components/ds/InlineAlert";
import { PageHeader } from "../components/ds/PageHeader";
import { StatusBadge } from "../components/ds/StatusBadge";
import { Button } from "../components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { NativeSelect } from "../components/ui/native-select";

const PAGE_SIZE = 25;
const LIST_PATH = "/dashboard/research-data-requests";

const STATUS_LABELS: Record<ResearchRequestStatus, string> = { pending: "Pending", approved: "Approved", rejected: "Rejected" };
const CLAIM_LABELS: Record<ResearchClaimState, string> = {
  none: "No claim",
  active: "Unclaimed (link active)",
  expired: "Claim expired",
  invalidated: "Claim invalidated",
  claimed: "Claimed",
};
/** Claim state -> shared status key (the visible label is always the existing text above). */
const CLAIM_STATUS_KEY: Record<ResearchClaimState, string> = {
  none: "draft",
  active: "pending",
  expired: "expired",
  invalidated: "invalidated",
  claimed: "claimed",
};

function formatDateTime(value: string | null, empty = "—"): string {
  if (!value) return empty;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function days(value: number | null): string {
  return value === null ? "—" : `${value} day${value === 1 ? "" : "s"}`;
}

function dayOption(value: number, defaultValue: number): string {
  return `${value} day${value === 1 ? "" : "s"}${value === defaultValue ? " (default)" : ""}`;
}

function RequestStatus({ status }: { status: ResearchRequestStatus }) {
  return <StatusBadge status={status} label={STATUS_LABELS[status]} data-request-status={status} />;
}

function ClaimBadge({ state }: { state: ResearchClaimState }) {
  return <StatusBadge status={CLAIM_STATUS_KEY[state]} label={CLAIM_LABELS[state]} data-claim-state={state} />;
}

function ScopeChips({ scopes }: { scopes: ResearchScope[] }) {
  return (
    <div className="flex flex-wrap gap-1">
      {scopes.map((scope) => (
        <span key={scope} title={scope} className="rounded border border-line-strong bg-surface-raised px-1.5 py-0.5 text-xs text-fg-secondary">
          {RESEARCH_SCOPE_DETAILS[scope].label}
        </span>
      ))}
    </div>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="font-medium text-fg-secondary">{label}</dt>
      <dd className="min-w-0 break-words text-fg">{children}</dd>
    </>
  );
}

type Mode = "view" | "approve" | "reject";

export default function ResearchDataRequests() {
  const { requestId } = useParams<{ requestId?: string }>();
  const navigate = useNavigate();

  const [statusFilter, setStatusFilter] = useState<"all" | ResearchRequestStatus>("all");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  // Server pagination stays. Request status is changed by admins, so this list is CONSERVATIVE: nothing is reused from a cache and nothing is
  // prefetched (`ttlMs: 0`); it only keeps the rows on screen while the next page loads, joins an identical in-flight request, and lets the
  // latest request win. Approve / reject / re-issue call `list.reload()`; a filter or search change is a new query.
  const list = usePagedList<ResearchAccessRequestRecord>({
    queryKey: JSON.stringify([statusFilter, search]),
    pageSize: PAGE_SIZE,
    ttlMs: 0,
    fetchPage: ({ page, pageSize, signal }) => listResearchAccessRequests({
      page,
      pageSize,
      status: statusFilter === "all" ? undefined : statusFilter,
      search: search || undefined,
      signal,
    }),
  });
  const rows = useMemo(() => list.data?.results ?? [], [list.data]);
  const count = list.count;
  // placeholders only until the FIRST rows arrive (or after a filter change); paging keeps the rows on screen
  const loading = list.data === null && list.error === null;
  const reveal = useLoadReveal(loading);
  const loadError = list.error ? getApiErrorMessage(list.error) : null;
  const view = usePagedView(list);

  const [detail, setDetail] = useState<ResearchAccessRequestRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("view");
  const [notice, setNotice] = useState<{ tone: "success" | "warning"; text: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [grantedScopes, setGrantedScopes] = useState<ResearchScope[]>([]);
  // Item-based review (Phase 2C-E): one decision per requested dataset, then a summary step.
  const [decisions, setDecisions] = useState<DecisionDraft[]>([]);
  const [decisionProblems, setDecisionProblems] = useState<DraftProblem[]>([]);
  const [approveStage, setApproveStage] = useState<"edit" | "summary">("edit");
  const [claimDays, setClaimDays] = useState<number>(CLAIM_LIFETIME_DEFAULT);
  const [tokenDays, setTokenDays] = useState<number>(TOKEN_LIFETIME_DEFAULT);
  const [approveNote, setApproveNote] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [reissueOpen, setReissueOpen] = useState(false);

  const reload = list.reload;

  // Detail is driven by the route so an email deep link opens it directly.
  useEffect(() => {
    if (!requestId) {
      setDetail(null);
      return;
    }
    const controller = new AbortController();
    setDetailLoading(true);
    setDetailError(null);
    setDetail(null);
    setMode("view");
    setNotice(null);
    setActionError(null);
    getResearchAccessRequest(requestId, controller.signal)
      .then((record) => {
        setDetail(record);
        setGrantedScopes(record.requestedScopes);
        setDecisions(record.items ? record.items.map(initialDecision) : []);
        setDecisionProblems([]);
        setApproveStage("edit");
        setClaimDays(CLAIM_LIFETIME_DEFAULT);
        setTokenDays(TOKEN_LIFETIME_DEFAULT);
        setApproveNote("");
        setRejectReason("");
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setDetailError(getApiErrorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => controller.abort();
  }, [requestId]);

  const closeDetail = () => navigate(LIST_PATH);

  const applyDecision = (result: ResearchRequestDecisionResult, success: string, failure: string) => {
    setDetail(result.request);
    setMode("view");
    setNotice(result.emailSent ? { tone: "success", text: success } : { tone: "warning", text: failure });
    reload();
  };

  const toggleScope = (scope: ResearchScope, checked: boolean) => {
    setGrantedScopes((current) => RESEARCH_SCOPES.filter((item) => (item === scope ? checked : current.includes(item))));
  };

  const itemBased = Boolean(detail?.items && detail.items.length > 0);

  /** Validate the per-dataset decisions; on success show the final summary before sending. */
  const reviewDecisions = () => {
    if (!detail?.items) return;
    const problems = validateDecisions(decisions, detail.items);
    setDecisionProblems(problems);
    if (problems.length) {
      setActionError("Some datasets need your attention before approval.");
      return;
    }
    setActionError(null);
    setApproveStage("summary");
  };

  /** A concurrent decision (409) or a stale view: show why and reload the current state. */
  const handleDecisionError = (error: unknown) => {
    if (error instanceof ApiError && error.status === 409) {
      setActionError("This request was already reviewed, possibly by another administrator. The current decision is shown below.");
      setMode("view");
      if (detail) {
        void getResearchAccessRequest(detail.id).then((record) => setDetail(record)).catch(() => undefined);
      }
      reload();
      return;
    }
    setActionError(getApiErrorMessage(error));
  };

  const submitApprove = async () => {
    if (!detail) return;
    if (!itemBased && grantedScopes.length === 0) {
      setActionError("Select at least one scope to grant.");
      return;
    }
    if (itemBased && validateDecisions(decisions, detail.items ?? []).length) {
      setApproveStage("edit");
      reviewDecisions();
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const result = await approveResearchAccessRequest(detail.id, {
        ...(itemBased ? { items: decisionsToPayload(decisions) } : { grantedScopes }),
        claimLifetimeDays: claimDays,
        tokenLifetimeDays: tokenDays,
        adminNote: approveNote,
      });
      applyDecision(
        result,
        "Approved. A one-time claim link was emailed to the researcher.",
        "Approved, but the email could not be delivered. Use Re-issue claim to retry.",
      );
    } catch (error) {
      handleDecisionError(error);
    } finally {
      setBusy(false);
    }
  };

  const submitReject = async () => {
    if (!detail) return;
    if (!rejectReason.trim()) {
      setActionError("A rejection reason is required.");
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const result = await rejectResearchAccessRequest(detail.id, rejectReason.trim());
      applyDecision(result, "Rejected. The researcher was sent a generic notice.", "Rejected, but the notification email could not be delivered.");
    } catch (error) {
      handleDecisionError(error);
    } finally {
      setBusy(false);
    }
  };

  const submitReissue = async () => {
    if (!detail) return;
    setBusy(true);
    setActionError(null);
    try {
      const result = await reissueResearchClaim(detail.id);
      setReissueOpen(false);
      applyDecision(
        result,
        "A new claim link was emailed. The previous link no longer works.",
        "The claim was re-issued (the previous link no longer works), but the email could not be delivered. Re-issue again to retry.",
      );
    } catch (error) {
      setActionError(getApiErrorMessage(error));
      setReissueOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const canReissue = detail?.status === "approved" && detail.claim.state !== "claimed";
  const filtersActive = statusFilter !== "all" || search !== "";
  const resetFilters = () => { setStatusFilter("all"); setSearchInput(""); setSearch(""); };
  const openRow = (row: ResearchAccessRequestRecord) => navigate(`${LIST_PATH}/${row.id}`);
  const rowAction = (row: ResearchAccessRequestRecord) => (row.status === "pending" ? "Review" : "View");

  return (
    <div className="space-y-6">
      <PageHeader
        size="page"
        title="Research Data Requests"
        description="Review requests from external researchers. Approval emails the researcher a one-time claim link; the API credential is created only when it is claimed. Manage issued credentials in Research API Access."
      />

      <FilterBar
        search={{ id: "research-request-search", label: "Search", placeholder: "Name, email or organization", value: searchInput, onChange: setSearchInput, maxLength: 200 }}
        onSubmit={() => { setSearch(searchInput.trim()); }}
        resetVisible={filtersActive || searchInput !== ""}
        onReset={resetFilters}
        resultCount={loading ? undefined : `${count} request${count === 1 ? "" : "s"}`}
      >
        <div className="flex items-center gap-2">
          <label htmlFor="research-request-status-filter" className="text-sm font-medium text-fg-secondary">Status</label>
          <NativeSelect
            id="research-request-status-filter"
            value={statusFilter}
            onChange={(event) => { setStatusFilter(event.target.value as "all" | ResearchRequestStatus); }}
          >
            <option value="all">All</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
          </NativeSelect>
        </div>
        <Button type="submit" variant="secondary">Search</Button>
      </FilterBar>

      <section aria-labelledby="research-requests-heading" className="space-y-3">
        <div>
          <h2 id="research-requests-heading" className="text-base font-semibold text-fg">Requests ({count})</h2>
          <p className="text-sm text-fg-muted">Requester email addresses are unverified.</p>
        </div>

        {loadError && (
          <InlineAlert tone="danger" role="alert" motion="enter">
            <p>Unable to load research requests: {loadError}</p>
          </InlineAlert>
        )}

        {/* Desktop and tablet: a real table. */}
        <div className="hidden md:block">
          <DataTable label="Research data requests (scrollable)" tableLabel="Research data requests" paged={view}>
            <THead>
              <tr>
                <Th>Requester</Th>
                <Th>Status</Th>
                <Th>Claim</Th>
                <Th>Requested access</Th>
                <Th>Submitted</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </THead>
            <TBody className={reveal}>
              {loading ? (
                <TableSkeletonRows columns={6} rows={4} />
              ) : rows.length === 0 && !loadError ? (
                <TableMessageRow columns={6}>
                  <EmptyState icon={Inbox} title="No research data requests match." description={filtersActive ? "Try clearing the filters." : "Requests submitted through the Researcher Portal appear here."} />
                </TableMessageRow>
              ) : (
                rows.map((row) => (
                  <Tr key={row.id} data-research-request={row.id}>
                    <Td>
                      <p className="font-medium text-fg">{row.requesterName}</p>
                      <p className="text-xs text-fg-muted">{row.organization ?? "Independent researcher"}</p>
                    </Td>
                    <Td><RequestStatus status={row.status} /></Td>
                    <Td>{row.status === "approved" ? <ClaimBadge state={row.claim.state} /> : <span className="text-xs text-fg-muted">—</span>}</Td>
                    <Td><ScopeChips scopes={row.requestedScopes} /></Td>
                    <Td className="text-xs text-fg-secondary">{formatDateTime(row.submittedAt)}</Td>
                    <Td className="text-right">
                      <Button type="button" size="sm" variant="secondary" onClick={() => openRow(row)}>{rowAction(row)}</Button>
                    </Td>
                  </Tr>
                ))
              )}
            </TBody>
          </DataTable>
        </div>

        {/* Phones: one record card per request (same data, one action). */}
        <div className={`md:hidden ${reveal}`}>
          {loading ? (
            <div role="status" aria-label="Loading research requests" className="space-y-3">
              {[0, 1, 2].map((item) => <Skeleton key={item} className="h-24 w-full" />)}
            </div>
          ) : rows.length === 0 && !loadError ? (
            <EmptyState icon={Inbox} title="No research data requests match." description={filtersActive ? "Try clearing the filters." : "Requests submitted through the Researcher Portal appear here."} />
          ) : (
            <PagedRegion pageKey={view.pageKey} direction={view.direction}>
            <ul className="space-y-3">
              {rows.map((row) => (
                <li key={row.id} data-research-card={row.id} className="space-y-2 rounded-lg border border-line bg-surface p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-fg">{row.requesterName}</p>
                      <p className="text-xs text-fg-muted">{row.organization ?? "Independent researcher"}</p>
                    </div>
                    <RequestStatus status={row.status} />
                  </div>
                  {row.status === "approved" && <ClaimBadge state={row.claim.state} />}
                  <ScopeChips scopes={row.requestedScopes} />
                  <div className="flex items-center justify-between gap-3 pt-1">
                    <p className="text-xs text-fg-muted">Submitted {formatDateTime(row.submittedAt)}</p>
                    <Button type="button" size="sm" variant="secondary" onClick={() => openRow(row)}>{rowAction(row)}</Button>
                  </div>
                </li>
              ))}
            </ul>
            </PagedRegion>
          )}
        </div>

        {count > PAGE_SIZE && <ListPagination {...pagerProps(list)} />}
      </section>

      {/* Detail (route-driven so email deep links open it) */}
      <Dialog open={Boolean(requestId)} onOpenChange={(open) => { if (!open && !busy) closeDetail(); }}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>{detail ? `Request from ${detail.requesterName}` : "Research data request"}</DialogTitle>
            <DialogDescription>Review the request, then approve or reject it.</DialogDescription>
          </DialogHeader>

          <DialogBody>
            {detailLoading && (
              <div role="status" aria-label="Loading request" className="space-y-3">
                <Skeleton className="h-5 w-1/2" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-20 w-full" />
              </div>
            )}
            {detailError && <InlineAlert tone="danger" role="alert" motion="enter"><p>Unable to load this request: {detailError}</p></InlineAlert>}
            {notice && (
              <InlineAlert tone={notice.tone} role={notice.tone === "warning" ? "alert" : "status"} data-notice={notice.tone} motion="enter">
                <p>{notice.text}</p>
              </InlineAlert>
            )}

            {detail && (
              <div className="space-y-4">
                <dl className="grid grid-cols-1 gap-x-3 gap-y-1 text-sm sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-y-2">
                  <DetailRow label="Status">
                    <span className="flex flex-wrap items-center gap-2">
                      <RequestStatus status={detail.status} />
                      {detail.status === "approved" && <ClaimBadge state={detail.claim.state} />}
                    </span>
                  </DetailRow>
                  <DetailRow label="Requester">{detail.requesterName}</DetailRow>
                  <DetailRow label="Email">{detail.requesterEmail} <span className="text-xs text-warning">(unverified)</span></DetailRow>
                  <DetailRow label="Organization">{detail.organization ?? "Independent researcher"}</DetailRow>
                  <DetailRow label="Purpose"><span className="whitespace-pre-wrap">{detail.purpose}</span></DetailRow>
                  <DetailRow label="Requested access">
                    {detail.items && detail.items.length > 0
                      ? <RequestItemsView items={detail.items} grant={detail.grant} />
                      : <ScopeChips scopes={detail.requestedScopes} />}
                  </DetailRow>
                  {detail.requestedTokenLifetimeDays !== null && (
                    <DetailRow label="Requested duration">{days(detail.requestedTokenLifetimeDays)} <span className="text-xs text-fg-muted">(researcher's request; you decide)</span></DetailRow>
                  )}
                  <DetailRow label="Submitted">{formatDateTime(detail.submittedAt)}</DetailRow>
                  {detail.status !== "pending" && (
                    <>
                      <DetailRow label="Reviewed">{formatDateTime(detail.reviewedAt)}{detail.reviewedBy ? ` by ${detail.reviewedBy.displayName}` : ""}</DetailRow>
                      <DetailRow label="Admin note"><span className="whitespace-pre-wrap">{detail.adminNote ?? "—"}</span> <span className="text-xs text-fg-muted">(internal)</span></DetailRow>
                    </>
                  )}
                  {detail.status === "approved" && (
                    <>
                      <DetailRow label="Granted access">{detail.grantedScopes ? <ScopeChips scopes={detail.grantedScopes} /> : "—"}</DetailRow>
                      <DetailRow label="Claim window">{days(detail.claimLifetimeDays)}</DetailRow>
                      <DetailRow label="API token lifetime">{days(detail.tokenLifetimeDays)} <span className="text-xs text-fg-muted">(starts when claimed)</span></DetailRow>
                      <DetailRow label="Claim link">
                        <span className="block space-y-0.5">
                          <span className="block">{CLAIM_LABELS[detail.claim.state]}{detail.claim.claimsIssued > 1 ? ` · ${detail.claim.claimsIssued} links issued (older ones no longer work)` : ""}</span>
                          {detail.claim.state !== "claimed" && detail.claim.expiresAt && <span className="block text-xs text-fg-secondary">Expires {formatDateTime(detail.claim.expiresAt)}</span>}
                          {detail.claim.claimedAt && <span className="block text-xs text-fg-secondary">Claimed {formatDateTime(detail.claim.claimedAt)}</span>}
                          {detail.claim.state === "claimed" && (
                            <span className="block text-xs text-fg-secondary" data-lost-token-guidance>
                              A completed claim cannot be re-issued. If the researcher says they lost the token, revoke this credential in Research API Access, then ask them to submit a new request.
                            </span>
                          )}
                          <span className="block text-xs text-fg-secondary">Claim email: {detail.claimEmail === "none" ? "not recorded" : detail.claimEmail}</span>
                        </span>
                      </DetailRow>
                      {detail.credential && (
                        <DetailRow label="API credential">
                          <span className="block space-y-0.5">
                            <span className="flex flex-wrap items-center gap-2">
                              <code className="font-mono text-xs">ppcr_{detail.credential.tokenPrefix}_…</code>
                              <StatusBadge
                                status={detail.credential.effectiveStatus}
                                label={detail.credential.effectiveStatus === "active" ? "Active" : detail.credential.effectiveStatus === "expired" ? "Expired" : "Revoked"}
                                data-credential-status={detail.credential.effectiveStatus}
                              />
                            </span>
                            <span className="block text-xs text-fg-secondary">Expires {formatDateTime(detail.credential.expiresAt)} · Last used {formatDateTime(detail.credential.lastUsedAt, "never")}</span>
                            <span className="block text-xs text-fg-muted">Revoke or rotate it in Research API Access.</span>
                          </span>
                        </DetailRow>
                      )}
                    </>
                  )}
                  {detail.status === "rejected" && (
                    <DetailRow label="Rejection email">{detail.rejectionEmail === "none" ? "not recorded" : detail.rejectionEmail}</DetailRow>
                  )}
                </dl>

                {actionError && <InlineAlert tone="danger" role="alert" motion="enter"><p>{actionError}</p></InlineAlert>}

                {mode === "approve" && (
                  <form
                    className="space-y-4 rounded-lg border border-line bg-surface-raised p-4"
                    noValidate
                    onSubmit={(event) => { event.preventDefault(); void submitApprove(); }}
                  >
                    <h3 className="text-sm font-semibold text-fg">Approve request</h3>
                    {itemBased && detail.items && approveStage === "edit" && (
                      <div className="space-y-3">
                        <p className="text-xs text-fg-secondary">Decide each dataset. You can narrow what the researcher asked for, never widen it.</p>
                        {detail.items.map((item) => {
                          const draft = decisions.find((entry) => entry.itemId === item.id);
                          if (!draft) return null;
                          const linkedMpaOptions = detail.items!
                            .filter((other) => other.targetKind === "mpa")
                            .flatMap((other) => other.targets)
                            .filter((target, index, all) => target.label && all.findIndex((entry) => entry.id === target.id) === index)
                            .map((target) => ({ id: target.id, label: target.label as string }));
                          return (
                            <RequestDecisionPanel
                              key={item.id}
                              item={item}
                              draft={draft}
                              linkedMpaOptions={linkedMpaOptions}
                              problems={decisionProblems.filter((problem) => problem.scope === item.scope).map((problem) => problem.message)}
                              onChange={(next) => setDecisions((current) => current.map((entry) => (entry.itemId === next.itemId ? next : entry)))}
                            />
                          );
                        })}
                      </div>
                    )}
                    {itemBased && detail.items && approveStage === "summary" && (
                      <div className="space-y-3 rounded-md border border-line-strong p-3" data-approval-summary>
                        <p className="text-sm font-semibold text-fg">Final approval summary</p>
                        <ul className="space-y-1 text-sm">
                          {decisions.map((draft) => {
                            const item = detail.items!.find((entry) => entry.id === draft.itemId)!;
                            const requested = item.targets.filter((target) => target.origin === "researcher").length;
                            return (
                              <li key={draft.itemId} data-summary-item={draft.scope}>
                                <span className="font-medium text-fg">{datasetName(draft.scope)}:</span>{" "}
                                <span className="text-fg-secondary">{summarizeDecision(draft, requested)}</span>
                              </li>
                            );
                          })}
                        </ul>
                        {needsResearcherConfirmation(decisions) && (
                          <InlineAlert tone="warning"><p>Records you matched must be accepted by the researcher before any credential is issued.</p></InlineAlert>
                        )}
                      </div>
                    )}
                    {!itemBased && (
                    <fieldset className="space-y-2">
                      <legend className="mb-1 text-sm font-medium text-fg">Grant access (only requested scopes can be granted)</legend>
                      {detail.requestedScopes.map((scope) => (
                        <label key={scope} className="flex min-h-9 items-start gap-2 text-sm text-fg pointer-coarse:min-h-11">
                          <input
                            type="checkbox"
                            className="mt-0.5 size-4 accent-[var(--brand)] pointer-coarse:size-5"
                            aria-label={RESEARCH_SCOPE_DETAILS[scope].label}
                            checked={grantedScopes.includes(scope)}
                            onChange={(event) => toggleScope(scope, event.target.checked)}
                          />
                          <span>{RESEARCH_SCOPE_DETAILS[scope].label} <code className="font-mono text-xs text-fg-muted">{scope}</code></span>
                        </label>
                      ))}
                    </fieldset>
                    )}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field id="research-claim-lifetime" label="Claim link valid for">
                        <NativeSelect id="research-claim-lifetime" className="w-full" value={claimDays} onChange={(event) => setClaimDays(Number(event.target.value))}>
                          {CLAIM_LIFETIME_OPTIONS.map((value) => <option key={value} value={value}>{dayOption(value, CLAIM_LIFETIME_DEFAULT)}</option>)}
                        </NativeSelect>
                      </Field>
                      <Field id="research-token-lifetime" label="API token valid for">
                        <NativeSelect id="research-token-lifetime" className="w-full" value={tokenDays} onChange={(event) => setTokenDays(Number(event.target.value))}>
                          {TOKEN_LIFETIME_OPTIONS.map((value) => <option key={value} value={value}>{dayOption(value, TOKEN_LIFETIME_DEFAULT)}</option>)}
                        </NativeSelect>
                      </Field>
                    </div>
                    <p className="text-xs text-fg-muted">The token lifetime starts when the researcher claims their access, not when you approve.</p>
                    <Field id="research-approve-note" label="Note (optional, internal)">
                      <Textarea id="research-approve-note" maxLength={2000} value={approveNote} onChange={(event) => setApproveNote(event.target.value)} />
                    </Field>
                    <div className="flex flex-wrap gap-2">
                      {/* Distinct keys + preventDefault: React must never morph the review button into the submit button
                          during the same click (that would approve without showing the summary). */}
                      {itemBased && approveStage === "edit" ? (
                        <Button key="review-decision" type="button" onClick={(event) => { event.preventDefault(); reviewDecisions(); }}>Review decision</Button>
                      ) : (
                        <Button key="approve-submit" type="submit" loading={busy} disabled={busy}>{busy ? "Approving…" : "Approve and email claim link"}</Button>
                      )}
                      {itemBased && approveStage === "summary" && (
                        <Button type="button" variant="secondary" disabled={busy} onClick={() => setApproveStage("edit")}>Back to decisions</Button>
                      )}
                      <Button type="button" variant="secondary" disabled={busy} onClick={() => { setMode("view"); setActionError(null); setApproveStage("edit"); }}>Cancel</Button>
                    </div>
                  </form>
                )}

                {mode === "reject" && (
                  <form
                    className="space-y-4 rounded-lg border border-line bg-surface-raised p-4"
                    noValidate
                    onSubmit={(event) => { event.preventDefault(); void submitReject(); }}
                  >
                    <h3 className="text-sm font-semibold text-fg">Reject request</h3>
                    <Field id="research-reject-reason" label="Reason" required hint="This note is internal and is not emailed. The researcher receives a generic notice.">
                      <Textarea id="research-reject-reason" maxLength={2000} value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} aria-describedby="research-reject-reason-hint" />
                    </Field>
                    <div className="flex flex-wrap gap-2">
                      <Button type="submit" variant="destructive" loading={busy} disabled={busy}>{busy ? "Rejecting…" : "Reject request"}</Button>
                      <Button type="button" variant="secondary" disabled={busy} onClick={() => { setMode("view"); setActionError(null); }}>Cancel</Button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </DialogBody>

          <DialogFooter className="gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={closeDetail}>Close</Button>
            {canReissue && mode === "view" && (
              <Button type="button" variant="secondary" onClick={() => { setActionError(null); setReissueOpen(true); }}>Re-issue claim</Button>
            )}
            {detail?.status === "pending" && mode === "view" && (
              <>
                <Button type="button" variant="secondary" onClick={() => { setActionError(null); setMode("reject"); }}>Reject…</Button>
                <Button type="button" onClick={() => { setActionError(null); setMode("approve"); }}>Approve…</Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={reissueOpen} onOpenChange={(open) => { if (!open && !busy) setReissueOpen(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Re-issue claim link?</AlertDialogTitle>
            <AlertDialogDescription>
              A new one-time link will be emailed to the researcher. The previous link stops working immediately.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(event) => { event.preventDefault(); void submitReissue(); }}>
              {busy ? "Re-issuing…" : "Re-issue claim"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
