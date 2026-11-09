import { useCallback, useEffect, useRef, useState } from "react";
import { checkResearchAccess, prepareResearchDownload } from "../api/researchDownloads";
import ResearcherPortalShell from "../components/ResearcherPortalShell";
import { Button } from "../components/ui/button";
import { Card, CardContent } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { RESEARCH_DATASETS, RESEARCH_DATASET_LIST, datasetNoun, type ResearchDatasetId } from "../lib/researchDatasets";
import { ResearchDataError, browserDownloadEnvironment, saveTextFile } from "../lib/researchExport";

/**
 * Token → check access → download. The token lives ONLY in this component's state: never in a URL,
 * storage, cookie, console or error text. It is cleared on Finish, on pagehide (also defeats
 * bfcache restore) and on unmount, and in-flight requests are aborted at the same time.
 */

type Access =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "ok"; available: number }
  | { state: "error"; message: string };

type Download =
  | { state: "idle" }
  | { state: "running"; page: number }
  | { state: "done"; count: number; filename: string }
  | { state: "error"; message: string };

function messageOf(error: unknown): string {
  if (error instanceof ResearchDataError) return error.message;
  return "Something went wrong. Please try again.";
}

export default function ResearcherDataAccess() {
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const [datasetId, setDatasetId] = useState<ResearchDatasetId>("mpa-records");
  const [access, setAccess] = useState<Access>({ state: "idle" });
  const [download, setDownload] = useState<Download>({ state: "idle" });
  const controller = useRef<AbortController | null>(null);
  const dataset = RESEARCH_DATASETS[datasetId];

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
      const { available } = await checkResearchAccess(token, dataset, { signal: run.signal });
      if (!run.signal.aborted) setAccess({ state: "ok", available });
    } catch (error) {
      if (!run.signal.aborted) setAccess({ state: "error", message: messageOf(error) });
    }
  };

  const start = async () => {
    const run = begin();
    setDownload({ state: "running", page: 1 });
    try {
      const prepared = await prepareResearchDownload(token, dataset, {
        signal: run.signal,
        onProgress: ({ page }) => { if (!run.signal.aborted) setDownload({ state: "running", page }); },
      });
      if (run.signal.aborted) return;
      saveTextFile(prepared.filename, prepared.mime, prepared.text, browserDownloadEnvironment());
      setDownload({ state: "done", count: prepared.count, filename: prepared.filename });
    } catch (error) {
      if (run.signal.aborted) {
        setDownload({ state: "idle" });
        return;
      }
      setDownload({ state: "error", message: messageOf(error) });
    }
  };

  const cancel = () => controller.current?.abort();
  const running = download.state === "running";
  const noData = access.state === "ok" && access.available === 0;

  return (
    <ResearcherPortalShell title="Download data">
      <Card>
        <CardContent className="space-y-4 pt-6">
          <div className="space-y-1">
            <Label htmlFor="rd-token">Access token</Label>
            <div className="flex gap-2">
              <Input
                id="rd-token"
                type={show ? "text" : "password"}
                value={token}
                onChange={(event) => { setToken(event.target.value); setAccess({ state: "idle" }); setDownload({ state: "idle" }); }}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-1p-ignore
                data-lpignore="true"
                className="font-mono text-xs"
                disabled={running}
              />
              <Button type="button" variant="outline" onClick={() => setShow((value) => !value)} aria-pressed={show}>
                {show ? "Hide" : "Show"}
              </Button>
            </div>
            <p className="text-xs text-slate-600">Paste the token you copied when you claimed your access. It stays in this page only.</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="rd-dataset">Dataset</Label>
            <select
              id="rd-dataset"
              value={datasetId}
              disabled={running}
              onChange={(event) => { setDatasetId(event.target.value as ResearchDatasetId); setAccess({ state: "idle" }); setDownload({ state: "idle" }); }}
              className="h-9 w-full rounded-md border bg-white px-2 text-sm"
            >
              {RESEARCH_DATASET_LIST.map((item) => (
                <option key={item.id} value={item.id}>{item.label} ({item.format})</option>
              ))}
            </select>
            {dataset.note && <p id="rd-dataset-note" className="text-xs text-slate-600">{dataset.note}</p>}
          </div>
          <Button type="button" onClick={() => void check()} disabled={!token.trim() || access.state === "checking" || running}>
            {access.state === "checking" ? "Checking…" : "Check access"}
          </Button>

          {access.state === "ok" && !noData && (
            <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
              Access confirmed. {access.available} {datasetNoun(dataset, "available", access.available)} available.
            </p>
          )}
          {noData && (
            <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {dataset.emptyMessage ?? "Access confirmed, but no data is currently available for your access."}
            </p>
          )}
          {access.state === "error" && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{access.message}</p>}

          {access.state === "ok" && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => void start()} disabled={noData || running}>
                {running ? "Preparing…" : `Download ${dataset.label}`}
              </Button>
              {running && <Button type="button" variant="outline" onClick={cancel}>Cancel</Button>}
            </div>
          )}
          {download.state === "running" && <p role="status" className="text-sm text-slate-700">Preparing your download… page {download.page}</p>}
          {download.state === "done" && (
            <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
              Downloaded {download.count} {datasetNoun(dataset, "downloaded", download.count)} as {download.filename}. You can download again any time while your access is active.
            </p>
          )}
          {download.state === "error" && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{download.message}</p>}

          <div className="border-t pt-3">
            <Button type="button" variant="ghost" onClick={clearAll}>Finish and clear token</Button>
          </div>
        </CardContent>
      </Card>
    </ResearcherPortalShell>
  );
}
