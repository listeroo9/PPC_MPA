import { useId } from "react";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { lifecycleDialogCopy, MAX_LIFECYCLE_REASON } from "../../lib/lifecycleDialogCopy";
import type { WorkspaceLifecycleKind } from "../../lib/workspaceActions";

export interface LifecycleDialogTarget {
  kind: WorkspaceLifecycleKind;
  /** The MPA or component being changed. */
  name: string;
  /** The owning MPA, shown for a component. */
  mpaName?: string;
}

/**
 * The MPA and component lifecycle dialog (Phase 2E-H). Presentational: MapEditor owns the state and the calls. An Admin confirms a direct
 * change; Staff submit an approval request. The affected record, what the action does to the public map and Researcher API, the reason
 * field and, when the server asks for it, the public-visibility acknowledgement are all in this one dialog (never stacked).
 */
export function LifecycleActionDialog({
  target,
  direct,
  reason,
  onReasonChange,
  busy,
  error,
  visibility,
  acknowledged,
  onAcknowledgedChange,
  onConfirm,
  onCancel,
}: {
  target: LifecycleDialogTarget | null;
  direct: boolean;
  reason: string;
  onReasonChange: (value: string) => void;
  busy: boolean;
  error: string | null;
  /** Set when the server says this change removes the MPA from the public map and needs an explicit acknowledgement. */
  visibility: { message: string } | null;
  acknowledged: boolean;
  onAcknowledgedChange: (value: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const copy = lifecycleDialogCopy(target?.kind ?? "mpa-archive", direct);
  const isMpa = target?.kind === "mpa-archive" || target?.kind === "mpa-reactivate";
  const reasonId = `${id}-reason`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const visibilityId = `${id}-visibility`;
  const blockedByAcknowledgement = Boolean(visibility) && !acknowledged;

  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
      <DialogContent size="sm" closeButtonDisabled={busy} onCloseButtonClick={() => { if (!busy) onCancel(); }}>
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.summary}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="rounded-md border border-line bg-surface-raised px-3 py-2" data-testid="lifecycle-target">
            <p className="text-xs font-semibold uppercase tracking-wide text-fg-secondary">{isMpa ? "MPA" : "Component"}</p>
            <p className="text-sm font-medium text-fg">{target?.name}</p>
            {!isMpa && target?.mpaName && <p className="text-xs text-fg-secondary">In {target.mpaName}</p>}
          </div>

          <ul className="list-disc space-y-1.5 pl-5 text-sm text-fg-secondary" aria-label={direct ? "What this does" : "What happens if approved"}>
            {copy.effects.map((effect) => <li key={effect}>{effect}</li>)}
          </ul>

          {visibility && (
            <div id={visibilityId} role="alert" className="space-y-3 rounded-md border border-warning-line bg-warning-bg p-3 text-sm text-fg">
              <p className="font-semibold text-warning">This removes the MPA from the public map</p>
              <p>{visibility.message}</p>
              <div className="flex items-start gap-2">
                <Checkbox
                  id={`${id}-ack`}
                  checked={acknowledged}
                  disabled={busy}
                  onCheckedChange={(checked) => onAcknowledgedChange(checked === true)}
                  aria-describedby={visibilityId}
                />
                <Label htmlFor={`${id}-ack`} className="leading-snug">I understand and want to remove this MPA from the public map.</Label>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor={reasonId}>{copy.reasonLabel}</Label>
            <Textarea
              id={reasonId}
              value={reason}
              rows={3}
              maxLength={MAX_LIFECYCLE_REASON}
              disabled={busy}
              required={copy.reasonRequired}
              aria-required={copy.reasonRequired}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${hintId} ${errorId}` : hintId}
              onChange={(event) => onReasonChange(event.target.value)}
            />
            <p id={hintId} className="text-xs text-fg-secondary">{copy.reasonHint}</p>
            {error && <p id={errorId} role="alert" className="text-sm text-danger">{error}</p>}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Button>
          <Button
            type="button"
            variant={copy.destructive ? "destructive" : "default"}
            disabled={busy || blockedByAcknowledgement}
            aria-busy={busy || undefined}
            onClick={onConfirm}
          >
            {busy ? copy.busyLabel : copy.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
