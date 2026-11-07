import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, RefreshCw, XCircle } from "lucide-react";
import L from "leaflet";
import type { MultiPolygon } from "geojson";
import "leaflet/dist/leaflet.css";
import { toast } from "sonner";
import { ApiError } from "../api/errors.ts";
import type { ApprovalRequestDetail, ApprovalRequestSummary, ApprovalRequestType, ApprovalStatus } from "../api/approvals.ts";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { useApprovals } from "../contexts/ApprovalContext";
import { useAuth } from "../contexts/AuthContext";
import { boundaryStatusLabel, verificationStatusLabel } from "../lib/boundaryStatusLabels.ts";
import {
  canDecideApprovalRequest,
  filterApprovalRequests,
  getPendingApprovalCountByType,
  getPendingApprovalRequests,
  type ApprovalRequestTypeFilter,
} from "../lib/approvalSelectors.ts";

type RequestFilter = ApprovalRequestTypeFilter;
type StatusFilter = ApprovalStatus;

const requestTypeLabels: Record<ApprovalRequestType, string> = {
  mpa_boundary: "MPA boundary update",
  mpa: "MPA lifecycle",
  mpa_component: "MPA component lifecycle",
  ordinance: "Ordinance request (unsupported)",
};

function requestTitle(request: ApprovalRequestSummary): string {
  if (request.requestType === "mpa_boundary") {
    return request.targetComponentName
      ? `${request.targetComponentName} boundary update`
      : "Boundary update";
  }
  if (request.requestType === "mpa_component") return request.targetComponentName || "MPA component";
  if (request.requestType === "mpa") return request.targetMpaName || "MPA";
  return request.targetMpaName || request.targetOrdinanceId || "Unsupported ordinance request";
}

function requestTypeLabel(type: ApprovalRequestType): string {
  return requestTypeLabels[type];
}

function displayDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function hasProposedFields(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length > 0;
}

function snapshotFields(value: unknown): Array<[string, string]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>)
    .filter(([key, field]) => key !== "geometry" && (field === null || ["string", "number", "boolean"].includes(typeof field)))
    .map(([key, field]) => [
      key.replace(/_/g, " "),
      field === null ? "Not recorded" : String(field),
    ]);
}

function isMultiPolygon(value: unknown): value is MultiPolygon {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const geometry = value as { type?: unknown; coordinates?: unknown };
  if (geometry.type !== "MultiPolygon" || !Array.isArray(geometry.coordinates) || geometry.coordinates.length === 0) {
    return false;
  }
  return geometry.coordinates.every((polygon) =>
    Array.isArray(polygon) && polygon.length > 0 && polygon.every((ring) =>
      Array.isArray(ring) && ring.length >= 4 && ring.every((position) =>
        Array.isArray(position)
        && position.length >= 2
        && typeof position[0] === "number"
        && Number.isFinite(position[0])
        && position[0] >= -180
        && position[0] <= 180
        && typeof position[1] === "number"
        && Number.isFinite(position[1])
        && position[1] >= -90
        && position[1] <= 90,
      ),
    ),
  );
}

function BoundaryApprovalPreview({ geometry, status }: { geometry: unknown; status: string }) {
  const mapElement = useRef<HTMLDivElement>(null);
  const [mapError, setMapError] = useState<string | null>(null);

  useEffect(() => {
    if (!mapElement.current) return;
    if (!isMultiPolygon(geometry)) {
      setMapError("The submitted boundary geometry is missing or cannot be previewed.");
      return;
    }

    const map = L.map(mapElement.current, {
      attributionControl: false,
      zoomControl: false,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
    });
    const layer = L.geoJSON(geometry, {
      style: { color: "#c2410c", fillColor: "#ea580c", fillOpacity: 0.25, weight: 3, dashArray: "7 5" },
    }).addTo(map);
    const bounds = layer.getBounds();
    if (!bounds.isValid()) {
      map.remove();
      setMapError("The submitted boundary has no renderable polygon coordinates.");
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      map.invalidateSize();
      map.fitBounds(bounds.pad(0.15));
    });
    setMapError(null);
    return () => {
      window.cancelAnimationFrame(frame);
      map.remove();
    };
  }, [geometry]);

  return (
    <section className="space-y-2 sm:col-span-2" aria-label="Submitted boundary map preview">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-semibold text-slate-950">Submitted Boundary</h4>
        <Badge variant="secondary">Status: {boundaryStatusLabel(status)}</Badge>
        <span className="text-xs text-slate-500">Read-only review preview</span>
      </div>
      {mapError
        ? <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{mapError}</p>
        : <div ref={mapElement} className="h-56 w-full rounded-md border border-slate-300 bg-slate-100" />}
    </section>
  );
}

