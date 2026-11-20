/**
 * Local PRODUCTION preview of the PWA (Phase 2D-C). `npm run dev` never registers a service worker; this builds the real production
 * frontend (generated sw.js, version.json, build meta, manifest, icons) and serves it with `vite preview`.
 *
 *   npm run preview:pwa                       build, then serve http://127.0.0.1:4173 (Ctrl+C stops it)
 *   npm run preview:pwa -- --no-build         serve the last preview build again
 *   npm run preview:pwa -- --port 4180        another loopback port
 *   npm run preview:pwa -- --api-target http://127.0.0.1:8001
 *                                             Django dev server the preview forwards /api to (default http://127.0.0.1:8000)
 *
 * How the API is reached: the preview server forwards `/api/*` to the local Django dev server (Vite's preview proxy), and the build's
 * VITE_API_BASE_URL is the preview's own origin + /api/v1. The app therefore talks to ONE origin: no CORS change on the backend, tokens
 * never leave this machine, and the service worker (which only ever caches its allowlisted /assets and /icons files) never stores an API
 * response. The loopback http API URL is the case the existing production guard (scripts/apiBaseUrlGuard.ts) already accepts as a
 * local production preview; nothing here sets MPA_ALLOW_INSECURE_API or touches .env files.
 *
 * Safety: the preview binds to loopback only and refuses any other host (a phone reaches it over USB with `adb reverse`, see README),
 * and the build goes to a fixed folder in the OS temp directory, never the repository.
 */
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateApiBaseUrl } from "./apiBaseUrlGuard.ts";

export const DEFAULT_PREVIEW_PORT = 4173;
export const DEFAULT_PREVIEW_HOST = "127.0.0.1";
export const DEFAULT_API_TARGET = "http://127.0.0.1:8000";
export const PREVIEW_OUT_DIR = join(tmpdir(), "mpa-pwa-preview");

export interface PreviewOptions {
  host: string;
  port: number;
  apiTarget: string;
  build: boolean;
  outDir: string;
}

const LOOPBACK = (host: string) => {
  const value = host.replace(/^\[|\]$/g, "").toLowerCase();
  return value === "localhost" || value === "::1" || /^127(\.\d{1,3}){3}$/.test(value);
};

export function parsePreviewArgs(argv: readonly string[]): PreviewOptions {
  const options: PreviewOptions = { host: DEFAULT_PREVIEW_HOST, port: DEFAULT_PREVIEW_PORT, apiTarget: DEFAULT_API_TARGET, build: true, outDir: PREVIEW_OUT_DIR };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) throw new Error(`${flag} needs a value.`);
      index += 1;
      return next;
    };
    if (flag === "--no-build") options.build = false;
    else if (flag === "--port") options.port = Number(value());
    else if (flag === "--host") options.host = value();
    else if (flag === "--api-target") options.apiTarget = value();
    else if (flag === "--out") options.outDir = resolve(value());
    else throw new Error(`Unknown option ${flag}. Options: --no-build, --port <n>, --host <loopback>, --api-target <url>, --out <dir>.`);
  }
  // A fixed port: the build compiles the preview origin into VITE_API_BASE_URL, so a random port (0) cannot work.
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) throw new Error("--port must be a whole number from 1 to 65535.");
  if (!LOOPBACK(options.host)) {
    throw new Error("The PWA preview binds to loopback only (127.0.0.1, localhost or ::1). For a phone, use `adb reverse` (see README, Mobile testing); LAN exposure is not supported.");
  }
  let target: URL;
  try {
    target = new URL(options.apiTarget);
  } catch {
    throw new Error("--api-target must be an absolute http(s) URL of the Django dev server, e.g. http://127.0.0.1:8000.");
  }
  if (!/^https?:$/.test(target.protocol) || target.username || target.password || (target.pathname !== "/" && target.pathname !== "")) {
    throw new Error("--api-target must be an origin only (scheme, host and port), without a path or credentials.");
  }
  if (!LOOPBACK(target.hostname)) throw new Error("--api-target must be a loopback address: the preview forwards /api only to a Django server on this machine.");
  options.apiTarget = target.origin;
  return options;
}

/** The API base compiled into the preview build: the preview's own origin, so every API call is same-origin and proxied. */
export function previewApiBaseUrl(options: Pick<PreviewOptions, "host" | "port">): string {
  const host = options.host.includes(":") ? `[${options.host}]` : options.host;
  const url = `http://${host}:${options.port}/api/v1`;
  const verdict = validateApiBaseUrl(url);
  if (!verdict.ok || verdict.kind !== "loopback-http") throw new Error("Internal error: the preview API URL must be a loopback URL accepted by the production guard.");
  return url;
}

/** `extraPlugins` is for tests only (e.g. a build marker to produce a distinguishable second build). */
export async function buildPreview(options: PreviewOptions, root: string, extraPlugins: import("vite").PluginOption[] = []): Promise<void> {
  const { build } = await import("vite");
  const previous = process.env.VITE_API_BASE_URL;
  process.env.VITE_API_BASE_URL = previewApiBaseUrl(options); // process env wins over .env.local for this build only
  try {
    await build({ configFile: resolve(root, "vite.config.ts"), root, logLevel: "warn", build: { outDir: options.outDir, emptyOutDir: true }, plugins: extraPlugins });
  } finally {
    if (previous === undefined) delete process.env.VITE_API_BASE_URL;
    else process.env.VITE_API_BASE_URL = previous;
  }
}

export async function startPreview(options: PreviewOptions, root: string) {
  const { preview } = await import("vite");
  return preview({
    configFile: resolve(root, "vite.config.ts"),
    root,
    logLevel: "warn",
    build: { outDir: options.outDir },
    preview: {
      host: options.host,
      port: options.port,
      strictPort: true,
      open: false,
      // Same-origin API: /api/* is forwarded to the local Django dev server (loopback only).
      proxy: { "/api": { target: options.apiTarget, changeOrigin: true } },
    },
  });
}

async function main() {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const options = parsePreviewArgs(process.argv.slice(2));
  if (options.build) {
    console.log(`Building the production PWA into ${options.outDir} (API: ${previewApiBaseUrl(options)} -> ${options.apiTarget}) ...`);
    await buildPreview(options, root);
  }
  const server = await startPreview(options, root);
  const url = server.resolvedUrls?.local[0] ?? `http://${options.host}:${options.port}/`;
  console.log(`\nPWA production preview: ${url}`);
  console.log(`API calls are forwarded to ${options.apiTarget}. Press Ctrl+C to stop.`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
