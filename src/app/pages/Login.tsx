"use client";

import { useState, type FormEvent, useEffect } from "react";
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
import { getApiErrorMessage } from "../api/errors";
import { usePublicSystemSettings } from "../lib/systemSettings";

export function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [showTerms, setShowTerms] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const { login, user, isLoading: authLoading, sessionExpired } = useAuth();
  const { settings } = usePublicSystemSettings();
  const navigate = useNavigate();
  const location = useLocation();
  const sessionWasExpired = Boolean((location.state as { sessionExpired?: boolean } | null)?.sessionExpired) || sessionExpired;

  useEffect(() => {
    if (!authLoading && user) navigate("/dashboard", { replace: true });
  }, [authLoading, navigate, user]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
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
      await login(email, password);
      toast.success("Welcome back!");
      navigate("/dashboard", { replace: true });
    } catch (loginError) {
      const message = getApiErrorMessage(loginError);
      setError(message);
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  };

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
                Management Login
              </CardTitle>
              <CardDescription className="text-slate-500">
                Enter your credentials to access the platform
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-2">
              <form onSubmit={handleSubmit} className="space-y-5">
                {(error || sessionWasExpired) && (
                  <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center gap-2 text-red-800">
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
