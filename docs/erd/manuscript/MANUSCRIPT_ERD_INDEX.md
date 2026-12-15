# Manuscript ERD Index

Manuscript-friendly ERD set for the PPC MPA database (Chapter 4). It is a presentation companion to the technical reference; it does not replace it. Figure numbers are intentionally not assigned.

- Schema baseline: commit `58cedb5` plus migration 020, MEAT assessment lifecycle (SQL schema + migrations 001-020, Django identity migrations 0001-0004), as recorded in `tools/spec.txt`.
- Technical sources of truth: [`../DATABASE_ERD_REFERENCE.md`](../DATABASE_ERD_REFERENCE.md), [`../DATABASE_DATA_DICTIONARY.md`](../DATABASE_DATA_DICTIONARY.md) (every column), [`../DATABASE_RELATIONSHIP_INVENTORY.md`](../DATABASE_RELATIONSHIP_INVENTORY.md) (every FK, including actor-attribution FKs).
- Coverage: 42 application tables. The overview panels and the modular diagrams each show every table as a principal entity exactly once.
- Relationships: 80 drawn relationships (FKs plus 3 logical references; composite FKs that share a leading column with a simple FK are folded into one line and footnoted). 36 actor-attribution FKs to `users` (created_by, reviewed_by ...) are not drawn as lines; the modular diagrams mark them as `uuid -> users`.
- Regeneration: `python -X utf8 docs/erd/tools/manuscript_erd.py .` then `node docs/erd/tools/manuscript-render.mjs .` (see `tools/README.md`).

## Notation

- Crow's-foot notation. `||` = exactly one (FK NOT NULL), `|o` = zero or one (FK nullable), `o<` = zero or many, `o|` = zero or one on a unique FK.
- Solid line = physical FK constraint; dashed line = table-to-table logical reference (no FK, e.g. identity tables -> `users`). Polymorphic logical references (`approval_requests` and `audit_logs` entity_type + entity_id; `research_api_access_logs.target_filter_id` -> mpas or ordinances) are marked `LR` in the box and explained in the diagram note, not drawn.
- Blue-grey header, solid border = principal entity of the diagram. Grey header, dashed border, `(ref. Mx)` = reference entity whose full definition is in the module named.
- `PK` primary key, `FK` foreign key, `LR` logical reference, `*` column is part of a composite FK (explained in the diagram note).
- Each line ends at the child's FK row; at the parent end it refers to the parent's primary key (or the composite key named in the note).

## Page assumptions and readability

Text area: portrait 6.5 x 9 in, landscape 9 x 6.5 in. Diagram units are points, so printed size = design size x fit scale. Design sizes: entity name 10.5 pt, attribute 9.5 pt, key markers / types / notes 9.0 pt. Minimum accepted printed size: 8 pt. Every diagram below meets it when placed at the recommended width.

| File | Orientation | Design size (pt) | Recommended width (in) | Printed attribute pt | Printed key/type/note pt |
|---|---|---|---|---|---|
| `ov-1-mpa-spatial-meat-incidents-ecosystems` | landscape | 655.0 x 450.8 | 9.0 x 6.19 | 9.4 | 8.9 |
| `ov-2-ordinance-legal-records` | landscape | 586.3 x 401.2 | 8.14 x 5.57 | 9.5 | 9.0 |
| `ov-3-ordinance-spatial-provenance` | landscape | 666.9 x 408.5 | 9.0 x 5.51 | 9.2 | 8.7 |
| `ov-4-identity-authority` | landscape | 502.7 x 292.5 | 6.98 x 4.06 | 9.5 | 9.0 |
| `ov-5-approval-requests` | portrait | 482.4 x 502.0 | 6.5 x 6.76 | 9.2 | 8.7 |
| `ov-6-notifications-audit-settings` | landscape | 602.0 x 401.2 | 8.36 x 5.57 | 9.5 | 9.0 |
| `ov-7-research-access` | landscape | 714.6 x 478.8 | 9.0 x 6.03 | 8.6 | 8.2 |
| `m1-identity-authority` | landscape | 647.0 x 419.0 | 8.99 x 5.82 | 9.5 | 9.0 |
| `m2-mpa-spatial` | landscape | 539.2 x 514.2 | 6.82 x 6.5 | 8.6 | 8.2 |
| `m3a-ordinance-records` | landscape | 685.8 x 495.5 | 9.0 x 6.5 | 9.0 | 8.5 |
| `m3b-ordinance-rules-icons` | landscape | 648.2 x 288.5 | 9.0 x 4.01 | 9.5 | 9.0 |
| `m4a-declared-areas-map-references` | portrait | 442.0 x 361.0 | 6.14 x 5.01 | 9.5 | 9.0 |
| `m4b-spatial-sources-points` | landscape | 545.1 x 415.5 | 7.57 x 5.77 | 9.5 | 9.0 |
| `m5a-approval-requests` | landscape | 583.9 x 483.0 | 7.86 x 6.5 | 9.2 | 8.7 |
| `m5b-notifications-audit-settings` | landscape | 728.5 x 388.2 | 9.0 x 4.8 | 8.5 | 8.0 |
| `m6-incidents-ecosystems` | landscape | 662.9 x 351.5 | 9.0 x 4.77 | 9.3 | 8.8 |
| `m7-meat` | landscape | 666.3 x 329.8 | 9.0 x 4.45 | 9.2 | 8.8 |
| `m8a-research-requests` | landscape | 603.9 x 440.2 | 8.39 x 6.11 | 9.5 | 9.0 |
| `m8b-research-grants` | landscape | 675.3 x 516.5 | 8.5 x 6.5 | 8.6 | 8.2 |
| `m8c-research-credentials-logs` | portrait | 459.4 x 474.0 | 6.38 x 6.58 | 9.5 | 9.0 |

