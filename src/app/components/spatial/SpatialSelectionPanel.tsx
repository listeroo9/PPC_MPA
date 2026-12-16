import { ExternalLink, FileText } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";

import type { MPA } from "../../data/mockData";
import { Button } from "../ui/button";
import { InlineAlert } from "../ds/InlineAlert";
import { StatusBadge } from "../ds/StatusBadge";
import { summarizeMpaBoundaries } from "./mpaBoundarySummary";
import { SelectedMpaHeader } from "./SelectedMpaHeader";

/**
 * Selection summary for the Map Editor. It never edits anything itself: the only action is to open the existing MPA record
 * (which hosts boundary drafts, Submit for approval and Admin Apply). Its header is the shared selected-MPA header of every map, extended
 * with the operational lifecycle badges. Declared legal area and calculated GIS area are always separate, differently labelled values.
 */
export function SpatialSelectionPanel({ mpa, isAdmin, onOpenRecord, actions, children }: {
  mpa: MPA;
  isAdmin: boolean;
  onOpenRecord: () => void;
  /** Zoom / dismiss controls, as on the other maps. */
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const summary = summarizeMpaBoundaries(mpa);
  return (
    <div className="divide-y divide-line">
      <SelectedMpaHeader
        mpa={mpa}
        actions={actions}
        badges={(
          <>
            <StatusBadge status={mpa.status} />
            {summary.hasCurrent && <StatusBadge status="current" label="Current boundary" />}
            {summary.hasPending && <StatusBadge status="pending" label="Submitted for approval" />}
            {summary.hasDraft && <StatusBadge status="draft" label="Draft boundary" />}
          </>
        )}
        calculatedAreaHa={summary.calculatedAreaHa}
        calculatedAreaLabel={summary.calculatedAreaKind === "estimate" ? "Estimated GIS area" : "Calculated GIS area"}
        calculatedAreaNote={summary.calculatedAreaLabel}
        declaredArea="always"
      >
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
      </SelectedMpaHeader>
      {children}
    </div>
  );
}
