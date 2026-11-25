import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "./ui/alert-dialog";

interface LogoutConfirmDialogProps {
  open: boolean;
  /** A logout is running: both buttons are disabled and Escape is ignored (the request cannot be cancelled). */
  busy?: boolean;
  /** Cancel and Escape: nothing happens to the session. (An alert dialog ignores outside clicks, so a stray click cannot dismiss it either.) */
  onCancel: () => void;
  /** Log Out. The caller runs the EXISTING logout handler (once); this component never touches authentication itself. */
  onConfirm: () => void;
  /**
   * The control that should get focus back when the dialog closes without logging out. The Log out item itself unmounts when its menu
   * or drawer closes, so the dialog could not return focus to it and focus would fall to the page body.
   */
  returnFocusTo?: () => HTMLElement | null;
}

/**
 * "Are you sure you want to log out?" confirmation for the user-initiated Log out controls (account menu, mobile drawer, public-map menu).
 * Same pattern as DiscardChangesDialog: an AlertDialog, so initial focus is on Cancel and Escape means "stay signed in".
 * Forced sign-outs (session expiry, password change) never open it.
 */
export function LogoutConfirmDialog({ open, busy = false, onCancel, onConfirm, returnFocusTo }: LogoutConfirmDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next && !busy) onCancel(); }}>
      <AlertDialogContent
        data-testid="logout-confirm-dialog"
        onCloseAutoFocus={(event) => {
          const target = returnFocusTo?.();
          if (target?.isConnected) { event.preventDefault(); target.focus(); }
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Are you sure you want to log out?</AlertDialogTitle>
          <AlertDialogDescription>You will need to sign in again to access your account.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            aria-busy={busy || undefined}
            className="bg-danger-solid text-danger-solid-fg hover:!bg-danger-solid/90 hover:!text-danger-solid-fg"
            onClick={(event) => { event.preventDefault(); onConfirm(); }}
          >
            Log Out
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
