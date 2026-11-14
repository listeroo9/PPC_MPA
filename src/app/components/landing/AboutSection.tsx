import { Reveal } from "../ds/Reveal";

/**
 * #about: the editorial introduction to the system. Everything stated here is a capability the product has today; nothing is a statistic
 * or a claim about outcomes. One reveal unit (the whole composition).
 */

const ORGANISES = [
  ["Marine protected areas", "each with its location, classification and public description."],
  ["Spatial boundaries and zones", "the published boundary of an MPA and the management zones inside it."],
  ["Ordinances and their rules", "the legal basis for an MPA, with rules shown as pictograms."],
  ["Marine ecosystems", "mangrove, seagrass and coral reef information, where it is available."],
  ["Effectiveness assessments", "management effectiveness assessments, summarised for the public."],
];

const PUBLIC_CAN = [
  "See published MPA boundaries, zones, area and status on the public map.",
  "Read public descriptions and history for an MPA.",
  "View ordinance rules as pictograms and the public ordinance information.",
  "See the public effectiveness summary and approved incident summaries.",
  "Find the reporting contact for incidents.",
  "Request research data through the Researcher Portal.",
];

const MANAGEMENT_CAN = [
  "Keep MPA records, boundaries and zones up to date on the map editor.",
  "Maintain ordinance records and their rules.",
  "Record and manage field incidents.",
  "Run and review management effectiveness assessments.",
  "Send changes that need review through approvals.",
  "Administrators also manage users, settings, audit logs and research access.",
];

const RELATED = [
  ["Boundary and zones", "where it is, and how it is divided"],
  ["Ordinances and rules", "what applies there, and on what legal basis"],
  ["Ecosystems", "mangrove, seagrass and coral reef, where recorded"],
  ["Effectiveness assessments", "how well it is being managed"],
  ["Incident reports", "approved summaries of what has been reported"],
];

export function AboutSection({ description }: { description: string }) {
  return (
    <Reveal as="section" id="about" aria-labelledby="about-title" className="scroll-mt-20 border-b border-line">
      <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-24 lg:px-8 lg:py-28">
        <div className="grid gap-10 lg:grid-cols-12 lg:gap-16">
          <div className="lg:col-span-7">
            <p className="text-sm font-medium uppercase tracking-[0.18em] text-fg-secondary">About the system</p>
            <h2 id="about-title" tabIndex={-1} className="mt-4 font-display text-3xl font-semibold leading-[1.12] tracking-tight text-fg outline-none sm:text-4xl lg:text-5xl">
              A shared record of Puerto Princesa&apos;s marine protected areas
            </h2>
            <p className="mt-8 border-l-2 border-brand pl-5 font-display text-xl leading-snug text-fg sm:text-2xl">
              The Puerto Princesa MPA Dynamic Management and Spatial Information System brings boundaries, zones, ordinances, ecosystems and effectiveness assessments together in one place.
            </p>
            <div className="mt-8 max-w-2xl space-y-4 text-base leading-7 text-fg-secondary">
              <p>
                {description || "A Web-GIS platform for the spatial information and management of Puerto Princesa's marine protected areas."}
              </p>
              <p>
                Looking after a protected area depends on knowing where it is, which rules apply to it and how well it is being managed. The system keeps
                those records together, so the MPA management office and the public look at the same published boundaries and rules.
              </p>
            </div>
          </div>

          <div className="lg:col-span-5">
            <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-fg-secondary">What it organises</h3>
            <ul className="mt-4 divide-y divide-line border-y border-line">
              {ORGANISES.map(([title, text]) => (
                <li key={title} className="py-3.5 text-[0.9375rem] leading-6 text-fg-secondary"><span className="font-semibold text-fg">{title}</span>, {text}</li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-16 grid gap-10 lg:mt-24 lg:grid-cols-12 lg:gap-16">
          <div className="grid gap-10 sm:grid-cols-2 lg:col-span-8 lg:gap-12">
            <div>
              <h3 className="font-display text-2xl font-semibold text-fg">Public information</h3>
              <p className="mt-1 text-sm text-fg-muted">Open to everyone, no account needed.</p>
              <ul className="mt-5 space-y-3 text-[0.9375rem] leading-6 text-fg-secondary">
                {PUBLIC_CAN.map((item) => <li key={item} className="border-t border-line pt-3">{item}</li>)}
              </ul>
            </div>
            <div>
              <h3 className="font-display text-2xl font-semibold text-fg">Management tools</h3>
              <p className="mt-1 text-sm text-fg-muted">For the MPA management office. Staff and administrators sign in.</p>
              <ul className="mt-5 space-y-3 text-[0.9375rem] leading-6 text-fg-secondary">
                {MANAGEMENT_CAN.map((item) => <li key={item} className="border-t border-line pt-3">{item}</li>)}
              </ul>
            </div>
          </div>

          <figure className="lg:col-span-4" aria-labelledby="related-caption">
            <figcaption id="related-caption" className="text-sm font-semibold uppercase tracking-[0.14em] text-fg-secondary">How the records relate</figcaption>
            <div className="mt-4 rounded-lg border border-line bg-surface p-5">
              <p className="inline-block rounded-md bg-selected px-3 py-1.5 text-sm font-semibold text-fg">A marine protected area</p>
              <ul className="ml-4 mt-2 border-l border-line-strong">
                {RELATED.map(([title, text]) => (
                  <li key={title} className="relative py-2 pl-6 text-sm leading-5 text-fg-secondary before:absolute before:left-0 before:top-[1.15rem] before:h-px before:w-4 before:bg-line-strong">
                    <span className="font-semibold text-fg">{title}</span>
                    <span className="block text-fg-muted">{text}</span>
                  </li>
                ))}
              </ul>
            </div>
          </figure>
        </div>
      </div>
    </Reveal>
  );
}
