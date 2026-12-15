# PPC MPA — Database ERD and Manuscript Database Reference

Puerto Princesa Marine Protected Area (MPA) Dynamic Management and Spatial Information System.

This is the reference for the Chapter 4 ERD section. Use it with the other two files in this folder:

- `DATABASE_DATA_DICTIONARY.md`: every column of every application-owned table.
- `DATABASE_RELATIONSHIP_INVENTORY.md`: every foreign key with its cardinality, optionality and deletion behaviour, plus logical relationships, trigger guards and conditional (partial-unique) rules.

## 0. Basis and limits

| Item | Value |
|---|---|
| Branch | `backup/before-rollback` |
| Repository state investigated | `58cedb5` (application baseline `297d88f`; no schema files changed after it), **plus migration 020** (MEAT assessment lifecycle, 2026-12-15; uncommitted when this update was made): four columns, one FK, one CHECK, two triggers and one partial index on the MEAT tables |
| Schema authority | `database/ppc_mpa_schema.sql`, then `database/migrations/001`–`019` in numeric order (SQL owns the domain schema) |
| Django-owned tables | `backend/apps/identity/migrations/0001`–`0004` (three `identity_*` tables), applied with `migrate identity` only |
| Cross-checked against | the unmanaged Django models in `backend/apps/domain/models/` and `backend/apps/identity/models.py` (read through Django model metadata without a database connection) |
| Fresh-database procedure | `database/FRESH_DATABASE_INITIALIZATION.md` (rehearsed on a disposable database: 44 public tables) |
| **Not verified** | No database was opened. The effective schema is **derived from the repository files**, not read from the production or development database. Production may differ if it was built or patched differently (for example, the duplicate FK in §9.1 depends on the build path). |

Status categories used throughout:

- **Physical (source-confirmed):** a table, column or constraint created by the SQL or Django migrations.
- **Application-enforced (logical):** a rule implemented in backend services, not in the database.
- **Calculated:** a value computed at request time and never stored.
- **External:** state outside PostgreSQL, such as Render Key Value (Redis), environment secrets or object storage.

## 1. Table counts

| Category | Count | Tables |
|---|---|---|
| **Application-owned tables** | **42** | 39 created by SQL + 3 created by the project's Django `identity` app (listed in §2) |
| ‑ of which SQL-managed (`managed = False` models) | 39 | base schema 26, plus 001 (1), 011 (2), 012 (2), 016 (5), 017 (2), 019 (1) |
| ‑ of which Django-migrated (project app `identity`) | 3 | `identity_refresh_token_sessions`, `identity_login_mfa_challenges`, `identity_user_email_verifications` |
| Framework infrastructure tables | 1 | `django_migrations` (holds only the four `identity` migration rows) |
| PostGIS extension table | 1 | `spatial_ref_sys` (created by `CREATE EXTENSION postgis`; this comes from standard PostGIS behaviour, not a repository file) |
| **Total public tables in a fresh database** | **44** | Matches the rehearsal count recorded in `FRESH_DATABASE_INITIALIZATION.md` (43 before migration 019 added `activity_icons`) |

Counting notes:

- Classing the three `identity_*` tables as application-owned is a deliberate choice: they hold the project's own security records (sessions, verification codes, email verification), even though Django migrations create them. If the manuscript counts only SQL-owned tables, the figure is **39**.
- `django.contrib.auth` and `django.contrib.contenttypes` are in `INSTALLED_APPS`, but their tables (`auth_*`, `django_content_type`) are **never created** in this database. The procedure forbids a blanket `migrate`, and the rehearsal confirmed the tables are absent. The project does not use Django's `auth_user`; its own `users` table is the account store.
- PostGIS also provides the `geometry_columns` and `geography_columns` **views**. They are not tables and are not counted.
- `pgcrypto` (used for `gen_random_uuid()`/`sha256`) creates functions only, no tables.

Other database objects defined by the repository SQL (repository-derived counts):

| Object | Count | Notes |
|---|---|---|
| Enumerated types | 20 | listed at the end of the data dictionary |
| PL/pgSQL / SQL functions | 24 | `set_updated_at` plus guard and helper functions (migrations 002–019) |
| Triggers | 40 | 17 `updated_at` triggers (`set_updated_at`), 18 guard/validation triggers, and 5 deferred constraint triggers |
| Foreign-key constraints | 118 | 117 distinct relationships; `field_incidents.reviewed_by` has two identical constraints (§9.1) |
| Physical columns (42 tables) | 561 | |
| GiST spatial indexes | 5 | one per geometry column |

## 2. Application-owned entity inventory

Module codes are the modular ERD groupings in §6.

