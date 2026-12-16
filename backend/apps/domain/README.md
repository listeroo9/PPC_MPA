# Domain ORM mappings

The existing SQL schema is the storage authority:

- Base schema: `database/ppc_mpa_schema.sql`
- Ordered changes: `database/migrations/001` through `004`
- ORM mappings: unmanaged models in this package
- Business rules: reusable domain services
- Persistence and transactional workflows: future write services

Every mapped model uses `managed = False`, an explicit `db_table`, and the
existing SQL primary key. PostgreSQL enums are represented as Django text
choices for read-side clarity; they remain PostgreSQL-owned types. No
domain-table migrations should be generated or applied from Django.

## Geometry authority

`mpa_component_boundary_versions.geometry` is the authoritative future source
for stable-component boundary geometry. `mpa_spatial_components.boundary` is a
legacy compatibility column and `mpa_geometries` is retained MPA-level legacy
geometry/history; neither is the future authoritative component write target.
The partial unique index limiting each component to one current version and
other database constraints remain SQL-owned.

## Preserved semantics

- MPA archive fields and legacy `deleted_at` remain separate.
- Ordinance legal status and administrative lifecycle status remain separate;
  `is_active` is retained as a legacy compatibility flag.
- `ordinance_mpas` is modeled explicitly with its existing composite key.
- SQL composite foreign keys continue to enforce same-MPA parent/component and
  boundary-version/component pairs. A boundary version can have multiple
  supporting spatial sources; the source ordinance is not required to equal
  the version's revision ordinance.
- Scoped ordinance rules retain a nullable component FK: NULL is Entire MPA;
  a non-NULL reference is exact-component scope without parent/child inheritance.
- Ecosystem `record_kind` remains nullable for legacy data. `baseline` means
  declared/inventory coverage; `monitoring` means a dated observation. NULL is
  unclassified legacy data. No baseline inference or area aggregation occurs.
- Raw source text, projected X/Y, normalized coordinates, and Point geometry
  remain distinct. Nullable legacy point sequence numbers stay nullable.
- Approval request typed targets and typed results are distinct FKs. Generic
  legacy target identity and JSON snapshots remain present.
- FK deletion metadata mirrors SQL RESTRICT, SET NULL, and CASCADE behavior.

## Phase 10C-5 domain services

`apps.domain.services` provides structured validation issues/results and
non-persisting spatial, lifecycle, publication, scope, and legal services.
Services calculate or validate proposed state; they do not save models, execute
approval outcomes, or replace SQL constraints as the final integrity
authority.

- Geometry checks use PostGIS for `MULTIPOLYGON`/SRID/validity/range
  verification. Area is `ST_Area(geometry::geography) / 10000`, in hectares.
- Child boundaries must be covered by their active parent; boundary contact is
  allowed and outside area up to `0.0001 ha` is tolerated.
- Parent revisions validate active direct children. MPA extent unions current
  boundaries of active top-level components only, counting overlaps once.
  Missing or invalid active top-level boundaries make the extent incomplete
  (`area_ha=None`) instead of returning a partial total. With no active
  top-level components the result is complete with zero area. Overlap and
  duplicate-geometry diagnostics are non-blocking warnings between peers.
- Calculated area remains separate from `declared_area_ha`; calculation does
  not update declared values.
- **Calculated-area authority.** Every calculated area of a saved geometry is
  PostGIS `ST_Area(geometry::geography) / 10000` (WGS84 ellipsoid, hectares,
  full precision), NULL-guarded for missing, empty or invalid geometry
  (`area_hectares_sql` / `geometry_area_hectares_or_none`). It is always
  computed on exactly the geometry in the same response: boundary detail
  `calculated_area_ha`, approval `target_boundary.calculated_area_ha`, each
  public component's `calculated_area_ha` (on the geometry it publishes:
  current verified, historical fallback or legacy) and the MPA
  `calculated_extent` (`area_ha`, `complete`, `boundary_version_ids`: the
  current top-level union, batched per page by `calculate_current_extents`).
  Clients show a server value only beside the geometry or version set it
  measured; unsaved or hypothetical geometry is a labeled client estimate
  (proj4 LAEA on WGS84; validated within max(1e-5 relative, 1e-6 ha) of PostGIS
  for polygons up to 51 km across between 4°N and 14°N, flagged as approximate
  outside that range). Areas are computed on read: no migration, no stored area
  column and no change to any geometry or declared value.
