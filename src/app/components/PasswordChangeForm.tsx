import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { changeMyPassword } from "../api/identity";
import { getApiErrorMessage } from "../api/errors";
import { useAuth } from "../contexts/AuthContext";
import { PASSWORD_HINT, passwordProblems } from "../lib/passwordPolicy";
import { Button } from "./ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";
import { Label } from "./ui/label";
import { PasswordInput } from "./PasswordInput";
import { toast } from "sonner";

interface PasswordChangeFormProps {
  required?: boolean;
}

export function PasswordChangeForm({ required = false }: PasswordChangeFormProps) {
  const { clearLocalSession } = useAuth();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    const problems = passwordProblems(newPassword);
    if (problems.length > 0) {
      setError(problems.join(" "));
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError("New password confirmation does not match.");
      return;
    }

    setIsSaving(true);
    try {
      await changeMyPassword({
        currentPassword,
        newPassword,
        confirmNewPassword,
      });
      clearLocalSession();
      toast.success("Password changed. Log in again with your new password.");
      navigate("/login", { replace: true });
    } catch (requestError) {
      const message = getApiErrorMessage(requestError);
      setError(message);
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{required ? "Change temporary password" : "Change password"}</CardTitle>
        <CardDescription>
          {required
            ? "An administrator assigned a temporary password. Change it to continue."
            : "Enter your current password and choose a new password."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={submit}>
          <div className="space-y-2">
            <Label htmlFor="current-password">Current password<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
            <PasswordInput
              id="current-password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              visibilityButtonClassName={required
                ? "text-fg-secondary hover:bg-hover hover:text-fg"
                : undefined}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="new-password">New password<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
            <PasswordInput
              id="new-password"
              aria-describedby="new-password-hint"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              visibilityButtonClassName={required
                ? "text-fg-secondary hover:bg-hover hover:text-fg"
                : undefined}
              minLength={8}
              required
            />
            <p id="new-password-hint" className="text-xs text-fg-muted">{PASSWORD_HINT}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirm-new-password">Confirm new password<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
            <PasswordInput
              id="confirm-new-password"
              autoComplete="new-password"
              value={confirmNewPassword}
              onChange={(event) => setConfirmNewPassword(event.target.value)}
              visibilityButtonClassName={required
                ? "text-fg-secondary hover:bg-hover hover:text-fg"
                : undefined}
              minLength={8}
              required
            />
          </div>
          {error && <p className="text-sm text-danger" role="alert">{error}</p>}
          <Button type="submit" disabled={isSaving}>
            {isSaving ? "Saving..." : "Change password"}
          </Button>
          <p className="text-xs text-fg-muted">
            Changing your password logs out all active sessions. Log in again when complete.
          </p>
        </form>
      </CardContent>
    </Card>
  );
}
