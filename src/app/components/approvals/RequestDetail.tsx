import type { ReactNode } from "react";
import type { ApprovalRequestDetail } from "../../api/approvals.ts";
import { Badge } from "../ui/badge";
import { InlineAlert } from "../ds/InlineAlert";
import { StatusBadge } from "../ds/StatusBadge";
import { boundaryStatusLabel, verificationStatusLabel } from "../../lib/boundaryStatusLabels.ts";
import { formatArea } from "../../lib/formatArea.ts";
import { actionLabel, operationLabel, requestReasonFor, requestTitle } from "../../lib/approvalReview.ts";
import { ProposalReview } from "./ProposalReview";

export function isProposal(request: Pick<ApprovalRequestDetail, "requestType" | "action">): boolean {
  return request.requestType !== "mpa_boundary"
    && (request.action === "create" || request.action === "update"
      || (request.requestType === "ordinance" && (request.action === "amend" || request.action === "replace" || request.action === "repeal")));
}

export function displayDate(value: string): string {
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
  return <p className="min-w-0 break-words"><span className="text-fg-muted">{label}:</span> {children}</p>;
}

export function RequestDetail({ request, audience = "admin" }: { request: ApprovalRequestDetail; audience?: "admin" | "staff" }) {
  const proposal = isProposal(request);
  const staff = audience === "staff";
  // Raw key/value snapshots (internal ids, reviewer ids) are an Admin audit aid; Staff see the reviewed projection only.
  const previous = proposal || staff ? [] : snapshotFields(request.previousSnapshot);
  const approved = proposal || staff ? [] : snapshotFields(request.approvedSnapshot);
  const comparesToSnapshot = proposal && request.action !== "create";
  const snapshotMissing = staff && comparesToSnapshot && (request.previousSnapshot === null || request.previousSnapshot === undefined);
  const creates = request.action === "create";
  const requestReason = requestReasonFor(request.reason, request.proposedPayload);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="neutral">{operationLabel(request.requestType, request.action)}</Badge>
        <StatusBadge status={request.status} />
        <Badge variant="neutral">{actionLabel(request.action)}</Badge>
      </div>
      <div>
        <h3 className="font-semibold text-fg">{requestTitle(request)}</h3>
        <p className="text-sm text-fg-secondary">{staff ? "Originally submitted" : `Submitted by ${request.requesterName} ·`} {displayDate(request.submittedAt)}</p>
        {!staff && <p className="break-all text-xs text-fg-muted">Request ID: {request.id}</p>}
      </div>
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        {request.requestType !== "ordinance" && (
          <DetailItem label="MPA">
            {request.targetMpaName || (request.requestType === "mpa" && creates ? "New MPA (not created yet)" : "Unavailable")}
            {!staff && request.targetMpaId ? ` (${request.targetMpaId})` : ""}
          </DetailItem>
        )}
        {request.requestType === "ordinance" && (
          <DetailItem label="Ordinance">
            {creates ? "New ordinance (not created yet)" : request.targetOrdinanceNumber ? `Ordinance ${request.targetOrdinanceNumber}` : request.targetOrdinanceId || "Unavailable"}
          </DetailItem>
        )}
        {request.targetSpatialComponentId && <DetailItem label="Component">{request.targetComponentName || "Unavailable"}{staff ? "" : ` (${request.targetSpatialComponentId})`}</DetailItem>}
        {!staff && request.targetBoundaryVersionId && <DetailItem label="Boundary version">{request.targetBoundaryVersionId}</DetailItem>}
        {request.targetBoundary && <>
          <DetailItem label="Boundary lifecycle">{boundaryStatusLabel(request.targetBoundary.status)}</DetailItem>
          <DetailItem label="Verification">{verificationStatusLabel(request.targetBoundary.verificationStatus)}</DetailItem>
          <DetailItem label="Declared area">{request.targetBoundary.declaredAreaHa ? `${request.targetBoundary.declaredAreaHa} ha` : "Not recorded"}</DetailItem>
          <DetailItem label="Calculated recorded boundary area">{request.targetBoundary.calculatedAreaHa == null || !Number.isFinite(request.targetBoundary.calculatedAreaHa) ? "Not available" : `${formatArea(request.targetBoundary.calculatedAreaHa)} ha`}</DetailItem>
          <DetailItem label="Coordinate source">{coordinateSourceLabel(request.targetBoundary.coordinateSource)}</DetailItem>
          {request.targetBoundary.effectiveDate && <DetailItem label="Effective date">{request.targetBoundary.effectiveDate}</DetailItem>}
        </>}
        {request.reviewerName && <DetailItem label="Decided by">{request.reviewerName}</DetailItem>}
        {request.reviewedAt && <DetailItem label="Decided">{displayDate(request.reviewedAt)}</DetailItem>}
        {!staff && request.status === "approved" && request.resultMpaId && <DetailItem label="Result MPA">{request.resultMpaId}</DetailItem>}
        {!staff && request.status === "approved" && request.resultSpatialComponentId && <DetailItem label="Result component">{request.resultSpatialComponentId}</DetailItem>}
        {!staff && request.status === "approved" && request.resultOrdinanceId && <DetailItem label="Result ordinance">{request.resultOrdinanceId}</DetailItem>}
      </div>
      <div className="rounded-md border border-line bg-surface-raised p-3 text-sm">
        <p className="font-medium text-fg">{staff ? "Your justification" : "Request reason"}</p>
        {requestReason
          ? <>
            <p className="mt-1 whitespace-pre-wrap text-fg-secondary">{requestReason.text}</p>
            {requestReason.source === "correction" && <p className="mt-1 text-xs text-fg-muted">{staff ? "Entered as the correction reason on your proposal." : "Supplied by Staff as the correction reason for this proposal."}</p>}
          </>
          : <p className="mt-1 whitespace-pre-wrap text-fg-secondary">No reason was provided.</p>}
      </div>
      {proposal && (staff || request.status !== "pending") && comparesToSnapshot && !snapshotMissing && (
        <p className="text-xs text-fg-secondary">
          {staff
            ? "\"Current\" below is the record as it was when you submitted this request, from the saved request snapshot. It is not the live record, which may have changed since."
            : "The comparison below uses the record as it was when the proposal was submitted."}
        </p>
      )}
      {snapshotMissing
        ? <InlineAlert tone="warning" role="status"><p>No saved snapshot of the record at submission is available for this request, so no before-and-after comparison is shown. The proposed values are listed as submitted.</p></InlineAlert>
        : <ProposalReview request={request} />}
      {snapshotMissing && (
        <div className="rounded-md border border-line p-3">
          <h4 className="text-sm font-semibold text-fg">Proposed values as submitted</h4>
          <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
            {snapshotFields(request.proposedPayload).map(([name, value]) => (
              <div key={name}><dt className="capitalize text-fg-muted">{name}</dt><dd className="break-words font-medium text-fg">{value}</dd></div>
            ))}
          </dl>
        </div>
      )}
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
      {staff && request.status === "pending" && (
        <InlineAlert tone="warning"><p>Awaiting Administrator review. Proposed changes are not official until approved.</p></InlineAlert>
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