Each diagram has `<id>.svg` (editable vector source, preferred for the manuscript) and `png/<id>.png` (rendered at 300/72 of design size, i.e. at least 300 dpi at the recommended size; all under 24 megapixels, so the same PNG is suitable for Google Docs; no separate Google Docs PNG is needed).

## Suggested reading order

1. Overview panels 1-7 (`ov-*`): the whole schema by keys only, one functional area per panel.
2. Modular diagrams M1-M8 (`m*`): selected attributes with types, in module order; split modules (M3a/b, M4a/b, M5a/b, M8a/b/c) are read in letter order.
3. For any column or constraint not shown, the data dictionary and relationship inventory.

Suggested placement: overview panels where the chapter introduces the database structure; each modular diagram next to the text describing that subsystem. All diagrams are landscape except where noted; a landscape diagram fits a rotated page or a full-width placement at the recommended width.

## Diagrams

### `ov-1-mpa-spatial-meat-incidents-ecosystems`

- Title in diagram: Overview panel 1 of 7 - MPA and spatial (M2), incidents and ecosystems (M6), MEAT (M7)
- Files: `ov-1-mpa-spatial-meat-incidents-ecosystems.svg`, `png/ov-1-mpa-spatial-meat-incidents-ecosystems.png`
- Mode: overview (keys only); landscape, 9.0 x 6.19 in, attribute text 9.4 pt
- Principal entities (10): `field_incident_analysis`, `field_incidents`, `effectiveness_assessments`, `meat_assessment_responses`, `meat_items`, `mpas`, `mpa_geometries`, `mpa_spatial_components`, `mpa_component_boundary_versions`, `ecosystem_records`
- Reference entities (repeated; principal in): `ordinances` (ov-2-ordinance-legal-records), `source_documents` (ov-2-ordinance-legal-records)
- Relationships drawn: 14
- Cross-panel relationships (child here -> parent principal elsewhere): `ecosystem_records.source_document_id -> source_documents`; `mpa_component_boundary_versions.source_ordinance_id -> ordinances`; `mpa_spatial_components.ordinance_id -> ordinances`; `mpa_spatial_components.source_ordinance_id -> ordinances`
- Omitted (presentation simplification): all non-key attributes, and actor-attribution FKs to `users`.

### `ov-2-ordinance-legal-records`

- Title in diagram: Overview panel 2 of 7 - Ordinance legal records and activity icons (M3)
- Files: `ov-2-ordinance-legal-records.svg`, `png/ov-2-ordinance-legal-records.png`
- Mode: overview (keys only); landscape, 8.14 x 5.57 in, attribute text 9.5 pt
- Principal entities (8): `ordinance_mpas`, `ordinance_dates`, `ordinance_relationships`, `ordinances`, `source_documents`, `ordinance_sections`, `ordinance_rules`, `activity_icons`
- Reference entities (repeated; principal in): `mpas` (ov-1-mpa-spatial-meat-incidents-ecosystems), `mpa_spatial_components` (ov-1-mpa-spatial-meat-incidents-ecosystems)
- Relationships drawn: 15
- Cross-panel relationships (child here -> parent principal elsewhere): `ordinance_mpas.mpa_id -> mpas`; `ordinance_rules.spatial_component_id -> mpa_spatial_components`
- Omitted (presentation simplification): all non-key attributes, and actor-attribution FKs to `users`.

### `ov-3-ordinance-spatial-provenance`