- Component/boundary lifecycle transitions, verification requirements,
  hierarchy cycles, parent/child MPA consistency, ordinance context, exact
  component rule scope, and relevant ordinance relationships are validated
  without persisting changes. Only a draft's creator or an Admin may edit or
  submit it (a draft with no recorded creator is Admin-only); Staff may submit
  their own draft boundary as pending;
  an Admin can directly publish a draft or publish an approved pending
  revision. Only an Admin can reject or historicalize a boundary version, or
  record final boundary verification. Associated ordinances linked by a legal
  relationship must share at least one MPA.
- Public-boundary resolution prefers an eligible current version, then the
  latest eligible historical version. It uses `mpa_spatial_components.boundary`
  only as an explicitly labeled `legacy` compatibility source when no
  boundary-version rows exist. This preserves current frontend behavior
  without treating the legacy column as the new authoritative write target.
  Pending/rejected versions are not published, and archived MPAs/retired
  components are excluded.
- Anonymous `GET /api/v1/public/mpas/` uses that resolver and returns only a
  safe MPA projection. Every active top-level component must have eligible
  geometry; PostGIS unions only those top-level boundaries for public extent
  and area. Eligible children may be included for display but never inflate
  that extent. The public settings flag can hide the projection, not make
  ineligible geometry eligible, and verification/workflow metadata is omitted.
- Anonymous `GET /api/v1/public/mpas/{id}/ordinance/` (`services/public_ordinances.py`)
  serves only MPAs in that projection; any other id is 404. `legal_resolutions_for_mpas`
  decides the governing ordinance; publication then withholds retired, not-yet-effective
  and unexplained replaced/repealed instruments. Rules are permitted, prohibited,
  conditional, exception and penalty rules that are not rejected, scoped to the entire
  MPA or an exact published component. Amendment rules stay separate. Source references,
  notes, provenance, users and verification labels are never read. The setting
  `publicMap.showOrdinanceInformation` hides it at once.

The service tests require `RUN_DATABASE_TESTS=true` and an isolated,
fully migrated PostgreSQL/PostGIS schema. Most fixtures use explicit
transactions that roll back after each test. The approval concurrency test
uses separate database connections and removes its committed fixture records.

## Phase 10C-6 approval transactions

The approval service persists only the allowlisted boundary update, MPA
archive/reactivate, and component retire/reactivate workflows. It reloads the
reviewer role and account state (the reviewer must be an active Admin), locks
requests and affected targets, revalidates current domain state, and applies the
entity transition, typed result, request finalization, audit entry, and
notification inside one transaction. It does **not** prevent self-review: since
migration 010 an Admin may approve or reject a request they submitted (the
requester/reviewer inequality constraint was dropped and role authorization is
enforced by the service). A self-approved request is therefore not independent
review, and the audit entry records both ids (`requester_id`, `reviewer_id`).
Staff can never decide requests. Self-approval is regression-tested for boundary
and lifecycle requests. Rejections leave domain state unchanged except for a
proposed boundary version, which becomes rejected; current boundary versions
are preserved. The API explicitly rejects unsupported operations and
arbitrary proposed-payload changes.

## Phase 2E-H lifecycle commands (direct Admin vs approval-routed)

MPA archive/reactivate and component retire/reactivate have one authoritative
implementation, `services/lifecycle_commands.py`
(`apply_mpa_lifecycle`, `apply_component_lifecycle`). It owns locking, the
transition and stale-state checks (`lifecycle.validate_*_transition`: valid
transition, no active children on retire, active parent and boundary
containment on reactivate, MPA must be active for component changes) and the
archival metadata: `archived_by` / `retired_by` is always the actor who applied
the change (the approving Admin for a Staff request, the acting Admin for a
direct operation). The commands run in the caller's transaction and write no
audit rows or notifications themselves.

Two routes call them:

