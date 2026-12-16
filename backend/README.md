# PPC MPA API foundation

This directory contains the Django/DRF API foundation. React remains the active
frontend and continues using its existing persistence. The API includes the
limited approval workflows documented below; frontend integration and general
domain CRUD endpoints remain deferred.

## Runtime

The project is configured for Python 3.13 and Django 5.2, with Django REST
Framework, `django-cors-headers`, `psycopg` 3, and built-in GeoDjango/PostGIS
support. On Windows, create the local environment from the repository root:

```powershell
py -3.13 -m venv backend\.venv
backend\.venv\Scripts\Activate.ps1
python -m pip install -r backend\requirements.txt
Copy-Item backend\.env.example backend\.env
```

For local development, set `DJANGO_SECRET_KEY` to a locally generated secret in
`backend\.env`; settings load that file only when `DJANGO_DEBUG=true`. In
production, provide `DJANGO_SECRET_KEY` through protected environment
configuration and set `DJANGO_DEBUG=false` (or leave it unset); a local `.env`
file is not loaded in that mode. `DJANGO_DEBUG` defaults to false. Set
`DB_NAME`, `DB_USER`, and `DB_PASSWORD` only for a safe development database
whose credentials are known. Set explicit `DJANGO_ALLOWED_HOSTS` and
`CORS_ALLOWED_ORIGINS` for each environment.

### Email delivery

Local development defaults to Django's console email backend. Email ownership
and login-MFA messages remain visible in the backend terminal; SMTP credentials
are not needed, and fake development addresses remain supported.

