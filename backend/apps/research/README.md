# Research Data Access API — Phases R1–R3, R4A, R4B, R4C, R5A, R5B, R6A, R6B, R7A, R7B, R7C, R8A, R8B, R9 and R10

Status: **R1 credential/authentication/scope/rate-limit/access-log foundation,
R2 Admin credential management (API + UI), R3 first datasets (MPA metadata
and strict Current+Verified spatial boundaries, incl. GeoJSON), R4A
access-request/claim domain layer, and R4B request/claim HTTP API, emails,
Admin review UI and a minimal claim page implemented.**
R5A adds read-only ordinance (legal) endpoints behind `ordinances:read` (below).
R6A adds read-only reviewed MEAT effectiveness endpoints behind `effectiveness:read` (below).
R7B adds read-only **verified** ecosystem endpoints behind `ecosystems:read` (below). Only **anonymous aggregated incident statistics** (R8A, `incident-stats:read`) are available; raw incidents are **not**. The public Researcher Portal is R4C (below); R5B adds Ordinances, R6B Effectiveness Assessments, R7C Ecosystems and R8B Incident Statistics to it (frontend only), so every served scope is downloadable there: MPA Records, Spatial Boundaries, Ordinances, Effectiveness Assessments, Ecosystems and Incident Statistics.

> **Production requirement:** set a dedicated, stable
> `RESEARCH_API_TOKEN_HMAC_KEY` before issuing real credentials. It is read
> from the environment (never generated per process). Changing it later
> invalidates every issued research credential.

## Who this is for

Authorized external researchers and research systems (QGIS, ArcGIS, Python,
R, curl, server-side applications) that need read-only access to approved
data through controlled HTTP endpoints.

- Researchers are **API clients, not dashboard users.** There is no
  `researcher` role. Clients have no login, MFA, JWT refresh session, or
  Admin/Staff dashboard access.
- Researchers **never** receive PostgreSQL usernames or passwords.
- Access is **read-only**. Research views allow only `GET`, `HEAD`, `OPTIONS`.

## Credential format and use

```
ppcr_<prefix>_<secret>
```

- `prefix`: 12 lowercase hex characters (lookup only; safe to display).
- `secret`: 43 URL-safe characters from `secrets.token_urlsafe(32)` (256 bits).

Send it only in the Authorization header:

```http
Authorization: Bearer ppcr_0123456789ab_<secret>
```