- **Admin, direct.** `POST /api/v1/mpas/<id>/archive/` and `/reactivate/`,
  `POST /api/v1/components/<id>/retire/` and `/reactivate/` (`IsAdmin`; the
  service re-checks an active Admin on the reloaded user). Archive and retire
  require a non-blank `reason`; reactivation's is optional. Errors: 400 rule
  violation (e.g. active children, inactive parent, containment), 403 not an
  Admin, 404 missing target, 409 stale state or unacknowledged visibility. No
  `approval_requests` row and no notification is created. The `AuditLog` entry
  (`mpa_archived`, `mpa_reactivated`, `component_retired`,
  `component_reactivated`) records actor, target, reason, previous and new
  snapshots and `route: "direct_admin"`, `independent_review: false`. A direct
  operation is never presented as reviewed.
- **Staff (or any requester), approval-routed.** `POST /api/v1/approvals/` as
  before; an Admin approves through `approve_request`, whose handlers call the
  same commands. Existing audit (`approval_request_approved`) and requester
  notification behaviour is unchanged. Pending requests are never cancelled or
  rewritten when the target changes state first; approval fails with the stale
  conflict (`stale_mpa_request` / `stale_component_request`).

Consequences, identical for both routes: an archived MPA leaves the public map
and the Researcher `mpas` and `spatial` datasets (other research datasets keep
the records, flagged `research_mpa_available: false`); a retired component is
excluded from public and Researcher spatial output; reactivation restores the
existing current verified boundary and never creates or publishes one. The
public cache is invalidated on commit.

**Public-visibility acknowledgement.** Retiring a component (and reactivating
one, or creating/moving a top-level component) that would remove an otherwise
public MPA from the public map, for example the last active top-level
component, is refused with `unacknowledged_public_visibility_conflict` unless
the request carries `public_visibility_acknowledgement: {mpa_id}` naming that
MPA (direct request body, or the approval decision body). An acknowledgement is
refused when nothing would be hidden. An acknowledged impact is audited
(`public_visibility_impact_acknowledged` for direct changes, `public_visibility`
in the approval audit metadata). The wording lives in
`approvals/visibility.py` (`VISIBILITY_CONSEQUENCE`). An explicit MPA archive
needs no acknowledgement; the UI shows an effect summary instead.

Phase 2B adds a proposal framework (`services/approvals/proposals.py`) for
requests that carry a change payload. An operation registered for one
`(request_type, action)` pair validates the payload at submission and again at
approval, stores a base snapshot as `previous_snapshot`, refuses approval with
`stale_proposal` (409) when the live record no longer matches it, and applies
the change through existing domain commands with the Admin as actor. Audit
rows written while it applies are linked to the request and record the
requester. Rejection only finalizes the request and keeps the payload. The
target-only workflows above cannot be registered.

Registered operations (`services/approvals/mpa_operations.py`, registered once
per process from `DomainConfig.ready()`):

- `mpa/update` - MPA metadata, validated with `MpaUpdateSerializer`, applied
  with `update_mpa`; refused for archived/deleted MPAs.
- `mpa_component/create` - component metadata, validated with
  `SpatialComponentCreateSerializer`, applied with `create_spatial_component`;
  sets `result_spatial_component_id`. Geometry is added afterwards as a
  boundary draft. A second pending create with the same trimmed,
  case-insensitive name and parent in the same MPA is refused.
- `mpa_component/update` - component metadata or parent, validated with
  `SpatialComponentUpdateSerializer`, applied with `update_spatial_component`.
  A parent change re-checks same-MPA, cycles and active parent, and, when both
  have a current boundary, that the component lies within the new parent.
  The same containment check (`validate_parent_change_containment`) runs in
  `update_spatial_component`, so Admin direct edits follow the same rule.

Targets and hierarchy are re-checked at approval, and approval clears the
public MPA cache. Other payload actions remain unsupported.

