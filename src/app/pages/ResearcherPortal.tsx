import { Link } from "react-router";
import { ShieldCheck } from "lucide-react";
import ResearcherPortalShell from "../components/ResearcherPortalShell";
import { Reveal } from "../components/ds/Reveal";
import { Button } from "../components/ui/button";
import { RESEARCH_DATASET_LIST, shortFormatLabel } from "../lib/researchDatasets";

const STEPS = [
  {
    title: "Request access",
    body: "Send a short request describing your research and the datasets you need. An administrator reviews it, so approval is needed.",
  },
  {
    title: "Claim your Research token",
    body: "If approved, you receive a one-time link by email. Opening it takes you to the claim page, where your token is shown once. Copy it and keep it somewhere safe.",
  },
  {
    title: "Download authorized datasets",
    body: "Paste the token on the Download data page, check your access and download the datasets you were approved for.",
  },
];

const PRIVACY = [
  "The token stays in this page's memory only. It is not saved in browser storage, cookies or the page address.",
  "It is cleared when you press Finish, leave the page or close the tab.",
  "It is sent only to the Research API, and only the datasets your approved access includes can be downloaded.",
];

const ABOUT_ACCESS = [
  "Approved access is temporary.",
  "The token is shown once after you claim your access. Copy it straight away.",
  "You can reuse the token for as many downloads as you need while your access is active.",
  "Downloading data does not use up your token.",
  "When access expires, or an administrator revokes it, the token stops working.",
];

export default function ResearcherPortal() {
  return (
    <ResearcherPortalShell
      title="Research data from Puerto Princesa's marine protected areas"
      lead="Researchers can request temporary access to Puerto Princesa Marine Protected Area data and download it as Excel, JSON or GeoJSON. No account is needed."
    >
      <div className="space-y-14">
        <div className="flex flex-wrap gap-3">
          <Button asChild size="lg"><Link to="/researchers/request">Request access</Link></Button>
          <Button asChild size="lg" variant="secondary"><Link to="/researchers/data">I have a token — download data</Link></Button>
          <Button asChild size="lg" variant="secondary"><Link to="/researchers/request-status">Check request status</Link></Button>
          <Button asChild size="lg" variant="ghost"><Link to="/researchers/api-guide">API guide</Link></Button>
        </div>

        <section aria-labelledby="how-it-works" className="space-y-5">
          <h2 id="how-it-works" className="text-xl font-semibold text-fg">How it works</h2>
          <ol className="grid gap-6 md:grid-cols-3 md:gap-0">
            {STEPS.map((step, index) => (
              <li key={step.title} className="relative flex gap-4 md:block md:pr-8">
                <span
                  aria-hidden="true"
                  className="flex size-9 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface-raised text-base font-semibold text-link"
                >
                  {index + 1}
                </span>
                {index < STEPS.length - 1 && (
                  <span aria-hidden="true" className="absolute left-[2.25rem] right-3 top-[1.125rem] hidden h-px bg-line-strong md:block" />
                )}
                <div className="space-y-1.5 md:mt-4">
                  <h3 className="text-base font-semibold text-fg">{step.title}</h3>
                  <p className="text-[0.9375rem] leading-relaxed text-fg-secondary">{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        {/* The two sections below the fold reveal once as they scroll into view; the page itself (hero, actions, "How it works") is owned by the route entry. */}
        <Reveal as="section" aria-labelledby="datasets" className="space-y-5">
          <div className="space-y-1">
            <h2 id="datasets" className="text-xl font-semibold text-fg">Available datasets</h2>
            <p className="text-[0.9375rem] text-fg-secondary">Request the ones you need. You can only download what your approved access includes.</p>
          </div>
          <ul className="grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
            {RESEARCH_DATASET_LIST.map((dataset) => (
              <li key={dataset.id} className="space-y-2 border-t border-line pt-4">
                <h3 className="text-base font-semibold text-fg">{dataset.label}</h3>
                <p className="text-[0.9375rem] leading-relaxed text-fg-secondary">{dataset.summary}</p>
                <p className="text-sm text-fg-muted">{dataset.formats.map((format) => shortFormatLabel(dataset, format)).join(" · ")}</p>
              </li>
            ))}
          </ul>
        </Reveal>

        <Reveal as="section" aria-labelledby="privacy" className="glass-soft rounded-lg p-5 sm:p-6">
          <div className="mb-4 flex items-center gap-2">
            <ShieldCheck className="size-5 text-link" aria-hidden="true" />
            <h2 id="privacy" className="text-xl font-semibold text-fg">Your token and your privacy</h2>
          </div>
          <div className="grid gap-6 md:grid-cols-2 md:gap-10">
            <div className="space-y-2">
              <h3 className="text-base font-semibold text-fg">How the portal handles your token</h3>
              <ul className="list-disc space-y-2 pl-5 text-[0.9375rem] leading-relaxed text-fg-secondary">
                {PRIVACY.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>
            <div className="space-y-2">
              <h3 className="text-base font-semibold text-fg">About your access</h3>
              <ul className="list-disc space-y-2 pl-5 text-[0.9375rem] leading-relaxed text-fg-secondary">
                {ABOUT_ACCESS.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>
          </div>
        </Reveal>
      </div>
    </ResearcherPortalShell>
  );
}
