# Render static-site rewrite compatibility probe (Phase D1, THROWAWAY)

Answers one question before the persistent-cookie architecture is built: does a Render Static Site rule
`/api/*` → `https://<api>/api/*` forward everything a first-party HttpOnly refresh cookie needs?

- `echo.mjs`: a dependency-free Node echo service (synthetic data only: no PPC MPA code, tokens, passwords or secrets).
- `site/index.html`: the static page whose origin the browser uses.
- `run-compat.mjs`: real Chromium (persistent profile, so a browser restart is real) plus Node checks 1–10. Run it from the PPC MPA
  repo, because it reuses that repo's Playwright.

Nothing here touches the production PPC MPA services. Delete the two Render services and the throwaway repo afterwards.

## Manual setup (about 10 minutes; Free instance types, no plan upgrade, no domain)

1. **Throwaway repo.** Create a new GitHub repository (private is fine if Render is connected to your GitHub) and put in it
   `echo.mjs`, `package.json` and the `site/` folder from this directory. No other files.
2. **Probe API: Render → New → Web Service**, then select the throwaway repo.
   - Name: e.g. `ppc-rewrite-probe-api`
   - Region: **the same region as `ppc-mpa-api`**, so latency is comparable
   - Runtime: Node · Build Command: `npm install` · Start Command: `node echo.mjs`
   - Instance Type: **Free** · Health Check Path: `/healthz` · no environment variables
3. **Probe site: Render → New → Static Site**, same repo.
   - Name: e.g. `ppc-rewrite-probe-site` · Build Command: `echo static` · Publish Directory: `site`
4. **Probe site → Redirects/Rewrites.** Add these two rules **in this order**; the second mirrors the production SPA rule so the ordering is tested too.

   | # | Source | Destination | Action |
   |---|---|---|---|
   | 1 | `/api/*` | `https://<probe-api>.onrender.com/api/*` | Rewrite |
   | 2 | `/*` | `/index.html` | Rewrite |

5. When both services are **Live**, run this from the PPC MPA repo root (about 5 minutes with `--slow`):

   ```
   node deploy/rewrite-compat/run-compat.mjs --site https://<probe-site>.onrender.com --echo https://<probe-api>.onrender.com --slow --out deploy/rewrite-compat/compat-render.json
   ```

   The runner wakes the Free web service first, which can take about a minute. The evidence file includes the public IP of the machine you
   ran it on (check 9, forwarded headers).
6. **Cleanup:** delete both probe services and the throwaway repo.

## What each check proves

| # | Check | PASS means |
|---|---|---|
| 1 | Wildcard path and query | Nested path, encoded `%2F`, repeated and empty parameters arrive unchanged; no redirect |
| 2 | Methods and bodies | GET/POST/PUT/PATCH/DELETE arrive with byte-identical JSON bodies (SHA-256) |
| 3 | Headers | `Authorization`, custom `X-PPC-Auth`, and `Origin` = the static origin reach the upstream |
| 4 | Set-Cookie | Two `Set-Cookie` headers reach the browser; it stores host-only, `HttpOnly; Secure; SameSite=Strict; Path=/api/compat/` cookies that JavaScript can't read, and sends them back |
| 5 | Persistence | The `Max-Age` cookie survives reload, closing the tab, and a browser restart (a session cookie is expected to drop at restart) |
| 6 | Clearing | `Max-Age=0` through the rewrite removes both cookies |
| 7 | Status and headers | 2xx/4xx/5xx codes unchanged; `Retry-After` on 429/503; `Cache-Control: no-store` preserved; raw redirect `Location` recorded |
| 8 | CDN caching | `no-store`/`private` responses are never served twice (`public` is the control) |
| 9 | Host and proxy headers | INFO: `Host`, `X-Forwarded-*`, `True-Client-IP`, `CF-Connecting-IP` upstream, via the rewrite vs direct, with spoofed headers sent |
| 10 | Latency and size | Median/p90 overhead; bodies up to Django's 2 MiB arrive intact; `--slow` measures the proxy timeout at 30/60/100 s |