Production requires Django's SMTP backend and protected runtime values for
`EMAIL_BACKEND`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_HOST_USER`,
`EMAIL_HOST_PASSWORD`, `EMAIL_USE_TLS` or `EMAIL_USE_SSL`,
`DEFAULT_FROM_EMAIL`, and optionally `EMAIL_TIMEOUT` (10 seconds by default).
Production SMTP must use exactly one encrypted mode: STARTTLS with
`EMAIL_USE_TLS=true`, or implicit TLS with `EMAIL_USE_SSL=true`. The host,
port, credentials, and sender must be supplied explicitly; production startup
fails closed when any are missing or invalid. Never commit credentials or put
them in the frontend, database, API responses, logs, or audit metadata.

Use the same `DEFAULT_FROM_EMAIL` for ownership verification and login MFA.
Configure a sender address/domain verified by the provider; application-side
syntax validation does not establish provider ownership or inbox delivery.
Complete provider setup separately, including required DNS records such as
SPF and DKIM (and DMARC where appropriate). Messages remain no-reply unless a
separate reply-to requirement is established; do not reuse public System
Settings contact details as SMTP credentials or authentication configuration.

For Render, set the SMTP variable names above in the Web Service's protected
environment configuration. Use the provider's SMTP hostname, port, username,
password, encrypted transport mode, and verified sender; do not copy the
placeholders in `.env.example` as production values. No provider SDK or
provider-specific behavior is required. The health endpoint remains
provider-independent and does not contact SMTP.

#### Gmail SMTP example

The existing SMTP architecture supports Gmail without code changes: STARTTLS on port 587 (or implicit TLS on 465),
authentication with a Google **app password** (the account needs 2-Step Verification), a bounded timeout, and a sender
address. Set these in Render's protected environment settings (placeholders shown; never commit real values):

```text
EMAIL_BACKEND=django.core.mail.backends.smtp.EmailBackend
EMAIL_HOST=smtp.gmail.com
EMAIL_PORT=587
EMAIL_USE_TLS=true
EMAIL_USE_SSL=false
EMAIL_HOST_USER=<sending Gmail or Google Workspace address>
EMAIL_HOST_PASSWORD=<Google app password>
DEFAULT_FROM_EMAIL=PPC MPA <same address as EMAIL_HOST_USER>
EMAIL_TIMEOUT=10
```

- Use the same address for `EMAIL_HOST_USER` and `DEFAULT_FROM_EMAIL`; Gmail rewrites or rejects other senders. A free Gmail
  address cannot carry its own SPF/DKIM records (Google signs for its own domain); a custom domain on Google Workspace can.
- Startup validation is unchanged: it still refuses a missing host, credential or sender, no encryption (or both modes), an
  invalid sender and a timeout above 120 seconds.
- Gmail enforces its own daily sending limits (see Google's current Workspace/Gmail documentation); this system sends only
  one-time codes and a few research-access notices, but confirm the limit suits the expected sign-in volume.
- **Render plan requirement:** [Render blocks outbound SMTP traffic on ports 25, 465 and 587 for free web services](https://render.com/changelog/free-web-services-will-no-longer-allow-outbound-traffic-to-smtp-ports);
  a paid web service is needed for Gmail SMTP (confirm current plan details on Render's site before choosing a plan). Port 25
  is blocked regardless. If SMTP cannot be used, an HTTP email API would need a separate, reviewed code change.
- No real message is sent by the application at startup or by the health check; test delivery from a staging service with a
  controlled mailbox before go-live.

#### Email presentation

Every email is built by `apps/core/email_format.py` and sent through the existing `send_mail` calls with a plain-text body and an
HTML alternative. Subjects start with `PPC MPA:`. The HTML is one self-contained card (inline CSS, no images, fonts, scripts or
tracking) that stacks on phones. One-time codes state their purpose, the real remaining validity period (taken from the code's
actual expiry, so a capped resend is never overstated, and never rounded up: 90 seconds reads "1 minute 30 seconds") and the expiry clock time in Philippine time, with a do-not-share and an
ignore-if-not-requested line. Timestamps shown to people use Asia/Manila with a visible label; storage and calculations stay in
UTC. Links are built only from `FRONTEND_BASE_URL`; the researcher claim secret stays in the URL fragment.

On Windows, GeoDjango may need native GIS DLLs discoverable. If automatic
discovery fails, set `POSTGRES_GIS_BIN_DIR` to the installed PostgreSQL/PostGIS
`bin` directory; settings will add it to this process's DLL search path and
select its `libgdal-*.dll` / `libgeos_c.dll` when present. Explicit
`GDAL_LIBRARY_PATH` and `GEOS_LIBRARY_PATH` values override discovery. No
developer-specific library path is committed.

## Custom activity icons

| Endpoint | Access |
|---|---|
| `GET /api/v1/activity-icons/` | Admin (all), Staff (active only) |
| `POST /api/v1/activity-icons/` (`name`, `category`, `image_base64`) | Admin |
| `GET`, `PATCH` (`name`, `category`), `DELETE /api/v1/activity-icons/<id>/` | Admin |
| `POST /api/v1/activity-icons/<id>/archive/`, `.../restore/` | Admin |
| `GET /api/v1/public/activity-icons/<id>/image/` | Anyone: PNG bytes only, cached one day, no listing |

Images are stored in PostgreSQL (migration 019), never on disk. The server accepts PNG only (300 KB, 256 x 256, one frame), decodes
every pixel with Pillow and stores a new PNG built from the pixels, so metadata and hidden bytes never survive. Treat every stored
image as public: anyone with the direct URL can fetch it, whatever `showOrdinanceInformation` says, and a browser or proxy may keep a
copy for a day after the icon is deleted. Limits: `ACTIVITY_ICON_WRITE_RATE` (default `30/min` per user) and `PUBLIC_ACTIVITY_ICON_RATE` (`240/min` per IP). The
global request-body limit is unchanged. Rules and locking: `apps/domain/README.md`.

**Pillow maintenance.** Pillow is pinned in `requirements.txt` and parses untrusted input. Check its advisories before every deployment
(for example <https://osv.dev/list?ecosystem=PyPI&q=pillow>) and update promptly. Only its PNG decoder is reachable from an upload; keep
`formats=("PNG",)` in `apps/domain/services/icon_images.py`.

## MEAT assessment lifecycle (Active / Inactive)

| Endpoint | Access |
|---|---|
| `GET /api/v1/meat-assessments/?lifecycle=active\|inactive&status=<workflow>` | Admin (all), Staff (own). No `lifecycle`: every record, including inactive history. Unknown values: 400. |
| `POST /api/v1/meat-assessments/<id>/deactivate/` (`reason`) | Admin (Staff 403) |
| `POST /api/v1/meat-assessments/<id>/reactivate/` (`reason`) | Admin (Staff 403) |

An Admin can deactivate an assessment that was submitted or reviewed by mistake, duplicated, or created for testing, in any workflow
status (draft / submitted / returned / reviewed), and reactivate it later. Both actions need a non-blank reason (at most 4000
characters); the workflow status never changes and nothing is deleted. Inactive assessments stay readable in the operational list and
detail (read-only) and refuse edit, response save, submit, review and return with **409 `meat_assessment_inactive`**; a repeated action
is **409 `meat_assessment_lifecycle_stale`**. Reactivation does not re-review or re-check the MPA.

Inactive assessments are never part of recognized results: public MEAT (`latest_reviewed_meat_assessments`, which then falls back to
the next active reviewed assessment, or to no result), the Researcher API (`eligible_effectiveness_assessments`), and the frontend's
Analytics & Reports, exports and Dashboard (which request `status=reviewed&lifecycle=active`). The "latest" order is assessment date,
then `reviewed_at` (missing last), then id; `updated_at` is no longer used because every UPDATE refreshes it. No server cache holds
MEAT data, so nothing is invalidated. The latest action (who, when, why) is on the row; every action is in `audit_logs`
(`meat_assessment_deactivated` / `meat_assessment_reactivated`) and notifies the submitting Staff member. Schema, guards and the
required deployment order: `database/migrations/020_meat_assessment_lifecycle_PROCEDURE.md`; service rules: `apps/domain/README.md`.

## Admin password reset and Emergency Admin recovery

Admin-to-Admin password resets through
`POST /api/v1/auth/users/{user_id}/reset-password/` require Protected Authority
(an active holder's `authority_password` and a fresh `authority_code`; see
`apps/identity/README.md`). They no longer use the Admin Recovery Key. Active target sessions
do not block a normal reset; all target refresh sessions are revoked and the
target is forced to change the temporary password. Access tokens are bound to
their login (refresh-token family), so ending that login also invalidates the target's
already-issued access tokens on the next request. The target must sign in again
with the temporary password, complete MFA, and change the password. Use
Emergency Recovery when active compromise also requires account suspension.

The separate
`POST /api/v1/auth/users/{user_id}/emergency-recover/` endpoint requires
`EMERGENCY_RECOVERY_KEY_HASH` to contain a Django password hash produced with
the currently configured password hasher. Generate and retain a key with at
least 32 random bytes offline; never put the raw key in an environment file,
database, source control, or frontend. In a trusted local environment, use
`getpass` and Django's `make_password` to produce the encoded hash, then set
only that hash in protected configuration. The application does not generate
or disclose the recovery key. Rotate it by replacing the hash and restarting
every application worker.

Emergency recovery requires an active **Protected Authority holder** (their
current password in `current_password` plus a fresh authenticator code in
`authority_code`) AND the configured recovery key. It never targets an active
or pending Protected Authority holder, and an unset or malformed recovery-key
hash still makes it unavailable (checked before a code is spent). It suspends the target, revokes all refresh sessions, and returns a generated
temporary password once to the acting Admin. The target remains suspended
until an Admin independently verifies the owner and deliberately reactivates
the account. Reactivation is blocked until the configured access-token lifetime
has elapsed, so previously issued access JWTs cannot become usable again.
The deadline is persisted with the recovery audit event and enforced whenever
an account is activated, including if its status changes to inactive first or
the configured access-token lifetime changes afterward.
Deliver the temporary password only through a trusted channel.

Emergency Recovery and Admin-target password resets each have a dedicated
`3/min` DRF throttle by default. DRF throttling uses Django's configured
default cache.

## Permanent Admin account deletion

`DELETE /api/v1/auth/users/{user_id}/` requires an active Admin who is not
restricted by a required password change. The acting Admin must submit their
own current password. The endpoint never accepts or checks the target
account's password; the confirmation dialog displays the target email, role,
and status.

Permanent deletion is a **soft removal** (migration 018, `users.deleted_at`). The account keeps its row, `user_id`,
email and role, and every historical reference to it (MPAs, ordinances, boundaries, assessments, incidents, approvals,
audit logs, notifications, authority history) is untouched, so attribution is never lost and nothing cascades. The removal
is transactional and still blocked for self-removal, the last usable Admin, and an active or pending Protected Authority
holder. A removed account is set `inactive`, its password hash is cleared, its refresh sessions are revoked and its pending
login/verification challenges are invalidated; it can no longer log in, refresh or use an existing access token. It is hidden
from User Management (list and detail return 404), cannot be edited, reactivated, promoted, reset or removed again (404), and
is excluded from active-user queries such as notification fan-out. SQL enforces the same rules: a removed account can never be
`active` and `deleted_at`, status, role, email and password cannot change afterwards. Its email address stays reserved
(`users.email` remains UNIQUE); creating or editing another account with it is refused. The removal is recorded in the acting
Admin's audit history (`user_permanently_deleted`, `soft_removed: true`).

Permanent deletion has a dedicated `3/min` throttle by default. Override the
rate with `ADMIN_USER_DELETE_THROTTLE_RATE`.

Ordinary anonymous API traffic is limited to `240/min` per client address,
authenticated API traffic to `480/min` per user, and `GET /api/v1/public/mpas/`
to an additional `45/min` GIS-specific limit. These deliberately broad global
rates allow normal map and dashboard navigation while constraining repeated
requests; the expensive full-map projection has a stricter separate scope.
Override them with `API_ANON_RATE`, `API_USER_RATE`, and
`API_PUBLIC_GIS_RATE`. Login, refresh, Admin password reset, and Emergency
Recovery retain their dedicated scopes instead of inheriting global limits.
The health endpoint is unthrottled for platform liveness checks.

Local development uses Django's `LocMemCache` when `CACHE_URL` is unset, so no
local Redis service is required. With `DJANGO_DEBUG=false`, `CACHE_URL` is
required and settings fail at startup rather than silently using process-local
throttle state. Configure a provider-managed Redis-compatible URL through the
production environment (for example, Render service environment variable
`CACHE_URL`); do not commit credentials. `redis://` and TLS-protected
`rediss://` URLs are supported by Django's Redis cache backend, which uses
redis-py's connection pooling. Cache keys use the `ppc_mpa` prefix and version
1; DRF supplies each throttle window as the cache entry timeout.