| # | Table | Django model | Module | Functional domain | Classification | Primary key |
|---|---|---|---|---|---|---|
| 1 | `roles` | Role | M1 | Identity | Configuration (reference) | role_id |
| 2 | `users` | User | M1 | Identity | Security (accounts) | user_id |
| 3 | `identity_refresh_token_sessions` | RefreshTokenSession | M1 | Session management | Security (session) | jti |
| 4 | `identity_login_mfa_challenges` | LoginMfaChallenge | M1 | Authentication verification | Security (verification) | challenge_id |
| 5 | `identity_user_email_verifications` | UserEmailVerification | M1 | Authentication verification | Security (state) | user_id |
| 6 | `protected_authority_holders` | ProtectedAuthorityHolder | M1 | Protected Authority | Security + historical | holder_id |
| 7 | `authority_requests` | AuthorityRequest | M1 | Protected Authority | Security + historical | request_id |
| 8 | `mpas` | Mpa | M2 | MPA profiles | Operational (master record) | mpa_id |
| 9 | `mpa_spatial_components` | MpaSpatialComponent | M2 | Spatial components | Operational | spatial_component_id |
| 10 | `mpa_component_boundary_versions` | MpaComponentBoundaryVersion | M2 | Boundary versions | Operational + historical | boundary_version_id |
| 11 | `mpa_geometries` | MpaGeometry | M2 | Legacy MPA geometry | Historical (legacy) | geometry_id |
| 12 | `ordinances` | Ordinance | M3 | Ordinances | Operational (legal record) | ordinance_id |
| 13 | `ordinance_mpas` | OrdinanceMpa | M3 | Ordinance–MPA association | Junction | (ordinance_id, mpa_id) |
| 14 | `source_documents` | SourceDocument | M3 | Legal evidence | Operational (evidence registry) | source_document_id |
| 15 | `ordinance_dates` | OrdinanceDate | M3 | Legal dates | Operational (provenance) | ordinance_date_id |
| 16 | `ordinance_sections` | OrdinanceSection | M3 | Legal text | Operational | section_id |
| 17 | `ordinance_rules` | OrdinanceRule | M3 | Regulatory provisions and penalties | Operational | rule_id |
| 18 | `ordinance_relationships` | OrdinanceRelationship | M3 | Legal relationships | Operational (legal history) | relationship_id |
| 19 | `activity_icons` | ActivityIcon | M3 | Custom activity icons | Configuration (asset) | activity_icon_id |
| 20 | `ordinance_declared_areas` | OrdinanceDeclaredArea | M4 | Declared areas | Operational (provenance) | declared_area_id |
| 21 | `ordinance_map_references` | OrdinanceMapReference | M4 | Map references | Operational (provenance) | map_reference_id |
| 22 | `ordinance_spatial_sources` | OrdinanceSpatialSource | M4 | Coordinate/legal boundary sources | Operational (spatial provenance) | spatial_source_id |
| 23 | `ordinance_spatial_points` | OrdinanceSpatialPoint | M4 | Source coordinate points | Operational (spatial provenance) | spatial_point_id |
| 24 | `approval_requests` | ApprovalRequest | M5 | Administrative proposals/approvals | Operational (workflow) + historical | approval_request_id |
| 25 | `notifications` | Notification | M5 | Notifications | Operational (messaging) | notification_id |
| 26 | `audit_logs` | AuditLog | M5 | Administrative audit | Audit | audit_log_id |
| 27 | `system_settings` | SystemSetting | M5 | System configuration | Configuration | setting_key |
| 28 | `field_incidents` | FieldIncident | M6 | Incident reporting | Operational | incident_id |
| 29 | `field_incident_analysis` | FieldIncidentAnalysis | M6 | Incident analysis | Operational (stored analysis) | analysis_id |
| 30 | `ecosystem_records` | EcosystemRecord | M6 | Ecosystem inventory/monitoring | Operational | ecosystem_record_id |
| 31 | `effectiveness_assessments` | EffectivenessAssessment | M7 | MEAT assessments | Operational | assessment_id |
| 32 | `meat_items` | MeatItem | M7 | MEAT item catalogue | Configuration (reference) | meat_item_id |
| 33 | `meat_assessment_responses` | MeatAssessmentResponse | M7 | MEAT item responses | Operational (detail) | response_id |
| 34 | `research_access_requests` | ResearchAccessRequest | M8 | Research access requests | Operational (workflow) | request_id |
| 35 | `research_access_request_items` | ResearchAccessRequestItem | M8 | Requested datasets | Operational (workflow detail) | request_item_id |
| 36 | `research_access_request_item_targets` | ResearchAccessRequestItemTarget | M8 | Requested target records | Operational (workflow detail) | request_item_target_id |
| 37 | `research_access_grants` | ResearchAccessGrant | M8 | Approved access grants | Security (authorization) | grant_id |
| 38 | `research_access_grant_items` | ResearchAccessGrantItem | M8 | Dataset permissions | Security (authorization) | grant_item_id |
| 39 | `research_access_grant_item_targets` | ResearchAccessGrantItemTarget | M8 | Target-record restrictions | Security (authorization link) | grant_item_target_id |
| 40 | `research_api_claims` | ResearchApiClaim | M8 | One-time claim records | Security (one-time secret) | claim_id |
| 41 | `research_api_clients` | ResearchApiClient | M8 | Research credentials | Security (credential) | research_client_id |
| 42 | `research_api_access_logs` | ResearchApiAccessLog | M8 | Research access logging | Audit | access_log_id |