Credentials in query parameters (`?api_key=`, `?token=`, `?access_token=`, …)
are refused with `400` and are never used for authentication. Always use HTTPS
in production (the project's production security settings enforce it).

## Responses

| Situation | Status |
|---|---|
| No credential | `401` with `WWW-Authenticate: Bearer realm="research"` |
| Malformed, unknown, wrong secret, revoked, or expired credential | `401`, one generic message: `Invalid or inactive research API credential.` |
| Valid credential without the endpoint's scope | `403` |
| Non-read method on a research endpoint | `405` |
| Rate limit exceeded | `429` (or `503` if the shared rate-limit cache is unavailable — never an unthrottled bypass) |

A dashboard JWT sent to a research endpoint is `401`. A research token sent to
an Admin/Staff endpoint is `401`/`403`; it can never authenticate there.

## Scopes (read-only; there are no write scopes)

| Scope | Intended data (future phases) |
|---|---|
| `mpas:read` | Approved MPA records |
| `spatial:read` | Current + Verified boundary geometry only |
| `ordinances:read` | Registered ordinances, dates, rules, declared areas, relationships, MPA links and source-document references (no section text, see R10) |
| `ecosystems:read` | **Verified** ecosystem baseline and monitoring records only (R7A release rule, served since R7B). Unreviewed and `SIMULATED` rows are never exposed. |
| `effectiveness:read` | Phase 5: **reviewed** MEAT assessments only; evaluator and reviewer user identities are **not** exposed by default. |
| `incident-stats:read` | **Anonymous aggregated** incident statistics per MPA and reporting year (R8A). Never raw incidents. |

`incidents:read` (raw incident access) is intentionally not defined.

## Expiration and revocation

- `expires_at` is optional. `NULL` never expires automatically; `expires_at <= now` is denied.
- Revocation takes effect on the next request: every request reads the client row (no credential cache).
- Rotation (service layer) issues a new credential with the same metadata,
  scopes and expiry, links it via `rotated_from_client_id`, and revokes the old
  one in the same transaction. Old plaintext is never stored, so rotation always
  creates a new secret. Only active, **unexpired** credentials can be rotated
  (an expired credential is never revived; issue a new one instead).

## Storage and verification

- SQL: `database/migrations/011_research_api_credentials.sql`
  (`research_api_clients`, `research_api_access_logs`) with
  `011_research_api_credentials_validation.sql`.
- Stored: `token_prefix` and `token_hash` = hex HMAC-SHA256 of the full token,
  keyed by a domain-separated key derived from `RESEARCH_API_TOKEN_HMAC_KEY`
  (falls back to `DJANGO_SECRET_KEY`; set a dedicated value in production —
  changing it invalidates every issued credential).
- Comparison uses `hmac.compare_digest`; unknown prefixes are compared against
  a dummy digest so failure paths do comparable work.
- The plaintext token is returned **once** by the issue/rotate service and is
  never persisted, logged, or written to the audit log (only the prefix is).
- PBKDF2/`make_password` is deliberately not used: the secret already has 256
  bits of entropy, and verification runs on every request.

## Rate limits

- `research_api` — per research client (default `API_RESEARCH_RATE=120/min`).
- `research_api_auth` — per IP, applied **before** authentication so invalid
  credential attempts are limited too (default `API_RESEARCH_AUTH_RATE=240/min`).

Both reuse the project's Redis-backed, fail-safe throttle base.

## Access logging

Every authenticated research request (including 403/405 outcomes) writes one
`research_api_access_logs` row: client, time, method, path (no query string),
status, required scope, result count (when the view sets
`research_result_count`), IP (`REMOTE_ADDR`; `NUM_PROXIES=0`), user agent.
Never stored: Authorization header, token, secret, token hash, query string.
Unauthenticated attempts are not attributed to a client. Credential management
(issue/revoke/rotate) goes to the normal `audit_logs`; per-request reads do not.

## For future endpoint authors

Subclass `apps.research.views.ResearchAPIView` and set
`required_research_scope`. The base class pins the research authenticator,
`IsResearchClient` + `HasResearchScope`, the per-client throttle, read-only
methods (enforced at class creation), query-credential refusal, and access
logging. `RequireResearchScope("…")` is available as a permission-class factory.

## Admin credential management (R2)

Admin-only (`IsAdmin`, normal dashboard JWT). Staff receive `403`; research
`ppcr_` tokens receive `401`. Any active Admin may manage any credential
(Admins are peers; no maker-checker or approval workflow). Mounted under the
operational Admin namespace, **not** `/api/v1/research/`:

| Method | Path | Result |
|---|---|---|
| `GET` | `/api/v1/admin/research-api-clients/` | Paginated, newest first |
| `POST` | `/api/v1/admin/research-api-clients/` | `201 {client, credential}` — secret returned once |
| `GET` | `/api/v1/admin/research-api-clients/{id}/` | Safe metadata + `effective_status` |
| `POST` | `/api/v1/admin/research-api-clients/{id}/revoke/` | `{reason}` required; `409` if already revoked |
| `POST` | `/api/v1/admin/research-api-clients/{id}/rotate/` | `201 {client, previous_client, credential}`; `409` if revoked/expired |
| `GET` | `/api/v1/admin/research-api-clients/{id}/access-logs/` | Paginated, newest first |

- No `PUT`/`PATCH`/`DELETE`: secrets and scopes are never edited in place.
- `token_hash` is never serialized; responses send `Cache-Control: no-store`.
- `effective_status` is `revoked`, `expired` (`expires_at <= now`, database
  status left unchanged), or `active`.
- Audit events (normal `audit_logs`): `research_client_issued`,
  `research_client_revoked`, `research_client_rotated` with client id, name,
  token prefix, scopes, and reason/previous client — never the secret or hash.
- UI: **Administration → Research API Access** (`/dashboard/research-api-access`,
  Admin route guard). The secret appears once in a reveal dialog that cannot be
  dismissed by backdrop/Escape; it is held only in component state, never in
  storage or the URL, and is discarded on **Done**.

Access-log retention: logs are kept indefinitely for now; a retention policy
is a future hardening task (no automatic deletion is implemented).

## Data endpoints (R3)

All `GET`/`HEAD`/`OPTIONS`, under `/api/v1/research/`, authenticated with a
research credential (`Authorization: Bearer ppcr_…`). Every response (including
401/403/404) is sent with `Cache-Control: private, no-store` and
`Vary: Authorization`.

| Endpoint | Scope | Returns |
|---|---|---|
| `/mpas/` | `mpas:read` | Paginated MPA metadata |
| `/mpas/{id}/` | `mpas:read` | One MPA's metadata |
| `/mpas/{id}/boundary/` | `spatial:read` | JSON: components + MPA extent |
| `/mpas/{id}/boundary.geojson` | `spatial:read` | GeoJSON FeatureCollection |
| `/mpas.geojson` | `spatial:read` | GeoJSON FeatureCollection, all eligible MPAs |
| `/ordinances/` | `ordinances:read` | Paginated full ordinance records (see R5A) |
| `/ordinances/{id}/` | `ordinances:read` | One ordinance record (same shape) |
| `/effectiveness-assessments/` | `effectiveness:read` | Paginated full reviewed, active MEAT assessments (see R6A) |
| `/effectiveness-assessments/{id}/` | `effectiveness:read` | One reviewed assessment (same shape) |
| `/ecosystems/` | `ecosystems:read` | Paginated verified ecosystem records (see R7B) |
| `/ecosystems/{id}/` | `ecosystems:read` | One verified ecosystem record (same shape) |
| `/incident-statistics/` | `incident-stats:read` | Paginated anonymous incident statistics, one row per MPA and reporting year (see R8A). No detail route. |

One scope per endpoint: `mpas:read` does not grant geometry and `spatial:read`
does not grant the metadata endpoints. Spatial responses identify the MPA only
by `mpa_id`, `mpa_name`, `mpa_type`.

**Eligibility (strict; stricter than the Public API).**
- MPA: `status = active`, not archived, not deleted (metadata endpoints depend on nothing else).
- Component: `status = active`.
- Boundary: `status = current` **and** `verification_status = verified`, with a
  present, non-empty, valid geometry.
- No fallback to Draft, Pending, Rejected, Historical, legacy
  `mpa_spatial_components.boundary` geometry, component-level verification, or
  NULL verification. (`selectors.py`; it deliberately does not reuse
  `resolve_public_boundary` or `calculate_mpa_extent`.)
- A child whose parent is not eligible is omitted, so every
  `parent_component_id` in a response resolves to a component that is present.
- Unknown, ineligible, archived or deleted MPA id → `404`. An eligible MPA with
  no eligible boundary → `200` with no components and `extent: null`.

**Extent.** `extent` is the union of **top-level** components only, so child
zones never inflate it. If any active top-level component is not eligible,
`extent` and `extent_area_ha` are `null` and `extent_complete` is `false`; a
partial union is never presented as the MPA boundary (eligible components are
still returned).

**Areas.** `calculated_area_ha` is the WGS84 geodesic area (PostGIS
`geography`) of the Current boundary. `declared_area_ha` is stored metadata and
can differ substantially: the MPA's `declared_area_ha` (on `/mpas/`) and each
component's `declared_area_ha` (from its boundary version) are separate values.
Areas are JSON numbers.

**GeoJSON.** RFC 7946: `FeatureCollection`, WGS84 `[longitude, latitude]`, no
`crs` member, exterior rings counter-clockwise, one Feature per component
(`id` = `component_id`; no extent feature, so GIS tools never double-draw).
Properties: `mpa_id, mpa_name, mpa_type, component_id, component_name,
component_type, parent_component_id, display_order, is_top_level,
boundary_version_id, declared_area_ha, calculated_area_ha, effective_date`.
Served as `application/geo+json` for `Accept: */*` or `application/geo+json`
(`application/json` also works).

**Pagination.** `/mpas/` uses `count/next/previous/results`. `/mpas.geojson`
paginates **by MPA** (never by feature, so a hierarchy is never split) and
returns RFC 7946 foreign members `numberMatched` (total features across all
pages), `numberReturned`, `next`, `previous`. `page_size` ≤ 100. `next` /
`previous` links are rebuilt to contain **only** `page` and `page_size`;
other incoming query parameters are never echoed.

**Never exposed:** reviewer/creator/archiver identities, verification notes,
`source_checked`, `coordinate_source`, source ordinance links in MPA/spatial responses,
`legacy_mpa_id`, archive metadata, draft/pending history, approvals, audit data.

## Access requests and one-time claims (R4A domain layer, exposed by R4B)

Implemented as schema (`database/migrations/012_research_access_requests.sql`,
`research_access_requests`, `research_api_claims`) and services
(`apps/research/access_requests.py`, which owns every business rule). Phase R4B
exposes them over HTTP — see "Request and claim HTTP API (R4B)" below.

Flow: a researcher (no account) submits a request → an Admin approves or
rejects → approval issues a **one-time claim secret** (`ppcc_<prefix>_<secret>`,
returned once to the Admin for out-of-band delivery) → the researcher redeems it
exactly once → a normal `ppcr_…` research credential is created by the existing
credential generator (`services._create_client`). Researchers never get a
`users` row or any dashboard role.

- **Request fields:** name, email, purpose, requested scopes are required;
  organization is optional (blank is stored as NULL; the claimed client is then
  labelled "Independent researcher"). The email is **unverified**: it is never
  proof of identity and is intentionally **not unique** (otherwise anyone could
  block another person's email). Duplicate/spam handling is Admin review plus
  Phase R4B throttling.
- **Approval (active Admin only):** granted scopes must be a non-empty subset of
  the requested scopes (the Admin can narrow, never widen). The Admin selects two
  finite presets: **claim window** 1 (default), 3 or 7 days, and **API token
  lifetime** 1, 3 (default), 7, 14 or 30 days. There is no non-expiring option.
  Rejection requires an admin note. A request is decided once.
- **Token lifetime starts at the claim**, never at approval: the client's
  `expires_at` is `claim time + token lifetime`, and no credential exists until
  the claim is redeemed. The client's `created_by` is the approving Admin.
- **Claim redemption:** redeemable only while `claimed_at IS NULL`,
  `invalidated_at IS NULL`, `now < expires_at`, and the request is `approved`.
  Every failure (unknown, malformed, wrong secret, used, expired, invalidated,
  an API token presented as a claim) raises the **same generic**
  `ClaimInvalid("Invalid or expired claim.")`. One-time use is enforced by a row
  lock (request, then claim — the same order in approve, re-issue and redeem) and by
  database unique indexes (≤1 redeemed claim and ≤1 live claim per request).
- **Re-issue:** an Admin can re-issue a claim for an approved, unclaimed request
  (e.g. a lost secret). It sets `invalidated_at` on every older live claim —
  `expires_at` is never modified — and the old secret fails immediately.
- **Secrets:** only a prefix and a keyed HMAC-SHA256 digest are stored; the
  plaintext claim secret is never persisted, logged, or audited. Claim secrets
  reuse the Phase 1 token primitives with a different namespace and HMAC label
  (domain separation), so a claim digest can never validate as an API token.
- **Audit** (normal `audit_logs`): `research_access_request_submitted`,
  `research_access_request_approved`, `research_access_request_rejected`,
  `research_claim_issued`, `research_access_claimed` — ids, prefixes, scopes,
  lifetimes only; never secrets, hashes, or the requester's email. The researcher's
  actions have no actor user.
- **Still not provided:** retention/erasure policy for requester personal data.

## Request and claim HTTP API (R4B)

Views only parse input, call the R4A services, map exceptions, and trigger emails;
no rule is re-implemented in views. No migration was needed.

| Method | Route | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/public/research-access/requests/` | none, throttled | submit a request |
| `POST` | `/api/v1/public/research-access/claims/redeem/` | none, throttled | redeem a one-time claim (secret in the JSON **body**) |
| `GET` | `/api/v1/admin/research-access-requests/` (`?status=`, `?search=`) | Admin | list |
| `GET` | `/api/v1/admin/research-access-requests/{id}/` | Admin | detail (request, claim state, credential state, email delivery state) |
| `POST` | `/api/v1/admin/research-access-requests/{id}/approve/` | Admin | `granted_scopes`, `claim_lifetime_days`, `token_lifetime_days`, optional `admin_note` |
| `POST` | `/api/v1/admin/research-access-requests/{id}/reject/` | Admin | `admin_note` (required) |
| `POST` | `/api/v1/admin/research-access-requests/{id}/reissue-claim/` | Admin | invalidate the live claim and email a new link |

Public endpoints use no authentication class (a stray `Authorization` header cannot
cause a 401), are per-IP throttled (`research_request_submit` default `5/hour`,
`research_claim_redeem` default `20/hour`; env `RESEARCH_REQUEST_SUBMIT_RATE`,
`RESEARCH_CLAIM_REDEEM_RATE`), and send `Cache-Control: no-store`. Staff get 403 on
admin routes; research tokens get 401. Any active Admin may act on any request.

- **Submit** returns a bare `201 {"status":"received"}` (no ids, no echo) and sends the
  requester **no** email (the endpoint must not become a mail relay). The email stays
  unverified and duplicates are allowed.
- **Redeem** returns `200 {credential, client}` once, or one identical
  `400 {"detail":"Invalid or expired claim.","code":"claim_invalid"}` for every failure
  (unknown, malformed, used, expired, invalidated, bad body). 429 only comes from the throttle.
- Admin approve/reject/re-issue return `{request, email_sent}`. The claim secret is
  **never** returned to the Admin: it goes only into the researcher's email and is
  discarded. If the email fails the Admin sees `email_sent:false` and uses **Re-issue
  claim** to retry.

### Claim link (secret transport)
Email link: `{FRONTEND_BASE_URL}/research/claim#ppcc_<prefix>_<secret>`. The secret is in
the URL **fragment**, which browsers never send to any server, so it cannot appear in
Django/proxy/CDN/Vite access logs or in `Referer`. The React claim page reads it into
memory, strips it from the address bar and history, sets `referrer: no-referrer`, and
redeems **only when the researcher presses the button** (link scanners/prefetchers that
merely fetch the URL cannot consume the claim). The secret is sent only in a POST body;
the API token is shown once and never stored. A full page reload loses the in-memory
secret by design: open the email link again. If a redeem response is lost after the
server consumed the claim, the token cannot be re-shown and an Admin must **Rotate** the
client in Research API Access (re-issue is refused for claimed requests).

### Emails (`apps/research/emails.py`)
Reuse Django's email backend exactly like OTP (console in development, SMTP in
production; no SMTP configuration in this phase). `FRONTEND_BASE_URL` (origin only;
dev default `http://localhost:5173`; required with HTTPS in production) builds links.
1. **New request → every active Admin** (in-app notification + email): safe summary and a link to
   `{FRONTEND_BASE_URL}/dashboard/research-data-requests/{id}`. No purpose text, no requester
   email, no secrets.
2. **Approved → researcher:** the claim link, approved scopes, claim deadline and token lifetime.
   **Never an API token** (none exists until the claim is redeemed).
3. **Rejected → researcher:** a generic "not approved" notice. The Admin's internal note is **not** sent.
Delivery outcomes are audited (`research_access_email_sent` / `research_access_email_failed`
with request id and kind only). Failures never fail the workflow and never log addresses,
bodies or secrets. The development console backend prints full emails (including the
claim link) to the server console; that is the dev delivery channel.

### Admin UI and claim page
- **Administration → Research Data Requests** (`/dashboard/research-data-requests`, deep link
  `/dashboard/research-data-requests/{id}`): separate from Research API Access. List with status
  filter and search; detail with requested vs granted scopes, lifetimes (claim 1 default/3/7 days,
  token 1/3 default/7/14/30 days), claim state (Unclaimed, Claimed, Claim expired, Claim
  invalidated), credential state, email delivery state; approve, reject (reason required, not
  emailed) and re-issue (only while unclaimed).
- **`/research/claim`** is a deliberately minimal public page used only to reveal the one-time
  token safely. The full researcher landing page, request form, dataset/download UX and API
  documentation are Phase R4C.

## Not yet implemented

- **R4C:** public Researcher Portal (landing page, graphical request form, dataset/download
  selector, GeoJSON download UX, API documentation page).
- **R6+:**
  access-log retention policy, OpenAPI docs, client usage examples. Metadata
  editing (name/contact/purpose) is intentionally not provided; rotate or reissue instead.

## Researcher Portal (R4C) — frontend only, no backend change

Public, no-account pages: `/researchers` (how it works), `/researchers/request` (uses the R4B public
request endpoint; `mpas:read`, `spatial:read` and (R5B) `ordinances:read` are offered), and `/researchers/data` (paste the
`ppcr_…` token, check access, download). `/research/claim` is unchanged.

- The data page calls only the scoped Research API with `Authorization: Bearer` (never the Admin client or
  JWT). "Check access" is one real 1-row scoped call; 401 is deliberately generic and 403 means no scope.
- Downloads fetch every page (`page_size=100`), follow `next` only if it is the same origin and exact
  endpoint path with just `page`/`page_size`, and combine one JSON / GeoJSON file. A detected
  inconsistency (count mismatch, duplicate ids, a changing total) **blocks** the download with a retry
  message; no partial file is produced. Downloads never consume the token.
- The token exists only in page state: cleared on Finish, `pagehide` and unmount; never in a URL,
  storage, cookie, console or error text.
- `test_cors.py` guards the browser preflight for the `Authorization` header on both data endpoints.

## Ordinance (legal) endpoints (R5A) — backend only

`GET /api/v1/research/ordinances/` and `/ordinances/{id}/`, both `ordinances:read`, read-only, same
headers (`Cache-Control: private, no-store`, `Vary: Authorization`), throttling, access logging
(scope `ordinances:read`, `result_count` = rows on the page / 1) and generic 401 as the other datasets.
The list returns **full records** (same shape as the detail) so one paginated walk is a complete
export; pagination is `count/next/previous/results`, `page_size` ≤ 100, links keep only
`page`/`page_size`. There are **no filters or search yet** (a filtered `next` link would lose its
filter; filters need the pagination and the portal downloader extended together). Order:
`ordinance_number, id` (a plain string order, so "1023" sorts before "325").

**Eligibility.** An ordinance is visible while its row exists. All `legal_status` values
(`active`, `amended`, `replaced`, `repealed`) and both `lifecycle_status` values (`active`,
`retired`) are returned **as recorded**. Retired records show `retired_at` but never the reason
or actor. Unknown and deleted ids return the same 404. Nested rows with
`verification_status = rejected` are omitted; all other nested statuses are shown as a field.

**No legal interpretation.** The API exposes recorded evidence only: `legal_status` is not
automatically maintained, date roles are free text, and relationships may be unreviewed. There is no
derived "in force/repealed" field and `resolve_legal_state` is not used. `relationships[]` lists
both directions (`outgoing` = this ordinance amends/replaces/repeals/references `related`;
`incoming` = `related` does so to this one) with the stored `effective_date` (null stays null).

**Record shape.** `id, ordinance_number, title, issuing_body, summary, legal_status,
lifecycle_status, retired_at, date_enacted, effectivity_date, dates[], mpas[], declared_areas[],
rules[], relationships[], source_documents[]` (`sections[]` and `rules[].section_id` were removed in R10).
- `date_enacted` and `effectivity_date` are the recorded columns; `dates[]` keeps each stored
  `role` (free text, e.g. `adopted`, `mayor_approved`, `adoption`, `approval`) with its date. Roles are
  never normalised or merged (legacy aliases: `adopted`≈adoption, `approved`/`mayor_approved`≈approval).
- `declared_areas[]` are the source-declared legal areas only; they are never the MPA-level
  `declared_area_ha` (served by `/mpas/`) or any calculated GIS area.
- `mpas[]` keeps the historical ordinance-to-MPA link while the MPA row exists (genuinely deleted MPAs
  drop out). `research_mpa_available` is `true` when that MPA currently qualifies for the separate
  Research MPA dataset and `false` when the link is preserved but the MPA is not available there. It says
  nothing about the ordinance's legal validity or the historical relationship.
- `component_id` (rules, declared areas) is returned only for components of currently available MPAs.
- `source_documents[]` lists every document the ordinance directly owns (`source_documents.ordinance_id`),
  whether or not any date, rule, declared area, relationship or section cites it: `id, document_type, page_count,
  verification_status`. File names, storage keys, checksums, MIME types, metadata and uploader are
  never exposed and there is no download route.

**Never exposed:** `created_by`, `retired_by`, `retirement_reason`, `legacy_ordinance_id`, `is_active`,
timestamps, every `source_reference` and `provenance`, `icon_key`, raw declared values, map references
(omitted for now), spatial sources/points, approval, audit and notification data.

### Ordinances in the portal (R5B) — frontend only, no backend change

The request form, data-page selector and downloader are all driven by one catalog
(`src/app/lib/researchDatasets.ts`); Ordinances (`ordinances:read`, JSON) is one more entry. "Check
access" is one real call to `/research/ordinances/?page_size=1` (403 = scope not granted, generic 401,
429/network as for the other datasets). The download walks `/research/ordinances/?page_size=100`
through the same safe-pagination code and saves
`{"dataset": "ordinances", "exported_at", "count", "results": [...]}` as
`puerto-princesa-ordinances-YYYY-MM-DD.json`, with the R5A records **exactly as returned** (no
flattening, renamed date roles, merged areas or derived legal interpretation). The same blocking
consistency checks apply (count mismatch, duplicate ids, a changing total, unsafe/repeated `next`,
malformed page, page/size caps); a page whose records are not R5A-shaped (`ordinance_number` plus the
seven nested arrays) aborts the download. The portal shows a short note that legal status and
relationships are recorded data, not legal advice.

