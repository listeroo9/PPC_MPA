import { useState, type FormEvent } from "react";
import { ApiError } from "../api/errors";
import { submitResearchAccessRequest } from "../api/researchRequests";
import type { ResearchScope } from "../api/researchClients";
import ResearcherPortalShell from "../components/ResearcherPortalShell";
import { Button } from "../components/ui/button";
import { Card, CardContent } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Textarea } from "../components/ui/textarea";
import { COMING_SOON_DATASETS, RESEARCH_DATASET_LIST } from "../lib/researchDatasets";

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

export default function ResearcherRequestAccess() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [organization, setOrganization] = useState("");
  const [purpose, setPurpose] = useState("");
  const [scopes, setScopes] = useState<ResearchScope[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const toggle = (scope: ResearchScope) =>
    setScopes((current) => (current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope]));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sending) return;
    if (!name.trim() || !email.trim() || !purpose.trim()) return setError("Please fill in your name, email address and research purpose.");
    if (!EMAIL_PATTERN.test(email.trim())) return setError("Please enter a valid email address.");
    if (scopes.length === 0) return setError("Please choose at least one dataset.");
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
      setError(failureMessage(cause));
    } finally {
      setSending(false);
    }
  };

  if (sent) {
    return (
      <ResearcherPortalShell title="Request access">
        <Card>
          <CardContent className="space-y-2 pt-6">
            <p role="status" className="font-medium text-emerald-800">Request received.</p>
            <p className="text-sm text-slate-700">
              An administrator will review it and reply to the email address you provided. Approved access is temporary.
            </p>
          </CardContent>
        </Card>
      </ResearcherPortalShell>
    );
  }

  return (
    <ResearcherPortalShell title="Request access">
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={(event) => void submit(event)} className="space-y-4" noValidate>
            <div className="space-y-1">
              <Label htmlFor="rr-name">Name</Label>
              <Input id="rr-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={150} autoComplete="name" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rr-email">Email</Label>
              <Input id="rr-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} autoComplete="email" aria-describedby="rr-email-help" />
              <p id="rr-email-help" className="text-xs text-slate-600">{EMAIL_HELPER_TEXT}</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="rr-org">Organization or institution (optional)</Label>
              <Input id="rr-org" value={organization} onChange={(event) => setOrganization(event.target.value)} maxLength={200} autoComplete="organization" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rr-purpose">Research purpose</Label>
              <Textarea id="rr-purpose" value={purpose} onChange={(event) => setPurpose(event.target.value)} rows={4} maxLength={2000} />
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Data you need</legend>
              {RESEARCH_DATASET_LIST.map((dataset) => (
                <label key={dataset.id} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={scopes.includes(dataset.scope)} onChange={() => toggle(dataset.scope)} />
                  <span><span className="font-medium">{dataset.label}</span> — {dataset.description}{dataset.note && <span className="mt-0.5 block text-xs text-slate-600">{dataset.note}</span>}</span>
                </label>
              ))}
              {COMING_SOON_DATASETS.map((item) => (
                <label key={item.label} className="flex items-start gap-2 text-sm text-slate-400">
                  <input type="checkbox" className="mt-1" disabled />
                  <span>{item.label} — coming soon</span>
                </label>
              ))}
            </fieldset>
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
            <Button type="submit" disabled={sending}>{sending ? "Sending…" : "Send request"}</Button>
          </form>
        </CardContent>
      </Card>
    </ResearcherPortalShell>
  );
}
