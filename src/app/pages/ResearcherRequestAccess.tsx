import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Check, Copy } from "lucide-react";
import { ApiError } from "../api/errors";
import { RESEARCH_SCOPE_DETAILS, type ResearchScope } from "../api/researchClients";
import { TOKEN_LIFETIME_OPTIONS, submitResearchAccessRequest, type SubmittedResearchRequest } from "../api/researchRequests";
import { getCatalogDefinitions, listCatalogTargets } from "../api/researchTargets";
import { Field, describedBy } from "../components/ds/Field";
import { FormSection } from "../components/ds/FormSection";
import { InlineAlert } from "../components/ds/InlineAlert";
import ResearcherPortalShell from "../components/ResearcherPortalShell";
import { TargetPicker } from "../components/research/TargetPicker";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { COMING_SOON_DATASETS, RESEARCH_DATASET_LIST, shortFormatLabel } from "../lib/researchDatasets";
import {
  DESCRIPTION_MAX,
  changeMode,
  draftsToPayload,
  emptyDraft,
  validateDrafts,
  type DatasetDraft,
  type DraftProblem,
  type PickMode,
} from "../lib/researchRequestItems";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const EMAIL_HELPER_TEXT = "Approval or rejection updates will be sent to this email address. Please make sure it is correct.";

const SELECT_CLASS =
  "h-10 w-full rounded-md border border-line-strong bg-surface-raised px-3 text-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] pointer-coarse:h-11";

function failureMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 429) return "Too many requests from this network. Please try again later.";
    if (error.status === 400) {
      const details = error.details;
      if (details && typeof details === "object") {
        const first = Object.values(details as Record<string, unknown>).flat().find((item) => typeof item === "string");
        if (typeof first === "string") return first;
      }
      return "Please check the information you entered and try again.";
    }
    if (error.status !== undefined) return "Something went wrong. Please try again later.";
  }
  return "Unable to connect. Check your connection and try again.";
}

/** Where the single error message is shown, so it sits next to the thing that needs fixing. */
type ErrorPlace = "required" | "email" | "datasets" | "items" | "form";
type Step = "edit" | "review" | "sent";

const datasetLabel = (scope: ResearchScope) =>
  RESEARCH_DATASET_LIST.find((dataset) => dataset.scope === scope)?.label ?? RESEARCH_SCOPE_DETAILS[scope].label;

function modeSummary(draft: DatasetDraft): string {
  if (draft.mode === "all") return "All eligible records";
  if (draft.mode === "assisted") {
    return draft.targets.length
      ? `Described for an administrator to match, plus ${draft.targets.length} record${draft.targets.length === 1 ? "" : "s"} you selected`
      : "Described for an administrator to match";
  }
  return `${draft.targets.length} selected record${draft.targets.length === 1 ? "" : "s"}`;
}

