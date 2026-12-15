# PPC MPA — Database Data Dictionary

Every physical column of the **42 application-owned tables** in the effective schema derived from the repository: `database/ppc_mpa_schema.sql`, SQL migrations `001`–`019` (applied in order), and the four Django `identity` migrations. It describes structure only: no data, credentials or secret values. It has **not** been checked against the production database.

Conventions: **Nullable** `NO` = `NOT NULL`. **Key / Constraint**: `PK` primary key, `FK →` foreign key (with `ON DELETE` rule), `UK` single-column unique constraint, `GEN` generated column. Composite and partial (conditional) unique rules, CHECK constraints, indexes and triggers are listed under each table. `(app: …)` in the Default column means the value is supplied by Django, not by a database `DEFAULT`. Enumerated types list their allowed values in the Description. Constraints marked `NOT VALID` enforce every new or updated row but were not checked against pre-existing rows.

Sensitive columns (`password_hash`, `token_hash`, `claim_hash`, `status_hash`, `otp_hash`, `totp_secret_enc`) are documented by structural purpose only.

## Contents

- **M1 — Identity, authentication, sessions and Protected Authority:** [`roles`](#roles), [`users`](#users), [`protected_authority_holders`](#protected_authority_holders), [`authority_requests`](#authority_requests), [`identity_refresh_token_sessions`](#identity_refresh_token_sessions), [`identity_login_mfa_challenges`](#identity_login_mfa_challenges), [`identity_user_email_verifications`](#identity_user_email_verifications)
- **M2 — MPA profiles, spatial components and boundary versions:** [`mpas`](#mpas), [`mpa_spatial_components`](#mpa_spatial_components), [`mpa_component_boundary_versions`](#mpa_component_boundary_versions), [`mpa_geometries`](#mpa_geometries)
- **M3 — Ordinances, legal provisions, relationships and activity icons:** [`ordinances`](#ordinances), [`ordinance_mpas`](#ordinance_mpas), [`source_documents`](#source_documents), [`ordinance_dates`](#ordinance_dates), [`ordinance_sections`](#ordinance_sections), [`ordinance_rules`](#ordinance_rules), [`ordinance_relationships`](#ordinance_relationships), [`activity_icons`](#activity_icons)
- **M4 — Ordinance spatial provenance (declared areas, map references, coordinate sources):** [`ordinance_declared_areas`](#ordinance_declared_areas), [`ordinance_map_references`](#ordinance_map_references), [`ordinance_spatial_sources`](#ordinance_spatial_sources), [`ordinance_spatial_points`](#ordinance_spatial_points)
- **M5 — Approvals, notifications, audit and system settings:** [`approval_requests`](#approval_requests), [`notifications`](#notifications), [`audit_logs`](#audit_logs), [`system_settings`](#system_settings)
- **M6 — Field incident reporting and ecosystem inventory:** [`ecosystem_records`](#ecosystem_records), [`field_incidents`](#field_incidents), [`field_incident_analysis`](#field_incident_analysis)
- **M7 — MPA MEAT assessment:** [`effectiveness_assessments`](#effectiveness_assessments), [`meat_items`](#meat_items), [`meat_assessment_responses`](#meat_assessment_responses)
- **M8 — Research access requests, grants, credentials and access logs:** [`research_api_clients`](#research_api_clients), [`research_api_access_logs`](#research_api_access_logs), [`research_access_requests`](#research_access_requests), [`research_api_claims`](#research_api_claims), [`research_access_request_items`](#research_access_request_items), [`research_access_request_item_targets`](#research_access_request_item_targets), [`research_access_grants`](#research_access_grants), [`research_access_grant_items`](#research_access_grant_items), [`research_access_grant_item_targets`](#research_access_grant_item_targets)

## M1 — Identity, authentication, sessions and Protected Authority

### roles

- **Model:** `Role` · **Class:** Configuration (reference) · **Defined in:** ppc_mpa_schema.sql
- **Purpose:** Role catalogue. Seeded with exactly two rows: admin (Administrator) and staff (Staff). No researcher or public role exists.
- **Primary key:** `role_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `role_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `role_code` | `varchar(32)` | NO | UK | — | Machine role code; seeded values 'admin' and 'staff'. |
| `role_name` | `varchar(100)` | NO | — | — | Display name of the role. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |

- **Unique:** role_code (roles_role_code_key)

### users

- **Model:** `User` · **Class:** Security · **Defined in:** ppc_mpa_schema.sql; 007; 017; 018
- **Purpose:** Dashboard user accounts (Administrators and Staff only). Researchers and the public are never users. Removal is a permanent soft deletion.
- **Primary key:** `user_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `user_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key; referenced by most tables for actor attribution. |
| `role_id` | `uuid` | NO | FK → `roles.role_id` (RESTRICT) | — | Assigned role (admin or staff). |
| `email` | `varchar(320)` | NO | UK | — | Sign-in email address; stays reserved after removal. |
| `display_name` | `varchar(200)` | NO | — | — | Name shown in the interface. |
| `password_hash` | `text` | YES | — | — | Structural slot for the application's password hash (never plaintext). Sensitive. |
| `must_change_password` | `boolean` | NO | — | false | Forces a password change at next sign-in. |
| `status` | `user_status` | NO | — | 'active' | Account status: active, inactive, suspended. |
| `last_login_at` | `timestamptz` | YES | — | — | Last successful sign-in time. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger set_updated_at). |
| `deleted_at` | `timestamptz` | YES | — | — | Permanent removal (soft deletion) time; NULL = not removed. Added by migration 018. |

- **Unique:** email (users_email_key); unique expression index idx_users_email_lower_unique ON LOWER(email) (case-insensitive uniqueness)
- **Check:** users_removed_not_active_chk: deleted_at IS NULL OR status <> 'active'
- **Indexes:** idx_users_role_id (role_id); idx_users_status (status)
- **Triggers:** trg_users_updated_at; trg_users_removal_guard (018: after removal, deleted_at, status, role_id, email and password_hash cannot change); trg_authority_holder_user_guard (017: a user with a non-revoked Protected Authority assignment must stay an active Admin)

### protected_authority_holders

- **Model:** `ProtectedAuthorityHolder` · **Class:** Security + historical · **Defined in:** 017
- **Purpose:** Protected (Account) Authority assignments: an additional security assignment held by an active Admin, with TOTP step-up state. Append-only history; never deleted.
- **Primary key:** `holder_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `holder_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `user_id` | `uuid` | NO | FK → `users.user_id` (RESTRICT) | — | Admin holding (or who held) the authority. |
| `status` | `varchar(24)` | NO | — | 'pending_enrollment' | pending_enrollment, active, revoked. |
| `granted_how` | `varchar(16)` | NO | — | — | bootstrap, transfer, recovery. |
| `granted_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Granting user (NULL only for bootstrap/recovery). |
| `granted_at` | `timestamptz` | NO | — | now() | Grant time. |
| `activated_at` | `timestamptz` | YES | — | — | Time enrollment completed. |
| `revoked_at` | `timestamptz` | YES | — | — | Revocation time. |
| `revoked_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Revoking user. |
| `revoke_reason` | `text` | YES | — | — | Revocation reason (required when revoked). |
| `totp_secret_enc` | `bytea` | YES | — | — | Encrypted authenticator (TOTP) secret - structural only, never plaintext. Sensitive. |
| `totp_enrolled_at` | `timestamptz` | YES | — | — | Authenticator enrollment time. |
| `totp_last_counter` | `bigint` | YES | — | — | Last accepted TOTP time-step (replay protection). |
| `failed_attempts` | `integer` | NO | — | 0 | Step-up failure counter (lockout). |
| `locked_until` | `timestamptz` | YES | — | — | Lockout end time. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |

- **Unique:** partial unique uq_authority_holder_live_user (user_id) WHERE status <> 'revoked'; partial unique uq_authority_holder_live_bootstrap ((true)) WHERE granted_how = 'bootstrap' AND status <> 'revoked'
- **Check:** chk_authority_holder_status; _granted_how; _granted_by; _failed_attempts; _counter; _status_columns
- **Indexes:** idx_authority_holder_status
- **Triggers:** trg_authority_holder_guard (no DELETE; must start pending; holder must be an active Admin; identity immutable; allowed status moves only); deferred trg_authority_last_holder (the last active holder cannot be removed); trg_authority_holder_updated_at

### authority_requests

- **Model:** `AuthorityRequest` · **Class:** Security + historical · **Defined in:** 017
- **Purpose:** Proposals to add, transfer or revoke Protected Authority, and operator-started recovery, with cosign and waiting windows. Append-only.
- **Primary key:** `request_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `request_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `kind` | `varchar(16)` | NO | — | — | add, revoke, transfer, recovery. |
| `subject_user_id` | `uuid` | NO | FK → `users.user_id` (RESTRICT) | — | Admin the request is about (nominee or holder). |
| `proposed_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Proposing holder (NULL only for recovery). |
| `cosigned_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Cosigning user (distinct from proposer and subject). |
| `cosigned_at` | `timestamptz` | YES | — | — | Cosign time (set together with cosigned_by). |
| `state` | `varchar(16)` | NO | — | 'proposed' | proposed, accepted, cancelled, completed, expired. |
| `reason` | `text` | YES | — | — | Reason. |
| `not_before` | `timestamptz` | YES | — | — | Waiting-period end. |
| `expires_at` | `timestamptz` | NO | — | — | Expiry (after created_at). |
| `decided_at` | `timestamptz` | YES | — | — | Terminal-state time. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |

- **Unique:** partial unique uq_authority_request_open (kind, subject_user_id) WHERE state IN ('proposed','accepted')
- **Check:** chk_authority_request_kind; _state; _proposer; _distinct_cosigner; _target_cannot_cosign; _nominee_not_proposer; _cosign_pair; _window; _decided
- **Indexes:** idx_authority_request_state (state, expires_at)
- **Triggers:** trg_authority_request_guard (no DELETE; must start proposed; terminal states immutable; identity immutable); trg_authority_request_updated_at

### identity_refresh_token_sessions

- **Model:** `RefreshTokenSession` · **Class:** Security (session) · **Defined in:** identity/migrations/0001
- **Purpose:** Server-side record of issued refresh tokens (by JWT ID) so sessions can be rotated, revoked and replay-checked. Django-migrated (identity 0001).
- **Primary key:** `jti`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `jti` | `varchar(255)` | NO | PK | — | JWT ID of the refresh token (natural primary key). |
| `user_id` | `uuid` | NO | logical ref (no FK) | — | Session owner (logical reference to users; NO FK). B-tree indexed. |
| `expires_at` | `timestamptz` | NO | — | — | Refresh token expiry. |
| `revoked_at` | `timestamptz` | YES | — | — | Revocation/rotation time. |
| `created_at` | `timestamptz` | NO | — | (app: auto_now_add) | Creation time (set by Django, no DB default). |

- **Indexes:** Django db_index on user_id (auto-named)

### identity_login_mfa_challenges

- **Model:** `LoginMfaChallenge` · **Class:** Security (verification) · **Defined in:** identity/migrations/0002-0004
- **Purpose:** One-time emailed verification codes for login MFA and email-ownership verification (hashed). Django-migrated (identity 0002-0004).
- **Primary key:** `challenge_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `challenge_id` | `uuid` | NO | PK | (app: uuid4) | Primary key (generated by Django; no DB default). |
| `user_id` | `uuid` | NO | logical ref (no FK) | — | Challenged user (logical reference to users; NO FK). B-tree indexed. |
| `purpose` | `varchar(64)` | NO | — | (app: 'login_mfa') | Challenge purpose (e.g. login_mfa, email verification). |
| `otp_hash` | `varchar(255)` | NO | — | — | Hash of the one-time code (structural; never the code). Sensitive. |
| `created_at` | `timestamptz` | NO | — | (app: auto_now_add) | Creation time. |
| `expires_at` | `timestamptz` | NO | — | — | Code expiry. |
| `last_sent_at` | `timestamptz` | NO | — | (app: auto_now_add) | Last (re)send time, for resend cooldown. |
| `consumed_at` | `timestamptz` | YES | — | — | Successful use time. |
| `invalidated_at` | `timestamptz` | YES | — | — | Invalidation time. |
| `attempt_count` | `smallint` | NO | — | (app: 0) | Failed attempts (PositiveSmallIntegerField => CHECK >= 0). |
| `max_attempts` | `smallint` | NO | — | (app: 5) | Attempt limit (CHECK >= 0). |
| `target_email` | `varchar(320)` | YES | — | — | Email the code was sent to (migration 0003). |

- **Check:** Django PositiveSmallIntegerField checks attempt_count >= 0, max_attempts >= 0 (auto-named)
- **Indexes:** identity_mfa_user_purpose_idx (user_id, purpose, consumed_at, invalidated_at); identity_mfa_expires_idx (expires_at); Django db_index on user_id

### identity_user_email_verifications

- **Model:** `UserEmailVerification` · **Class:** Security (verification state) · **Defined in:** identity/migrations/0003
- **Purpose:** Email-ownership verification state per user (one row per user). Django-migrated (identity 0003).
- **Primary key:** `user_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `user_id` | `uuid` | NO | PK; logical ref (no FK) | — | Primary key AND logical reference to users.user_id (NO FK) => 1:0..1 with users. |
| `email_verified` | `boolean` | NO | — | (app: false) | Whether the current email is verified. |
| `verified_email` | `varchar(320)` | YES | — | — | The email address that was verified. |
| `email_verified_at` | `timestamptz` | YES | — | — | Verification time. |
| `created_at` | `timestamptz` | NO | — | (app: auto_now_add) | Creation time. |
| `updated_at` | `timestamptz` | NO | — | (app: auto_now) | Last update time (set by Django). |

- **Check:** identity_email_verification_state_consistent: (email_verified = false AND verified_email, email_verified_at NULL) OR (email_verified = true AND both set)

## M2 — MPA profiles, spatial components and boundary versions

### mpas

- **Model:** `Mpa` · **Class:** Operational (master record) · **Defined in:** ppc_mpa_schema.sql; 002; 009
- **Purpose:** MPA identity and non-spatial attributes. Boundary geometry is not stored here; it lives in component boundary versions.
- **Primary key:** `mpa_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `mpa_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `legacy_mpa_id` | `varchar(100)` | YES | UK | — | Identifier carried over from the prototype dataset. |
| `name` | `varchar(255)` | NO | — | — | Official MPA name. |
| `short_name` | `varchar(255)` | YES | — | — | Optional short user-facing name. |
| `mpa_type` | `varchar(64)` | NO | — | — | Whole-MPA classification (not a component or zone type). |
| `sitio` | `varchar(255)` | YES | — | — | Sitio (sub-village) location. |
| `barangay` | `varchar(255)` | YES | — | — | Barangay location. |
| `municipality` | `varchar(255)` | YES | — | — | Municipality or city. |
| `province` | `varchar(255)` | YES | — | — | Province. |
| `declared_area_ha` | `numeric(14,4)` | YES | — | — | Legally declared MPA-wide area in hectares (from ordinances). Never overwritten by GIS-calculated area. |
| `location_description` | `text` | YES | — | — | Free-text location description. |
| `status` | `mpa_status` | NO | — | 'active' | MPA status: active, pending, review, archived. |
| `date_established` | `date` | YES | — | — | Establishment date. Used by MEAT scoring for MPA-age eligibility (application logic; no FK). |
| `public_description` | `text` | YES | — | — | Public-facing description. |
| `public_history` | `text` | YES | — | — | Public-facing history text. |
| `created_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | User who created the record. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |
| `deleted_at` | `timestamptz` | YES | — | — | Legacy soft-delete compatibility only; not an archive timestamp. |
| `archived_at` | `timestamptz` | YES | — | — | Time of the current archive state (cleared on reactivation). |
| `archived_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Actor of the current archive state. |
| `archive_reason` | `text` | YES | — | — | Reason for the current archive state; past reasons live in audit_logs. |

- **Check:** ck_mpas_declared_area_nonnegative: declared_area_ha IS NULL OR declared_area_ha >= 0
- **Check:** ck_mpas_nonarchived_clears_archive_metadata (NOT VALID): status = 'archived' OR all archive_* columns are NULL
- **Indexes:** idx_mpas_name; idx_mpas_mpa_type; idx_mpas_status; idx_mpas_barangay
- **Triggers:** trg_mpas_updated_at; trg_require_mpa_archive_timestamp (archiving requires archived_at; an existing archive date cannot be cleared while archived)
- **Note:** Calculated area is never stored: it is derived as ST_Area(geometry::geography)/10000 (hectares) from eligible current component boundary versions; incomplete geometry yields NULL, never a partial total.

### mpa_spatial_components

- **Model:** `MpaSpatialComponent` · **Class:** Operational · **Defined in:** ppc_mpa_schema.sql; 001; 002
- **Purpose:** Stable identity of an MPA component (e.g. core zone, buffer zone, sanctuary) with hierarchy, display order and lifecycle. Geometry history is held in mpa_component_boundary_versions.
- **Primary key:** `spatial_component_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `spatial_component_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `mpa_id` | `uuid` | NO | FK → `mpas.mpa_id` (RESTRICT); FK → `mpa_spatial_components.mpa_id` (RESTRICT) composite | — | Owning MPA. |
| `ordinance_id` | `uuid` | YES | FK → `ordinances.ordinance_id` (RESTRICT) | — | Legacy establishing-ordinance column kept for compatibility; source_ordinance_id is the authoritative name. |
| `parent_component_id` | `uuid` | YES | FK → `mpa_spatial_components.spatial_component_id` (RESTRICT); FK → `mpa_spatial_components.spatial_component_id` (RESTRICT) composite | — | Parent component (self-reference); NULL = top-level component. Parent must belong to the same MPA. |
| `name` | `varchar(255)` | NO | — | — | Component name. |
| `component_type` | `varchar(100)` | NO | — | — | Internal management zone or component classification. |
| `zone_name` | `varchar(255)` | YES | — | — | Zone name as written in the source. |
| `site_name` | `varchar(255)` | YES | — | — | Site name. |
| `boundary_description` | `text` | YES | — | — | Textual boundary description. |
| `boundary` | `geometry(MultiPolygon,4326)` | YES | — | — | LEGACY component geometry kept for compatibility (public fallback only, labelled). Authoritative geometry is in boundary versions. |
| `geometry_status` | `geometry_lifecycle_status` | NO | — | 'candidate' | Legacy geometry lifecycle: candidate, needs_review, verified, published, rejected. |
| `verification_status` | `verification_status` | NO | — | 'unreviewed' | Legacy verification state: unreviewed, reviewed, verified, rejected, unresolved. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |
| `display_order` | `integer` | NO | — | 0 | Ordering among siblings (>= 0). |
| `status` | `spatial_component_status` | NO | — | 'active' | Component lifecycle: active, retired (independent of boundary-version lifecycle). |
| `retired_at` | `timestamptz` | YES | — | — | Time of the current retirement. |
| `retired_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Actor of the current retirement. |
| `retirement_reason` | `text` | YES | — | — | Reason for the current retirement. |
| `source_ordinance_id` | `uuid` | YES | FK → `ordinances.ordinance_id` (RESTRICT) | — | Establishing/legal source ordinance of the component. |

- **Unique:** uq_mpa_spatial_components_id_mpa (spatial_component_id, mpa_id) - target of the composite same-MPA foreign keys
- **Check:** ck_mpa_spatial_components_display_order_nonnegative: display_order >= 0
- **Check:** ck_mpa_components_retired_requires_timestamp (NOT VALID): status <> 'retired' OR retired_at IS NOT NULL
- **Check:** ck_mpa_components_active_clears_retirement_metadata (NOT VALID): status = 'retired' OR retirement columns are NULL
- **Indexes:** idx_mpa_components_mpa_id; idx_mpa_components_ordinance_id; idx_mpa_components_type; idx_mpa_components_mpa_parent_order (mpa_id, parent_component_id, display_order); idx_mpa_components_source_ordinance; idx_mpa_components_status; GiST idx_mpa_components_boundary_gist (boundary)
- **Triggers:** trg_mpa_components_updated_at
- **Note:** Parent-cycle prevention and "child boundary lies within its active parent" are enforced by the backend service layer, not by SQL.

### mpa_component_boundary_versions

- **Model:** `MpaComponentBoundaryVersion` · **Class:** Operational + historical · **Defined in:** 001; 009
- **Purpose:** AUTHORITATIVE boundary geometry history of each spatial component. At most one current version per component. Public output uses current + verified versions only.
- **Primary key:** `boundary_version_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `boundary_version_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `spatial_component_id` | `uuid` | NO | FK → `mpa_spatial_components.spatial_component_id` (RESTRICT) | — | Component this version belongs to. |
| `geometry` | `geometry(MultiPolygon,4326)` | YES | — | — | Canonical normalized boundary geometry (WGS 84). Must be non-empty and valid when current or verified. |
| `status` | `boundary_version_status` | NO | — | 'draft' | Version lifecycle: draft, pending, current, historical, rejected. |
| `verification_status` | `verification_status` | YES | — | — | Verification state (nullable to keep legacy unknown distinct from explicit unreviewed). |
| `verified_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Admin who recorded final verification. |
| `verified_at` | `timestamptz` | YES | — | — | Verification time. |
| `verification_note` | `text` | YES | — | — | Reviewer note. |
| `source_checked` | `boolean` | YES | — | — | Reviewer confirmation that the source aligns with this version (NULL = unknown legacy). |
| `created_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | User who created the version. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time (not the legal effective date). |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |
| `source_ordinance_id` | `uuid` | YES | FK → `ordinances.ordinance_id` (RESTRICT) | — | Ordinance supporting this exact boundary revision. |
| `effective_date` | `date` | YES | — | — | Legal or operational effective date of the version. |
| `declared_area_ha` | `numeric(14,4)` | YES | — | — | Source/legal declared area for this version (hectares); never replaced by calculated area. |
| `coordinate_source` | `jsonb` | YES | — | — | Original coordinate input metadata kept with the normalized geometry (migration 009). |

- **Unique:** uq_mpa_component_boundary_versions_id_component (boundary_version_id, spatial_component_id) - target of composite FKs
- **Unique:** partial unique index uq_mpa_component_boundary_versions_current (spatial_component_id) WHERE status = 'current' - one current version per component
- **Check:** ck_mpa_component_boundary_versions_declared_area_nonnegative
- **Check:** ck_mpa_component_boundary_versions_current_usable_geometry: status <> 'current' OR geometry is non-NULL, non-empty and ST_IsValid
- **Check:** ck_mpa_component_boundary_versions_verified_usable_geometry: same geometry rule when verification_status = 'verified'
- **Indexes:** idx_mpa_boundary_versions_component_status; idx_mpa_boundary_versions_verification_status; idx_mpa_boundary_versions_effective_date; idx_mpa_boundary_versions_source_ordinance; GiST idx_mpa_component_boundary_versions_geometry_gist (geometry)
- **Triggers:** trg_mpa_component_boundary_versions_updated_at

### mpa_geometries

- **Model:** `MpaGeometry` · **Class:** Historical (legacy) · **Defined in:** ppc_mpa_schema.sql; 001 (comment)
- **Purpose:** Legacy MPA-level geometry history retained without destructive backfill. Not the authoritative write target.
- **Primary key:** `geometry_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `geometry_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `mpa_id` | `uuid` | NO | FK → `mpas.mpa_id` (RESTRICT) | — | MPA the geometry belongs to. |
| `geometry` | `geometry(MultiPolygon,4326)` | YES | — | — | Legacy MPA-level boundary geometry (WGS 84). |
| `geometry_status` | `geometry_lifecycle_status` | NO | — | 'candidate' | candidate, needs_review, verified, published, rejected. |
| `verification_status` | `verification_status` | NO | — | 'unreviewed' | unreviewed, reviewed, verified, rejected, unresolved. |
| `source_type` | `varchar(64)` | YES | — | — | Origin of the geometry. |
| `is_current` | `boolean` | NO | — | false | Current legacy geometry flag (at most one per MPA). |
| `verified_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Verifying user. |
| `verified_at` | `timestamptz` | YES | — | — | Verification time. |
| `created_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Creating user. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |

- **Check:** (auto-named mpa_geometries_check) is_current = false OR (geometry IS NOT NULL AND geometry_status IN ('verified','published') AND verification_status = 'verified')
- **Unique:** partial unique index uq_mpa_geometries_current (mpa_id) WHERE is_current = true
- **Indexes:** idx_mpa_geometries_mpa_id; idx_mpa_geometries_status; GiST idx_mpa_geometries_geometry_gist (geometry)
- **Triggers:** trg_mpa_geometries_updated_at

## M3 — Ordinances, legal provisions, relationships and activity icons

### ordinances

- **Model:** `Ordinance` · **Class:** Operational (legal record) · **Defined in:** ppc_mpa_schema.sql; 002
- **Purpose:** Ordinance (legal instrument) records. Legal status (active/amended/replaced/repealed) is separate from administrative lifecycle status (active/retired).
- **Primary key:** `ordinance_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `ordinance_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `legacy_ordinance_id` | `varchar(100)` | YES | UK | — | Identifier carried over from the prototype dataset. |
| `ordinance_number` | `varchar(100)` | NO | — | — | Official ordinance number. |
| `title` | `text` | NO | — | — | Ordinance title. |
| `summary` | `text` | YES | — | — | Summary text. |
| `date_enacted` | `date` | YES | — | — | Enactment date (nullable: no fabricated dates). |
| `effectivity_date` | `date` | YES | — | — | Effectivity date. |
| `issuing_body` | `varchar(255)` | NO | — | — | Enacting body (e.g. Sangguniang Panlungsod). |
| `source_reference` | `text` | YES | — | — | Source citation. |
| `legal_status` | `ordinance_status` | NO | — | 'active' | Legal meaning: active, amended, replaced, repealed. |
| `is_active` | `boolean` | NO | — | true | DEPRECATED compatibility flag; lifecycle_status is authoritative. |
| `created_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Creating user. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |
| `deleted_at` | `timestamptz` | YES | — | — | Legacy soft-delete compatibility only (distinct from repeal and retirement). |
| `lifecycle_status` | `ordinance_lifecycle_status` | NO | — | 'active' | Administrative availability: active, retired. |
| `retired_at` | `timestamptz` | YES | — | — | Time of the current administrative retirement. |
| `retired_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Actor of the current retirement. |
| `retirement_reason` | `text` | YES | — | — | Reason for the current retirement. |

- **Unique:** legacy_ordinance_id (ordinances_legacy_ordinance_id_key); partial unique index uq_ordinances_known_identity (issuing_body, ordinance_number, date_enacted) WHERE date_enacted IS NOT NULL
- **Check:** ck_ordinances_retired_requires_timestamp (NOT VALID); ck_ordinances_active_clears_retirement_metadata (NOT VALID)
- **Indexes:** idx_ordinances_number; idx_ordinances_status (legal_status); idx_ordinances_date (date_enacted); idx_ordinances_lifecycle_legal_status
- **Triggers:** trg_ordinances_updated_at

### ordinance_mpas

- **Model:** `OrdinanceMpa` · **Class:** Junction (association) · **Defined in:** ppc_mpa_schema.sql
- **Purpose:** Many-to-many association between ordinances and the MPAs they apply to.
- **Primary key:** `ordinance_id, mpa_id` (composite)

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `ordinance_id` | `uuid` | NO | PK; FK → `ordinances.ordinance_id` (RESTRICT) | — | Linked ordinance (part of composite PK). |
| `mpa_id` | `uuid` | NO | PK; FK → `mpas.mpa_id` (RESTRICT) | — | Linked MPA (part of composite PK). |
| `relationship_scope` | `varchar(64)` | NO | — | 'applicable' | Nature of the association. |
| `is_primary` | `boolean` | NO | — | false | Annotation only; no "exactly one primary" rule is enforced. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |

- **Indexes:** idx_ordinance_mpas_mpa_id (mpa_id)

### source_documents

- **Model:** `SourceDocument` · **Class:** Operational (evidence registry) · **Defined in:** ppc_mpa_schema.sql; 003 (comments)
- **Purpose:** Registry of ordinance source documents. Binaries are kept in external storage; only the storage key and metadata are stored. Each document belongs to one ordinance.
- **Primary key:** `source_document_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `source_document_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `ordinance_id` | `uuid` | NO | FK → `ordinances.ordinance_id` (RESTRICT) | — | Owning ordinance. |
| `file_name` | `varchar(500)` | NO | — | — | Original file name. |
| `document_type` | `varchar(100)` | YES | — | — | Document type. |
| `mime_type` | `varchar(150)` | YES | — | — | MIME type. |
| `storage_key` | `text` | NO | — | — | External storage locator (no binary in PostgreSQL). |
| `page_count` | `integer` | YES | — | — | Page count (>= 0). |
| `checksum` | `varchar(128)` | YES | — | — | File checksum. |
| `uploaded_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Uploading user. |
| `uploaded_at` | `timestamptz` | NO | — | now() | Upload time. |
| `verification_status` | `verification_status` | NO | — | 'unreviewed' | Document review state. |
| `metadata` | `jsonb` | YES | — | — | Additional document metadata. |

- **Check:** (auto-named) page_count IS NULL OR page_count >= 0
- **Indexes:** idx_source_documents_ordinance

### ordinance_dates

- **Model:** `OrdinanceDate` · **Class:** Operational (legal provenance) · **Defined in:** ppc_mpa_schema.sql
- **Purpose:** Additional role-tagged legal dates of an ordinance, each with optional source evidence.
- **Primary key:** `ordinance_date_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `ordinance_date_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `ordinance_id` | `uuid` | NO | FK → `ordinances.ordinance_id` (RESTRICT) | — | Owning ordinance. |
| `date_role` | `varchar(64)` | NO | — | — | Role of the date (free text). |
| `date_value` | `date` | NO | — | — | The date. |
| `source_document_id` | `uuid` | YES | FK → `source_documents.source_document_id` (SET NULL) | — | Supporting source document. |
| `source_page` | `integer` | YES | — | — | Source page (> 0). |
| `verification_status` | `verification_status` | NO | — | 'unreviewed' | Review state. |
| `provenance` | `jsonb` | YES | — | — | Extraction provenance. |

- **Check:** (auto-named) source_page IS NULL OR source_page > 0
- **Indexes:** idx_ordinance_dates_ordinance

### ordinance_sections

- **Model:** `OrdinanceSection` · **Class:** Operational (legal text) · **Defined in:** ppc_mpa_schema.sql
- **Purpose:** Ordered sections of an ordinance's text.
- **Primary key:** `section_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `section_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `ordinance_id` | `uuid` | NO | FK → `ordinances.ordinance_id` (RESTRICT) | — | Owning ordinance. |
| `source_document_id` | `uuid` | YES | FK → `source_documents.source_document_id` (SET NULL) | — | Source document. |
| `section_label` | `varchar(100)` | NO | — | — | Section label (e.g. "Section 3"). |
| `sequence_number` | `integer` | NO | — | — | Display order (>= 0). |
| `title` | `text` | YES | — | — | Section title. |
| `content` | `text` | NO | — | — | Section text. |
| `category` | `varchar(80)` | YES | — | — | Section category. |
| `source_page` | `integer` | YES | — | — | Source page (> 0). |
| `source_reference` | `text` | YES | — | — | Source locator. |
| `verification_status` | `verification_status` | NO | — | 'unreviewed' | Review state. |
| `provenance` | `jsonb` | YES | — | — | Extraction provenance. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |

- **Unique:** (ordinance_id, section_label) (auto-named ordinance_sections_ordinance_id_section_label_key)
- **Check:** (auto-named) sequence_number >= 0; source_page IS NULL OR source_page > 0
- **Indexes:** idx_ordinance_sections_ordinance; idx_ordinance_sections_order (ordinance_id, sequence_number)
- **Triggers:** trg_ordinance_sections_updated_at

### ordinance_rules

- **Model:** `OrdinanceRule` · **Class:** Operational (regulatory provisions) · **Defined in:** ppc_mpa_schema.sql; 002; 008; 019
- **Purpose:** Regulatory provisions (prohibited/permitted/conditional activities, penalties, etc.). NULL spatial_component_id = applies to the Entire MPA; non-NULL = exactly that component (no parent/child inheritance).
- **Primary key:** `rule_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `rule_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `ordinance_id` | `uuid` | NO | FK → `ordinances.ordinance_id` (RESTRICT) | — | Ordinance that establishes the rule. |
| `section_id` | `uuid` | YES | FK → `ordinance_sections.section_id` (RESTRICT) | — | Section the rule comes from. |
| `spatial_component_id` | `uuid` | YES | FK → `mpa_spatial_components.spatial_component_id` (RESTRICT) | — | Exact component scope; NULL = Entire MPA. |
| `source_document_id` | `uuid` | YES | FK → `source_documents.source_document_id` (SET NULL) | — | Source document. |
| `rule_type` | `ordinance_rule_type` | NO | — | — | prohibited, conditional, exception, penalty, management, governance, other, permitted. |
| `description` | `text` | NO | — | — | Rule text or explanation. |
| `scope` | `varchar(80)` | YES | — | — | Legacy textual scope. |
| `icon_key` | `varchar(100)` | YES | — | — | Activity icon key: a bundled icon key, or 'custom:&lt;uuid>' for a stored custom icon. |
| `source_page` | `integer` | YES | — | — | Source page (> 0). |
| `verification_status` | `verification_status` | NO | — | 'unreviewed' | Review state. |
| `provenance` | `jsonb` | YES | — | — | Extraction provenance. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |
| `rule_label` | `text` | YES | — | — | Short activity/penalty label (migration 008). |
| `penalty_amount` | `numeric(14,2)` | YES | — | — | Penalty amount; only for rule_type = 'penalty', >= 0. |
| `penalty_currency` | `char(3)` | YES | — | — | ISO-style uppercase currency code (e.g. PHP); only with a penalty amount. |
| `custom_icon_id` | `uuid` | YES | FK → `activity_icons.activity_icon_id` (RESTRICT); GEN | GENERATED ALWAYS AS (CASE WHEN icon_key ~ '^custom:&lt;uuid>$' THEN substr(icon_key, 8)::uuid END) STORED | GENERATED column (migration 019): the UUID parsed from icon_key when it matches 'custom:&lt;uuid>', else NULL. Read-only; drives the FK to activity_icons. |

- **Check:** ck_ordinance_rules_penalty_amount_valid: penalty_amount IS NULL OR (penalty_amount >= 0 AND rule_type = 'penalty')
- **Check:** ck_ordinance_rules_penalty_currency_valid: penalty_currency IS NULL OR (rule_type = 'penalty' AND penalty_amount IS NOT NULL AND penalty_currency ~ '^[A-Z]{3}$')
- **Check:** ordinance_rules_custom_icon_format_chk: icon_key IS NULL OR icon_key does not start with 'custom:' OR custom_icon_id IS NOT NULL
- **Check:** (auto-named) source_page IS NULL OR source_page > 0
- **Indexes:** idx_ordinance_rules_ordinance; idx_ordinance_rules_type (ordinance_id, rule_type); partial ordinance_rules_custom_icon_idx (custom_icon_id) WHERE custom_icon_id IS NOT NULL
- **Triggers:** trg_ordinance_rules_updated_at
- **Note:** A scoped rule's component must belong to an MPA linked to the rule's ordinance through ordinance_mpas - enforced by the backend, not by SQL.

### ordinance_relationships

- **Model:** `OrdinanceRelationship` · **Class:** Operational (legal history) · **Defined in:** ppc_mpa_schema.sql; 002
- **Purpose:** Directed legal relationships between two ordinances (amends, replaces, repeals, references).
- **Primary key:** `relationship_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `relationship_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `source_ordinance_id` | `uuid` | NO | FK → `ordinances.ordinance_id` (RESTRICT) | — | Acting ordinance (e.g. the amending one). |
| `target_ordinance_id` | `uuid` | NO | FK → `ordinances.ordinance_id` (RESTRICT) | — | Affected ordinance. |
| `relationship_type` | `ordinance_relationship_type` | NO | — | — | amends, replaces, repeals, references. |
| `affected_section` | `varchar(100)` | YES | — | — | Affected section label. |
| `source_document_id` | `uuid` | YES | FK → `source_documents.source_document_id` (SET NULL) | — | Supporting source document. |
| `source_page` | `integer` | YES | — | — | Source page (> 0). |
| `source_reference` | `text` | YES | — | — | Source locator. |
| `verification_status` | `verification_status` | NO | — | 'unreviewed' | Review state. |
| `created_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Creating user. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `effective_date` | `date` | YES | — | — | Legal effective date of the relationship (migration 002). |
| `note` | `text` | YES | — | — | Explanatory note (migration 002). |

- **Unique:** (source_ordinance_id, target_ordinance_id, relationship_type) (auto-named)
- **Check:** (auto-named) source_ordinance_id <> target_ordinance_id (no self-link); source_page IS NULL OR > 0
- **Indexes:** idx_ordinance_relationships_source; idx_ordinance_relationships_target
- **Note:** "Related ordinances must share at least one MPA" is an application rule (backend), not a SQL constraint.

### activity_icons

- **Model:** `ActivityIcon` · **Class:** Configuration (reference asset) · **Defined in:** 019
- **Purpose:** Custom activity pictograms (normalized PNG stored in the database) referenced by rules through icon_key = 'custom:&lt;uuid>'. Capacity 200.
- **Primary key:** `activity_icon_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `activity_icon_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `name` | `varchar(80)` | NO | — | — | Icon name (trimmed, non-empty; unique per category ignoring case). |
| `category` | `varchar(16)` | NO | — | — | allowed or prohibited. |
| `image` | `bytea` | NO | — | — | Normalized PNG bytes (67 B - 300 KiB, PNG signature checked). |
| `image_sha256` | `char(64)` | NO | — | — | Hex SHA-256 of image; must equal encode(sha256(image),'hex'). |
| `width` | `smallint` | NO | — | — | Pixel width (1-256). |
| `height` | `smallint` | NO | — | — | Pixel height (1-256). |
| `is_active` | `boolean` | NO | — | true | Whether the icon is offered for new rules. |
| `created_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Creating user. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |

- **Unique:** activity_icons_category_name_uq (category, lower(name)); activity_icons_category_image_uq (category, image_sha256)
- **Check:** activity_icons_name_chk; activity_icons_category_chk (allowed/prohibited); activity_icons_dimensions_chk; activity_icons_image_chk (size, PNG signature, hash match)
- **Triggers:** trg_activity_icons_guard (image, hash, size, creation data immutable; category of a referenced icon cannot change); trg_activity_icons_capacity (max 200 icons under an advisory lock); trg_activity_icons_updated_at

## M4 — Ordinance spatial provenance (declared areas, map references, coordinate sources)

### ordinance_declared_areas

- **Model:** `OrdinanceDeclaredArea` · **Class:** Operational (legal provenance) · **Defined in:** ppc_mpa_schema.sql; 003
- **Purpose:** Areas declared in ordinance text, optionally for a specific component. Never replaced by calculated geometry area.
- **Primary key:** `declared_area_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `declared_area_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `ordinance_id` | `uuid` | NO | FK → `ordinances.ordinance_id` (RESTRICT) | — | Declaring ordinance. |
| `spatial_component_id` | `uuid` | YES | FK → `mpa_spatial_components.spatial_component_id` (RESTRICT) | — | Component the area applies to (NULL = MPA-wide or unspecified). |
| `source_document_id` | `uuid` | YES | FK → `source_documents.source_document_id` (RESTRICT) | — | Supporting source document. |
| `area_name` | `varchar(255)` | YES | — | — | Name of the declared area. |
| `declared_value` | `numeric(14,4)` | NO | — | — | Declared numeric value (>= 0), in unit. |
| `unit` | `varchar(32)` | NO | — | — | Declared unit as written. |
| `scope` | `text` | YES | — | — | Scope text. |
| `area_type` | `varchar(80)` | YES | — | — | Area type. |
| `source_page` | `integer` | YES | — | — | Source page (> 0). |
| `verification_status` | `verification_status` | NO | — | 'unreviewed' | Review state. |
| `provenance` | `jsonb` | YES | — | — | Extraction provenance. |
| `raw_declared_value` | `text` | YES | — | — | Original value text (migration 003). |
| `source_reference` | `text` | YES | — | — | Source locator (migration 003). |

- **Check:** (auto-named) declared_value >= 0; source_page IS NULL OR > 0
- **Indexes:** idx_declared_areas_ordinance

### ordinance_map_references

- **Model:** `OrdinanceMapReference` · **Class:** Operational (legal provenance) · **Defined in:** ppc_mpa_schema.sql; 003
- **Purpose:** Map annexes and map references cited by an ordinance.
- **Primary key:** `map_reference_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `map_reference_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `ordinance_id` | `uuid` | NO | FK → `ordinances.ordinance_id` (RESTRICT) | — | Citing ordinance. |
| `source_document_id` | `uuid` | YES | FK → `source_documents.source_document_id` (RESTRICT) | — | Source document containing the map. |
| `label` | `varchar(255)` | NO | — | — | Map label. |
| `reference_type` | `varchar(64)` | NO | — | — | Reference type. |
| `description` | `text` | YES | — | — | Description. |
| `source_page` | `integer` | YES | — | — | Source page (> 0). |
| `verification_status` | `verification_status` | NO | — | 'unreviewed' | Review state. |
| `provenance` | `jsonb` | YES | — | — | Extraction provenance. |
| `source_reference` | `text` | YES | — | — | Flexible map locator (annex, sheet) (migration 003). |

- **Check:** (auto-named) source_page IS NULL OR > 0

### ordinance_spatial_sources

- **Model:** `OrdinanceSpatialSource` · **Class:** Operational (spatial provenance) · **Defined in:** ppc_mpa_schema.sql; 001; 003
- **Purpose:** Verbatim legal boundary descriptions and coordinate tables from ordinances, with CRS metadata, optionally linked to the exact boundary version they support.
- **Primary key:** `spatial_source_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `spatial_source_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `ordinance_id` | `uuid` | NO | FK → `ordinances.ordinance_id` (RESTRICT) | — | Source ordinance. |
| `spatial_component_id` | `uuid` | YES | FK → `mpa_spatial_components.spatial_component_id` (RESTRICT); FK → `mpa_component_boundary_versions.spatial_component_id` (RESTRICT) composite | — | Component described (required when boundary_version_id is set). |
| `source_document_id` | `uuid` | YES | FK → `source_documents.source_document_id` (RESTRICT) | — | Source document. |
| `source_type` | `coordinate_source_type` | NO | — | 'unknown' | geographic-dms, geographic-decimal, projected, local-grid, bearing-distance, unknown, geographic-ddm, projected-xy, textual-boundary, map-reference. |
| `coordinate_table_label` | `varchar(255)` | YES | — | — | Label of the coordinate table. |
| `raw_legal_description` | `text` | YES | — | — | Verbatim legal boundary wording. |
| `raw_coordinate_text` | `text` | YES | — | — | Verbatim coordinate text (no CRS inference). |
| `source_page` | `integer` | YES | — | — | Source page (> 0). |
| `source_reference` | `text` | YES | — | — | Source locator. |
| `axis_description` | `text` | YES | — | — | Axis order description. |
| `units` | `varchar(64)` | YES | — | — | Source units. |
| `crs_raw_text` | `text` | YES | — | — | CRS text as written. |
| `datum` | `text` | YES | — | — | Source datum. |
| `projection` | `text` | YES | — | — | Source projection. |
| `grid_zone` | `text` | YES | — | — | Grid zone. |
| `epsg_code` | `varchar(32)` | YES | — | — | Source EPSG code when known (never inferred). |
| `verification_status` | `verification_status` | NO | — | 'unreviewed' | Source-record review state. |
| `unresolved_note` | `text` | YES | — | — | Notes on unresolved issues. |
| `provenance` | `jsonb` | YES | — | — | Extraction provenance. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |
| `boundary_version_id` | `uuid` | YES | FK → `mpa_component_boundary_versions.boundary_version_id` (RESTRICT) composite | — | Exact boundary version this source supports (composite FK with spatial_component_id). |
| `source_x` | `numeric` | YES | — | — | Original projected/local-grid X value (not longitude). |
| `source_y` | `numeric` | YES | — | — | Original projected/local-grid Y value (not latitude). |
| `map_reference_id` | `uuid` | YES | FK → `ordinance_map_references.map_reference_id` (RESTRICT) | — | Linked map reference. |

- **Check:** ck_ordinance_spatial_sources_version_requires_component: boundary_version_id IS NULL OR spatial_component_id IS NOT NULL; (auto-named) source_page IS NULL OR > 0
- **Indexes:** idx_spatial_sources_ordinance; idx_spatial_sources_type; idx_ordinance_spatial_sources_boundary_version; idx_ordinance_spatial_sources_document; idx_ordinance_spatial_sources_ordinance_page; idx_ordinance_spatial_sources_map_reference
- **Triggers:** trg_spatial_sources_updated_at; trg_preserve_boundary_spatial_source (a row linked to a boundary version cannot be deleted or unlinked)

### ordinance_spatial_points

- **Model:** `OrdinanceSpatialPoint` · **Class:** Operational (spatial provenance) · **Defined in:** ppc_mpa_schema.sql; 003
- **Purpose:** Individual coordinate points parsed from a spatial source, kept verbatim with optional normalized WGS 84 point.
- **Primary key:** `spatial_point_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `spatial_point_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `spatial_source_id` | `uuid` | NO | FK → `ordinance_spatial_sources.spatial_source_id` (RESTRICT) | — | Parent spatial source. |
| `point_label` | `varchar(100)` | YES | — | — | Point label (e.g. "P1"). |
| `raw_coordinate_text` | `text` | YES | — | — | Original point text. |
| `raw_row_text` | `text` | YES | — | — | Original table row text. |
| `candidate_first` | `text` | YES | — | — | First parsed value (not assumed to be longitude). |
| `candidate_second` | `text` | YES | — | — | Second parsed value (not assumed to be latitude). |
| `status` | `spatial_point_status` | NO | — | 'unresolved' | unresolved, unreviewed, verified, rejected. |
| `source_note` | `text` | YES | — | — | Note. |
| `latitude` | `numeric(10,7)` | YES | — | — | Normalized latitude (-90..90); set together with longitude. |
| `longitude` | `numeric(10,7)` | YES | — | — | Normalized longitude (-180..180). |
| `geometry` | `geometry(Point,4326)` | YES | — | — | Normalized point after verification; NULL while unresolved. |
| `verification_status` | `verification_status` | NO | — | 'unreviewed' | Review state. |
| `source_page` | `integer` | YES | — | — | Source page (> 0). |
| `sequence_number` | `integer` | YES | — | — | Order within the source (> 0); required for new rows (trigger). |

- **Unique:** partial unique index uq_ordinance_spatial_points_source_sequence (spatial_source_id, sequence_number) WHERE sequence_number IS NOT NULL
- **Check:** (auto-named) latitude/longitude both NULL or both set; latitude range; longitude range; source_page > 0; ck_ordinance_spatial_points_sequence_positive (NOT VALID)
- **Indexes:** idx_spatial_points_source; GiST idx_ordinance_spatial_points_geometry_gist (geometry)
- **Triggers:** trg_require_sequence_for_new_spatial_points; trg_preserve_boundary_spatial_point (points of a boundary-linked source cannot be deleted or moved)

## M5 — Approvals, notifications, audit and system settings

### approval_requests

- **Model:** `ApprovalRequest` · **Class:** Operational (workflow) + historical · **Defined in:** ppc_mpa_schema.sql; 004; 010; 015
- **Purpose:** Staff-submitted change requests (MPA, component, boundary, ordinance) and their Admin decision. Finalized rows are retained and cannot be hard-deleted.
- **Primary key:** `approval_request_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `approval_request_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `legacy_request_id` | `varchar(100)` | YES | — | — | Prototype request identifier. |
| `request_type` | `approval_request_type` | NO | — | — | ordinance, mpa_boundary, mpa, mpa_component. |
| `action` | `approval_action` | NO | — | — | create, update, delete, archive, retire, reactivate, amend, replace, repeal. |
| `requester_id` | `uuid` | NO | FK → `users.user_id` (RESTRICT) | — | Submitting user. |
| `reviewer_id` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Deciding Admin (set when approved/rejected). |
| `target_entity_type` | `varchar(100)` | YES | logical ref (no FK) | — | LEGACY generic target type (logical reference; no FK). |
| `target_entity_id` | `uuid` | YES | logical ref (no FK) | — | LEGACY generic target id (logical reference; no FK). |
| `status` | `approval_status` | NO | — | 'pending' | pending, approved, rejected. |
| `reason` | `text` | YES | — | — | Requester's reason. |
| `rejection_reason` | `text` | YES | — | — | Rejection reason. |
| `approval_notes` | `text` | YES | — | — | Approval notes. |
| `proposed_payload` | `jsonb` | NO | — | — | Submission-time snapshot of the proposed change. |
| `previous_snapshot` | `jsonb` | YES | — | — | Pre-change snapshot. |
| `submitted_at` | `timestamptz` | NO | — | now() | Submission time. |
| `reviewed_at` | `timestamptz` | YES | — | — | Decision time. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |
| `target_mpa_id` | `uuid` | YES | FK → `mpas.mpa_id` (RESTRICT); FK → `mpa_spatial_components.mpa_id` (RESTRICT) composite NOT VALID; FK → `mpa_spatial_components.mpa_id` (RESTRICT) composite NOT VALID | — | Existing MPA targeted (or MPA of a new component). |
| `target_spatial_component_id` | `uuid` | YES | FK → `mpa_spatial_components.spatial_component_id` (RESTRICT); FK → `mpa_spatial_components.spatial_component_id` (RESTRICT) composite NOT VALID; FK → `mpa_component_boundary_versions.spatial_component_id` (RESTRICT) composite NOT VALID | — | Exact component targeted. |
| `target_boundary_version_id` | `uuid` | YES | FK → `mpa_component_boundary_versions.boundary_version_id` (RESTRICT); FK → `mpa_component_boundary_versions.boundary_version_id` (RESTRICT) composite NOT VALID | — | Exact proposed boundary version. |
| `target_ordinance_id` | `uuid` | YES | FK → `ordinances.ordinance_id` (RESTRICT) | — | Existing ordinance targeted. |
| `result_mpa_id` | `uuid` | YES | FK → `mpas.mpa_id` (RESTRICT) | — | MPA created by an approved create. |
| `result_spatial_component_id` | `uuid` | YES | FK → `mpa_spatial_components.spatial_component_id` (RESTRICT); FK → `mpa_spatial_components.spatial_component_id` (RESTRICT) composite NOT VALID | — | Component created by an approved create. |
| `result_boundary_version_id` | `uuid` | YES | FK → `mpa_component_boundary_versions.boundary_version_id` (RESTRICT) | — | Boundary version actually promoted. |
| `result_ordinance_id` | `uuid` | YES | FK → `ordinances.ordinance_id` (RESTRICT) | — | Ordinance created (or new instrument of an amend/replace/repeal). |
| `decision_note` | `text` | YES | — | — | Decision context. |
| `approved_snapshot` | `jsonb` | YES | — | — | Snapshot of committed normalized state when approval transformed the proposal. |

- **Check:** ck_approval_requests_target_by_type_action (NOT VALID); ck_approval_requests_result_by_type_action (NOT VALID); ck_approval_requests_rejection_reason (NOT VALID)
- **Check:** ck_approval_requests_decision_consistency (NOT VALID; redefined by 010): pending => no reviewer/reviewed_at; approved/rejected => reviewer_id and reviewed_at set. The 004 rule reviewer_id <> requester_id was REMOVED by 010 (Admin self-review path); requester/reviewer separation is otherwise enforced by the service layer.
- **Check:** ck_approval_requests_legal_lifecycle_target; ck_approval_requests_legal_lifecycle_result (015)
- **Unique:** partial unique index uq_approval_requests_pending_boundary_version (target_boundary_version_id) WHERE request_type = 'mpa_boundary' AND status = 'pending'
- **Indexes:** idx_approval_status_type_date; idx_approval_requests_requester_status_submitted; partial idx_approval_requests_pending_queue; partial idx_approval_requests_target_mpa / _target_component / _target_boundary_version / _target_ordinance
- **Triggers:** trg_approvals_updated_at; trg_prevent_final_approval_request_delete (approved/rejected rows cannot be deleted)

### notifications

- **Model:** `Notification` · **Class:** Operational (messaging) · **Defined in:** ppc_mpa_schema.sql; 004
- **Purpose:** In-app notifications to users, optionally linked to an approval request and entity context.
- **Primary key:** `notification_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `notification_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `recipient_user_id` | `uuid` | NO | FK → `users.user_id` (RESTRICT) | — | Recipient user. |
| `request_id` | `uuid` | YES | FK → `approval_requests.approval_request_id` (SET NULL) | — | Related approval request. |
| `mpa_id` | `uuid` | YES | FK → `mpas.mpa_id` (SET NULL) | — | Related MPA. |
| `ordinance_id` | `uuid` | YES | FK → `ordinances.ordinance_id` (SET NULL) | — | Related ordinance. |
| `notification_type` | `varchar(100)` | NO | — | — | Notification type code. |
| `title` | `varchar(255)` | NO | — | — | Title. |
| `message` | `text` | NO | — | — | Message body. |
| `rejection_reason` | `text` | YES | — | — | Rejection reason shown to the recipient. |
| `is_read` | `boolean` | NO | — | false | Read flag. |
| `created_at` | `timestamptz` | NO | — | now() | Creation time. |
| `read_at` | `timestamptz` | YES | — | — | Read time. |
| `spatial_component_id` | `uuid` | YES | FK → `mpa_spatial_components.spatial_component_id` (SET NULL) | — | Related component (migration 004). |
| `boundary_version_id` | `uuid` | YES | FK → `mpa_component_boundary_versions.boundary_version_id` (SET NULL) | — | Related boundary version (migration 004). |
| `deduplication_key` | `text` | YES | — | — | Backend retry key; unique when not NULL. |

- **Unique:** partial unique index uq_notifications_deduplication_key (deduplication_key) WHERE deduplication_key IS NOT NULL
- **Indexes:** idx_notifications_recipient_read_date; partial idx_notifications_request

### audit_logs

- **Model:** `AuditLog` · **Class:** Audit · **Defined in:** ppc_mpa_schema.sql; 004
- **Purpose:** Append-oriented audit history of system and security events. References use SET NULL (except the approval link) so history survives.
- **Primary key:** `audit_log_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `audit_log_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `actor_user_id` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Acting user (NULL for system/command events). |
| `action` | `varchar(150)` | NO | — | — | Action code. |
| `entity_type` | `varchar(100)` | YES | logical ref (no FK) | — | Generic entity type (logical reference; no FK). |
| `entity_id` | `uuid` | YES | logical ref (no FK) | — | Generic entity id (logical reference; no FK). |
| `mpa_id` | `uuid` | YES | FK → `mpas.mpa_id` (SET NULL) | — | Related MPA. |
| `ordinance_id` | `uuid` | YES | FK → `ordinances.ordinance_id` (SET NULL) | — | Related ordinance. |
| `status` | `varchar(32)` | NO | — | — | Outcome status. |
| `module` | `varchar(100)` | YES | — | — | System module. |
| `target_label` | `text` | YES | — | — | Human-readable target label. |
| `details` | `text` | YES | — | — | Details text. |
| `metadata` | `jsonb` | YES | — | — | Structured metadata (never secrets). |
| `ip_address` | `inet` | YES | — | — | Client IP address. |
| `device` | `varchar(64)` | YES | — | — | Device class. |
| `browser` | `text` | YES | — | — | Browser description. |
| `severity` | `varchar(32)` | YES | — | — | Severity. |
| `created_at` | `timestamptz` | NO | — | now() | Event time. |
| `approval_request_id` | `uuid` | YES | FK → `approval_requests.approval_request_id` (RESTRICT) | — | Linked approval decision (migration 004). |

- **Indexes:** idx_audit_created_at; idx_audit_entity (entity_type, entity_id); partial idx_audit_logs_approval_request

### system_settings

- **Model:** `SystemSetting` · **Class:** Configuration · **Defined in:** ppc_mpa_schema.sql
- **Purpose:** Key-value system settings (e.g. public disclosure settings) editable by Admins.
- **Primary key:** `setting_key`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `setting_key` | `varchar(100)` | NO | PK | — | Natural primary key (setting name). |
| `setting_value` | `jsonb` | NO | — | — | Setting value. |
| `updated_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Last updating Admin. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time. |


## M6 — Field incident reporting and ecosystem inventory

### ecosystem_records

- **Model:** `EcosystemRecord` · **Class:** Operational · **Defined in:** ppc_mpa_schema.sql; 003; 013
- **Purpose:** MPA-level ecosystem inventory: baseline (declared coverage) or monitoring (dated observation) records for mangrove, seagrass and coral reef.
- **Primary key:** `ecosystem_record_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `ecosystem_record_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `mpa_id` | `uuid` | NO | FK → `mpas.mpa_id` (RESTRICT) | — | MPA the record describes. |
| `ecosystem_type` | `varchar(64)` | NO | — | — | Ecosystem type; verified rows must be mangrove, seagrass or coral-reef. |
| `area_value` | `numeric(14,4)` | YES | — | — | Recorded area (>= 0) in area_unit. Not aggregated or inferred. |
| `area_unit` | `varchar(32)` | NO | — | 'hectares' | Area unit. |
| `observation_date` | `date` | YES | — | — | Observation date; required for monitoring records. |
| `status` | `varchar(32)` | YES | — | — | Free-text status; 'SIMULATED' rows can never be verified. |
| `source_reference` | `text` | YES | — | — | Source locator. |
| `recorded_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Recording user. |
| `notes` | `text` | YES | — | — | Notes. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |
| `record_kind` | `ecosystem_record_kind` | YES | — | — | baseline, monitoring, or NULL (unclassified legacy). |
| `source_document_id` | `uuid` | YES | FK → `source_documents.source_document_id` (RESTRICT) | — | Supporting source document. |
| `verification_status` | `verification_status` | NO | — | 'unreviewed' | Restricted by check to unreviewed or verified (migration 013). |
| `verified_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Admin who verified. |
| `verified_at` | `timestamptz` | YES | — | — | Verification time (set iff verified). |

- **Check:** ck_ecosystem_monitoring_requires_observation_date (NOT VALID); ck_ecosystem_verified_release_quality (verified rows need kind, allowed type, area in hectares, a source, and not SIMULATED); (auto-named) area_value IS NULL OR area_value >= 0
- **Unique:** partial unique index uq_ecosystem_verified_baseline (mpa_id, ecosystem_type) WHERE verification_status = 'verified' AND record_kind = 'baseline'
- **Indexes:** idx_ecosystem_mpa_type; idx_ecosystem_records_mpa_kind; partial idx_ecosystem_records_monitoring_date; idx_ecosystem_records_source_document; partial idx_ecosystem_verified
- **Triggers:** trg_ecosystem_updated_at; trg_ecosystem_verified_immutable (a verified record cannot be edited until returned to unreviewed)

### field_incidents

- **Model:** `FieldIncident` · **Class:** Operational · **Defined in:** ppc_mpa_schema.sql; 006
- **Purpose:** Field incident (violation/enforcement) reports. Review workflow draft -> pending_review -> approved/returned; operational status Open/Investigating/Resolved/Archived.
- **Primary key:** `incident_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `incident_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `mpa_id` | `uuid` | YES | FK → `mpas.mpa_id` (RESTRICT) | — | MPA where the incident occurred (optional). |
| `reported_by` | `uuid` | NO | FK → `users.user_id` (RESTRICT) | — | Reporting user (internal; never public). |
| `violation_type` | `varchar(150)` | YES | — | — | Violation type. |
| `severity` | `varchar(32)` | YES | — | — | Severity. |
| `priority` | `varchar(32)` | YES | — | — | Priority. |
| `status` | `varchar(32)` | NO | — | 'Open' | Operational status: Open, Investigating, Resolved, Archived. |
| `suspects` | `text` | YES | — | — | Suspect details (internal). |
| `evidence_description` | `text` | YES | — | — | Evidence description. |
| `location_description` | `text` | YES | — | — | Location description. |
| `raw_location_text` | `text` | YES | — | — | Location as reported. |
| `location` | `geometry(Point,4326)` | YES | — | — | Exact incident point (WGS 84). Never published; public output uses a generalized location. |
| `notes` | `text` | YES | — | — | Notes. |
| `occurred_at` | `timestamptz` | YES | — | — | When the incident occurred. |
| `report_source` | `incident_report_source` | YES | — | — | staff_observation, witness_report, patrol_report, phone_radio, barangay_agency_referral, other. |
| `source_description` | `text` | YES | — | — | Source details. |
| `location_certainty` | `incident_location_certainty` | YES | — | — | exact, approximate, unknown. |
| `incident_narrative` | `text` | YES | — | — | Narrative. |
| `immediate_action` | `text` | YES | — | — | Action taken immediately. |
| `immediate_response_required` | `boolean` | NO | — | false | Whether immediate response is required. |
| `review_status` | `incident_review_status` | NO | — | 'draft' | draft, pending_review, approved, returned. |
| `reviewed_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Admin reviewer. |
| `reviewed_at` | `timestamptz` | YES | — | — | Review time. |
| `review_feedback` | `text` | YES | — | — | Feedback when returned. |
| `reported_at` | `timestamptz` | NO | — | now() | Report time. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |

- **Check:** ck_field_incidents_operational_status; ck_field_incidents_location_range (longitude -180..180, latitude -90..90)
- **Indexes:** idx_incidents_mpa_status_date; idx_incidents_review_status_date; idx_incidents_reporter_review_status; GiST idx_field_incidents_location_gist (location)
- **Triggers:** trg_incidents_updated_at

### field_incident_analysis

- **Model:** `FieldIncidentAnalysis` · **Class:** Operational (derived, stored) · **Defined in:** ppc_mpa_schema.sql
- **Purpose:** Optional one-to-one stored analysis of an incident (summary, recommended action, risk factors).
- **Primary key:** `analysis_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `analysis_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `incident_id` | `uuid` | NO | FK → `field_incidents.incident_id` (RESTRICT); UK | — | Analysed incident (unique: at most one analysis per incident). |
| `summary` | `text` | YES | — | — | Analysis summary. |
| `recommended_action` | `text` | YES | — | — | Recommended action. |
| `suggested_severity` | `varchar(32)` | YES | — | — | Suggested severity. |
| `priority_level` | `varchar(32)` | YES | — | — | Priority level. |
| `detected_risk_factors` | `jsonb` | YES | — | — | Detected risk factors. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |

- **Unique:** incident_id (auto-named field_incident_analysis_incident_id_key)

## M7 — MPA MEAT assessment

### effectiveness_assessments

- **Model:** `EffectivenessAssessment` · **Class:** Operational · **Defined in:** ppc_mpa_schema.sql; 020
- **Purpose:** MPA MEAT (Management Effectiveness Assessment Tool) assessment headers. Workflow draft -> submitted -> reviewed/returned, plus a separate Admin lifecycle (active/inactive). Scores and management level are NOT stored.
- **Primary key:** `assessment_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `assessment_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `mpa_id` | `uuid` | NO | FK → `mpas.mpa_id` (RESTRICT) | — | Assessed MPA. |
| `assessment_date` | `date` | NO | — | — | Date of the assessment (compared with mpas.date_established for age eligibility). |
| `submitted_by` | `uuid` | NO | FK → `users.user_id` (RESTRICT) | — | Staff user who created/submitted the assessment. |
| `status` | `assessment_status` | NO | — | 'draft' | draft, submitted, reviewed, returned. |
| `evaluator_name` | `varchar(200)` | NO | — | — | Evaluator name. |
| `evaluator_organization` | `varchar(255)` | YES | — | — | Evaluator organization. |
| `evaluator_role` | `varchar(128)` | YES | — | — | Evaluator role. |
| `notes` | `text` | YES | — | — | Assessment notes. |
| `admin_feedback` | `text` | YES | — | — | Admin feedback when returned. |
| `reviewed_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Admin who reviewed. |
| `reviewed_at` | `timestamptz` | YES | — | — | Review time. |
| `returned_by` | `uuid` | YES | FK → `users.user_id` (SET NULL) | — | Admin who returned it. |
| `returned_at` | `timestamptz` | YES | — | — | Return time. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |
| `lifecycle_status` | `assessment_lifecycle_status` | NO | — | 'active' | Administrative lifecycle (020): active, inactive. Independent of status; inactive = history only, never a recognized result. |
| `lifecycle_changed_at` | `timestamptz` | YES | — | — | Time of the latest lifecycle action (NULL: never changed). |
| `lifecycle_changed_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Admin who performed the latest lifecycle action. |
| `lifecycle_reason` | `text` | YES | — | — | Reason for the latest lifecycle action (deactivation or reactivation). |

- **Check:** effectiveness_lifecycle_action_chk (attribution all NULL and active, or all set with a non-blank reason)
- **Indexes:** idx_effectiveness_mpa_status_date (mpa_id, status, assessment_date); partial idx_effectiveness_recognized (mpa_id, assessment_date DESC, reviewed_at DESC) WHERE status = 'reviewed' AND lifecycle_status = 'active'
- **Triggers:** trg_effectiveness_updated_at; trg_effectiveness_lifecycle_guard (020: a lifecycle transition changes only lifecycle columns with a new action time; an inactive row cannot change content or attribution)
- **Note:** Only status = 'reviewed' AND lifecycle_status = 'active' assessments are public, researcher-visible or counted in analytics (application rule). The latest lifecycle action is on the row; the full history is in audit_logs.

### meat_items

- **Model:** `MeatItem` · **Class:** Configuration (reference catalogue) · **Defined in:** ppc_mpa_schema.sql; 005
- **Purpose:** The official MEAT assessment-item catalogue: 48 items seeded by migration 005 (18 threshold items; max_points sum 84).
- **Primary key:** `meat_item_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `meat_item_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `item_code` | `varchar(16)` | NO | UK | — | Official item code (e.g. 1.1.1). |
| `level_number` | `integer` | NO | — | — | Management level 1-4 the item belongs to. |
| `section_code` | `varchar(16)` | YES | — | — | Section code. |
| `title` | `text` | NO | — | — | Item title. |
| `guide_question` | `text` | NO | — | — | Guide question. |
| `verification_guidance` | `text` | YES | — | — | Means of verification (internal). |
| `max_points` | `smallint` | NO | — | — | Maximum points: 1 or 3. |
| `is_threshold` | `boolean` | NO | — | false | Whether the item is a threshold item for its level. |
| `sequence_number` | `integer` | NO | UK | — | Global order (> 0). |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |

- **Unique:** item_code (auto-named meat_items_item_code_key); sequence_number (auto-named meat_items_sequence_number_key)
- **Check:** (auto-named) level_number BETWEEN 1 AND 4; max_points IN (1,3); sequence_number > 0

### meat_assessment_responses

- **Model:** `MeatAssessmentResponse` · **Class:** Operational (item-level detail) · **Defined in:** ppc_mpa_schema.sql
- **Purpose:** Item-level response of an assessment: one row per (assessment, MEAT item).
- **Primary key:** `response_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `response_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `assessment_id` | `uuid` | NO | FK → `effectiveness_assessments.assessment_id` (CASCADE) | — | Owning assessment (CASCADE delete). |
| `meat_item_id` | `uuid` | NO | FK → `meat_items.meat_item_id` (RESTRICT) | — | Answered catalogue item. |
| `actual_points` | `smallint` | YES | — | — | Points awarded: 0, 1 or 3 (NULL = unanswered). |
| `remarks` | `text` | YES | — | — | Remarks / evidence notes. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `updated_at` | `timestamptz` | NO | — | now() | Last update time (trigger). |

- **Unique:** (assessment_id, meat_item_id) (auto-named)
- **Check:** (auto-named) actual_points IS NULL OR actual_points IN (0,1,3)
- **Indexes:** idx_meat_responses_assessment_id; idx_meat_responses_item_id
- **Triggers:** trg_meat_responses_updated_at; trg_meat_responses_inactive_guard (020: no insert, update, delete or move while the old or new parent assessment is inactive)
- **Note:** actual_points must not exceed the item's max_points; completeness (48 responses) is enforced by the service layer, not SQL.

## M8 — Research access requests, grants, credentials and access logs

### research_api_clients

- **Model:** `ResearchApiClient` · **Class:** Security (credential) · **Defined in:** 011; 014; 016
- **Purpose:** Admin-issued, read-only, scoped Research API credentials. Not dashboard users. Only a token prefix and keyed hash are stored.
- **Primary key:** `research_client_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `research_client_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `name` | `varchar(200)` | NO | — | — | Credential/client name. |
| `organization` | `varchar(255)` | NO | — | — | Researcher organization. |
| `contact_email` | `varchar(320)` | NO | — | — | Contact email. |
| `purpose` | `text` | NO | — | — | Stated purpose. |
| `status` | `varchar(16)` | NO | — | 'active' | active or revoked (expiry is evaluated from expires_at per request). |
| `token_prefix` | `varchar(16)` | NO | UK | — | Public lookup prefix (12 hex) of ppcr_&lt;prefix>_&lt;secret>. |
| `token_hash` | `char(64)` | NO | UK | — | Keyed HMAC-SHA256 digest of the full token (structural; never the token). |
| `scopes` | `text[]` | NO | — | — | Granted read scopes (subset of mpas:read, spatial:read, ordinances:read, ecosystems:read, effectiveness:read, incident-stats:read). |
| `created_by` | `uuid` | NO | FK → `users.user_id` (RESTRICT) | — | Issuing Admin. |
| `created_at` | `timestamptz` | NO | — | now() | Issue time. |
| `expires_at` | `timestamptz` | YES | — | — | Optional expiry set by the Admin; NULL = never expires; must be after created_at. |
| `last_used_at` | `timestamptz` | YES | — | — | Last authenticated use. |
| `revoked_at` | `timestamptz` | YES | — | — | Revocation time. |
| `revoked_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Revoking Admin. |
| `revocation_reason` | `text` | YES | — | — | Revocation reason. |
| `rotated_from_client_id` | `uuid` | YES | FK → `research_api_clients.research_client_id` (RESTRICT) | — | Predecessor credential replaced by rotation (self-reference). |
| `grant_id` | `uuid` | NO | FK → `research_access_grants.grant_id` (RESTRICT) | — | Grant authorizing this credential (migration 016; rotation successors share it). |

- **Unique:** uq_research_api_clients_token_prefix; uq_research_api_clients_token_hash
- **Check:** ck_research_api_clients_status; _token_prefix_format; _token_hash_format; _scopes_allowed (redefined by 014); _revocation_consistency; _expiry_after_creation; _required_text; _not_self_rotated
- **Indexes:** idx_research_api_clients_status (status, expires_at); idx_research_api_clients_created_by; idx_research_api_clients_grant
- **Triggers:** trg_research_client_grant_guard (grant immutable; grant must be confirmed and not revoked; scopes must be within the grant's live items)

### research_api_access_logs

- **Model:** `ResearchApiAccessLog` · **Class:** Audit · **Defined in:** 011; 014; 016
- **Purpose:** Per-request Research API access metadata. Never stores credentials, Authorization headers or query strings.
- **Primary key:** `access_log_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `access_log_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `research_client_id` | `uuid` | NO | FK → `research_api_clients.research_client_id` (RESTRICT) | — | Credential used. |
| `requested_at` | `timestamptz` | NO | — | now() | Request time. |
| `method` | `varchar(10)` | NO | — | — | HTTP method (uppercase). |
| `path` | `varchar(2048)` | NO | — | — | Request path without query string. |
| `status_code` | `smallint` | NO | — | — | HTTP status code (100-599). |
| `scope` | `varchar(64)` | YES | — | — | Scope exercised. |
| `result_count` | `integer` | YES | — | — | Number of records returned (>= 0). |
| `ip_address` | `inet` | YES | — | — | Client IP. |
| `user_agent` | `varchar(512)` | YES | — | — | Client user agent. |
| `grant_item_id` | `uuid` | YES | FK → `research_access_grant_items.grant_item_id` (RESTRICT) | — | Grant item that authorized the request (migration 016). |
| `target_filter_id` | `uuid` | YES | logical ref (no FK) | — | Validated ?mpa= / ?ordinance= filter value (logical reference to mpas or ordinances; NO FK). |

- **Check:** ck_research_api_access_logs_method; _status_code; _result_count; _scope (redefined by 014); _path_has_no_query
- **Indexes:** idx_research_api_access_logs_client_time; idx_research_api_access_logs_time; partial idx_research_api_access_logs_grant_item

### research_access_requests

- **Model:** `ResearchAccessRequest` · **Class:** Operational (workflow) · **Defined in:** 012; 014; 016
- **Purpose:** Public researcher access requests (no account). Admin approves or rejects. Requester email is unverified.
- **Primary key:** `request_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `request_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `requester_name` | `varchar(200)` | NO | — | — | Requester name. |
| `requester_email` | `varchar(320)` | NO | — | — | Unverified contact email (not unique). |
| `organization` | `varchar(255)` | YES | — | — | Organization (non-blank when given). |
| `purpose` | `text` | NO | — | — | Research purpose. |
| `requested_scopes` | `text[]` | NO | — | — | Requested datasets (legacy array kept in sync with request items). |
| `status` | `varchar(16)` | NO | — | 'pending' | pending, approved, rejected. |
| `submitted_at` | `timestamptz` | NO | — | now() | Submission time. |
| `reviewed_at` | `timestamptz` | YES | — | — | Decision time. |
| `reviewed_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Deciding Admin. |
| `granted_scopes` | `text[]` | YES | — | — | Granted datasets (subset of requested; legacy array). |
| `claim_lifetime_days` | `smallint` | YES | — | — | Claim window chosen at approval (1-30 days). |
| `token_lifetime_days` | `smallint` | YES | — | — | Token lifetime chosen at approval (1-90 days; expiry counted from redemption). |
| `admin_note` | `text` | YES | — | — | Admin note (required on rejection). |
| `requested_token_lifetime_days` | `smallint` | YES | — | — | Lifetime suggested by the researcher (1-90) (migration 016). |
| `status_prefix` | `varchar(16)` | YES | — | — | Lookup prefix of the one-time request-status code. |
| `status_hash` | `char(64)` | YES | — | — | Keyed digest of the request-status code (structural; never the code). |

- **Check:** ck_research_access_requests_status; _required_text; _organization_optional; _requested_scopes (014); _granted_scopes (014); _claim_lifetime_range; _token_lifetime_range; _state_consistency; _requested_lifetime_range; _status_secret_pair; _status_prefix_format; _status_hash_format
- **Unique:** partial unique uq_research_access_requests_status_prefix; partial unique uq_research_access_requests_status_hash
- **Indexes:** idx_research_access_requests_status; idx_research_access_requests_email (lower(requester_email)); idx_research_access_requests_reviewed_by

### research_api_claims

- **Model:** `ResearchApiClaim` · **Class:** Security (one-time secret) · **Defined in:** 012
- **Purpose:** One-time claim secrets issued for an approved request; redeeming a claim creates the credential. Stores only prefix and keyed digest.
- **Primary key:** `claim_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `claim_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `request_id` | `uuid` | NO | FK → `research_access_requests.request_id` (RESTRICT) | — | Approved access request. |
| `research_client_id` | `uuid` | YES | FK → `research_api_clients.research_client_id` (RESTRICT) | — | Credential created when the claim was redeemed (set iff claimed_at is set). |
| `claim_prefix` | `varchar(16)` | NO | UK | — | Public lookup prefix (12 hex). |
| `claim_hash` | `char(64)` | NO | UK | — | Keyed digest of the claim secret (structural; never the secret). |
| `created_at` | `timestamptz` | NO | — | now() | Issue time. |
| `expires_at` | `timestamptz` | NO | — | — | Claim expiry (after created_at). |
| `claimed_at` | `timestamptz` | YES | — | — | Redemption time. |
| `invalidated_at` | `timestamptz` | YES | — | — | Set when an Admin re-issues the claim. |

- **Unique:** uq_research_api_claims_prefix; uq_research_api_claims_hash; partial unique uq_research_api_claims_one_redeemed_per_request (request_id) WHERE claimed_at IS NOT NULL; partial unique uq_research_api_claims_one_live_per_request (request_id) WHERE claimed_at IS NULL AND invalidated_at IS NULL; partial unique uq_research_api_claims_client (research_client_id) WHERE research_client_id IS NOT NULL
- **Check:** ck_research_api_claims_prefix_format; _hash_format; _expiry_after_creation; _claimed_consistency; _claimed_within_window; _invalidated_after_creation; _claimed_xor_invalidated
- **Indexes:** idx_research_api_claims_request (request_id, created_at DESC)

### research_access_request_items

- **Model:** `ResearchAccessRequestItem` · **Class:** Operational (workflow detail) · **Defined in:** 016
- **Purpose:** What a researcher requested: one dataset (scope) per item with its own target mode and per-item decision. Never an authorization.
- **Primary key:** `request_item_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `request_item_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `request_id` | `uuid` | NO | FK → `research_access_requests.request_id` (RESTRICT) | — | Parent access request. |
| `scope` | `varchar(64)` | NO | — | — | Requested dataset scope. |
| `target_kind` | `varchar(16)` | NO | — | — | mpa or ordinance (paired with scope: ordinances:read -> ordinance, others -> mpa). |
| `target_mode` | `varchar(16)` | NO | — | — | selected, assisted, all. |
| `assisted_description` | `text` | YES | — | — | Researcher's description of wanted records (assisted mode only). |
| `decision` | `varchar(16)` | NO | — | 'pending' | pending, approved, rejected. |
| `decided_at` | `timestamptz` | YES | — | — | Decision time. |
| `decided_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Deciding Admin. |
| `resolution_note` | `text` | YES | — | — | Admin note on how an assisted description was matched. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |

- **Unique:** uq_research_access_request_items_scope (request_id, scope); uq_research_access_request_items_id_kind (request_item_id, target_kind); uq_research_access_request_items_id_scope (request_item_id, scope) - the last two are composite-FK targets
- **Check:** _scope_kind; _mode; _assisted_description; _resolution_note; _decision; _decision_consistency
- **Indexes:** partial idx_research_access_request_items_decided_by
- **Triggers:** trg_research_request_item_guard; deferred constraint trigger trg_research_request_item_targets_present (selected/assisted items must have targets)

### research_access_request_item_targets

- **Model:** `ResearchAccessRequestItemTarget` · **Class:** Operational (workflow detail) · **Defined in:** 016
- **Purpose:** Specific MPA or ordinance records requested for a request item (picked by the researcher or matched by an Admin).
- **Primary key:** `request_item_target_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `request_item_target_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `request_item_id` | `uuid` | NO | FK → `research_access_request_items.request_item_id` (RESTRICT) composite | — | Parent request item (composite FK with target_kind). |
| `target_kind` | `varchar(16)` | NO | FK → `research_access_request_items.target_kind` (RESTRICT) composite | — | mpa or ordinance; must equal the parent item's target_kind. |
| `mpa_id` | `uuid` | YES | FK → `mpas.mpa_id` (RESTRICT) | — | Requested MPA (when target_kind = 'mpa'). |
| `ordinance_id` | `uuid` | YES | FK → `ordinances.ordinance_id` (RESTRICT) | — | Requested ordinance (when target_kind = 'ordinance'). |
| `origin` | `varchar(24)` | NO | — | — | researcher or admin_resolution. |
| `resolved_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Admin who matched it (admin_resolution only). |
| `resolved_at` | `timestamptz` | YES | — | — | Match time. |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |

- **Unique:** uq_research_access_request_item_targets_mpa (request_item_id, mpa_id); _ordinance (request_item_id, ordinance_id); _id_item (request_item_target_id, request_item_id)
- **Check:** _kind (exactly one of mpa_id / ordinance_id per kind); _origin; _provenance
- **Indexes:** partial idx_research_access_request_item_targets_mpa; partial idx_research_access_request_item_targets_ordinance
- **Triggers:** trg_research_request_target_guard; deferred trg_research_request_target_removed

### research_access_grants

- **Model:** `ResearchAccessGrant` · **Class:** Security (authorization) · **Defined in:** 016
- **Purpose:** APPROVED research access. request_id NULL = direct Admin issue. Credentials reference a grant; rotation keeps the same grant.
- **Primary key:** `grant_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `grant_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `request_id` | `uuid` | YES | FK → `research_access_requests.request_id` (RESTRICT); UK | — | Originating access request (unique; NULL = direct Admin-issued grant). |
| `created_by` | `uuid` | NO | FK → `users.user_id` (RESTRICT) | — | Approving/issuing Admin. |
| `created_at` | `timestamptz` | NO | — | now() | Grant time. |
| `researcher_confirmation` | `varchar(16)` | NO | — | 'not_required' | not_required, pending, accepted, declined (pending when Admin-matched targets need confirmation). |
| `researcher_responded_at` | `timestamptz` | YES | — | — | Time the researcher accepted or declined. |
| `revoked_at` | `timestamptz` | YES | — | — | Revocation time. |
| `revoked_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Revoking Admin (NULL only when the researcher declined). |
| `revocation_reason` | `text` | YES | — | — | Revocation reason. |

- **Unique:** uq_research_access_grants_request (request_id)
- **Check:** _confirmation; _confirmation_timestamp; _direct_no_confirmation; _declined_revoked; _revocation_consistency
- **Indexes:** idx_research_access_grants_created_by
- **Triggers:** trg_research_grant_guard (request must be approved; identity immutable; only allowed confirmation and revocation changes)

### research_access_grant_items

- **Model:** `ResearchAccessGrantItem` · **Class:** Security (authorization detail) · **Defined in:** 016
- **Purpose:** Approved dataset of a grant (one per scope), with selected targets or all (live eligibility). Only revocation columns may change.
- **Primary key:** `grant_item_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `grant_item_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `grant_id` | `uuid` | NO | FK → `research_access_grants.grant_id` (RESTRICT) | — | Parent grant. |
| `scope` | `varchar(64)` | NO | FK → `research_access_request_items.scope` (RESTRICT) composite | — | Granted dataset scope. |
| `target_kind` | `varchar(16)` | NO | — | — | mpa or ordinance (paired with scope). |
| `target_mode` | `varchar(16)` | NO | — | — | selected or all (assisted becomes selected). |
| `source_request_item_id` | `uuid` | YES | FK → `research_access_request_items.request_item_id` (RESTRICT) composite; UK | — | Request item it was approved from (unique; composite FK with scope). |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |
| `revoked_at` | `timestamptz` | YES | — | — | Item-level revocation time. |
| `revoked_by` | `uuid` | YES | FK → `users.user_id` (RESTRICT) | — | Revoking Admin. |
| `revocation_reason` | `text` | YES | — | — | Revocation reason. |

- **Unique:** uq_research_access_grant_items_scope (grant_id, scope); uq_research_access_grant_items_id_kind (grant_item_id, target_kind); uq_research_access_grant_items_source (source_request_item_id)
- **Check:** _scope_kind; _mode; _revocation_consistency
- **Triggers:** trg_research_grant_item_guard (frozen once a credential or claim exists; subset-of-request rules); deferred trg_research_grant_item_targets_present

### research_access_grant_item_targets

- **Model:** `ResearchAccessGrantItemTarget` · **Class:** Security (authorization detail) · **Defined in:** 016
- **Purpose:** Approved target records (MPA or ordinance) of a selected-mode grant item.
- **Primary key:** `grant_item_target_id`

| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |
|---|---|---|---|---|---|
| `grant_item_target_id` | `uuid` | NO | PK | gen_random_uuid() | Surrogate primary key. |
| `grant_item_id` | `uuid` | NO | FK → `research_access_grant_items.grant_item_id` (RESTRICT) composite | — | Parent grant item (composite FK with target_kind). |
| `target_kind` | `varchar(16)` | NO | FK → `research_access_grant_items.target_kind` (RESTRICT) composite | — | mpa or ordinance; must equal the parent item's target_kind. |
| `mpa_id` | `uuid` | YES | FK → `mpas.mpa_id` (RESTRICT) | — | Granted MPA. |
| `ordinance_id` | `uuid` | YES | FK → `ordinances.ordinance_id` (RESTRICT) | — | Granted ordinance. |
| `origin` | `varchar(24)` | NO | — | — | researcher, admin_resolution, admin_narrowed_all, admin_issued. |
| `source_request_target_id` | `uuid` | YES | FK → `research_access_request_item_targets.request_item_target_id` (RESTRICT) | — | Requested target row it was copied from (required for researcher/admin_resolution origins). |
| `created_at` | `timestamptz` | NO | — | now() | Row creation time. |

- **Unique:** uq_research_access_grant_item_targets_mpa; _ordinance; _source (grant_item_id, source_request_target_id)
- **Check:** _kind; _origin; _source_link
- **Indexes:** partial idx_research_access_grant_item_targets_mpa / _ordinance / _source
- **Triggers:** trg_research_grant_target_guard; deferred trg_research_grant_target_removed

## Enumerated PostgreSQL types (effective values)

| Type | Values |
|---|---|
| `user_status` | active, inactive, suspended |
| `mpa_status` | active, pending, review, archived |
| `geometry_lifecycle_status` | candidate, needs_review, verified, published, rejected |
| `verification_status` | unreviewed, reviewed, verified, rejected, unresolved |
| `ordinance_status` | active, amended, replaced, repealed |
| `ordinance_lifecycle_status (002)` | active, retired |
| `ordinance_rule_type` | prohibited, conditional, exception, penalty, management, governance, other, permitted (002) |
| `ordinance_relationship_type` | amends, replaces, repeals, references |
| `coordinate_source_type` | geographic-dms, geographic-decimal, projected, local-grid, bearing-distance, unknown, geographic-ddm, projected-xy, textual-boundary, map-reference (last four added by 003) |
| `spatial_point_status` | unresolved, unreviewed, verified, rejected |
| `assessment_status` | draft, submitted, reviewed, returned |
| `incident_review_status` | draft, pending_review, approved, returned |
| `incident_report_source` | staff_observation, witness_report, patrol_report, phone_radio, barangay_agency_referral, other |
| `incident_location_certainty` | exact, approximate, unknown |
| `approval_request_type` | ordinance, mpa_boundary, mpa, mpa_component (last two added by 004) |
| `approval_action` | create, update, delete, archive, retire, reactivate (004), amend, replace, repeal (015) |
| `approval_status` | pending, approved, rejected |
| `boundary_version_status (001)` | draft, pending, current, historical, rejected |
| `spatial_component_status (001)` | active, retired |
| `ecosystem_record_kind (003)` | baseline, monitoring |

Other status columns are `varchar` restricted by CHECK constraints (research, authority, incident operational status, activity icon category); their values are given in each column description.

_Totals: 42 tables, 561 physical columns. Derived from the repository schema at commit 58cedb5 plus migration 020 (MEAT assessment lifecycle); update this file if a schema migration is added._
