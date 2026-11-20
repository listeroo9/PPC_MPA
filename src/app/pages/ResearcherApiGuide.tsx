import type { ReactNode } from "react";
import { Link } from "react-router";
import { apiBaseUrl } from "../api/client";
import { InlineAlert } from "../components/ds/InlineAlert";
import ResearcherPortalShell from "../components/ResearcherPortalShell";
import { RESEARCH_DATASET_LIST } from "../lib/researchDatasets";

/**
 * Research API guide (Phase 2C-F). Every route, parameter, limit and status below mirrors the implemented
 * backend (backend/apps/research: data_urls.py, access_views.py, access_scope.py, views.py, pagination.py,
 * throttles.py). Examples use placeholders only: no real token, credential, record or person.
 */

const BASE = `${apiBaseUrl.replace(/\/+$/, "")}/research`;

const ROUTES: Record<string, { list: string[]; detail: string[]; filter: "mpa" | "ordinance" }> = {
  "mpa-records": { list: ["/mpas/"], detail: ["/mpas/{mpa_id}/"], filter: "mpa" },
  "mpa-boundaries": { list: ["/mpas.geojson"], detail: ["/mpas/{mpa_id}/boundary/", "/mpas/{mpa_id}/boundary.geojson"], filter: "mpa" },
  ordinances: { list: ["/ordinances/"], detail: ["/ordinances/{ordinance_id}/"], filter: "ordinance" },
  "effectiveness-assessments": { list: ["/effectiveness-assessments/"], detail: ["/effectiveness-assessments/{assessment_id}/"], filter: "mpa" },
  ecosystems: { list: ["/ecosystems/"], detail: ["/ecosystems/{record_id}/"], filter: "mpa" },
  "incident-statistics": { list: ["/incident-statistics/"], detail: [], filter: "mpa" },
};

const ACCESS_EXAMPLE = `{
  "credential": {
    "name": "Coral cover study",
    "organization": "Example University",
    "token_prefix": "a1b2c3d4e5f6",
    "expires_at": "2026-12-31T00:00:00Z"
  },
  "datasets": [
    {
      "scope": "mpas:read",
      "target_kind": "mpa",
      "target_mode": "selected",
      "target_filter": "mpa",
      "targets": [
        { "id": "00000000-0000-4000-8000-000000000001", "label": "Example Reef MPA", "currently_available": true },
        { "id": "00000000-0000-4000-8000-000000000002", "label": null, "currently_available": false }
      ]
    },
    {
      "scope": "ecosystems:read",
      "target_kind": "mpa",
      "target_mode": "all",
      "target_filter": "mpa"
    }
  ],
  "limits": { "rate": "120/min", "page_size_default": 25, "page_size_max": 100 }
}`;

const STATUS_ROWS: Array<[string, string]> = [
  ["200", "Success. Lists are paginated; a filter outside your access simply matches nothing."],
  ["400", "Malformed request: a bad, repeated or wrong-kind target filter (for example ?ordinance= on an MPA dataset), an invalid page_size, or a credential placed in the URL."],
  ["401", "The token is missing, invalid, expired or revoked. These look the same on purpose."],
  ["403", "Your access does not include this dataset (never granted, or revoked)."],
  ["404", "The record does not exist, is not available for research, or is not one of your approved records. These look the same on purpose."],
  ["405", "Only GET, HEAD and OPTIONS are accepted. The Research API is read-only."],
  ["429", "Too many requests. Wait and retry; the Retry-After header says how long."],
  ["503", "The service cannot check rate limits right now, so it refuses rather than allowing unlimited use. Retry later."],
];

function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-surface-raised px-1 py-0.5 font-mono text-[0.8125rem] text-fg">{children}</code>;
}

function Block({ label, children }: { label: string; children: string }) {
  return (
    <pre aria-label={label} tabIndex={0} className="max-w-full overflow-x-auto rounded-md border border-line bg-canvas p-3 font-mono text-[0.8125rem] leading-relaxed text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
      <code>{children}</code>
    </pre>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="min-w-0 space-y-3">
      <h2 id={id} className="text-xl font-semibold text-fg">{title}</h2>
      <div className="min-w-0 space-y-3 text-[0.9375rem] leading-relaxed text-fg-secondary">{children}</div>
    </section>
  );
}

const CONTENTS: Array<[string, string]> = [
  ["guide-auth", "Authentication"],
  ["guide-permissions", "Datasets and records"],
  ["guide-access", "Your access: /research/access/"],
  ["guide-routes", "Dataset routes"],
  ["guide-filters", "Record filters"],
  ["guide-pagination", "Pagination and limits"],
  ["guide-errors", "Status codes"],
  ["guide-lifetime", "Expiry and revocation"],
  ["guide-download", "Downloading data"],
];

