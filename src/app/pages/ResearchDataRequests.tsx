import { useCallback, useEffect, useState } from "react";
import { Inbox } from "lucide-react";
import { useNavigate, useParams } from "react-router";
import { getApiErrorMessage } from "../api/errors";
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
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Textarea } from "../components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";

const PAGE_SIZE = 25;
const LIST_PATH = "/dashboard/research-data-requests";

const STATUS_LABELS: Record<ResearchRequestStatus, string> = { pending: "Pending", approved: "Approved", rejected: "Rejected" };
const STATUS_CLASSES: Record<ResearchRequestStatus, string> = {
  pending: "border-amber-300 bg-amber-50 text-amber-900",
  approved: "border-emerald-300 bg-emerald-50 text-emerald-800",
  rejected: "border-slate-300 bg-slate-100 text-slate-700",
};
const CLAIM_LABELS: Record<ResearchClaimState, string> = {
  none: "No claim",
  active: "Unclaimed (link active)",
  expired: "Claim expired",
  invalidated: "Claim invalidated",
  claimed: "Claimed",
};
const CLAIM_CLASSES: Record<ResearchClaimState, string> = {
  none: "border-slate-300 bg-slate-100 text-slate-700",
  active: "border-blue-300 bg-blue-50 text-blue-900",
  expired: "border-amber-300 bg-amber-50 text-amber-900",
  invalidated: "border-amber-300 bg-amber-50 text-amber-900",
  claimed: "border-emerald-300 bg-emerald-50 text-emerald-800",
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

function StatusBadge({ status }: { status: ResearchRequestStatus }) {
  return <Badge variant="outline" className={STATUS_CLASSES[status]} data-request-status={status}>{STATUS_LABELS[status]}</Badge>;
}

function ClaimBadge({ state }: { state: ResearchClaimState }) {
  return <Badge variant="outline" className={CLAIM_CLASSES[state]} data-claim-state={state}>{CLAIM_LABELS[state]}</Badge>;
}

function ScopeChips({ scopes }: { scopes: ResearchScope[] }) {
  return (
    <div className="flex flex-wrap gap-1">
      {scopes.map((scope) => (
        <span key={scope} title={scope} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-xs text-slate-700">
          {RESEARCH_SCOPE_DETAILS[scope].label}
        </span>
      ))}
    </div>
  );
}

type Mode = "view" | "approve" | "reject";

export default function ResearchDataRequests() {
  const { requestId } = useParams<{ requestId?: string }>();
  const navigate = useNavigate();

  const [statusFilter, setStatusFilter] = useState<"all" | ResearchRequestStatus>("all");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<ResearchAccessRequestRecord[]>([]);
  const [count, setCount] = useState(0);
  const [hasNext, setHasNext] = useState(false);
  const [hasPrevious, setHasPrevious] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [detail, setDetail] = useState<ResearchAccessRequestRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("view");
  const [notice, setNotice] = useState<{ tone: "success" | "warning"; text: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [grantedScopes, setGrantedScopes] = useState<ResearchScope[]>([]);
  const [claimDays, setClaimDays] = useState<number>(CLAIM_LIFETIME_DEFAULT);
  const [tokenDays, setTokenDays] = useState<number>(TOKEN_LIFETIME_DEFAULT);
  const [approveNote, setApproveNote] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [reissueOpen, setReissueOpen] = useState(false);

  const reload = useCallback(() => setReloadToken((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    listResearchAccessRequests({
      page,
      pageSize: PAGE_SIZE,
      status: statusFilter === "all" ? undefined : statusFilter,
      search: search || undefined,
      signal: controller.signal,
    })
      .then((result) => {
        setRows(result.results);
        setCount(result.count);
        setHasNext(result.next !== null);
        setHasPrevious(result.previous !== null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setRows([]);
        setCount(0);
        setLoadError(getApiErrorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [page, statusFilter, search, reloadToken]);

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

  const submitApprove = async () => {
    if (!detail) return;
    if (grantedScopes.length === 0) {
      setActionError("Select at least one scope to grant.");
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const result = await approveResearchAccessRequest(detail.id, {
        grantedScopes,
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
      setActionError(getApiErrorMessage(error));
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
      setActionError(getApiErrorMessage(error));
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

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold text-slate-950">
          <Inbox className="h-6 w-6" aria-hidden="true" />
          Research Data Requests
        </h1>
        <p className="text-sm text-slate-600">
          Review requests from external researchers. Approval emails the researcher a one-time claim link; the API
          credential is created only when it is claimed. Manage issued credentials in Research API Access.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Requests ({count})</CardTitle>
          <CardDescription>Requester email addresses are unverified.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(event) => { event.preventDefault(); setPage(1); setSearch(searchInput.trim()); }}
          >
            <div className="space-y-1">
              <Label htmlFor="research-request-status-filter">Status</Label>
              <select
                id="research-request-status-filter"
                className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                value={statusFilter}
                onChange={(event) => { setPage(1); setStatusFilter(event.target.value as "all" | ResearchRequestStatus); }}
              >
                <option value="all">All</option>
                <option value="pending">Pending</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="research-request-search">Search</Label>
              <Input id="research-request-search" value={searchInput} maxLength={200} placeholder="Name, email or organization" onChange={(event) => setSearchInput(event.target.value)} />
            </div>
            <Button type="submit" variant="outline">Search</Button>
          </form>

          {loadError && (
            <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
              Unable to load research requests: {loadError}
            </p>
          )}
          {loading ? (
            <p role="status" className="text-sm text-slate-600">Loading research requests…</p>
          ) : rows.length === 0 && !loadError ? (
            <p className="text-sm text-slate-600">No research data requests match.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table aria-label="Research data requests">
                <TableHeader>
                  <TableRow>
                    <TableHead>Requester</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Claim</TableHead>
                    <TableHead>Requested access</TableHead>
                    <TableHead>Submitted</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.id} data-research-request={row.id}>
                      <TableCell>
                        <p className="font-medium text-slate-900">{row.requesterName}</p>
                        <p className="text-xs text-slate-600">{row.organization ?? "Independent researcher"}</p>
                      </TableCell>
                      <TableCell><StatusBadge status={row.status} /></TableCell>
                      <TableCell>{row.status === "approved" ? <ClaimBadge state={row.claim.state} /> : <span className="text-xs text-slate-500">—</span>}</TableCell>
                      <TableCell><ScopeChips scopes={row.requestedScopes} /></TableCell>
                      <TableCell className="text-xs">{formatDateTime(row.submittedAt)}</TableCell>
                      <TableCell className="text-right">
                        <Button type="button" size="sm" variant="outline" onClick={() => navigate(`${LIST_PATH}/${row.id}`)}>
                          {row.status === "pending" ? "Review" : "View"}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {count > PAGE_SIZE && (
            <ListPagination count={count} page={page} pageSize={PAGE_SIZE} hasPrevious={hasPrevious} hasNext={hasNext} onPageChange={setPage} />
          )}
        </CardContent>
      </Card>

      {/* Detail (route-driven so email deep links open it) */}
      <Dialog open={Boolean(requestId)} onOpenChange={(open) => { if (!open && !busy) closeDetail(); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{detail ? `Request from ${detail.requesterName}` : "Research data request"}</DialogTitle>
            <DialogDescription>Review the request, then approve or reject it.</DialogDescription>
          </DialogHeader>

          {detailLoading && <p role="status" className="text-sm text-slate-600">Loading request…</p>}
          {detailError && <p role="alert" className="text-sm text-red-700">Unable to load this request: {detailError}</p>}
          {notice && (
            <p
              role={notice.tone === "warning" ? "alert" : "status"}
              data-notice={notice.tone}
              className={`rounded-md border px-3 py-2 text-sm ${notice.tone === "warning" ? "border-amber-300 bg-amber-50 text-amber-900" : "border-emerald-300 bg-emerald-50 text-emerald-900"}`}
            >
              {notice.text}
            </p>
          )}

          {detail && (
            <div className="space-y-3">
              <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                <dt className="font-medium text-slate-700">Status</dt>
                <dd className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={detail.status} />
                  {detail.status === "approved" && <ClaimBadge state={detail.claim.state} />}
                </dd>
                <dt className="font-medium text-slate-700">Requester</dt>
                <dd>{detail.requesterName}</dd>
                <dt className="font-medium text-slate-700">Email</dt>
                <dd>{detail.requesterEmail} <span className="text-xs text-amber-800">(unverified)</span></dd>
                <dt className="font-medium text-slate-700">Organization</dt>
                <dd>{detail.organization ?? "Independent researcher"}</dd>
                <dt className="font-medium text-slate-700">Purpose</dt>
                <dd className="whitespace-pre-wrap">{detail.purpose}</dd>
                <dt className="font-medium text-slate-700">Requested access</dt>
                <dd><ScopeChips scopes={detail.requestedScopes} /></dd>
                <dt className="font-medium text-slate-700">Submitted</dt>
                <dd>{formatDateTime(detail.submittedAt)}</dd>
                {detail.status !== "pending" && (
                  <>
                    <dt className="font-medium text-slate-700">Reviewed</dt>
                    <dd>{formatDateTime(detail.reviewedAt)}{detail.reviewedBy ? ` by ${detail.reviewedBy.displayName}` : ""}</dd>
                    <dt className="font-medium text-slate-700">Admin note</dt>
                    <dd className="whitespace-pre-wrap">{detail.adminNote ?? "—"} <span className="text-xs text-slate-500">(internal)</span></dd>
                  </>
                )}
                {detail.status === "approved" && (
                  <>
                    <dt className="font-medium text-slate-700">Granted access</dt>
                    <dd>{detail.grantedScopes ? <ScopeChips scopes={detail.grantedScopes} /> : "—"}</dd>
                    <dt className="font-medium text-slate-700">Claim window</dt>
                    <dd>{days(detail.claimLifetimeDays)}</dd>
                    <dt className="font-medium text-slate-700">API token lifetime</dt>
                    <dd>{days(detail.tokenLifetimeDays)} <span className="text-xs text-slate-500">(starts when claimed)</span></dd>
                    <dt className="font-medium text-slate-700">Claim link</dt>
                    <dd className="space-y-0.5">
                      <p>{CLAIM_LABELS[detail.claim.state]}{detail.claim.claimsIssued > 1 ? ` · ${detail.claim.claimsIssued} links issued (older ones no longer work)` : ""}</p>
                      {detail.claim.state !== "claimed" && detail.claim.expiresAt && <p className="text-xs">Expires {formatDateTime(detail.claim.expiresAt)}</p>}
                      {detail.claim.claimedAt && <p className="text-xs">Claimed {formatDateTime(detail.claim.claimedAt)}</p>}
                      <p className="text-xs">Claim email: {detail.claimEmail === "none" ? "not recorded" : detail.claimEmail}</p>
                    </dd>
                    {detail.credential && (
                      <>
                        <dt className="font-medium text-slate-700">API credential</dt>
                        <dd className="space-y-0.5">
                          <p>
                            <code className="text-xs">ppcr_{detail.credential.tokenPrefix}_…</code>{" "}
                            <Badge variant="outline" data-credential-status={detail.credential.effectiveStatus}>
                              {detail.credential.effectiveStatus === "active" ? "Active" : detail.credential.effectiveStatus === "expired" ? "Expired" : "Revoked"}
                            </Badge>
                          </p>
                          <p className="text-xs">Expires {formatDateTime(detail.credential.expiresAt)} · Last used {formatDateTime(detail.credential.lastUsedAt, "never")}</p>
                          <p className="text-xs text-slate-600">Revoke or rotate it in Research API Access.</p>
                        </dd>
                      </>
                    )}
                  </>
                )}
                {detail.status === "rejected" && (
                  <>
                    <dt className="font-medium text-slate-700">Rejection email</dt>
                    <dd>{detail.rejectionEmail === "none" ? "not recorded" : detail.rejectionEmail}</dd>
                  </>
                )}
              </dl>

              {actionError && <p role="alert" className="text-sm text-red-700">{actionError}</p>}

              {mode === "approve" && (
                <form
                  className="space-y-3 rounded-md border border-slate-200 p-3"
                  noValidate
                  onSubmit={(event) => { event.preventDefault(); void submitApprove(); }}
                >
                  <h3 className="text-sm font-semibold">Approve request</h3>
                  <fieldset className="space-y-2">
                    <legend className="text-sm font-medium">Grant access (only requested scopes can be granted)</legend>
                    {detail.requestedScopes.map((scope) => (
                      <label key={scope} className="flex items-start gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="mt-1"
                          aria-label={RESEARCH_SCOPE_DETAILS[scope].label}
                          checked={grantedScopes.includes(scope)}
                          onChange={(event) => toggleScope(scope, event.target.checked)}
                        />
                        <span>{RESEARCH_SCOPE_DETAILS[scope].label} <code className="text-xs text-slate-500">{scope}</code></span>
                      </label>
                    ))}
                  </fieldset>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label htmlFor="research-claim-lifetime">Claim link valid for</Label>
                      <select id="research-claim-lifetime" className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={claimDays} onChange={(event) => setClaimDays(Number(event.target.value))}>
                        {CLAIM_LIFETIME_OPTIONS.map((value) => <option key={value} value={value}>{dayOption(value, CLAIM_LIFETIME_DEFAULT)}</option>)}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="research-token-lifetime">API token valid for</Label>
                      <select id="research-token-lifetime" className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={tokenDays} onChange={(event) => setTokenDays(Number(event.target.value))}>
                        {TOKEN_LIFETIME_OPTIONS.map((value) => <option key={value} value={value}>{dayOption(value, TOKEN_LIFETIME_DEFAULT)}</option>)}
                      </select>
                    </div>
                  </div>
                  <p className="text-xs text-slate-600">The token lifetime starts when the researcher claims their access, not when you approve.</p>
                  <div className="space-y-1">
                    <Label htmlFor="research-approve-note">Note (optional, internal)</Label>
                    <Textarea id="research-approve-note" maxLength={2000} value={approveNote} onChange={(event) => setApproveNote(event.target.value)} />
                  </div>
                  <div className="flex gap-2">
                    <Button type="submit" disabled={busy}>{busy ? "Approving…" : "Approve and email claim link"}</Button>
                    <Button type="button" variant="outline" disabled={busy} onClick={() => { setMode("view"); setActionError(null); }}>Cancel</Button>
                  </div>
                </form>
              )}

              {mode === "reject" && (
                <form
                  className="space-y-3 rounded-md border border-slate-200 p-3"
                  noValidate
                  onSubmit={(event) => { event.preventDefault(); void submitReject(); }}
                >
                  <h3 className="text-sm font-semibold">Reject request</h3>
                  <div className="space-y-1">
                    <Label htmlFor="research-reject-reason">Reason *</Label>
                    <Textarea id="research-reject-reason" maxLength={2000} value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} />
                    <p className="text-xs text-slate-600">This note is internal and is not emailed. The researcher receives a generic notice.</p>
                  </div>
                  <div className="flex gap-2">
                    <Button type="submit" variant="destructive" disabled={busy}>{busy ? "Rejecting…" : "Reject request"}</Button>
                    <Button type="button" variant="outline" disabled={busy} onClick={() => { setMode("view"); setActionError(null); }}>Cancel</Button>
                  </div>
                </form>
              )}
            </div>
          )}

          <DialogFooter className="gap-2">
            {detail?.status === "pending" && mode === "view" && (
              <>
                <Button type="button" onClick={() => { setActionError(null); setMode("approve"); }}>Approve…</Button>
                <Button type="button" variant="outline" onClick={() => { setActionError(null); setMode("reject"); }}>Reject…</Button>
              </>
            )}
            {canReissue && mode === "view" && (
              <Button type="button" variant="outline" onClick={() => { setActionError(null); setReissueOpen(true); }}>Re-issue claim</Button>
            )}
            <Button type="button" variant="outline" disabled={busy} onClick={closeDetail}>Close</Button>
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
