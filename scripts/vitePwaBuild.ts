import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

/**
 * Build-time PWA integration (production builds only; nothing runs in the dev server).
 *
 * One build identifier ties four outputs together so an open tab can always tell that a newer deployment exists:
 *   - `sw.js`          generated from `src/sw/sw.template.js` with the identifier and the exact static-file allowlist baked in, so the worker's
 *                      bytes change whenever any application asset changes (browsers only install a new worker when `sw.js` differs);
 *   - `version.json`   `{ "buildId": "…" }`, polled by the page as a second, worker-independent detector;
 *   - `index.html`     `<meta name="mpa-build" content="…">`, so every loaded document knows which build it is;
 *   - the allowlist    the emitted `/assets/*` files plus `/icons/*.png`: the only URLs the worker may ever cache.
 * The identifier is a hash of the emitted file names. Vite content-hashes them, so it changes when (and only when) an application asset changes;
 * there are no timestamps, so rebuilding unchanged source yields identical output.
 */

export const BUILD_META_NAME = "mpa-build";
const PLACEHOLDER = /__[A-Z][A-Z_]+__/;
const GENERATED = new Set(["sw.js", "version.json"]);

/** Files that identify a build: every emitted non-HTML, non-generated, non-source-map file. */
export function staticFileNames(fileNames: readonly string[]): string[] {
  return fileNames
    .filter((name) => !name.endsWith(".html") && !name.endsWith(".map") && !GENERATED.has(name))
    .sort();
}

export function computeBuildId(fileNames: readonly string[]): string {
  const names = staticFileNames(fileNames);
  if (names.length === 0) throw new Error("PWA build: no emitted assets to derive a build identifier from.");
  return createHash("sha256").update(names.join("\n")).digest("hex").slice(0, 16);
}

/** Exact public paths the worker may cache: this build's emitted assets that live under assets/, plus the icon files. */
export function assetAllowlist(fileNames: readonly string[], iconFiles: readonly string[]): string[] {
  const emitted = staticFileNames(fileNames).filter((name) => name.startsWith("assets/")).map((name) => `/${name}`);
  const icons = iconFiles.filter((name) => name.endsWith(".png")).map((name) => `/icons/${name}`);
  return [...emitted, ...icons].sort();
}

export function renderServiceWorker(template: string, buildId: string, allowlist: readonly string[]): string {
  const source = template
    .replaceAll("__BUILD_ID__", buildId)
    .replaceAll("__ASSET_ALLOWLIST__", JSON.stringify(allowlist));
  const leftover = source.match(PLACEHOLDER);
  if (leftover) throw new Error(`PWA build: unreplaced service-worker placeholder ${leftover[0]}.`);
  return source;
}

export function injectBuildMeta(html: string, buildId: string): string {
  if (html.includes(`name="${BUILD_META_NAME}"`)) return html.replace(new RegExp(`(<meta name="${BUILD_META_NAME}" content=")[^"]*(")`), `$1${buildId}$2`);
  if (!html.includes("</head>")) throw new Error("PWA build: index.html has no </head> to carry the build identifier.");
  return html.replace("</head>", `<meta name="${BUILD_META_NAME}" content="${buildId}" />\n  </head>`);
}

export function pwaBuild(options: { root: string }): Plugin {
  const iconDir = resolve(options.root, "public", "icons");
  const templatePath = resolve(options.root, "src", "sw", "sw.template.js");

  return {
    name: "mpa-pwa-build",
    apply: "build",
    enforce: "post",
    generateBundle(_outputOptions, bundle) {
      const names = Object.keys(bundle);
      const buildId = computeBuildId(names);
      const icons = readdirSync(iconDir);
      const allowlist = assetAllowlist(names, icons);
      if (allowlist.length === 0) throw new Error("PWA build: empty asset allowlist.");

      const html = bundle["index.html"];
      if (!html || html.type !== "asset") throw new Error("PWA build: index.html was not emitted before the PWA step; cannot add the build identifier.");
      html.source = injectBuildMeta(String(html.source), buildId);

      this.emitFile({ type: "asset", fileName: "sw.js", source: renderServiceWorker(readFileSync(templatePath, "utf8"), buildId, allowlist) });
      this.emitFile({ type: "asset", fileName: "version.json", source: `${JSON.stringify({ buildId })}\n` });
    },
  };
}