If the shared cache is unavailable while an API throttle is checked, the
request fails closed with a generic `503 Service Unavailable`; cache connection
details are not returned. The health endpoint remains unthrottled. The default
cache outage does not silently disable request throttling.

Anonymous public MPA projections and the allowlisted public System Settings
payload are cached in separate versioned entries, with defaults of 600 and 60
seconds respectively. Override these bounded lifetimes with
`PUBLIC_MPA_CACHE_SECONDS` and `PUBLIC_SYSTEM_SETTINGS_CACHE_SECONDS`.
Authoritative MPA, component, boundary-approval, and System Settings writes
invalidate their corresponding public entries after commit. Public ordinance
information is a third entry (the MPA lifetime, cut at local midnight); it is
invalidated by ordinance writes and whenever the MPA entry is. Concurrent cold
MPA requests use a short cache lock; requests that cannot observe a completed
rebuild within two seconds receive a generic 503. Public response caching is
server-side only; no browser/CDN cache headers are added.

## Request, geometry, and result limits

API JSON request bodies are limited to 2 MiB by default (`API_MAX_REQUEST_BYTES`).
The limit is checked from `Content-Length` before view processing when supplied,
and again by the bounded JSON parser when the length is missing or understated.
JSON nesting is capped at 100 levels. Request bodies are decoded as UTF-8 only:
a missing charset or any UTF-8 spelling is accepted, every other declared charset
is refused with 400. The API accepts JSON only; there are no
multipart or file-upload endpoints. Django's upload-memory, field-count, and
file-count safeguards are also configured, but the memory threshold is not a
total-file upload limit.

Boundary Polygon and MultiPolygon payloads are validated before GeoDjango
construction or PostGIS operations. `MAX_GEOMETRY_VERTICES` defaults to 50,000
positions total across every polygon, outer ring, hole, and closed-ring endpoint.
Coordinates must be finite longitude/latitude pairs in range and every ring
must be closed. GeometryCollections remain unsupported. Incident point
coordinates are separately checked for finite values and valid geographic
ranges. Approval proposals currently reject non-empty arbitrary payloads, so
they cannot bypass the boundary draft validator.

Operational page-number lists use a default page size of 25 and cap requested
page sizes at 100. Invalid page sizes return 400; page number errors follow
DRF's controlled invalid-page response. Search filters are limited to 200
characters by default (`API_MAX_SEARCH_QUERY_LENGTH`). Notifications retain
their unread total independently of the selected page. Public incident
summaries preserve their existing envelope and exact aggregate counts while
including at most 100 recent approved incidents per MPA by default
(`MAX_PUBLIC_INCIDENTS_PER_MPA`). Public MEAT remains one latest active reviewed
assessment per MPA (inactive assessments are excluded, migration 020), and the cached Public MPA map payload remains unpaginated
to preserve its GeoJSON map contract.

Client identity currently ignores `X-Forwarded-For` (`NUM_PROXIES=0`) rather
than trusting a client-supplied header. At deployment, configure proxy identity
only after verifying the trusted proxy chain and how it sets forwarded headers.

### Dependency security

**2026-11-30: `djangorestframework` 3.16.1 to 3.18.3** (GitHub-reviewed advisories; all corrected in 3.18.3, none open on that date).

| Advisory | Severity | Affected | Corrected in | Applies to this API |
|---|---|---|---|---|
| CVE-2026-114136 | High | 3.6.4 to 3.18.1 | 3.18.2 | Yes, availability only, no login needed |
| CVE-2026-114138 | High | before 3.18.2 | 3.18.2 | Yes, availability only, no login needed |
| CVE-2026-114137 | High | 3.12.0 to 3.18.1 | 3.18.2 | No (`authtoken` is not installed) |
| CVE-2026-73228 | Medium | before 3.17.2 | 3.17.2 | Not as described (`BoundedJSONParser` and the request-size middleware) |
| CVE-2026-73229 | Medium | up to 3.17.1 | 3.17.2 | No (`AdminRenderer` is not used) |

3.18.2 is skipped: 3.18.3 repairs a content-negotiation helper that 3.18.2 broke. No exploitation is known or claimed.

- **UTF-8 request bodies.** A separate correction in `BoundedJSONParser`, kept because the DRF correction alone does not limit the accepted
  text charsets. A client that declared another charset, such as Latin-1 or US-ASCII, must send UTF-8. The frontend declares none.
  Covered by `Utf8OnlyTests`.
- **Compatibility setting.** `LIST_SERIALIZER_ERRORS_AS_DICT = False` keeps nested list errors as a list with one entry per item. It is
  **deprecated and removed in DRF 3.20**. Before that upgrade, let the API and the frontend (`proposalSafeguards.ts`) use the dictionary
  format, then delete the setting. Do not go past 3.19 without this change.
- **Visible differences.** A `Content-Type` over 256 characters is refused with 415. `Accept` is read up to 8 KB and 64 entries, and an entry
  over 256 characters is ignored. A non-finite incident coordinate is still refused with 400, but the message is now on `latitude` and
  `longitude` instead of `location`; a browser cannot send such a value.
- **Verification (local, isolated databases).** `apps.core.test_drf_security` fails on 3.16.1 and passes on 3.18.3. Full backend
  suite: 1,194 tests with the same 1 failure and 2 errors as before. 2,337 of 2,340 recorded responses (every route, three roles) are identical
  on both versions; the other three are the coordinate message above. Login, code, restricted-session, public map and approval
  browser flows passed with the deployed frontend.
- **Production (2026-11-30, commit `38aa55a`; Render also redeployed the unchanged frontend automatically, before Auto-Deploy was turned off).** Render deploy log: Docker image built, `djangorestframework` 3.18.3, Django 5.2.18
  and Gunicorn 23.0.0 installed, GDAL 3.6.2 and GEOS 3.11.1 loaded, repeated 200 from `/api/v1/health/`. Confirmed by the owner in production: Admin
  login with its emailed code, session after a reload, public map with MPA and ordinance information, dashboard and records, Researcher API
  retrieval, logout.
