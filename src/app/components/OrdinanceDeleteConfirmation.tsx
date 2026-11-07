import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { ApiError, getApiErrorMessage } from "../api/errors.ts";
import {
  listOrdinances,
  type OrdinanceDeletionReason,
  type OrdinanceSummary,
} from "../api/ordinances.ts";
import type { Ordinance } from "../data/mockData";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Label } from "./ui/label";
import { PasswordInput } from "./PasswordInput";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

type OrdinanceDeleteConfirmationProps = {
  open: boolean;
  ordinance: Ordinance;
  reason: OrdinanceDeletionReason | "";
  onReasonChange: (reason: OrdinanceDeletionReason | "") => void;
  onOpenChange: (open: boolean) => void;
  onDelete: (
    currentPassword: string,
    reason: OrdinanceDeletionReason,
    mergeIntoOrdinanceId?: string,
  ) => Promise<void>;
  onDeleteBlocked: (reason: OrdinanceDeletionReason) => void;
};

type OrdinanceDeleteBlockedConfirmationProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBack: () => void;
  onContinue: () => void;
};

type OrdinanceForceDeleteConfirmationProps = {
  open: boolean;
  ordinance: Ordinance;
  reason: OrdinanceDeletionReason;
  onOpenChange: (open: boolean) => void;
  onForceDelete: (currentPassword: string) => Promise<void>;
};

const normalizeOrdinanceNumber = (value: string) => value.trim().toLocaleLowerCase().replace(/\s+/g, " ");

function isDependencyBlockedError(error: unknown): error is ApiError {
  return error instanceof ApiError
    && error.status === 409
    && (
      error.message.startsWith("This Ordinance cannot be deleted because it has ")
      || error.message === "The Ordinance has an unrecognized dependency and was not deleted."
    );
}