Public visibility impact (`services/approvals/visibility.py`): the publication
rule is unchanged, so approving a new top-level component, moving an unbounded
component to top level, or reactivating an unbounded top-level component hides
the MPA from the public map until that component has a published boundary. For
`mpa_component/create`, `mpa_component/update` and `mpa_component/reactivate`
approvals, the decision transaction compares public visibility before and after
applying the change. If a currently public MPA would disappear, the decision
must carry `public_visibility_acknowledgement: {"mpa_id": "<that MPA>"}`;
otherwise it is refused with `unacknowledged_public_visibility_conflict` (409)
and rolled back. An acknowledgement sent when there is no impact, or on any
other request type, is refused with
`public_visibility_acknowledgement_unexpected`. An acknowledged impact is
recorded in the decision audit metadata (`public_visibility`).

Declared legal area: an `mpa/update` proposal that changes `declared_area_ha`
must include `declared_area_source` with a non-empty `justification` and a
`source_ordinance_id` and/or a `source_reference`. A source ordinance must
exist, be lifecycle-active, legally operative (`active` or `amended`) and be
linked to the MPA; this is checked at submission and again at approval.
Approval records the justification and source as `provenance` in the decision
audit metadata; a written reference stays marked `unverified`. The payload,
including the source, stays on the approval request after approval or
rejection.

Ordinance proposals (`services/approvals/ordinance_operations.py`):

- `ordinance/create` - validated with `OrdinanceAggregateWriteSerializer`,
  applied with `create_ordinance`; no target is allowed and approval fills
  `result_ordinance_id`.
- `ordinance/update` - a correction, validated with
  `OrdinanceCorrectionSerializer` (reason plus verified source document or
  source reference) and applied with `correct_ordinance`; requires
  `target_ordinance_id` of a lifecycle-active ordinance.

Because most ordinance rules live inside those commands, submission dry-runs
the real command in a savepoint that is always rolled back (`preflight`), and
approval applies it for real, so pending proposals never leave rows in
ordinance tables. A correction's base snapshot covers every column of the
ordinance, its dates, MPA links, sections, rules, relationships (either
direction) and source documents. A create's base snapshot covers the linked
MPAs' state, their primary links, rule components and active same-number
ordinances. Ordinance numbers follow the manual-entry convention: reusing an
active ordinance's number with the same issuing body and title is refused as
the same instrument; any other reuse needs `"confirm_distinct_instrument":
true` in the proposal. The public MPA cache holds no ordinance data and
research responses are not server-cached, so these approvals invalidate no
cache.

New MPA proposals (`services/approvals/mpa_create_operation.py`): `mpa/create`
takes the manual MPA entry payload, validated with
`ManualMpaEntryCreateSerializer`, has no target, and on approval runs the
atomic `create_manual_mpa_entry` with the Admin as actor, filling
`result_mpa_id`. The approved snapshot records the created or reused
ordinance, component IDs, boundary drafts and ecosystem record IDs.
`apply_immediately` is refused, so proposed geometry always becomes `draft`
boundary versions (never current or verified), attributed to the requester
so they can submit them through the boundary approval workflow; Admins can
still edit or apply them explicitly. Ecosystem records stay `unreviewed`
baseline records. Submission dry-runs the command (no rows are left), and
approval re-runs it. MPA identity: same normalized name with a barangay,
municipality and province that all match an existing (or pending proposed) MPA
is a duplicate; same name with a compatible but incomplete location needs
`"confirm_distinct_mpa": true` against existing records and is a duplicate of
a pending proposal; same name in a different location is allowed. An advisory
lock serializes concurrent proposals for the same name; `ordinance/create`
uses the same lock (`proposals.advisory_xact_lock`) keyed on the normalized
number and issuing body. Approved drafts get an explicit
`boundary_draft_owner_assigned` audit row (Admin actor, Staff requester,
final owner). Requester and reviewer rows are locked `FOR NO KEY UPDATE OF
users`: still exclusive against account status/role changes, but compatible
with the foreign-key checks of concurrent admin-notification inserts, which
would otherwise deadlock with the advisory lock.

