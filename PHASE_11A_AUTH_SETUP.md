# Phase 11A frontend authentication, Phase 11B MPA reads, Phase 11C spatial reads, Phase 11D ordinance reads, and Phase 11E approvals

## Local setup

Copy `.env.example` to `.env.local` and set `VITE_API_BASE_URL` to the Django API
root, including `/api/v1` (for example, `http://127.0.0.1:8000/api/v1`). Restart
the Vite development server after changing the value. The frontend defaults to
that local API URL when the variable is unset.

The backend must be running and have an active Admin or Staff account before
sign-in can succeed. Login uses `POST /auth/login/`, session restoration uses
`POST /auth/refresh/` followed by `GET /auth/me/`, and sign-out calls
`POST /auth/logout/`.

## Token storage limitation

The access token is held in JavaScript memory and is lost on reload. The
rotating refresh token is stored in `sessionStorage` so the session can be
restored in the same tab. `sessionStorage` is still readable by JavaScript in
the page and is therefore exposed if an XSS vulnerability is present; it is not
equivalent to an HttpOnly, Secure, SameSite cookie. A server-managed secure
cookie is a future option, but is not part of this phase.

## Phase 11B MPA read status

Authenticated MPA list and detail reads now use the backend endpoints
`GET /mpas/` and `GET /mpas/{id}/`. The frontend follows all result pages,
passes supported filters, preserves backend UUIDs and lifecycle fields, and
surfaces loading, retryable errors, and empty results without falling back to
local or mock MPA metadata.

`mpa_geometry_store` remains for public-map compatibility and local prototype
write/approval transaction workflows only. The authenticated operational MPA
list does not include local-only records or use local metadata as a fallback.
MPA metadata create/edit is now enabled for Admins through the Phase 12A
backend commands. Archive/reactivate requests, spatial edits, boundary
submissions, and hard deletion remain governed by their existing workflows and
are not enabled by these metadata commands.

## Phase 11C authenticated spatial read status

Authenticated component and boundary reads now use:

- `GET /mpas/{mpaId}/components/`
- `GET /components/{componentId}/`
- `GET /components/{componentId}/current-boundary/`
- `GET /components/{componentId}/boundaries/`
- `GET /boundaries/{boundaryVersionId}/`

The frontend follows paginated component/history responses, keeps backend
component/version IDs and parent IDs, and maps GeoJSON without changing
longitude/latitude order, MultiPolygon members, or interior rings. A missing
current-boundary response remains unavailable; authenticated spatial views do
not fall back to `mpa_geometry_store`. Component lifecycle, boundary lifecycle,
and nullable verification state remain separate.

The authenticated map and Map Editor read-only view use these backend
components/current boundaries. Boundary history and version detail are fetched
when a component is selected. Spatial writes and approval actions remain
deferred. Anonymous/public map sourcing is unchanged and does not use these
operational endpoints.

Migration checkpoints: 11A authentication, 11B MPA metadata reads, 11C
authenticated spatial reads, 11D authenticated ordinance/legal reads, and 11E
approval requests/decisions are backend-authoritative.

## Phase 11D authenticated ordinance read status

Authenticated ordinance and legal reads use the Django API:

- `GET /ordinances/` (including supported `search`, `legal_status`,
  `lifecycle_status`, and `mpa_id` filters)
- `GET /ordinances/{id}/`
- `GET /ordinances/{id}/relationships/`
- `GET /ordinances/{id}/rules/` (including exact
  `spatial_component_id` filtering)

The authenticated Ordinances repository, dashboard ordinance total, Reports
legal data, and authenticated map legal details use the in-memory
`OrdinanceContext`. MPA associations come from the backend `mpa_id` list filter;
the ordinance detail response includes linked MPAs and the backend-computed
legal-resolution map. The frontend does not choose a current ordinance or
reimplement amendment/repeal/replacement resolution. Legal status and
administrative lifecycle remain separate fields.

The client follows paginated reads and surfaces loading, empty, not-found, and
error states. Authenticated reads do not fall back to `mpa_ordinances` or
`ordinance_relationships`. Component rules are limited to MPA-wide rules and the exact selected
component; no parent/child rule inheritance is inferred. Ordinance writes
are now available to Admins through the Phase 12D backend commands described
below. The legacy public map continues to use its existing local compatibility
data and was not migrated in Phase 11D. The authenticated Ordinances page does
not use browser-local ordinance request collections.

## Phase 11E approval workflow status

The authenticated frontend approval queue, Staff request history, submission
and decisions use the backend `ApprovalRequest` collection:

- `GET /approvals/` and `GET /approvals/{id}/`
- `POST /approvals/`
- `POST /approvals/{id}/approve/`
- `POST /approvals/{id}/reject/`

`ApprovalContext` owns the fetched request collection used by the Admin queue,
sidebar badge, dashboard Quick Stats, and Staff request tracking. The shared
pending selectors drive the queue total, category counts, and default pending
list. Backend errors are shown as unavailable rather than an empty queue.
Staff visibility is enforced by backend requester scoping; the frontend does
not filter the Admin queue by requester.