- Title in diagram: Overview panel 3 of 7 - Ordinance spatial provenance (M4)
- Files: `ov-3-ordinance-spatial-provenance.svg`, `png/ov-3-ordinance-spatial-provenance.png`
- Mode: overview (keys only); landscape, 9.0 x 5.51 in, attribute text 9.2 pt
- Principal entities (4): `ordinance_declared_areas`, `ordinance_map_references`, `ordinance_spatial_sources`, `ordinance_spatial_points`
- Reference entities (repeated; principal in): `ordinances` (ov-2-ordinance-legal-records), `source_documents` (ov-2-ordinance-legal-records), `mpa_spatial_components` (ov-1-mpa-spatial-meat-incidents-ecosystems), `mpa_component_boundary_versions` (ov-1-mpa-spatial-meat-incidents-ecosystems)
- Relationships drawn: 11
- Cross-panel relationships (child here -> parent principal elsewhere): `ordinance_declared_areas.ordinance_id -> ordinances`; `ordinance_declared_areas.source_document_id -> source_documents`; `ordinance_declared_areas.spatial_component_id -> mpa_spatial_components`; `ordinance_map_references.ordinance_id -> ordinances`; `ordinance_map_references.source_document_id -> source_documents`; `ordinance_spatial_sources.boundary_version_id -> mpa_component_boundary_versions`; `ordinance_spatial_sources.ordinance_id -> ordinances`; `ordinance_spatial_sources.source_document_id -> source_documents`; `ordinance_spatial_sources.spatial_component_id -> mpa_spatial_components`
- Omitted (presentation simplification): all non-key attributes, and actor-attribution FKs to `users`.

### `ov-4-identity-authority`

- Title in diagram: Overview panel 4 of 7 - Identity, sessions and Protected Authority (M1)
- Files: `ov-4-identity-authority.svg`, `png/ov-4-identity-authority.png`
- Mode: overview (keys only); landscape, 6.98 x 4.06 in, attribute text 9.5 pt
- Principal entities (7): `identity_refresh_token_sessions`, `identity_login_mfa_challenges`, `identity_user_email_verifications`, `users`, `roles`, `protected_authority_holders`, `authority_requests`
- Reference entities: none
- Relationships drawn: 6 (of which 3 logical)
- Omitted (presentation simplification): all non-key attributes, and actor-attribution FKs to `users`.

### `ov-5-approval-requests`

- Title in diagram: Overview panel 5 of 7 - Approval requests (M5)
- Files: `ov-5-approval-requests.svg`, `png/ov-5-approval-requests.png`
- Mode: overview (keys only); portrait, 6.5 x 6.76 in, attribute text 9.2 pt
- Principal entities (1): `approval_requests`
- Reference entities (repeated; principal in): `mpas` (ov-1-mpa-spatial-meat-incidents-ecosystems), `mpa_spatial_components` (ov-1-mpa-spatial-meat-incidents-ecosystems), `mpa_component_boundary_versions` (ov-1-mpa-spatial-meat-incidents-ecosystems), `ordinances` (ov-2-ordinance-legal-records)
- Relationships drawn: 8
- Cross-panel relationships (child here -> parent principal elsewhere): `approval_requests.result_boundary_version_id -> mpa_component_boundary_versions`; `approval_requests.result_mpa_id -> mpas`; `approval_requests.result_ordinance_id -> ordinances`; `approval_requests.result_spatial_component_id -> mpa_spatial_components`; `approval_requests.target_boundary_version_id -> mpa_component_boundary_versions`; `approval_requests.target_mpa_id -> mpas`; `approval_requests.target_ordinance_id -> ordinances`; `approval_requests.target_spatial_component_id -> mpa_spatial_components`
- Omitted (presentation simplification): all non-key attributes, and actor-attribution FKs to `users`.

### `ov-6-notifications-audit-settings`

- Title in diagram: Overview panel 6 of 7 - Notifications, audit logs and settings (M5)
- Files: `ov-6-notifications-audit-settings.svg`, `png/ov-6-notifications-audit-settings.png`
- Mode: overview (keys only); landscape, 8.36 x 5.57 in, attribute text 9.5 pt
- Principal entities (3): `audit_logs`, `system_settings`, `notifications`
- Reference entities (repeated; principal in): `approval_requests` (ov-5-approval-requests), `mpas` (ov-1-mpa-spatial-meat-incidents-ecosystems), `ordinances` (ov-2-ordinance-legal-records), `mpa_spatial_components` (ov-1-mpa-spatial-meat-incidents-ecosystems), `mpa_component_boundary_versions` (ov-1-mpa-spatial-meat-incidents-ecosystems), `users` (ov-4-identity-authority)
- Relationships drawn: 9
- Cross-panel relationships (child here -> parent principal elsewhere): `audit_logs.approval_request_id -> approval_requests`; `audit_logs.mpa_id -> mpas`; `audit_logs.ordinance_id -> ordinances`; `notifications.boundary_version_id -> mpa_component_boundary_versions`; `notifications.mpa_id -> mpas`; `notifications.ordinance_id -> ordinances`; `notifications.recipient_user_id -> users`; `notifications.request_id -> approval_requests`; `notifications.spatial_component_id -> mpa_spatial_components`
- Omitted (presentation simplification): all non-key attributes, and actor-attribution FKs to `users`.