Later UI-coordinated work (not enforced yet):
- B5 Admin review (done): `AdminApprovals.tsx` shows an advisory impact
  preview, sends the acknowledgement only after the server's 409 names the MPA
  and the reviewer confirms it, and never reuses a confirmation for another
  request. Approval list/detail responses include `target_ordinance_number`
  and `proposal_label` (create proposals' label from their payload).
- B6 Admin direct edits (done): `POST mpas/<id>/components/` and
  `PATCH components/<id>/` run through
  `visibility.apply_with_public_visibility_check` and accept an optional
  `public_visibility_acknowledgement` (409 without it when a public MPA would
  disappear; the acknowledged impact is audited as
  `public_visibility_impact_acknowledged`). `PATCH mpas/<id>/` that changes
  `declared_area_ha` requires `declared_area_source` (same rule as proposals);
  `update_mpa` audits it as `declared_area_provenance`. The Admin UI resolves
  both through `useSafeguardPrompts` (explicit confirmation, then retry).
- MPA identity on the Admin path (B6 stabilization): `POST manual-mpa-entries/`
  runs `check_new_mpa_identity` (the same lock and rule as Staff `mpa/create`)
  inside its transaction, and accepts `confirm_distinct_mpa`. A full-identity
  duplicate is 409 `mpa_duplicate_conflict`; a possible duplicate is 400
  `mpa_identity_confirmation_required` until confirmed.
- Live end-to-end check (opt-in, `RUN_DATABASE_TESTS=true RUN_LIVE_E2E=true`):
  `apps.api.test_live_browser_e2e` starts a Django live server on the isolated
  test database and drives real Staff and Admin browser sessions through the
  proposal workflow (`src/app/test-utils/phase2bLiveE2e.ts`). It commits data,
  so it is not part of the default suite.
- Known limitation: the Admin record editor still saves through several
  independent requests (MPA details, then component creates/updates, then
  boundary drafts). The UI saves the MPA details first, logs each completed
  write and reports exactly what was saved if the sequence stops, but a single
  transactional backend operation would be needed to make it all-or-nothing.
- B6 Staff UI: the Map Editor workspace's selected-MPA panel ("Manage
  components & lifecycle"; the separate Boundary Management view was removed
  in Phase 2E-C) offers Staff metadata, component and lifecycle proposals and
  boundary drafts they own; the manual-entry form submits
  `mpa/create`; the Ordinances page offers "Propose Ordinance" and "Propose
  correction" (no amend/replace/repeal/delete). Boundary history exposes
  `created_by_id`; `GET ordinances/<id>/source-documents/` lists source
  documents (no storage keys) so corrections can cite a verified document.

This is not a general write API and does not provide all frontend workflows.
MPA/component create or general update, ordinance and rule changes, delete
operations, public/researcher endpoints, and direct domain CRUD remain out of
scope. Phase 10C-4 selectors and purpose-specific serializers under
`apps.domain.selectors` and the read API remain read-only.


## Ordinance legal effect (B8a)

Four facts about an ordinance are kept separate and never merged into one status:

1. **Recorded legal status** (`ordinances.legal_status`): the stored value, returned unchanged by every API, including the
   Researcher API. Nothing maintains it from relationships; it is only written at creation (`active`).
2. **Legal effect** (derived, additive `legal_effect` on the Ordinances list and detail): the effect of recorded
   amend/replace/repeal relationships acting on the ordinance, as of a date. `selectors.legal.ordinance_legal_effects`
   reuses the resolver's vocabulary, `relationship_effective_date` and effect-bearing/terminal types. States: `no_effect`
   (no effective event is recorded; it does not assert the ordinance is in force), `amended`, `replaced`, `repealed`,
   `ambiguous` (conflicting terminal relationships or an effect cycle). Future-dated relationships are `scheduled`
   (`scheduled_incoming_count`, `next_transition_date`) and change nothing until their effective date. A relationship with
   no date at all is treated as already effective, exactly as the resolver does. `recorded_status_consistent` says whether
   the stored value agrees (`null` when ambiguous).
3. **MPA standing** (`legal_resolution` and the additive `mpa_legal_standing` on the detail): the existing
   `resolve_legal_state` result per linked MPA, scoped to ordinances linked to that MPA. The same ordinance can therefore
   have different standing in different MPAs. An ordinance with no MPA link has an effect but no standing.
4. **Administrative lifecycle** (`lifecycle_status`, active or retired): unrelated to legal status.

