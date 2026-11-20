import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Eye, EyeOff } from "lucide-react";
import { ApiError } from "../api/errors";
import { RESEARCH_SCOPE_DETAILS } from "../api/researchClients";
import {
  ResearchStatusNotFoundError,
  lookupResearchRequestStatus,
  type ResearchRequestAccess,
  type ResearchRequestStatusResult,
  type ResearchTargetMode,
} from "../api/researchRequests";
import { Field } from "../components/ds/Field";
import { InlineAlert } from "../components/ds/InlineAlert";
import { StatusBadge } from "../components/ds/StatusBadge";
import ResearcherPortalShell from "../components/ResearcherPortalShell";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";

/**
 * Public request-status lookup (Phase 2C-F). The researcher types the request reference and the one-time
 * status code shown after submission. Both stay in this component's memory only: never storage, the URL,
 * history state or analytics, and both travel only in a POST body. They are cleared on Finish, on pagehide
 * (also defeats bfcache restore) and on unmount. There is no <form>, so password managers do not offer to save
 * the code. Every unmatched reference/code pair gets the same generic message.
 *
 * Shown: overall status, per-dataset decisions (and whether the approval was partial), whether matched records
 * await the researcher's confirmation, whether the access was claimed, and the server's next step. The API
 * returns no records, Admin notes or reviewer identity, so none can be shown.
 */

type Lookup =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "found"; result: ResearchRequestStatusResult }
  | { state: "not_found" }
  | { state: "throttled"; retryAfterSeconds?: number }
  | { state: "error" };

const MODE_TEXT: Record<ResearchTargetMode, string> = {
  selected: "Specific records you chose",
  assisted: "Records you described",
  all: "All eligible records",
};

const ACCESS_TEXT: Record<ResearchRequestAccess, string> = {
  none: "None yet",
  awaiting_confirmation: "Waiting for your confirmation",
  ready_to_claim: "Ready to claim from your approval email",
  active: "Active",
  ended: "Ended — no longer usable",
};

