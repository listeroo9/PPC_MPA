import { ExternalLink, FileText } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";

import type { MPA } from "../../data/mockData";
import { formatArea } from "../../lib/formatArea";
import { Button } from "../ui/button";
import { InlineAlert } from "../ds/InlineAlert";
import { StatusBadge } from "../ds/StatusBadge";
import { summarizeMpaBoundaries } from "./mpaBoundarySummary";

/**
 * Selection summary for the Map Editor. It never edits anything itself: the only action is to open the existing MPA record
 * (which hosts boundary drafts, Submit for approval and Admin Apply). Declared legal area and calculated GIS area are
 * always separate, differently labelled values.
 */
export function SpatialSelectionPanel({ mpa, isAdmin, onOpenRecord, children }: {
  mpa: MPA;
  isAdmin: boolean;
  onOpenRecord: () => void;
  children?: ReactNode;
}) {
  const summary = summarizeMpaBoundaries(mpa);
  const typeLabel = (mpa.managementType ?? mpa.type ?? "").replace(/-/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
  return (
    <div className="divide-y divide-line">
      <div className="space-y-3 p-4">
        <div className="space-y-1">
          <p className="break-words text-base font-semibold text-fg">{mpa.name}</p>
          <p className="text-xs text-fg-secondary">{typeLabel} · {mpa.barangay || mpa.locationDescription || "Location not recorded"}</p>
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <StatusBadge status={mpa.status} />
            {summary.hasCurrent && <StatusBadge status="current" label="Current boundary" />}
            {summary.hasPending && <StatusBadge status="pending" label="Submitted for approval" />}
            {summary.hasDraft && <StatusBadge status="draft" label="Draft boundary" />}
          </div>
        </div>
        <dl className="grid grid-cols-1 gap-3 text-sm">
          <div>
            <dt className="text-xs font-medium text-fg-secondary">Calculated GIS area</dt>
            <dd className="font-medium text-fg">
              {summary.calculatedAreaHa === undefined ? "Not available" : `${formatArea(summary.calculatedAreaHa)} ha`}
              <span className="block text-xs font-normal text-fg-muted">{summary.calculatedAreaLabel}</span>
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-fg-secondary">Declared legal area</dt>
            <dd className="font-medium text-fg">
              {mpa.declaredAreaHa === undefined ? "Not recorded" : `${formatArea(mpa.declaredAreaHa)} ha`}
              <span className="block text-xs font-normal text-fg-muted">Stated in the ordinance; not derived from the map.</span>
            </dd>
          </div>
        </dl>
        {summary.hasPending && (
          isAdmin ? (
            <InlineAlert tone="info" role="status">
              <p className="font-medium">A boundary submission is awaiting review.</p>
              <Link to="/dashboard/admin-approvals" className="inline-flex items-center gap-1 text-link underline-offset-4 hover:underline">
                Open Admin Approvals <ExternalLink className="size-3.5" aria-hidden="true" />
              </Link>
            </InlineAlert>
          ) : (
            <InlineAlert tone="info" role="status">Waiting for Admin review. Staff cannot approve boundaries.</InlineAlert>
          )
        )}
        <Button type="button" className="w-full" onClick={onOpenRecord}>
          <FileText aria-hidden="true" />
          Open MPA record
        </Button>
        <p className="text-xs text-fg-secondary">
          {isAdmin
            ? "Admin: Save Draft, or Apply Boundary (Current and Verified, audited). Staff submissions are approved in Admin Approvals."
            : "Staff: Save Draft, then Submit for Review. An Admin approves it; only then does it become Current."}
        </p>
      </div>
      {children}
    </div>
  );
}