export default function ResearcherRequestAccess() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [organization, setOrganization] = useState("");
  const [purpose, setPurpose] = useState("");
  const [duration, setDuration] = useState<string>("");
  const [drafts, setDrafts] = useState<DatasetDraft[]>([]);
  const [problems, setProblems] = useState<DraftProblem[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ place: ErrorPlace; message: string } | null>(null);
  const [step, setStep] = useState<Step>("edit");
  // The one-time status code lives ONLY in this component's memory: never storage, URL or analytics.
  const [submitted, setSubmitted] = useState<SubmittedResearchRequest | null>(null);
  const [copied, setCopied] = useState<"reference" | "code" | null>(null);
  const [directSelection, setDirectSelection] = useState<Partial<Record<ResearchScope, boolean>>>({});
  const [catalogNote, setCatalogNote] = useState<string | null>(null);

  // Which datasets allow picking records from the public catalog (Admin-controlled). Fails closed.
  useEffect(() => {
    const controller = new AbortController();
    getCatalogDefinitions(controller.signal)
      .then((definitions) => setDirectSelection(Object.fromEntries(definitions.map((row) => [row.scope, row.directSelection]))))
      .catch(() => {
        if (!controller.signal.aborted) {
          setDirectSelection({});
          setCatalogNote("The record list is not available right now. You can still describe the records you need, or ask for all eligible records.");
        }
      });
    return () => controller.abort();
  }, []);

  const canPick = (scope: ResearchScope) => directSelection[scope] === true;

  // Move keyboard focus to the first field that needs attention after a failed validation.
  useEffect(() => {
    if (!error || error.place === "form") return;
    const target = error.place === "email" ? "rr-email"
      : error.place === "datasets" ? "rr-datasets"
        : error.place === "items" ? `rr-item-${problems[0]?.scope ?? ""}`
          : !name.trim() ? "rr-name" : !email.trim() ? "rr-email" : "rr-purpose";
    document.getElementById(target)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a new error is raised
  }, [error]);

  const ordered = useMemo(
    () => RESEARCH_DATASET_LIST.map((dataset) => drafts.find((draft) => draft.scope === dataset.scope)).filter(Boolean) as DatasetDraft[],
    [drafts],
  );

  const toggleDataset = (scope: ResearchScope) =>
    setDrafts((current) => (current.some((draft) => draft.scope === scope)
      ? current.filter((draft) => draft.scope !== scope)
      : [...current, emptyDraft(scope)]));

  const updateDraft = (scope: ResearchScope, change: (draft: DatasetDraft) => DatasetDraft) =>
    setDrafts((current) => current.map((draft) => (draft.scope === scope ? change(draft) : draft)));

  const validate = (): boolean => {
    if (!name.trim() || !email.trim() || !purpose.trim()) {
      setError({ place: "required", message: "Please fill in your name, email address and research purpose." });
      return false;
    }
    if (!EMAIL_PATTERN.test(email.trim())) {
      setError({ place: "email", message: "Please enter a valid email address." });
      return false;
    }
    if (drafts.length === 0) {
      setError({ place: "datasets", message: "Please choose at least one dataset." });
      return false;
    }
    const found = validateDrafts(ordered, { directSelection: canPick });
    setProblems(found);
    if (found.length) {
      setError({ place: "items", message: "Some datasets need your attention." });
      return false;
    }
    setError(null);
    return true;
  };

  const review = (event: FormEvent) => {
    event.preventDefault();
    if (validate()) {
      setStep("review");
      window.scrollTo({ top: 0 });
    }
  };

  const send = async () => {
    if (sending || !validate()) return;
    setSending(true);
    setError(null);
    try {
      const result = await submitResearchAccessRequest({
        requesterName: name.trim(),
        requesterEmail: email.trim(),
        organization,
        purpose: purpose.trim(),
        items: draftsToPayload(ordered),
        requestedTokenLifetimeDays: duration ? Number(duration) : null,
      });
      setSubmitted(result);
      setStep("sent");
    } catch (cause) {
      setError({ place: "form", message: failureMessage(cause) });
    } finally {
      setSending(false);
    }
  };

  const copy = async (what: "reference" | "code") => {
    if (!submitted) return;
    try {
      await navigator.clipboard.writeText(what === "code" ? submitted.statusCode : submitted.reference);
      setCopied(what);
    } catch {
      setCopied(null);
    }
  };

  if (step === "sent" && submitted) {
    return (
      <ResearcherPortalShell title="Request access">
        <div className="max-w-2xl space-y-6 motion-fade-in">
          <InlineAlert tone="success" role="status">
            <p className="font-semibold">Request received.</p>
            <p className="text-fg-secondary">
              An administrator will review it and reply to the email address you provided. Approved access is temporary.
            </p>
          </InlineAlert>
          <section aria-labelledby="rr-receipt" className="space-y-4 rounded-lg border border-line-strong bg-surface p-5 sm:p-6">
            <h2 id="rr-receipt" className="text-lg font-semibold text-fg">Save your request reference and status code</h2>
            <InlineAlert tone="warning">
              <p>Save both now. You need them to check the status of your request. The status code is shown only once and cannot be recovered.</p>
            </InlineAlert>
            <Field id="rr-reference" label="Request reference">
              <div className="flex flex-wrap gap-2">
                <Input id="rr-reference" readOnly value={submitted.reference} className="min-w-0 flex-1 font-mono text-sm" onFocus={(event) => event.currentTarget.select()} />
                <Button type="button" variant="secondary" onClick={() => void copy("reference")}>
                  {copied === "reference" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}Copy reference
                </Button>
              </div>
            </Field>
            <Field id="rr-status-code" label="Status code">
              <div className="flex flex-wrap gap-2">
                <Input
                  id="rr-status-code"
                  readOnly
                  value={submitted.statusCode}
                  autoComplete="off"
                  spellCheck={false}
                  className="min-w-0 flex-1 font-mono text-sm"
                  onFocus={(event) => event.currentTarget.select()}
                />
                <Button type="button" onClick={() => void copy("code")}>
                  {copied === "code" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}Copy status code
                </Button>
              </div>
            </Field>
            <p role="status" className="text-sm text-fg-secondary">{copied ? "Copied to clipboard." : ""}</p>
            <Button type="button" variant="secondary" onClick={() => { setSubmitted(null); setCopied(null); }}>I have saved them — hide the code</Button>
          </section>
          <p className="text-[0.9375rem] text-fg-secondary">
            You can check progress at any time on the{" "}
            <Link to="/researchers/request-status" className="text-link underline underline-offset-2">Request status</Link> page by entering the reference and status code.
            If your request is approved, the email contains a one-time link to claim your access. You can then download the data on the{" "}
            <Link to="/researchers/data" className="text-link underline underline-offset-2">Download data</Link> page.
          </p>
        </div>
      </ResearcherPortalShell>
    );
  }

  if (step === "sent") {
    return (
      <ResearcherPortalShell title="Request access">
        <div className="max-w-2xl space-y-4">
          <InlineAlert tone="success" role="status"><p>Request received. The status code is no longer shown on this page.</p></InlineAlert>
          <p className="text-[0.9375rem] text-fg-secondary">
            Use your saved reference and status code on the{" "}
            <Link to="/researchers/request-status" className="text-link underline underline-offset-2">Request status</Link> page to follow your request.
          </p>
        </div>
      </ResearcherPortalShell>
    );
  }

  if (step === "review") {
    return (
      <ResearcherPortalShell title="Review your request" lead="Check everything before you send it. You can go back and change anything.">
        <div className="max-w-2xl space-y-6">
          <section aria-labelledby="rr-review-you" className="space-y-2 rounded-lg border border-line bg-surface p-5">
            <h2 id="rr-review-you" className="text-base font-semibold text-fg">About you</h2>
            <dl className="grid grid-cols-1 gap-x-3 gap-y-1 text-[0.9375rem] sm:grid-cols-[10rem_minmax(0,1fr)]">
              <dt className="text-fg-muted">Name</dt><dd className="break-words text-fg">{name.trim()}</dd>
              <dt className="text-fg-muted">Email</dt><dd className="break-words text-fg">{email.trim()}</dd>
              <dt className="text-fg-muted">Organization</dt><dd className="break-words text-fg">{organization.trim() || "Independent researcher"}</dd>
              <dt className="text-fg-muted">Access duration</dt><dd className="text-fg">{duration ? `${duration} day${duration === "1" ? "" : "s"} (requested; an administrator decides)` : "Let the administrator decide"}</dd>
              <dt className="text-fg-muted">Research purpose</dt><dd className="whitespace-pre-wrap break-words text-fg">{purpose.trim()}</dd>
            </dl>
          </section>
          <section aria-labelledby="rr-review-data" className="space-y-3">
            <h2 id="rr-review-data" className="text-base font-semibold text-fg">Data you are requesting</h2>
            <ul className="space-y-3">
              {ordered.map((draft) => (
                <li key={draft.scope} data-review-item={draft.scope} className="space-y-2 rounded-lg border border-line bg-surface p-4">
                  <p className="font-medium text-fg">{datasetLabel(draft.scope)}</p>
                  <p className="text-sm text-fg-secondary" data-review-mode>{modeSummary(draft)}</p>
                  {draft.mode === "all" && (
                    <p className="text-sm text-fg-muted">You are explicitly asking for every record that is eligible for this dataset during your access period.</p>
                  )}
                  {draft.mode === "assisted" && (
                    <div className="rounded-md border border-line bg-canvas p-3 text-sm">
                      <p className="mb-1 text-xs font-medium text-fg-secondary">Your description</p>
                      <p className="whitespace-pre-wrap break-words text-fg">{draft.description.trim()}</p>
                    </div>
                  )}
                  {draft.targets.length > 0 && (
                    <ul className="list-disc space-y-0.5 pl-5 text-sm text-fg">
                      {draft.targets.map((target) => <li key={target.id} className="break-words">{target.label}</li>)}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </section>
          {error?.place === "form" && <InlineAlert tone="danger" role="alert" motion="enter"><p>{error.message}</p></InlineAlert>}
          <div className="flex flex-wrap gap-3">
            <Button type="button" size="lg" loading={sending} disabled={sending} onClick={() => void send()}>{sending ? "Sending…" : "Send request"}</Button>
            <Button type="button" size="lg" variant="secondary" disabled={sending} onClick={() => setStep("edit")}>Edit request</Button>
          </div>
        </div>
      </ResearcherPortalShell>
    );
  }

  const required = error?.place === "required";
  const emailMessage = error?.place === "email" ? error.message : null;
  const datasetMessage = error?.place === "datasets" ? error.message : null;
  return (
    <ResearcherPortalShell title="Request access" lead="Tell us about your research, choose the datasets you need and, for each one, which records. An administrator reviews every request.">
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-14">
        <form onSubmit={review} className="min-w-0 max-w-2xl space-y-10" noValidate>
          <p className="text-sm text-fg-muted"><span aria-hidden="true" className="text-danger">*</span> Required</p>
          <FormSection id="rr-about" title="About you">
            <div className="space-y-5">
              <Field id="rr-name" label="Name" required>
                <Input id="rr-name" aria-required="true" value={name} onChange={(event) => setName(event.target.value)} maxLength={150} autoComplete="name" aria-invalid={required && !name.trim() ? true : undefined} />
              </Field>
              <Field id="rr-email" label="Email" required hint={EMAIL_HELPER_TEXT} error={emailMessage}>
                <Input
                  id="rr-email"
                  aria-required="true"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  maxLength={254}
                  autoComplete="email"
                  aria-invalid={emailMessage || (required && !email.trim()) ? true : undefined}
                  aria-describedby={describedBy("rr-email", { hint: true, error: Boolean(emailMessage) })}
                />
              </Field>
              <Field id="rr-org" label="Organization or institution" optional>
                <Input id="rr-org" value={organization} onChange={(event) => setOrganization(event.target.value)} maxLength={200} autoComplete="organization" />
              </Field>
            </div>
          </FormSection>

          <FormSection id="rr-research" title="Your research">
            <div className="space-y-5">
              <Field id="rr-purpose" label="Research purpose" required hint="A few sentences on what you are studying and how you will use the data.">
                <Textarea
                  id="rr-purpose"
                  aria-required="true"
                  value={purpose}
                  onChange={(event) => setPurpose(event.target.value)}
                  rows={5}
                  maxLength={2000}
                  aria-invalid={required && !purpose.trim() ? true : undefined}
                  aria-describedby={describedBy("rr-purpose", { hint: true })}
                />
              </Field>
              <Field id="rr-duration" label="How long do you need access?" optional hint="A request only. The administrator chooses the final duration.">
                <select id="rr-duration" className={SELECT_CLASS} value={duration} onChange={(event) => setDuration(event.target.value)} aria-describedby="rr-duration-hint">
                  <option value="">Let the administrator decide</option>
                  {TOKEN_LIFETIME_OPTIONS.map((value) => <option key={value} value={value}>{value} day{value === 1 ? "" : "s"}</option>)}
                </select>
              </Field>
            </div>
          </FormSection>

          <fieldset
            id="rr-datasets"
            tabIndex={-1}
            aria-describedby={datasetMessage ? "rr-datasets-error" : "rr-datasets-hint"}
            className="min-w-0 space-y-3 focus:outline-none"
          >
            <legend className="mb-1 text-lg font-semibold text-fg">Data you need<span aria-hidden="true" className="ml-0.5 text-danger">*</span></legend>
            <p id="rr-datasets-hint" className="text-sm text-fg-secondary">Choose one or more. For each dataset you then choose which records you need. Each dataset is approved separately.</p>
            {catalogNote && <InlineAlert tone="info"><p>{catalogNote}</p></InlineAlert>}
            <div className="space-y-3">
              {RESEARCH_DATASET_LIST.map((dataset) => {
                const draft = drafts.find((item) => item.scope === dataset.scope);
                const itemProblems = problems.filter((problem) => problem.scope === dataset.scope);
                return (
                  <div key={dataset.id} className={`rounded-lg border bg-surface ${draft ? "border-brand" : "border-line"}`}>
                    <label className="flex cursor-pointer items-start gap-3 p-4 transition-colors hover:bg-hover has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--focus-ring)]">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-5 shrink-0 accent-[var(--brand)] pointer-coarse:size-6"
                        checked={Boolean(draft)}
                        onChange={() => toggleDataset(dataset.scope)}
                      />
                      <span className="min-w-0 space-y-1">
                        <span className="block text-base font-medium text-fg">{dataset.label}</span>
                        <span className="block text-[0.9375rem] leading-relaxed text-fg-secondary">{dataset.description}</span>
                        {dataset.note && <span className="block text-sm leading-relaxed text-fg-muted">{dataset.note}</span>}
                        <span className="block text-sm text-fg-muted">Formats: {dataset.formats.map((format) => shortFormatLabel(dataset, format)).join(" · ")}</span>
                      </span>
                    </label>
                    {draft && (
                      <ItemEditor
                        draft={draft}
                        canPick={canPick(draft.scope)}
                        problems={itemProblems}
                        onChange={(change) => updateDraft(draft.scope, change)}
                      />
                    )}
                  </div>
                );
              })}
              {COMING_SOON_DATASETS.map((item) => (
                <label key={item.label} className="flex items-start gap-3 rounded-lg border border-line p-4 text-disabled">
                  <input type="checkbox" className="mt-0.5 size-5" disabled />
                  <span>{item.label} — coming soon</span>
                </label>
              ))}
            </div>
            {datasetMessage && <p id="rr-datasets-error" role="alert" className="text-sm text-danger">{datasetMessage}</p>}
          </fieldset>

          <div className="space-y-4">
            {(error?.place === "required" || error?.place === "items" || error?.place === "form") && (
              <InlineAlert tone="danger" role="alert" motion="enter"><p>{error.message}</p></InlineAlert>
            )}
            <Button type="submit" size="lg">Review request</Button>
          </div>
        </form>

        <aside aria-labelledby="rr-next" className="h-fit space-y-3 border-t border-line pt-6 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
          <h2 id="rr-next" className="text-base font-semibold text-fg">What happens next</h2>
          <ol className="list-decimal space-y-2 pl-5 text-[0.9375rem] leading-relaxed text-fg-secondary">
            <li>You review and send your request, and save the status code shown.</li>
            <li>An administrator reviews each dataset and record.</li>
            <li>You get an email with the decision.</li>
            <li>If approved, the email has a one-time link to claim your Research token.</li>
          </ol>
          <p className="text-sm text-fg-muted">Approved access is temporary and covers only the datasets and records you were approved for.</p>
        </aside>
      </div>
    </ResearcherPortalShell>
  );
}

const MODE_OPTIONS: Array<{ mode: PickMode; label: string; hint: string; needsList: boolean }> = [
  { mode: "one", label: "One record", hint: "Pick a single record from the list.", needsList: true },
  { mode: "several", label: "Several records", hint: "Pick each record you need from the list.", needsList: true },
  { mode: "assisted", label: "Can't find the MPA or ordinance you need? Describe it.", hint: "An administrator identifies the matching records. You will be asked to confirm any records they match before your access is issued.", needsList: false },
  { mode: "all", label: "All eligible records", hint: "Every record that is eligible for this dataset while your access lasts.", needsList: false },
];

function ItemEditor({
  draft,
  canPick,
  problems,
  onChange,
}: {
  draft: DatasetDraft;
  canPick: boolean;
  problems: DraftProblem[];
  onChange: (change: (draft: DatasetDraft) => DatasetDraft) => void;
}) {
  const base = `rr-item-${draft.scope}`;
  const kindNoun = draft.scope === "ordinances:read" ? "ordinances" : "MPAs";
  const load = ({ search, page, signal }: { search: string; page: number; signal: AbortSignal }) =>
    listCatalogTargets(draft.scope, { search, page, signal });
  return (
    <fieldset id={base} tabIndex={-1} className="min-w-0 space-y-3 border-t border-line p-4 focus:outline-none" data-item-editor={draft.scope}>
      <legend className="sr-only">Which records do you need for {datasetLabel(draft.scope)}?</legend>
      <p aria-hidden="true" className="text-sm font-medium text-fg">Which records do you need?</p>
      {!canPick && (
        <p className="text-sm text-fg-muted">These records are not listed publicly, so they cannot be picked here. Describe them, or ask for all eligible records.</p>
      )}
      <div className="space-y-2" role="radiogroup" aria-label={`Records for ${datasetLabel(draft.scope)}`}>
        {MODE_OPTIONS.filter((option) => canPick || !option.needsList).map((option) => (
          <label key={option.mode} className="flex cursor-pointer items-start gap-3 rounded-md border border-line p-3 text-sm hover:bg-hover has-[:checked]:border-brand has-[:checked]:bg-selected">
            <input
              type="radio"
              name={`${base}-mode`}
              className="mt-0.5 size-4 shrink-0 accent-[var(--brand)] pointer-coarse:size-5"
              checked={draft.mode === option.mode}
              onChange={() => onChange((current) => changeMode(current, option.mode))}
            />
            <span className="min-w-0">
              <span className="block font-medium text-fg">{option.label}</span>
              <span className="block text-xs text-fg-secondary">{option.hint}</span>
            </span>
          </label>
        ))}
      </div>

      {(draft.mode === "one" || draft.mode === "several") && (
        <TargetPicker
          id={`${base}-picker`}
          label={draft.mode === "one" ? `Choose one of the ${kindNoun}` : `Choose ${kindNoun}`}
          mode={draft.mode === "one" ? "single" : "multiple"}
          selected={draft.targets}
          onChange={(next) => onChange((current) => ({ ...current, targets: next }))}
          load={load}
          searchPlaceholder={draft.scope === "ordinances:read" ? "Search by number or title" : "Search by name or barangay"}
        />
      )}

      {draft.mode === "assisted" && (
        <div className="space-y-4">
          <Field id={`${base}-description`} label="Describe the records you need" required hint={`For example the MPA name, barangay or ordinance number. At most ${DESCRIPTION_MAX} characters.`}>
            <Textarea
              id={`${base}-description`}
              rows={4}
              maxLength={DESCRIPTION_MAX}
              value={draft.description}
              onChange={(event) => onChange((current) => ({ ...current, description: event.target.value }))}
              aria-describedby={`${base}-description-hint`}
            />
          </Field>
          {canPick && (
            <details className="rounded-md border border-line p-3">
              <summary className="cursor-pointer text-sm font-medium text-fg">Optional: also pick records you can find in the list</summary>
              <div className="mt-3">
                <TargetPicker
                  id={`${base}-assisted-picker`}
                  label={`Records you already know (${kindNoun})`}
                  mode="multiple"
                  selected={draft.targets}
                  onChange={(next) => onChange((current) => ({ ...current, targets: next }))}
                  load={load}
                />
              </div>
            </details>
          )}
        </div>
      )}

      {draft.mode === "all" && (
        <p className="text-sm text-fg-secondary">You are asking for every eligible record. Records can be added or removed from eligibility while your access lasts.</p>
      )}

      {problems.length > 0 && (
        <div role="alert" data-item-problems><ul className="space-y-0.5 text-sm text-danger">
          {problems.map((problem) => <li key={problem.message}>{problem.message}</li>)}
        </ul></div>
      )}
    </fieldset>
  );
}