const DECISION_BADGE: Record<string, { status: string; label: string }> = {
  pending: { status: "pending", label: "Waiting for review" },
  approved: { status: "approved", label: "Approved" },
  rejected: { status: "rejected", label: "Not approved" },
};

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function waitText(seconds: number | undefined): string {
  if (seconds === undefined || seconds <= 0) return "Please wait a while and try again.";
  const minutes = Math.ceil(seconds / 60);
  return `Please try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

/** Overall status in plain words, including partial approval. */
function overallStatus(result: ResearchRequestStatusResult): { status: string; label: string; partial: boolean } {
  const approved = result.items.filter((item) => item.decision === "approved").length;
  const rejected = result.items.filter((item) => item.decision === "rejected").length;
  if (result.status === "pending") return { status: "pending", label: "Waiting for review", partial: false };
  if (result.status === "rejected") return { status: "rejected", label: "Not approved", partial: false };
  if (result.confirmation === "declined") return { status: "revoked", label: "Declined by you", partial: false };
  // Approved in the past, but not usable now (revoked or expired): never shown as plain "Approved".
  if (result.access === "ended") return { status: "expired", label: "Approved — access ended", partial: false };
  const partial = approved > 0 && rejected > 0;
  return { status: "approved", label: partial ? "Partly approved" : "Approved", partial };
}

export default function ResearcherRequestStatus() {
  const [reference, setReference] = useState("");
  const [code, setCode] = useState("");
  const [show, setShow] = useState(false);
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" });
  const generation = useRef(0);

  const clearAll = useCallback(() => {
    generation.current += 1;
    setReference("");
    setCode("");
    setShow(false);
    setLookup({ state: "idle" });
  }, []);

  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "referrer";
    meta.content = "no-referrer";
    document.head.appendChild(meta);
    const onHide = () => clearAll();
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) clearAll(); };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
      meta.remove();
      generation.current += 1;
    };
  }, [clearAll]);

  const check = async () => {
    const run = ++generation.current;
    setLookup({ state: "loading" });
    try {
      const result = await lookupResearchRequestStatus(reference, code);
      if (run === generation.current) setLookup({ state: "found", result });
    } catch (error) {
      if (run !== generation.current) return;
      if (error instanceof ResearchStatusNotFoundError) setLookup({ state: "not_found" });
      else if (error instanceof ApiError && error.status === 429) setLookup({ state: "throttled", retryAfterSeconds: error.retryAfterSeconds });
      else setLookup({ state: "error" });
    }
  };

  const edited = () => { if (lookup.state !== "loading") setLookup({ state: "idle" }); };
  const loading = lookup.state === "loading";
  const canCheck = reference.trim().length > 0 && code.trim().length > 0 && !loading;

  return (
    <ResearcherPortalShell
      title="Check your request status"
      lead="Enter the request reference and the status code you saved when you sent your request. They are only used on this page."
    >
      <div className="max-w-2xl space-y-8">
        {/* No <form>: password managers must not offer to save the status code. */}
        <section aria-labelledby="rs-enter" className="space-y-4">
          <h2 id="rs-enter" className="sr-only">Reference and status code</h2>
          <Field id="rs-reference" label="Request reference" hint="The reference looks like 4f9c2b1e-…; it was shown with your status code.">
            <Input
              id="rs-reference"
              value={reference}
              onChange={(event) => { setReference(event.target.value); edited(); }}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              className="font-mono text-sm"
              disabled={loading}
            />
          </Field>
          <Field id="rs-code" label="Status code" hint="Shown once after you sent your request. It cannot be recovered if lost.">
            <div className="flex gap-2">
              <Input
                id="rs-code"
                type={show ? "text" : "password"}
                value={code}
                onChange={(event) => { setCode(event.target.value); edited(); }}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-1p-ignore
                data-lpignore="true"
                className="min-w-0 font-mono text-sm"
                disabled={loading}
              />
              <Button type="button" variant="secondary" onClick={() => setShow((value) => !value)} aria-label={show ? "Hide status code" : "Show status code"} className="shrink-0">
                {show ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                {show ? "Hide" : "Show"}
              </Button>
            </div>
          </Field>
          <div className="flex flex-wrap gap-3">
            <Button type="button" size="lg" onClick={() => void check()} disabled={!canCheck} loading={loading}>
              {loading ? "Checking…" : "Check status"}
            </Button>
            <Button type="button" size="lg" variant="secondary" onClick={clearAll} disabled={loading}>Finish and clear</Button>
          </div>
          {loading && <p role="status" className="text-sm text-fg-muted">Checking your request…</p>}
          {lookup.state === "not_found" && (
            <InlineAlert tone="warning" role="alert" motion="enter">
              <p>We couldn't find a request with that reference and status code. Check both and try again.</p>
            </InlineAlert>
          )}
          {lookup.state === "throttled" && (
            <InlineAlert tone="warning" role="alert" motion="enter">
              <p>Too many status checks from this network. {waitText(lookup.retryAfterSeconds)}</p>
            </InlineAlert>
          )}
          {lookup.state === "error" && (
            <InlineAlert tone="danger" role="alert" motion="enter">
              <p>Couldn't check your request right now. Your request is unaffected. Please try again.</p>
            </InlineAlert>
          )}
        </section>

        {lookup.state === "found" && <StatusResult result={lookup.result} />}

        <p className="text-sm text-fg-muted">
          Lost your status code? It cannot be shown again. Approval and rejection emails still reach the address you gave, or you can{" "}
          <Link to="/researchers/request" className="text-link underline underline-offset-2">send a new request</Link>.
        </p>
      </div>
    </ResearcherPortalShell>
  );
}

function StatusResult({ result }: { result: ResearchRequestStatusResult }) {
  const overall = overallStatus(result);
  const declined = result.confirmation === "declined";
  return (
    <section aria-labelledby="rs-result" className="space-y-5 rounded-lg border border-line bg-surface p-5 motion-fade-in sm:p-6" data-status-result>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="rs-result" className="text-lg font-semibold text-fg">Your request</h2>
        <StatusBadge status={overall.status} label={overall.label} data-overall-status={overall.status} />
      </div>

      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-[0.9375rem] sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-y-2">
        <dt className="text-fg-muted">Submitted</dt>
        <dd className="text-fg">{formatDate(result.submittedAt)}</dd>
        <dt className="text-fg-muted">Reviewed</dt>
        <dd className="text-fg">{result.reviewedAt ? formatDate(result.reviewedAt) : "Not yet"}</dd>
        <dt className="text-fg-muted">Access claimed</dt>
        <dd className="text-fg">{result.claimed ? "Yes" : "No"}</dd>
        <dt className="text-fg-muted">Current access</dt>
        <dd className="text-fg" data-current-access={result.access}>{ACCESS_TEXT[result.access]}</dd>
      </dl>

      {overall.partial && result.access !== "ended" && (
        <InlineAlert tone="info" data-partial-approval>
          <p>Some of the datasets you asked for were approved and some were not. Only the approved datasets will be in your access.</p>
        </InlineAlert>
      )}
      {result.status === "approved" && result.confirmation === "pending" && !declined && (
        <InlineAlert tone="warning" data-confirmation-required>
          <p className="font-semibold">Your confirmation is needed.</p>
          <p className="text-fg-secondary">An administrator matched records to your description. Open the claim link from your approval email to review them, then accept or decline. No access is issued until you accept.</p>
        </InlineAlert>
      )}

      <div className="space-y-2">
        <h3 className="text-base font-semibold text-fg">Datasets</h3>
        <ul className="space-y-2">
          {result.items.map((item) => (
            <li key={item.scope} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-canvas p-3 text-sm" data-status-item={item.scope}>
              <span className="min-w-0">
                <span className="block font-medium text-fg">{RESEARCH_SCOPE_DETAILS[item.scope].label}</span>
                <span className="block text-fg-secondary">{MODE_TEXT[item.targetMode]}</span>
              </span>
              <StatusBadge status={DECISION_BADGE[item.decision].status} label={DECISION_BADGE[item.decision].label} />
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-2 border-t border-line pt-4">
        <h3 className="text-base font-semibold text-fg">Next step</h3>
        <p className="text-[0.9375rem] leading-relaxed text-fg-secondary" data-next-step>{result.nextStep}</p>
        <div className="flex flex-wrap gap-3 pt-1">
          {result.access === "active" && <Button asChild variant="secondary"><Link to="/researchers/data">Open Download data</Link></Button>}
          {result.access === "active" && <Button asChild variant="secondary"><Link to="/researchers/api-guide">Read the API guide</Link></Button>}
          {(result.status === "rejected" || result.access === "ended") && <Button asChild variant="secondary"><Link to="/researchers/request">Request access again</Link></Button>}
        </div>
      </div>
    </section>
  );
}