export default function ResearcherApiGuide() {
  return (
    <ResearcherPortalShell
      title="Research API guide"
      lead="How to read the data you were approved for from your own scripts and tools. The API is read-only and every request needs your Research token."
    >
      <div className="grid gap-10 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-12">
        <nav aria-label="On this page" className="h-fit lg:sticky lg:top-6">
          <p className="mb-2 text-sm font-semibold text-fg">On this page</p>
          <ul className="space-y-1 text-sm">
            {CONTENTS.map(([id, label]) => (
              <li key={id}><a href={`#${id}`} className="text-link underline-offset-2 hover:underline">{label}</a></li>
            ))}
          </ul>
        </nav>

        <div className="min-w-0 space-y-12">
          <InlineAlert tone="info">
            <p>
              A Research token is a read-only API credential for approved datasets. It is not an account: it cannot sign in to the
              management dashboard, and dashboard sign-ins cannot be used with the Research API.
            </p>
          </InlineAlert>

          <Section id="guide-auth" title="Authentication">
            <p>Send your token in the <Code>Authorization</Code> header of every request, and nowhere else:</p>
            <Block label="Authorization header">{"Authorization: Bearer $PPC_RESEARCH_TOKEN"}</Block>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>Never put the token in a URL. Requests with credential-like query parameters (such as <Code>token</Code>, <Code>api_key</Code> or <Code>access_token</Code>) are refused with 400.</li>
              <li>Keep the token out of code you share, logs, screenshots and notebooks you publish. Read it from an environment variable or a password manager.</li>
              <li>Using the token does not use it up; it works for every request until it expires or is revoked.</li>
              <li>The examples on this page use <Code>$PPC_RESEARCH_TOKEN</Code> as a placeholder for your own token.</li>
            </ul>
          </Section>

          <Section id="guide-permissions" title="Datasets and records">
            <p>Your access has two parts, decided separately for each dataset when your request is approved:</p>
            <ol className="list-decimal space-y-1.5 pl-5">
              <li><strong className="text-fg">Which datasets</strong> you may read (for example MPA Records and Ecosystems). A dataset outside your access returns 403.</li>
              <li><strong className="text-fg">Which records</strong> within each dataset: either <em>specific approved records</em> (one or several MPAs, or one or several ordinances) or <em>all eligible records</em>.</li>
            </ol>
            <p>
              Ordinances are approved by ordinance. Every other dataset is approved by MPA: for example, Ecosystems approved for one MPA returns only that MPA's ecosystem records.
              Approval of one dataset never implies another; an approved MPA does not give you its ordinances.
            </p>
            <p>
              <strong className="text-fg">All eligible records</strong> is evaluated on every request: records that become eligible for research during your access are included, and records
              that stop being eligible disappear immediately. <strong className="text-fg">Specific records</strong> stay limited to the records that were approved; if one of them is
              temporarily not available for research, it is left out until it becomes available again.
            </p>
            <p>An administrator may revoke a single dataset of your access; the others keep working.</p>
          </Section>

          <Section id="guide-access" title="Your access: /research/access/">
            <p>
              <Code>GET /research/access/</Code> describes exactly what your token may read right now. It needs no dataset permission and returns only your own access.
              For datasets approved as all eligible records it lists no records: it is not a way to browse records.
            </p>
            <Block label="Access request example">{`curl -H "Authorization: Bearer $PPC_RESEARCH_TOKEN" \\\n  "${BASE}/access/"`}</Block>
            <Block label="Access response example">{ACCESS_EXAMPLE}</Block>
            <ul className="list-disc space-y-1.5 pl-5">
              <li><Code>target_mode</Code> is <Code>selected</Code> (only the listed records) or <Code>all</Code> (all eligible records).</li>
              <li><Code>currently_available</Code> tells you whether an approved record can be read right now. An unavailable record has no label and no reason.</li>
              <li><Code>target_filter</Code> is the query parameter that narrows this dataset (see Record filters).</li>
              <li><Code>expires_at</Code> is null when the token has no expiry date.</li>
            </ul>
          </Section>

          <Section id="guide-routes" title="Dataset routes">
            <p>All routes are relative to <Code>{BASE}</Code> and accept GET only.</p>
            <div role="region" aria-label="Dataset routes table" tabIndex={0} className="overflow-x-auto rounded-md border border-line focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
              <table className="w-full min-w-[36rem] text-left text-sm">
                <caption className="sr-only">Research API datasets and routes</caption>
                <thead className="bg-surface-raised text-fg">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-semibold">Dataset</th>
                    <th scope="col" className="px-3 py-2 font-semibold">Permission</th>
                    <th scope="col" className="px-3 py-2 font-semibold">List</th>
                    <th scope="col" className="px-3 py-2 font-semibold">Single record</th>
                    <th scope="col" className="px-3 py-2 font-semibold">Filter</th>
                  </tr>
                </thead>
                <tbody>
                  {RESEARCH_DATASET_LIST.map((dataset) => {
                    const routes = ROUTES[dataset.id];
                    return (
                      <tr key={dataset.id} className="border-t border-line align-top" data-guide-route={dataset.scope}>
                        <th scope="row" className="px-3 py-2 font-medium text-fg">{dataset.label}</th>
                        <td className="px-3 py-2"><Code>{dataset.scope}</Code></td>
                        <td className="px-3 py-2">{routes.list.map((path) => <div key={path}><Code>{path}</Code></div>)}</td>
                        <td className="px-3 py-2">{routes.detail.length ? routes.detail.map((path) => <div key={path}><Code>{path}</Code></div>) : "None (aggregates only)"}</td>
                        <td className="px-3 py-2"><Code>?{routes.filter}=</Code></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p>
              Boundary routes return only current, verified boundaries. Incident Statistics returns yearly totals per MPA; the severity and resolution breakdowns of small totals
              are suppressed. Individual incident reports, exact locations and identities are never available.
            </p>
          </Section>

          <Section id="guide-filters" title="Record filters">
            <p>
              List routes accept one optional filter: <Code>?mpa=&lt;uuid&gt;</Code> for MPA-based datasets, or <Code>?ordinance=&lt;uuid&gt;</Code> for Ordinances.
              A filter only narrows your access; it can never widen it.
            </p>
            <Block label="Filtered list example">{`curl -H "Authorization: Bearer $PPC_RESEARCH_TOKEN" \\\n  "${BASE}/ecosystems/?mpa=00000000-0000-4000-8000-000000000001&page_size=100"`}</Block>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>A record outside your approved records returns an empty list, exactly like a record with no data.</li>
              <li>Give at most one value. A malformed id, a repeated filter or the other dataset's filter returns 400.</li>
              <li>Single-record routes return 404 for any record outside your approved records.</li>
              <li>Pagination links keep your filter, so following <Code>next</Code> stays within it.</li>
            </ul>
          </Section>

          <Section id="guide-pagination" title="Pagination and limits">
            <ul className="list-disc space-y-1.5 pl-5">
              <li>Lists return <Code>count</Code>, <Code>next</Code>, <Code>previous</Code> and <Code>results</Code>. Use <Code>page</Code> and <Code>page_size</Code> (default 25, maximum 100).</li>
              <li><Code>/mpas.geojson</Code> is a GeoJSON FeatureCollection paginated by MPA, with <Code>numberMatched</Code>, <Code>numberReturned</Code>, <Code>next</Code> and <Code>previous</Code>.</li>
              <li>Follow <Code>next</Code> until it is null. Links carry only the page, the page size and your filter.</li>
              <li>Each token is rate limited (by default 120 requests per minute); <Code>limits.rate</Code> in your access summary shows the current value.</li>
            </ul>
          </Section>

          <Section id="guide-errors" title="Status codes">
            <div role="region" aria-label="Status codes table" tabIndex={0} className="overflow-x-auto rounded-md border border-line focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
              <table className="w-full min-w-[28rem] text-left text-sm">
                <caption className="sr-only">Research API status codes</caption>
                <thead className="bg-surface-raised text-fg">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-semibold">Status</th>
                    <th scope="col" className="px-3 py-2 font-semibold">Meaning</th>
                  </tr>
                </thead>
                <tbody>
                  {STATUS_ROWS.map(([code, meaning]) => (
                    <tr key={code} className="border-t border-line align-top">
                      <th scope="row" className="px-3 py-2 font-mono text-fg">{code}</th>
                      <td className="px-3 py-2">{meaning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>Error bodies carry a short <Code>detail</Code> message. Data responses must not be cached (<Code>Cache-Control: private, no-store</Code>).</p>
          </Section>

          <Section id="guide-lifetime" title="Expiry and revocation">
            <ul className="list-disc space-y-1.5 pl-5">
              <li>Approved access is temporary. After <Code>expires_at</Code> the token returns 401.</li>
              <li>An administrator can revoke the whole token (401) or a single dataset (403 for that dataset only).</li>
              <li>A lost token cannot be shown again. Contact the program office, or send a new request.</li>
            </ul>
          </Section>

          <Section id="guide-download" title="Downloading data">
            <p>
              You do not need to write code: the <Link to="/researchers/data" className="text-link underline underline-offset-2">Download data</Link> page checks your access and
              builds complete Excel, JSON or GeoJSON files (or one ZIP of everything) in your browser, following every page for you. It can also narrow a download to one of
              your approved records.
            </p>
            <p>
              Still waiting for approval? <Link to="/researchers/request-status" className="text-link underline underline-offset-2">Check your request status</Link> with the reference and status code you saved.
            </p>
          </Section>
        </div>
      </div>
    </ResearcherPortalShell>
  );
}