- **Not verified in production:** everything else in the local verification above (for example Staff proposals, restricted sessions, GeoJSON
  negotiation, throttling and the refusals themselves).
- **Release (API only; no migration, no frontend change).** Turn off Auto-Deploy, deploy the reviewed commit, then check `/api/v1/health/`, a
  login with its emailed code, the public map and one research request. **Rollback:** redeploy the previous image; no data is involved, but the
  advisories apply again.
- **Maintenance.** Check the advisories of every pinned package before each release.

Start the API from `backend\`:

```powershell
python manage.py check
python manage.py runserver 127.0.0.1:8000
```

Ordinary development binds the loopback interface only, so Django's DEBUG pages
are not reachable from other devices. Use the LAN procedure below only
intentionally. `DJANGO_DEBUG` defaults to false; the debug pages exist only when
`DJANGO_DEBUG=true` is set explicitly (local `backend/.env`).

`GET /api/v1/health/` is a liveness endpoint and returns only a stable service
status. It intentionally does not probe or expose database details.

### Local LAN presentation

LAN presentation is development-only. Use a trusted Wi-Fi/hotspot marked
**Private** in Windows; do not expose the development servers on a Public or
untrusted network. PostgreSQL remains a local Django dependency and must not be
made reachable to presentation devices.

Set `DEV_LAN_HOST` to the laptop's private IPv4 address. In development this
adds only that exact IP to `ALLOWED_HOSTS` and its HTTP Vite origin on port 5173
to `CORS_ALLOWED_ORIGINS`; public addresses and hostnames are rejected.
Production settings ignore this development-only setting and retain their
explicit host and HTTPS-origin requirements. The API uses bearer tokens rather
than cookies, and CORS credentials are disabled, so LAN API requests do not
require an additional `CSRF_TRUSTED_ORIGINS` entry.

From the repository root, start the backend in one PowerShell terminal:

```powershell
Set-Location backend
$env:DEV_LAN_HOST = "<LAPTOP_LAN_IP>"
.\.venv\Scripts\python.exe manage.py runserver "${env:DEV_LAN_HOST}:8000"
```

This binds only the laptop's LAN address (not every interface, and not
loopback-only). Stop the server when the presentation ends; DEBUG pages are
visible to anything on that network while it runs.

In another terminal, start Vite with an API URL that points to the laptop, not
the phone's `localhost`:

```powershell
$env:VITE_API_BASE_URL = "http://<LAPTOP_LAN_IP>:8000/api/v1"
npm run dev:lan
```

Normal `npm run dev` continues to use the loopback API default. Vite's
`dev:lan` script binds only the frontend development server to all interfaces;
it does not alter production hosting. If Windows Firewall prompts, allow the
development servers on the **Private** profile only; never open port 5432.

## Availability monitoring

The API emits lightweight Django log events for rate-limit denials, cache
outages, unexpected server errors, and slow requests. Slow requests are logged
when they exceed `SLOW_REQUEST_THRESHOLD_MS` (default `2000` ms) and only include
`method`, `path`, `status`, and `duration_ms`; no request body, query string, or
credentials are included. Cache and throttle outages log structured events such as
`event=api_throttled`, `event=cache_unavailable`, and `event=slow_request`.

### Runbook

- `429 spike` → inspect throttle/path/client-IP behavior.
- `503 spike` → inspect shared cache connectivity.
- `DB timeout/connection errors` → inspect PostgreSQL capacity/query behavior.
- `5xx spike` → inspect application error logs.
- `slow-request warnings` → inspect endpoint/query workload.
- `health failure` → inspect process/startup/runtime.

Render deployment monitoring should check health, restarts, 5xx, latency, 429,
503, CPU/memory, PostgreSQL connections, DB timeouts, shared cache
connectivity, and Gunicorn worker timeouts. These checks remain future
verification steps and are not claimed as live-verified without a real Render
service.

To explicitly run read-only database checks against a configured development
database:

```powershell
python manage.py check_database
$env:RUN_DATABASE_TESTS = "true"
python manage.py test apps.core
```

These checks query `PostGIS_Version()`, verify `public.mpas`, and count its
rows. They do not write domain records. Do not point them at an unknown or
production database.

## Schema and migration ownership

`database/ppc_mpa_schema.sql` and its ordered SQL migrations remain authoritative
for all existing domain tables. `apps.domain` maps those tables to Django ORM
models with `managed = False`; explicit model table names, primary keys, column
names, relationships, and field types describe the existing schema without
making Django responsible for creating or altering it. PostgreSQL native enum
types are represented by Django text choices; no enum migrations are generated.
The existing `users` and `roles` tables remain the only application identity
schema. This project intentionally omits Django auth, admin, and session apps.
Do not run `migrate` against the domain database as part of this phase.

The configured Django test runner creates the isolated test database, runs
Django-managed migrations, then bootstraps the SQL-owned schema using
`database/ppc_mpa_schema.sql` followed by SQL migrations `001` through `008`.
It then runs the focused migration 008 validation and the schema validation
SQL. It refuses bootstrap unless the active database matches Django's
configured `test_` database name and has no SQL-owned domain tables. Readiness
SQL is not part of this creation sequence. Domain role rows come from the base
schema seed; Django remains responsible for identity, refresh-session, and MFA
tables.

`mpa_component_boundary_versions.geometry` is the authoritative source
for component geometry. `mpa_spatial_components.boundary` and `mpa_geometries`
are retained legacy compatibility/history mappings, not new geometry write
targets. SQL remains the storage authority, these models are ORM mappings, and
domain services validate business rules. Only the approval transitions in
Phase 10C-6 currently persist workflow-driven domain changes.

## Phase 10C-5 domain services

`apps.domain.services` provides reusable, non-persisting validation and
calculation helpers for geometry, component/boundary lifecycle, public-boundary
selection, scope, and legal relationships. PostGIS calculates hectare area
from geography and unions current active top-level component boundaries for
MPA extent; incomplete geometry inputs do not produce a partial total.
Calculated area remains separate from declared area. The public-boundary
resolver also preserves the frontend's legacy compatibility behavior when no
boundary-version rows exist, and labels that result as `legacy`. It does not
make legacy geometry authoritative for future writes. See
`apps/domain/README.md` for tolerances, eligibility rules, and validation
details. These validation/calculation services do not persist changes; the
separate Phase 10C-6 approval service uses them before committing supported
approval transitions.

## Phase 10C-6 approval workflows

The authenticated approval API is mounted at `/api/v1/approvals/`:

| Route | Purpose | Access |
| --- | --- | --- |
| `GET /api/v1/approvals/` | Paginated queue; Admin sees all, Staff sees own requests | Admin, Staff |
| `POST /api/v1/approvals/` | Submit a typed request | Admin, Staff |
| `GET /api/v1/approvals/{id}/` | Read request details (boundary geometry is included here) | Admin, owner Staff |
| `POST /api/v1/approvals/{id}/approve/` | Approve a pending request | Admin |
| `POST /api/v1/approvals/{id}/reject/` | Reject a pending request with a reason | Admin |

Supported submissions are `mpa_boundary/update`, `mpa/archive`,
`mpa/reactivate`, `mpa_component/retire`, and `mpa_component/reactivate`.
Boundary geometry is submitted and validated through the existing pending
boundary-version record; approval payloads do not perform arbitrary field
updates. MPA/component creation or general updates, ordinance actions, rule
changes, and deletes are explicitly unsupported and fail rather than being
marked approved without applying a domain change.

Direct Admin lifecycle operations (Phase 2E-H) use the same shared commands
(`apps/domain/services/lifecycle_commands.py`) without an approval request;
Staff keep using `POST /api/v1/approvals/`:

| Route | Purpose | Access |
| --- | --- | --- |
| `POST /api/v1/mpas/{id}/archive/` | Archive an MPA now; body `{reason}` (required) | Admin |
| `POST /api/v1/mpas/{id}/reactivate/` | Reactivate an MPA; body `{reason}` optional | Admin |
| `POST /api/v1/components/{id}/retire/` | Retire a component; body `{reason}` (required), optional `public_visibility_acknowledgement: {mpa_id}` | Admin |
| `POST /api/v1/components/{id}/reactivate/` | Reactivate a component; optional `reason` and `public_visibility_acknowledgement` | Admin |

Responses: 400 rule violation or invalid body, 401 unauthenticated, 403 not an
Admin (Staff and Researcher tokens are refused), 404 missing target, 409 stale
state or an unacknowledged public-visibility impact. The audit entry records
`route: direct_admin` and `independent_review: false`; no approval record or
notification is created. See `apps/domain/README.md`.

Decisions run in a database transaction. The service reloads the active Admin,
locks the pending request and typed targets, revalidates current state, and
prevents self-review. Successful changes, typed result references, snapshots,
request status, audit event, and requester notification commit together; a
failure rolls them all back. Rejections preserve the request and proposed
boundary version, leave the current boundary unchanged, and require a reason.
Finalized requests cannot be decided again, and the SQL schema prevents their
hard deletion. Admins see a pending-first queue; Staff can only read their own
requests.

This backend workflow is not yet connected to React. Existing frontend
request tracking continues to use its current persistence and does not
automatically create or read these SQL approval requests.

No SQLite fallback is configured. Django is API-only; React assets/templates
are not served here. Source-document upload and storage will later need an
external-storage implementation consistent with the schema's `storage_key`.

## API and security direction

All current API routes are under `/api/v1/`. `/api/v1/research/` is reserved for
the read-only Research Data Access API. **Phase R1 (credential foundation) and
Phase R2 (Admin credential management at `/api/v1/admin/research-api-clients/`
plus the Research API Access page) and Phase R3 (read-only MPA metadata and
strict Current+Verified spatial boundary/GeoJSON endpoints under
`/api/v1/research/`) are implemented, along with the request-and-claim workflow
(Phase R4A services; Phase R4B public `/api/v1/public/research-access/…` endpoints,
Admin `/api/v1/admin/research-access-requests/…` review API, emails, and the
Research Data Requests page), and Phase R5A read-only ordinance (legal) endpoints under
`/api/v1/research/ordinances/`, and Phase R6A read-only reviewed MEAT effectiveness endpoints under
`/api/v1/research/effectiveness-assessments/`. Phase R7A adds the Admin ecosystem verification/release rule (migration 013) and Phase R7B serves only verified ecosystem records under `/api/v1/research/ecosystems/`. Phase R7C adds Ecosystems to the Researcher Portal, so every served Research scope is downloadable there. Phase R8A adds anonymous aggregated incident statistics under `/api/v1/research/incident-statistics/` (scope `incident-stats:read`, migration 014; raw incidents are not available). Phase R8B adds Incident Statistics to the Researcher Portal, so every served Research scope is downloadable there. Phase R10 removes ordinance `sections` from the Research contract (backend section data is kept), adds `component_name` to ordinance rules/declared areas and a geometry-free `boundary` summary to MPA Records, and reshapes the Excel exports around readable labels. The Researcher Portal also builds Excel (.xlsx) exports and an all-datasets ZIP in the browser from the Research API responses (frontend only; the API remains JSON/GeoJSON).** See `apps/research/README.md` for the credential format, Bearer
usage, 401/403 behaviour, scopes, expiration, revocation, management API, the
request/claim API and claim-link security design, and security rules. Production must set a dedicated, stable
`RESEARCH_API_TOKEN_HMAC_KEY` before issuing real credentials, and `FRONTEND_BASE_URL`
(the React app's HTTPS origin, used in email links). Researchers are
external API clients, not dashboard users: there is no `researcher` role, and
they never receive PostgreSQL credentials. Later phases add further scoped,
read-only datasets (ordinances, reviewed effectiveness), which must likewise
exclude drafts and private workflow data.

CORS is restricted to configured origins (the local Vite origin defaults apply
only in debug mode). CORS credentials are disabled. CSRF middleware remains
enabled; cookie/session authentication and the cross-origin CSRF strategy are
deferred. Authentication uses the existing SQL `users` and `roles` records
through a custom DRF bearer-token authenticator. See
`apps/identity/README.md` for token, password, role, throttling, and deployment
requirements.

## Phase 10C-4 operational read API

The authenticated operational read API is mounted under `/api/v1/`. Every
domain read requires an active Admin or Staff bearer token. Responses are
purpose-specific projections over unmanaged SQL models; no domain write
methods are exposed. List endpoints use page-number pagination and return
`count`, `next`, `previous`, and `results`; `page_size` defaults to 25 and is
capped at 100.

| Route | Purpose | Filters |
| --- | --- | --- |
| `GET /api/v1/mpas/` | MPA summary list; geometry is omitted | `status`, `lifecycle_status` (`active`/`archived`), `barangay`, `mpa_type`, `search`, `ordering` (`name`/`-name`) |
| `POST /api/v1/mpas/{id}/components/` | Admin creates a spatial component's metadata/hierarchy under an active MPA; no geometry | — |
| `GET /api/v1/mpas/{id}/` | MPA metadata and total component count | — |
| `GET /api/v1/mpas/{id}/components/` | Flat component summaries, including retired components by default | `lifecycle_status` (`active`/`retired`) |
| `PATCH /api/v1/components/{id}/` | Admin updates active component metadata/hierarchy; component and MPA IDs/lifecycle are immutable | — |
| `GET /api/v1/components/{id}/` | Component identity and lifecycle | — |
| `GET /api/v1/components/{id}/boundaries/` | Boundary-version history metadata, without geometry | — |
| `GET /api/v1/components/{id}/current-boundary/` | The exact `status=current` operational version | — |
| `GET /api/v1/boundaries/{id}/` | One boundary version, including geometry | — |
| `GET /api/v1/ordinances/` | Ordinance summaries | `legal_status`, `lifecycle_status`, `search`, `mpa_id` |
| `GET /api/v1/ordinances/{id}/` | Ordinance metadata, linked MPAs, relationship counts, and per-MPA legal resolution | `as_of` (`YYYY-MM-DD`; defaults to current local date) |
| `GET /api/v1/ordinances/{id}/relationships/` | Incoming and outgoing relationships with explicit direction | — |
| `GET /api/v1/ordinances/{id}/rules/` | This ordinance's rules and their exact scope | `spatial_component_id` returns MPA-wide plus exact-component rules |

**Calculated GIS area (additive fields).** All calculated areas are PostGIS `ST_Area(geometry::geography) / 10000` in hectares, at full
precision, on exactly the geometry they describe, and `null` when the geometry is missing, empty or invalid. MPA list, detail and
lifecycle responses carry `calculated_extent {area_ha, complete, boundary_version_ids}`: the union of the current boundaries of the
active top-level components (overlaps counted once), computed once per page. Boundary detail responses (`current-boundary/`,
`boundaries/{id}/`) and approval `target_boundary` carry `calculated_area_ha`. Each public component (`GET /api/v1/public/mpas/`,
cache key `public:mpas:v3`) carries `calculated_area_ha` measured on the geometry it publishes, and its `declared_area_ha` (that
published version's recorded value; `null` for legacy geometry). The public MPA carries the MPA record's own `declared_area_ha`
(never a sum of components). Declared values keep their recorded precision (decimal strings) and never replace a calculated area.

Structured enum and UUID filters return HTTP 400 when invalid. Missing
resources, including a component with no `status=current` boundary version,
return HTTP 404. Operational-current is a database lifecycle state, not public
publication: this API does not fall back to a historical boundary, require
verification, or expose a public boundary projection. Geometry is GeoJSON
longitude/latitude in SRID 4326, sourced only from
`mpa_component_boundary_versions.geometry`; unexpected SRID is an integrity
error. Boundary-history list rows omit geometry. Declared area remains separate
from geometry-derived area; this phase does not implement MPA union-area
calculation.

Ordinance legal resolution is read-only and date-aware. Relationship effect
dates take precedence over source Ordinance effectivity and enactment dates;
future effects are returned as scheduled context without changing current
resolution. Retired Ordinances remain in legal history, while command services
continue to require active lifecycle state for writes. Effect-bearing
relationship cycles and duplicate relationship triples are rejected; legacy
terminal conflicts and indeterminately ordered amendments resolve as
ambiguous.

Component create/update accepts name, component type, same-MPA parent,
non-negative display order, zone/site labels, and boundary description. Only
Admins can write; archived MPAs and retired components are read-only for these
commands. Parent assignment rejects missing, inactive, cross-MPA, self, and
cycle-forming parents. A component may exist without a current boundary; these
commands never write geometry or boundary-version rows. Lifecycle transitions
are separate operations: direct for Admins, approval-routed for Staff (see the
approval section above).

Ordinance `legal_status` and administrative `lifecycle_status` remain separate.
Per-MPA legal resolution treats an amendment as context for its base ordinance,
follows replacement chains to the latest successor, reports repeal without a
successor, and marks unrelated active chains ambiguous rather than selecting
one. Rules are never merged across ordinances: a NULL component scope is
`entire_mpa`, while a non-NULL scope applies only to that exact component.

The operational API uses bounded selectors and explicit serializers. MPA
component lists and boundary-history lists defer large legacy/geometry columns;
related component, ordinance, relationship, and rule summaries use eager
loading. MPA search uses name/barangay and ordinance search uses number/title/
issuing body; no arbitrary ordering or database query expressions are accepted.
`/api/v1/public/` serves the anonymous, publication-filtered endpoints (public
MPAs, reviewed MEAT effectiveness, generalized approved incidents, and per-MPA
ordinance information at `public/mpas/{id}/ordinance/`).
`/api/v1/research/` has authentication, scope, rate-limit, and access-log
infrastructure (Phase R1) and serves read-only MPA metadata and strict
Current+Verified boundary/GeoJSON data (Phase R3).

Ordinance rules keep the longer `description` separate from the optional
`rule_label`. Penalty rules may store a nonnegative `numeric(14,2)` amount and
an optional three-character uppercase currency code; a currency requires an
amount, and neither penalty field is valid on non-penalty rules. Existing rows
are not backfilled, and the currency code is format-checked rather than checked
against an ISO-4217 registry.

### Ordinance correction workflow

`PATCH /api/v1/ordinances/{id}/corrections/` is the Admin-only path for
correcting the stored representation of the same Ordinance. Each request
requires a reason and either a verified source document belonging to that
Ordinance or a source reference. Metadata, selected rule and section fields,
and MPA associations are updated atomically with an audit snapshot of the
before and after values. Retired and deleted Ordinances cannot be corrected.

Generic Ordinance PATCH and legacy rule, section, MPA-association, and legal
relationship write routes return `410 Gone`; use the correction endpoint for
same-instrument corrections. This endpoint does not create legal layers or
change legal status, and it does not replace future Amend/Replace/Repeal
operations.

`POST /api/v1/ordinances/` creates an independent active-baseline Ordinance
with optional MPA associations, sections, and structured rules in one
transaction. Aggregate Create does not accept a legal-status override.
`POST /api/v1/ordinances/{target_id}/amendments/`,
`/replacements/`, and `/repeals/` each create a new instrument and its
children, then add a source-to-target legal relationship atomically. Target
records and their children are not rewritten; the stored legal status remains
unchanged, and future effects are resolved by the existing `as_of` reader.

At most one supplied MPA association may be marked primary; zero is valid.
Rules must have a label in aggregate submissions, and component scopes must
match an MPA explicitly associated with the new instrument. A section may
include a request-local `client_key`, which a rule can reference as
`section_key`; these keys are not persisted. Source citations can be supplied
through Ordinance metadata or section references. File upload/source-document
ingestion is not part of this API. Each aggregate operation records one
intent-specific audit event with stable child IDs and relationship context,
rather than emitting separate child-create audits.

## Production runtime (Render)

The backend is a synchronous Django REST API using GeoDjango/PostGIS and WSGI.
Run it on a Render Linux Web Service with Gunicorn; do not use Django's
development server or an ASGI server for production. The React frontend remains
a separate static deployment and Django does not serve frontend assets,
uploads, or the Django Admin.

### Docker image on Render

GeoDjango needs the GDAL and GEOS system libraries, and Render's native Python
runtime cannot install system packages, so the backend is deployed as a
**Docker** web service. `backend/Dockerfile` and `backend/.dockerignore` are the
only supporting files; no Blueprint or other framework is involved.

- **Image:** `python:3.13-slim-bookworm` (the Python version this README and
  `requirements.txt` target) plus the Debian runtime packages `libgdal32`,
  `libgeos-c1v5` and `libproj25`. No compiler is installed because every Python
  dependency has a prebuilt wheel and `psycopg[binary]` bundles `libpq`.
- **Build check:** the build fails if Python cannot load GDAL and GEOS, so a
  successful build proves the libraries are present. The check uses no project
  settings, secrets or database.
- **Runtime user and start command:** a non-root user (uid 10001); the default
  command is `gunicorn config.wsgi:application --config config/gunicorn_conf.py`,
  which binds `0.0.0.0:$PORT` (Render supplies `PORT`). Leave Render's Docker
  Command empty.
- **Nothing secret is baked in.** `.dockerignore` excludes `.env*` (except
  `.env.example`), virtual environments, bytecode, logs, SQL files, dumps and
  backups. All configuration comes from Render's environment at runtime. The
  production image runs with `DJANGO_DEBUG` unset, so it will not start without
  the production variables listed below.
- **Render service settings:** Language `Docker`; Root Directory **empty**
  (repository root); Dockerfile Path `./backend/Dockerfile`; Docker Build Context
  Directory `./backend`; Docker Command empty; Health Check Path
  `/api/v1/health/`; the environment variables listed below. Render's pages
  disagree on whether these paths are relative to the repository root or to the
  Root Directory; an empty Root Directory makes both readings identical. Create
  the service in the same region as the database and Key Value service. The
  full staging procedure is in `deploy/RENDER_STAGING_RUNBOOK.md`.
- **Shell and one-off commands** (for example `create_first_admin` and
  `bootstrap_protected_authority`) need a paid Render instance; the image
  contains `manage.py` for that purpose. To meet Render's Docker Shell
  requirements the non-root user `app` has a real home (`/home/app`), a login
  shell (`/bin/bash`) and an empty `~/.ssh` (mode 0700); the image runs no SSH
  server and exposes no port. Whether the Render Shell provides a real terminal
  for the interactive commands is verified only after deployment (see
  `deploy/RENDER_STAGING_CHECKLIST.md`, A1b and A8).
- **Local check (optional, needs Docker):**
  `docker build -t ppc-mpa-api backend`, then run it with the production
  variables supplied through `--env-file` or `-e` from a file kept outside the
  repository, and request `/api/v1/health/`.
- **Verified on Render:** the image builds and runs (latest confirmed: `56f2b31` with Pillow 13.0.0, 2026-12-01). It has not been built in this repository's
  environment (no Docker was available).

### Start command and health check

Set the Render Web Service start command to:

```text
gunicorn config.wsgi:application --config config/gunicorn_conf.py
```

The checked-in configuration binds to `0.0.0.0:$PORT` (Render supplies `PORT`,
normally `10000`) and uses two synchronous workers by default. `WEB_CONCURRENCY`
sets the worker count. **In production Render sets `WEB_CONCURRENCY=1`, so one worker
runs** (deploy log, 2026-11-30): one slow request delays every other one. `GUNICORN_TIMEOUT`, `GUNICORN_GRACEFUL_TIMEOUT`, and
`GUNICORN_KEEPALIVE` tune the corresponding Gunicorn timeouts. Request logging
goes to stdout/stderr and deliberately records the path without query strings.
Tune the worker count against the Render instance size and database/cache
connection budgets; do not copy a generic CPU-based worker formula without
measuring this synchronous API.

Configure Render's health check path as:

```text
/api/v1/health/
```

It is a deliberately cheap liveness check that does not probe PostgreSQL or
Redis. Render's edge terminates TLS and forwards requests to the service over
HTTP. Production settings recognize `X-Forwarded-Proto: https`, enforce HTTPS
redirects for other requests, use secure cookies, and start with HSTS at 3,600
seconds (subdomains and preload are disabled). The health path is exempt from
the application redirect so the platform check can reach it. Increase HSTS
only after verifying the deployed HTTPS and custom-domain configuration.

`NUM_PROXIES` remains zero: the application does not trust
`X-Forwarded-For` for DRF client identity or throttling. Render's public proxy
header chain and actual client-IP behavior were not verified against a live
deployment. This avoids trusting caller-supplied forwarding data, but anonymous
throttles may group clients at the proxy address. Verify the deployed request
environment before considering a proxy-count change; do not set it based on
assumption.

### Required environment configuration

Set `DJANGO_DEBUG=false` and provide these Render environment variables:

- `DJANGO_SECRET_KEY`: a high-entropy secret, unique to this deployment.
- `DJANGO_ALLOWED_HOSTS`: comma-separated exact hostnames, or Render's
  `RENDER_EXTERNAL_HOSTNAME` may supply the Render hostname. Add custom API
  domains explicitly. Wildcards, schemes, paths, and ports are rejected.
- `CORS_ALLOWED_ORIGINS`: comma-separated exact HTTPS frontend origins. Do not
  use `*`. `CSRF_TRUSTED_ORIGINS` is needed only if a browser-based unsafe
  request flow is introduced; current API authentication uses bearer tokens
  and CORS credentials are disabled.
- `CACHE_URL`: a shared Redis-compatible `redis://` or `rediss://` endpoint.
  Use the private/internal URL for a same-region Render Key Value service and
  keep TLS certificate verification enabled when using `rediss://`.
