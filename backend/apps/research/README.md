# Research Data Access API — Phases R1–R3 and R4A

Status: **R1 credential/authentication/scope/rate-limit/access-log foundation,
R2 Admin credential management (API + UI), R3 first datasets (MPA metadata
and strict Current+Verified spatial boundaries, incl. GeoJSON), and R4A
access-request/claim domain layer (schema + services only) implemented.**
Ordinance, MEAT/effectiveness, ecosystem, and incident data are **not**
available to research clients. **R4A has no HTTP endpoint, UI, or email yet.**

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
| `ordinances:read` | Registered ordinances, sections, rules, relationships, MPA links |
| `ecosystems:read` | **Defined but must not be served** until ecosystem records have a real verification/release rule (current records include `status = 'SIMULATED'` and there is no review lifecycle). |
| `effectiveness:read` | Phase 5: **reviewed** MEAT assessments only; evaluator and reviewer user identities are **not** exposed by default. |

`incidents:read` is intentionally not defined.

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
`source_checked`, `coordinate_source`, source ordinance links (Phase 4),
`legacy_mpa_id`, archive metadata, draft/pending history, approvals, audit data.

## Access requests and one-time claims (R4A — domain layer only)

Implemented as schema (`database/migrations/012_research_access_requests.sql`,
`research_access_requests`, `research_api_claims`) and services
(`apps/research/access_requests.py`). **No HTTP endpoint, UI, or email exists
yet (Phase R4B);** nothing here is reachable from the API.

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
- **Not provided in R4A:** public submission endpoint and its throttling, Admin
  review UI, email delivery of the claim, retention/erasure policy for requester
  personal data.

## Not yet implemented

- **R4B:** public request/claim endpoints (with per-IP throttling) and the Admin
  review UI.
- **R5+:** ordinance endpoints, reviewed MEAT effectiveness (no evaluator/reviewer
  identities), ecosystems (withheld until a verification rule exists),
  access-log retention policy, OpenAPI docs, client usage examples. Metadata
  editing (name/contact/purpose) is intentionally not provided; rotate or reissue instead.