function coordinateSourceLabel(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "Not recorded";
  const source = value as Record<string, unknown>;
  return [
    typeof source.coordinateSourceType === "string" ? source.coordinateSourceType : null,
    typeof source.epsgCode === "string" ? `EPSG:${source.epsgCode}` : null,
    typeof source.datum === "string" ? source.datum : null,
    typeof source.verification === "string" ? `${source.verification} source verification` : null,
  ].filter(Boolean).join(" · ") || "Not recorded";
}

function RequestDetail({ request }: { request: ApprovalRequestDetail }) {
  const previous = snapshotFields(request.previousSnapshot);
  const approved = snapshotFields(request.approvedSnapshot);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{requestTypeLabel(request.requestType)}</Badge>
        <Badge variant={request.status === "approved" ? "default" : request.status === "rejected" ? "destructive" : "secondary"}>
          {request.status}
        </Badge>
        <Badge variant="outline">{request.action}</Badge>
      </div>
      <div>
        <h3 className="font-semibold text-slate-950">{requestTitle(request)}</h3>
        <p className="text-sm text-slate-600">Submitted by {request.requesterName} · {displayDate(request.submittedAt)}</p>
        <p className="break-all text-xs text-slate-500">Request ID: {request.id}</p>
      </div>
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        <p><span className="text-slate-500">MPA:</span> {request.targetMpaName || "Unavailable"}{request.targetMpaId ? ` (${request.targetMpaId})` : ""}</p>
        {request.targetSpatialComponentId && <p><span className="text-slate-500">Component:</span> {request.targetComponentName || "Unavailable"} ({request.targetSpatialComponentId})</p>}
        {request.targetBoundaryVersionId && <p><span className="text-slate-500">Boundary version:</span> {request.targetBoundaryVersionId}</p>}
        {request.targetBoundary && <>
          <p><span className="text-slate-500">Boundary lifecycle:</span> {boundaryStatusLabel(request.targetBoundary.status)}</p>
          <p><span className="text-slate-500">Verification:</span> {verificationStatusLabel(request.targetBoundary.verificationStatus)}</p>
          <p><span className="text-slate-500">Declared area:</span> {request.targetBoundary.declaredAreaHa ? `${request.targetBoundary.declaredAreaHa} ha` : "Not recorded"}</p>
          <p><span className="text-slate-500">Calculated recorded boundary area:</span> {request.targetBoundary.calculatedAreaHa == null ? "Not available" : `${request.targetBoundary.calculatedAreaHa.toLocaleString(undefined, { maximumFractionDigits: 3 })} ha`}</p>
          <p><span className="text-slate-500">Coordinate source:</span> {coordinateSourceLabel(request.targetBoundary.coordinateSource)}</p>
          {request.targetBoundary.effectiveDate && <p><span className="text-slate-500">Effective date:</span> {request.targetBoundary.effectiveDate}</p>}
          {request.targetBoundary.geometry && <BoundaryApprovalPreview geometry={request.targetBoundary.geometry} status={request.targetBoundary.status} />}
        </>}
        {request.reviewerName && <p><span className="text-slate-500">Reviewer:</span> {request.reviewerName}</p>}
        {request.reviewedAt && <p><span className="text-slate-500">Reviewed:</span> {displayDate(request.reviewedAt)}</p>}
      </div>
      <div className="rounded-md border border-slate-200 p-3 text-sm">
        <p className="font-medium">Request reason</p>
        <p className="mt-1 whitespace-pre-wrap text-slate-700">{request.reason || "No reason was provided."}</p>
      </div>
      {request.requestType === "mpa_boundary" && hasProposedFields(request.proposedPayload) && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          The backend returned additional proposed fields that are not part of the supported boundary approval contract.
        </div>
      )}
      {previous.length > 0 && <Snapshot title="Previous backend snapshot" fields={previous} />}
      {approved.length > 0 && <Snapshot title="Approved backend snapshot" fields={approved} />}
      {request.status === "rejected" && request.rejectionReason && (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900">
          <p className="font-semibold">Rejection reason</p>
          <p className="mt-1 whitespace-pre-wrap">{request.rejectionReason}</p>
        </div>
      )}
      {request.decisionNote && request.status !== "rejected" && (
        <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-700">Decision note: {request.decisionNote}</p>
      )}
    </div>
  );
}