- `EMERGENCY_RECOVERY_KEY_HASH`: the Django password-hasher encoded recovery
  key hash. Production startup fails closed if this is missing, even when the
  emergency recovery route is not otherwise used.
- Database credentials, using either `DATABASE_URL` (PostgreSQL URL; optional
  `sslmode` is supported) or all of `DB_NAME`, `DB_USER`, `DB_PASSWORD`, and
  `DB_HOST`. Use Render's internal database URL when services share a region.

The checked-in runtime also accepts `DB_PORT` (default `5432`),
`DB_CONN_MAX_AGE` (default `60` seconds), `DB_CONNECT_TIMEOUT_SECONDS`
(default `5`), and `DB_STATEMENT_TIMEOUT_MS` (default `30000` in production).
The statement timeout must be greater than zero in production. Django enables
connection health checks. With one database alias and synchronous workers,
budget approximately one persistent database connection per active Gunicorn
worker per service instance, plus management/operational clients; multiply by
the number of instances and leave room under the database connection limit.
`CONN_MAX_AGE` does not itself impose a global connection cap.

The Redis cache pool is capped at five connections per Gunicorn worker and has
three-second connect/read socket timeouts. Budget that pool across all worker
processes and service instances, plus other clients. Shared cache is required
for production throttles and cache-backed features; local-memory cache is
development-only. Cache outages intentionally fail closed for protected
operations and return controlled service errors for cached public endpoints.

