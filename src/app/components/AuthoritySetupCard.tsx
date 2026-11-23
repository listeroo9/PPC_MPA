import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, Copy, ShieldCheck, Smartphone } from "lucide-react";
import { ApiError, getApiErrorMessage } from "../api/errors";
import {
  beginEnrollment,
  confirmEnrollment,
  getEnrollmentStatus,
  requestEnrollmentCode,
  type EnrollmentProvisioning,
} from "../api/authority";
import { getMyProfile } from "../api/identity";
import { useAuth } from "../contexts/AuthContext";
import { InlineAlert } from "./ds/InlineAlert";
import { PasswordInput } from "./PasswordInput";
import { Button } from "./ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

/**
 * Finishing Protected Authority enrollment for the signed-in Admin (shown on Profile only while an enrollment is waiting for them).
 *
 * Three short steps, using the account password once and the two codes the backend requires:
 *   1. password            -> a code is emailed to the account
 *   2. the emailed code    -> the authenticator secret is shown once
 *   3. the app's 6 digits  -> authority becomes active
 *
 * The password, codes and secret live ONLY in this component's memory: nothing is written to browser storage or logged, and
 * everything is cleared when the setup finishes, is restarted, or the page is left.
 */

type Step = "checking" | "unavailable" | "password" | "email-code" | "authenticator" | "done";

function waitText(error: ApiError): string {
  const seconds = error.retryAfterSeconds;
  if (!seconds) return "Too many attempts. Please wait a little and try again.";
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `Too many attempts. Please wait about ${minutes} minute${minutes === 1 ? "" : "s"} and try again.`;
}

function friendlyError(error: unknown, step: "password" | "email-code" | "authenticator"): string {
  if (error instanceof ApiError) {
    if (error.status === 429) return waitText(error);
    if (error.status === 503) return "Authority setup is not available right now. Please contact the system owner.";
    if (error.status === 400) {
      if (step === "password") return "That password isn't right, or this setup is no longer available. Check your password and try again.";
      if (step === "email-code") return "That code didn't work. Check the 6 digits in your email, or send a new code.";
      return "That code didn't work. Open your authenticator app and enter the 6 digits it shows now.";
    }
  }
  return getApiErrorMessage(error);
}

function groupSecret(secret: string): string {
  return secret.replace(/(.{4})/g, "$1 ").trim();
}