`GET /ordinances/?legal_effect=` (`no_effect|amended|replaced|repealed|ambiguous|scheduled`) and `?as_of=YYYY-MM-DD` are new
and explicit; `?legal_status=` still filters the recorded value. `?as_of=` is also accepted by the detail endpoint.

**Time.** Derived values depend on the current date and are computed per request, so a future-dated event becomes effective
with no database write. Operational responses are not cached. The public MPA payload (`public:mpas:v3`; v2 added component `calculated_area_ha`, v3 the MPA and component `declared_area_ha`) carries no
ordinance or legal-status data, so its event-based invalidation is unaffected. Clients that hold a response across midnight
should treat `as_of` as its validity date and may refetch at `next_transition_date`.

**Declared-area source.** `approvals.mpa_operations._check_source_ordinance` additionally refuses a source ordinance that an
effective replacement or repeal, among that MPA's own linked ordinances, has superseded (the stored status alone did not
catch this). Future-dated events do not block. Fail safe: an ambiguous outcome (conflicting replacements/repeals, or a
relationship cycle) among that MPA's own ordinances is refused too, because legal evidence must not rest on an ordinance
whose standing cannot be determined. Relationships among ordinances not linked to the MPA do not count.

**Scope of the effect.** The effect is a fact about recorded relationships, not a universal status. On the list,
`legal_effect.mpa_scope` says whether the relationships behind an amended/replaced/repealed effect are effective in
`all_linked_mpas`, `some_linked_mpas`, `no_linked_mpa` (the acting ordinance shares no MPA with it) or `unlinked` (the
ordinance has no MPA), using the resolver's scoping (both ordinances linked to the MPA). It costs one extra query per page
and is omitted (`null`) on the detail, which carries each MPA's resolver standing in `mpa_legal_standing` instead. Query
counts do not grow with the number of ordinances or relationships (`test_legal_effect_api`).


## Ordinance legal lifecycle proposals (B8b)

`ordinance/amend`, `ordinance/replace` and `ordinance/repeal` (`approvals/ordinance_legal_layer_operations.py`, registered
from `DomainConfig.ready`) let Staff propose a legal-layer change. The proposal carries the NEW legal instrument (the
`OrdinanceLegalLayerWriteSerializer` payload) and targets the ordinance being affected (`target_ordinance_id`). Approval
applies `amend_ordinance` / `replace_ordinance` / `repeal_ordinance` unchanged (new ordinance + amends/replaces/repeals
relationship, `result_ordinance_id` = the new ordinance). They are separate from `ordinance/update` (a correction) and from
administrative retirement.

* **SQL (migration 015):** adds the `approval_action` labels `amend`, `replace`, `repeal` (committed first, then used by
  the constraints; PostgreSQL 12+) and two validated constraints: the legal actions are ordinance-only and require
  `target_ordinance_id`, and an approved one requires `result_ordinance_id`. Existing actions and rows are untouched.
* **Evidence:** a meaningful written citation (`metadata.source_reference`, at least 6 characters including a letter) is
  required. It is recorded on the relationship, which stays `verification_status = "unreviewed"` with no source document;
  the operation accepts no verification input, so approval never verifies a citation or document.
* **Dates:** all three proposals require an explicit `effective_date` (the Admin direct amendment command still accepts an undated one); no effective date may precede the target's own
  effectivity/enactment date. Future dates are allowed and stay scheduled (B8a) until they take effect.
* **Consistency (submission and again at approval):** target active; same ordinance-number rule as `ordinance/create`
  (`confirm_distinct_instrument`); the new instrument must share an MPA with a target that has MPA links; the command's own
  rules (self-reference, shared MPAs, duplicate, cycle, a target that already has a scheduled or effective replacement or
  repeal); and the outcome may not make any affected MPA's resolver state, or the target's own effect, newly ambiguous
  today or on the effective date (`legal_outcome_ambiguous`). Ambiguity that already existed is not blamed on the proposal.
* **Stale proposals:** the base snapshot holds the target's aggregate, the connected amend/replace/repeal graph with the
  dates it depends on, and the new instrument's dependencies.