### `ov-7-research-access`

- Title in diagram: Overview panel 7 of 7 - Research access (M8)
- Files: `ov-7-research-access.svg`, `png/ov-7-research-access.png`
- Mode: overview (keys only); landscape, 9.0 x 6.03 in, attribute text 8.6 pt
- Principal entities (9): `research_access_requests`, `research_api_claims`, `research_api_clients`, `research_access_request_items`, `research_access_request_item_targets`, `research_access_grants`, `research_api_access_logs`, `research_access_grant_items`, `research_access_grant_item_targets`
- Reference entities (repeated; principal in): `mpas` (ov-1-mpa-spatial-meat-incidents-ecosystems), `ordinances` (ov-2-ordinance-legal-records)
- Relationships drawn: 17
- Cross-panel relationships (child here -> parent principal elsewhere): `research_access_grant_item_targets.mpa_id -> mpas`; `research_access_grant_item_targets.ordinance_id -> ordinances`; `research_access_request_item_targets.mpa_id -> mpas`; `research_access_request_item_targets.ordinance_id -> ordinances`
- Omitted (presentation simplification): all non-key attributes, and actor-attribution FKs to `users`.

### `m1-identity-authority`

- Title in diagram: M1 - Identity, sessions and Protected Authority
- Files: `m1-identity-authority.svg`, `png/m1-identity-authority.png`
- Mode: module detail (PK, all FKs, selected attributes with types); landscape, 8.99 x 5.82 in, attribute text 9.5 pt
- Principal entities (7): `identity_refresh_token_sessions`, `identity_login_mfa_challenges`, `identity_user_email_verifications`, `users`, `roles`, `protected_authority_holders`, `authority_requests`
- Reference entities: none
- Relationships drawn: 6 (of which 3 logical)
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `identity_refresh_token_sessions`: created_at
  - `identity_login_mfa_challenges`: otp_hash, created_at, last_sent_at, invalidated_at, max_attempts, target_email
  - `identity_user_email_verifications`: created_at, updated_at
  - `users`: password_hash, last_login_at, created_at, updated_at
  - `roles`: created_at
  - `protected_authority_holders`: granted_at, revoke_reason, totp_secret_enc, totp_last_counter, failed_attempts, locked_until, created_at, updated_at
  - `authority_requests`: cosigned_at, reason, created_at, updated_at

### `m2-mpa-spatial`

- Title in diagram: M2 - MPA profiles, spatial components and boundary versions
- Files: `m2-mpa-spatial.svg`, `png/m2-mpa-spatial.png`
- Mode: module detail (PK, all FKs, selected attributes with types); landscape, 6.82 x 6.5 in, attribute text 8.6 pt
- Principal entities (4): `mpas`, `mpa_geometries`, `mpa_spatial_components`, `mpa_component_boundary_versions`
- Reference entities (repeated; principal in): `ordinances` (m3a-ordinance-records)
- Relationships drawn: 7
- Cross-panel relationships (child here -> parent principal elsewhere): `mpa_component_boundary_versions.source_ordinance_id -> ordinances`; `mpa_spatial_components.ordinance_id -> ordinances`; `mpa_spatial_components.source_ordinance_id -> ordinances`
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `mpas`: legacy_mpa_id, short_name, sitio, municipality, province, location_description, public_description, public_history, created_at, updated_at, deleted_at, archive_reason
  - `mpa_geometries`: verification_status, source_type, verified_at, created_at, updated_at
  - `mpa_spatial_components`: zone_name, site_name, boundary_description, geometry_status, verification_status, created_at, updated_at, retired_at, retirement_reason
  - `mpa_component_boundary_versions`: verified_at, verification_note, source_checked, created_at, updated_at, coordinate_source

### `m3a-ordinance-records`

- Title in diagram: M3a - Ordinances, MPA links, source documents, dates, sections, relationships
- Files: `m3a-ordinance-records.svg`, `png/m3a-ordinance-records.png`
- Mode: module detail (PK, all FKs, selected attributes with types); landscape, 9.0 x 6.5 in, attribute text 9.0 pt
- Principal entities (6): `ordinance_mpas`, `ordinance_relationships`, `ordinance_dates`, `ordinances`, `source_documents`, `ordinance_sections`
- Reference entities (repeated; principal in): `mpas` (m2-mpa-spatial)
- Relationships drawn: 10
- Cross-panel relationships (child here -> parent principal elsewhere): `ordinance_mpas.mpa_id -> mpas`
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `ordinance_mpas`: created_at
  - `ordinance_relationships`: affected_section, source_page, source_reference, verification_status, created_at, note
  - `ordinance_dates`: source_page, verification_status, provenance
  - `ordinances`: legacy_ordinance_id, summary, source_reference, is_active, created_at, updated_at, deleted_at, retired_at, retirement_reason
  - `source_documents`: document_type, mime_type, page_count, checksum, uploaded_at, metadata
  - `ordinance_sections`: title, content, category, source_page, source_reference, verification_status, provenance, created_at, updated_at

