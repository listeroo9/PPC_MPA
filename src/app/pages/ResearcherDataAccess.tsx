import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Eye, EyeOff, Loader2, PackageOpen } from "lucide-react";
import { Link } from "react-router";
import {
  filterableTargets,
  getResearchAccess,
  selectedScopeText,
  prepareResearchDownload,
  prepareResearchPackage,
  prepareResearchWorkbook,
  type PackageSummary,
  type ResearchAccessDataset,
  type ResearchAccessSummary,
} from "../api/researchDownloads";
import { Field } from "../components/ds/Field";
import { FormSection } from "../components/ds/FormSection";
import { InlineAlert } from "../components/ds/InlineAlert";
import { StatusBadge } from "../components/ds/StatusBadge";
import ResearcherPortalShell from "../components/ResearcherPortalShell";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import {
  RESEARCH_DATASETS,
  RESEARCH_DATASET_LIST,
  datasetNoun,
  defaultFormat,
  formatLabel,
  shortFormatLabel,
  type ResearchDatasetId,
  type ResearchFormat,
} from "../lib/researchDatasets";
import { ResearchDataError, browserDownloadEnvironment, saveBinaryFile, saveTextFile, type ResearchDataErrorKind } from "../lib/researchExport";

/**
 * Token → check access → download. The token lives ONLY in this component's state: never in a URL,
 * storage, cookie, console or error text. It is cleared on Finish, on pagehide (also defeats
 * bfcache restore) and on unmount, and in-flight requests are aborted at the same time.
 *
 * Phase 2C-F: "Check access" reads the credential's own effective access (`GET /research/access/`) once:
 * which datasets it covers, whether each covers all eligible records or specific approved records, and
 * which of those are currently available. Nothing is probed. A download can be narrowed to one approved,
 * currently available record; the backend intersects it with the grant, so the filter can only narrow.
 * The access summary is never used to discover records: an all-records dataset lists none.
 */

const ALL = "all" as const;
const WHOLE_ACCESS = "";
type Selection = ResearchDatasetId | typeof ALL;

const SHORT_FORMAT: Record<ResearchFormat, string> = { xlsx: "Excel", json: "JSON", geojson: "GeoJSON" };

type Access =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "ok"; summary: ResearchAccessSummary }
  | { state: "error"; message: string; kind?: ResearchDataErrorKind };

type Download =
  | { state: "idle" }
  | { state: "running"; page: number; label?: string }
  | { state: "done"; count: number; filename: string; summary?: PackageSummary; filterLabel?: string; scopeText?: string }
  | { state: "empty" }
  | { state: "error"; message: string; kind?: ResearchDataErrorKind };

function messageOf(error: unknown): string {
  if (error instanceof ResearchDataError) return error.message;
  return "Something went wrong. Please try again.";
}

function kindOf(error: unknown): ResearchDataErrorKind | undefined {
  return error instanceof ResearchDataError ? error.kind : undefined;
}

/** Something the researcher can fix or wait out is a warning; a failure of the service or the export is an error. */
function errorTone(kind: ResearchDataErrorKind | undefined): "warning" | "danger" {
  return kind === "invalid_token" || kind === "scope_denied" || kind === "throttled" || kind === "aborted" || kind === "invalid_filter" ? "warning" : "danger";
}

