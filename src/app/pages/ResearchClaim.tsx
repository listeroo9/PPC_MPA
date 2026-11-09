import { useEffect, useRef, useState } from "react";
import { Copy, KeyRound } from "lucide-react";
import { ApiError, getApiErrorMessage } from "../api/errors";
import { RESEARCH_SCOPE_DETAILS } from "../api/researchClients";
import { redeemResearchClaim, type RedeemedResearchCredential } from "../api/researchRequests";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";

/**
 * Minimal one-time claim page for approved research access (Phase 4B).
 * This is NOT the Researcher Portal (Phase 4C): it exists only so the one-time
 * API token can be revealed safely.
 *
 * Why this shape:
 * - The claim secret arrives in the URL FRAGMENT (`/research/claim#ppcc_…`), which
 *   browsers never send to any server, so it cannot reach access logs or Referer.
 * - It is read into memory, then immediately stripped from the address bar/history.
 * - Nothing is redeemed on page load: the researcher must press the button. Email
 *   link scanners/prefetchers only fetch the URL (they do not run this page or click),
 *   so they cannot consume the claim.
 * - The secret is sent only in a POST body. The API token is held in memory, shown
 *   once, and never written to storage or a URL.
 */

const CLAIM_PATTERN = /^ppcc_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/;

// The secret lives in MODULE MEMORY only (never localStorage/sessionStorage/URL). The fragment is
// stripped from the address bar as soon as the page mounts, so a later remount of this component
// (React StrictMode, hot reload, a layout swap while the app starts) must not lose it. A full page
// reload does lose it, by design: the researcher simply opens the email link again.
let capturedSecret: string | null = null;
// Leaving the page clears the secret after a short grace period. The grace period is cancelled if
// the component immediately remounts (React StrictMode's simulated unmount/remount), so a real
// navigation away leaves nothing recoverable while a transient remount does not lose the secret.
const LEAVE_CLEAR_DELAY_MS = 500;
let leaveTimer: ReturnType<typeof setTimeout> | null = null;

function clearCapturedSecret() {
  capturedSecret = null;
  if (leaveTimer !== null) {
    clearTimeout(leaveTimer);
    leaveTimer = null;
  }
}