### `m3b-ordinance-rules-icons`

- Title in diagram: M3b - Ordinance rules (regulatory provisions) and activity icons
- Files: `m3b-ordinance-rules-icons.svg`, `png/m3b-ordinance-rules-icons.png`
- Mode: module detail (PK, all FKs, selected attributes with types); landscape, 9.0 x 4.01 in, attribute text 9.5 pt
- Principal entities (2): `ordinance_rules`, `activity_icons`
- Reference entities (repeated; principal in): `ordinances` (m3a-ordinance-records), `ordinance_sections` (m3a-ordinance-records), `source_documents` (m3a-ordinance-records), `mpa_spatial_components` (m2-mpa-spatial)
- Relationships drawn: 5
- Cross-panel relationships (child here -> parent principal elsewhere): `ordinance_rules.ordinance_id -> ordinances`; `ordinance_rules.section_id -> ordinance_sections`; `ordinance_rules.source_document_id -> source_documents`; `ordinance_rules.spatial_component_id -> mpa_spatial_components`
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `ordinance_rules`: description, scope, source_page, verification_status, provenance, created_at, updated_at
  - `activity_icons`: image, image_sha256, width, height, created_at, updated_at

### `m4a-declared-areas-map-references`

- Title in diagram: M4a - Ordinance declared areas and map references
- Files: `m4a-declared-areas-map-references.svg`, `png/m4a-declared-areas-map-references.png`
- Mode: module detail (PK, all FKs, selected attributes with types); portrait, 6.14 x 5.01 in, attribute text 9.5 pt
- Principal entities (2): `ordinance_declared_areas`, `ordinance_map_references`
- Reference entities (repeated; principal in): `ordinances` (m3a-ordinance-records), `source_documents` (m3a-ordinance-records), `mpa_spatial_components` (m2-mpa-spatial)
- Relationships drawn: 5
- Cross-panel relationships (child here -> parent principal elsewhere): `ordinance_declared_areas.ordinance_id -> ordinances`; `ordinance_declared_areas.source_document_id -> source_documents`; `ordinance_declared_areas.spatial_component_id -> mpa_spatial_components`; `ordinance_map_references.ordinance_id -> ordinances`; `ordinance_map_references.source_document_id -> source_documents`
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `ordinance_declared_areas`: area_name, scope, area_type, source_page, verification_status, provenance, raw_declared_value, source_reference
  - `ordinance_map_references`: description, source_page, verification_status, provenance, source_reference

### `m4b-spatial-sources-points`

- Title in diagram: M4b - Ordinance spatial sources and coordinate points
- Files: `m4b-spatial-sources-points.svg`, `png/m4b-spatial-sources-points.png`
- Mode: module detail (PK, all FKs, selected attributes with types); landscape, 7.57 x 5.77 in, attribute text 9.5 pt
- Principal entities (2): `ordinance_spatial_sources`, `ordinance_spatial_points`
- Reference entities (repeated; principal in): `ordinances` (m3a-ordinance-records), `ordinance_map_references` (m4a-declared-areas-map-references), `source_documents` (m3a-ordinance-records), `mpa_spatial_components` (m2-mpa-spatial), `mpa_component_boundary_versions` (m2-mpa-spatial)
- Relationships drawn: 6
- Cross-panel relationships (child here -> parent principal elsewhere): `ordinance_spatial_sources.boundary_version_id -> mpa_component_boundary_versions`; `ordinance_spatial_sources.map_reference_id -> ordinance_map_references`; `ordinance_spatial_sources.ordinance_id -> ordinances`; `ordinance_spatial_sources.source_document_id -> source_documents`; `ordinance_spatial_sources.spatial_component_id -> mpa_spatial_components`
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `ordinance_spatial_sources`: coordinate_table_label, raw_legal_description, source_page, source_reference, axis_description, units, crs_raw_text, projection, grid_zone, verification_status, unresolved_note, provenance, created_at, updated_at, source_x, source_y
  - `ordinance_spatial_points`: point_label, raw_coordinate_text, raw_row_text, candidate_first, candidate_second, status, source_note, verification_status, source_page

### `m5a-approval-requests`

