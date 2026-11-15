import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Eye, EyeOff, Loader2, PackageOpen } from "lucide-react";
import {
  checkResearchAccess,
  discoverResearchAccess,
  prepareResearchDownload,
  prepareResearchPackage,
  prepareResearchWorkbook,
  summarizeAccess,
  type PackageSummary,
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
 * Besides one dataset in one format (Excel built in the browser, or the canonical JSON/GeoJSON), the
 * "All available datasets" choice builds one ZIP of everything the token can read. Nothing is saved
 * unless the whole export succeeded.
 */

const ALL = "all" as const;
type Selection = ResearchDatasetId | typeof ALL;

const SHORT_FORMAT: Record<ResearchFormat, string> = { xlsx: "Excel", json: "JSON", geojson: "GeoJSON" };

type Access =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "ok"; available: number }
  | { state: "ok-all"; summary: PackageSummary }
  | { state: "error"; message: string; kind?: ResearchDataErrorKind };

type Download =
  | { state: "idle" }
  | { state: "running"; page: number; label?: string }
  | { state: "done"; count: number; filename: string; summary?: PackageSummary }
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
  return kind === "invalid_token" || kind === "scope_denied" || kind === "throttled" || kind === "aborted" ? "warning" : "danger";
}

/** Status shown in the Access summary (semantic status key + plain label; never colour alone). */
function summaryBadge(access: Access, download: Download, noData: boolean): { status: string; label: string } {
  if (download.state === "running") return { status: "pending", label: "Preparing download" };
  if (download.state === "done") return { status: "active", label: "Downloaded" };
  if (download.state === "error") return { status: "rejected", label: "Download failed" };
  switch (access.state) {
    case "idle": return { status: "draft", label: "Not checked yet" };
    case "checking": return { status: "pending", label: "Checking" };
    case "ok": return noData ? { status: "unresolved", label: "No data yet" } : { status: "active", label: "Can download" };
    case "ok-all": return access.summary.included.length > 0 ? { status: "active", label: "Can download" } : { status: "unresolved", label: "No data yet" };
    case "error":
      if (access.kind === "invalid_token") return { status: "rejected", label: "Token not accepted" };
      if (access.kind === "scope_denied") return { status: "returned", label: "Not in your access" };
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

export default function ResearcherDataAccess() {
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const [selection, setSelection] = useState<Selection>("mpa-records");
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
    setAccess({ state: "checking" });
    try {
      if (dataset === null) {
        const summary = summarizeAccess(await discoverResearchAccess(token, { signal: run.signal }));
        if (!run.signal.aborted) setAccess({ state: "ok-all", summary });
        return;
      }
      const { available } = await checkResearchAccess(token, dataset, { signal: run.signal });
      if (!run.signal.aborted) setAccess({ state: "ok", available });
    } catch (error) {
      if (!run.signal.aborted) setAccess({ state: "error", message: messageOf(error), kind: kindOf(error) });
    }
  };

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
      if (format === "xlsx") {
        const prepared = await prepareResearchWorkbook(token, dataset, { signal: run.signal, onProgress });
        if (run.signal.aborted) return;
        saveBinaryFile(prepared.filename, prepared.mime, prepared.bytes, browserDownloadEnvironment());
        setDownload({ state: "done", count: prepared.count, filename: prepared.filename });
        return;
      }
      const prepared = await prepareResearchDownload(token, dataset, { signal: run.signal, onProgress });
      if (run.signal.aborted) return;
      saveTextFile(prepared.filename, prepared.mime, prepared.text, browserDownloadEnvironment());
      setDownload({ state: "done", count: prepared.count, filename: prepared.filename });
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
  const noData = access.state === "ok" && access.available === 0;
  const buttonLabel = dataset === null ? "Download all available datasets (ZIP)" : `Download ${dataset.label} (${SHORT_FORMAT[format]})`;

  const reset = () => { setAccess({ state: "idle" }); setDownload({ state: "idle" }); };

  const accessTone = access.state === "error" ? errorTone(access.kind) : "danger";
  const summaryStatus = summaryBadge(access, download, noData);
  const formatText = dataset === null ? "ZIP package (Excel + JSON/GeoJSON)" : formatLabel(dataset, format);
  const tokenRejected = access.state === "error" && access.kind === "invalid_token";

  return (
    <ResearcherPortalShell
      title="Download data"
      lead="Enter your Research token, choose what to download and check your access. Your token is only used in this page."
    >
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-12">
        {/* No <form>: password managers must not offer to save the token. */}
        <div className="min-w-0 space-y-10">
          <FormSection id="rd-step-token" step={1} title="Enter your Research token">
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
                  onChange={(event) => { setToken(event.target.value); reset(); }}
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
                    if (next !== ALL) setFormat(defaultFormat(RESEARCH_DATASETS[next]));
                    reset();
                  }}
                  className={SELECT_CLASS}
                >
                  {RESEARCH_DATASET_LIST.map((item) => (
                    <option key={item.id} value={item.id}>{item.label}</option>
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
              {dataset === null && (
                <div id="rd-all-note" className="space-y-3 rounded-lg border border-brand bg-selected p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <PackageOpen className="size-5 text-link" aria-hidden="true" />
                    <span className="text-base font-semibold text-fg">One ZIP package</span>
                    <Badge variant="info">ZIP</Badge>
                  </div>
                  <p className="text-[0.9375rem] leading-relaxed text-fg-secondary">
                    One ZIP with every dataset your token can read: an Excel workbook and the original JSON/GeoJSON file for each, plus a manifest. Datasets outside your access are skipped.
                  </p>
                  <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-fg-secondary">
                    <li>Check access finds which datasets your token can read.</li>
                    <li>Datasets you are authorized for are included.</li>
                    <li>Datasets outside your access are skipped.</li>
                    <li>The manifest lists every dataset as included, authorized but empty, or not included.</li>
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

          <FormSection id="rd-step-download" step={4} title="Check access and download">
            <div className="space-y-4">
              <div className="flex flex-wrap gap-3">
                <Button
                  type="button"
                  size="lg"
                  variant={access.state === "ok" || access.state === "ok-all" ? "secondary" : "default"}
                  onClick={() => void check()}
                  disabled={!token.trim() || access.state === "checking" || running}
                >
                  {access.state === "checking" ? "Checking…" : "Check access"}
                </Button>
                {(access.state === "ok" || access.state === "ok-all") && (
                  <Button type="button" size="lg" onClick={() => void start()} disabled={noData || running}>
                    {running ? "Preparing…" : buttonLabel}
                  </Button>
                )}
                {running && <Button type="button" size="lg" variant="secondary" onClick={cancel}>Cancel</Button>}
              </div>

              {access.state === "ok" && !noData && dataset && (
                <InlineAlert tone="success" role="status" motion="enter">
                  <p>Access confirmed. {access.available} {datasetNoun(dataset, "available", access.available)} available.</p>
                </InlineAlert>
              )}
              {noData && dataset && (
                <InlineAlert tone="warning" role="status" motion="enter">
                  <p>{dataset.emptyMessage ?? "Access confirmed, but no data is currently available for your access."}</p>
                </InlineAlert>
              )}
              {access.state === "ok-all" && (
                <InlineAlert tone={access.summary.included.length > 0 ? "success" : "warning"} role="status" motion="enter">
                  <p><SummaryText summary={access.summary} prefix="Access confirmed." /></p>
                </InlineAlert>
              )}
              {access.state === "error" && (
                <InlineAlert tone={accessTone} role="alert" id="rd-access-error" motion="enter"><p>{access.message}</p></InlineAlert>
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
              {download.state === "done" && !download.summary && dataset && (
                <InlineAlert tone="success" role="status" motion="enter">
                  <p className="font-semibold">Download complete</p>
                  <p>Downloaded {download.count} {datasetNoun(dataset, "downloaded", download.count)} as {download.filename}. You can download again any time while your access is active.</p>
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
            <p className="mt-2 text-sm text-fg-muted">Clears the token from this page. Do this when you are done, especially on a shared computer.</p>
          </div>
        </div>

        <aside aria-labelledby="rd-summary" className="h-fit space-y-4 rounded-lg border border-line bg-surface p-5 lg:sticky lg:top-6">
          <h2 id="rd-summary" className="text-lg font-semibold text-fg">Access summary</h2>
          <dl className="space-y-3 text-sm">
            <div className="space-y-0.5"><dt className="text-fg-muted">Dataset</dt><dd className="text-fg">{dataset ? dataset.label : "All available datasets (ZIP)"}</dd></div>
            <div className="space-y-0.5"><dt className="text-fg-muted">Format</dt><dd className="text-fg">{formatText}</dd></div>
            <div className="space-y-1"><dt className="text-fg-muted">Status</dt><dd><StatusBadge status={summaryStatus.status} label={summaryStatus.label} /></dd></div>
            {access.state === "ok" && dataset && (
              <div className="space-y-0.5"><dt className="text-fg-muted">Available now</dt><dd className="text-fg">{access.available} {datasetNoun(dataset, "available", access.available)}</dd></div>
            )}
            {access.state === "ok-all" && (
              <>
                <SummaryGroup status="active" label="With data" names={access.summary.included} />
                <SummaryGroup status="draft" label="Authorized but empty" names={access.summary.empty} />
                <SummaryGroup status="archived" label="Not included in your access" names={access.summary.notIncluded} />
              </>
            )}
            {download.state === "done" && (
              <div className="space-y-0.5"><dt className="text-fg-muted">Last download</dt><dd className="break-all text-fg">{download.filename}</dd></div>
            )}
          </dl>
          {access.state === "idle" && (
            <p className="text-sm text-fg-muted">Choose a dataset and check your access. The result appears here.</p>
          )}
        </aside>
      </div>
    </ResearcherPortalShell>
  );
}

const SELECT_CLASS =
  "h-10 w-full rounded-md border border-line-strong bg-surface-raised px-3 text-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:h-11";

function SummaryGroup({ status, label, names }: { status: string; label: string; names: string[] }) {
  if (names.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <dt><StatusBadge status={status} label={label} /></dt>
      <dd><ul className="list-disc space-y-0.5 pl-5 text-fg">{names.map((name) => <li key={name}>{name}</li>)}</ul></dd>
    </div>
  );
}
