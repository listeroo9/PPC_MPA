import { useRef } from "react";

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "./ui/alert-dialog";

interface DiscardChangesDialogProps {
  open: boolean;
  /** Keep Editing, Escape and the backdrop: the form underneath stays open with everything typed. */
  onKeepEditing: () => void;
  /** Close the form without submitting anything. */
  onDiscard: () => void;
  description?: string;
  discardLabel?: string;
}

/**
 * The "Discard unsaved changes?" confirmation shown above a dialog form (same wording and buttons as the MPA record and ordinance editors).
 * Keep Editing hands focus back to what had it; Discard does not, because the form is closing and its own opener takes focus.
 */
export function DiscardChangesDialog({ open, onKeepEditing, onDiscard, description = "Your edits have not been saved.", discardLabel = "Discard Changes" }: DiscardChangesDialogProps) {
  const discarding = useRef(false);
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) onKeepEditing(); }}>
      <AlertDialogContent onCloseAutoFocus={(event) => {
        if (discarding.current) { discarding.current = false; event.preventDefault(); }
      }}>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep Editing</AlertDialogCancel>
          <AlertDialogAction
            className="bg-danger-solid text-danger-solid-fg hover:!bg-danger-solid/90 hover:!text-danger-solid-fg"
            onClick={(event) => { event.preventDefault(); discarding.current = true; onDiscard(); }}
          >
            {discardLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
