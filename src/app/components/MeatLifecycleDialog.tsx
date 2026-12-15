import { useEffect, useState } from "react";

import { getApiErrorMessage } from "../api/errors";
import type { MeatAssessment } from "../lib/meatAssessment";
import { Field } from "./ds/Field";
import { InlineAlert } from "./ds/InlineAlert";
import { StatusBadge } from "./ds/StatusBadge";
import { useGuidedValidation } from "./ds/useGuidedValidation";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "./ui/alert-dialog";
import { Textarea } from "./ui/textarea";

export type MeatLifecycleAction = "deactivate" | "reactivate";

/** Mirrors the backend limit (lifecycle_commands.MAX_REASON_LENGTH). */
export const MEAT_LIFECYCLE_REASON_MAX = 4000;

const REASON_ID = "meat-lifecycle-reason";

const COPY: Record<MeatLifecycleAction, { title: string; confirm: string; busy: string; label: string; placeholder: string; effects: string[] }> = {
  deactivate: {
    title: "Deactivate MEAT assessment?",
    confirm: "Deactivate Assessment",
    busy: "Deactivating…",
    label: "Reason for deactivation",
    placeholder: "For example: duplicate of another assessment, submitted by mistake, or created for system testing.",
    effects: [
      "The assessment is kept with its responses, review information and history. Nothing is deleted.",
      "Its workflow status stays the same. It can no longer be edited, submitted, reviewed or returned while inactive.",
      "It is removed from recognized results: the public and staff map colouring, the dashboards, Analytics & Reports and their exports, and the Researcher API.",
      "If it was the MPA's latest reviewed assessment, the next active reviewed assessment becomes the recognized result. With none left, the MPA shows no reviewed assessment.",
      "The Staff member who created it is notified, and the action is recorded in the audit log.",
    ],
  },
  reactivate: {
    title: "Reactivate MEAT assessment?",
    confirm: "Reactivate Assessment",
    busy: "Reactivating…",
    label: "Reason for reactivation",
    placeholder: "For example: deactivated in error.",
    effects: [
      "The assessment returns with its original workflow status. It is not re-reviewed, and a Submitted assessment goes back to the review queue.",
      "A reactivated Reviewed assessment becomes eligible for recognized results again, subject to the usual MPA and publication rules. It may replace the MPA's current result if it is the latest reviewed assessment.",
      "The Staff member who created it is notified, and the action is recorded in the audit log.",
    ],
  },
};

interface MeatLifecycleDialogProps {
  /** The assessment and the action to confirm; null closes the dialog. */
  target: { assessment: MeatAssessment; action: MeatLifecycleAction } | null;
  onCancel: () => void;
  /** Performs the request. A rejection keeps the dialog open with the error. */
  onConfirm: (assessment: MeatAssessment, action: MeatLifecycleAction, reason: string) => Promise<void>;
}

/** Admin confirmation for deactivating or reactivating a MEAT assessment. The reason is mandatory for both actions. */
export function MeatLifecycleDialog({ target, onCancel, onConfirm }: MeatLifecycleDialogProps) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const action = target?.action ?? "deactivate";
  const copy = COPY[action];
  const trimmed = reason.trim();
  const errors = {
    [REASON_ID]: !trimmed
      ? `Enter a reason before you ${action} this assessment.`
      : trimmed.length > MEAT_LIFECYCLE_REASON_MAX ? `Keep the reason to ${MEAT_LIFECYCLE_REASON_MAX} characters or fewer.` : "",
  };
  const guided = useGuidedValidation<HTMLDivElement>(errors);
  const resetGuided = guided.reset;

  const targetKey = target ? `${target.assessment.id}:${target.action}` : "";
  useEffect(() => {
    setReason("");
    setError(null);
    setBusy(false);
    resetGuided();
  }, [targetKey, resetGuided]);

  const confirm = async () => {
    if (!target || busy || !guided.check()) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(target.assessment, target.action, trimmed);
    } catch (caught) {
      setError(getApiErrorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={target !== null} onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
      <AlertDialogContent data-testid="meat-lifecycle-dialog" className="max-h-[85dvh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-sm text-fg-secondary">
              {target && (
                <p className="flex flex-wrap items-center gap-2 text-fg">
                  <span className="font-medium">{target.assessment.mpaName}</span>
                  <span>· evaluation date {target.assessment.assessmentDate}</span>
                  <StatusBadge status={target.assessment.status} />
                  <StatusBadge status={target.assessment.lifecycleStatus} />
                </p>
              )}
              <ul className="list-disc space-y-1 pl-5">
                {copy.effects.map((effect) => <li key={effect}>{effect}</li>)}
              </ul>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div ref={guided.rootRef}>
          <Field id={REASON_ID} label={copy.label} required error={guided.errorFor(REASON_ID)}>
            <Textarea
              id={REASON_ID}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={copy.placeholder}
              rows={3}
              maxLength={MEAT_LIFECYCLE_REASON_MAX + 1}
              aria-required="true"
              disabled={busy}
              {...guided.controlProps(REASON_ID)}
            />
          </Field>
        </div>
        {error && <InlineAlert tone="danger" role="alert" motion="enter">{error}</InlineAlert>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            className={action === "deactivate" ? "bg-danger-solid text-danger-solid-fg hover:!bg-danger-solid/90 hover:!text-danger-solid-fg" : undefined}
            onClick={(event) => { event.preventDefault(); void confirm(); }}
          >
            {busy ? copy.busy : copy.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