Other useful runtime settings include `WEB_CONCURRENCY`, `GUNICORN_TIMEOUT`,
`GUNICORN_GRACEFUL_TIMEOUT`, `GUNICORN_KEEPALIVE`,
`DJANGO_SECURE_HSTS_SECONDS`, `ACCESS_TOKEN_MINUTES`, `REFRESH_TOKEN_DAYS`,
the `API_*_RATE` / `*_THROTTLE_RATE` settings, request/geometry limits, and
public cache TTLs. Review the defaults in `config/settings.py` and
`.env.example`; never copy a local placeholder into Render as a
credential.

### Schema and release process

The domain schema is SQL-owned. Do not run `python manage.py migrate` against a
production database as a generic release step: it may create Django auth or
other tables outside the documented schema process. Review numbered SQL
migrations, take/verify a backup, test the exact migration sequence against a
staging database, and apply it once with the approved operator procedure.
`identity.0001_initial` is the separately Django-managed refresh-token
infrastructure migration; run it only when the release explicitly needs that
table and only through the documented controlled migration procedure.

The `auth` and `contenttypes` apps are installed for framework/JWT imports, but
their migrations are intentionally not applied to the production domain
database. Django may report their unapplied migrations during checks or server
startup; this is expected and does not imply that `auth_user`, permissions, or
content-type tables should be created. Identity migrations have no dependency
on those apps and remain a separate, explicitly reviewed deployment operation.
Do not clear this warning by running a blanket `migrate`.

