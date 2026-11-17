/**
 * PWA runtime: service-worker registration, new-build detection and the user-controlled update state. Nothing here ever reloads the page by
 * itself: detection only raises `updateReady`; `applyUpdate()` runs from the user's click on the update prompt (or the chunk-error message).
 *
 * Two independent detectors (a new deployment is noticed even where one of them is unavailable):
 *  1. Service worker: `registration.update()` re-fetches /sw.js; the build bakes the build identifier into it, so any application change yields a
 *     new worker that installs and WAITS (it never skips waiting on its own).
 *  2. Version poll: GET /version.json (no-store) compared with this document's `<meta name="mpa-build">`.
 * Registration happens in production builds only; the dev server never has a worker.
 *
 * Reloading keeps sessionStorage (refresh token and both welcome flags), so the session continues and no welcome replays.
 */

export type UpdateReason = "version" | "worker" | "chunk";

export interface PwaUpdateState {
  updateReady: boolean;
  reason: UpdateReason | null;
  /** The prompt was dismissed ("Later"); a chunk failure re-raises it because the page genuinely cannot continue. */
  dismissed: boolean;
}

export const BUILD_META_NAME = "mpa-build";
const BUILD_ID_PATTERN = /^[0-9a-f]{16}$/;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const SKIP_WAITING_TIMEOUT_MS = 3000;

// ---------- pure helpers (unit tested) ----------

export function parseVersionPayload(text: string): string | null {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && "buildId" in value) {
      const id = (value as { buildId: unknown }).buildId;
      return typeof id === "string" && BUILD_ID_PATTERN.test(id) ? id : null;
    }
  } catch {
    // not JSON (for example an HTML fallback page): treated as "no answer"
  }
  return null;
}

export function readLoadedBuildId(doc: Pick<Document, "querySelector"> | undefined = typeof document === "undefined" ? undefined : document): string | null {
  const content = doc?.querySelector(`meta[name="${BUILD_META_NAME}"]`)?.getAttribute("content") ?? null;
  return content && BUILD_ID_PATTERN.test(content) ? content : null;
}

/** True when a dynamic import / lazy chunk could not be fetched or evaluated (typically an old tab after a new deployment). */
export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (name === "ChunkLoadError") return true;
  const text = typeof message === "string" ? message : "";
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(text);
}

// ---------- update state store ----------

let state: PwaUpdateState = { updateReady: false, reason: null, dismissed: false };
const listeners = new Set<() => void>();
const emit = (next: PwaUpdateState) => {
  state = next;
  listeners.forEach((listener) => listener());
};

export const getPwaUpdateState = (): PwaUpdateState => state;
export function subscribePwaUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function markUpdateRequired(reason: UpdateReason): void {
  if (!state.updateReady) {
    emit({ updateReady: true, reason, dismissed: false });
  } else if (reason === "chunk" && (state.reason !== "chunk" || state.dismissed)) {
    emit({ updateReady: true, reason: "chunk", dismissed: false });
  }
}

export function dismissUpdatePrompt(): void {
  if (state.updateReady && state.reason !== "chunk") emit({ ...state, dismissed: true });
}

/** Test aid: restore the initial state. */
export function resetPwaUpdateState(): void {
  emit({ updateReady: false, reason: null, dismissed: false });
}

// ---------- registration and detection (browser only) ----------

let registration: ServiceWorkerRegistration | undefined;
let reloadRequested = false;
let reloading = false;

function reloadPage(): void {
  if (reloading) return;
  reloading = true;
  window.location.reload();
}

/** Called only from a user action. Never invoked by detection. */
export function applyUpdate(): void {
  const waiting = registration?.waiting;
  if (waiting && "serviceWorker" in navigator) {
    reloadRequested = true; // only THIS tab reloads on the resulting controllerchange; other tabs keep their page and show their own prompt
    waiting.postMessage({ type: "SKIP_WAITING" });
    window.setTimeout(reloadPage, SKIP_WAITING_TIMEOUT_MS);
    return;
  }
  reloadPage();
}

async function checkVersionFile(loaded: string): Promise<void> {
  try {
    const response = await fetch("/version.json", { cache: "no-store", credentials: "omit" });
    if (!response.ok) return;
    const latest = parseVersionPayload(await response.text());
    if (latest && latest !== loaded) markUpdateRequired("version");
  } catch {
    // offline or blocked: try again at the next trigger
  }
}

function askControllerBuild(loaded: string): void {
  const controller = navigator.serviceWorker.controller;
  if (!controller) return;
  const channel = new MessageChannel();
  channel.port1.onmessage = (event: MessageEvent) => {
    const data = event.data as { type?: string; buildId?: string } | undefined;
    if (data?.type === "VERSION" && typeof data.buildId === "string" && data.buildId !== loaded) markUpdateRequired("worker");
  };
  controller.postMessage({ type: "GET_VERSION" }, [channel.port2]);
}

function watchInstalling(reg: ServiceWorkerRegistration): void {
  const worker = reg.installing;
  if (!worker) return;
  worker.addEventListener("statechange", () => {
    // "installed" while a worker already controls the page = an update is waiting (a first install has no controller and needs no prompt)
    if (worker.state === "installed" && navigator.serviceWorker.controller) markUpdateRequired("worker");
  });
}

export function initPwa(): void {
  if (!import.meta.env?.PROD || typeof window === "undefined") return;
  const loaded = readLoadedBuildId();
  if (!loaded) return; // not a build produced with the PWA step: do nothing

  const check = () => {
    void checkVersionFile(loaded);
    void registration?.update().catch(() => undefined);
  };
  const onVisible = () => { if (document.visibilityState === "visible") check(); };
  document.addEventListener("visibilitychange", onVisible);
  window.setInterval(check, CHECK_INTERVAL_MS);
  void checkVersionFile(loaded);

  if (!("serviceWorker" in navigator)) return;
  const register = () => {
    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then((reg) => {
        registration = reg;
        if (reg.waiting && navigator.serviceWorker.controller) markUpdateRequired("worker");
        watchInstalling(reg);
        reg.addEventListener("updatefound", () => watchInstalling(reg));
      })
      .catch(() => undefined); // the app works without a worker
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadRequested) reloadPage();
    else askControllerBuild(loaded); // another tab accepted the update: keep this page, prompt if it is now stale
  });
}