Every primary key is a single `uuid` with `DEFAULT gen_random_uuid()` except: `ordinance_mpas` (composite PK of two FKs), `system_settings` (natural key `setting_key varchar(100)`), `identity_refresh_token_sessions` (natural key `jti varchar(255)`), and `identity_user_email_verifications` (PK `user_id`, a logical reference to `users`). The one Django-created UUID key (`identity_login_mfa_challenges.challenge_id`) gets its value from Django (`uuid4`), not a database default.

### 2.1 Distribution by functional domain

| Module | Domain | Tables |
|---|---|---|
| M1 | Identity, authentication, sessions and Protected Authority | 7 |
| M2 | MPA profiles, spatial components and boundary versions | 4 |
| M3 | Ordinances, legal provisions, relationships and activity icons | 8 |
| M4 | Ordinance spatial provenance | 4 |
| M5 | Approvals, notifications, audit and system settings | 4 |
| M6 | Field incident reporting and ecosystem inventory | 3 |
| M7 | MPA MEAT assessment | 3 |
| M8 | Research access requests, grants, credentials and access logs | 9 |
| | **Total** | **42** |

The suggested nine manuscript domains were merged or split where the schema made that clearer:

- Ordinances are split into legal records (M3) and spatial provenance (M4).
- Incidents and ecosystems share M6.
- Approvals, notifications, audit and settings share M5.

### 2.2 Distribution by record classification

- **Operational:** 23 (including workflow and provenance tables).
- **Historical (legacy):** 1 (`mpa_geometries`).
- **Security:** 11 (accounts, sessions, verification, Protected Authority, research credentials, claims and grants).
- **Configuration:** 4 (`roles`, `meat_items`, `activity_icons`, `system_settings`).
- **Audit:** 2 (`audit_logs`, `research_api_access_logs`).
- **Junction:** 1 (`ordinance_mpas`).

Several tables also hold **historical** records: `mpa_geometries`, `mpa_component_boundary_versions`, `approval_requests`, `protected_authority_holders` and `authority_requests`.

## 3. Relationship summary

Full detail is in `DATABASE_RELATIONSHIP_INVENTORY.md`.

- **117 physical foreign-key relationships** (118 constraints), linking **91** distinct parent→child table pairs.
- **Deletion behaviour:**
  - RESTRICT: 90 constraints.
  - SET NULL: 27.
  - CASCADE: 1 (`meat_assessment_responses.assessment_id`).
- **39 relationships point to `users`**, mostly actor attribution (`created_by`, `reviewed_by`, `revoked_by`, and similar). Users are soft-removed, never deleted, so attribution survives.
- **8 composite FKs:**
  - 4 add a same-MPA or same-component rule on top of a simple FK: the parent same-MPA FK on `mpa_spatial_components`, plus three on `approval_requests`, which are `NOT VALID`.
  - 4 are the only FK on their columns: `ordinance_spatial_sources` → boundary version, plus three research-target pairing FKs.
- **Self-referencing:**
  - `mpa_spatial_components.parent_component_id`: the component hierarchy, plus the composite same-MPA FK.
  - `research_api_clients.rotated_from_client_id`: the credential rotation chain.
- **One-to-one (1 : 0..1):**
  - `field_incident_analysis.incident_id`
  - `research_access_grants.request_id`
  - `research_access_grant_items.source_request_item_id`
  - `research_api_claims.research_client_id`
  - logical: `identity_user_email_verifications.user_id`
- **Many-to-many through junction or link entities:**
  - `ordinance_mpas` (ordinances ↔ MPAs).
  - `ordinance_relationships` (ordinance ↔ ordinance).
  - `meat_assessment_responses` (assessments ↔ items).
  - `research_access_request_item_targets` and `research_access_grant_item_targets` (items ↔ MPAs/ordinances).
- **6 logical relationships without an FK:**
  - the three `identity_*` `user_id` columns.
  - `research_api_access_logs.target_filter_id`, which refers to an MPA or an ordinance.
  - the generic `approval_requests.target_entity_*` and `audit_logs.entity_*` pairs.

## 4. Spatial database

### 4.1 Geometry columns (all PostGIS `geometry`, SRID 4326, WGS 84)

