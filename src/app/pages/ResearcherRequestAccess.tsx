import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { ApiError } from "../api/errors";
import { submitResearchAccessRequest } from "../api/researchRequests";
import type { ResearchScope } from "../api/researchClients";
import { Field, describedBy } from "../components/ds/Field";
import { FormSection } from "../components/ds/FormSection";
import { InlineAlert } from "../components/ds/InlineAlert";
import ResearcherPortalShell from "../components/ResearcherPortalShell";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { COMING_SOON_DATASETS, RESEARCH_DATASET_LIST, shortFormatLabel } from "../lib/researchDatasets";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const EMAIL_HELPER_TEXT = "Approval or rejection updates will be sent to this email address. Please make sure it is correct.";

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
type ErrorPlace = "required" | "email" | "datasets" | "form";

export default function ResearcherRequestAccess() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [organization, setOrganization] = useState("");
  const [purpose, setPurpose] = useState("");
  const [scopes, setScopes] = useState<ResearchScope[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ place: ErrorPlace; message: string } | null>(null);
  const [sent, setSent] = useState(false);

  // Move keyboard focus to the first field that needs attention after a failed validation.
  useEffect(() => {
    if (!error || error.place === "form") return;
    const target = error.place === "email" ? "rr-email" : error.place === "datasets" ? "rr-datasets" : !name.trim() ? "rr-name" : !email.trim() ? "rr-email" : "rr-purpose";
    document.getElementById(target)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a new error is raised
  }, [error]);

  const toggle = (scope: ResearchScope) =>
    setScopes((current) => (current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope]));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sending) return;
    if (!name.trim() || !email.trim() || !purpose.trim()) return setError({ place: "required", message: "Please fill in your name, email address and research purpose." });
    if (!EMAIL_PATTERN.test(email.trim())) return setError({ place: "email", message: "Please enter a valid email address." });
    if (scopes.length === 0) return setError({ place: "datasets", message: "Please choose at least one dataset." });
    setSending(true);
    setError(null);
    try {
      await submitResearchAccessRequest({
        requesterName: name.trim(),
        requesterEmail: email.trim(),
        organization,
        purpose: purpose.trim(),
        requestedScopes: scopes,
      });
      setSent(true);
    } catch (cause) {
      setError({ place: "form", message: failureMessage(cause) });
    } finally {
      setSending(false);
    }
  };

  if (sent) {
    return (
      <ResearcherPortalShell title="Request access">
        <div className="max-w-2xl space-y-5 motion-fade-in">
          <InlineAlert tone="success" role="status">
            <p className="font-semibold">Request received.</p>
            <p className="text-fg-secondary">
              An administrator will review it and reply to the email address you provided. Approved access is temporary.
            </p>
          </InlineAlert>
          <p className="text-[0.9375rem] text-fg-secondary">
            If your request is approved, the email contains a one-time link to claim your access. You can then download the data on the{" "}
            <Link to="/researchers/data" className="text-link underline underline-offset-2">Download data</Link> page.
          </p>
        </div>
      </ResearcherPortalShell>
    );
  }

  const required = error?.place === "required";
  const emailMessage = error?.place === "email" ? error.message : null;
  const datasetMessage = error?.place === "datasets" ? error.message : null;
  return (
    <ResearcherPortalShell title="Request access" lead="Tell us about your research and choose the datasets you need. An administrator reviews every request.">
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-14">
        <form onSubmit={(event) => void submit(event)} className="max-w-2xl space-y-10" noValidate>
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
          </FormSection>

          <fieldset
            id="rr-datasets"
            tabIndex={-1}
            aria-describedby={datasetMessage ? "rr-datasets-error" : "rr-datasets-hint"}
            className="min-w-0 space-y-3 focus:outline-none"
          >
            <legend className="mb-1 text-lg font-semibold text-fg">Data you need<span aria-hidden="true" className="ml-0.5 text-danger">*</span></legend>
            <p id="rr-datasets-hint" className="text-sm text-fg-secondary">Choose one or more. Each dataset is approved separately.</p>
            <div className="space-y-2">
              {RESEARCH_DATASET_LIST.map((dataset) => (
                <label
                  key={dataset.id}
                  className="flex cursor-pointer items-start gap-3 rounded-lg border border-line bg-surface p-4 transition-colors hover:bg-hover has-[:checked]:border-brand has-[:checked]:bg-selected has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--focus-ring)]"
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 size-5 shrink-0 accent-[var(--brand)] pointer-coarse:size-6"
                    checked={scopes.includes(dataset.scope)}
                    onChange={() => toggle(dataset.scope)}
                  />
                  <span className="min-w-0 space-y-1">
                    <span className="block text-base font-medium text-fg">{dataset.label}</span>
                    <span className="block text-[0.9375rem] leading-relaxed text-fg-secondary">{dataset.description}</span>
                    {dataset.note && <span className="block text-sm leading-relaxed text-fg-muted">{dataset.note}</span>}
                    <span className="block text-sm text-fg-muted">Formats: {dataset.formats.map((format) => shortFormatLabel(dataset, format)).join(" · ")}</span>
                  </span>
                </label>
              ))}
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
            {error?.place === "required" && <InlineAlert tone="danger" role="alert" motion="enter"><p>{error.message}</p></InlineAlert>}
            {error?.place === "form" && <InlineAlert tone="danger" role="alert" motion="enter"><p>{error.message}</p></InlineAlert>}
            <Button type="submit" size="lg" loading={sending}>{sending ? "Sending…" : "Send request"}</Button>
          </div>
        </form>

        <aside aria-labelledby="rr-next" className="h-fit space-y-3 border-t border-line pt-6 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
          <h2 id="rr-next" className="text-base font-semibold text-fg">What happens next</h2>
          <ol className="list-decimal space-y-2 pl-5 text-[0.9375rem] leading-relaxed text-fg-secondary">
            <li>An administrator reviews your request.</li>
            <li>You get an email with the decision.</li>
            <li>If approved, the email has a one-time link to claim your Research token.</li>
          </ol>
          <p className="text-sm text-fg-muted">Approved access is temporary and covers only the datasets you were approved for.</p>
        </aside>
      </div>
    </ResearcherPortalShell>
  );
}