Submission is limited to the supported backend pairs:
`mpa_boundary/update`, `mpa/archive`, `mpa/reactivate`,
`mpa_component/retire`, and `mpa_component/reactivate`. Archive/retire reasons
are required by the backend. Decisions are sent only to backend endpoints;
the server remains responsible for authorization, self-review protection,
stale-request conflicts, and transaction semantics. Detail responses include
the proposed payload and available previous/approved snapshots for review.
Legacy ordinance approval rows remain visible but are not actionable because
the backend transaction workflow does not support them.

The current editor cannot create a backend boundary version. Therefore it
does not submit its local boundary-version IDs/geometry, create local approval
requests, or present a local success result. Boundary submissions remain
unavailable until the frontend can persist a version through a supported
backend API. MPA archive/reactivation requests use the backend; permanent
deletion remains unavailable because there is no supported backend workflow.

Existing local keys such as `mpa_pending`, `mpa_boundary_pending`, and
`mpa_ordinance_requests` are not merged into or used as approval authority.
Stale values are preserved rather than globally deleted.

## Remaining browser-local prototype data

Authentication authority is backend-derived; the following domain and UI
features remain browser-local in this phase:

- MPA public compatibility and deferred write workflows:
  `mpa_geometry_store` (public-map compatibility/local prototype only; not
  authenticated spatial-read or approval authority), `mpa_records`,
  `mpa_draft_store`, and legacy approval values in `mpa_pending` and
  `mpa_boundary_pending` (preserved but ignored).
- Public-map ordinance compatibility:
  `mpa_ordinances`, legacy `mpa_ordinance_requests`, and
  `ordinance_relationships` remain available only to legacy/public
  compatibility surfaces. Authenticated ordinance reads and writes use the
  backend collection and do not fall back to these keys.
- Assessments and operations: `mpa_meat_assessments`,
  `mpa_effectiveness_assessments`, `field_incidents`,
  `mpa_staff_notifications`.
- Other prototype data: `citizen_reports`, `mpa_audit_logs`,
  `mpa_system_settings`, and `mpa_user_directory`. The user directory is
  separate from authentication and does not create backend accounts.
- UI preference: `mpa_sidebar_collapsed`.

The legacy `mpa_user` authentication value is removed during application
startup and is no longer trusted. The refresh token is stored in
`sessionStorage` as `mpa_auth_refresh`; it is not a localStorage domain-data
key. Domain data migration, backend account creation/onboarding, password
reset, and real OTP flows are outside Phase 11A. The existing sign-up screen
remains a disconnected prototype; a user must have a backend-provisioned active
Admin or Staff account to sign in.

The remaining `mpa_geometry_store` references support the public/local
compatibility loader, legacy local data maintenance, and the prototype data
export screen; they are not a fallback for authenticated operational reads or
approval requests. The legacy editor write surface is gated by
`mpaWritesEnabled`; authenticated map/editor reads use the spatial
API/context.

## Phase 12A MPA metadata command status

Admins create MPA metadata with `POST /mpas/` and update it with
`PATCH /mpas/{id}/`. These commands persist only MPA metadata fields and return
the backend-generated UUID and authoritative record. The authenticated Map
Editor exposes a metadata-only dialog and refreshes the MPA collection after a
successful command; it does not call the legacy local `publishMpa` or
`updateMpaInStore` methods.

New MPA types are validated against the current whole-MPA classifications
(`locally-managed`, `nipas-seascape`, `marine sanctuary`, and `marine reserve`);
internal zone/component values are not accepted as new whole-MPA types. An
existing value outside that set can be preserved during other metadata edits,
but cannot be newly assigned.

Staff and anonymous users cannot create or update MPA metadata. The commands
do not accept lifecycle/system fields or geometry, create components, or write
ordinances. They are transactional with an audit record attributed to the
authenticated Admin. Archived MPA metadata must be reactivated through the
existing lifecycle workflow before it can be edited. Spatial, boundary, and
ordinance write migrations remain out of scope.

## Phase 12B spatial component command status

Spatial component metadata and hierarchy use the backend collection for both
reads and Admin writes. Admins create components with
`POST /mpas/{mpaId}/components/` and update metadata with
`PATCH /components/{componentId}/`; the frontend refreshes the backend component
list after successful commands. The server generates component UUIDs. Same-MPA
parent ownership, active parent eligibility, self-parenting, and cycles are
validated by the domain service; MPA ownership and lifecycle fields cannot be
changed through these commands.

Staff component create/update remains unavailable; Staff retire/reactivate
continues through the Phase 11E approval workflow. Archived MPAs and retired
components are read-only for metadata commands. Component creation does not
create a boundary version. Boundary geometry reads remain backend-authoritative,
and boundary-version writes are implemented in Phase 12C. Ordinance writes
are implemented in Phase 12D. No schema migration was added.

### Phase 12B completion audit

**Legacy component write path unreachable.** Both `/dashboard/map` and
`/dashboard/map/edit` are protected for Staff-or-Admin access. The editor's
`mpaWritesEnabled` value is hard-coded to `false` by `MpaProvider`; it is not
role-controlled or user-configurable. `MapEditor` returns the backend spatial
editor before rendering the legacy manual-entry editor. Admin component create
and edit controls call the spatial API commands and refresh through
`SpatialContext`; Staff can view components but cannot create or edit metadata.

