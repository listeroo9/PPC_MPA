"use client";

import { useState, type FormEvent, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { useAuth } from "../contexts/AuthContext";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { PasswordInput } from "../components/PasswordInput";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { ScrollArea } from "../components/ui/scroll-area";
import {
  Lock,
  Mail,
  AlertCircle,
  ArrowLeft,
} from "lucide-react";
import logo from '../../assets/logo.png';
import whaleVideo from '../../assets/whale.mp4';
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
        : "Too many sign-in attempts in a short time. Please wait and try again.";
  }
  if (error.status === 503 || (error.status !== undefined && error.status >= 500)) {
    if (operation === "resend") {
      return stage.kind === "emailVerification"
        ? "We couldn't send a verification code right now. Please try again."
        : "We couldn't send a new code right now. Please try again.";
    }
    return "The sign-in service is temporarily unavailable. Please try again.";
  }
  if (error.status === 400) {
    if (operation === "resend") {
      return "This sign-in attempt is no longer valid. Sign in again to request a new code.";
    }
    return stage.kind !== "credentials"
      ? "Enter a valid 6-digit verification code."
      : "Check your email address and password, then try again.";
  }
  if (operation === "resend" && error.status === 401) {
    return "This sign-in attempt is no longer valid. Sign in again to request a new code.";
  }
  if (stage.kind === "emailVerification" && error.status === 401) {
    if (Date.parse(stage.expiresAt) <= Date.now()) {
      return "This email verification code has expired. Sign in again to request a new code.";
    }
    return "The email verification code is incorrect or expired. Request a new code and try again.";
  }
  if (stage.kind === "mfa" && error.status === 401) {
    if (Date.parse(stage.expiresAt) <= Date.now()) {
      return "This verification code has expired. Sign in again to request a new code.";
    }
    return "The verification code is incorrect or expired. If you have reached the attempt limit, sign in again to request a new code.";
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
  const sessionWasExpired = Boolean((location.state as { sessionExpired?: boolean } | null)?.sessionExpired) || sessionExpired;

  useEffect(() => {
    if (!authLoading && user) {
      navigate(user.mustChangePassword ? "/password-change" : "/dashboard", { replace: true });
    }
  }, [authLoading, navigate, user]);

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
    if (!email.trim() || !password) {
      setError("Enter your email address and password.");
      return;
    }
    if (!agreedToTerms) {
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
        toast.success("A sign-in verification code has been sent.");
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
    const normalizedOtp = otp.trim();
    if (!/^\d{6}$/.test(normalizedOtp)) {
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
        toast.success("Email verified. Sign in again to continue with MFA.");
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
      setError(message);
      toast.error(message);
    } finally {
      setIsSubmitting(false);
      setIsResending(false);
    }
  };

  const returnToCredentials = () => {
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

  return (
    <div className="mpa-login relative flex min-h-screen items-center justify-center overflow-hidden p-4 sm:p-6">
      <video className="mpa-login-video" autoPlay muted loop playsInline aria-hidden="true">
        <source src={whaleVideo} type="video/mp4" />
      </video>
      <div className="mpa-login-backdrop" aria-hidden="true" />
      <div className="relative z-10 w-full max-w-[440px]">
          <button
            type="button"
            onClick={() => navigate("/")}
            className="mb-6 flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-900 transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Home
          </button>

          <div className="mb-8 space-y-3 text-center">
            <div className="flex justify-center w-full">
              <img
                src={logo}
                alt={`${settings.systemInformation.name} logo`}
                className="h-24 w-auto object-contain drop-shadow-md"
              />
            </div>
            <h1 className="text-[2rem] font-bold text-slate-900 leading-tight">
              Welcome Back
            </h1>
            <p className="text-slate-500 text-base">
              {settings.systemInformation.name}
            </p>
          </div>

          <Card className="shadow-lg border border-slate-100/80 bg-white rounded-[6px]">
            <CardHeader className="space-y-1 pb-2">
              <CardTitle className="text-2xl font-bold text-slate-900">
                {stage.kind === "emailVerification"
                  ? "Verify your email address"
                  : stage.kind === "mfa"
                    ? "Verify your sign-in"
                    : "Management Login"}
              </CardTitle>
              <CardDescription className="text-slate-500">
                {stage.kind === "emailVerification"
                  ? `A code to verify ownership was sent to ${stage.maskedEmail}.`
                  : stage.kind === "mfa"
                    ? "Enter the 6-digit sign-in verification code to continue."
                    : "Enter your credentials to access the platform"}
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-2">
              {stage.kind === "credentials" ? (
              <form onSubmit={handleCredentialSubmit} className="space-y-5">
                {(error || sessionWasExpired) && (
                  <div role="alert" aria-live="polite" className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center gap-2 text-red-800">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <p className="text-sm">{error || "Your session expired. Please sign in again."}</p>
                  </div>
                )}

                <div className="space-y-2">
                  <Label htmlFor="email" className="text-slate-700 font-medium">
                    Email Address
                  </Label>
                  <div className="relative">
                    <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                    <Input
                      id="email"
                      type="email"
                      placeholder="name@organization.gov"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="pl-11 h-12 text-base bg-slate-50 border-slate-200 rounded-xl focus-visible:ring-blue-500"
                      required
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label
                    htmlFor="password"
                    className="text-slate-700 font-medium"
                  >
                    Password
                  </Label>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                    <PasswordInput
                      id="password"
                      autoComplete="current-password"
                      placeholder="Enter your password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="pl-11 h-12 text-base bg-slate-50 border-slate-200 rounded-xl focus-visible:ring-blue-500"
                      visibilityButtonClassName="text-slate-500 hover:bg-slate-200 hover:text-slate-900"
                      required
                    />
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <input
                    id="terms"
                    type="checkbox"
                    checked={agreedToTerms}
                    onChange={(e) => setAgreedToTerms(e.target.checked)}
                    className="mt-1 w-4 h-4 text-blue-600 border-slate-300 rounded focus:ring-2 focus:ring-blue-500"
                  />
                  <label
                    htmlFor="terms"
                    className="text-sm text-slate-600 leading-relaxed"
                  >
                    I agree to the{" "}
                    <button
                      type="button"
                      onClick={() => setShowTerms(true)}
                      className="text-blue-600 hover:text-blue-700 hover:underline font-medium"
                    >
                      Terms and Conditions
                    </button>{" "}
                    and{" "}
                    <button
                      type="button"
                      onClick={() => setShowPrivacy(true)}
                      className="text-blue-600 hover:text-blue-700 hover:underline font-medium"
                    >
                      Privacy Policy
                    </button>
                  </label>
                </div>

                <Button
                  type="submit"
                  className="w-full h-12 text-base font-semibold rounded-xl bg-gradient-to-r from-blue-600 via-blue-500 to-teal-500 hover:from-blue-700 hover:via-blue-600 hover:to-teal-600 shadow-md border-0 disabled:opacity-50"
                  disabled={authLoading || isSubmitting || !agreedToTerms}
                >
                  {authLoading ? "Checking session..." : isSubmitting ? "Signing in..." : "Sign In"}
                </Button>
              </form>
              ) : (
                <form onSubmit={handleChallengeSubmit} className="space-y-5" aria-busy={isSubmitting}>
                  {error && (
                    <div role="alert" aria-live="polite" className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">
                      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <p className="text-sm">{error}</p>
                    </div>
                  )}
                  <div className="space-y-2">
                    <Label htmlFor="login-otp" className="font-medium text-slate-700">
                      {stage.kind === "emailVerification"
                        ? "6-digit email ownership code"
                        : "6-digit sign-in verification code"}
                    </Label>
                    <Input
                      ref={otpInputRef}
                      id="login-otp"
                      name="otp"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      value={otp}
                      onChange={(event) => setOtp(event.target.value)}
                      aria-describedby="otp-expiry"
                      aria-invalid={Boolean(error)}
                      className="h-12 bg-slate-50 text-center text-xl tracking-[0.35em] text-slate-900"
                      disabled={isSubmitting}
                      required
                    />
                    <p id="otp-expiry" className="text-sm text-slate-500" aria-live="polite">
                      {expiresInSeconds > 0
                        ? `Code expires in ${Math.floor(expiresInSeconds / 60)}:${String(expiresInSeconds % 60).padStart(2, "0")}.`
                        : stage.kind === "emailVerification"
                          ? "This code has expired. Sign in again to request a new email verification code."
                          : "This code has expired. Sign in again to request a new code."}
                    </p>
                  </div>
                  <Button
                    type="submit"
                    className="h-12 w-full rounded-xl border-0 bg-gradient-to-r from-blue-600 via-blue-500 to-teal-500 text-base font-semibold shadow-md hover:from-blue-700 hover:via-blue-600 hover:to-teal-600"
                    disabled={authLoading || isSubmitting || expiresInSeconds === 0}
                  >
                    {isResending
                      ? "Sending new code..."
                      : isSubmitting
                        ? "Verifying..."
                        : stage.kind === "emailVerification"
                          ? "Verify email address"
                          : "Verify and Sign In"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11 w-full"
                    onClick={() => void handleResend()}
                    disabled={
                      authLoading
                      || isSubmitting
                      || expiresInSeconds === 0
                      || resendInSeconds > 0
                    }
                  >
                    {isResending
                      ? "Sending new code..."
                      : resendInSeconds > 0
                        ? `Resend code in ${resendInSeconds}s`
                        : "Resend code"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11 w-full"
                    onClick={returnToCredentials}
                    disabled={isSubmitting}
                  >
                    Back to sign in
                  </Button>
                </form>
              )}
            </CardContent>
          </Card>
        </div>

      {/* Terms and Conditions Dialog */}
      <Dialog open={showTerms} onOpenChange={setShowTerms}>
        <DialogContent className="max-w-3xl max-h-[80vh]">
          <DialogHeader>
            <DialogTitle className="text-2xl text-blue-700">
              Terms and Conditions
            </DialogTitle>
            <DialogDescription>
              Please read these terms and conditions carefully before using the
              {` ${settings.systemInformation.name}.`}
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="h-[60vh] pr-4">
            <div className="space-y-4 text-sm text-gray-700">
              <section>
                <h3 className="font-semibold text-base mb-2">
                  1. Acceptance of Terms
                </h3>
                <p>
                  By accessing and using the Puerto Princesa Marine Protected
                  Area (MPA) Dynamic Management and Spatial Information System,
                  you accept and agree to be bound by these terms.
                </p>
              </section>
              <section>
                <h3 className="font-semibold text-base mb-2">
                  2. User Responsibilities
                </h3>
                <p>
                  Maintain confidentiality of credentials, use the system only
                  for authorized government purposes, and ensure data accuracy.
                </p>
              </section>
              <section>
                <h3 className="font-semibold text-base mb-2">3. Contact</h3>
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
            <DialogTitle className="text-2xl text-blue-700">
              Privacy Policy
            </DialogTitle>
            <DialogDescription>
              How we collect, use, and protect your information.
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="h-[60vh] pr-4">
            <div className="space-y-4 text-sm text-gray-700">
              <section>
                <h3 className="font-semibold text-base mb-2">1. Introduction</h3>
                <p>
                  Puerto Princesa City Government is committed to protecting
                  user privacy within the MPA Management System.
                </p>
              </section>
              <section>
                <h3 className="font-semibold text-base mb-2">
                  2. Information We Collect
                </h3>
                <p>
                  Account information, authentication data, usage logs, and
                  geospatial data entered in the system.
                </p>
              </section>
              <section>
                <h3 className="font-semibold text-base mb-2">3. Contact</h3>
                <p>privacy@puertoprincesampa.gov</p>
              </section>
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>
    </div>
  );
}
