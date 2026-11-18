import { useEffect, useState } from "react";
import { getApprovalRequest, type ApprovalRequestDetail } from "../../api/approvals.ts";
import { ApiError, getApiErrorMessage } from "../../api/errors.ts";
import { Button } from "../ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { InlineAlert } from "../ds/InlineAlert";
import { Skeleton } from "../ui/skeleton";
import { RequestDetail } from "./RequestDetail";

const UNAVAILABLE = "This request is no longer available, or it does not belong to your account.";

/**
 * Read-only details of one of the signed-in Staff member's OWN requests. The backend only returns a request to its requester, so a request
 * that is missing, removed or someone else's is reported the same way. No decision controls are offered.
 */
export function StaffRequestDetailDialog({ requestId, onClose }: { requestId: string | null; onClose: () => void }) {
  const [detail, setDetail] = useState<ApprovalRequestDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setDetail(null);
    setError(null);
    if (!requestId) return;
    const controller = new AbortController();
    setLoading(true);
    getApprovalRequest(requestId, controller.signal)
      .then((response) => { if (!controller.signal.aborted) setDetail(response); })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(cause instanceof ApiError && (cause.status === 404 || cause.status === 403) ? UNAVAILABLE : getApiErrorMessage(cause));
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [requestId]);

  return (
    <Dialog open={requestId !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Request details</DialogTitle>
          <DialogDescription>Read-only. This is what you submitted and what the Administrator decided.</DialogDescription>
        </DialogHeader>
        <DialogBody tabIndex={0} role="region" aria-label="Request details">
          {loading && (
            <div role="status" aria-label="Loading request details" className="space-y-3">
              <Skeleton className="h-5 w-1/2" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-24 w-full" />
            </div>
          )}
          {error && <InlineAlert tone="danger" role="alert" motion="enter"><p>{error}</p></InlineAlert>}
          {detail && <RequestDetail request={detail} audience="staff" />}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