| Table.column | Geometry type | Role | Index |
|---|---|---|---|
| `mpa_component_boundary_versions.geometry` | MULTIPOLYGON | **Authoritative** boundary of a component version. When `status = 'current'` or `verification_status = 'verified'`, it must be non-NULL, non-empty and `ST_IsValid` | GiST |
| `mpa_spatial_components.boundary` | MULTIPOLYGON | **Legacy** component geometry kept for compatibility; a labelled public fallback only | GiST |
| `mpa_geometries.geometry` | MULTIPOLYGON | **Legacy** MPA-level geometry history (retained, not the write target) | GiST |
| `ordinance_spatial_points.geometry` | POINT | Normalized point parsed from an ordinance coordinate table, set only after verification | GiST |
| `field_incidents.location` | POINT | Exact incident location, range-checked; **never published**: public output uses a generalized location | GiST |

Non-geometry spatial attributes:

- `ordinance_spatial_points.latitude` and `longitude` (`numeric(10,7)`).
- `ordinance_spatial_sources.source_x` and `source_y` (original projected or grid values, not longitude/latitude), plus datum, projection, EPSG and CRS text.
- `mpa_component_boundary_versions.coordinate_source` (`jsonb`, the original input metadata).
- `field_incidents.raw_location_text` and `location_description`.

### 4.2 Spatial structure and rules

- **MPA → components:** 1 : 0..N, mandatory `mpa_id`. **Component hierarchy:** optional `parent_component_id` (self-FK). A composite FK `(parent_component_id, mpa_id) → (spatial_component_id, mpa_id)` makes the parent belong to the **same MPA** (SQL-enforced). Cycle prevention, and "a child boundary lies within its active parent", are **backend** rules.
- **Component → boundary versions:** 1 : 0..N. **At most one current version per component** (partial unique index `uq_mpa_component_boundary_versions_current`).
  - Version lifecycle: `draft → pending → current → historical`, or `rejected`.
  - Verification is a separate column (`verification_status`, `verified_by`, `verified_at`, `source_checked`).
  - Pending and rejected versions are never published.
  - Only Admins promote, reject, historicalize or verify (backend).
- **MPAs have no geometry column.** The MPA extent is **derived**: the union of eligible current component versions. No materialized extent exists.
- **Provenance:** `ordinance_spatial_sources` can point to the exact boundary version it supports. A composite FK keeps component and version consistent, and triggers stop boundary-linked sources and their points from being deleted or unlinked.

### 4.3 Declared versus calculated area

| Value | Where | Stored? |
|---|---|---|
| MPA-wide declared (legal) area | `mpas.declared_area_ha` numeric(14,4) | **Stored** |
| Declared area of a boundary version | `mpa_component_boundary_versions.declared_area_ha` | **Stored** |
| Declared areas written in ordinance text | `ordinance_declared_areas.declared_value` + `unit` (+ `raw_declared_value`) | **Stored** |
| Ecosystem area | `ecosystem_records.area_value` + `area_unit` (not aggregated or inferred) | **Stored** |
| GIS-calculated area | `ST_Area(geometry::geography) / 10000` (hectares) from current component geometry | **Calculated, never stored.** Never overwrites declared values. Incomplete geometry gives NULL, never a partial total |

## 5. Stored versus calculated information

