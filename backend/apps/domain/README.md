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
- Component/boundary lifecycle transitions, verification requirements,
  hierarchy cycles, parent/child MPA consistency, ordinance context, exact
  component rule scope, and relevant ordinance relationships are validated
  without persisting changes. Staff may submit a draft boundary as pending;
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

The service tests require `RUN_DATABASE_TESTS=true` and an isolated,
fully migrated PostgreSQL/PostGIS schema. Most fixtures use explicit
transactions that roll back after each test. The approval concurrency test
uses separate database connections and removes its committed fixture records.

## Phase 10C-6 approval transactions

The approval service persists only the allowlisted boundary update, MPA
archive/reactivate, and component retire/reactivate workflows. It reloads the
reviewer role and account state, prevents self-review, locks requests and
affected targets, revalidates current domain state, and applies the entity
transition, typed result, request finalization, audit entry, and notification
inside one transaction. Rejections leave domain state unchanged except for a
proposed boundary version, which becomes rejected; current boundary versions
are preserved. The API explicitly rejects unsupported operations and
arbitrary proposed-payload changes.

This is not a general write API and does not provide all frontend workflows.
MPA/component create or general update, ordinance and rule changes, delete
operations, public/researcher endpoints, and direct domain CRUD remain out of
scope. Phase 10C-4 selectors and purpose-specific serializers under
`apps.domain.selectors` and the read API remain read-only.
