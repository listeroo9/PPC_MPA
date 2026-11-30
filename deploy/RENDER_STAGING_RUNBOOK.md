# PPC MPA — Render staging runbook (P4A, preparation only)

> **Historical preparation document.** Production has been running on Render since 2026-11-24; the current state is Section 20 of `docs/PPC_MPA_COMPLETE_SYSTEM_KNOWLEDGE_BASE.md`. The text below describes the plan before the first deployment.

Status when written: **prepared, not executed.** No Render service has been created, the Docker image has never been built, no database has been
initialized and no email has been sent. Everything marked *verify* is an assumption taken from Render's documentation that must be
confirmed on the first real deploy. Placeholders in `<angle brackets>` are filled in by the operator; **never write real secrets,
domains or credentials into this repository.**

**Gates.** Several steps below create billable services, handle real secrets or touch real data. Each is marked **[COST]** (a billable
resource or plan) or **[APPROVAL]** (needs the project owner's explicit go-ahead). Do not cross a marked step without it; the full list
is in section 7.

Companion documents: [`RENDER_STAGING_CHECKLIST.md`](RENDER_STAGING_CHECKLIST.md) (what to test),
[`../database/FRESH_DATABASE_INITIALIZATION.md`](../database/FRESH_DATABASE_INITIALIZATION.md) (database procedure),
[`../backend/README.md`](../backend/README.md) (runtime, email, Docker details).

## 1. Architecture (the minimum the application needs)

| # | Render service | Purpose | Why it is needed |
|---|---|---|---|
| 1 | **Static Site** | The React/Vite app (`dist/`) | The frontend is a static build; Django serves no frontend assets. |
| 2 | **Web Service, Docker** | Django REST API (Gunicorn) | GeoDjango needs GDAL/GEOS, which Render's native Python runtime cannot install. |
| 3 | **Postgres** (PostgreSQL 18, PostGIS) | The SQL-owned schema | The only data store. |
| 4 | **Key Value** (Redis-compatible) | Shared cache and throttle counters | Production startup **requires** `CACHE_URL`; throttles must be shared across workers. |

Not needed (do not add): background workers, cron jobs, persistent disks, a CDN or proxy in front, object storage, WhiteNoise, a
separate OTP service. All four services should be in **one region**, so the database and cache are reached over Render's private
network with their **internal** URLs. Browser → API traffic is cross-origin (static site origin ≠ API origin), which the API's CORS
allow-list is built for; no cookies are used (bearer tokens), so no CSRF origin list is needed.

### URLs and connection strings: which one goes where
Four different addresses are involved. Mixing them up is the most likely first-deploy mistake.

| Name used here | What it is | Used by | Goes into |
|---|---|---|---|
| `<STATIC_ORIGIN>` | The Static Site's **public HTTPS origin** (`https://...`, no path, no trailing slash) | the **browser** | API `CORS_ALLOWED_ORIGINS` and API `FRONTEND_BASE_URL` |
| `<API_HOST>` | The API's **public HTTPS hostname** (the browser-reachable address Render gives the Web Service, or a custom domain) | the **browser** (and curl) | Static Site `VITE_API_BASE_URL=https://<API_HOST>/api/v1`; API `DJANGO_ALLOWED_HOSTS` if a custom domain |
| Postgres **internal** URL | Private-network address, same region only | the **API service** | API `DATABASE_URL` |
| Postgres **external** URL | Public address of the database | the **operator's `psql`**, only for database initialization | nowhere (never in a service, the static site, a file or the repo) |
| Key Value **internal** URL | Private-network address, same region only | the **API service** | API `CACHE_URL` |

Relationships that must always hold:
- `VITE_API_BASE_URL` (Static Site, **build time**) = `https://<API_HOST>/api/v1`. A browser cannot reach an internal URL, so the
  static site must use the API's public HTTPS address. It is compiled into the bundle: change it, then rebuild the Static Site.
- `FRONTEND_BASE_URL` (API, **runtime**) = `<STATIC_ORIGIN>`, the same origin that appears in `CORS_ALLOWED_ORIGINS`. It is the base of every
  link in an email (Admin request link, researcher claim link). It has no path; the claim link becomes
  `<STATIC_ORIGIN>/research/claim#<secret>`.
- If either public address changes (custom domain, renamed service), update **both sides** and redeploy both: API environment
  (`CORS_ALLOWED_ORIGINS`, `FRONTEND_BASE_URL`, `DJANGO_ALLOWED_HOSTS`) and a rebuilt Static Site.
- The API reads the database and cache only through the internal URLs; the Static Site never sees them.

### Plans and cost implications
Prices change; **confirm every figure on <https://render.com/pricing> before creating anything.** The figures below are what Render's
own pages showed when this was prepared.

| Service | Staging choice | Cost notes |
|---|---|---|
| Static Site | Free | Global CDN, automatic TLS; each deploy atomically invalidates the CDN cache. |
| API Web Service | **Paid instance (Starter or above)** | [Free web services block outbound SMTP ports 25/465/587](https://render.com/changelog/free-web-services-will-no-longer-allow-outbound-traffic-to-smtp-ports), spin down when idle (~1 minute to wake), and have no Shell, so Gmail OTP email and the first-Admin commands cannot work on Free. Starter was listed at about $7/month (512 MB). **Memory:** the image's own default is 2 Gunicorn workers, but Render sets `WEB_CONCURRENCY=1` on the production instance, so 1 worker runs (confirmed 2026-11-30). |
| Postgres | Paid basic tier for anything that must persist; **Free only for a throw-away rehearsal** | [Free Postgres expires after 30 days (14-day grace, then deleted), has no backups and allows one per workspace](https://render.com/docs/free). Paid instances are billed per instance type plus storage and are backed up for point-in-time recovery (window depends on the workspace plan). Check the connection limit of the chosen tier against `1 worker × 1 connection` (production, 2026-11-30; the image default is 2 workers) plus operator sessions. PostGIS is [supported on PostgreSQL 13+](https://render.com/docs/postgresql-extensions); run `SELECT PostGIS_full_version()` to confirm. |
| Key Value | Free is acceptable for staging | Free: one per workspace, 25 MB, 50 connections, **memory only (data lost on restart)**. Here it only holds throttle counters and public-cache entries, which rebuild themselves; the app pool is 5 connections per worker. Use a paid instance if persistence or more connections matter. |

Minimum staging that exercises everything (email, shell, persistence) therefore needs **a paid web service and a paid database**;
the static site and Key Value can be free. Custom domains, extra regions and larger instances are optional later costs.

## 2. Static Site (React/Vite)

**Settings (dashboard → New → Static Site; repository root as Root Directory):**

| Setting | Value |
|---|---|
| Build Command | `npm ci && npm run build` |
| Publish Directory | `dist` |
| Environment | `VITE_API_BASE_URL=https://<API_HOST>/api/v1` (https, ends in `/api/v1`, no trailing slash needed) and `NODE_VERSION=<major>` (local builds used Node 24; confirm Render accepts it, else use a supported LTS and rebuild locally first) |

Verified locally with a placeholder URL (`npm ci --dry-run` reports the lockfile is in sync; `vite build` succeeds):
the build **fails by design** if `VITE_API_BASE_URL` is missing, not an absolute URL, contains credentials, or is plain `http` to a
non-loopback host (`scripts/apiBaseUrlGuard.ts`), so a build can never ship a loopback or insecure API address. The value is
compiled into the bundle, so **changing the API URL requires a rebuild** (Manual Deploy → *Clear build cache & deploy* if needed).
Do not set `MPA_ALLOW_INSECURE_API`.

Build output observed (`dist/`): `index.html` (carries `<meta name="mpa-build">`), `sw.js` (generated, build id baked in),
`version.json` (`{"buildId": …}`), `manifest.webmanifest`, `offline.html`, `icons/*.png`, and a **flat** `assets/` directory of
content-hashed JS, CSS, fonts and images (no sub-directories).

**Redirects/Rewrites** (Render does **not** add the single-page-app fallback automatically — [Render docs](https://render.com/docs/static-sites)):

| Type | Source | Destination |
|---|---|---|
| **Rewrite** | `/*` | `/index.html` |

This makes a direct visit or refresh on any React Router path (for example `/dashboard/ordinances`, `/research/claim`) load the app.
*Verify:* real files must still win over the rewrite — `/sw.js`, `/version.json`, `/manifest.webmanifest`, `/offline.html` and
`/assets/*` must return their own content, not the HTML shell (checklist item). A stale hashed asset that no longer exists will
fall back to the HTML shell (HTTP 200); the app already handles failed chunk loads (`ChunkErrorBoundary`) and the PWA update prompt.

**Response headers** (dashboard → Headers; wildcard rules per [Render's header docs](https://render.com/docs/static-site-headers):
`/*.css` matches only top-level files, `/**/*.css` nested ones). Needed so that updates are seen immediately while hashed files
stay cached for a year:

| Path | Header | Value | Reason |
|---|---|---|---|
| `/sw.js` | `Cache-Control` | `no-cache` | A browser must be able to see a new worker on every check. |
| `/version.json` | `Cache-Control` | `no-store` | The page polls it to detect a newer deployment. |
| `/index.html` | `Cache-Control` | `no-cache` | The shell references the current hashed assets and carries the build id. |
| `/manifest.webmanifest` | `Cache-Control` | `no-cache` | Cheap to revalidate. |
| `/offline.html` | `Cache-Control` | `no-cache` | Offline fallback must match the build. |
| `/assets/*` | `Cache-Control` | `public, max-age=31536000, immutable` | Every file name contains a content hash. |
| `/icons/*` | `Cache-Control` | `public, max-age=86400` | Not content-hashed; a day is safe. |

*Verify with `curl -I`* after the first deploy: Render's default `Cache-Control` for static files is not documented in the pages
reviewed, and [rule precedence between a broad and a specific path has been reported as inconsistent](https://community.render.com/t/static-site-http-response-headers-priority/26918).
Whether the root path `/` also needs its own rule is part of that verification. Do **not** add a strict `Referrer-Policy` or a
Content-Security-Policy as part of this step: map tiles from other origins rely on the browser's default referrer behaviour, and a CSP
has not been designed for Leaflet's inline styles.

**PWA assumptions (unchanged architecture):** `sw.js` is registered at `/` scope after window load, caches only an exact allowlist
of this build's `/assets/*` and `/icons/*.png`, never touches the cross-origin API, and the page detects updates by both the worker
and `/version.json`. No change to the worker is made or needed. The service worker and install prompt require HTTPS, which Render provides.

## 3. API Web Service (Docker)

**Settings (dashboard → New → Web Service → connect the private repository):**

| Setting | Value |
|---|---|
| Language | Docker |
| Root Directory | *(leave empty — repository root)* |
| Dockerfile Path | `./backend/Dockerfile` (relative to the repository root) |
| Docker Build Context Directory | `./backend` (the directory holding the Dockerfile, `requirements.txt` and `manage.py`) |
| Docker Command | *(leave empty — the image's `CMD` is the Gunicorn command)* |
| Health Check Path | `/api/v1/health/` |
| Instance type | paid (see §1) |
| Region | same as the database and Key Value |

Why the root is left empty: Render's pages disagree on whether the Dockerfile path/context are relative to the repository root
([Blueprint reference](https://render.com/docs/blueprint-spec)) or to the Root Directory ([monorepo guide](https://render.com/docs/monorepo-support)).
With an empty Root Directory both readings give the same result. *Verify* on the first build that the context is `backend/`
(the `COPY requirements.txt` step succeeds). Optionally add a build filter so frontend-only commits do not rebuild the API.

The container binds `0.0.0.0:$PORT` (Render sets `PORT`, default 10000), runs as a non-root user, and has no `.env` or SQL files
inside. It starts in production mode (`DJANGO_DEBUG` unset). The image build itself fails if GDAL/GEOS cannot be loaded, so a
successful build is the first proof of GeoDjango compatibility. **Never** run migrations, schema SQL or seeding from the container
start-up command; initialization is a deliberate, operator-run step (§5).

**Render Shell / SSH compatibility (Dockerfile verified statically, not at runtime).** The database commands in §5 run in the API's
Shell. [Render's Docker-specific Shell requirements](https://render.com/docs/ssh) are: the image must **not** run its own SSH server or any
service on port 22; the Dockerfile must create a `~/.ssh` directory for the running user with `chmod 0700`; and a non-root running user
must have shell access. The image now creates user `app` (uid 10001) with a real home `/home/app`, login shell `/bin/bash` and an empty
`/home/app/.ssh` (`0700`, owned by `app`), installs no SSH server, exposes no port, embeds no key, and keeps `USER app` and the unchanged
Gunicorn `CMD`. No persistent disk may ever be mounted on `/home/app`. (A community thread says `openssh-server` is needed for non-root
users; Render's official page does not require it, so it was **not** added. If the first Shell connection fails, this is the first
thing to re-check against Render's current page.) The Shell needs a **paid** instance and a successful deploy; it is not available on Free.
`backend/apps/core/test_dockerfile.py` guards these properties statically.

## 4. Environment variables

Enter these in each service's **Environment** page; mark secrets as secret. **Do not put values in any tracked file.** Generate secrets
offline (a password manager or `python -c "import secrets; print(secrets.token_urlsafe(64))"`) and store them in the owner's vault.

### 4.1 Static Site
| Name | Required | Notes |
|---|---|---|
| `VITE_API_BASE_URL` | **Yes** | `https://<API_HOST>/api/v1`; build-time only. |
| `NODE_VERSION` | Recommended | Pin the Node major (see §2). |

### 4.2 API — required (production start-up fails without them)
| Name | Value / source |
|---|---|
| `DJANGO_DEBUG` | `false` (also the default; set it explicitly). |
| `DJANGO_SECRET_KEY` | Unique, ≥ 50 characters, secret. Never reuse a development value. |
| `DATABASE_URL` | Postgres **internal** URL (`postgresql://user:password@host/dbname`; a `sslmode` query is the only query option accepted). Alternative: `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_HOST` (+ `DB_PORT`). |
| `CACHE_URL` | Key Value **internal** URL (`redis://…` or `rediss://…`). |
| `CORS_ALLOWED_ORIGINS` | Exact static-site origin(s), https, no path or trailing slash, comma-separated. |
| `FRONTEND_BASE_URL` | The static-site origin (https). Used for the email links (Admin request, researcher claim). |
| `DJANGO_ALLOWED_HOSTS` **or** `RENDER_EXTERNAL_HOSTNAME` | Render sets `RENDER_EXTERNAL_HOSTNAME` automatically on web services (*verify*); add custom API domains to `DJANGO_ALLOWED_HOSTS` (hostnames only, no scheme/port/wildcard). |
| `EMERGENCY_RECOVERY_KEY_HASH` | A Django-encoded password **hash** of an offline-generated recovery key (see `backend/README.md`); never the raw key. |
| `EMAIL_BACKEND` | `django.core.mail.backends.smtp.EmailBackend` |
| `EMAIL_HOST`, `EMAIL_PORT` | `smtp.gmail.com`, `587` |
| `EMAIL_USE_TLS` / `EMAIL_USE_SSL` | Exactly one `true` (`587` + TLS, or `465` + SSL). |
| `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD` | The sending account and a Google **app password** (secret). |
| `DEFAULT_FROM_EMAIL` | `PPC MPA <same address as EMAIL_HOST_USER>` |

### 4.3 API — required for a feature (not enforced at start-up)
| Name | Notes |
|---|---|
| `AUTHORITY_TOTP_ENCRYPTION_KEY` | A Fernet key generated **offline** (`cryptography.fernet.Fernet.generate_key()`), new for this environment, never the development key. Without it Protected Authority fails closed (Admin-to-Admin changes are denied). **Back it up separately from the database:** losing it makes every enrolled authenticator unusable. |

### 4.4 API — optional but recommended
| Name | Notes |
|---|---|
| `JWT_SIGNING_KEY` | Separate signing key (defaults to `DJANGO_SECRET_KEY`). Changing it signs everyone out. |
| `RESEARCH_API_TOKEN_HMAC_KEY` | Separate digest key (defaults to `DJANGO_SECRET_KEY`). **Changing it invalidates every issued research credential.** |
| `EMAIL_TIMEOUT` | Default 10 s (max 120). |

### 4.5 API — optional tuning (defaults are safe)
`WEB_CONCURRENCY` (2; Render sets 1 in production), `GUNICORN_TIMEOUT` (60), `GUNICORN_GRACEFUL_TIMEOUT`, `GUNICORN_KEEPALIVE`, `DB_CONN_MAX_AGE` (60),
`DB_CONNECT_TIMEOUT_SECONDS` (5), `DB_STATEMENT_TIMEOUT_MS` (30000, must stay > 0), `DJANGO_SECURE_HSTS_SECONDS` (3600; raise only after
HTTPS and the final domain are verified), `ACCESS_TOKEN_MINUTES` (10), `REFRESH_TOKEN_DAYS` (7), the `*_RATE` / `*_THROTTLE_RATE` limits,
OTP settings (`MFA_OTP_TTL_SECONDS` 300, `EMAIL_VERIFICATION_OTP_TTL_SECONDS` 300, attempts and cooldowns), request/geometry limits and
public-cache TTLs. All are listed in `backend/.env.example`.

### 4.6 Never set in a Render environment
`DJANGO_DEBUG=true`, `DEV_LAN_HOST`, `POSTGRES_GIS_BIN_DIR` (Windows only), the console or locmem email/cache backends,
`CSRF_TRUSTED_ORIGINS` (not needed for the bearer-token API), `MPA_ALLOW_INSECURE_API`, and any development or demo credential.
`GDAL_LIBRARY_PATH` / `GEOS_LIBRARY_PATH` only if Django cannot find the libraries (the build check would report it).

### 4.7 Settings that cannot be taken from the code
- **Client IP / throttling:** `NUM_PROXIES` is 0, so behind Render's proxy all visitors may share one throttle identity (for example a
  5-per-minute login limit for everyone). Verify the real behaviour on staging (checklist) **before** deciding on any change; do not
  change it speculatively.
- **Public contact details:** shown by "Reporting Info" from Admin → System Settings; the built-in fallback values are placeholders
  (`mpa@puertoprincesampa.gov`, `+63 (48) 434-1234`) and must be replaced by confirmed official values before the site is public.

## 5. Deployment sequence

The services depend on each other's URLs, so create them in this order (all in the same region). Stop and fix at the first failure.

1. **Static Site first** [APPROVAL], with a temporary `VITE_API_BASE_URL=https://placeholder.invalid/api/v1` (any valid https value builds).
   Note its public origin → `<STATIC_ORIGIN>`. Add the rewrite and the headers (§2).
2. **Postgres** (PostgreSQL 18) **[COST][APPROVAL]**. Note the **internal** and **external** URLs. Do not connect the API yet.
3. **Key Value**. Note the **internal** URL.
4. **API Web Service** (§3) **[COST][APPROVAL]** with every variable in §4.2–4.3 (`CORS_ALLOWED_ORIGINS` and `FRONTEND_BASE_URL` = `<STATIC_ORIGIN>`).
   First build proves GDAL/GEOS. Note the API host → `<API_HOST>`. Do **not** open it to users yet.
5. **Static Site again:** set `VITE_API_BASE_URL=https://<API_HOST>/api/v1` and redeploy with a cleared build cache.
6. **Initialize the database** (below) — only now, and only once.
7. Run the **checklist** (`RENDER_STAGING_CHECKLIST.md`). Tests that need real records, real email or official contact data wait for
   explicit owner approval.

### Database initialization (operator-run, never automatic) [APPROVAL]
Order matters and must not be rearranged: **SQL schema and migrations, then validations, then `migrate identity`, then first Admin, then
first sign-in/email verification, then Protected Authority bootstrap.** The API can be deployed earlier (its health check does not touch
the database), but every other endpoint fails until the schema exists, so do not let anyone use the site before the sequence is
complete. Nothing here runs at container start: no automatic schema creation, no automatic migration, no automatic first Admin, no seeding.
The full procedure, with failure and recovery guidance, is in `database/FRESH_DATABASE_INITIALIZATION.md`. In Render terms:

| Step | Where | Command / action |
|---|---|---|
| a. Confirm server and extensions | operator machine with `psql` | `psql "<EXTERNAL_DATABASE_URL>" -c "select version();"` — expect PostgreSQL 18; confirm `postgis` and `pgcrypto` are available. |
| b. Base schema, then migrations `001`–`019` in numeric order | operator machine with `psql` (the SQL files are deliberately **not** in the image) | One file at a time with `-v ON_ERROR_STOP=1 -f <file>`; no `--single-transaction`. |
| c. Validation scripts `008`–`019` + schema validation | same | Before any account exists (each ends in `ROLLBACK`; `017` needs zero holders). |
| d. Django identity tables only | **API service → Shell** (paid) | `python manage.py migrate identity` — never a bare `migrate`. |
| e. First Admin | API Shell (interactive) | `python manage.py create_first_admin` (prompts; password typed twice, never shown). *Verify* the Render Shell provides a real terminal. |
| f. First sign-in | browser, **real mailbox** | Sign in → emailed verification code → continue. SMTP must already work. |
| g. Protected Authority | API Shell | `python manage.py bootstrap_protected_authority --dry-run`, then without it; then the owner enrolls in the app (emailed code, then authenticator). |

**What is verified and what is not (Shell and the two interactive commands).** Verified: both commands refuse to run unless
`sys.stdin.isatty()` is true and read secrets through `getpass`/`input` prompts (covered by the existing automated tests with a
simulated terminal); the Dockerfile meets Render's documented Shell requirements. **Only provable after deployment:** that the
Dashboard Shell (or `render ssh <service>` from the Render CLI) provides a real terminal; that the service's environment variables
are present in that session; and that password input is not echoed. Render's SSH page does not state the terminal or environment
behaviour. The checklist (A8) tests the terminal safely **without writing anything**. If the Dashboard Shell does not provide a
terminal, use `render ssh` from the Render CLI; if neither works, run the commands from an operator machine with the production
environment and GDAL (never weaken the commands' terminal checks to make a shell work).

Keep the external database URL only on the operator machine for step a–c and remove the allow-list entry afterwards if one was added
(*verify* Render's current inbound-access defaults for databases). Never run steps b–c against a database that holds real data.
If the Shell is unavailable, run steps d, e and g from an operator machine that has the production environment variables and GDAL
installed; never put secrets in shell history (the commands take no secret arguments).

### Rollback and recovery
- **Frontend:** redeploying a previous successful deploy restores the previous **build** (including the `VITE_API_BASE_URL` it was built
  with). Limitations: the **Rewrite rule, the response headers and the environment variables are service settings, not part of a
  deploy**, so a rollback does not revert them. Record them (this runbook) and restore them by hand if they were changed. If the API's
  public address changed since that build, the rolled-back site points at the old address; rebuild instead.
- **API:** redeploy the previous image. Environment variables are current settings, not part of the image, so a rollback keeps today's
  variables. The application never changes the schema on start-up, so a code rollback does not touch data.
- **Database (brand-new, empty only):** drop and recreate, then repeat from step 6. After the first Admin exists, never drop: restore from
  the provider's backup (rehearse the restore) and keep the authority key and other secrets backed up separately.

## 6. First-deployment safeguards (hard rules)
- **No automatic destructive database initialization.** Nothing runs schema SQL, `migrate`, seeds or drops anything at container start;
  initialization is a one-time, operator-run, approved sequence (§5). Dropping a database is allowed only while it is brand new and empty.
- **No automatic first Admin.** `create_first_admin` is interactive-only (no arguments, no flags, no scripting), refuses if any Admin
  exists, and is run by the owner by hand.
- **No demo credentials.** Never run `seed_demo_*`, never reuse a development, demo or "temporary" password, never insert an Admin by hand.
- **No secrets in tracked files or images.** Secrets exist only in Render's environment settings and the owner's vault; the
  Dockerfile sets none and `.dockerignore` keeps `.env*`, SQL and dumps out of the image (checked by `test_dockerfile.py`).
- **No real accounts copied from development.** The staging/production database starts empty; development accounts, authority
  enrollments and authenticator secrets are never transferred.
- **No public launch until all of these are verified on staging:** real SMTP delivery (OTP, verification, enrollment, claim and
  rejection emails), the full authentication and Protected Authority flow, the proxy client-IP and throttling behaviour (checklist A6),
  and the **confirmed official** public reporting contact details (checklist B3). Until then do not publish the address.

## 7. Cost and approval gates

| Gate | Step | Marker |
|---|---|---|
| G1 | Choose and create the paid **API Web Service** and **Postgres** (and optionally a paid Key Value) | **[COST][APPROVAL]** |
| G2 | Create the Static Site and the (free) Key Value | free, but **[APPROVAL]** to create any Render resource |
| G3 | Generate production secrets (offline) and enter them in Render | **[APPROVAL]** (the owner holds the vault) |
| G4 | Initialize the database (§5 a to d) | **[APPROVAL]** |
| G5 | Create the first Admin and bootstrap authority (§5 e to g) with the owner's real email | **[APPROVAL]** |
| G6 | Enter the Gmail sender and app password; any real email test | **[APPROVAL]** |
| G7 | Enter the official public contact values | **[APPROVAL]** (values supplied by the owner) |
| G8 | Custom domains, larger plans, extra regions, longer HSTS | **[COST][APPROVAL]** |
| G9 | Make the site public | **[APPROVAL]**, only after the §6 conditions |

## 8. What this preparation did **not** do
No Render resource was created; no secret or domain was generated or recorded; the Docker image was not built here (Docker is not
installed on this machine), so **the image is unbuilt and every runtime property is unproven** (only statically checked); the database
procedure was rehearsed only on a local disposable PostgreSQL 18 database; SMTP, header behaviour, rewrite precedence,
`RENDER_EXTERNAL_HOSTNAME`, Shell terminal behaviour, proxy client-IP behaviour and every price above are unverified until the first
staging deploy.