## Effectiveness (MEAT) endpoints (R6A) — backend only

`GET /api/v1/research/effectiveness-assessments/` and `/effectiveness-assessments/{id}/`, both
`effectiveness:read`, read-only, with the same headers, throttling, access logging (scope
`effectiveness:read`, `result_count` = records on the page / 1) and generic 401 as the other datasets.
The list returns **full records** (same shape as the detail); pagination is `count/next/previous/results`,
`page_size` ≤ 100, links keep only `page`/`page_size`; there are no filters. Order: `assessment_date`
newest first, then `mpa_id`, `id`. **All** reviewed assessments are listed (history); there is no
"latest/current" flag - use `assessment_date`.

**Eligibility (all must hold, otherwise omitted from list/count/pagination and a generic 404 on detail).**
`status = reviewed` (terminal; the domain service allows no edit, reopen or delete afterwards); `lifecycle_status = active`
(an assessment an Admin deactivated, migration 020, is never research data and its detail is the same generic 404; the
lifecycle columns, reason and acting Admin are never serialized, and a reactivated assessment is served again); the linked MPA is
not genuinely deleted (archived/inactive MPAs stay listed); the MPA has a `date_established` (the review
service requires it for the age-gated calculation); the MEAT catalog has exactly 48 items; and the assessment
has exactly one response for every catalog item. The last conditions are a structural publication-integrity
guard: completeness of a `reviewed` row is guaranteed by the service layer, not by a DB trigger, so a
malformed row is never published as a partial or final-looking assessment. Draft, submitted and returned
assessments are never visible.

