// Render static-site rewrite compatibility probe (Phase D1). THROWAWAY: synthetic data only, no PPC MPA code, secrets or tokens.
// Node built-ins only (no dependencies). Every route lives under /api/compat/ so a static-site rule `/api/*` -> `https://<echo>/api/*`
// exercises it exactly like the real `/api/v1/*` would. For a LOCAL self-test it also serves ./site at / (on Render the static site does).
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT || 10000);
const SITE = join(dirname(fileURLToPath(import.meta.url)), "site");
const MAX_BODY = 12 * 1024 * 1024; // the probe itself accepts more than Django's 2 MiB so the PROXY limit is what is measured
const COOKIE = "__Secure-compat_refresh";
const SESSION_COOKIE = "__Secure-compat_session";
let counter = 0;

function send(res, status, body, headers = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body, null, 2);
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
  res.end(status === 204 || status === 304 ? undefined : payload);
}

async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > MAX_BODY) return { tooLarge: true, size }; chunks.push(chunk); }
  return { buffer: Buffer.concat(chunks), size };
}

function describe(req, url, body) {
  let json = null;
  if (body?.buffer && body.size <= 64 * 1024 && /json/.test(req.headers["content-type"] || "")) { try { json = JSON.parse(body.buffer.toString("utf8")); } catch { json = "<invalid json>"; } }
  return {
    n: ++counter,
    receivedAt: new Date().toISOString(),
    method: req.method,
    path: url.pathname,
    rawQuery: url.search,
    query: [...url.searchParams.entries()],
    headers: req.headers,              // all request headers as received (synthetic values only)
    remoteAddress: req.socket.remoteAddress,
    bodyBytes: body?.size ?? 0,
    bodySha256: body?.buffer ? createHash("sha256").update(body.buffer).digest("hex") : null,
    bodyJson: json,
  };
}

const cookieAttrs = (maxAge) => `Path=/api/compat/; HttpOnly; Secure; SameSite=Strict${maxAge === undefined ? "" : `; Max-Age=${maxAge}`}`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://probe.local");
  const p = url.pathname;
  try {
    if (p === "/healthz") return send(res, 200, { ok: true });
    if (!p.startsWith("/api/compat/")) {
      // local self-test only: act as the static site
      const file = p === "/" ? "index.html" : p.slice(1);
      if (!/^[\w.-]+$/.test(file)) return send(res, 404, { detail: "not found" });
      try { const data = await readFile(join(SITE, file)); res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(data); }
      catch { return send(res, 404, { detail: "not found" }); }
    }
    const route = p.slice("/api/compat/".length);
    console.log(`${new Date().toISOString()} ${req.method} ${p}${url.search} ua=${(req.headers["user-agent"] || "").slice(0, 40)}`);

    if (route.startsWith("echo")) { const body = await readBody(req); return send(res, 200, describe(req, url, body)); }

    if (route === "cookie/set" && req.method === "POST") {
      const value = `synthetic-${randomBytes(8).toString("hex")}`;
      // TWO Set-Cookie headers on purpose: a proxy that merges or drops duplicates must show up here
      res.setHeader("Set-Cookie", [`${COOKIE}=${value}; ${cookieAttrs(3600)}`, `${SESSION_COOKIE}=${value}; ${cookieAttrs()}`]);
      return send(res, 200, { set: [COOKIE, SESSION_COOKIE], valueFingerprint: value.slice(-6) });
    }
    if (route === "cookie/clear" && req.method === "POST") {
      res.setHeader("Set-Cookie", [`${COOKIE}=; ${cookieAttrs(0)}`, `${SESSION_COOKIE}=; ${cookieAttrs(0)}`]);
      return send(res, 200, { cleared: [COOKIE, SESSION_COOKIE] });
    }
    if (route.startsWith("status/")) {
      const code = Number(route.split("/")[1]);
      if (!Number.isInteger(code) || code < 200 || code > 599) return send(res, 400, { detail: "bad code" });
      const headers = (code === 429 || code === 503) ? { "Retry-After": "7" } : {};
      if (code >= 300 && code < 400) headers.Location = url.searchParams.get("to") || "/api/compat/echo/redirected";
      return send(res, code, { status: code, n: ++counter }, headers);
    }
    if (route.startsWith("cache/")) {
      const mode = route.split("/")[1];
      const cc = { "no-store": "no-store", private: "private, no-cache", public: "public, max-age=300", none: null }[mode];
      if (cc === undefined) return send(res, 400, { detail: "mode: no-store|private|public|none" });
      res.writeHead(200, { "Content-Type": "application/json", ...(cc ? { "Cache-Control": cc } : {}) });
      return res.end(JSON.stringify({ mode, n: ++counter, at: Date.now() }));
    }
    if (route === "size" && req.method === "POST") {
      const body = await readBody(req);
      if (body.tooLarge) return send(res, 413, { detail: "probe limit", receivedAtLeast: body.size });
      return send(res, 200, { bodyBytes: body.size, bodySha256: createHash("sha256").update(body.buffer).digest("hex") });
    }
    if (route.startsWith("delay/")) {
      const ms = Math.min(Number(route.split("/")[1]) || 0, 180_000);
      await new Promise((r) => setTimeout(r, ms));
      return send(res, 200, { delayedMs: ms });
    }
    return send(res, 404, { detail: "unknown probe route" });
  } catch (error) {
    return send(res, 500, { detail: String(error) });
  }
});
server.listen(PORT, "0.0.0.0", () => console.log(`compat probe listening on ${PORT}`));
