import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { CheckCircle2, Clock, RefreshCw, XCircle } from "lucide-react";
import L from "leaflet";
import type { MultiPolygon } from "geojson";
import "leaflet/dist/leaflet.css";
import { toast } from "sonner";
import { ApiError } from "../api/errors.ts";
import type { ApprovalRequestDetail, ApprovalRequestSummary, ApprovalRequestType, ApprovalStatus } from "../api/approvals.ts";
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
    // Leaflet writes colours into SVG attributes, where var() does not resolve, so read the semantic token's value.
    const proposed = getComputedStyle(document.documentElement).getPropertyValue("--warning").trim() || "currentColor";
    const layer = L.geoJSON(geometry, {
      style: { color: proposed, fillColor: proposed, fillOpacity: 0.25, weight: 3, dashArray: "7 5" },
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
        <h4 className="font-semibold text-fg">Submitted Boundary</h4>
        <Badge variant="neutral">Status: {boundaryStatusLabel(status)}</Badge>
        <span className="text-xs text-fg-muted">Read-only review preview</span>
      </div>
      {mapError
        ? <InlineAlert tone="warning" role="alert"><p>{mapError}</p></InlineAlert>
        : <div ref={mapElement} className="h-56 w-full rounded-md border border-line bg-surface-raised" />}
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

function DetailItem({ label, children }: { label: string; children: ReactNode }) {
  return <p><span className="text-fg-muted">{label}:</span> {children}</p>;
}

function RequestDetail({ request }: { request: ApprovalRequestDetail }) {
  const previous = snapshotFields(request.previousSnapshot);
  const approved = snapshotFields(request.approvedSnapshot);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="neutral">{requestTypeLabel(request.requestType)}</Badge>
        <StatusBadge status={request.status} />
        <Badge variant="neutral">{request.action}</Badge>
      </div>
      <div>
        <h3 className="font-semibold text-fg">{requestTitle(request)}</h3>
        <p className="text-sm text-fg-secondary">Submitted by {request.requesterName} · {displayDate(request.submittedAt)}</p>
        <p className="break-all text-xs text-fg-muted">Request ID: {request.id}</p>
      </div>
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        <DetailItem label="MPA">{request.targetMpaName || "Unavailable"}{request.targetMpaId ? ` (${request.targetMpaId})` : ""}</DetailItem>
        {request.targetSpatialComponentId && <DetailItem label="Component">{request.targetComponentName || "Unavailable"} ({request.targetSpatialComponentId})</DetailItem>}
        {request.targetBoundaryVersionId && <DetailItem label="Boundary version">{request.targetBoundaryVersionId}</DetailItem>}
        {request.targetBoundary && <>
          <DetailItem label="Boundary lifecycle">{boundaryStatusLabel(request.targetBoundary.status)}</DetailItem>
          <DetailItem label="Verification">{verificationStatusLabel(request.targetBoundary.verificationStatus)}</DetailItem>
          <DetailItem label="Declared area">{request.targetBoundary.declaredAreaHa ? `${request.targetBoundary.declaredAreaHa} ha` : "Not recorded"}</DetailItem>
          <DetailItem label="Calculated recorded boundary area">{request.targetBoundary.calculatedAreaHa == null ? "Not available" : `${request.targetBoundary.calculatedAreaHa.toLocaleString(undefined, { maximumFractionDigits: 3 })} ha`}</DetailItem>
          <DetailItem label="Coordinate source">{coordinateSourceLabel(request.targetBoundary.coordinateSource)}</DetailItem>
          {request.targetBoundary.effectiveDate && <DetailItem label="Effective date">{request.targetBoundary.effectiveDate}</DetailItem>}
          {request.targetBoundary.geometry && <BoundaryApprovalPreview geometry={request.targetBoundary.geometry} status={request.targetBoundary.status} />}
        </>}
        {request.reviewerName && <DetailItem label="Reviewer">{request.reviewerName}</DetailItem>}
        {request.reviewedAt && <DetailItem label="Reviewed">{displayDate(request.reviewedAt)}</DetailItem>}
      </div>
      <div className="rounded-md border border-line bg-surface-raised p-3 text-sm">
        <p className="font-medium text-fg">Request reason</p>
        <p className="mt-1 whitespace-pre-wrap text-fg-secondary">{request.reason || "No reason was provided."}</p>
      </div>
      {request.requestType === "mpa_boundary" && hasProposedFields(request.proposedPayload) && (
        <InlineAlert tone="warning"><p>The backend returned additional proposed fields that are not part of the supported boundary approval contract.</p></InlineAlert>
      )}
      {previous.length > 0 && <Snapshot title="Previous backend snapshot" fields={previous} />}
      {approved.length > 0 && <Snapshot title="Approved backend snapshot" fields={approved} />}
      {request.status === "rejected" && request.rejectionReason && (
        <InlineAlert tone="danger">
          <p className="font-semibold">Rejection reason</p>
          <p className="whitespace-pre-wrap">{request.rejectionReason}</p>
        </InlineAlert>
      )}
      {request.decisionNote && request.status !== "rejected" && (
        <p className="rounded-md bg-surface-raised p-3 text-sm text-fg-secondary">Decision note: {request.decisionNote}</p>
      )}
    </div>
  );
}

function Snapshot({ title, fields }: { title: string; fields: Array<[string, string]> }) {
  return (
    <div className="rounded-md border border-line p-3">
      <h4 className="text-sm font-semibold text-fg">{title}</h4>
      <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
        {fields.map(([name, value]) => (
          <div key={name}><dt className="capitalize text-fg-muted">{name}</dt><dd className="break-words font-medium text-fg">{value}</dd></div>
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
  const [decisionError, setDecisionError] = useState<string | null>(null);

  const pendingRequests = useMemo(() => getPendingApprovalRequests(requests), [requests]);
  const pendingBoundaryCount = getPendingApprovalCountByType(requests, "mpa_boundary");
  const pendingMpaCount = getPendingApprovalCountByType(requests, "mpa");
  const pendingComponentCount = getPendingApprovalCountByType(requests, "mpa_component");
  const reveal = useLoadReveal(listLoading);
  const visibleRequests = useMemo(() => {
    return filterApprovalRequests(requests, statusFilter, typeFilter, search);
  }, [requests, search, statusFilter, typeFilter]);
  const selectedSummary = requests.find((request) => request.id === selectedId);
  const selectedRequest = detail?.id === selectedId ? detail : null;
  const decisionBusy = Boolean(decidingRequestId);
  const filtersActive = typeFilter !== "all" || statusFilter !== "pending" || search.trim() !== "";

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
    setDecisionError(null);
    setDecisionDialog(decision);
  };

  const confirmDecision = async () => {
    if (!selectedId || !decisionDialog || decisionBusy) return;
    if (decisionDialog === "reject" && !decisionText.trim()) {
      setDecisionError("A rejection reason is required.");
      return;
    }
    setDecisionError(null);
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
      // A failed decision stays visible in the dialog (not toast-only); the toast also covers the case where the request closed.
      setDecisionError(message);
      toast.error(message);
      if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
        setSelectedId(null);
        clearDetail();
      }
    }
  };

  const figure = (value: number) => (listError ? "Unavailable" : listLoading ? "…" : value);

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
      />

      {listError && (
        <InlineAlert tone="danger" role="alert" motion="enter">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>Backend approvals could not be loaded: {listError}</p>
            <Button size="sm" variant="secondary" onClick={() => void refreshRequests()}>Retry</Button>
          </div>
        </InlineAlert>
      )}

      <StatStrip label="Pending requests by type">
        <Stat label="Total pending" value={figure(pendingCount)} tone="warning" />
        <Stat label="Boundary updates" value={figure(pendingBoundaryCount)} />
        <Stat label="MPA lifecycle" value={figure(pendingMpaCount)} />
        <Stat label="Component lifecycle" value={figure(pendingComponentCount)} />
      </StatStrip>

      {pendingRequests.some((request) => request.requestType === "ordinance") && (
        <InlineAlert tone="warning" role="status">
          <p>The backend returned legacy ordinance approval requests, but ordinance approvals are not supported by the current transaction workflow. They remain visible and cannot be decided here.</p>
        </InlineAlert>
      )}

      <FilterBar
        search={{ label: "Search approval requests", placeholder: "Search request, MPA, component, or requester", value: search, onChange: setSearch }}
        resetVisible={filtersActive}
        onReset={() => { setSearch(""); setTypeFilter("all"); setStatusFilter("pending"); }}
      >
        <Select value={typeFilter} onValueChange={(value) => setTypeFilter(value as RequestFilter)}>
          <SelectTrigger aria-label="Filter by request type" className="w-full sm:w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All request types</SelectItem>
            <SelectItem value="mpa_boundary">MPA boundary updates</SelectItem>
            <SelectItem value="mpa">MPA lifecycle</SelectItem>
            <SelectItem value="mpa_component">Component lifecycle</SelectItem>
            <SelectItem value="other">Other / unsupported</SelectItem>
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
            const decidable = canDecide && request.requestType !== "mpa_boundary";
            return (
              <li key={request.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-medium text-fg">{requestTitle(request)}</h3>
                    <StatusBadge status={request.status} />
                    <Badge variant="neutral">{requestTypeLabel(request.requestType)}</Badge>
                    <Badge variant="neutral">{request.action}</Badge>
                    {isUnsupported && <Badge variant="danger">Unsupported action</Badge>}
                  </div>
                  <p className="text-sm text-fg-secondary">By {request.requesterName} · {displayDate(request.submittedAt)}</p>
                  {request.reason && <p className="max-w-3xl truncate text-sm text-fg-muted">{request.reason}</p>}
                  {canDecide && request.requestType === "mpa_boundary" && <p className="text-sm text-fg-muted">Review the submitted map before deciding</p>}
                  {request.status === "pending" && isUnsupported && <p className="text-sm text-warning">Not supported</p>}
                </div>
                <RowActions
                  subject={requestTitle(request)}
                  primary={<Button type="button" size="sm" variant="secondary" onClick={() => setSelectedId(request.id)}>Review details</Button>}
                  items={decidable ? [
                    { label: "Approve", icon: CheckCircle2, onSelect: () => { setSelectedId(request.id); openDecision("approve"); } },
                    { label: "Reject", icon: XCircle, onSelect: () => { setSelectedId(request.id); openDecision("reject"); } },
                  ] : []}
                />
              </li>
            );
          })}
        </ul>
      </Section>

      <Dialog open={selectedId !== null} onOpenChange={(open) => {
        if (!open) { setSelectedId(null); clearDetail(); }
      }}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>Backend approval request</DialogTitle>
            <DialogDescription>Request snapshots and boundary details are loaded from the backend.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {detailLoading && (
              <div role="status" aria-label="Loading request details" className="space-y-3">
                <Skeleton className="h-5 w-1/2" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-24 w-full" />
              </div>
            )}
            {detailError && <InlineAlert tone="danger" role="alert" motion="enter"><p>Request details unavailable: {detailError}</p></InlineAlert>}
            {selectedRequest && <RequestDetail request={selectedRequest} />}
            {selectedSummary?.status === "pending" && selectedSummary.requestType === "ordinance" && (
              <InlineAlert tone="warning"><p>Ordinance approval is not supported. This legacy request cannot be approved or rejected in this workflow.</p></InlineAlert>
            )}
          </DialogBody>
          {selectedSummary && canDecideApprovalRequest(selectedSummary, isAdmin) && selectedRequest && (
            <DialogFooter className="gap-2">
              {/* Reject only OPENS the decision dialog (a required reason, Cancel, and a red confirm), so it is an attention-level secondary action; the red button is the confirmation. */}
              <Button type="button" variant="secondary" onClick={() => openDecision("reject")} disabled={decisionBusy || Boolean(decisionDialog)}><XCircle aria-hidden="true" />Reject</Button>
              <Button type="button" onClick={() => openDecision("approve")} disabled={decisionBusy || Boolean(decisionDialog)}>
                {selectedSummary.requestType === "mpa_boundary" ? "Approve Boundary" : "Approve"}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={decisionDialog !== null} onOpenChange={(open) => !open && !decisionBusy && setDecisionDialog(null)}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{decisionDialog === "approve"
              ? selectedRequest?.requestType === "mpa_boundary" ? "Approve Boundary" : "Approve request"
              : "Reject request"}</DialogTitle>
            <DialogDescription>{decisionDialog === "approve" ? "The backend transaction will apply the supported domain change." : "A rejection reason is required and will be stored by the backend."}</DialogDescription>
          </DialogHeader>
          <DialogBody>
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
            {decisionError && <InlineAlert tone="danger" role="alert" motion="enter"><p>{decisionError}</p></InlineAlert>}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setDecisionDialog(null)} disabled={decisionBusy}>Cancel</Button>
            <Button type="button" variant={decisionDialog === "reject" ? "destructive" : "default"} loading={decisionBusy} onClick={() => void confirmDecision()} disabled={decisionBusy || (decisionDialog === "reject" && !decisionText.trim())}>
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
