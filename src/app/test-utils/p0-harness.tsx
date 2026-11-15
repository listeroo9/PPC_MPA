import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "../../styles/index.css";
import { Plus, Trash2 } from "lucide-react";

import { ListPagination } from "../components/ListPagination";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { PasswordInput } from "../components/PasswordInput";
import { Switch } from "../components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "../components/ui/tabs";
import { PagedRegion, type PagedDirection } from "../components/ds/PagedRegion";
import { Reveal } from "../components/ds/Reveal";
import { StageSwitch } from "../components/ds/StageSwitch";
import { revealObserverCount } from "../lib/reveal";
import { usePagedList, type PageRequest, type PageResult } from "../lib/usePagedList";

/**
 * Test-only page (never part of the product build) that mounts the P0 primitives so Playwright can observe real animations, inert state,
 * focus and layout. Scenario via `?s=stage|paged|pagination|hook`. State the tests read is exposed on `window`.
 */

type Win = Window & Record<string, unknown>;
const w = window as unknown as Win;
const stamp = () => performance.now();

function StageScenario() {
  const [stage, setStage] = useState<"credentials" | "code">("credentials");
  w.__setStage = setStage;
  w.__log = w.__log ?? [];
  const log = (entry: string) => (w.__log as Array<[string, number]>).push([entry, stamp()]);
  return (
    <div style={{ width: 420 }} data-testid="card">
      <p>
        <button type="button" onClick={() => setStage("code")}>to-code</button>
        <button type="button" onClick={() => setStage("credentials")}>to-credentials</button>
      </p>
      <StageSwitch
        stage={stage}
        order={["credentials", "code"] as const}
        onStageMounted={(name, element) => { log(`mounted:${name}`); element?.querySelector<HTMLInputElement>("[data-autofocus]")?.focus(); log(`focused:${document.activeElement?.id ?? "none"}`); }}
        onStageEntered={(name) => log(`entered:${name}`)}
      >
        {(name) => name === "credentials"
          ? <form onSubmit={(event) => event.preventDefault()}><label>Email<input id="email" data-autofocus /></label><button type="submit">Log in</button></form>
          : <form onSubmit={(event) => event.preventDefault()}><label>Code<input id="otp" data-autofocus /></label><button type="submit">Verify</button><p style={{ height: 120 }}>Taller code stage</p></form>}
      </StageSwitch>
    </div>
  );
}

function PagedScenario() {
  const [page, setPage] = useState(1);
  const [direction, setDirection] = useState<PagedDirection>("none");
  w.__go = (next: number, dir: PagedDirection) => { setDirection(dir); setPage(next); };
  const rowsFor = (n: number) => Array.from({ length: 3 }, (_, i) => `Row ${n}.${i + 1}`);
  return (
    <div style={{ width: 600 }}>
      <h1 id="title">Records</h1>
      <PagedRegion pageKey={page} direction={direction} className="rounded-lg border border-line">
        <ul>{rowsFor(page).map((row) => <li key={row}><button type="button">{row}</button></li>)}</ul>
      </PagedRegion>
      <p id="current">page {page}</p>
    </div>
  );
}

function PaginationScenario() {
  const [props, setProps] = useState({ count: 100, page: 2, pageSize: 25, hasPrevious: true, hasNext: true, loading: false, pendingPage: undefined as number | undefined });
  w.__setPagination = (patch: Partial<typeof props>) => setProps((current) => ({ ...current, ...patch }));
  w.__pageChanges = w.__pageChanges ?? [];
  return <ListPagination {...props} onPageChange={(page) => (w.__pageChanges as number[]).push(page)} />;
}

const makePage = (page: number, total: number): PageResult<string> => ({ count: total * 2, next: page < total ? "n" : null, previous: page > 1 ? "p" : null, results: [`row-${page}`] });

function HookScenario() {
  const [key, setKey] = useState("a");
  const list = usePagedList<string>({
    queryKey: key,
    pageSize: 2,
    fetchPage: ({ page, signal }: PageRequest) => new Promise((resolve, reject) => {
      const record = { page, key, signal, aborted: false, resolve: () => resolve(makePage(page, 4)) };
      signal.addEventListener("abort", () => { record.aborted = true; reject(Object.assign(new Error("aborted"), { name: "AbortError" })); });
      ((w.__fetches ??= []) as unknown[]).push(record);
    }),
  });
  w.__list = list;
  w.__setKey = setKey;
  return <p id="state">{String(list.data?.results[0] ?? "none")}|{list.page}|{String(list.loading)}</p>;
}