function formatDate(value: string | null): string {
  if (!value) return "No expiry date";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function grantFor(summary: ResearchAccessSummary, id: ResearchDatasetId): ResearchAccessDataset | undefined {
  return summary.datasets.find((entry) => entry.dataset.id === id);
}

/** What can be downloaded for the selected dataset with this access. */
type Readiness = "unchecked" | "not_granted" | "none_available" | "ready";

function readiness(access: Access, selection: Selection): Readiness {
  if (access.state !== "ok") return "unchecked";
  if (selection === ALL) return access.summary.datasets.length > 0 ? "ready" : "not_granted";
  const grant = grantFor(access.summary, selection);
  if (!grant) return "not_granted";
  if (grant.targetMode === "selected" && filterableTargets(grant).length === 0) return "none_available";
  return "ready";
}

/** Status shown in the Access summary (semantic status key + plain label; never colour alone). */
function summaryBadge(access: Access, download: Download, ready: Readiness): { status: string; label: string } {
  if (download.state === "running") return { status: "pending", label: "Preparing download" };
  if (download.state === "done") return { status: "active", label: "Downloaded" };
  if (download.state === "empty") return { status: "unresolved", label: "No data yet" };
  if (download.state === "error") return { status: "rejected", label: "Download failed" };
  switch (access.state) {
    case "idle": return { status: "draft", label: "Not checked yet" };
    case "checking": return { status: "pending", label: "Checking" };
    case "ok":
      if (ready === "not_granted") return { status: "returned", label: "Not in your access" };
      if (ready === "none_available") return { status: "unresolved", label: "No records available now" };
      return { status: "active", label: "Can download" };
    case "error":
      if (access.kind === "invalid_token") return { status: "rejected", label: "Token not accepted" };
      if (access.kind === "throttled") return { status: "returned", label: "Try again later" };
      return { status: "rejected", label: "Couldn't check" };
  }
}

function list(labels: string[]): string {
  return labels.join(", ");
}

function SummaryText({ summary, prefix }: { summary: PackageSummary; prefix: string }) {
  return (
    <>
      {prefix} {summary.included.length > 0 ? `Datasets with data: ${list(summary.included)}.` : "None of the datasets you can read has any records."}
      {summary.empty.length > 0 && ` Authorized but empty: ${list(summary.empty)}.`}
      {summary.notIncluded.length > 0 && ` Not included in your access: ${list(summary.notIncluded)}.`}
    </>
  );
}

function scopeText(grant: ResearchAccessDataset): string {
  if (grant.targetMode === "all") return "All eligible records";
  const available = filterableTargets(grant).length;
  const total = grant.targets.length;
  return `${total} approved record${total === 1 ? "" : "s"}${available < total ? ` (${available} available now)` : ""}`;
}

export default function ResearcherDataAccess() {
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const [selection, setSelection] = useState<Selection>("mpa-records");
  const [filterId, setFilterId] = useState<string>(WHOLE_ACCESS);
  const [format, setFormat] = useState<ResearchFormat>(defaultFormat(RESEARCH_DATASETS["mpa-records"]));
  const [access, setAccess] = useState<Access>({ state: "idle" });
  const [download, setDownload] = useState<Download>({ state: "idle" });
  const controller = useRef<AbortController | null>(null);
  const dataset = selection === ALL ? null : RESEARCH_DATASETS[selection];

  const clearAll = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    setToken("");
    setShow(false);
    setFilterId(WHOLE_ACCESS);
    setAccess({ state: "idle" });
    setDownload({ state: "idle" });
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
      controller.current?.abort();
      controller.current = null;
    };
  }, [clearAll]);

  const begin = () => {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    return next;
  };

  const check = async () => {
    const run = begin();
    setDownload({ state: "idle" });
    setFilterId(WHOLE_ACCESS);
    setAccess({ state: "checking" });
    try {
      const summary = await getResearchAccess(token, { signal: run.signal });
      if (!run.signal.aborted) setAccess({ state: "ok", summary });
    } catch (error) {
      if (!run.signal.aborted) setAccess({ state: "error", message: messageOf(error), kind: kindOf(error) });
    }
  };

  const grant = access.state === "ok" && dataset ? grantFor(access.summary, dataset.id) : undefined;
  const filterOptions = grant ? filterableTargets(grant) : [];
  // Only an approved, currently available record of THIS dataset can be a filter; anything else means "whole access".
  const filter = filterOptions.find((target) => target.id === filterId);
  const ready = readiness(access, selection);

  const start = async () => {
    const run = begin();
    setDownload({ state: "running", page: 1 });
    try {
      if (dataset === null) {
        const prepared = await prepareResearchPackage(token, {
          signal: run.signal,
          onProgress: ({ page, dataset: current }) => {
            if (!run.signal.aborted) setDownload({ state: "running", page, label: current ? `${current.label} (${current.index} of ${current.total})` : undefined });
          },
        });
        if (run.signal.aborted) return;
        saveBinaryFile(prepared.filename, prepared.mime, prepared.bytes, browserDownloadEnvironment());
        setDownload({ state: "done", count: prepared.summary.included.length, filename: prepared.filename, summary: prepared.summary });
        return;
      }
      const onProgress = ({ page }: { page: number }) => { if (!run.signal.aborted) setDownload({ state: "running", page }); };
      const scope = !filter && grant ? selectedScopeText(grant) : undefined;
      const options = { signal: run.signal, onProgress, filter: filter ? { id: filter.id, label: filter.label } : undefined, recordsIncluded: scope };
      const prepared = format === "xlsx"
        ? await prepareResearchWorkbook(token, dataset, options)
        : await prepareResearchDownload(token, dataset, options);
      if (run.signal.aborted) return;
      // Nothing to save: the access is valid but no record is available right now.
      if (prepared.count === 0) {
        setDownload({ state: "empty" });
        return;
      }
      if ("bytes" in prepared) saveBinaryFile(prepared.filename, prepared.mime, prepared.bytes, browserDownloadEnvironment());
      else saveTextFile(prepared.filename, prepared.mime, prepared.text, browserDownloadEnvironment());
      setDownload({ state: "done", count: prepared.count, filename: prepared.filename, filterLabel: filter?.label, scopeText: scope });
    } catch (error) {
      if (run.signal.aborted) {
        setDownload({ state: "idle" });
        return;
      }
      setDownload({ state: "error", message: messageOf(error), kind: kindOf(error) });
    }
  };

  const cancel = () => controller.current?.abort();
  const running = download.state === "running";
  const buttonLabel = dataset === null ? "Download all available datasets (ZIP)" : `Download ${dataset.label} (${SHORT_FORMAT[format]})`;

  const resetToken = () => { setAccess({ state: "idle" }); setDownload({ state: "idle" }); setFilterId(WHOLE_ACCESS); };

  const accessTone = access.state === "error" ? errorTone(access.kind) : "danger";
  const summaryStatus = summaryBadge(access, download, ready);
  const formatText = dataset === null ? "ZIP package (Excel + JSON/GeoJSON)" : formatLabel(dataset, format);
  const tokenRejected = access.state === "error" && access.kind === "invalid_token";
  const recordsText = dataset === null
    ? "Everything in your access"
    : filter
      ? `Only: ${filter.label}`
      : grant
        ? scopeText(grant)
        : "—";

  return (
    <ResearcherPortalShell
      title="Download data"
      lead={<>Enter your Research token, check your access and download what you were approved for. Your token is only used in this page. Using the API from your own programs? See the <Link to="/researchers/api-guide" className="text-link underline underline-offset-2">API guide</Link>.</>}
    >
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-12">
        {/* No <form>: password managers must not offer to save the token. */}
        <div className="min-w-0 space-y-10">
          <FormSection id="rd-step-token" step={1} title="Enter your token and check your access">
            <div className="space-y-4">
              <Field
                id="rd-token"
                label="Access token"
                hint="Paste the token you copied when you claimed your access. It stays in this page only and is cleared when you press Finish or leave the page."
              >
                <div className="flex gap-2">
                  <Input
                    id="rd-token"
                    type={show ? "text" : "password"}
                    value={token}
                    onChange={(event) => { setToken(event.target.value); resetToken(); }}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-1p-ignore
                    data-lpignore="true"
                    className="min-w-0 font-mono text-sm"
                    disabled={running}
                    aria-invalid={tokenRejected ? true : undefined}
                    aria-describedby={[tokenRejected ? "rd-access-error" : null, "rd-token-hint"].filter(Boolean).join(" ")}
                  />
                  <Button type="button" variant="secondary" onClick={() => setShow((value) => !value)} aria-label={show ? "Hide token" : "Show token"} className="shrink-0">
                    {show ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                    {show ? "Hide" : "Show"}
                  </Button>
                </div>
              </Field>
              <Button
                type="button"
                size="lg"
                variant={access.state === "ok" ? "secondary" : "default"}
                onClick={() => void check()}
                disabled={!token.trim() || access.state === "checking" || running}
              >
                {access.state === "checking" ? "Checking…" : "Check access"}
              </Button>
              {access.state === "checking" && <p role="status" className="text-sm text-fg-muted">Checking your access…</p>}
              {access.state === "error" && (
                <InlineAlert tone={accessTone} role="alert" id="rd-access-error" motion="enter"><p>{access.message}</p></InlineAlert>
              )}
              {access.state === "ok" && <AccessOverview summary={access.summary} />}
            </div>
          </FormSection>

          <FormSection id="rd-step-dataset" step={2} title="Choose a dataset">
            <div className="space-y-3">
              <Field id="rd-dataset" label="Dataset">
                <select
                  id="rd-dataset"
                  value={selection}
                  disabled={running}
                  onChange={(event) => {
                    const next = event.target.value as Selection;
                    setSelection(next);
                    setFilterId(WHOLE_ACCESS);
                    if (next !== ALL) setFormat(defaultFormat(RESEARCH_DATASETS[next]));
                    setDownload({ state: "idle" });
                  }}
                  className={SELECT_CLASS}
                >
                  {RESEARCH_DATASET_LIST.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}{access.state === "ok" && !grantFor(access.summary, item.id) ? " (not in your access)" : ""}
                    </option>
                  ))}
                  <option value={ALL}>All available datasets (ZIP)</option>
                </select>
              </Field>
              {dataset !== null && (
                <div className="space-y-2 border-l-2 border-line-strong pl-4">
                  <p className="text-[0.9375rem] leading-relaxed text-fg-secondary">{dataset.description}</p>
                  <p className="text-sm text-fg-muted">Formats: {dataset.formats.map((value) => shortFormatLabel(dataset, value)).join(" · ")}</p>
                  {dataset.note && <p id="rd-dataset-note" className="text-sm leading-relaxed text-fg-muted">{dataset.note}</p>}
                </div>
              )}
              {dataset !== null && grant && (
                grant.targetMode === "selected" && filterOptions.length > 0 ? (
                  <Field
                    id="rd-filter"
                    label="Records to include"
                    hint="Your access covers specific approved records. Download all of them, or just one."
                  >
                    <select id="rd-filter" value={filter ? filter.id : WHOLE_ACCESS} disabled={running} onChange={(event) => { setFilterId(event.target.value); setDownload({ state: "idle" }); }} className={SELECT_CLASS}>
                      <option value={WHOLE_ACCESS}>All my approved records ({filterOptions.length})</option>
                      {filterOptions.map((target) => <option key={target.id} value={target.id}>Only: {target.label}</option>)}
                    </select>
                  </Field>
                ) : grant.targetMode === "all" ? (
                  <p className="text-sm text-fg-muted" data-records-scope="all">Your access covers all eligible records of this dataset; the download includes every record that is eligible right now.</p>
                ) : null
              )}
              {dataset === null && (
                <div id="rd-all-note" className="space-y-3 rounded-lg border border-brand bg-selected p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <PackageOpen className="size-5 text-link" aria-hidden="true" />
                    <span className="text-base font-semibold text-fg">One ZIP package</span>
                    {/* neutral, not info: the info badge's tint on this selected surface measured 4.14:1 in Light Mode */}
                    <Badge variant="neutral">ZIP</Badge>
                  </div>
                  <p className="text-[0.9375rem] leading-relaxed text-fg-secondary">
                    One ZIP with every dataset in your access: an Excel workbook and the original JSON/GeoJSON file for each, plus a manifest. Datasets outside your access are skipped.
                  </p>
                  <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-fg-secondary">
                    <li>Check access shows which datasets and records your token covers.</li>
                    <li>Each dataset in your access is included, limited to your approved records.</li>
                    <li>Datasets outside your access are skipped.</li>
                    <li>The manifest lists every dataset as included, authorized but empty, or not included, and which records each covers.</li>
                  </ul>
                </div>
              )}
            </div>
          </FormSection>

          <FormSection id="rd-step-format" step={3} title="Choose a format">
            {dataset !== null ? (
              <div className="space-y-3">
                <Field id="rd-format" label="Format">
                  <select
                    id="rd-format"
                    value={format}
                    disabled={running}
                    onChange={(event) => { setFormat(event.target.value as ResearchFormat); setDownload({ state: "idle" }); }}
                    className={SELECT_CLASS}
                  >
                    {dataset.formats.map((value) => (
                      <option key={value} value={value}>{formatLabel(dataset, value)}</option>
                    ))}
                  </select>
                </Field>
                {dataset.kind === "features" && format === "xlsx" && (
                  <InlineAlert tone="info">
                    <p id="rd-format-note">This workbook contains boundary attributes only. It has no usable geometry; download the GeoJSON for GIS.</p>
                  </InlineAlert>
                )}
              </div>
            ) : (
              <p className="text-[0.9375rem] text-fg-secondary">The package picks the formats for you, so there is nothing to choose.</p>
            )}
          </FormSection>

          <FormSection id="rd-step-download" step={4} title="Download">
            <div className="space-y-4">
              {access.state !== "ok" && <p className="text-[0.9375rem] text-fg-secondary">Check your access first (step 1).</p>}
              {ready === "not_granted" && (
                <InlineAlert tone="warning" role="status" motion="enter"><p>Your approved access doesn't include this dataset.</p></InlineAlert>
              )}
              {ready === "none_available" && dataset && (
                <InlineAlert tone="warning" role="status" motion="enter">
                  <p>This dataset is in your access, but none of your approved records is available right now, so there is nothing to download.</p>
                </InlineAlert>
              )}
              {ready === "ready" && (
                <div className="flex flex-wrap gap-3">
                  <Button type="button" size="lg" onClick={() => void start()} disabled={running}>
                    {running ? "Preparing…" : buttonLabel}
                  </Button>
                  {running && <Button type="button" size="lg" variant="secondary" onClick={cancel}>Cancel</Button>}
                </div>
              )}

              {download.state === "running" && (
                <div className="space-y-3 rounded-lg border border-line bg-surface p-4">
                  <p role="status" className="text-sm font-semibold text-fg">Preparing your download…</p>
                  <ol aria-label="Download progress" className="space-y-2 text-sm text-fg-secondary">
                    <li className="flex items-center gap-2"><CheckCircle2 className="size-4 text-success" aria-hidden="true" />Access checked</li>
                    <li className="flex items-center gap-2">
                      <Loader2 className="size-4 animate-spin text-link motion-reduce:animate-none" aria-hidden="true" />
                      Downloading {download.label ?? dataset?.label ?? "your datasets"}, page {download.page}
                    </li>
                  </ol>
                  <p className="text-sm text-fg-muted">Data is downloaded in pages, so large datasets take a little while. Cancelling saves nothing.</p>
                </div>
              )}
              {download.state === "empty" && dataset && (
                <InlineAlert tone="warning" role="status" motion="enter">
                  <p>{dataset.emptyMessage ?? "Access confirmed, but no data is currently available for your access."} Nothing was saved.</p>
                </InlineAlert>
              )}
              {download.state === "done" && !download.summary && dataset && (
                <InlineAlert tone="success" role="status" motion="enter">
                  <p className="font-semibold">Download complete</p>
                  <p>
                    Downloaded {download.count} {datasetNoun(dataset, "downloaded", download.count)} as {download.filename}
                    {download.filterLabel ? ` (only ${download.filterLabel})` : ""}. {download.scopeText ? `${download.scopeText}. ` : ""}You can download again any time while your access is active.
                  </p>
                </InlineAlert>
              )}
              {download.state === "done" && download.summary && (
                <InlineAlert tone="success" role="status" motion="enter">
                  <p className="font-semibold">Download complete</p>
                  <p><SummaryText summary={download.summary} prefix={`Downloaded ${download.filename}.`} /> You can download again any time while your access is active.</p>
                </InlineAlert>
              )}
              {download.state === "error" && (
                <InlineAlert tone={errorTone(download.kind)} role="alert" motion="enter"><p>{download.message}</p></InlineAlert>
              )}
            </div>
          </FormSection>

          <div className="border-t border-line pt-5">
            <Button type="button" variant="secondary" onClick={clearAll}>Finish and clear token</Button>
            <p className="mt-2 text-sm text-fg-muted">Clears the token and your access details from this page. Do this when you are done, especially on a shared computer.</p>
          </div>
        </div>

        <aside aria-labelledby="rd-summary" className="h-fit space-y-4 rounded-lg border border-line bg-surface p-5 lg:sticky lg:top-6">
          <h2 id="rd-summary" className="text-lg font-semibold text-fg">Download summary</h2>
          <dl className="space-y-3 text-sm">
            <div className="space-y-0.5"><dt className="text-fg-muted">Dataset</dt><dd className="text-fg">{dataset ? dataset.label : "All available datasets (ZIP)"}</dd></div>
            <div className="space-y-0.5"><dt className="text-fg-muted">Records</dt><dd className="break-words text-fg" data-summary-records>{recordsText}</dd></div>
            <div className="space-y-0.5"><dt className="text-fg-muted">Format</dt><dd className="text-fg">{formatText}</dd></div>
            <div className="space-y-1"><dt className="text-fg-muted">Status</dt><dd><StatusBadge status={summaryStatus.status} label={summaryStatus.label} /></dd></div>
            {access.state === "ok" && (
              <div className="space-y-0.5"><dt className="text-fg-muted">Access valid until</dt><dd className="text-fg">{formatDate(access.summary.credential.expiresAt)}</dd></div>
            )}
            {download.state === "done" && download.summary && (
              <>
                <SummaryGroup status="active" label="With data" names={download.summary.included} />
                <SummaryGroup status="draft" label="Authorized but empty" names={download.summary.empty} />
                <SummaryGroup status="archived" label="Not included in your access" names={download.summary.notIncluded} />
              </>
            )}
            {download.state === "done" && (
              <div className="space-y-0.5"><dt className="text-fg-muted">Last download</dt><dd className="break-all text-fg">{download.filename}</dd></div>
            )}
          </dl>
          {access.state === "idle" && (
            <p className="text-sm text-fg-muted">Check your access to see what you can download. The result appears here.</p>
          )}
        </aside>
      </div>
    </ResearcherPortalShell>
  );
}

