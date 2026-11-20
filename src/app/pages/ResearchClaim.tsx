import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Check, Copy } from "lucide-react";
import { ApiError, getApiErrorMessage } from "../api/errors";
import { RESEARCH_SCOPE_DETAILS } from "../api/researchClients";
import {
  declineResearchClaim,
  isConfirmationRequiredError,
  previewResearchClaim,
  redeemResearchClaim,
  type ClaimTargetSource,
  type RedeemedResearchCredential,
  type ResearchClaimPreview,
} from "../api/researchRequests";
import { InlineAlert } from "../components/ds/InlineAlert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import ResearcherPortalShell from "../components/ResearcherPortalShell";
import { Button } from "../components/ui/button";
import { Label } from "../components/ui/label";
import { Textarea } from "../components/ui/textarea";

/**
 * One-time claim page for approved research access (Phase 4B). It uses the Researcher Portal shell in its
 * `minimal` form (brand only, no navigation) so the one-time reveal cannot be interrupted by a stray click.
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

type Phase = "ready" | "redeeming" | "revealed" | "done" | "invalid" | "missing" | "declined";

/**
 * The read-only preview (Phase 2C-E) shows what the claim grants BEFORE anything is redeemed:
 * records the researcher selected, records an Admin matched to their description, and records an
 * Admin chose. When matched records exist the researcher must accept them (or decline) first.
 *
 * Phase 2C-F: the claim can only be redeemed from a successfully loaded preview. Failures are NOT
 * interchangeable: an invalid/expired claim (400) ends the session; throttling (429) and temporary
 * problems (network, server, unexpected answers) keep the secret in memory and offer Retry, with no
 * claim button, so a required confirmation can never be skipped by falling back to a plain claim.
 */
type PreviewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; preview: ResearchClaimPreview }
  | { status: "throttled"; retryAfterSeconds?: number }
  | { status: "failed" };

const SOURCE_LABELS: Record<ClaimTargetSource, string> = {
  selected_by_you: "Selected by you",
  matched_by_admin: "Matched by an administrator",
  chosen_by_admin: "Chosen by an administrator",
};