- Title in diagram: M5a - Approval requests and their typed targets/results
- Files: `m5a-approval-requests.svg`, `png/m5a-approval-requests.png`
- Mode: module detail (PK, all FKs, selected attributes with types); landscape, 7.86 x 6.5 in, attribute text 9.2 pt
- Principal entities (1): `approval_requests`
- Reference entities (repeated; principal in): `mpas` (m2-mpa-spatial), `mpa_spatial_components` (m2-mpa-spatial), `mpa_component_boundary_versions` (m2-mpa-spatial), `ordinances` (m3a-ordinance-records)
- Relationships drawn: 8
- Cross-panel relationships (child here -> parent principal elsewhere): `approval_requests.result_boundary_version_id -> mpa_component_boundary_versions`; `approval_requests.result_mpa_id -> mpas`; `approval_requests.result_ordinance_id -> ordinances`; `approval_requests.result_spatial_component_id -> mpa_spatial_components`; `approval_requests.target_boundary_version_id -> mpa_component_boundary_versions`; `approval_requests.target_mpa_id -> mpas`; `approval_requests.target_ordinance_id -> ordinances`; `approval_requests.target_spatial_component_id -> mpa_spatial_components`
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `approval_requests`: legacy_request_id, reason, rejection_reason, approval_notes, previous_snapshot, created_at, updated_at, decision_note, approved_snapshot

### `m5b-notifications-audit-settings`

- Title in diagram: M5b - Notifications, audit logs and system settings
- Files: `m5b-notifications-audit-settings.svg`, `png/m5b-notifications-audit-settings.png`
- Mode: module detail (PK, all FKs, selected attributes with types); landscape, 9.0 x 4.8 in, attribute text 8.5 pt
- Principal entities (3): `audit_logs`, `system_settings`, `notifications`
- Reference entities (repeated; principal in): `approval_requests` (m5a-approval-requests), `mpas` (m2-mpa-spatial), `ordinances` (m3a-ordinance-records), `mpa_spatial_components` (m2-mpa-spatial), `mpa_component_boundary_versions` (m2-mpa-spatial), `users` (m1-identity-authority)
- Relationships drawn: 9
- Cross-panel relationships (child here -> parent principal elsewhere): `audit_logs.approval_request_id -> approval_requests`; `audit_logs.mpa_id -> mpas`; `audit_logs.ordinance_id -> ordinances`; `notifications.boundary_version_id -> mpa_component_boundary_versions`; `notifications.mpa_id -> mpas`; `notifications.ordinance_id -> ordinances`; `notifications.recipient_user_id -> users`; `notifications.request_id -> approval_requests`; `notifications.spatial_component_id -> mpa_spatial_components`
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `audit_logs`: status, module, target_label, details, metadata, ip_address, device, browser, severity
  - `system_settings`: none
  - `notifications`: title, message, rejection_reason, created_at, read_at, deduplication_key

### `m6-incidents-ecosystems`

- Title in diagram: M6 - Field incidents and ecosystem records
- Files: `m6-incidents-ecosystems.svg`, `png/m6-incidents-ecosystems.png`
- Mode: module detail (PK, all FKs, selected attributes with types); landscape, 9.0 x 4.77 in, attribute text 9.3 pt
- Principal entities (3): `field_incident_analysis`, `field_incidents`, `ecosystem_records`
- Reference entities (repeated; principal in): `mpas` (m2-mpa-spatial), `source_documents` (m3a-ordinance-records)
- Relationships drawn: 4
- Cross-panel relationships (child here -> parent principal elsewhere): `ecosystem_records.mpa_id -> mpas`; `ecosystem_records.source_document_id -> source_documents`; `field_incidents.mpa_id -> mpas`
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `field_incident_analysis`: recommended_action, priority_level, detected_risk_factors, created_at
  - `field_incidents`: severity, priority, suspects, evidence_description, location_description, raw_location_text, notes, report_source, source_description, location_certainty, incident_narrative, immediate_action, immediate_response_required, reviewed_at, review_feedback, reported_at, created_at, updated_at
  - `ecosystem_records`: area_unit, status, source_reference, notes, created_at, updated_at, verified_at

### `m7-meat`

- Title in diagram: M7 - MPA MEAT assessment
- Files: `m7-meat.svg`, `png/m7-meat.png`
- Mode: module detail (PK, all FKs, selected attributes with types); landscape, 9.0 x 4.45 in, attribute text 9.2 pt
- Principal entities (3): `effectiveness_assessments`, `meat_assessment_responses`, `meat_items`
- Reference entities (repeated; principal in): `mpas` (m2-mpa-spatial)
- Relationships drawn: 3
- Cross-panel relationships (child here -> parent principal elsewhere): `effectiveness_assessments.mpa_id -> mpas`
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `effectiveness_assessments`: evaluator_organization, evaluator_role, notes, admin_feedback, reviewed_at, returned_at, created_at, updated_at, lifecycle_changed_at, lifecycle_reason
  - `meat_assessment_responses`: remarks, created_at, updated_at
  - `meat_items`: section_code, title, guide_question, verification_guidance, created_at