**Scoring.** Nothing is stored. `result` is the verbatim output of the domain function
`calculate_meat_result` (`level_scores`, `total_cumulative_score`, `overall_rating`,
`management_level_achieved`, `thresholds_satisfied`, `age_years`, `management_focus_scores`); the API adds no
score, percentage, grade or maximum of its own and does not re-implement any rule (levels are hierarchical,
threshold items must score full points, unanswered items count as 0, a total of exactly 24 is
"Unresolved (24)"). `result` is derived at request time from the MPA's **current** `date_established`, which
is returned as `mpa.date_established` for reproducibility - it is **not** an assessment-time snapshot.

**Record shape.** `id, assessment_date, status, reviewed_at, mpa{id, name, mpa_type, date_established,
research_mpa_available}, result, responses[]`. `research_mpa_available` is `true` when the MPA is currently in
the separate Research MPA dataset; it implies nothing about the assessment's validity. `responses[]` has one
row per catalog item in catalog order: `item_code, sequence, level_number, section_code, title,
guide_question, max_points, is_threshold, actual_points`.

**Never exposed:** submitter / evaluator / reviewer identity, evaluator organization and role, assessment
notes, admin feedback (return reasons), per-item remarks, `verification_guidance`, created/updated/returned
timestamps, audit and notification data.

### Effectiveness Assessments in the portal (R6B) - frontend only, no backend change

Effectiveness Assessments (`effectiveness:read`, JSON) is one more entry in the portal catalog
(`src/app/lib/researchDatasets.ts`), so the request form, the data-page selector and the downloader pick it
up (Ecosystems joined in R7C, so nothing remains "coming soon"). "Check access" is one real call to
`/research/effectiveness-assessments/?page=1&page_size=1` (403 = scope not granted, generic 401, 429/network
as for the other datasets); a valid token with zero published assessments shows "Access confirmed, but no
reviewed effectiveness assessments are currently available." and the download stays disabled. The download walks
`?page_size=100` through the same safe-pagination code and saves
`{"dataset": "effectiveness-assessments", "exported_at", "count", "results": [...]}` as
`puerto-princesa-effectiveness-assessments-YYYY-MM-DD.json`, with the R6A records **exactly as returned**: the
browser does no MEAT scoring, rounding, "latest" marking or filtering (the backend is the sole authority; the
frontend `meatAssessment.ts` evaluator is never used for this dataset). The same blocking consistency checks apply,
plus a structural contract guard (`status = reviewed`, `mpa` with `id`, `name`, `date_established`,
`research_mpa_available`, an object `result`, and exactly 48 `responses`); a page that fails it aborts the download.
The portal shows a note that results use the current scoring rules and the MPA's current establishment date.

## Ecosystem release rule (R7A) - domain foundation (served since R7B)