function captureFragmentSecret(): string | null {
  if (typeof window === "undefined") return capturedSecret;
  const raw = window.location.hash.replace(/^#/, "");
  if (CLAIM_PATTERN.test(raw)) capturedSecret = raw;
  return capturedSecret;
}

type Phase = "ready" | "redeeming" | "revealed" | "done" | "invalid" | "missing";

export default function ResearchClaim() {
  const [secret, setSecret] = useState<string | null>(() => captureFragmentSecret());
  const [phase, setPhase] = useState<Phase>(() => (captureFragmentSecret() ? "ready" : "missing"));
  const [result, setResult] = useState<RedeemedResearchCredential | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const redeeming = useRef(false);
  const pendingFragment = useRef(false);

  // A valid `#ppcc_…` fragment arriving while this page is already open (the route only changes the
  // hash, so React does not remount) starts a completely fresh claim session: the previous secret,
  // result, error and copied state are dropped, the fragment is stripped, and nothing is redeemed
  // until the researcher presses the button.
  const adoptFragment = useRef(() => {});
  adoptFragment.current = () => {
    const raw = window.location.hash.replace(/^#/, "");
    if (!raw) return;
    if (!CLAIM_PATTERN.test(raw)) return;
    // Never replace state while a redemption is in flight; handle it once that settles.
    if (redeeming.current) {
      pendingFragment.current = true;
      return;
    }
    capturedSecret = raw;
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    setSecret(raw);
    setResult(null);
    setError(null);
    setCopied(false);
    setPhase("ready");
  };

  useEffect(() => {
    // Remounted (not really leaving): cancel any pending clear.
    if (leaveTimer !== null) {
      clearTimeout(leaveTimer);
      leaveTimer = null;
    }
    // Strip the fragment from the address bar and history entry straight away.
    if (window.location.hash) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    const onHash = () => adoptFragment.current();
    window.addEventListener("hashchange", onHash);
    const meta = document.createElement("meta");
    meta.name = "referrer";
    meta.content = "no-referrer";
    document.head.appendChild(meta);
    return () => {
      window.removeEventListener("hashchange", onHash);
      meta.remove();
      // Left the claim page: drop the in-memory secret unless this is an immediate remount.
      leaveTimer = setTimeout(() => {
        capturedSecret = null;
        leaveTimer = null;
      }, LEAVE_CLEAR_DELAY_MS);
    };
  }, []);

  const redeem = async () => {
    if (!secret) return;
    redeeming.current = true;
    setPhase("redeeming");
    setError(null);
    try {
      const redeemed = await redeemResearchClaim(secret);
      clearCapturedSecret();
      setSecret(null);
      setResult(redeemed);
      setPhase("revealed");
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 400) {
        // Generic: expired, already used, invalidated or malformed are indistinguishable.
        clearCapturedSecret();
        setSecret(null);
        setPhase("invalid");
      } else {
        // Network problem or throttling: the claim may still be unused, so allow a retry.
        setError(getApiErrorMessage(cause));
        setPhase("ready");
      }
    } finally {
      redeeming.current = false;
      if (pendingFragment.current) {
        pendingFragment.current = false;
        adoptFragment.current();
      }
    }
  };

  const copy = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.credential);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const finish = () => {
    // Defensive: the secret is already gone after redemption; make Done guarantee it.
    clearCapturedSecret();
    setSecret(null);
    setResult(null);
    setCopied(false);
    setPhase("done");
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <Card className="w-full max-w-xl">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-xl">
            <KeyRound className="h-5 w-5" aria-hidden="true" />
            Claim research data access
          </CardTitle>
          <CardDescription>Puerto Princesa MPA research data access</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {phase === "missing" && (
            <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              This claim link is missing or incomplete. Open the full link from your approval email.
            </p>
          )}

          {(phase === "ready" || phase === "redeeming") && (
            <>
              <p className="text-sm text-slate-700">
                Your request was approved. Press the button to claim your access. Your API token will be shown
                once, on this page only, and cannot be shown again.
              </p>
              {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
              <Button type="button" disabled={phase === "redeeming"} onClick={() => void redeem()}>
                {phase === "redeeming" ? "Claiming…" : "Claim my access"}
              </Button>
            </>
          )}

          {phase === "invalid" && (
            <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
              Invalid or expired claim. Contact the program office if you need a new link.
            </p>
          )}

          {phase === "revealed" && result && (
            <div className="space-y-3">
              <p className="text-sm font-medium text-slate-900">Copy your API token now. It will not be shown again.</p>
              <div className="space-y-1">
                <Label htmlFor="research-claim-token">API token</Label>
                <Input
                  id="research-claim-token"
                  readOnly
                  value={result.credential}
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-xs"
                  onFocus={(event) => event.currentTarget.select()}
                />
              </div>
              <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                <dt className="font-medium text-slate-700">Access</dt>
                <dd>{result.client.scopes.map((scope) => RESEARCH_SCOPE_DETAILS[scope].label).join(", ")}</dd>
                <dt className="font-medium text-slate-700">Valid until</dt>
                <dd>{result.client.expiresAt ? new Date(result.client.expiresAt).toLocaleString() : "No expiry"}</dd>
              </dl>
              <p className="text-xs text-slate-600">
                Send it as <code>Authorization: Bearer &lt;token&gt;</code>. Never put it in a URL. The token
                works repeatedly until it expires.
              </p>
              {copied && <p role="status" className="text-xs text-emerald-700">Copied to clipboard.</p>}
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => void copy()}>
                  <Copy className="mr-1 h-4 w-4" aria-hidden="true" />
                  Copy
                </Button>
                <Button type="button" onClick={finish}>Done</Button>
              </div>
            </div>
          )}

          {phase === "done" && (
            <p role="status" className="text-sm text-slate-700">
              Your access has been claimed. The token can no longer be shown here. You can close this page.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