export default function ResearchClaim() {
  const [secret, setSecret] = useState<string | null>(() => captureFragmentSecret());
  const [phase, setPhase] = useState<Phase>(() => (captureFragmentSecret() ? "ready" : "missing"));
  const [result, setResult] = useState<RedeemedResearchCredential | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [preview, setPreview] = useState<PreviewState>({ status: "idle" });
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declining, setDeclining] = useState(false);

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
    setCopyFailed(false);
    setPreview({ status: "idle" });
    setPhase("ready");
  };

  // Read-only preview of what this claim grants (POST body only; nothing is redeemed).
  const loadPreview = useRef((_secret: string) => {});
  loadPreview.current = (value: string) => {
    setPreview({ status: "loading" });
    previewResearchClaim(value)
      .then((result) => {
        if (capturedSecret === value) setPreview({ status: "ready", preview: result });
      })
      .catch((cause: unknown) => {
        if (capturedSecret !== value) return;
        if (cause instanceof ApiError && cause.status === 400) {
          // Generic: expired, already used, invalidated, declined or malformed are indistinguishable.
          clearCapturedSecret();
          setSecret(null);
          setPhase("invalid");
          return;
        }
        if (cause instanceof ApiError && cause.status === 429) {
          setPreview({ status: "throttled", retryAfterSeconds: cause.retryAfterSeconds });
          return;
        }
        // Network, server or an unexpected answer: temporary. Nothing was redeemed; the researcher can retry.
        setPreview({ status: "failed" });
      });
  };

  useEffect(() => {
    if (secret && phase === "ready" && preview.status === "idle") loadPreview.current(secret);
  }, [secret, phase, preview.status]);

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

  const confirmationRequired = preview.status === "ready" && preview.preview.confirmationRequired;

  const redeem = async (acceptMatchedTargets = false) => {
    if (!secret) return;
    redeeming.current = true;
    setPhase("redeeming");
    setError(null);
    try {
      const redeemed = await redeemResearchClaim(secret, { acceptMatchedTargets });
      clearCapturedSecret();
      setSecret(null);
      setResult(redeemed);
      setPhase("revealed");
    } catch (cause) {
      if (isConfirmationRequiredError(cause)) {
        // The claim is valid but matched records still need the researcher's decision: show them.
        setError("Some records were matched to your description. Review them below and accept or decline them.");
        setPhase("ready");
        loadPreview.current(secret);
      } else if (cause instanceof ApiError && cause.status === 400) {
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

  const decline = async () => {
    if (!secret) return;
    setDeclining(true);
    setError(null);
    try {
      await declineResearchClaim(secret);
      clearCapturedSecret();
      setSecret(null);
      setPreview({ status: "idle" });
      setDeclineOpen(false);
      setPhase("declined");
    } catch (cause) {
      setDeclineOpen(false);
      if (cause instanceof ApiError && cause.status === 400) {
        clearCapturedSecret();
        setSecret(null);
        setPhase("invalid");
      } else if (cause instanceof ApiError && cause.status === 409) {
        setError("There are no matched records waiting for your decision. You can claim your access.");
        setPreview({ status: "idle" });
      } else {
        setError(getApiErrorMessage(cause));
      }
    } finally {
      setDeclining(false);
    }
  };

  const copy = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.credential);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  };

  const finish = () => {
    // Defensive: the secret is already gone after redemption; make Done guarantee it.
    clearCapturedSecret();
    setSecret(null);
    setResult(null);
    setCopied(false);
    setCopyFailed(false);
    setPreview({ status: "idle" });
    setPhase("done");
  };

  return (
    <ResearcherPortalShell title="Claim your research data access" minimal>
      <div className="max-w-xl space-y-6">
        {phase === "missing" && (
          <InlineAlert tone="warning" role="alert">
            <p>This claim link is missing or incomplete. Open the full link from your approval email.</p>
          </InlineAlert>
        )}

        {(phase === "ready" || phase === "redeeming") && (
          <section aria-labelledby="claim-ready" className="space-y-5 rounded-lg border border-line bg-surface p-5 sm:p-6">
            <div className="space-y-2">
              <h2 id="claim-ready" className="text-lg font-semibold text-fg">Your request was approved</h2>
              <p className="text-[0.9375rem] leading-relaxed text-fg-secondary">
                Press the button to claim your access. Your Research token will be shown once, on this page only, and cannot be shown again.
              </p>
            </div>
            {preview.status === "loading" && <p role="status" className="text-sm text-fg-muted">Loading what was approved…</p>}
            {(preview.status === "failed" || preview.status === "throttled") && (
              <div className="space-y-3" data-preview-retry>
                <InlineAlert tone="warning" role="alert" motion="enter">
                  <p>
                    {preview.status === "throttled"
                      ? `Too many attempts from this network. ${preview.retryAfterSeconds ? `Please try again in about ${Math.max(1, Math.ceil(preview.retryAfterSeconds / 60))} minute${Math.ceil(preview.retryAfterSeconds / 60) > 1 ? "s" : ""}.` : "Please wait a while and try again."}`
                      : "We couldn't load what was approved. Your link has not been used."}{" "}
                    Keep this page open and try again.
                  </p>
                </InlineAlert>
                <Button type="button" variant="secondary" onClick={() => { if (secret) loadPreview.current(secret); }}>Try again</Button>
              </div>
            )}
            {preview.status === "ready" && <ClaimPreviewSummary preview={preview.preview} />}
            {error && <InlineAlert tone="danger" role="alert" motion="enter"><p>{error}</p></InlineAlert>}
            {confirmationRequired ? (
              <div className="space-y-3">
                <InlineAlert tone="warning">
                  <p className="font-semibold">An administrator matched some records to your description.</p>
                  <p className="text-fg-secondary">Your access can only be issued after you accept them. If they are not what you asked for, decline: no access is issued and you can send a new request.</p>
                </InlineAlert>
                <div className="flex flex-wrap gap-3">
                  <Button type="button" size="lg" loading={phase === "redeeming"} disabled={phase === "redeeming"} onClick={() => void redeem(true)}>
                    {phase === "redeeming" ? "Claiming…" : "Accept matched records and claim my access"}
                  </Button>
                  <Button type="button" size="lg" variant="secondary" disabled={phase === "redeeming"} onClick={() => setDeclineOpen(true)}>
                    Decline matched records
                  </Button>
                </div>
              </div>
            ) : preview.status === "ready" ? (
              <Button type="button" size="lg" loading={phase === "redeeming"} disabled={phase === "redeeming"} onClick={() => void redeem()}>
                {phase === "redeeming" ? "Claiming…" : "Claim my access"}
              </Button>
            ) : null}
          </section>
        )}

        {phase === "declined" && (
          <section aria-labelledby="claim-declined" className="space-y-3 rounded-lg border border-line bg-surface p-5 motion-fade-in sm:p-6">
            <h2 id="claim-declined" className="text-lg font-semibold text-fg">Matched records declined</h2>
            <p role="status" className="text-[0.9375rem] leading-relaxed text-fg-secondary">
              No access was issued and this link no longer works. You can send a new request describing the records you need.
            </p>
            <Button asChild variant="secondary"><Link to="/researchers/request">Request access again</Link></Button>
          </section>
        )}

        {phase === "invalid" && (
          <InlineAlert tone="danger" role="alert" motion="enter">
            <p>Invalid or expired claim. Contact the program office if you need a new link.</p>
          </InlineAlert>
        )}

        {phase === "revealed" && result && (
          <div className="space-y-5">
            <InlineAlert tone="warning">
              <p className="font-semibold">Copy your API token now. It will not be shown again.</p>
              <p className="text-fg-secondary">Keep it somewhere safe, such as a password manager. Anyone who has it can download the data you were approved for.</p>
            </InlineAlert>
            <div className="space-y-2 rounded-lg border border-line-strong bg-surface p-5 sm:p-6">
              <Label htmlFor="research-claim-token">API token</Label>
              <Textarea
                id="research-claim-token"
                readOnly
                rows={3}
                value={result.credential}
                autoComplete="off"
                spellCheck={false}
                className="resize-none break-all bg-canvas font-mono text-sm"
                onFocus={(event) => event.currentTarget.select()}
              />
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button type="button" size="lg" onClick={() => void copy()}>
                  {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                  {copied ? "Copied" : "Copy token"}
                </Button>
                <p role="status" className="text-sm text-fg-secondary">
                  {copied ? "Copied to clipboard." : copyFailed ? "Couldn't copy automatically. Select the token above and copy it." : ""}
                </p>
              </div>
            </div>
            <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-[0.9375rem]">
              <dt className="text-fg-muted">Access</dt>
              <dd className="text-fg">{result.client.scopes.map((scope) => RESEARCH_SCOPE_DETAILS[scope].label).join(", ")}</dd>
              <dt className="text-fg-muted">Valid until</dt>
              <dd className="text-fg">{result.client.expiresAt ? new Date(result.client.expiresAt).toLocaleString() : "No expiry"}</dd>
            </dl>
            <p className="text-sm text-fg-muted">
              The token works repeatedly until it expires. Never put it in a URL. Programs can send it as <code className="font-mono">Authorization: Bearer &lt;token&gt;</code>.
            </p>
            <div className="space-y-2 border-t border-line pt-5">
              <p className="text-sm text-fg-muted">Press Done once you have saved the token. It is cleared from this page.</p>
              <Button type="button" variant="secondary" onClick={finish}>Done</Button>
            </div>
          </div>
        )}

        {phase === "done" && (
          <section aria-labelledby="claim-done" className="space-y-4 rounded-lg border border-line bg-surface p-5 motion-fade-in sm:p-6">
            <h2 id="claim-done" className="text-lg font-semibold text-fg">Access claimed</h2>
            <p role="status" className="text-[0.9375rem] leading-relaxed text-fg-secondary">
              Your access has been claimed. The token can no longer be shown here. You can close this page.
            </p>
            <Button asChild size="lg"><Link to="/researchers/data">Open Download data</Link></Button>
          </section>
        )}
      </div>

      <AlertDialog open={declineOpen} onOpenChange={(open) => { if (!open && !declining) setDeclineOpen(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Decline the matched records?</AlertDialogTitle>
            <AlertDialogDescription>
              No access will be issued from this approval and the claim link will stop working. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={declining}>Keep reviewing</AlertDialogCancel>
            <AlertDialogAction disabled={declining} onClick={(event) => { event.preventDefault(); void decline(); }}>
              {declining ? "Declining…" : "Decline matched records"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ResearcherPortalShell>
  );
}

function ClaimPreviewSummary({ preview }: { preview: ResearchClaimPreview }) {
  return (
    <div className="space-y-3" data-claim-preview>
      <h3 className="text-base font-semibold text-fg">What was approved</h3>
      <ul className="space-y-3">
        {preview.datasets.map((dataset) => (
          <li key={dataset.scope} className="space-y-1.5 rounded-md border border-line bg-canvas p-3 text-sm" data-preview-dataset={dataset.scope}>
            <p className="font-medium text-fg">{RESEARCH_SCOPE_DETAILS[dataset.scope].label}</p>
            {dataset.targetMode === "all" ? (
              <p className="text-fg-secondary">All eligible records</p>
            ) : (
              <ul className="space-y-1">
                {dataset.targets.map((target) => (
                  <li key={target.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5" data-preview-target={target.source}>
                    <span className="min-w-0 break-words text-fg">{target.label ?? "Record no longer available"}</span>
                    <span className={target.source === "matched_by_admin" ? "text-xs font-medium text-warning" : "text-xs text-fg-muted"}>
                      {SOURCE_LABELS[target.source]}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-fg-muted">
        Your API token will be valid for {preview.tokenLifetimeDays ?? "—"} day{preview.tokenLifetimeDays === 1 ? "" : "s"} from the moment you claim. This link expires {new Date(preview.claimExpiresAt).toLocaleString()}.
      </p>
    </div>
  );
}