Deploy the React frontend separately as a static site, using its public API base
URL and an origin listed in `CORS_ALLOWED_ORIGINS`. No `render.yaml`, Blueprint,
automatic migration hook, file-storage service, or deployment automation is
provided here. This API has no user-upload implementation, so do not add
WhiteNoise or local persistent-media assumptions.

### Render deployment checklist

1. Create a private-repository-backed Render Web Service in the same region as
   its PostgreSQL and Key Value services; select the Docker language (see
   "Docker image on Render").
2. Build from `backend/Dockerfile` (Dockerfile Path `./backend/Dockerfile`, build context `./backend`); it installs
   `backend/requirements.txt` and starts Gunicorn with the command above.
3. Configure the Render health check to `/api/v1/health/`.
4. Configure `DJANGO_DEBUG=false`, a new `DJANGO_SECRET_KEY`, the exact allowed
   API hostname, and explicit HTTPS CORS frontend origins.
5. Configure the production emergency-recovery hash through the approved
   secret-handling process; do not put raw recovery keys or hashes in source.
6. Configure `EMAIL_BACKEND`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_HOST_USER`,
   `EMAIL_HOST_PASSWORD`, one of `EMAIL_USE_TLS` or `EMAIL_USE_SSL`,
   `DEFAULT_FROM_EMAIL`, and the bounded `EMAIL_TIMEOUT` in protected service
   environment settings. Verify the sender/domain with the provider and add
   required SPF/DKIM DNS records before relying on delivery.
7. Attach the correct PostgreSQL database and provide its internal URL (or
   explicit `DB_*` values); verify region, credentials, SSL mode, and backup
   policy.
8. Provision a shared Render Key Value instance and set its private URL in
   `CACHE_URL`; confirm the service plan's connection limits accommodate the
   aggregate worker pool.
9. Set the Render service port through Render's supplied `PORT`; tune
   `WEB_CONCURRENCY` and Gunicorn timeouts for the selected instance and
   database/cache connection budgets.
10. Keep production `DB_STATEMENT_TIMEOUT_MS` positive, verify the connection
   timeout, and compare the maximum connections across every service instance
   with the database plan's limit.
11. Review the SQL migration and backup/restore procedure against staging.
    Apply SQL-owned migrations in a controlled release step; do not run a
    blanket Django `migrate`.
12. Apply only the reviewed Django identity migrations required by the release;
    do not apply `auth` or `contenttypes` migrations merely to silence their
    expected unapplied-migration warning.
13. Deploy the API and confirm startup logs contain no secrets, health returns
    200, HTTPS redirects work, the Render hostname/custom domain is accepted,
    and malformed hosts are rejected.
14. Confirm allowed frontend preflight requests, authentication, rate limiting,
    shared throttles across workers, public-cache hit/invalidation behavior,
    and controlled cache/database failure behavior.
15. Verify actual forwarded-header/client-IP behavior and throttle identity
    using deployed request observations before changing `NUM_PROXIES`; keep
    forwarded-host trust disabled.
16. Deploy the frontend separately, verify its API base URL and CORS origin,
    and exercise representative Admin/Staff/Public workflows before directing
    users to the release.

Render's edge DDoS controls are an outer layer, not a replacement for the
application's request limits, geometry bounds, pagination bounds, and DRF
throttles. Render deployment, database connection/statement-timeout behavior,
private-network connectivity, shared Key Value behavior, and live proxy
identity remain deployment-time verification items; local tests and Django
checks do not establish those provider-specific facts.

## Phase boundaries

- **10C-2:** unmanaged domain-model mappings and relationships. Model mapping
  does not implement parent-cycle prevention, geometric containment/validity,
  publication or legal resolution, scoped-rule same-MPA validation, lifecycle
  transitions, overlap warnings, or calculated union area. Later phases add
  selected validations and workflow behavior without replacing SQL ownership.
- **10C-3:** Admin/Staff authentication and role foundation are implemented.
  Frontend token storage and integration remain deferred. Django auth/contenttypes
  apps are installed for the JWT library's framework type imports, but their
  migrations are intentionally not applied; there is no `auth_user`,
  group/permission, session, or admin table.
- **10C-4:** authenticated, read-only core domain projections are implemented.
  The SQL-owned domain schema remains unchanged, and no frontend integration,
  public/research endpoint, or domain write is introduced.
- **10C-5:** reusable PostGIS business validation and calculated MPA
  extent/area are implemented. General domain CRUD remains deferred.
- **10C-6:** selected approval transaction services and atomic boundary/MPA/
  component lifecycle transitions are implemented.
- **12A:** Admin-only MPA metadata create/update commands and the authenticated
  metadata editor are implemented.
- **12B:** Admin-only spatial-component metadata/hierarchy create/update
  commands and the authenticated component editor are implemented. Boundary
  geometry/version writes and ordinance writes remain deferred.
- General ordinance CRUD, public publication endpoints, researcher access, and
  forgot-password recovery remain later work.
- **Later research phase:** scoped, rate-limited, read-only dataset access and
  downloadable research exports.
