import { Link } from "react-router";
import { FlaskConical, LogIn, Map } from "lucide-react";

import { Reveal } from "../ds/Reveal";
import { Button } from "../ui/button";
import { RESEARCH_DATASET_LIST } from "../../lib/researchDatasets";
import { followAboutAnchor } from "../../lib/sectionAnchor";
import type { SystemSettings } from "../../lib/systemSettings";

/** Effectiveness and reporting, the Researcher section and the closing band + footer. Each composition is ONE reveal unit. */

const eyebrow = "text-sm font-medium uppercase tracking-[0.18em] text-fg-secondary";
const h2 = "mt-3 font-display text-3xl font-semibold leading-[1.12] tracking-tight text-fg sm:text-4xl lg:text-5xl";

const REPORT_STEPS = [
  ["Logged in the field", "Field staff record an incident in the system."],
  ["Reviewed by management", "The management office reviews it before it can be shown."],
  ["Summarised publicly", "Only approved incident summaries appear on the public map."],
];

export function EffectivenessSection() {
  return (
    <Reveal as="section" aria-labelledby="effectiveness-title" className="border-b border-line">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-16 sm:px-6 sm:py-24 lg:grid-cols-12 lg:gap-16 lg:px-8 lg:py-28">
        {/* visual left on desktop, after the text on phones */}
        <ol className="order-2 space-y-0 lg:order-1 lg:col-span-5" aria-label="How an incident reaches the public summary">
          {REPORT_STEPS.map(([title, text], index) => (
            <li key={title} className="relative flex gap-4 pb-8 last:pb-0">
              {index < REPORT_STEPS.length - 1 && <span aria-hidden="true" className="absolute left-[1.0625rem] top-9 h-[calc(100%-2.25rem)] w-px bg-line-strong" />}
              <span aria-hidden="true" className="grid size-[2.125rem] shrink-0 place-items-center rounded-full border border-line-strong bg-surface text-sm font-semibold text-link">{index + 1}</span>
              <div>
                <p className="text-base font-semibold text-fg">{title}</p>
                <p className="mt-1 text-[0.9375rem] leading-6 text-fg-secondary">{text}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className="order-1 lg:order-2 lg:col-span-7">
          <p className={eyebrow}>Effectiveness and reporting</p>
          <h2 id="effectiveness-title" className={h2}>How well an area is managed, and what has been reported</h2>
          <div className="mt-6 max-w-2xl space-y-4 text-base leading-7 text-fg-secondary">
            <p>
              A management effectiveness assessment looks at how well a protected area is being managed. The public map shows a summary of the
              assessments that have been reviewed.
            </p>
            <p>
              Incident reporting works alongside it. Incidents are recorded by field staff and reviewed by the management office, and the public map
              shows only the approved summaries, together with the contact for reporting an incident.
            </p>
          </div>
          {/* content slot: explanation of the effectiveness levels, once the office approves the wording */}
        </div>
      </div>
    </Reveal>
  );
}

export function ResearchersSection() {
  return (
    <Reveal as="section" aria-labelledby="researchers-title" className="border-b border-line">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-16 sm:px-6 sm:py-24 lg:grid-cols-12 lg:gap-16 lg:px-8 lg:py-28">
        <div className="lg:col-span-6">
          <p className={eyebrow}>For researchers</p>
          <h2 id="researchers-title" className={h2}>Request access to the data</h2>
          <p className="mt-6 max-w-xl text-base leading-7 text-fg-secondary">
            Researchers can request temporary access to Puerto Princesa Marine Protected Area data and download it as Excel, JSON or GeoJSON. Access is by request: an
            administrator reviews each one, and no account is needed.
          </p>
          <ul className="mt-8 grid gap-x-8 gap-y-5 sm:grid-cols-2">
            {RESEARCH_DATASET_LIST.map((dataset) => (
              <li key={dataset.id} className="border-t border-line pt-3">
                <p className="text-base font-semibold text-fg">{dataset.label}</p>
                <p className="mt-1 text-sm leading-5 text-fg-muted">{dataset.summary}</p>
              </li>
            ))}
          </ul>
        </div>
        <div className="lg:col-span-5 lg:col-start-8">
          <div className="glass-soft rounded-lg p-6 sm:p-8">
            <h3 className="font-display text-2xl font-semibold text-fg">How access works</h3>
            <ol className="mt-5 space-y-4 text-[0.9375rem] leading-6 text-fg-secondary">
              <li><span className="font-semibold text-fg">Send a request</span> describing your research and the datasets you need.</li>
              <li><span className="font-semibold text-fg">An administrator reviews it.</span> Approved access is temporary.</li>
              <li><span className="font-semibold text-fg">Claim your token</span> from the one-time link you receive, then download the datasets you were approved for.</li>
            </ol>
            <Button asChild size="lg" className="mt-7 h-12 w-full px-6 text-base">
              <Link to="/researchers"><FlaskConical aria-hidden="true" />Go to the Researcher Portal</Link>
            </Button>
          </div>
        </div>
      </div>
    </Reveal>
  );
}

/** The three ways in, once more (the only repeat of the hero's choices). */
export function StartBand() {
  const choices = [
    { to: "/view-map", icon: Map, title: "Explore the map", text: "Published boundaries, zones, ordinances and effectiveness summaries." },
    { to: "/researchers", icon: FlaskConical, title: "Researcher Portal", text: "Request temporary access to the data." },
    { to: "/login", icon: LogIn, title: "Management login", text: "For the MPA management office: Admin and Staff." },
  ];
  return (
    <Reveal as="section" aria-labelledby="start-title" className="border-b border-line">
      <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
        <h2 id="start-title" className="font-display text-3xl font-semibold tracking-tight text-fg sm:text-4xl">Where to start</h2>
        <ul className="mt-8 grid gap-px overflow-hidden rounded-lg border border-line bg-line md:grid-cols-3">
          {choices.map((choice) => (
            <li key={choice.to} className="bg-surface">
              <Link to={choice.to} className="group flex h-full min-h-11 flex-col gap-2 p-6 outline-none transition-colors hover:bg-hover-solid focus-visible:bg-hover-solid focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
                <span className="flex items-center gap-2 text-base font-semibold text-fg"><choice.icon className="size-5 text-link" aria-hidden="true" />{choice.title}</span>
                <span className="text-sm leading-6 text-fg-secondary">{choice.text}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </Reveal>
  );
}

/** The site footer: it is outside <main>, so it is the page's contentinfo landmark. */
export function SiteFooter({ settings }: { settings: SystemSettings["systemInformation"] }) {
  const phone = settings.contactPhone?.trim();
  const email = settings.contactEmail?.trim();
  return (
    <footer className="pb-[var(--safe-bottom)]">
      <div className="mx-auto grid max-w-7xl gap-8 px-4 py-10 text-sm text-fg-secondary sm:px-6 md:grid-cols-12 lg:px-8">
        <div className="md:col-span-6">
          <p className="text-base font-semibold text-fg">{settings.name}</p>
          {settings.organization && <p className="mt-1">{settings.organization}</p>}
          {(email || phone) && (
            <p className="mt-3 space-x-4">
              {email && <a href={`mailto:${email}`} className="inline-flex min-h-8 items-center text-link underline-offset-2 hover:underline pointer-coarse:min-h-11">{email}</a>}
              {phone && <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="inline-flex min-h-8 items-center text-link underline-offset-2 hover:underline pointer-coarse:min-h-11">{phone}</a>}
            </p>
          )}
        </div>
        <nav aria-label="Footer" className="md:col-span-6 md:justify-self-end">
          <ul className="flex flex-wrap gap-x-6 gap-y-1">
            <li><a href="#about" onClick={(event) => followAboutAnchor(event)} className="inline-flex min-h-8 items-center hover:text-fg hover:underline pointer-coarse:min-h-11">About</a></li>
            <li><Link to="/view-map" className="inline-flex min-h-8 items-center hover:text-fg hover:underline pointer-coarse:min-h-11">Public map</Link></li>
            <li><Link to="/researchers" className="inline-flex min-h-8 items-center hover:text-fg hover:underline pointer-coarse:min-h-11">Researcher Portal</Link></li>
            <li><Link to="/login" className="inline-flex min-h-8 items-center hover:text-fg hover:underline pointer-coarse:min-h-11">Management login</Link></li>
          </ul>
        </nav>
        <p className="border-t border-line pt-6 md:col-span-12">&copy; 2026 Marine Protected Areas</p>
      </div>
    </footer>
  );
}