function Snapshot({ title, fields }: { title: string; fields: Array<[string, string]> }) {
  return (
    <div className="rounded-md border border-slate-200 p-3">
      <h4 className="text-sm font-semibold">{title}</h4>
      <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
        {fields.map(([name, value]) => (
          <div key={name}><dt className="capitalize text-slate-500">{name}</dt><dd className="break-words font-medium">{value}</dd></div>
        ))}
      </dl>
    </div>
  );
}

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

  const pendingRequests = useMemo(() => getPendingApprovalRequests(requests), [requests]);
  const pendingBoundaryCount = getPendingApprovalCountByType(requests, "mpa_boundary");
  const pendingMpaCount = getPendingApprovalCountByType(requests, "mpa");
  const pendingComponentCount = getPendingApprovalCountByType(requests, "mpa_component");
  const visibleRequests = useMemo(() => {
    return filterApprovalRequests(requests, statusFilter, typeFilter, search);
  }, [requests, search, statusFilter, typeFilter]);
  const selectedSummary = requests.find((request) => request.id === selectedId);
  const selectedRequest = detail?.id === selectedId ? detail : null;
  const decisionBusy = Boolean(decidingRequestId);

  useEffect(() => {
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
    setDecisionDialog(decision);
  };

  const confirmDecision = async () => {
    if (!selectedId || !decisionDialog || decisionBusy) return;
    if (decisionDialog === "reject" && !decisionText.trim()) {
      toast.error("A rejection reason is required.");
      return;
    }
    try {
      if (decisionDialog === "approve") {
        const boundary = selectedRequest?.requestType === "mpa_boundary";
        await approveRequest(selectedId, {
          ...(decisionText.trim() ? { decision_note: decisionText.trim() } : {}),
          ...(boundary && decisionText.trim() ? { verification_note: decisionText.trim() } : {}),
          ...(boundary ? { source_checked: true } : {}),
        });
        toast.success("Approval recorded by the backend.");
      } else {
        await rejectRequest(selectedId, decisionText);
        toast.success("Rejection recorded by the backend.");
      }
      setDecisionDialog(null);
      setSelectedId(null);
      setDecisionText("");
      clearDetail();
    } catch (error) {
      const message = error instanceof ApiError && error.status === 403
        ? "The backend denied this decision. Your current Admin permission may have changed."
        : error instanceof ApiError && error.status === 409
          ? "This request was already changed by another reviewer. The queue has been refreshed."
          : error instanceof ApiError && error.status === 404
            ? "This request no longer exists. The queue has been refreshed."
            : error instanceof Error ? error.message : "The backend could not process this decision.";
      toast.error(message);
      if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
        setSelectedId(null);
        clearDetail();
      }
    }
  };

  const kpiValue = listError ? "Unavailable" : listLoading ? "…" : pendingCount;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-teal-700">Administration</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-950">Admin Approvals</h1>
          <p className="mt-2 text-sm text-slate-600">Requests and decisions are authoritative in the backend approval workflow.</p>
        </div>
        <Button type="button" variant="outline" onClick={() => void refreshRequests()} disabled={listLoading}>
          <RefreshCw className={`mr-2 h-4 w-4 ${listLoading ? "animate-spin" : ""}`} />Refresh
        </Button>
      </header>

      {listError && <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" role="alert">
        <p>Backend approvals could not be loaded: {listError}</p>
        <Button className="mt-2" size="sm" variant="outline" onClick={() => void refreshRequests()}>Retry</Button>
      </div>}

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ["Total pending", kpiValue],
          ["Boundary updates", listError ? "Unavailable" : listLoading ? "…" : pendingBoundaryCount],
          ["MPA lifecycle", listError ? "Unavailable" : listLoading ? "…" : pendingMpaCount],
          ["Component lifecycle", listError ? "Unavailable" : listLoading ? "…" : pendingComponentCount],
        ].map(([label, value]) => <Card key={label}><CardContent className="p-5">
          <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
          <p className="mt-2 text-3xl font-semibold">{value}</p>
        </CardContent></Card>)}
      </section>

      {pendingRequests.some((request) => request.requestType === "ordinance") && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" role="status">
          The backend returned legacy ordinance approval requests, but ordinance approvals are not supported by the current transaction workflow. They remain visible and cannot be decided here.
        </div>
      )}

      <Card><CardContent className="grid gap-3 p-4 md:grid-cols-[1fr_220px_180px]">
        <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search request, MPA, component, or requester" aria-label="Search approval requests" />
        <Select value={typeFilter} onValueChange={(value) => setTypeFilter(value as RequestFilter)}>
          <SelectTrigger aria-label="Filter by request type"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All request types</SelectItem>
            <SelectItem value="mpa_boundary">MPA boundary updates</SelectItem>
            <SelectItem value="mpa">MPA lifecycle</SelectItem>
            <SelectItem value="mpa_component">Component lifecycle</SelectItem>
            <SelectItem value="other">Other / unsupported</SelectItem>
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as StatusFilter)}>
          <SelectTrigger aria-label="Filter by request status"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="approved">Approved</SelectItem>
            <SelectItem value="rejected">Rejected</SelectItem>
          </SelectContent>
        </Select>
      </CardContent></Card>

      <Card>
        <CardHeader><CardTitle>Requests</CardTitle><CardDescription>{visibleRequests.length} backend request{visibleRequests.length === 1 ? "" : "s"} in this view. Pending items retain backend ordering.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          {listLoading && <p className="text-sm text-slate-600" role="status">Loading backend approval requests…</p>}
          {!listLoading && !listError && visibleRequests.length === 0 && (
            <div className="py-10 text-center">
              <Clock className="mx-auto h-10 w-10 text-slate-400" />
              <p className="mt-3 text-sm text-slate-600">{statusFilter === "pending" && typeFilter === "all" && !search.trim() ? "No pending requests." : "No requests match the selected filters."}</p>
            </div>
          )}
          {visibleRequests.map((request) => {
            const canDecide = canDecideApprovalRequest(request, isAdmin);
            const isUnsupported = request.status === "pending" && !canDecideApprovalRequest(request, true);
            return <div key={request.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 p-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-medium text-slate-950">{requestTitle(request)}</h3>
                  <Badge variant="outline">{requestTypeLabel(request.requestType)}</Badge>
                  <Badge variant={request.status === "approved" ? "default" : request.status === "rejected" ? "destructive" : "secondary"}>{request.status}</Badge>
                  <Badge variant="outline">{request.action}</Badge>
                  {isUnsupported && <Badge variant="destructive">Unsupported action</Badge>}
                </div>
                <p className="mt-1 text-sm text-slate-600">By {request.requesterName} · {displayDate(request.submittedAt)}</p>
                {request.reason && <p className="mt-1 max-w-3xl truncate text-xs text-slate-500">{request.reason}</p>}
              </div>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => setSelectedId(request.id)}>Review details</Button>
                {canDecide && request.requestType !== "mpa_boundary" && <>
                  <Button type="button" size="sm" onClick={() => { setSelectedId(request.id); openDecision("approve"); }}>
                    <CheckCircle2 className="mr-1 h-4 w-4" />Approve
                  </Button>
                  <Button type="button" size="sm" variant="destructive" onClick={() => { setSelectedId(request.id); openDecision("reject"); }}>
                    <XCircle className="mr-1 h-4 w-4" />Reject
                  </Button>
                </>}
                {canDecide && request.requestType === "mpa_boundary" && (
                  <span className="text-xs text-slate-600">Review the submitted map before deciding</span>
                )}
                {request.status === "pending" && isUnsupported && <span className="text-xs text-amber-800">Not supported</span>}
              </div>
            </div>;
          })}
        </CardContent>
      </Card>

      <Dialog open={selectedId !== null} onOpenChange={(open) => {
        if (!open) { setSelectedId(null); clearDetail(); }
      }}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Backend approval request</DialogTitle>
            <DialogDescription>Request snapshots and boundary details are loaded from the backend.</DialogDescription>
          </DialogHeader>
          {detailLoading && <p role="status" className="text-sm text-slate-600">Loading request details…</p>}
          {detailError && <p role="alert" className="text-sm text-red-700">Request details unavailable: {detailError}</p>}
          {selectedRequest && <RequestDetail request={selectedRequest} />}
          {selectedSummary?.status === "pending" && selectedSummary.requestType === "ordinance" && (
            <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">Ordinance approval is not supported. This legacy request cannot be approved or rejected in this workflow.</p>
          )}
          {selectedSummary && canDecideApprovalRequest(selectedSummary, isAdmin) && selectedRequest && (
            <DialogFooter className="gap-2">
              <Button type="button" onClick={() => openDecision("approve")} disabled={decisionBusy || Boolean(decisionDialog)}>
                {selectedSummary.requestType === "mpa_boundary" ? "Approve Boundary" : "Approve"}
              </Button>
              <Button type="button" variant="destructive" onClick={() => openDecision("reject")} disabled={decisionBusy || Boolean(decisionDialog)}>Reject</Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={decisionDialog !== null} onOpenChange={(open) => !open && !decisionBusy && setDecisionDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{decisionDialog === "approve"
              ? selectedRequest?.requestType === "mpa_boundary" ? "Approve Boundary" : "Approve request"
              : "Reject request"}</DialogTitle>
            <DialogDescription>{decisionDialog === "approve" ? "The backend transaction will apply the supported domain change." : "A rejection reason is required and will be stored by the backend."}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="approval-decision-note">{decisionDialog === "reject" ? "Rejection reason" : selectedRequest?.requestType === "mpa_boundary" ? "Verification note (optional)" : "Decision note (optional)"}</Label>
            <Textarea id="approval-decision-note" value={decisionText} onChange={(event) => setDecisionText(event.target.value)} rows={4} maxLength={4000} />
          </div>
          {selectedRequest?.requestType === "mpa_boundary" && decisionDialog === "approve" && <p className="text-xs text-slate-500">The boundary source will be marked checked by this approval action.</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDecisionDialog(null)} disabled={decisionBusy}>Cancel</Button>
            <Button type="button" variant={decisionDialog === "reject" ? "destructive" : "default"} onClick={() => void confirmDecision()} disabled={decisionBusy || (decisionDialog === "reject" && !decisionText.trim())}>
              {decisionBusy
                ? "Saving…"
                : decisionDialog === "approve"
                  ? selectedRequest?.requestType === "mpa_boundary" ? "Confirm boundary approval" : "Confirm approval"
                  : "Confirm rejection"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