export function OrdinanceDeleteConfirmation({
  open,
  ordinance,
  reason: deleteReason,
  onReasonChange,
  onOpenChange,
  onDelete,
  onDeleteBlocked,
}: OrdinanceDeleteConfirmationProps) {
  const [deletePassword, setDeletePassword] = useState("");
  const [mergeTargetId, setMergeTargetId] = useState("none");
  const [mergeTargets, setMergeTargets] = useState<OrdinanceSummary[]>([]);
  const [mergeTargetError, setMergeTargetError] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!open) {
      setMergeTargets([]);
      setMergeTargetError("");
      return;
    }

    const controller = new AbortController();
    void listOrdinances({ search: ordinance.number }, controller.signal)
      .then(({ results }) => {
        if (controller.signal.aborted) return;
        const normalizedNumber = normalizeOrdinanceNumber(ordinance.number);
        setMergeTargets(results.filter((item) =>
          item.id !== ordinance.id
          && normalizeOrdinanceNumber(item.number) === normalizedNumber,
        ));
        setMergeTargetError("");
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        console.error("Unable to load same-number Ordinance records for safe deletion.", error);
        setMergeTargets([]);
        setMergeTargetError("Potential canonical records could not be checked. Try again before deleting linked data.");
      });
    return () => controller.abort();
  }, [open, ordinance.id, ordinance.number]);

  const closeConfirmation = () => {
    if (deleting) return;
    setDeletePassword("");
    setMergeTargetId("none");
    setDeleteError("");
    onOpenChange(false);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      closeConfirmation();
      return;
    }
    onOpenChange(true);
  };

  const confirmDeletion = async () => {
    if (!deletePassword || !deleteReason || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await onDelete(
        deletePassword,
        deleteReason,
        mergeTargetId === "none" ? undefined : mergeTargetId,
      );
      setDeletePassword("");
      setMergeTargetId("none");
    } catch (error) {
      const message = getApiErrorMessage(error);
      setDeletePassword("");
      if (isDependencyBlockedError(error) && deleteReason) {
        onDeleteBlocked(deleteReason);
        return;
      }
      setDeleteError(message);
      toast.error(`Ordinance could not be deleted: ${message}`);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent
        data-testid="ordinance-delete-confirmation"
        className="manual-mpa-modal manual-mpa-dark grid-cols-[minmax(0,1fr)] w-[min(90vw,40rem)] min-w-0 max-h-[85vh] overflow-x-hidden overflow-y-auto rounded-sm border border-slate-400 bg-white text-slate-900 shadow-2xl"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close delete confirmation"
          disabled={deleting}
          className="absolute right-3 top-3 text-slate-300 hover:!bg-slate-700 hover:!text-white"
          onClick={closeConfirmation}
        >
          <X aria-hidden="true" />
        </Button>
        <AlertDialogHeader className="min-w-0 pr-8">
          <AlertDialogTitle className="text-slate-100">Delete Ordinance {ordinance.number}?</AlertDialogTitle>
          <AlertDialogDescription className="min-w-0 space-y-2 break-words text-slate-700">
            <span className="block font-medium text-slate-900">{ordinance.title}</span>
            <span className="block">This permanently removes an erroneous/test database record. This is not the same as repealing an Ordinance.</span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="min-w-0 space-y-3">
          {mergeTargets.length > 0 && (
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="ordinance-delete-merge-target">Preserve links and provenance under an existing Ordinance (optional)</Label>
              <Select value={mergeTargetId} onValueChange={setMergeTargetId}>
                <SelectTrigger id="ordinance-delete-merge-target" className="min-w-0 *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:max-w-full *:data-[slot=select-value]:truncate">
                  <SelectValue className="block min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" />
                </SelectTrigger>
                <SelectContent className="z-[2420] w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-2rem)] border-slate-600 bg-slate-900 text-slate-100">
                  <SelectItem className="text-slate-100 focus:bg-slate-700 focus:text-white" value="none">Do not transfer; delete only if unreferenced</SelectItem>
                  {mergeTargets.map((candidate) => (
                    <SelectItem
                      className="min-w-0 max-w-full text-slate-100 focus:bg-slate-700 focus:text-white [&>span:last-child]:min-w-0 [&>span:last-child]:max-w-full [&>span:last-child]:overflow-hidden [&>span:last-child]:text-ellipsis [&>span:last-child]:whitespace-nowrap"
                      key={candidate.id}
                      value={candidate.id}
                    >
                      {candidate.number} — {candidate.title} ({candidate.issuingBody})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-slate-600">Choosing a same-number record explicitly transfers unambiguous associations, dates, source material, and spatial provenance. Conflicting aggregates, legal relationships, and approval history will block deletion.</p>
            </div>
          )}
          {mergeTargetError && <p role="alert" className="text-sm text-amber-800">{mergeTargetError}</p>}
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="ordinance-delete-reason">Reason</Label>
            <Select value={deleteReason} onValueChange={(value) => onReasonChange(value as OrdinanceDeletionReason)}>
              <SelectTrigger id="ordinance-delete-reason" className="min-w-0 *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:max-w-full *:data-[slot=select-value]:truncate">
                <SelectValue placeholder="Choose a reason" />
              </SelectTrigger>
              <SelectContent className="z-[2420] border-slate-600 bg-slate-900 text-slate-100">
                <SelectItem className="text-slate-100 focus:bg-slate-700 focus:text-white" value="erroneous">Erroneous record</SelectItem>
                <SelectItem className="text-slate-100 focus:bg-slate-700 focus:text-white" value="test">Test/development record</SelectItem>
                <SelectItem className="text-slate-100 focus:bg-slate-700 focus:text-white" value="duplicate">Duplicate registration</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="ordinance-delete-password">Current Admin password</Label>
            <PasswordInput
              id="ordinance-delete-password"
              autoComplete="current-password"
              visibilityLabel="Admin password"
              value={deletePassword}
              onChange={(event) => setDeletePassword(event.target.value)}
            />
          </div>
          {deleteError && <p role="alert" className="text-sm text-red-700">{deleteError}</p>}
        </div>
        <AlertDialogFooter className="min-w-0">
          <AlertDialogCancel
            disabled={deleting}
            className="border-slate-500 bg-slate-800 text-slate-100 hover:!bg-slate-700 hover:!text-white"
            onClick={(event) => {
              event.preventDefault();
              closeConfirmation();
            }}
          >
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={deleting || !deletePassword || !deleteReason}
            className="bg-red-700 text-white hover:!bg-red-600 hover:!text-white"
            onClick={(event) => { event.preventDefault(); void confirmDeletion(); }}
          >
            {deleting ? "Deleting…" : "Delete Ordinance"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function OrdinanceDeleteBlockedConfirmation({
  open,
  onOpenChange,
  onBack,
  onContinue,
}: OrdinanceDeleteBlockedConfirmationProps) {
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      onOpenChange(false);
      return;
    }
    onOpenChange(true);
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent
        data-testid="ordinance-delete-blocked-confirmation"
        className="manual-mpa-modal manual-mpa-dark grid-cols-[minmax(0,1fr)] w-[min(90vw,32rem)] min-w-0 rounded-sm border border-slate-400 bg-white text-slate-900 shadow-2xl"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close deletion blocked dialog"
          className="absolute right-3 top-3 text-slate-300 hover:!bg-slate-700 hover:!text-white"
          onClick={() => onOpenChange(false)}
        >
          <X aria-hidden="true" />
        </Button>
        <AlertDialogHeader className="min-w-0 pr-8">
          <AlertDialogTitle className="text-lg font-semibold tracking-tight text-slate-900">Deletion blocked</AlertDialogTitle>
          <AlertDialogDescription className="space-y-2 text-sm leading-6 text-slate-700">
            <span className="block">This Ordinance still has protected dependencies and cannot be deleted normally.</span>
            <span className="block">To permanently remove this erroneous/test record and its dependent development data, continue to Force Delete.</span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="min-w-0">
          <AlertDialogCancel
            className="border-slate-500 bg-slate-800 text-sm font-medium text-slate-100 hover:!bg-slate-700 hover:!text-white"
            onClick={(event) => {
              event.preventDefault();
              onBack();
            }}
          >
            Back
          </AlertDialogCancel>
          <AlertDialogAction
            className="bg-red-700 text-sm font-medium text-white hover:!bg-red-600 hover:!text-white"
            onClick={(event) => {
              event.preventDefault();
              onContinue();
            }}
          >
            Continue to Force Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function OrdinanceForceDeleteConfirmation({
  open,
  ordinance,
  reason,
  onOpenChange,
  onForceDelete,
}: OrdinanceForceDeleteConfirmationProps) {
  const [forceDeletePassword, setForceDeletePassword] = useState("");
  const [forceDeleteError, setForceDeleteError] = useState("");
  const [forceDeleteAcknowledged, setForceDeleteAcknowledged] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const closeConfirmation = () => {
    if (deleting) return;
    setForceDeletePassword("");
    setForceDeleteError("");
    setForceDeleteAcknowledged(false);
    onOpenChange(false);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      closeConfirmation();
      return;
    }
    onOpenChange(true);
  };

  const confirmForceDeletion = async () => {
    if (!forceDeletePassword || !forceDeleteAcknowledged || deleting) return;
    setDeleting(true);
    setForceDeleteError("");
    try {
      await onForceDelete(forceDeletePassword);
      setForceDeletePassword("");
      setForceDeleteAcknowledged(false);
    } catch (error) {
      const message = getApiErrorMessage(error);
      setForceDeletePassword("");
      setForceDeleteError(message);
      toast.error(`Force delete could not be completed: ${message}`);
    } finally {
      setDeleting(false);
    }
  };

  const affectedRecords = [
    "MPA associations",
    "legal dates and approval history",
    "reviewed source documents",
    "verified legal sections and rules",
    "declared areas and map references",
    "spatial sources and points",
    "component provenance and boundary-version provenance",
  ];

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent
        data-testid="ordinance-force-delete-confirmation"
        className="manual-mpa-modal manual-mpa-dark grid-cols-[minmax(0,1fr)] w-[min(90vw,40rem)] min-w-0 max-h-[85vh] overflow-x-hidden overflow-y-auto rounded-sm border border-slate-400 bg-white text-slate-900 shadow-2xl"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close force delete confirmation"
          disabled={deleting}
          className="absolute right-3 top-3 text-slate-300 hover:!bg-slate-700 hover:!text-white"
          onClick={closeConfirmation}
        >
          <X aria-hidden="true" />
        </Button>
        <AlertDialogHeader className="min-w-0 pr-8">
          <AlertDialogTitle className="text-lg font-semibold tracking-tight text-slate-900">Force Delete Ordinance {ordinance.number}?</AlertDialogTitle>
          <AlertDialogDescription className="min-w-0 space-y-2 break-words text-sm leading-6 text-slate-600">
            <span className="block text-base font-medium leading-6 text-slate-900">{ordinance.title}</span>
            <span className="block">This permanently removes the erroneous/test Ordinance and the dependent records owned by it. This is not the same as repealing a legal instrument.</span>
            <span className="block text-slate-700">Deletion reason: <span className="font-medium capitalize text-slate-800">{reason}</span></span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="min-w-0 space-y-3">
          <div
            className="rounded-md border p-3 text-sm leading-6"
            style={{
              backgroundColor: "#ffffff",
              borderColor: "#fca5a5",
              color: "#111827",
            }}
          >
            <p
              className="font-semibold"
              style={{
                color: "#dc2626",
              }}
            >
              The following dependencies may be removed or detached as part of this admin-only cleanup:
            </p>
            <ul
              className="mt-2 list-disc space-y-1 pl-5"
              style={{
                color: "#111827",
              }}
            >
              {affectedRecords.map((item) => (
                <li key={item} style={{ color: "#111827" }}>{item}</li>
              ))}
            </ul>
          </div>
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="ordinance-force-delete-password" className="text-sm font-medium text-slate-700">Current Admin password</Label>
            <PasswordInput
              id="ordinance-force-delete-password"
              autoComplete="current-password"
              visibilityLabel="Admin password"
              value={forceDeletePassword}
              onChange={(event) => setForceDeletePassword(event.target.value)}
            />
          </div>
          <label className="flex items-start gap-3 rounded-md border border-slate-300 bg-slate-50 p-3 text-sm leading-6 text-slate-700">
            <Checkbox
              checked={forceDeleteAcknowledged}
              onCheckedChange={(checked) => setForceDeleteAcknowledged(checked === true)}
              aria-label="I understand this permanently removes the selected Ordinance and its dependent development records"
            />
            <span>I understand this <span className="font-medium text-slate-800">permanently removes</span> the selected Ordinance and its dependent development records.</span>
          </label>
          {forceDeleteError && <p role="alert" className="text-sm text-red-700">{forceDeleteError}</p>}
        </div>
        <AlertDialogFooter className="min-w-0">
          <AlertDialogCancel
            disabled={deleting}
            className="border-slate-500 bg-slate-800 text-sm font-medium text-slate-100 hover:!bg-slate-700 hover:!text-white"
            onClick={(event) => {
              event.preventDefault();
              closeConfirmation();
            }}
          >
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={deleting || !forceDeletePassword || !forceDeleteAcknowledged}
            className="bg-red-700 text-sm font-medium text-white hover:!bg-red-600 hover:!text-white"
            onClick={(event) => { event.preventDefault(); void confirmForceDeletion(); }}
          >
            {deleting ? "Force deleting…" : "Force Delete Entire Record"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