### `m8a-research-requests`

- Title in diagram: M8a - Research access requests, requested targets and claims
- Files: `m8a-research-requests.svg`, `png/m8a-research-requests.png`
- Mode: module detail (PK, all FKs, selected attributes with types); landscape, 8.39 x 6.11 in, attribute text 9.5 pt
- Principal entities (4): `research_access_requests`, `research_api_claims`, `research_access_request_items`, `research_access_request_item_targets`
- Reference entities (repeated; principal in): `research_api_clients` (m8c-research-credentials-logs), `mpas` (m2-mpa-spatial), `ordinances` (m3a-ordinance-records)
- Relationships drawn: 6
- Cross-panel relationships (child here -> parent principal elsewhere): `research_access_request_item_targets.mpa_id -> mpas`; `research_access_request_item_targets.ordinance_id -> ordinances`; `research_api_claims.research_client_id -> research_api_clients`
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `research_access_requests`: requester_name, organization, purpose, reviewed_at, granted_scopes, claim_lifetime_days, token_lifetime_days, admin_note, requested_token_lifetime_days, status_prefix, status_hash
  - `research_api_claims`: claim_hash, created_at
  - `research_access_request_items`: assisted_description, decided_at, resolution_note, created_at
  - `research_access_request_item_targets`: resolved_at, created_at

### `m8b-research-grants`

- Title in diagram: M8b - Research access grants, grant items and grant targets
- Files: `m8b-research-grants.svg`, `png/m8b-research-grants.png`
- Mode: module detail (PK, all FKs, selected attributes with types); landscape, 8.5 x 6.5 in, attribute text 8.6 pt
- Principal entities (3): `research_access_grants`, `research_access_grant_items`, `research_access_grant_item_targets`
- Reference entities (repeated; principal in): `research_access_requests` (m8a-research-requests), `research_access_request_items` (m8a-research-requests), `research_access_request_item_targets` (m8a-research-requests), `mpas` (m2-mpa-spatial), `ordinances` (m3a-ordinance-records)
- Relationships drawn: 7
- Cross-panel relationships (child here -> parent principal elsewhere): `research_access_grant_item_targets.mpa_id -> mpas`; `research_access_grant_item_targets.ordinance_id -> ordinances`; `research_access_grant_item_targets.source_request_target_id -> research_access_request_item_targets`; `research_access_grant_items.source_request_item_id -> research_access_request_items`; `research_access_grants.request_id -> research_access_requests`
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `research_access_grants`: created_at, researcher_responded_at, revocation_reason
  - `research_access_grant_items`: created_at, revocation_reason
  - `research_access_grant_item_targets`: created_at

### `m8c-research-credentials-logs`

- Title in diagram: M8c - Research API credentials and access logs
- Files: `m8c-research-credentials-logs.svg`, `png/m8c-research-credentials-logs.png`
- Mode: module detail (PK, all FKs, selected attributes with types); portrait, 6.38 x 6.58 in, attribute text 9.5 pt
- Principal entities (2): `research_api_clients`, `research_api_access_logs`
- Reference entities (repeated; principal in): `research_access_grants` (m8b-research-grants), `research_access_grant_items` (m8b-research-grants)
- Relationships drawn: 4
- Cross-panel relationships (child here -> parent principal elsewhere): `research_api_access_logs.grant_item_id -> research_access_grant_items`; `research_api_clients.grant_id -> research_access_grants`
- Omitted attributes (presentation simplification; complete in the data dictionary):
  - `research_api_clients`: name, organization, contact_email, purpose, token_hash, created_at, last_used_at, revocation_reason
  - `research_api_access_logs`: method, result_count, ip_address, user_agent

## Diagram-to-table coverage