| Information | Physically stored? | Where it comes from |
|---|---|---|
| MEAT item points | **Stored**: `meat_assessment_responses.actual_points` (0, 1 or 3; ≤ the item's `max_points`) | Staff entry |
| MEAT catalogue | **Stored**: 48 rows in `meat_items`, seeded by migration 005: 18 threshold items (`is_threshold`), `max_points` summing to **84**. Items per level: L1 17, L2 9, L3 11, L4 11 | Migration 005 seed manifest |
| MEAT level scores, total cumulative score, overall rating, **Management Level achieved**, thresholds satisfied, MPA age, management-focus scores | **Not stored**: there are no score or level columns | Calculated per request by `calculate_meat_result` (`backend/apps/domain/services/meat.py`) and mirrored in `src/app/lib/meatAssessment.ts`. Inputs: the 48 responses, `assessment_date`, and the MPA's **current** `mpas.date_established`. 63 points is the Level 4 **minimum**; 84 is the maximum possible |
| MPA calculated area and MPA extent | Not stored | PostGIS at query time |
| Boundary publication eligibility | Not stored (no boolean) | Derived from `status = 'current'`, verification and component/MPA lifecycle |
| Public generalized incident location | Not stored | Derived by the public serializer from approved incidents |
| Researcher incident statistics | Not stored | Anonymous aggregates computed per request |
| Research credential "expired" state | Not stored as a status | `expires_at` (nullable) compared with the current time on every request. `status` holds only active/revoked |
| Researcher effective access | Not stored as one value | Credential `scopes` ∩ live grant items (and their targets) |
| Stored incident analysis | **Stored** in `field_incident_analysis` (summary, recommended action, risk factors) | Written by the application |

## 6. ERD files

All Mermaid sources are in `docs/erd/`. Rendered files are in `docs/erd/rendered/` (SVG), `rendered/png/` and `rendered/png-google-docs/` (≤ 24 megapixels).

| File | Content |
|---|---|
| `erd-00-master-complete.mmd` | **Complete master ERD:** all 42 tables, all 561 columns with types and keys, all 117 FK relationships and the 3 user-level logical relationships |
| `erd-01-overview-manuscript.mmd` | **Overview ERD, single figure:** all 42 tables with PK and relationship FK columns only. 71 relationship lines: the 36 user-attribution FKs are omitted, and several FKs between the same two tables are drawn as one labelled line. **Not** the complete attribute-level model. Very wide (landscape/supplementary; see §10) |
| `erd-01a-overview-panel-a.mmd` … `erd-01d-overview-panel-d.mmd` | **The same overview split into four panels**, each table core in exactly one panel, hubs repeated as `(shared, see panel X)`: **A** MPA, spatial, MEAT, incidents and ecosystems (M2+M6+M7, 10 tables); **B** ordinances, legal provisions and spatial provenance (M3+M4, 12); **C** identity, Protected Authority, approvals, notifications, audit and settings (M1+M5, 11); **D** research access (M8, 9) |
| `erd-m1-identity-security.mmd` | M1: roles, users, identity_* (3), protected_authority_holders, authority_requests |
| `erd-m2-mpa-spatial.mmd` | M2: mpas, mpa_spatial_components, mpa_component_boundary_versions, mpa_geometries |
| `erd-m3-ordinance-legal.mmd` | M3: ordinances, ordinance_mpas, source_documents, ordinance_dates, ordinance_sections, ordinance_rules, ordinance_relationships, activity_icons |
| `erd-m4-ordinance-spatial-provenance.mmd` | M4: ordinance_declared_areas, ordinance_map_references, ordinance_spatial_sources, ordinance_spatial_points |
| `erd-m5-workflow-audit-settings.mmd` | M5: approval_requests, notifications, audit_logs, system_settings |
| `erd-m6-incidents-ecosystems.mmd` | M6: field_incidents, field_incident_analysis, ecosystem_records |
| `erd-m7-meat-assessment.mmd` | M7: effectiveness_assessments, meat_items, meat_assessment_responses |
| `erd-m8-research-access.mmd` | M8: the nine research tables |

The eight modular diagrams together cover all 42 tables; each table is a **core** entity in exactly one module. A module also draws, with key columns only, the **shared** entities its tables reference. These are labelled `name (shared, see Mx)`:

| Shared entity | Home module | Also appears in |
|---|---|---|
| `users` | M1 | M2, M3, M5, M6, M7, M8 |
| `mpas` | M2 | M3, M5, M6, M7, M8 |
| `ordinances` | M3 | M2, M4, M5, M8 |
| `mpa_spatial_components` | M2 | M3, M4, M5 |
| `mpa_component_boundary_versions` | M2 | M4, M5 |
| `source_documents` | M3 | M4, M6 |

A module shows only the FKs **owned by its core tables**. For example, M2 does not draw the FK from `ordinance_rules` to `mpa_spatial_components`; M3 does.

### 6.1 Notation (crow's foot, Mermaid `erDiagram`)

- **Line style:** a solid line is a physical `FOREIGN KEY`. A **dashed line is a logical relationship without an FK**, and its label always says "logical, no FK". Mermaid's own name for a dashed line is "non-identifying"; that meaning is **not** used here.
- **Parent end:**
  - `||` means exactly one: the FK is `NOT NULL`, so the relationship is mandatory for the child.
  - `|o` means zero or one: the FK is nullable, so the relationship is optional.
- **Child end:** `o{` means zero or many; `o|` means zero or one (the FK column is unique).
- **Labels:** each label is the FK column. Composite FKs are written `(a, b) composite`, and FKs not validated against existing rows are marked `NOT VALID`.
- **Attribute keys:**
  - `PK` = primary key.
  - `FK` = foreign key.
  - `UK` = single-column unconditional unique.
  - `NN` (comment) = NOT NULL.
  - `generated` = generated column.
  - `SRID 4326` = geometry column.
- **Types:** Mermaid cannot show a comma in a type, so `_` inside parentheses stands for a comma: `numeric(14_4)` means `numeric(14,4)`, and `geometry(MultiPolygon_4326)` means `geometry(MultiPolygon,4326)`.

### 6.2 What Mermaid cannot express (documented instead)

- **Composite and partial unique constraints:** for example, one current version per component, or one open authority request per (kind, subject). See the inventory §6 and the data dictionary.
- **CHECK constraints and trigger guards:** for example, approved approval requests cannot be deleted, and the last Protected Authority holder cannot be removed. See the inventory §5.
- **A composite FK that shares a column with a simple FK** (for example, `(parent_component_id, mpa_id)`) is drawn as a separate labelled line between the same two entities.
- **Polymorphic logical references** (`target_filter_id`, `target_entity_*`, `entity_*`) are not drawn; they are listed in the inventory §4.
- **"At least one child" rules:** a crow's foot cannot show them. These include "a selected research item must have targets" and "a reviewed MEAT assessment has 48 responses". They are deferred triggers or service rules.

## 7. Security records: persisted vs external

| Concern | Stored in PostgreSQL | Not stored in PostgreSQL |
|---|---|---|
| Administrator/Staff accounts | `users` (role via `roles`; status; `must_change_password`; soft removal via `deleted_at`). **Only two roles exist: admin and staff** | — |
| Password | `users.password_hash` (application hash) | plaintext never stored |
| Login verification (emailed codes) | `identity_login_mfa_challenges` (`otp_hash`, expiry, attempts) | the code itself |
| Email ownership | `identity_user_email_verifications` | — |
| Sessions | `identity_refresh_token_sessions` (refresh token JTI, expiry, revocation) | **Access JWTs** are stateless signed tokens (signing key in environment) |
| Protected Authority | `protected_authority_holders` (assignment lifecycle, **encrypted** TOTP secret, replay counter, lockout) and `authority_requests` (add, transfer, revoke, recovery proposals). Protected Authority is an extra security assignment **within the Administrator role**, not a role | TOTP encryption key (`AUTHORITY_TOTP_ENCRYPTION_KEY`) is environment configuration |
| Emergency recovery | Outcome only: the user's password and `must_change_password`, plus `audit_logs` entries, and `authority_requests` with `kind = 'recovery'` for authority recovery | The recovery key **hash** is environment configuration (`EMERGENCY_RECOVERY_KEY_HASH`), not a table |
| Research credentials | `research_api_clients` (`token_prefix` plus a keyed HMAC `token_hash`), `research_api_claims` (one-time claim digest), `research_access_requests.status_hash`. **Researchers are API clients, not users or a role** | HMAC key `RESEARCH_API_TOKEN_HMAC_KEY` (environment); plaintext tokens and claims are never stored |
| Audit | `audit_logs` (dashboard and security events), `research_api_access_logs` (research API requests) | — |
| Rate limiting and public response cache | — | **Render Key Value (Redis)** in production, process memory in development (`backend/apps/core/cache_config.py`) |
| Source document files | `source_documents.storage_key` (locator only) | binary files in external storage |
| Theme, welcome-once flag and other UI state | — | browser `localStorage` / `sessionStorage` (frontend only) |

## 8. Lifecycle and status fields (quick index)

| Table | Status / lifecycle columns |
|---|---|
| users | `status` (active/inactive/suspended), `deleted_at` (permanent removal), `must_change_password` |
| mpas | `status` (active/pending/review/archived), `archived_at/by/reason`, legacy `deleted_at` |
| mpa_spatial_components | `status` (active/retired), `retired_at/by/reason`; legacy `geometry_status`, `verification_status` |
| mpa_component_boundary_versions | `status` (draft/pending/current/historical/rejected), `verification_status`, `verified_by/at`, `source_checked`, `effective_date` |
| mpa_geometries | `geometry_status`, `verification_status`, `is_current` |
| ordinances | `legal_status` (active/amended/replaced/repealed) ≠ `lifecycle_status` (active/retired); `retired_at/by/reason`; deprecated `is_active`; legacy `deleted_at`; legal dates `date_enacted`, `effectivity_date` (+ `ordinance_dates`, `ordinance_relationships.effective_date`) |
| Ordinance child records | `verification_status` on sections, rules, dates, documents, relationships, declared areas, map references, spatial sources and points; points also have a `status` |
| effectiveness_assessments | `status` (draft/submitted/reviewed/returned), `reviewed_by/at`, `returned_by/at`; separate Admin lifecycle `lifecycle_status` (active/inactive, 020) with `lifecycle_changed_by/at` and `lifecycle_reason`. Only reviewed **and** active assessments are recognized results |
| field_incidents | `review_status` (draft/pending_review/approved/returned) and operational `status` (Open/Investigating/Resolved/Archived) |
| ecosystem_records | `record_kind` (baseline/monitoring/NULL), `verification_status` (unreviewed/verified), `verified_by/at` |
| approval_requests | `status` (pending/approved/rejected), `reviewer_id`, `reviewed_at` |
| research_access_requests / _items | `status` / `decision` (pending/approved/rejected) |
| research_access_grants / _items | `researcher_confirmation`, `revoked_at/by/reason` |
| research_api_clients | `status` (active/revoked), `expires_at` (NULL = never), `revoked_at/by`, `rotated_from_client_id` |
| research_api_claims | `expires_at`, `claimed_at`, `invalidated_at` |
| protected_authority_holders | `status` (pending_enrollment/active/revoked), `activated_at`, `revoked_at`, `locked_until` |
| authority_requests | `state` (proposed/accepted/cancelled/completed/expired), `not_before`, `expires_at`, `decided_at` |
| activity_icons | `is_active` |

## 9. Discrepancies and limitations

### 9.1 Schema build path: duplicate FK on `field_incidents.reviewed_by`

The current base schema already declares `reviewed_by … REFERENCES users ON DELETE SET NULL`, which creates the auto-named constraint `field_incidents_reviewed_by_fkey`. Migration 006 then adds `fk_field_incidents_reviewed_by` with the same definition. Its guard catches only a duplicate **name**, so a fresh database built by the documented procedure gets **two identical FK constraints** on one column.

This is harmless to behaviour. A database built from an older base schema, before 006 was folded in, would have only one. This is inferred from the SQL and was not verified on a live database.

### 9.2 Django models vs SQL (automated comparison of all 42 tables)

- **No differences** in table set, column set (except the item below), nullability or `on_delete` rules.
- `ordinance_rules.custom_icon_id` (the generated column from migration 019) is **not mapped** by the `OrdinanceRule` model. Integrity comes from SQL (generated column + FK + format check).
- Four columns are modelled in Django as **simple ForeignKeys** where SQL has **only a composite FK**:
  - `ordinance_spatial_sources.boundary_version_id`: SQL FK is (boundary_version_id, spatial_component_id).
  - `research_access_request_item_targets.request_item_id`: SQL FK is (request_item_id, target_kind).
  - `research_access_grant_items.source_request_item_id`: SQL FK is (source_request_item_id, scope).
  - `research_access_grant_item_targets.grant_item_id`: SQL FK is (grant_item_id, target_kind).

  The ERDs follow SQL. This is ordinary for unmanaged models (Django uses the FK for joins only).
- In general, the `on_delete` of an unmanaged model is ORM behaviour, not database behaviour. Every deletion rule in this documentation is taken from SQL.

### 9.3 Documentation vs schema

- The `mpas` table comment in the base schema still says "Boundary geometry is authoritative in mpa_geometries". Migration 001 replaced that comment: component boundary versions are authoritative. The effective comment matches this documentation.
- **Approval self-review:**
  - Migration 004's rule `reviewer_id <> requester_id` was **removed** by migration 010, which allows the explicit Admin self-review path.
  - Separation is otherwise enforced by the service layer.
  - Running `004_…_validation.sql` on a finished database therefore fails, as documented in `FRESH_DATABASE_INITIALIZATION.md`.
- Several CHECK and FK constraints are `NOT VALID`. They were added that way on purpose to protect legacy rows, and they still enforce every new or updated row.
- `ordinances.is_active`, `mpas.deleted_at`, `ordinances.deleted_at`, `mpa_spatial_components.ordinance_id` and `.boundary`, `mpa_geometries`, `approval_requests.target_entity_*` and `research_access_requests.requested_scopes` and `granted_scopes` are **legacy or compatibility** columns that are still physically present. Do not present them as the current design.

### 9.4 Not established from the repository

- Whether production matches this schema exactly. The schema was not compared with any live database.
- Exact PostgreSQL auto-generated constraint names. Names shown as `…_fkey`, `…_key` or "auto-named" follow PostgreSQL's naming rule and were inferred, not read from a database.
- Contents of `system_settings` (keys are application-defined at run time).

## 10. Rendering results

Renderer: the established flowchart pipeline. That is Playwright Chromium (already in the project) with Mermaid **11.4.1** loaded from the jsDelivr CDN, `neutral` theme, `maxTextSize` raised so the master parses. No dependency was installed.

The script lives in the session scratchpad and is not committed, and neither is the generator that wrote the `.mmd` and Markdown files from a structured schema spec. The `.mmd` files are the durable sources.

| Diagram | SVG viewBox (px) | `rendered/png/` | `rendered/png-google-docs/` (≤ 24 MP) |
|---|---|---|---|
| `erd-00-master-complete` | 2760 × 15035 | 2938 × 16000 | 2097 × 11422 (24.0 MP) |
| `erd-01-overview-manuscript` | 8169 × 1344 | 16000 × 2632 | 12065 × 1985 (23.9 MP) |
| `erd-01a-overview-panel-a` | 2042 × 511 | 8168 × 2044 | 8168 × 2044 (16.7 MP) |
| `erd-01b-overview-panel-b` | 3220 × 891 | 12880 × 3564 | 9303 × 2574 (23.9 MP) |
| `erd-01c-overview-panel-c` | 3197 × 709 | 12792 × 2836 | 10395 × 2305 (24.0 MP) |
| `erd-01d-overview-panel-d` | 1914 × 744 | 7656 × 2976 | 7656 × 2976 (22.8 MP) |
| `erd-m1-identity-security` | 1485 × 949 | 5944 × 3796 | 5944 × 3796 (22.6 MP) |
| `erd-m2-mpa-spatial` | 1764 × 1613 | 7056 × 6452 | 5118 × 4680 (24.0 MP) |
| `erd-m3-ordinance-legal` | 2490 × 1836 | 9964 × 7344 | 5701 × 4202 (24.0 MP) |
| `erd-m4-ordinance-spatial-provenance` | 1636 × 1553 | 6544 × 6212 | 5024 × 4769 (24.0 MP) |
| `erd-m5-workflow-audit-settings` | 2578 × 1270 | 10316 × 5080 | 6975 × 3435 (24.0 MP) |
| `erd-m6-incidents-ecosystems` | 1113 × 1030 | 4456 × 4120 | 4456 × 4120 (18.4 MP) |
| `erd-m7-meat-assessment` | 746 × 870 | 2988 × 3480 | 2988 × 3480 (10.4 MP) |
| `erd-m8-research-access` | 2214 × 1736 | 8860 × 6944 | 5529 × 4333 (24.0 MP) |

The PNG scale is up to 4×, capped so that no side exceeds about 16,000 px. The Google Docs PNG is scaled to ≤ 23.95 megapixels, so "24.0 MP" is a rounded value.

**Migration 020 update (2026-12-15):** only `erd-00-master-complete` and `erd-m7-meat-assessment` were re-rendered (new columns and the `lifecycle_changed_by` FK). `erd-01-overview-manuscript` changed only in a comment (36 instead of 35 omitted attribution FKs); its rendered files were regenerated and are byte-identical. Before rendering, the renderer reproduced the committed M7 SVG and PNGs from the previous source byte for byte.

Verification performed:

- Every diagram parsed and rendered.
- Entity and line counts in the SVGs match the spec: master 42 entities and 120 lines (117 FKs + 3 logical); single overview 42 and 74; each module and panel matches its listed tables.
- Every Google Docs PNG is ≤ 24 MP.
- Full-resolution crops of the master and M5 were inspected: entity boxes (types, names, keys) are sharp and not clipped.

**Known readability limits:**

- **Layout cannot be tuned.** Mermaid's ER layout puts every child of a hub table (`mpas`, `ordinances`, `users`) in one rank. The schema has only about five ranks, so all-42 diagrams come out as very wide strips (TB) or very tall columns (LR). The tests showed:
  - Box size and edge labels do not change this materially (overviews were tested with names only, PK only and empty labels).
  - The ER renderer exposes no rank or node spacing setting.
  - Other layout engines were not used because they would add a rendering dependency.
- **Master ERD:** drawn left-to-right (2760 × 15035). It is a **reference for on-screen zooming (SVG)**. Its Google Docs PNG (scale ≈ 0.76) is **illegible on a page**; do not use the master as a manuscript figure.
- **Single overview (`erd-01`):** about 6:1 landscape. Even on a landscape page its text prints at roughly 2 pt, so treat it as supplementary.
- **Printed text size**, computed for the best fit in a 6.5 × 9 in text area (portrait or landscape, 96 px per inch):

  | Diagrams | Printed text size |
  |---|---|
  | M7 | 8.2 pt |
  | M1, M6 | 5.5–5.7 pt |
  | Panels A, D | 4.4–4.7 pt |
  | M2, M3, M4, M5, M8 | 3.1–3.7 pt |
  | Panels B, C | 2.8 pt |

  Diagrams below about 5 pt need a full landscape page and will still be small in print. All read well on screen, in the SVG, and in the high-resolution PNGs when zoomed.
- **Edge labels:** Mermaid places the labels of several parallel edges independently, so in dense areas some FK labels **overlap each other or an entity header**. Seen at full resolution:
  - M5: the composite `(…_spatial_component_id, target_mpa_id) composite NOT VALID` labels near `approval_requests`.
  - Master: stacked attribution labels such as `returned_by` / `reviewed_by` / `submitted_by`.

  Lines, crow's-foot ends and entity contents are unaffected. The relationship inventory is the authoritative source for each line.
- SVG text is drawn as `<text>`, not HTML `foreignObject`, so the SVGs also display in Word, LibreOffice and Inkscape. For the manuscript, the PNGs are still the safer choice.

## 11. Suggested use in Chapter 4

1. The **modular ERDs (M1–M8)** are the closest to a page shape (aspect about 1:1 to 2:1). At full page size only M1, M6 and M7 print at 5.5 pt or more; M2, M3, M4, M5 and M8 print at about 3–3.7 pt (see §10). Use each one as a full-page figure, landscape where wider, and expect small text. Use them for the per-domain ERD figures. For example, use M2 for spatial data, M7 for MEAT and M8 for the Research API.
2. For a whole-system figure, use the **overview panels A–D** as a landscape figure series captioned as an overview showing primary keys and principal foreign keys, or put the single `erd-01` overview in an appendix. State that these are overviews, not the complete attribute-level model.
3. Cite the **master ERD** (SVG) and the data dictionary as the complete technical reference (appendix or supplementary material). At page size the master is too large to read.
4. State the table count as **42 application-owned tables** (39 SQL-managed + 3 Django identity tables), with 44 public tables in total including `django_migrations` and PostGIS `spatial_ref_sys`.
