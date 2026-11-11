"use client";

import { useState, type FormEvent, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { useAuth } from "../contexts/AuthContext";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { PasswordInput } from "../components/PasswordInput";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { ScrollArea } from "../components/ui/scroll-area";
import { Loader2 } from "lucide-react";
import { AuthShell } from "../components/public/AuthShell";
import { Field } from "../components/ds/Field";
import { InlineAlert } from "../components/ds/InlineAlert";
import { toast } from "sonner";
import { ApiError, getApiErrorMessage } from "../api/errors";
import { usePublicSystemSettings } from "../lib/systemSettings";

type LoginStage =
  | { kind: "credentials" }
  | {
    kind: "mfa";
    challengeId: string;
    expiresAt: string;
    resendAvailableAt: string;
  }
  | {
    kind: "emailVerification";
    challengeId: string;
    expiresAt: string;
    resendAvailableAt: string;
    maskedEmail: string;
  };

function getLoginErrorMessage(
  error: unknown,
  stage: LoginStage,
  operation: "credentials" | "verify" | "resend",
): string {
  if (!(error instanceof ApiError)) return getApiErrorMessage(error);
  if (error.status === 429) {
    if (operation === "resend") {
      return error.retryAfterSeconds
        ? `Please wait ${error.retryAfterSeconds} seconds before requesting another code.`
        : "Please wait before requesting another code.";
    }
    return stage.kind === "mfa"
      ? "Too many verification attempts in a short time. Please wait and try again."
      : stage.kind === "emailVerification"
        ? "Too many email verification attempts in a short time. Please wait and try again."
        : "Too many login attempts in a short time. Please wait and try again.";
  }
  if (error.status === 503 || (error.status !== undefined && error.status >= 500)) {
    if (operation === "resend") {
      return stage.kind === "emailVerification"
        ? "We couldn't send a verification code right now. Please try again."
        : "We couldn't send a new code right now. Please try again.";
    }
    return "The login service is temporarily unavailable. Please try again.";
  }
  if (error.status === 400) {
    if (operation === "resend") {
      return "This login attempt is no longer valid. Log in again to request a new code.";
    }
    return stage.kind !== "credentials"
      ? "Enter a valid 6-digit verification code."
      : "Check your email address and password, then try again.";
  }
  if (operation === "resend" && error.status === 401) {
    return "This login attempt is no longer valid. Log in again to request a new code.";
  }
  if (stage.kind === "emailVerification" && error.status === 401) {
    if (Date.parse(stage.expiresAt) <= Date.now()) {
      return "This email verification code has expired. Log in again to request a new code.";
    }
    return "The email verification code is incorrect or expired. Request a new code and try again.";
  }
  if (stage.kind === "mfa" && error.status === 401) {
    if (Date.parse(stage.expiresAt) <= Date.now()) {
      return "This verification code has expired. Log in again to request a new code.";
    }
    return "The verification code is incorrect or expired. If you have reached the attempt limit, log in again to request a new code.";
  }
  return getApiErrorMessage(error);
}

export function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [stage, setStage] = useState<LoginStage>({ kind: "credentials" });
  const [clock, setClock] = useState(Date.now());
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [error, setError] = useState("");
  const [showTerms, setShowTerms] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const {
    login,
    resendLoginMfa,
    resendEmailVerification,
    verifyEmailOwnership,
    verifyLoginMfa,
    user,
    isLoading: authLoading,
    sessionExpired,
  } = useAuth();
  const { settings } = usePublicSystemSettings();
  const navigate = useNavigate();
  const location = useLocation();
  const otpInputRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const termsRef = useRef<HTMLInputElement>(null);
  /** Which control a client-side validation message is about, so the invalid control is marked and receives focus. */
  const [invalidField, setInvalidField] = useState<"email" | "password" | "terms" | "otp" | null>(null);
  const sessionWasExpired = Boolean((location.state as { sessionExpired?: boolean } | null)?.sessionExpired) || sessionExpired;

  useEffect(() => {
    if (!authLoading && user) {
      navigate(user.mustChangePassword ? "/password-change" : "/dashboard", { replace: true });
    }
  }, [authLoading, navigate, user]);

  // A new error is announced (role="alert") and keyboard focus moves to the first invalid control, otherwise to the message.
  useEffect(() => {
    if (!error) return;
    const target = invalidField === "email" ? emailRef.current
      : invalidField === "password" ? document.getElementById("password")
        : invalidField === "terms" ? termsRef.current
          : invalidField === "otp" ? otpInputRef.current
            : alertRef.current;
    target?.focus();
  }, [error, invalidField]);

  useEffect(() => {
    if (stage.kind === "credentials") return;
    otpInputRef.current?.focus();
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [stage]);

  const handleCredentialSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setInvalidField(null);
    if (!email.trim() || !password) {
      setInvalidField(!email.trim() ? "email" : "password");
      setError("Enter your email address and password.");
      return;
    }
    if (!agreedToTerms) {
      setInvalidField("terms");
      setError("Please agree to the Terms and Conditions.");
      return;
    }

    setIsSubmitting(true);
    try {
      const challenge = await login(email, password);
      setOtp("");
      if ("mfaRequired" in challenge) {
        setStage({
          kind: "mfa",
          challengeId: challenge.challengeId,
          expiresAt: challenge.expiresAt,
          resendAvailableAt: challenge.resendAvailableAt,
        });
        toast.success("A login verification code has been sent.");
      } else {
        setStage({
          kind: "emailVerification",
          challengeId: challenge.challengeId,
          expiresAt: challenge.expiresAt,
          resendAvailableAt: challenge.resendAvailableAt,
          maskedEmail: challenge.maskedEmail,
        });
        toast.success(`An email ownership code was sent to ${challenge.maskedEmail}.`);
      }
    } catch (loginError) {
      const message = getLoginErrorMessage(loginError, stage, "credentials");
      setInvalidField(null);
      setError(message);
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleChallengeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (stage.kind === "credentials") return;
    setError("");
    setInvalidField(null);
    const normalizedOtp = otp.trim();
    if (!/^\d{6}$/.test(normalizedOtp)) {
      setInvalidField("otp");
      setError("Enter the 6-digit verification code.");
      return;
    }

    setIsSubmitting(true);
    try {
      if (stage.kind === "emailVerification") {
        await verifyEmailOwnership(stage.challengeId, normalizedOtp);
        setOtp("");
        setPassword("");
        setStage({ kind: "credentials" });
        toast.success("Email verified. Log in again to continue with MFA.");
      } else {
        const authenticatedUser = await verifyLoginMfa(stage.challengeId, normalizedOtp);
        toast.success("Welcome back!");
        navigate(
          authenticatedUser.mustChangePassword ? "/password-change" : "/dashboard",
          { replace: true },
        );
      }
    } catch (verifyError) {
      const message = getLoginErrorMessage(verifyError, stage, "verify");
      setInvalidField(null);
      setError(message);
      if (verifyError instanceof ApiError && verifyError.status === 401) setOtp("");
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (stage.kind === "credentials" || isSubmitting) return;
    setError("");
    setIsSubmitting(true);
    setIsResending(true);
    try {
      if (stage.kind === "emailVerification") {
        const challenge = await resendEmailVerification(stage.challengeId);
        setOtp("");
        setStage({
          kind: "emailVerification",
          challengeId: challenge.challengeId,
          expiresAt: challenge.expiresAt,
          resendAvailableAt: challenge.resendAvailableAt,
          maskedEmail: challenge.maskedEmail,
        });
      } else {
        const challenge = await resendLoginMfa(stage.challengeId);
        setOtp("");
        setStage({
          kind: "mfa",
          challengeId: challenge.challengeId,
          expiresAt: challenge.expiresAt,
          resendAvailableAt: challenge.resendAvailableAt,
        });
      }
      setClock(Date.now());
      toast.success("A new verification code has been sent.");
    } catch (resendError) {
      if (
        resendError instanceof ApiError
        && resendError.status === 429
        && resendError.retryAfterSeconds
      ) {
        setStage({
          ...stage,
          resendAvailableAt: new Date(
            Date.now() + resendError.retryAfterSeconds * 1000,
          ).toISOString(),
        });
      }
      const message = getLoginErrorMessage(resendError, stage, "resend");
      setInvalidField(null);
      setError(message);
      toast.error(message);
    } finally {
      setIsSubmitting(false);
      setIsResending(false);
    }
  };

  const returnToCredentials = () => {
    setInvalidField(null);
    setStage({ kind: "credentials" });
    setPassword("");
    setOtp("");
    setError("");
    setIsResending(false);
  };

  const expiresInSeconds = stage.kind !== "credentials"
    ? Math.max(0, Math.ceil((Date.parse(stage.expiresAt) - clock) / 1000))
    : 0;
  const resendInSeconds = stage.kind !== "credentials"
    ? Math.max(0, Math.ceil((Date.parse(stage.resendAvailableAt) - clock) / 1000))
    : 0;

  const expiredNotice = stage.kind !== "credentials" && expiresInSeconds === 0
    ? stage.kind === "emailVerification"
      ? "This code has expired. Log in again to request a new email verification code."
      : "This code has expired. Log in again to request a new code."
    : "";
  const title = stage.kind === "emailVerification"
    ? "Verify your email address"
    : stage.kind === "mfa"
      ? "Verify your login"
      : "Management Login";
  const description = stage.kind === "emailVerification"
    ? `A code to verify ownership was sent to ${stage.maskedEmail}.`
    : stage.kind === "mfa"
      ? "Enter the 6-digit login verification code to continue."
      : "Enter your credentials to access the platform";

  return (
    <AuthShell systemName={settings.systemInformation.name}>
      <div className="mb-6 space-y-2">
        <p className="text-sm font-medium text-fg-secondary">{settings.systemInformation.name}</p>
        <h1 className="text-2xl font-semibold leading-tight text-fg">{title}</h1>
        <p className="text-sm text-fg-secondary">{description}</p>
      </div>

      {stage.kind === "credentials" ? (
        <form onSubmit={handleCredentialSubmit} className="space-y-5" aria-busy={isSubmitting} noValidate>
          {(error || sessionWasExpired) && (
            <div ref={alertRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-brand">
              <InlineAlert tone={error ? "danger" : "warning"} role="alert">{error || "Your session expired. Please log in again."}</InlineAlert>
            </div>
          )}

          <Field id="email" label="Email Address" error={null}>
            <Input
              ref={emailRef}
              id="email"
              type="email"
              autoComplete="username"
              placeholder="name@organization.gov"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={invalidField === "email" ? true : undefined}
              className="h-11 text-base"
              required
            />
          </Field>

          <Field id="password" label="Password">
            <PasswordInput
              id="password"
              autoComplete="current-password"
              placeholder="Enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={invalidField === "password" ? true : undefined}
              className="h-11 text-base"
              required
            />
          </Field>

          <div className="flex items-start gap-3">
            <input
              ref={termsRef}
              id="terms"
              type="checkbox"
              checked={agreedToTerms}
              onChange={(e) => setAgreedToTerms(e.target.checked)}
              aria-invalid={invalidField === "terms" ? true : undefined}
              className="mt-0.5 size-5 shrink-0 rounded border-line-strong accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            />
            <label htmlFor="terms" className="text-sm leading-6 text-fg-secondary">
              I agree to the{" "}
              <button type="button" onClick={() => setShowTerms(true)} className="rounded font-medium text-link underline underline-offset-4 outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-brand">
                Terms and Conditions
              </button>{" "}
              and{" "}
              <button type="button" onClick={() => setShowPrivacy(true)} className="rounded font-medium text-link underline underline-offset-4 outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-brand">
                Privacy Policy
              </button>
            </label>
          </div>

          <Button type="submit" className="h-12 w-full text-base" disabled={authLoading || isSubmitting || !agreedToTerms}>
            {(authLoading || isSubmitting) && <Loader2 className="animate-spin" aria-hidden="true" />}
            {authLoading ? "Checking session..." : isSubmitting ? "Logging in..." : "Log in"}
          </Button>
        </form>
      ) : (
        <form onSubmit={handleChallengeSubmit} className="space-y-5" aria-busy={isSubmitting} noValidate>
          {error && (
            <div ref={alertRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-brand">
              <InlineAlert tone="danger" role="alert">{error}</InlineAlert>
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="login-otp" className="leading-snug">
              {stage.kind === "emailVerification" ? "6-digit email ownership code" : "6-digit login verification code"}
            </Label>
            <Input
              ref={otpInputRef}
              id="login-otp"
              name="otp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={7}
              value={otp}
              // Pasted codes often carry a space or dash ("123 456"); keep digits only. Validation is unchanged.
              onChange={(event) => setOtp(event.target.value.replace(/\D/g, "").slice(0, 6))}
              aria-describedby="otp-expiry"
              aria-invalid={Boolean(error) || invalidField === "otp" ? true : undefined}
              className="h-14 text-center font-mono text-2xl tracking-[0.5em]"
              disabled={isSubmitting}
              required
            />
            <p id="otp-expiry" className="text-sm text-fg-secondary">
              {expiresInSeconds > 0
                ? `Code expires in ${Math.floor(expiresInSeconds / 60)}:${String(expiresInSeconds % 60).padStart(2, "0")}.`
                : expiredNotice}
            </p>
            <p className="sr-only" role="status">{expiredNotice}</p>
          </div>
          <Button type="submit" className="h-12 w-full text-base" disabled={authLoading || isSubmitting || expiresInSeconds === 0}>
            {isSubmitting && <Loader2 className="animate-spin" aria-hidden="true" />}
            {isResending
              ? "Sending new code..."
              : isSubmitting
                ? "Verifying..."
                : stage.kind === "emailVerification"
                  ? "Verify email address"
                  : "Verify and Log In"}
          </Button>
          <div className="grid gap-3 sm:grid-cols-2">
            <Button
              type="button"
              variant="outline"
              className="h-11"
              onClick={() => void handleResend()}
              disabled={authLoading || isSubmitting || expiresInSeconds === 0 || resendInSeconds > 0}
            >
              {isResending ? "Sending new code..." : resendInSeconds > 0 ? `Resend code in ${resendInSeconds}s` : "Resend code"}
            </Button>
            <Button type="button" variant="outline" className="h-11" onClick={returnToCredentials} disabled={isSubmitting}>
              Back to login
            </Button>
          </div>
        </form>
      )}

      {/* Terms and Conditions Dialog */}
      <Dialog open={showTerms} onOpenChange={setShowTerms}>
        <DialogContent className="max-w-3xl max-h-[80vh]">
          <DialogHeader>
            <DialogTitle className="text-xl">
              Terms and Conditions
            </DialogTitle>
            <DialogDescription>
              Please read these terms and conditions carefully before using the
              {` ${settings.systemInformation.name}.`}
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="h-[60vh] pr-4">
            <div className="space-y-4 text-sm text-fg-secondary">
              <section>
                <h3 className="mb-2 text-base font-semibold text-fg">
                  1. Acceptance of Terms
                </h3>
                <p>
                  By accessing and using the Puerto Princesa Marine Protected
                  Area (MPA) Dynamic Management and Spatial Information System,
                  you accept and agree to be bound by these terms.
                </p>
              </section>
              <section>
                <h3 className="mb-2 text-base font-semibold text-fg">
                  2. User Responsibilities
                </h3>
                <p>
                  Maintain confidentiality of credentials, use the system only
                  for authorized government purposes, and ensure data accuracy.
                </p>
              </section>
              <section>
                <h3 className="mb-2 text-base font-semibold text-fg">3. Contact</h3>
                <p>
                  Marine Protected Area Management Office — mpa@puertoprincesampa.gov
                </p>
              </section>
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>

      {/* Privacy Policy Dialog */}
      <Dialog open={showPrivacy} onOpenChange={setShowPrivacy}>
        <DialogContent className="max-w-3xl max-h-[80vh]">
          <DialogHeader>
            <DialogTitle className="text-xl">
              Privacy Policy
            </DialogTitle>
            <DialogDescription>
              How we collect, use, and protect your information.
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="h-[60vh] pr-4">
            <div className="space-y-4 text-sm text-fg-secondary">
              <section>
                <h3 className="mb-2 text-base font-semibold text-fg">1. Introduction</h3>
                <p>
                  Puerto Princesa City Government is committed to protecting
                  user privacy within the MPA Management System.
                </p>
              </section>
              <section>
                <h3 className="mb-2 text-base font-semibold text-fg">
                  2. Information We Collect
                </h3>
                <p>
                  Account information, authentication data, usage logs, and
                  geospatial data entered in the system.
                </p>
              </section>
              <section>
                <h3 className="mb-2 text-base font-semibold text-fg">3. Contact</h3>
                <p>privacy@puertoprincesampa.gov</p>
              </section>
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>
    </AuthShell>
  );
}