const SELECT_CLASS =
  "h-10 w-full rounded-md border border-line-strong bg-surface-raised px-3 text-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:h-11";

/** The credential's effective access, exactly as the API described it (no records are listed for all-records datasets). */
function AccessOverview({ summary }: { summary: ResearchAccessSummary }) {
  const granted = new Map(summary.datasets.map((entry) => [entry.dataset.id, entry]));
  return (
    <section aria-labelledby="rd-access-title" className="space-y-4 rounded-lg border border-line bg-surface p-4 sm:p-5" data-access-overview>
      <div className="space-y-1">
        <h3 id="rd-access-title" className="text-base font-semibold text-fg">Your access</h3>
        <p role="status" className="text-sm text-fg-secondary">
          {summary.datasets.length > 0 ? "Access confirmed." : "This token is valid, but it no longer covers any dataset."}{" "}
          Token <code className="font-mono text-xs">ppcr_{summary.credential.tokenPrefix}_…</code> · valid until {formatDate(summary.credential.expiresAt)}.
        </p>
      </div>
      <ul className="space-y-3">
        {RESEARCH_DATASET_LIST.map((dataset) => {
          const entry = granted.get(dataset.id);
          return (
            <li key={dataset.id} className="space-y-1.5 border-t border-line pt-3 text-sm first:border-t-0 first:pt-0" data-access-dataset={dataset.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-fg">{dataset.label}</span>
                {entry
                  ? <StatusBadge status="active" label={entry.targetMode === "all" ? "All eligible records" : "Specific records"} />
                  : <StatusBadge status="archived" label="Not in your access" />}
              </div>
              {entry?.targetMode === "selected" && (
                <ul className="space-y-1 pl-1">
                  {entry.targets.map((target) => (
                    <li key={target.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5" data-access-target={target.currentlyAvailable ? "available" : "unavailable"}>
                      <span className={target.currentlyAvailable ? "min-w-0 break-words text-fg" : "min-w-0 text-fg-muted"}>
                        {target.currentlyAvailable ? target.label : "Approved record — not available right now"}
                      </span>
                      {!target.currentlyAvailable && <span className="text-xs text-fg-muted">Not included in downloads</span>}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-fg-muted">
        Limits: {summary.limits.rate ? `${summary.limits.rate.replace("/", " requests per ")}, ` : ""}up to {summary.limits.pageSizeMax} records per page. Records that are not available right now (for example, no longer eligible for research) are left out of downloads until they become available again.
      </p>
    </section>
  );
}

function SummaryGroup({ status, label, names }: { status: string; label: string; names: string[] }) {
  if (names.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <dt><StatusBadge status={status} label={label} /></dt>
      <dd><ul className="list-disc space-y-0.5 pl-5 text-fg">{names.map((name) => <li key={name}>{name}</li>)}</ul></dd>
    </div>
  );
}