* **Duplicates and concurrency:** advisory locks per target and per new-instrument identity (shared with
  `ordinance/create`). A second pending proposal for the same target and operation, a second pending replacement or repeal
  of the same target, or any pending proposal for the same new instrument (including `ordinance/create`) is refused.
* **Not changed:** `ordinances.legal_status`, which stays a recorded value. Legal effect and MPA standing remain derived
  (B8a). No cache holds legal data (public MPA payload has none; research is not server-cached), so approval invalidates
  nothing.

## Custom activity icons (`services/activity_icons.py`)

- A rule refers to a custom icon by `icon_key = 'custom:<uuid>'`. Bundled and legacy keys are never restricted or rewritten.
- **New assignment** (a new rule, or a changed key): the icon must exist, be active and match the rule: Allowed only on `permitted`,
  Prohibited only on `prohibited`, no custom icon on other rule types. A rule-type change must keep the category consistent. An
  unchanged key is never revalidated, so archived icons do not block unrelated edits.
- Amendments, replacements and repeals create new rules, so copied icons are new assignments.
- **An image is never replaced.** No endpoint accepts an image for an existing identifier and a trigger refuses the change in SQL. To use
  another image: add a new icon (new identifier, its own capacity, duplicate and audit checks), reassign the rules by a correction or a
  proposal, then archive the old icon. Names are unique per category, archived icons included, so rename the old icon first to reuse one.
- Proposals are validated at submission and again when applied. A pending proposal protects its icons from deletion and recategorizing.
- **Archive** hides an icon from new assignments; existing rules keep showing it. **Delete** only when no rule and no pending proposal
  refers to it. The image never changes.
- **Lock order:** the command's own records first, then icon rows in identifier order (`FOR SHARE` to reference, `FOR UPDATE` to
  manage), and nothing after the icon. `submit.py` locks the icons outside the dry run, because PostgreSQL releases locks taken in a
  savepoint that is rolled back.
- `ordinance_rules.custom_icon_id` is generated by PostgreSQL and deliberately **not** a model field: ordinance snapshots list every
  model field, and a new one would make every pending proposal look stale.

## MEAT assessment lifecycle (`services/meat.py`, migration 020)

- `effectiveness_assessments.lifecycle_status` (`active` / `inactive`) is separate from the workflow `status`. The latest action is
  stored in `lifecycle_changed_at`, `lifecycle_changed_by`, `lifecycle_reason`; the history is in `audit_logs`.
- `set_meat_assessment_lifecycle(assessment_id, actor, target, reason)`: Admin only (role check, then `_require_active_admin` from
  `lifecycle_commands`), reason required (`_normalized_reason`, at most 4000 characters), any workflow status, status unchanged. It
  writes an audit row (reason, previous/new lifecycle, workflow status) and notifies the submitter. Reactivation restores the record
  exactly: no re-review, no MPA re-check.
- **Frozen while inactive.** `_editable_assessment` (update, responses, submit), `review_meat_assessment` and
  `return_meat_assessment` check the lifecycle after their `select_for_update`, so a concurrent lifecycle action is serialized before or
  after them (`test_meat_lifecycle_concurrency`). SQL backstop: `trg_effectiveness_lifecycle_guard` (a transition changes only lifecycle
  columns; an inactive row cannot change) and `trg_meat_responses_inactive_guard` (reads the parent `FOR SHARE`; checks old and new parent).
- **Lock order:** the acting Admin's user row (`_require_active_admin`), then the assessment row. Workflow commands lock only the
  assessment row, and their audit/notification inserts take only key-share locks on user rows, so the orders cannot deadlock.
- **Eligibility:** `selectors.meat.latest_reviewed_meat_assessments` and `research.effectiveness_selectors.eligible_effectiveness_assessments`
  require `lifecycle_status='active'`. Recognized order: `-assessment_date`, `-reviewed_at` (NULLS LAST), `-assessment_id`;
  `reviewed_at` is frozen by the guard, so a lifecycle action cannot change precedence. The operational list keeps inactive records
  (filters `lifecycle`, `status`).
- No cache: public MEAT and Research responses are built per request.