`SpatialContext` requests component rows from the backend and projects that
collection over each backend MPA. It replaces the MPA's `spatialComponents`
array, including when the backend returns an empty list. Legacy
`mpa_geometry_store` component values remain available to the separate public
compatibility loader, but are not merged into authenticated component
hierarchies. `ManualMpaEntryForm` is mounted only in the old editor branch;
its component handlers mutate React draft state, and its save callbacks would
use local `MpaContext` persistence. That branch is unreachable from current
authenticated routes. `MpaContext`'s other prototype writer exports have no
active component-editor call sites. Component create/update API failures do
not fall back to local persistence.

The authenticated component source of truth is **READ = Django/PostgreSQL;
WRITE = Django/PostgreSQL**.

## Phase 12C boundary version command status

Authenticated Admin and Staff users can create persisted boundary drafts with
`POST /components/{componentId}/boundaries/`, update only draft versions with
`PATCH /boundaries/{boundaryVersionId}/`, and submit a persisted draft with
`POST /boundaries/{boundaryVersionId}/submit/`. The command accepts GeoJSON
Polygon or MultiPolygon in SRID 4326; Polygon input is stored as one
MultiPolygon, while polygon parts and interior rings are preserved. Draft
geometry is checked with the existing PostGIS revision, containment, and source
ordinance validation before persistence.

The authenticated spatial editor now exposes a GeoJSON-preserving draft
editor. Save and submit are separate actions. Submission changes a draft to
pending and invokes the existing typed `mpa_boundary/update` approval service
within the same transaction. The current version is never changed by a write
command; only the existing approval decision handler can promote a proposal.
Effective date, source ordinance, and declared area remain optional provenance
fields; declared area is not populated from GIS calculations. Boundary history
is refreshed after draft writes and submission, the current boundary is
refetched after submission, and the approval list is refreshed after submission.
No new localStorage authority or schema migration was introduced.

Database-backed service tests were added for save, draft-only update,
competing-pending rejection, rollback when request creation fails, and typed
approval submission. The frontend spatial API tests cover server-generated
version IDs, GeoJSON topology preservation, update payloads, and typed
submission responses.

## Phase 12D ordinance command status

Authenticated ordinance writes now use the same backend collection as the
Phase 11D read APIs. Admins can create and update ordinance metadata, associate
an ordinance with an MPA, update an existing association, create/update
sections, create/update rules, create/update legal relationships, and retire
or reactivate an ordinance. Staff retain read access and cannot see the
mutation controls. The routed authenticated Ordinances page mounts these
commands; it does not revive the legacy localStorage-backed page.

The backend generates ordinance and child-record IDs, validates MPA/component
scope and relationship direction, and records Admin-attributed audit events.
Legal status (`active`, `amended`, `replaced`, `repealed`) remains distinct
from administrative lifecycle (`active`, `retired`); retirement does not
rewrite legal status or infer legal relationships. Writes refresh backend
ordinance, relationship, rule, and affected MPA-resolution data while
preserving the active list filters. No optimistic localStorage writes or
fallbacks were added.

Association removal remains unavailable because the existing association
table has no removal lifecycle/history fields and its foreign-key policy
protects the relationship. Source-document upload, spatial-source provenance,
and richer document/page provenance remain deferred; commands do not invent
source documents or section references. No schema migration was added.

## Phase 12E ecosystem record command status

Authenticated ecosystem inventory reads use `GET /ecosystems/`; Admins create
records with `POST /mpas/{mpa_id}/ecosystems/` and update records with
`PATCH /ecosystems/{record_id}/`. Staff retain read access. Writes require an
explicit supported ecosystem type and record kind; monitoring observations
require an observation date. Legacy rows with a null record kind remain
identifiable as `Unknown / legacy` and are not reclassified during reads.
Admins may preserve that null kind when editing a legacy row or explicitly
classify it as baseline or monitoring.

Ecosystem Inventory, the Admin and Staff Dashboards, and Reports consume the
shared backend ecosystem-record context. Baseline summaries include only explicitly
classified baseline records with hectare units. Monitoring and legacy-unknown
rows remain in record history and exports but are not added to baseline totals.
Multiple baselines for the same MPA/ecosystem and non-hectare units are excluded
from hectare totals rather than guessed or double-counted. No observation dates
or monitoring rows are synthesized from baseline coverage.

Create/update commands are Admin-only because the existing metadata-command
policy is Admin-only and there is no ecosystem approval workflow. Commands
record actor-attributed audit events and do not alter the existing unmanaged
`ecosystem_records` schema; no database migration was added. The authenticated
ecosystem source of truth is **READ = Django/PostgreSQL; WRITE = Django/PostgreSQL**.

Phase 12F has not started. Any additional workflow or domain behavior not
implemented by these ecosystem read/write commands remains deferred; no
approval workflow or backend migration beyond this scope was introduced.