function RevealScenario() {
  const inner = new URLSearchParams(location.search).get("root") === "inner";
  w.__revealObservers = revealObserverCount;
  const content = (
    <>
      <div id="hero" style={{ height: 260 }}>
        <a id="to-s3" href="#s3">Jump to three</a>
        <Reveal as="section" id="above" style={{ height: 100 }}>Above the fold</Reveal>
      </div>
      <div style={{ height: 1500 }} />
      <Reveal as="section" id="s1" style={{ height: 220 }}><h2>One</h2></Reveal>
      <div style={{ height: 900 }} />
      <Reveal as="section" id="s2" style={{ height: 220 }}><h2>Two</h2><button id="s2-btn" type="button">Focusable</button></Reveal>
      <div style={{ height: 1400 }} />
      <Reveal as="section" id="s3" style={{ height: 220 }}><h2>Three</h2></Reveal>
      <div style={{ height: 300 }} />
    </>
  );
  return inner ? <div data-scroll-root="" id="scroller" style={{ height: 600, overflowY: "auto" }}>{content}</div> : content;
}


function ButtonsScenario() {
  const [loading, setLoading] = useState(false);
  w.__setLoading = setLoading;
  return (
    <div style={{ padding: 24, display: "grid", gap: 16, width: 560 }} className="bg-surface">
      <div id="variants" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <Button id="b-primary">Save</Button>
        <Button id="b-secondary" variant="secondary">Cancel</Button>
        <Button id="b-outline" variant="secondary">Outline</Button>
        <Button id="b-ghost" variant="ghost">Ghost</Button>
        <Button id="b-destructive" variant="destructive"><Trash2 />Delete</Button>
        <Button id="b-link" variant="link">Link</Button>
        <Button id="b-disabled" disabled>Disabled</Button>
        <Button id="b-disabled-secondary" variant="secondary" disabled>Disabled</Button>
      </div>
      <div id="sizes" style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <Button id="s-sm" size="sm" variant="secondary">Small</Button>
        <Button id="s-default" variant="secondary">Default</Button>
        <Button id="s-lg" size="lg">Large</Button>
        <Button id="s-icon" size="icon" variant="secondary" aria-label="Add item"><Plus /></Button>
      </div>
      <div id="loading" style={{ display: "flex", gap: 12 }}>
        <Button id="l-icon" loading={loading}><Plus />Add item</Button>
        <Button id="l-plain" loading={loading} variant="secondary">Submit</Button>
      </div>
      <button id="raw-next" type="button">after</button>
    </div>
  );
}

function TouchScenario() {
  return (
    <div style={{ padding: 24, display: "grid", gap: 28, width: 360 }} className="bg-surface text-fg">
      <div id="t-switch-row" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}><span>Show ecosystem coverage</span><Switch id="t-switch" aria-label="Show ecosystem coverage" /></div>
      <Tabs defaultValue="a"><TabsList id="t-tabs"><TabsTrigger id="t-tab-a" value="a">Analytics</TabsTrigger><TabsTrigger id="t-tab-b" value="b">Report Builder</TabsTrigger></TabsList></Tabs>
      <div><PasswordInput id="t-password" aria-label="Password" /></div>
      <label id="t-check-row" className="flex items-center gap-2 text-sm"><input id="t-check" type="checkbox" />Immediate response required</label>
      <div style={{ display: "flex", gap: 8 }}><Button id="t-all" size="sm" variant="secondary">All</Button><Button id="t-unread" size="sm" variant="secondary">Unread</Button></div>
      <Input id="t-input" aria-label="Email" placeholder="name@organization.gov" />
    </div>
  );
}

function Harness() {
  const scenario = new URLSearchParams(location.search).get("s");
  useEffect(() => { document.documentElement.setAttribute("data-ready", scenario ?? ""); }, [scenario]);
  if (scenario === "stage") return <StageScenario />;
  if (scenario === "paged") return <PagedScenario />;
  if (scenario === "pagination") return <PaginationScenario />;
  if (scenario === "hook") return <HookScenario />;
  if (scenario === "reveal") return <RevealScenario />;
  if (scenario === "buttons") return <ButtonsScenario />;
  if (scenario === "touch") return <TouchScenario />;
  return <p>unknown scenario</p>;
}

const root = createRoot(document.getElementById("root")!);
w.__unmount = () => root.unmount();
root.render(<StrictMode><Harness /></StrictMode>);
