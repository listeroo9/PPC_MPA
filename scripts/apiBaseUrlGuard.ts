import { loadEnv, type Plugin } from "vite";

/**
 * Production-build guard for the API destination. `VITE_API_BASE_URL` is compiled into the bundle, and the client falls back to a local
 * development address when it is unset, so a production build made without it would silently ship an app (and an installed PWA) that talks to
 * a loopback address no user can reach. This plugin fails the build instead. It runs for `vite build` only; `npm run dev`, `dev:lan` and
 * `vite preview` are unaffected.
 *
 * Rules (no host, LAN address or deployment URL is hardcoded):
 *  - missing, empty or whitespace-only: build fails;
 *  - not an absolute http(s) URL, or it carries credentials: build fails;
 *  - https: accepted for any host;
 *  - http to a loopback host (localhost, 127.0.0.0/8, ::1): accepted, a local production preview on the developer's own machine;
 *  - http to any other host (a LAN address, or a public host): rejected, because an HTTPS-served app cannot call it (mixed content). A LAN
 *    presentation build must opt in explicitly with `MPA_ALLOW_INSECURE_API=true` (a build-time flag that is never bundled).
 * Messages name the variable and the reason but never echo the configured value.
 */

export const API_BASE_URL_VARIABLE = "VITE_API_BASE_URL";
export const ALLOW_INSECURE_VARIABLE = "MPA_ALLOW_INSECURE_API";

export type ApiBaseUrlVerdict = { ok: true; kind: "https" | "loopback-http" | "insecure-opt-in" } | { ok: false; message: string };

const isLoopbackHost = (hostname: string): boolean => {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
};

export function validateApiBaseUrl(raw: string | undefined, options: { allowInsecure?: boolean } = {}): ApiBaseUrlVerdict {
  const value = (raw ?? "").trim();
  if (!value) {
    return {
      ok: false,
      message:
        `${API_BASE_URL_VARIABLE} is not set. Production builds must be told where the backend API lives: set ${API_BASE_URL_VARIABLE} ` +
        `(for example in .env.local, or in the build environment) to the API base URL, then rebuild. See .env.example.`,
    };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, message: `${API_BASE_URL_VARIABLE} is not a valid absolute URL. Set it to the full API base URL including the scheme (https://...) and rebuild.` };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, message: `${API_BASE_URL_VARIABLE} must use https (or http for a local preview). Fix the scheme and rebuild.` };
  }
  if (url.username || url.password) {
    return { ok: false, message: `${API_BASE_URL_VARIABLE} must not contain credentials. Remove them and rebuild.` };
  }
  if (url.protocol === "https:") return { ok: true, kind: "https" };
  if (isLoopbackHost(url.hostname)) return { ok: true, kind: "loopback-http" };
  if (options.allowInsecure) return { ok: true, kind: "insecure-opt-in" };
  return {
    ok: false,
    message:
      `${API_BASE_URL_VARIABLE} uses plain http to a non-local host. An app served over HTTPS cannot call an http API (mixed content), so a public deployment must use https. ` +
      `For a local-network (LAN) presentation build only, set ${ALLOW_INSECURE_VARIABLE}=true in the build environment to accept it explicitly.`,
  };
}

export function apiBaseUrlGuard(): Plugin {
  return {
    name: "mpa-api-base-url-guard",
    apply: "build",
    configResolved(config) {
      const env = loadEnv(config.mode, config.envDir || config.root, ["VITE_", "MPA_"]);
      const verdict = validateApiBaseUrl(env[API_BASE_URL_VARIABLE], { allowInsecure: env[ALLOW_INSECURE_VARIABLE] === "true" });
      if (!verdict.ok) throw new Error(`[mpa] ${verdict.message}`);
    },
  };
}