`ecosystems:read` was unserved until R7B. R7A found the ecosystem domain not publishable (no verification state, a
free-text `status`, rows edited in place, free-text units, and every dev row explicitly `SIMULATED`), and added the
smallest release mechanism instead of an endpoint (migration 013, applied to the test DB automatically; applying it
to the real dev DB needs the owner's go-ahead):

- `ecosystem_records.verification_status` is `unreviewed` (default for every existing row) or `verified`, with
  `verified_by` / `verified_at`. Only an Admin can verify (`POST /api/v1/ecosystems/{id}/verify/`) or return a record
  to unreviewed (`.../unverify/`).
- A verified row must be complete and traceable, enforced by a DB CHECK and the service (`ecosystem_*` error codes):
  a classified kind, a supported type, a recorded area, unit `hectares` (no conversion; legacy `ha` rows need an
  intentional edit), an observation date for monitoring rows, provenance (a source document **or** a non-blank source
  reference), and never `status = SIMULATED`. The provenance stays internal.
- A verified record is immutable (DB trigger) until it is returned to unreviewed. There is one verified `baseline`
  per MPA and type; there is deliberately **no** uniqueness for verified monitoring records.
- New Manual MPA Entry ecosystem rows store `hectares`; existing rows are never rewritten.

**Rule applied by the Research ecosystem API (R7B, below):** serve only `verification_status = verified` rows of
MPAs that are not genuinely deleted (with `research_mpa_available`), as recorded manually-entered areas per record
kind (never merged with MPA declared area, GIS area or ordinance-declared areas, no percentages, no conversion),
excluding `recorded_by`, `verified_by`, `notes`, free-text `status` and provenance until a safe contract exists.

## Ecosystem endpoints (R7B) - backend only, verified records only

`GET /api/v1/research/ecosystems/` and `/ecosystems/{id}/`, both `ecosystems:read`, read-only, with the same headers,
throttling, access logging (scope `ecosystems:read`, `result_count` = records on the page / 1) and generic 401 as the
other datasets. The list returns **full records** (same shape as the detail), `count/next/previous/results`,
`page_size` <= 100, links keep only `page`/`page_size`; there are no filters. Order: `observation_date` newest first
(undated baselines last), then `mpa_id`, then record id.

**Eligibility.** `verification_status = verified` (the R7A release rule) and the linked MPA is not genuinely deleted.
Archived or inactive MPAs stay listed, with `mpa.research_mpa_available = false`. Unreviewed, unknown and
deleted-MPA records return the same generic 404. A defensive filter also requires the fields the serializer needs
(`record_kind`, `area_value`, `verified_at`) so counts stay consistent; no release rule is re-implemented here.

**History.** Every verified record is returned: the single verified baseline per MPA and type and every verified
monitoring observation (several on the same date are separate records by id). There is no latest/current flag.

**Record shape.** `id, ecosystem_type, record_kind (baseline | monitoring), observation_date (null for undated
baselines, never fabricated), area_value, area_unit (exactly as stored; verified rows are hectares), verified_at,
mpa{id, name, mpa_type, research_mpa_available}`. `area_value` is a **manually entered recorded area for that single
record**: baseline = declared/inventory coverage reference, monitoring = a dated recorded observation. It is not GIS
boundary area, not the MPA declared area, not an ordinance-declared area, not a percentage and not additive; no unit
conversion or percentage is applied. `research_mpa_available` means only that the MPA is currently in the separate
Research MPA dataset.

**Provenance and privacy.** R7A requires provenance before verification, but the Research contract deliberately
exposes **no** `source_reference`, `source_document_id`, document metadata or storage data, and creates no document
route. Never exposed: `recorded_by`, `verified_by`, `notes`, free-text `status`, created/updated timestamps, audit or
notification data. The endpoints are strictly read-only; verification stays an Admin operational function.

### Ecosystems in the portal (R7C) - frontend only, no backend change

Ecosystems (`ecosystems:read`, JSON) is the fifth entry of the portal catalog (`src/app/lib/researchDatasets.ts`), so the request
form, the data-page selector and the downloader pick it up; the "coming soon" list is now empty. The portal's
downloadable datasets are: **MPA Records, Spatial Boundaries, Ordinances, Effectiveness Assessments and Ecosystems**.
"Check access" is one real call to `/research/ecosystems/?page=1&page_size=1` (403 = scope not granted, generic 401,
429/network as for the other datasets); with a valid token but no verified records it shows "Access confirmed, but no
verified ecosystem records are currently available." and the download stays disabled. The download walks
`?page_size=100` through the same safe-pagination code and saves
`{"dataset": "ecosystems", "exported_at", "count", "results": [...]}` as `puerto-princesa-ecosystems-YYYY-MM-DD.json`,
with the R7B records **exactly as returned** (API order; no recalculation, unit conversion, percentages, latest flag or
provenance). The same blocking consistency checks apply, plus a structural guard (`record_kind` is `baseline` or
`monitoring`, a nullable string `observation_date`, a finite numeric `area_value`, string `area_unit`/`verified_at`/
`ecosystem_type`, and an `mpa` with `id`, `name`, `mpa_type` and a boolean `research_mpa_available`); a page that fails it
aborts the download.

**Semantics shown to researchers.** Only **verified** records are available. `area_value` is a *recorded* ecosystem area
for that single baseline or monitoring record - not a GIS-calculated MPA area, not a legal declared area, not a
percentage, and not additive. No source/provenance information is exposed. Researchers see the note: "Ecosystem areas are
recorded values from verified baseline or monitoring records. They are not GIS-calculated MPA areas, legal declared areas or
percentages."

## Incident statistics (R8A) - backend; the portal integration is R8B (below)

`GET /api/v1/research/incident-statistics/` (`incident-stats:read`, read-only, same headers, throttling, access logging
and generic 401 as the other datasets; logged `result_count` = rows on the page). **Aggregates only**: no raw incident,
no incident id, no coordinates, no free text, no people, no analysis output, no attachments, no detail route and no
filters (links keep only `page`/`page_size`). Migration 014 only adds the sixth value to the four scope CHECKs.

Row shape (one row per MPA and reporting year; order: year descending, MPA name, MPA id):

```json
{"id": "<mpa_uuid>-<year>", "mpa": {"id", "name", "mpa_type", "research_mpa_available"}, "year": 2026,
 "total_incidents": 7, "breakdowns_suppressed": false,
 "by_severity": [{"severity": "low|medium|high|critical|unspecified", "count": 0}],
 "by_resolution": {"resolved": 0, "unresolved": 0, "archived": 0}}
```

`id` is a synthetic row key, **not** an incident id. `by_severity` always lists the four severities then `unspecified`
(zero-filled, so the counts sum to `total_incidents`); `by_resolution` always sums to `total_incidents`.

**What is counted.** Incidents with `review_status = approved`, any operational status (`Open`, `Investigating`,
`Resolved`, `Archived`), assigned to an MPA that is not genuinely deleted. Drafts, pending and returned reports are never
counted; unassigned incidents are omitted. An approved incident that is later archived **stays** in the historical
statistics (`Archived` is only a terminal Admin-set operational status). Archived/inactive MPAs are kept, with
`research_mpa_available: false` (same meaning as in the other datasets).

**Reporting year.** The calendar year of `reported_at` in `Asia/Manila`. It is the year the incident was *reported*, not
necessarily the year it occurred (`occurred_at` is optional and not used).

**Resolution is current status.** `resolved` = `Resolved`; `unresolved` = `Open` or `Investigating`; `archived` =
`Archived` (never counted as resolved). It reflects each incident's status **at request time**, not at report time, so a
row's split can change as incidents progress.

**Small counts.** If a row's `total_incidents` is below `RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT` (default 5, integer >= 1),
both breakdowns are `null` and `breakdowns_suppressed` is `true` (all-or-nothing, so nothing can be recovered by
subtraction); the total is always shown. This minimum bucket size reduces the risk that a small cell identifies an
individual incident. It is a project policy choice, not a cited external standard.

**Not available (limitations).** No category/cause statistics: `violation_type` is free text with no taxonomy and there is
no cause field, so none is derived (a structured incident category would need a separate future domain phase). Priority,
report source, location certainty and the rule-based incident analysis are not exposed.

**Interpretation caveat.** Incident statistics are observational indicators. They are **not** measures of ordinance
effectiveness or compliance: counts can reflect actual incidence, patrol/enforcement intensity, reporting behaviour and
monitoring coverage. The API provides no effectiveness or compliance score and no causal claim, and does not duplicate
MPA-to-ordinance links; researchers combine it with the other Research datasets themselves.

### Incident Statistics in the portal (R8B) - frontend only, no backend change

Incident Statistics (`incident-stats:read`, JSON) is the sixth entry of the portal catalog (`src/app/lib/researchDatasets.ts`),
so the request form, the data-page selector and the downloader pick it up; the "coming soon" list stays empty. The portal's
downloadable datasets are: **MPA Records, Spatial Boundaries, Ordinances, Effectiveness Assessments, Ecosystems and Incident
Statistics**. There is no raw Field Incidents dataset and no `incidents:read` scope. A request for Incident Statistics only
sends exactly `["incident-stats:read"]`.

"Check access" is one real call to `/research/incident-statistics/?page=1&page_size=1` (403 = scope not granted, generic
401, 429/network as for the other datasets). It reports the API `count` ("Access confirmed. 1 incident statistic record
available." / "N incident statistic records available."); with a valid token but no rows it shows "Access confirmed, but no
research-visible incident statistics are currently available." and the download stays disabled. The download walks
`?page_size=100` through the same safe-pagination code and saves
`{"dataset": "incident-statistics", "exported_at", "count", "results": [...]}` as
`puerto-princesa-incident-statistics-YYYY-MM-DD.json`, with the R8A rows **exactly as returned** (API order; no recalculation,
sorting, merging of years or MPAs, or added fields).

**Aggregate-only, as served by R8A.** Rows are yearly counts per MPA from **approved** incident reports (reporting year =
`reported_at` in `Asia/Manila`); approved incidents that were later archived remain counted. Individual reports, exact
locations, identities and free-text details are never part of the data. There is no category or cause breakdown (the domain
has no structured taxonomy yet). Breakdowns are `by_severity` (low, medium, high, critical, unspecified) and `by_resolution`
(resolved, unresolved, archived, using each incident's *current* status).

**Suppression is owned by the backend.** When the API suppresses a row (`breakdowns_suppressed: true`) it sends
`by_severity: null` and `by_resolution: null`; the export keeps exactly that. The portal never reconstructs hidden values,
never knows the threshold, and never decides whether a row should be suppressed.

**Structural guard** (`isIncidentStatisticsRecord`, also applied to the access-check page and to every download page; a
failing row aborts the whole download and no file is produced): string `id`; an `mpa` with string `id`/`name`/`mpa_type`
and boolean `research_mpa_available`; integer `year`; integer `total_incidents` >= 0; boolean `breakdowns_suppressed`;
`by_severity` is `null` or exactly five entries (`low`, `medium`, `high`, `critical`, `unspecified`, each once, integer count
>= 0); `by_resolution` is `null` or integer `resolved`/`unresolved`/`archived` >= 0; and the flag agrees with the breakdowns
(`true` means both null, `false` means both present). It deliberately does **not** check the numeric threshold, that counts
sum to `total_incidents`, the year, or the MPA availability: those are backend semantics.

**Shown to researchers:** "Incident Statistics provides aggregated yearly counts from approved incident reports. It does not
expose individual reports, exact locations, identities or free-text incident details. Incident statistics are observational
indicators, not direct measures of ordinance effectiveness or compliance, and should not be interpreted by themselves as
proof that an ordinance is effective or ineffective. Counts may also reflect patrol intensity, reporting behaviour and
monitoring coverage."

## Excel exports and "All available datasets" (R9) - frontend only, no API change

The Research API still serves only JSON/GeoJSON; **nothing in the backend changed**. The Researcher Portal now turns the
already-authorized, already-validated API data into researcher-friendly files in the browser.

**Format per dataset** (a *Format* select under *Dataset*; the first option is the default):

| Dataset | Formats |
|---|---|
| MPA Records, Ordinances, Effectiveness Assessments, Ecosystems, Incident Statistics | **Excel (.xlsx)** (default), JSON |
| Spatial Boundaries | **GeoJSON** (default, the only geometry-preserving export), Excel - attributes only (no geometry) |

Existing JSON/GeoJSON downloads, envelopes and file names are unchanged (`puerto-princesa-<name>-YYYY-MM-DD.json|geojson`);
Excel files are `puerto-princesa-<name>-YYYY-MM-DD.xlsx`. There is no CSV (multi-sheet relational data does not fit it, and
CSV cannot carry text starting with `=`, `+`, `-` or `@` without altering it) and no PDF (a later "Research Summary Report"
feature, see below).

**Workbook design.** Each workbook has static column specs (only fields of the published Research contract are exported),
child sheets related to their parent through a stable id column, and a final **About** sheet (dataset, export time, record
count, source, description, caveats). Values are exactly what the API returned: nothing is recalculated, rounded, converted,
merged or re-sorted. Empty cell = the API returned no value. Dates/datetimes are ISO-8601 **text** exactly as returned.
Ids, codes and ordinance numbers are text cells (no scientific notation, no lost leading zeros); numbers are numeric cells;
booleans are boolean cells.

- *(Sheet and column layout below was reworked in R10; see "Research data contract cleanup (R10)".)*
- **MPA Records:** `MPAs`.
- **Ordinances:** `Ordinances`, `Dates`, `Linked MPAs`, `Declared Areas`, `Rules`, `Relationships`, `Source Documents`.
- **Effectiveness Assessments:** `Assessments`, `Level Scores` (long form: level, score, threshold satisfied), `Focus Scores`
  (actual, max, percentage and item codes as given), `Responses` (all of them). The
  values are the backend-provided reviewed MEAT result.
- **Ecosystems:** `Ecosystem Records` (recorded area and unit exactly as stored).
- **Incident Statistics:** `Incident Statistics`, `Severity Breakdown`, `Resolution Breakdown`. The breakdown sheets contain
  rows **only for statistics that were not suppressed**; a suppressed row (`breakdowns_suppressed` TRUE) has no rows there and
  its breakdowns are never reconstructed. The observational-indicator caveat is in About.
- **Spatial Boundaries (Excel):** `Boundary Components` - one row per component with the scalar feature properties only.
  **It contains no geometry and is not usable in GIS**; About says so and points to the GeoJSON file.

**All available datasets (ZIP).** A page choice (not a catalog dataset; the request form is unchanged). It builds
`puerto-princesa-research-data-YYYY-MM-DD.zip`:

```
manifest.json
mpa-records/{mpa-records.xlsx, mpa-records.json}
spatial-boundaries/{spatial-boundaries-attributes.xlsx, spatial-boundaries.geojson}
ordinances/{ordinances.xlsx, ordinances.json}
effectiveness-assessments/{effectiveness-assessments.xlsx, effectiveness-assessments.json}
ecosystems/{ecosystems.xlsx, ecosystems.json}
incident-statistics/{incident-statistics.xlsx, incident-statistics.json}
```

Each included dataset contributes its Excel workbook **and** the canonical JSON/GeoJSON (the lossless source). Entry names come
from a fixed constant map and are validated; no API text ever reaches a path.

*Which datasets are included.* The portal never decodes the token. It runs the six existing 1-row access checks (the same
call as "Check access"): `403` -> the dataset is skipped (listed as `not_included`); a dataset with records -> `included`;
a readable dataset with zero records -> `empty` (listed in the manifest, **no files**). `401`, `429`, a server error, a
network failure, a malformed/inconsistent response, or **any later failure of an included dataset** (including a `401`/`403`
after discovery) aborts the **whole** package: nothing is saved. If **all six** return `403` no file is produced and the
usual no-access message is shown. If at least one dataset is authorized a package is produced even when every authorized
dataset is empty (then the ZIP contains `manifest.json` only, a record that the datasets were empty at export time).

*Manifest.* `{package, manifest_version, exported_at, source, datasets: [{id, label, status: included|empty|not_included,
record_count, files: [{path, format}], note}]}`, always listing all six datasets in catalog order. It never contains the
token, scope names, credential/user ids or workflow information.

**Size and memory limits.** The existing limits are unchanged and not raised: per-dataset page cap, per-dataset serialized
cap (`MAX_RESEARCH_EXPORT_CHARS`), and the fetched-JSON character budget is **shared** across the datasets of a package so a
package never fetches more JSON than one download may. A separate **binary budget** (`MAX_RESEARCH_PACKAGE_BYTES`, 256 MiB)
bounds the running sum of generated file bytes (JSON + workbooks + manifest) and the final archive; exceeding it fails the
export before anything is saved. Excel's own limits also fail the workbook (never truncating): 1,048,575 data rows per
sheet, 32,767 characters per cell, and a total-cell cap. Datasets are fetched and converted one at a time and the ZIP/Blob
is created only after everything succeeded.

**Formula injection.** Cells are always written as explicit string cells, never as formulas (`<f>` is never emitted).
Strings starting with `=`, `+`, `-`, `@`, TAB or CR (also after leading whitespace) additionally get Excel's *quote prefix*
text style, so spreadsheet software keeps them as text even when edited. The visible text is not altered. XML-illegal control
characters are replaced with U+FFFD in the workbook only (counted in About); JSON is untouched.

**Security.** Unchanged: the token is memory-only and is sent only as the Bearer header of Research API requests
(`cache: no-store`, `credentials: omit`, `referrerPolicy: no-referrer`, `redirect: error`, validated next links), never in a
URL, storage, cookie, console, file, workbook, manifest or ZIP entry name. No privacy rules changed: no incident ids,
locations, narratives or identities; no ecosystem provenance; no evaluator/reviewer identities; no extra spatial provenance.

**Implementation.** `fflate` (pinned, MIT, no dependencies; already a transitive dependency of `jspdf`) provides ZIP; a small
in-repo writer (`src/app/lib/researchXlsx.ts`) produces the workbooks (string/number/boolean cells, a bold header, a frozen
header row, column widths; no formulas, merged cells, charts, macros or other advanced features). If it ever proves
unreliable it should be replaced by a maintained XLSX library rather than extended.

**Future (not implemented): Research Summary Report (PDF).** Formatted summary tables, charts, dataset descriptions and a
per-MPA report. PDF is for reading, not a replacement for the Excel/JSON/GeoJSON data exports.

## Research data contract cleanup (R10)

A usability correction of the Research data after real portal testing. **No migration, no schema change, no change to
operational/Admin ordinance behaviour, and no backend section data was deleted or altered.**

**Ordinances: `sections` are no longer part of the Research contract.** The backend still keeps its ordinance section tables
and data (admin endpoints and the corrections service are untouched), but current ordinance entry no longer creates sections,
so legacy ordinances (e.g. 325, 12 sections) and new ones (e.g. 345, none) would look inconsistent to researchers. The Research
Ordinance response therefore has **no `sections` array and no `rules[].section_id`** (an orphan uuid once sections are gone).
Traceability stays through `source_document_id` + `source_page`. **This is an intentional change of the Ordinance JSON bytes.**
`source_documents[]` is built from the authoritative direct ordinance-to-document relationship (every document the ordinance
owns, cited or not), so hiding sections can never hide a source document; citations by dates, rules, declared areas and
relationships remain as `source_document_id`. The Research API and portal expose source-document **metadata only** (`document_type`, `page_count`,
`verification_status`); there is **no researcher download of the actual ordinance file** and no storage path or key is exposed.
For the complete legal text, refer to the ordinance's source document held by the system owner; the Research dataset is the
structured record (a future "source document access" feature would be a separate phase).

**Ordinances: `component_name` added (additive).** `declared_areas[]` and `rules[]` now carry `component_name` next to
`component_id`, under the same visibility rule (component active and its MPA currently in the Research MPA dataset; otherwise
both are null). It is a plain label: no type, no geometry.

**MPA Records: `boundary` summary added (additive).**
```json
"boundary": {"available": true, "calculated_area_ha": 21.8297, "component_count": 1}
```
It is derived with the **same strict rules as Spatial Boundaries** (component active; boundary version `current` **and**
`verified`; geometry present, non-empty and valid; orphans dropped) and never falls back to draft, pending, rejected, historical
or legacy geometry.
- `available`: at least one eligible component exists (the MPA appears in the Spatial dataset). No eligible boundary ->
  `{"available": false, "calculated_area_ha": null, "component_count": 0}`.
- `calculated_area_ha`: exactly the Spatial API's `extent_area_ha` (area of the union of the **top-level** components); **null**
  when the top-level hierarchy is incomplete, so a partial union is never shown as the MPA area.
- `component_count`: the number of features the Spatial GeoJSON returns for this MPA (all levels).
- **Declared and calculated areas are different measures:** `declared_area_ha` (as recorded on the MPA record) is never merged
  with or overwritten by `boundary.calculated_area_ha` (GIS). Example: Lacson Reef has declared 70 ha and a calculated
  boundary of 21.8297 ha; neither corrects the other.
- No coordinates, extents, version ids, dates or centroid are copied into MPA Records: full geometry exists **only** in Spatial
  Boundaries (GeoJSON is the canonical geometry representation). A centroid was deliberately not added: it is ambiguous for
  multipart MPAs and easily mistaken for the MPA location or boundary.

**Identifier audit (what stays in JSON).** Stable ids that link records stay: MPA `id` (joins every dataset), ordinance `id`,
`source_documents[].id` and `*.source_document_id` (which document backs a fact), `component_id` (joins Spatial), effectiveness /
ecosystem / incident-statistics `id` and `mpa.id`, and the Spatial ids and `boundary_version_id` (Spatial contract unchanged).
Nested row ids (dates, declared areas, rules, relationships) stay as harmless stable row identifiers. Removed: `sections` and
`rules[].section_id`.

**Excel: a researcher view, not a database dump.** The Excel projection no longer mirrors JSON field-for-field. Columns use
readable Title Case labels and **natural keys** instead of uuid joins: child sheets repeat the parent's natural identifiers
(Ordinance Number and Title; MPA Name and Assessment Date; MPA Name and Year), MPAs are shown by name, components and parent
components by name, and ordinance source documents by document type with the source page. Each sheet keeps **one** trailing
technical column - `Reference ID` (the JSON `id`) on primary sheets, `<Parent> Reference ID` on child sheets - because MPA
names, ordinance numbers and (MPA, date) pairs are not guaranteed unique by the schema. No other uuid appears. Layouts:
- **MPAs:** MPA Name, Short Name, Type, Sitio, Barangay, Municipality, Province, Location Description, Status, Date
  Established, **Declared Legal Area (ha)**, **Verified Boundary Available**, **Calculated GIS Area (ha)**, **Boundary
  Components**, Public Description, Public History, Record Last Updated, Reference ID. About states the workbook has no
  coordinates and that the Spatial GeoJSON is canonical.
- **Ordinances** (no Sections sheet): Ordinances; Dates; Linked MPAs; Declared Areas (Component by name); Rules (Component by
  name, Source Document type, Source Page); Relationships (this and the related ordinance by number and title); Source Documents.
- **Effectiveness:** Assessments; Level Scores; Focus Scores; Responses - child rows carry MPA Name and Assessment Date.
- **Ecosystems:** MPA Name, MPA Type, Ecosystem Type, Record Kind, Observation Date, Recorded Area, Area Unit, Verified At, ...
- **Incident Statistics:** MPA Name, Year, Total Incidents, Breakdowns Suppressed; breakdown sheets only for unsuppressed rows.
- **Spatial (attributes only):** MPA Name, Component Name, Component Type, Parent Component, Top-Level Component, areas, Effective
  Date, Component Reference ID; no geometry and no `boundary_version_id`.
Booleans stay boolean cells, dates stay ISO text, nothing is recalculated or invented, and the formula-injection protection is
unchanged. The All-datasets ZIP simply contains these cleaned files (the manifest shape is unchanged); polygon coordinates
appear only in the Spatial GeoJSON file.

## Dataset + target grants (Phase 2C-B) - storage only, no API change

Migration `016_research_access_targets.sql` adds two-dimensional storage: Dimension A is the dataset (one existing scope) and Dimension B
is the target records. **Requested** access and **approved** access are stored separately; a request never authorizes anything.

| Table | Holds |
|---|---|
| `research_access_request_items` | One row per requested dataset: `target_mode` (`selected` / `assisted` / `all`), the researcher's `assisted_description`, the per-dataset `decision`, and the Admin's internal `resolution_note`. |
| `research_access_request_item_targets` | Requested records (`mpa_id` or `ordinance_id`, matching the dataset's target kind). `origin` is `researcher` (picked) or `admin_resolution` (matched by an Admin from the description, with `resolved_by` and `resolved_at`). |
| `research_access_grants` | Approved access. `request_id` NULL means a direct Admin issue. `researcher_confirmation` is `not_required`, or `pending` then `accepted`/`declined` when Admin-matched targets exist. Grants can be revoked. |
| `research_access_grant_items` | One approved dataset per grant item: `selected` or `all` (an `all` item uses live eligibility). Linked to its source request item. Only the revoke columns can change. |
| `research_access_grant_item_targets` | Approved records. `origin` is `researcher` / `admin_resolution` (each a copy of an exact requested row), `admin_narrowed_all` (narrowing of an `all` request) or `admin_issued` (direct grant). |

**Credentials.** Every credential references a grant (`research_api_clients.grant_id`, NOT NULL and immutable):
- Rotation successors share their predecessor's grant.
- A claim attaches the request's grant.
- A direct issue creates a grant with no request.

**Rules the database enforces** (triggers, SQLSTATE class 23, so the application sees `IntegrityError`):
- A dataset can only take its own target kind (`ordinances:read` targets ordinances; the other five datasets target MPAs).
- One item per dataset per request or grant, and one grant item per request item.
- Approved datasets and targets are always within the request: no unrequested dataset, no widening of a selection, and an `assisted` or `selected` item can never become an `all` grant.
- Admin matches are allowed only on `assisted` items.
- What was requested is frozen once decided.
- A grant with Admin-matched targets needs researcher confirmation, and no credential can use a `pending` or `declined` grant, or a revoked grant.
- Admin-matched targets can only be added while confirmation is `pending`, so what is accepted is exactly what was previewed.
- Once any credential uses a grant, the grant cannot gain datasets or targets; access can then only shrink, by revocation.
- A credential's scopes must be unrevoked datasets of its grant and can never widen.
- Deferred, checked at COMMIT: a `selected` item or grant item has at least one target.

**Rules left to the services** (re-checked by the validation SQL):
- a `not_required` request grant must not gain targets between approval and claim (the database only freezes a grant once a credential uses it);
- the request status matches the item decisions;
- target eligibility and per-item limits;
- the legacy `requested_scopes`, `granted_scopes` and `scopes` arrays stay in sync.

**What changed in 2C-B.** The services only write `all` items:
- submission stores one item per scope;
- approval decides the items and creates the grant;
- rejection rejects every item;
- claim, issue and rotation use the grant. Rotation never carries over a revoked dataset.

Endpoints, payloads and responses are unchanged.

**Not yet in effect after 2C-B** (see the Phase 2C-C section below for what 2C-C turned on):
- `requested_token_lifetime_days`, `status_prefix` and `status_hash` are schema only (Phase 2C-D).
- No grant audit actions exist yet (Phase 2C-D).

**Existing data.** The migration backfill turns every historical scope into an explicit `all` item and aborts if any credential's access would change. See `016_research_access_targets_PROCEDURE.md` for applying it to the development database. It has not been applied.

**Later phases:**
- 2C-C: enforcement by target, `/research/access/`.
- 2C-D: selected and assisted requests, Admin matching, claim preview and confirmation, catalog, status lookup.
- 2C-E/F: the UI.

## Target enforcement (Phase 2C-C) - backend

Every research request is now checked on BOTH dimensions: the dataset (scope) AND the target records of that dataset.

**Principal (`authenticate_research_token`).** Two queries, no cache, so revocation takes effect immediately:
1. the credential joined to its grant;
2. the unrevoked grant items joined to their targets.

- A revoked grant, or one whose researcher confirmation is `pending` or `declined`, gives the same generic **401** as a revoked or expired credential.
- `principal.scopes` holds the *effective* datasets: the credential's own scopes intersected with the unrevoked grant items.
- Each effective dataset has a `TargetScope`: `all` (live eligibility) or `selected` ids. A revoked grant item leaves that dataset out (**403**).

**One chokepoint (`access_scope.py`).**
- `target_scope_for` fails closed (403) when a dataset has no grant.
- `restrict_queryset` applies a target set to querysets. The raw spatial SQL is restricted because its selectors only ever receive the MPA ids of the already-restricted queryset (bound as `uuid[]`). `sql_target_clause` is the parameterized equivalent for any future raw selector that starts from SQL; no current selector needs it.
- `parse_target_filter` validates `?mpa=` / `?ordinance=`, and `TargetScope.narrowed_to` intersects the filter with the grant, so a filter can only narrow.
- Every data view reads its target set through `ResearchAPIView.research_targets()`, and applies it on top of the unchanged eligibility selector, so a record must pass both.

**Declarations.**
- Every view that handles requests must declare `required_research_scope` and a matching `research_target_kind` (`mpa`, or `ordinance` for `ordinances:read`). Otherwise the class fails to load.
- The single exemption is `ResearchAccessSummaryView` (`research_scope_exempt = True`, `permission_classes = [IsResearchClient]`).
- `test_target_enforcement.DeclarationGuardTests` checks every route.

**Per dataset:**

| Dataset | Targeted by | List | Detail | Notes |
|---|---|---|---|---|
| `mpas:read` | `mpa_id` | `?mpa=` | `mpas/<id>/` | — |
| `spatial:read` | `mpa_id` | `mpas.geojson?mpa=` | `boundary/`, `boundary.geojson` | Uses the **spatial** grant, never the `mpas:read` one. `numberMatched` counts only granted MPAs. |
| `ordinances:read` | `ordinance_id` | `?ordinance=` | `ordinances/<id>/` | Nested MPAs and related ordinances remain labels only. |
| `ecosystems:read` | parent `mpa_id` | `?mpa=` | `ecosystems/<id>/` | — |
| `effectiveness:read` | parent `mpa_id` | `?mpa=` | `effectiveness-assessments/<id>/` | — |
| `incident-stats:read` | `mpa_id` | `?mpa=` | none | Restricted before grouping, so totals and suppression are unchanged. |

**Responses.**
- An out-of-grant, missing or ineligible detail returns the same `404 {"detail": "Not found."}`.
- A list filter outside the grant returns the same empty page as an unknown id.
- A malformed, repeated or wrong-kind filter returns 400, and the value is never echoed.
- Pagination links keep only `page`, `page_size` and the validated filter.
- The access log records `grant_item_id` and `target_filter_id`.

**`GET /api/v1/research/access/`** returns the caller's own effective access:
- `credential`: name, organization, token prefix and expiry;
- `datasets`: scope, target kind, target mode and filter name. `selected` datasets list their granted ids with `label` and `currently_available`; when a record is unavailable, its label is withheld and no reason is given. `all` datasets list no records;
- `limits`: rate and page sizes.

It never returns the token, the digest, Admin notes, other credentials' data, or records outside the grant.

**Later phases.** 2C-D (below) added requests, matching, the catalog and status lookup. 2C-E/F: the UI, including switching the portal's download page to `/research/access/`.

## Requests, Admin decisions and grant lifecycle (Phase 2C-D) - backend

**Researcher submission** (`POST /api/v1/public/research-access/requests/`). The body takes `items[]`, one per dataset:

| `target_mode` | `target_ids` | `description` |
|---|---|---|
| `selected` | 1 to 100 ids, no duplicates | — |
| `assisted` | 0 to 100 of the researcher's own picks | required, at most 1000 characters |
| `all` | none | — |

**Validation:**
- The whole payload is validated before anything is written.
- Directly selected ids must be in the **public catalog** for that dataset. The form is therefore never an existence oracle; unlisted records are requested as `assisted`.
- Error messages name the item (`items[1].target_ids`), never the record.

**Other fields and the response:**
- `requested_token_lifetime_days` is advisory, one of 1, 3, 7, 14 or 30 days. The Admin decides the actual lifetime.
- The response adds `reference` (the request id) and a one-time `status_code` (`ppcs_…`). Only its prefix and keyed HMAC digest are stored, under a separate domain label.

**Public catalog** (`GET …/catalog/`, 60/min per IP, `no-store`):
- Without `?dataset=`, it returns the dataset definitions, including whether direct selection is available.
- With `?dataset=&search=&page=`, it returns entries with no counts.
- MPAs are exactly the public-map MPAs (`id`, `name`, `mpa_type`, `barangay`) and require `researchCatalog.listMpas` and `publicMap.showMpaInformation`.
- Ordinances (`id`, `ordinance_number`, `title`) are listed only when an Admin enables `researchCatalog.listOrdinances` **and** `publicMap.showOrdinanceInformation`. Off by default.
- A disabled catalog or listing returns 404.
- The `researchCatalog` switches live in the existing system settings. They are Admin-only, audited and never in the public settings. A save that omits the section keeps the stored values; this includes the old frontend's "reset to defaults".

**Admin target search** (`GET /api/v1/admin/research-targets/?dataset=&search=&linked_mpa=`, `IsAdmin`):
- Uses research eligibility, so it can include research-eligible MPAs that aren't on the public map.
- `linked_mpa` finds the ordinances linked to an MPA.

**Admin approval** (`POST /api/v1/admin/research-access-requests/<id>/approve/`) takes `items[]`. Every requested dataset must be decided:

| Requested as | Admin may |
|---|---|
| `selected` | Keep a subset of the researcher's ids |
| `all` | Keep `all`, or narrow to explicit eligible ids (`admin_narrowed_all`) |
| `assisted` | Keep the researcher's picks and/or add `matched_target_ids` (`admin_resolution`), which requires a `resolution_note` |

The single-request Admin payloads (detail, approve, reject, re-issue) include `items` (descriptions, notes, labelled targets with origin and current availability) and `grant`. The list stays a constant number of bulk queries and omits them.

**Approval rules:**
- Nothing ever widens a request.
- An assisted dataset never becomes `all`.
- Approving nothing gives 400, so use reject instead.
- One transaction, under the request row lock, writes: matches and decisions, the request, the **complete** grant, then the claim.
- Migration 016 freezes a grant's contents as soon as a claim exists for its request, so nothing can be appended after approval, even before redemption.
- Matched records make the grant `pending` researcher confirmation, and the approval email says so.

**Claim** (all with the one-time claim secret in the POST body; a request reference alone gets nothing):

| Endpoint | Behaviour |
|---|---|
| `claims/preview/` (30/hour) | Read-only. Returns datasets and records labelled `selected_by_you`, `matched_by_admin` or `chosen_by_admin`, plus `confirmation_required`. |
| `claims/redeem/` | Takes an optional `accept_matched_targets`. A pending grant without `true` returns `400 confirmation_required` and the claim stays usable. With `true`, the acceptance and the credential are written in one transaction. |
| `claims/decline/` | Sets the grant to `declined`, revokes it, invalidates every live claim and notifies Admins in-app. Re-issuing a claim is then refused (409). A non-pending grant returns `409 nothing_to_decline`. |

Every other failure gives the same generic `400 claim_invalid`.

**Status** (`POST …/requests/status/` with `{reference, status_code}`, 20/hour):
- Returns the status, per-dataset decisions, the confirmation state, whether the request was claimed, and the next step.
- Never returns Admin notes, reviewer identity, records or secrets.
- Every mismatch gives a generic 404.

**Direct issue** (`POST /api/v1/admin/research-api-clients/`):
- `items[]` with `selected` (`admin_issued` targets, research-eligible ids) or `all`, or the legacy `scopes`. Exactly one of the two.
- The detail and issue responses include the `grant`.

**Rotation** keeps the same grant and is refused (409) if the grant is revoked.

**Grant-item revocation** (`POST /api/v1/admin/research-grants/<grant>/items/<item>/revoke/ {reason}`):
- Takes effect on the next research request, and the row is kept.
- Returns 404 when the item isn't in that grant, and 409 when already revoked.

**Audit actions:** `research_grant_created`, `research_access_request_partially_approved`, `research_access_targets_matched`, `research_access_matches_accepted`, `research_access_matches_declined`, `research_grant_item_revoked`. Their metadata holds counts and modes only: no record ids, descriptions, notes or secrets.

**Legacy compatibility (until Phase 2C-E ships):**

| Legacy payload | Interpreted as |
|---|---|
| `requested_scopes` | explicit `all` items |
| `granted_scopes` | each listed dataset approved exactly as requested; refused for a description-only assisted item |
| `scopes` (direct issue) | `all` items |

- Sending both formats returns 400.
- The legacy forms can be removed once the 2C-E frontend sends `items` everywhere and no client older than 2C-E is deployed. Removing them means deleting the legacy branches in `request_items.parse_*`, `create_access_request`, `approve_access_request` and `issue_research_client`, along with their tests.
