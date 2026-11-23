import { ShieldCheck } from "lucide-react";
import { InlineAlert } from "./ds/InlineAlert";
import { PasswordInput } from "./PasswordInput";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

/**
 * The Protected Authority check shown inside an account dialog ONLY when the chosen action needs it. Holders enter their password
 * and the 6 digits from their authenticator app; everyone else is told plainly why they can't continue, with no fields to fill.
 * Values live in the parent's React state (never storage) and are cleared by the parent when the dialog closes or a request fails.
 */
export function AuthorityCredentialsFields({
  idPrefix,
  isHolder,
  password,
  code,
  onPasswordChange,
  onCodeChange,
  showPassword = true,
  disabled = false,
  what,
}: {
  idPrefix: string;
  isHolder: boolean;
  password: string;
  code: string;
  onPasswordChange: (value: string) => void;
  onCodeChange: (value: string) => void;
  /** false when the dialog already asks for the same account password (permanent deletion) */
  showPassword?: boolean;
  disabled?: boolean;
  /** what is being done, e.g. "Creating an Admin account" */
  what: string;
}) {
  if (!isHolder) {
    return (
      <InlineAlert tone="warning" data-authority-notice="">
        <p className="font-semibold">Protected Authority required</p>
        <p>{what} can only be done by a Protected Authority holder, and your account isn&apos;t one. Ask a holder to do this, or cancel.</p>
      </InlineAlert>
    );
  }
  return (
    <fieldset data-authority-check="" className="space-y-3 rounded-lg border border-line-strong bg-surface p-4">
      <legend className="flex items-center gap-2 px-1 text-sm font-semibold text-fg"><ShieldCheck className="h-4 w-4 text-link" aria-hidden="true" />Protected Authority check</legend>
      <p className="text-sm text-fg-secondary">
        {what} is a protected action.{" "}
        {showPassword ? "Confirm it with your password and the 6-digit code from your authenticator app." : "Also enter the 6-digit code from your authenticator app."}
      </p>
      {showPassword && (
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-authority-password`}>Your password<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
          <PasswordInput id={`${idPrefix}-authority-password`} autoComplete="current-password" value={password} onChange={(event) => onPasswordChange(event.target.value)} disabled={disabled} />
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-authority-code`}>6-digit authenticator code<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
        <Input
          id={`${idPrefix}-authority-code`}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          className="max-w-48 font-mono text-lg tracking-widest"
          value={code}
          onChange={(event) => onCodeChange(event.target.value.replace(/\D/g, ""))}
          disabled={disabled}
        />
      </div>
    </fieldset>
  );
}