export function AuthoritySetupCard({ onActivated }: { onActivated?: () => void }) {
  const { setCurrentUser } = useAuth();
  const [step, setStep] = useState<Step>("checking");
  const [password, setPassword] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [authenticatorCode, setAuthenticatorCode] = useState("");
  const [provisioning, setProvisioning] = useState<EnrollmentProvisioning | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Is an enrollment actually waiting? (The profile says "pending", but it may have expired since the page loaded.)
  useEffect(() => {
    const controller = new AbortController();
    getEnrollmentStatus(controller.signal)
      .then((status) => setStep(status.pending ? "password" : "unavailable"))
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(getApiErrorMessage(cause));
        setStep("unavailable");
      });
    return () => controller.abort();
  }, []);

  // Move focus to the new step's heading so keyboard and screen-reader users land in the right place.
  useEffect(() => {
    if (step !== "checking") headingRef.current?.focus();
  }, [step]);

  const clearSecrets = () => {
    setPassword("");
    setEmailCode("");
    setAuthenticatorCode("");
    setProvisioning(null);
    setChallengeId("");
  };

  const sendCode = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!password) { setError("Enter your password to continue."); return; }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const issued = await requestEnrollmentCode(password);
      setChallengeId(issued.challengeId);
      setEmailCode("");
      setStep("email-code");
      setNotice("We sent a 6-digit code to your account email.");
    } catch (cause) {
      setError(friendlyError(cause, "password"));
    } finally {
      setBusy(false);
    }
  };

  const checkEmailCode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(emailCode.trim())) { setError("Enter the 6-digit code from your email."); return; }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setProvisioning(await beginEnrollment({ currentPassword: password, challengeId, emailCode: emailCode.trim() }));
      setAuthenticatorCode("");
      setStep("authenticator");
    } catch (cause) {
      setError(friendlyError(cause, "email-code"));
    } finally {
      setBusy(false);
    }
  };

  const finish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(authenticatorCode.trim())) { setError("Enter the 6 digits shown in your authenticator app."); return; }
    setBusy(true);
    setError("");
    try {
      await confirmEnrollment({ currentPassword: password, authenticatorCode: authenticatorCode.trim() });
      clearSecrets();
      setStep("done");
      onActivated?.(); // lets the page keep this card (and its success message) on screen after the profile says "active"
      try {
        setCurrentUser(await getMyProfile()); // the profile now reports authority "active" and this card goes away on the next visit
      } catch {
        /* the setup itself succeeded; the profile refreshes on the next load */
      }
    } catch (cause) {
      setError(friendlyError(cause, "authenticator"));
    } finally {
      setBusy(false);
    }
  };

  const copySecret = async () => {
    if (!provisioning) return;
    try {
      await navigator.clipboard.writeText(provisioning.secret);
      setCopied(true);
    } catch {
      setCopied(false);
      setNotice("Couldn't copy automatically. Select the key above and copy it.");
    }
  };

  const startOver = () => {
    clearSecrets();
    setError("");
    setNotice("");
    setCopied(false);
    setStep("password");
  };

  const stepNumber = step === "password" ? 1 : step === "email-code" ? 2 : step === "authenticator" ? 3 : null;

  return (
    <Card data-authority-setup="" className="border-line">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-link" aria-hidden="true" />Finish Protected Authority setup</CardTitle>
        <CardDescription>
          You were chosen as a Protected Authority holder. Set up an authenticator app so you can approve sensitive Administrator actions.
          {stepNumber ? ` Step ${stepNumber} of 3.` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="max-w-xl space-y-4">
        {step === "checking" && <p role="status" className="text-sm text-fg-muted">Checking your setup…</p>}

        {step === "unavailable" && (
          <>
            <h3 ref={headingRef} tabIndex={-1} className="text-base font-semibold text-fg outline-none">This setup isn&apos;t available</h3>
            <InlineAlert tone="warning" role={error ? "alert" : undefined}>
              <p>{error || "There is no setup waiting for you, or it has expired. Ask the system owner to start it again."}</p>
            </InlineAlert>
          </>
        )}

        {step === "password" && (
          <form className="space-y-4" onSubmit={sendCode} noValidate>
            <h3 ref={headingRef} tabIndex={-1} className="text-base font-semibold text-fg outline-none">First, confirm it&apos;s you</h3>
            <p className="text-sm text-fg-secondary">Enter your password. We&apos;ll email you a 6-digit code to continue.</p>
            <div className="space-y-2">
              <Label htmlFor="authority-password">Your password</Label>
              <PasswordInput id="authority-password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy} />
            </div>
            {error && <InlineAlert tone="danger" role="alert" motion="enter"><p>{error}</p></InlineAlert>}
            <Button type="submit" disabled={busy}>{busy ? "Sending…" : "Email me a code"}</Button>
          </form>
        )}

        {step === "email-code" && (
          <form className="space-y-4" onSubmit={checkEmailCode} noValidate>
            <h3 ref={headingRef} tabIndex={-1} className="text-base font-semibold text-fg outline-none">Check your email</h3>
            {notice && <p role="status" className="text-sm text-fg-secondary">{notice}</p>}
            <div className="space-y-2">
              <Label htmlFor="authority-email-code">6-digit code from your email</Label>
              <Input id="authority-email-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="max-w-48 font-mono text-lg tracking-widest" value={emailCode} onChange={(event) => setEmailCode(event.target.value.replace(/\D/g, ""))} disabled={busy} />
            </div>
            {error && <InlineAlert tone="danger" role="alert" motion="enter"><p>{error}</p></InlineAlert>}
            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={busy}>{busy ? "Checking…" : "Continue"}</Button>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => void sendCode()}>Send a new code</Button>
            </div>
          </form>
        )}

        {step === "authenticator" && provisioning && (
          <form className="space-y-4" onSubmit={finish} noValidate>
            <h3 ref={headingRef} tabIndex={-1} className="text-base font-semibold text-fg outline-none">Add this account to your authenticator app</h3>
            <ol className="list-decimal space-y-2 pl-5 text-sm text-fg-secondary">
              <li>Open an authenticator app (Google Authenticator, Microsoft Authenticator, Authy or similar).</li>
              <li>Choose to add an account manually and enter this key. Pick &quot;time-based&quot; if asked.</li>
              <li>Type the 6 digits the app shows below.</li>
            </ol>
            <div className="space-y-2 rounded-lg border border-line-strong bg-surface p-4">
              <p className="text-xs text-fg-muted">Your setup key (shown only once)</p>
              <p data-setup-key="" className="break-all font-mono text-base tracking-wide text-fg">{groupSecret(provisioning.secret)}</p>
              <div className="flex flex-wrap gap-3 pt-1">
                <Button type="button" variant="secondary" size="sm" onClick={() => void copySecret()}>
                  {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{copied ? "Copied" : "Copy key"}
                </Button>
                <Button asChild type="button" variant="secondary" size="sm">
                  <a href={provisioning.otpauthUri}><Smartphone aria-hidden="true" />Open in authenticator app</a>
                </Button>
              </div>
              {notice && <p role="status" className="text-xs text-fg-secondary">{notice}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="authority-authenticator-code">6 digits from your authenticator app</Label>
              <Input id="authority-authenticator-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="max-w-48 font-mono text-lg tracking-widest" value={authenticatorCode} onChange={(event) => setAuthenticatorCode(event.target.value.replace(/\D/g, ""))} disabled={busy} />
            </div>
            {error && <InlineAlert tone="danger" role="alert" motion="enter"><p>{error}</p></InlineAlert>}
            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={busy}>{busy ? "Finishing…" : "Finish setup"}</Button>
              <Button type="button" variant="ghost" disabled={busy} onClick={startOver}>Start over</Button>
            </div>
          </form>
        )}

        {step === "done" && (
          <>
            <h3 ref={headingRef} tabIndex={-1} className="text-base font-semibold text-fg outline-none">You&apos;re all set</h3>
            <InlineAlert tone="success" role="status">
              <p className="font-semibold">Protected Authority is active.</p>
              <p className="text-fg-secondary">When you make a protected Administrator change, you&apos;ll enter your password and the 6 digits from your authenticator app. Keep the app safe: your setup key can&apos;t be shown again.</p>
            </InlineAlert>
          </>
        )}
      </CardContent>
    </Card>
  );
}
