import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { LogoutConfirmDialog } from "../components/LogoutConfirmDialog";
import { PasswordChangeForm } from "../components/PasswordChangeForm";
import { Button } from "../components/ui/button";
import { useAuth } from "../contexts/AuthContext";

export function RequiredPasswordChange() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const loggingOut = useRef(false);
  const logoutButton = useRef<HTMLButtonElement>(null);

  /** Same handling as the account menus: one logout per confirmation, and an honest message when the server could not confirm it. */
  const confirmLogout = async () => {
    if (loggingOut.current) return;
    loggingOut.current = true;
    setLogoutBusy(true);
    try {
      await logout();
    } catch {
      toast.error("You were logged out on this device, but the server could not confirm session revocation.");
    } finally {
      navigate("/login", { replace: true });
    }
  };

  return (
    <main className="page-wash flex min-h-dvh items-center justify-center p-4 pb-[calc(1rem+var(--safe-bottom))] pt-[calc(1rem+var(--safe-top))] text-fg">
      <div className="w-full max-w-lg space-y-4">
        <p className="text-center text-sm font-semibold uppercase tracking-wide text-link">
          Account security
        </p>
        <PasswordChangeForm required />
        <div className="flex justify-center">
          <Button ref={logoutButton} type="button" variant="secondary" onClick={() => setLogoutOpen(true)}>Log out</Button>
        </div>
      </div>
      <LogoutConfirmDialog
        open={logoutOpen}
        busy={logoutBusy}
        onCancel={() => setLogoutOpen(false)}
        onConfirm={() => void confirmLogout()}
        returnFocusTo={() => logoutButton.current}
      />
    </main>
  );
}