| Table | Module | Overview panel | Modular diagram |
|---|---|---|---|
| `authority_requests` | M1 | `ov-4-identity-authority` | `m1-identity-authority` |
| `identity_login_mfa_challenges` | M1 | `ov-4-identity-authority` | `m1-identity-authority` |
| `identity_refresh_token_sessions` | M1 | `ov-4-identity-authority` | `m1-identity-authority` |
| `identity_user_email_verifications` | M1 | `ov-4-identity-authority` | `m1-identity-authority` |
| `protected_authority_holders` | M1 | `ov-4-identity-authority` | `m1-identity-authority` |
| `roles` | M1 | `ov-4-identity-authority` | `m1-identity-authority` |
| `users` | M1 | `ov-4-identity-authority` | `m1-identity-authority` |
| `mpa_component_boundary_versions` | M2 | `ov-1-mpa-spatial-meat-incidents-ecosystems` | `m2-mpa-spatial` |
| `mpa_geometries` | M2 | `ov-1-mpa-spatial-meat-incidents-ecosystems` | `m2-mpa-spatial` |
| `mpa_spatial_components` | M2 | `ov-1-mpa-spatial-meat-incidents-ecosystems` | `m2-mpa-spatial` |
| `mpas` | M2 | `ov-1-mpa-spatial-meat-incidents-ecosystems` | `m2-mpa-spatial` |
| `activity_icons` | M3 | `ov-2-ordinance-legal-records` | `m3b-ordinance-rules-icons` |
| `ordinance_dates` | M3 | `ov-2-ordinance-legal-records` | `m3a-ordinance-records` |
| `ordinance_mpas` | M3 | `ov-2-ordinance-legal-records` | `m3a-ordinance-records` |
| `ordinance_relationships` | M3 | `ov-2-ordinance-legal-records` | `m3a-ordinance-records` |
| `ordinance_rules` | M3 | `ov-2-ordinance-legal-records` | `m3b-ordinance-rules-icons` |
| `ordinance_sections` | M3 | `ov-2-ordinance-legal-records` | `m3a-ordinance-records` |
| `ordinances` | M3 | `ov-2-ordinance-legal-records` | `m3a-ordinance-records` |
| `source_documents` | M3 | `ov-2-ordinance-legal-records` | `m3a-ordinance-records` |
| `ordinance_declared_areas` | M4 | `ov-3-ordinance-spatial-provenance` | `m4a-declared-areas-map-references` |
| `ordinance_map_references` | M4 | `ov-3-ordinance-spatial-provenance` | `m4a-declared-areas-map-references` |
| `ordinance_spatial_points` | M4 | `ov-3-ordinance-spatial-provenance` | `m4b-spatial-sources-points` |
| `ordinance_spatial_sources` | M4 | `ov-3-ordinance-spatial-provenance` | `m4b-spatial-sources-points` |
| `approval_requests` | M5 | `ov-5-approval-requests` | `m5a-approval-requests` |
| `audit_logs` | M5 | `ov-6-notifications-audit-settings` | `m5b-notifications-audit-settings` |
| `notifications` | M5 | `ov-6-notifications-audit-settings` | `m5b-notifications-audit-settings` |
| `system_settings` | M5 | `ov-6-notifications-audit-settings` | `m5b-notifications-audit-settings` |
| `ecosystem_records` | M6 | `ov-1-mpa-spatial-meat-incidents-ecosystems` | `m6-incidents-ecosystems` |
| `field_incident_analysis` | M6 | `ov-1-mpa-spatial-meat-incidents-ecosystems` | `m6-incidents-ecosystems` |
| `field_incidents` | M6 | `ov-1-mpa-spatial-meat-incidents-ecosystems` | `m6-incidents-ecosystems` |
| `effectiveness_assessments` | M7 | `ov-1-mpa-spatial-meat-incidents-ecosystems` | `m7-meat` |
| `meat_assessment_responses` | M7 | `ov-1-mpa-spatial-meat-incidents-ecosystems` | `m7-meat` |
| `meat_items` | M7 | `ov-1-mpa-spatial-meat-incidents-ecosystems` | `m7-meat` |
| `research_access_grant_item_targets` | M8 | `ov-7-research-access` | `m8b-research-grants` |
| `research_access_grant_items` | M8 | `ov-7-research-access` | `m8b-research-grants` |
| `research_access_grants` | M8 | `ov-7-research-access` | `m8b-research-grants` |
| `research_access_request_item_targets` | M8 | `ov-7-research-access` | `m8a-research-requests` |
| `research_access_request_items` | M8 | `ov-7-research-access` | `m8a-research-requests` |
| `research_access_requests` | M8 | `ov-7-research-access` | `m8a-research-requests` |
| `research_api_access_logs` | M8 | `ov-7-research-access` | `m8c-research-credentials-logs` |
| `research_api_claims` | M8 | `ov-7-research-access` | `m8a-research-requests` |
| `research_api_clients` | M8 | `ov-7-research-access` | `m8c-research-credentials-logs` |

## Limitations

- Derived from the repository schema files at the baseline; no database was opened. Later migrations require regenerating `spec.txt` (see `tools/README.md`).
- Overview panels show keys only; modular diagrams show selected attributes. Neither is a complete column listing.
- Actor-attribution FKs to `users` are listed in boxes but not drawn, to keep line counts readable.
- Panel titles carry a panel sequence ("panel 1 of 7"), not figure numbers.
- Text widths were measured with Arial; a renderer substituting another font may shift text slightly (box widths include padding).
