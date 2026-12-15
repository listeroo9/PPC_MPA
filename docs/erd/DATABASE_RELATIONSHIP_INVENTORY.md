# PPC MPA — Database Relationship and Cardinality Inventory

All physical foreign keys between the 42 application-owned tables, then the logical (application-enforced) relationships that have no FK, the database trigger guards that change deletion or update behaviour, and the partial unique indexes that act as conditional cardinality rules. Source: repository SQL (base schema + migrations 001–019) and Django identity migrations; not verified against production.

## Counting rules

- **117 foreign-key relationships** (one row per distinct child column set → parent). This is the number of lines in the master ERD.
- **118 FK constraints** expected in a fresh database: one more than the relationships because `field_incidents.reviewed_by` receives two identical constraints (an inline FK from the base schema plus `fk_field_incidents_reviewed_by` from migration 006).
- 8 of the relationships are **composite** (multi-column) FKs; 4 of those sit on top of a simple FK on the same leading column (they add a same-MPA / same-component rule rather than a new link).
- 91 distinct parent→child table pairs; 3 self-referencing relationships; 39 relationships point to `users`.
- Deletion behaviour (constraints): CASCADE 1, RESTRICT 90, SET NULL 27. No FK uses ON UPDATE actions (all default NO ACTION on update; keys are immutable UUIDs).
- 3 FKs are `NOT VALID` (enforced for new/updated rows only).
- 6 logical relationships without an FK are listed separately.

**Cardinality** is read from the schema: a unique FK column (unique constraint or a unique index on the non-NULL values) gives `1 : 0..1`, otherwise `1 : 0..N`. **Optionality** describes the child side: a `NOT NULL` FK means every child row must have a parent; a nullable FK means the child may have none. A parent row never requires children (no database rule enforces "at least one"; where the application requires it, it is noted).

## 1. Physical foreign keys

| # | Parent Entity | Child Entity | Foreign Key | Cardinality | Optionality | Deletion Behavior | Constraint | Notes | Purpose |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `roles` | `users` | `role_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `users_role_id_fkey` | — | Each user has exactly one role. |
| 2 | `users` | `mpas` | `created_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `mpas_created_by_fkey` | actor attribution | Creator attribution. |
| 3 | `users` | `mpas` | `archived_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_mpas_archived_by` | actor attribution | Archive actor. |
| 4 | `users` | `ordinances` | `created_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `ordinances_created_by_fkey` | actor attribution | Creator attribution. |
| 5 | `users` | `ordinances` | `retired_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_ordinances_retired_by` | actor attribution | Retirement actor. |
| 6 | `mpas` | `mpa_geometries` | `mpa_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `mpa_geometries_mpa_id_fkey` | — | Legacy geometry history of an MPA. |
| 7 | `users` | `mpa_geometries` | `verified_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `mpa_geometries_verified_by_fkey` | actor attribution | Verifier. |
| 8 | `users` | `mpa_geometries` | `created_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `mpa_geometries_created_by_fkey` | actor attribution | Creator. |
| 9 | `mpas` | `mpa_spatial_components` | `mpa_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `mpa_spatial_components_mpa_id_fkey` | — | Components belong to one MPA. |
| 10 | `ordinances` | `mpa_spatial_components` | `ordinance_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `mpa_spatial_components_ordinance_id_fkey` | legacy column | Legacy establishing ordinance. |
| 11 | `mpa_spatial_components` | `mpa_spatial_components` | `parent_component_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `mpa_spatial_components_parent_component_id_fkey` | self-referencing | Component hierarchy (parent). |
| 12 | `mpa_spatial_components` | `mpa_spatial_components` | `parent_component_id, mpa_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_mpa_spatial_components_parent_same_mpa` | composite → (spatial_component_id, mpa_id); self-referencing | Parent must be in the same MPA. |
| 13 | `users` | `mpa_spatial_components` | `retired_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_mpa_spatial_components_retired_by` | actor attribution | Retirement actor. |
| 14 | `ordinances` | `mpa_spatial_components` | `source_ordinance_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_mpa_spatial_components_source_ordinance` | — | Establishing ordinance of the component. |
| 15 | `mpa_spatial_components` | `mpa_component_boundary_versions` | `spatial_component_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `mpa_component_boundary_versions_spatial_component_id_fkey` | — | Boundary history of a component. |
| 16 | `users` | `mpa_component_boundary_versions` | `verified_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `mpa_component_boundary_versions_verified_by_fkey` | actor attribution | Verifying Admin. |
| 17 | `users` | `mpa_component_boundary_versions` | `created_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `mpa_component_boundary_versions_created_by_fkey` | actor attribution | Creator. |
| 18 | `ordinances` | `mpa_component_boundary_versions` | `source_ordinance_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `mpa_component_boundary_versions_source_ordinance_id_fkey` | — | Ordinance supporting the revision. |
| 19 | `ordinances` | `ordinance_mpas` | `ordinance_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `ordinance_mpas_ordinance_id_fkey` | junction | Ordinance side of the M:N link. |
| 20 | `mpas` | `ordinance_mpas` | `mpa_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `ordinance_mpas_mpa_id_fkey` | junction | MPA side of the M:N link. |
| 21 | `ordinances` | `source_documents` | `ordinance_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `source_documents_ordinance_id_fkey` | — | Documents belong to one ordinance. |
| 22 | `users` | `source_documents` | `uploaded_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `source_documents_uploaded_by_fkey` | actor attribution | Uploader. |
| 23 | `ordinances` | `ordinance_dates` | `ordinance_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `ordinance_dates_ordinance_id_fkey` | — | Dates of an ordinance. |
| 24 | `source_documents` | `ordinance_dates` | `source_document_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `ordinance_dates_source_document_id_fkey` | — | Evidence document. |
| 25 | `ordinances` | `ordinance_sections` | `ordinance_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `ordinance_sections_ordinance_id_fkey` | — | Sections of an ordinance. |
| 26 | `source_documents` | `ordinance_sections` | `source_document_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `ordinance_sections_source_document_id_fkey` | — | Evidence document. |
| 27 | `ordinances` | `ordinance_rules` | `ordinance_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `ordinance_rules_ordinance_id_fkey` | — | Rules of an ordinance. |
| 28 | `ordinance_sections` | `ordinance_rules` | `section_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `ordinance_rules_section_id_fkey` | — | Section a rule comes from. |
| 29 | `mpa_spatial_components` | `ordinance_rules` | `spatial_component_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `ordinance_rules_spatial_component_id_fkey` | — | Exact component scope (NULL = Entire MPA). |
| 30 | `source_documents` | `ordinance_rules` | `source_document_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `ordinance_rules_source_document_id_fkey` | — | Evidence document. |
| 31 | `activity_icons` | `ordinance_rules` | `custom_icon_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `ordinance_rules_custom_icon_fk` | FK on generated column | Custom icon of the rule (FK on a generated column). |
| 32 | `ordinances` | `ordinance_relationships` | `source_ordinance_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `ordinance_relationships_source_ordinance_id_fkey` | parallel FK to same parent | Acting ordinance. |
| 33 | `ordinances` | `ordinance_relationships` | `target_ordinance_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `ordinance_relationships_target_ordinance_id_fkey` | parallel FK to same parent | Affected ordinance. |
| 34 | `source_documents` | `ordinance_relationships` | `source_document_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `ordinance_relationships_source_document_id_fkey` | — | Evidence document. |
| 35 | `users` | `ordinance_relationships` | `created_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `ordinance_relationships_created_by_fkey` | actor attribution | Creator. |
| 36 | `ordinances` | `ordinance_declared_areas` | `ordinance_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `ordinance_declared_areas_ordinance_id_fkey` | — | Declaring ordinance. |
| 37 | `mpa_spatial_components` | `ordinance_declared_areas` | `spatial_component_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `ordinance_declared_areas_spatial_component_id_fkey` | — | Component the area applies to. |
| 38 | `source_documents` | `ordinance_declared_areas` | `source_document_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_ordinance_declared_areas_source_document` | — | Evidence document (changed from SET NULL by 003). |
| 39 | `ordinances` | `ordinance_map_references` | `ordinance_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `ordinance_map_references_ordinance_id_fkey` | — | Citing ordinance. |
| 40 | `source_documents` | `ordinance_map_references` | `source_document_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_ordinance_map_references_source_document` | — | Evidence document (changed from SET NULL by 003). |
| 41 | `ordinances` | `ordinance_spatial_sources` | `ordinance_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `ordinance_spatial_sources_ordinance_id_fkey` | — | Source ordinance. |
| 42 | `mpa_spatial_components` | `ordinance_spatial_sources` | `spatial_component_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `ordinance_spatial_sources_spatial_component_id_fkey` | — | Component described. |
| 43 | `source_documents` | `ordinance_spatial_sources` | `source_document_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_ordinance_spatial_sources_source_document` | — | Evidence document (changed from SET NULL by 003). |
| 44 | `mpa_component_boundary_versions` | `ordinance_spatial_sources` | `boundary_version_id, spatial_component_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_ordinance_spatial_sources_boundary_version_component` | composite → (boundary_version_id, spatial_component_id) | Exact boundary version supported (component must match). |
| 45 | `ordinance_map_references` | `ordinance_spatial_sources` | `map_reference_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_ordinance_spatial_sources_map_reference` | — | Linked map reference. |
| 46 | `ordinance_spatial_sources` | `ordinance_spatial_points` | `spatial_source_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `ordinance_spatial_points_spatial_source_id_fkey` | — | Points of a spatial source. |
| 47 | `mpas` | `effectiveness_assessments` | `mpa_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `effectiveness_assessments_mpa_id_fkey` | — | Assessed MPA. |
| 48 | `users` | `effectiveness_assessments` | `submitted_by` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `effectiveness_assessments_submitted_by_fkey` | actor attribution | Submitting Staff user. |
| 49 | `users` | `effectiveness_assessments` | `reviewed_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `effectiveness_assessments_reviewed_by_fkey` | actor attribution | Reviewing Admin. |
| 50 | `users` | `effectiveness_assessments` | `returned_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `effectiveness_assessments_returned_by_fkey` | actor attribution | Returning Admin. |
| 51 | `users` | `effectiveness_assessments` | `lifecycle_changed_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `effectiveness_assessments_lifecycle_changed_by_fkey` | actor attribution | Admin of the latest lifecycle action (020). |
| 52 | `effectiveness_assessments` | `meat_assessment_responses` | `assessment_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | CASCADE | `meat_assessment_responses_assessment_id_fkey` | — | Responses of an assessment (deleted with it). |
| 53 | `meat_items` | `meat_assessment_responses` | `meat_item_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `meat_assessment_responses_meat_item_id_fkey` | — | Catalogue item answered. |
| 54 | `mpas` | `ecosystem_records` | `mpa_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `ecosystem_records_mpa_id_fkey` | — | MPA described. |
| 55 | `users` | `ecosystem_records` | `recorded_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `ecosystem_records_recorded_by_fkey` | actor attribution | Recorder. |
| 56 | `source_documents` | `ecosystem_records` | `source_document_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_ecosystem_records_source_document` | — | Supporting document. |
| 57 | `users` | `ecosystem_records` | `verified_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `fk_ecosystem_records_verified_by` | actor attribution | Verifying Admin. |
| 58 | `mpas` | `field_incidents` | `mpa_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `field_incidents_mpa_id_fkey` | — | MPA of the incident (optional). |
| 59 | `users` | `field_incidents` | `reported_by` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `field_incidents_reported_by_fkey` | actor attribution | Reporter. |
| 60 | `users` | `field_incidents` | `reviewed_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `field_incidents_reviewed_by_fkey + fk_field_incidents_reviewed_by` | 2 identical constraints; actor attribution | Reviewing Admin (two identical constraints on a fresh database; see discrepancies). |
| 61 | `field_incidents` | `field_incident_analysis` | `incident_id` | 1 : 0..1 | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `field_incident_analysis_incident_id_fkey` | — | One optional analysis per incident. |
| 62 | `users` | `approval_requests` | `requester_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `approval_requests_requester_id_fkey` | actor attribution | Submitting user. |
| 63 | `users` | `approval_requests` | `reviewer_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_approval_requests_reviewer` | actor attribution | Deciding Admin (changed from SET NULL by 004). |
| 64 | `mpas` | `approval_requests` | `target_mpa_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_approval_requests_target_mpa` | — | Targeted MPA. |
| 65 | `mpa_spatial_components` | `approval_requests` | `target_spatial_component_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_approval_requests_target_component` | — | Targeted component. |
| 66 | `mpa_spatial_components` | `approval_requests` | `target_spatial_component_id, target_mpa_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_approval_requests_target_component_mpa` | composite → (spatial_component_id, mpa_id); NOT VALID | Targeted component belongs to targeted MPA. |
| 67 | `mpa_component_boundary_versions` | `approval_requests` | `target_boundary_version_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_approval_requests_target_boundary_version` | — | Proposed boundary version. |
| 68 | `mpa_component_boundary_versions` | `approval_requests` | `target_boundary_version_id, target_spatial_component_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_approval_requests_target_boundary_component` | composite → (boundary_version_id, spatial_component_id); NOT VALID | Proposed version belongs to targeted component. |
| 69 | `ordinances` | `approval_requests` | `target_ordinance_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_approval_requests_target_ordinance` | — | Targeted ordinance. |
| 70 | `mpas` | `approval_requests` | `result_mpa_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_approval_requests_result_mpa` | — | Created MPA. |
| 71 | `mpa_spatial_components` | `approval_requests` | `result_spatial_component_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_approval_requests_result_component` | — | Created component. |
| 72 | `mpa_spatial_components` | `approval_requests` | `result_spatial_component_id, target_mpa_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_approval_requests_result_component_mpa` | composite → (spatial_component_id, mpa_id); NOT VALID | Created component belongs to targeted MPA. |
| 73 | `mpa_component_boundary_versions` | `approval_requests` | `result_boundary_version_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_approval_requests_result_boundary_version` | — | Promoted boundary version. |
| 74 | `ordinances` | `approval_requests` | `result_ordinance_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_approval_requests_result_ordinance` | — | Created ordinance / new instrument. |
| 75 | `users` | `notifications` | `recipient_user_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `notifications_recipient_user_id_fkey` | — | Recipient. |
| 76 | `approval_requests` | `notifications` | `request_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `notifications_request_id_fkey` | — | Related approval request. |
| 77 | `mpas` | `notifications` | `mpa_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `notifications_mpa_id_fkey` | — | Related MPA. |
| 78 | `ordinances` | `notifications` | `ordinance_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `notifications_ordinance_id_fkey` | — | Related ordinance. |
| 79 | `mpa_spatial_components` | `notifications` | `spatial_component_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `fk_notifications_spatial_component` | — | Related component. |
| 80 | `mpa_component_boundary_versions` | `notifications` | `boundary_version_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `fk_notifications_boundary_version` | — | Related boundary version. |
| 81 | `users` | `audit_logs` | `actor_user_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `audit_logs_actor_user_id_fkey` | actor attribution | Actor. |
| 82 | `mpas` | `audit_logs` | `mpa_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `audit_logs_mpa_id_fkey` | — | Related MPA. |
| 83 | `ordinances` | `audit_logs` | `ordinance_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `audit_logs_ordinance_id_fkey` | — | Related ordinance. |
| 84 | `approval_requests` | `audit_logs` | `approval_request_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_audit_logs_approval_request` | — | Approval decision traceability. |
| 85 | `users` | `system_settings` | `updated_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `system_settings_updated_by_fkey` | actor attribution | Last updater. |
| 86 | `users` | `research_api_clients` | `created_by` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `research_api_clients_created_by_fkey` | actor attribution | Issuing Admin. |
| 87 | `users` | `research_api_clients` | `revoked_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `research_api_clients_revoked_by_fkey` | actor attribution | Revoking Admin. |
| 88 | `research_api_clients` | `research_api_clients` | `rotated_from_client_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `research_api_clients_rotated_from_client_id_fkey` | self-referencing | Rotation chain (predecessor). |
| 89 | `research_access_grants` | `research_api_clients` | `grant_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `fk_research_api_clients_grant` | — | Authorizing grant. |
| 90 | `research_api_clients` | `research_api_access_logs` | `research_client_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `research_api_access_logs_research_client_id_fkey` | — | Credential used. |
| 91 | `research_access_grant_items` | `research_api_access_logs` | `grant_item_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_research_api_access_logs_grant_item` | — | Authorizing grant item. |
| 92 | `users` | `research_access_requests` | `reviewed_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `research_access_requests_reviewed_by_fkey` | actor attribution | Deciding Admin. |
| 93 | `research_access_requests` | `research_api_claims` | `request_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `research_api_claims_request_id_fkey` | — | Claims issued for a request. |
| 94 | `research_api_clients` | `research_api_claims` | `research_client_id` | 1 : 0..1 | Optional (FK nullable: parent 0..1) | RESTRICT | `research_api_claims_research_client_id_fkey` | — | Credential created by redemption. |
| 95 | `research_access_requests` | `research_access_request_items` | `request_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `research_access_request_items_request_id_fkey` | — | Datasets of a request. |
| 96 | `users` | `research_access_request_items` | `decided_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `research_access_request_items_decided_by_fkey` | actor attribution | Deciding Admin. |
| 97 | `research_access_request_items` | `research_access_request_item_targets` | `request_item_id, target_kind` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `fk_research_access_request_item_targets_item_kind` | composite → (request_item_id, target_kind) | Targets of a request item (kind must match). |
| 98 | `mpas` | `research_access_request_item_targets` | `mpa_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `research_access_request_item_targets_mpa_id_fkey` | — | Requested MPA. |
| 99 | `ordinances` | `research_access_request_item_targets` | `ordinance_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `research_access_request_item_targets_ordinance_id_fkey` | — | Requested ordinance. |
| 100 | `users` | `research_access_request_item_targets` | `resolved_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `research_access_request_item_targets_resolved_by_fkey` | actor attribution | Matching Admin. |
| 101 | `research_access_requests` | `research_access_grants` | `request_id` | 1 : 0..1 | Optional (FK nullable: parent 0..1) | RESTRICT | `research_access_grants_request_id_fkey` | — | Originating request (one grant per request). |
| 102 | `users` | `research_access_grants` | `created_by` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `research_access_grants_created_by_fkey` | actor attribution | Approving Admin. |
| 103 | `users` | `research_access_grants` | `revoked_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `research_access_grants_revoked_by_fkey` | actor attribution | Revoking Admin. |
| 104 | `research_access_grants` | `research_access_grant_items` | `grant_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `research_access_grant_items_grant_id_fkey` | — | Datasets of a grant. |
| 105 | `research_access_request_items` | `research_access_grant_items` | `source_request_item_id, scope` | 1 : 0..1 | Optional (FK nullable: parent 0..1) | RESTRICT | `fk_research_access_grant_items_source_scope` | composite → (request_item_id, scope) | Request item approved (same scope). |
| 106 | `users` | `research_access_grant_items` | `revoked_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `research_access_grant_items_revoked_by_fkey` | actor attribution | Revoking Admin. |
| 107 | `research_access_grant_items` | `research_access_grant_item_targets` | `grant_item_id, target_kind` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `fk_research_access_grant_item_targets_item_kind` | composite → (grant_item_id, target_kind) | Targets of a grant item (kind must match). |
| 108 | `mpas` | `research_access_grant_item_targets` | `mpa_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `research_access_grant_item_targets_mpa_id_fkey` | — | Granted MPA. |
| 109 | `ordinances` | `research_access_grant_item_targets` | `ordinance_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `research_access_grant_item_targets_ordinance_id_fkey` | — | Granted ordinance. |
| 110 | `research_access_request_item_targets` | `research_access_grant_item_targets` | `source_request_target_id` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `research_access_grant_item_targets_source_request_target_id_fkey` | — | Requested target copied. |
| 111 | `users` | `protected_authority_holders` | `user_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `protected_authority_holders_user_id_fkey` | — | Holder (Admin). |
| 112 | `users` | `protected_authority_holders` | `granted_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `protected_authority_holders_granted_by_fkey` | actor attribution | Granting user. |
| 113 | `users` | `protected_authority_holders` | `revoked_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `protected_authority_holders_revoked_by_fkey` | actor attribution | Revoking user. |
| 114 | `users` | `authority_requests` | `subject_user_id` | 1 : 0..N | Mandatory (FK NOT NULL: every child has a parent) | RESTRICT | `authority_requests_subject_user_id_fkey` | — | Subject Admin. |
| 115 | `users` | `authority_requests` | `proposed_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `authority_requests_proposed_by_fkey` | actor attribution | Proposer. |
| 116 | `users` | `authority_requests` | `cosigned_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | RESTRICT | `authority_requests_cosigned_by_fkey` | actor attribution | Cosigner. |
| 117 | `users` | `activity_icons` | `created_by` | 1 : 0..N | Optional (FK nullable: parent 0..1) | SET NULL | `activity_icons_created_by_fkey` | actor attribution | Creator. |

## 2. Many-to-many relationships (through junction or link entities)

| Relationship | Implemented by | Notes |
|---|---|---|
| `ordinances` M:N `mpas` | `ordinance_mpas` (composite PK ordinance_id, mpa_id) | Pure junction table with attributes `relationship_scope`, `is_primary`. |
| `ordinances` M:N `ordinances` | `ordinance_relationships` | Directed, typed (amends/replaces/repeals/references); unique per (source, target, type); no self-link. |
| `research_access_request_items` M:N `mpas` / `ordinances` | `research_access_request_item_targets` | Exactly one of mpa_id / ordinance_id per row, matching the item's target_kind. |
| `research_access_grant_items` M:N `mpas` / `ordinances` | `research_access_grant_item_targets` | Same pattern for approved targets. |
| `effectiveness_assessments` M:N `meat_items` | `meat_assessment_responses` | Unique (assessment_id, meat_item_id); carries actual_points and remarks. |

## 3. One-to-one and self-referencing relationships

- **1 : 0..1 (physical):** `field_incidents` → `field_incident_analysis` (UNIQUE incident_id); `research_access_requests` → `research_access_grants` (UNIQUE request_id, nullable); `research_access_request_items` → `research_access_grant_items` (UNIQUE source_request_item_id); `research_api_clients` → `research_api_claims` (unique index on research_client_id WHERE NOT NULL).
- **1 : 0..1 (logical):** `users` → `identity_user_email_verifications` (user_id is the PK; no FK).
- **Self-referencing:** `mpa_spatial_components.parent_component_id` (component hierarchy; plus composite (parent_component_id, mpa_id) forcing the same MPA; cycles prevented by the backend) and `research_api_clients.rotated_from_client_id` (credential rotation chain; CHECK forbids pointing to itself).

## 4. Logical relationships without a physical FK

| Child | Column(s) | Refers to | Cardinality | Basis | Purpose |
|---|---|---|---|---|---|
| `identity_refresh_token_sessions` | `user_id` | users.(user_id) | users 1 : 0..N sessions | Django UUIDField (no ForeignKey); identity services write user_id of the signed-in user | Refresh-token sessions of a user. |
| `identity_login_mfa_challenges` | `user_id` | users.(user_id) | users 1 : 0..N challenges | Django UUIDField (no ForeignKey) | Emailed one-time codes of a user. |
| `identity_user_email_verifications` | `user_id` | users.(user_id) | users 1 : 0..1 state | user_id is the PK, so at most one row per user; no ForeignKey | Email verification state of a user. |
| `research_api_access_logs` | `target_filter_id` | mpas.(mpa_id) or ordinances.(ordinance_id) | polymorphic 0..1 | research/views.py records the validated ?mpa=/?ordinance= filter; kind given by the grant item's target_kind | Records which target filter a researcher request used. |
| `approval_requests` | `target_entity_type, target_entity_id` | any entity | polymorphic 0..1 | legacy generic target columns; typed target_* FKs supersede them | Legacy generic target. |
| `audit_logs` | `entity_type, entity_id` | any entity | polymorphic 0..1 | generic audit subject written by services | Audited entity. |

Other application-enforced (not SQL) integrity rules that span relationships:

- Child component boundaries must lie within their active parent component; parent cycles are rejected (backend service layer).
- A rule's `spatial_component_id`, and a component's establishing/revision ordinance, must belong to an MPA linked to that ordinance through `ordinance_mpas` (backend; validation SQL checks).
- Related ordinances (`ordinance_relationships`) must share at least one MPA (backend).
- Approval: requester and reviewer must differ, except the explicit Admin self-review path (SQL rule removed by migration 010; service enforces the rest). Only Admins approve/reject; Staff submit.
- Boundary approval promotes one version and historicalizes the previous current version in one transaction; the partial unique index guarantees one current version under races.
- MEAT: an assessment becomes `reviewed` only with exactly one response for each of the 48 catalogue items and a known `mpas.date_established`; only reviewed assessments are public/researcher-visible.
- Field incidents: public output only for `approved` incidents with a generalized location; reporter identity and exact `location` are never published; researchers get anonymous aggregates only.
- Ecosystems: only `verified` records are researcher-visible; `SIMULATED` rows are never exposed (also blocked from verification by a CHECK).
- Research: request status ↔ item decisions, per-item target limits and target eligibility are service-layer rules (migration 016 header); expiry (`expires_at`) is checked on every request; an expired credential cannot be rotated.
- Protected Authority: TOTP verification, lockout, waiting periods and who may propose/cosign are service-layer rules; SQL enforces states, the active-Admin requirement and last-holder protection.

## 5. Database trigger guards that differ from plain FK behaviour

These are database-level rules (not application code) that block deletes or updates even where the FK action alone would allow them.

| Table | Trigger | Effect |
|---|---|---|
| `approval_requests` | `trg_prevent_final_approval_request_delete` | Approved or rejected requests cannot be deleted (pending ones can, if nothing references them). |
| `ordinance_spatial_sources` | `trg_preserve_boundary_spatial_source` | A source linked to a boundary version cannot be deleted or unlinked. |
| `ordinance_spatial_points` | `trg_preserve_boundary_spatial_point` | Points of a boundary-linked source cannot be deleted or moved to another source. |
| `ordinance_spatial_points` | `trg_require_sequence_for_new_spatial_points` | New points need a sequence_number; it cannot be cleared. |
| `users` | `trg_users_removal_guard` | A removed user (deleted_at set) is permanent: status, role, email, password and deleted_at cannot change. |
| `users` | `trg_authority_holder_user_guard` | A user with a non-revoked Protected Authority assignment cannot be suspended, deactivated or demoted. |
| `protected_authority_holders` | `trg_authority_holder_guard / trg_authority_last_holder` | No DELETE; status only pending_enrollment→active|revoked, active→revoked; holder must be an active Admin; the last active holder cannot be removed (deferred). |
| `authority_requests` | `trg_authority_request_guard` | No DELETE; must start proposed; terminal states and identity are immutable; cosign cannot change. |
| `mpas` | `trg_require_mpa_archive_timestamp` | Archiving requires archived_at; it cannot be cleared while archived. |
| `ecosystem_records` | `trg_ecosystem_verified_immutable` | A verified record cannot be edited until returned to unreviewed. |
| `activity_icons` | `trg_activity_icons_guard / trg_activity_icons_capacity` | Image and creation data immutable; category of a referenced icon frozen; at most 200 icons. |
| `research_access_request_items / _targets` | `trg_research_request_item_guard, trg_research_request_target_guard, deferred *_targets_present / *_removed` | Requested scope and targets immutable after decision; selected/assisted items must have targets. |
| `research_access_grants / _items / _item_targets` | `trg_research_grant_guard, trg_research_grant_item_guard, trg_research_grant_target_guard, deferred *_targets_present` | Grant contents frozen once a credential or claim exists; only narrowing/revocation allowed; selected items must have targets. |
| `research_api_clients` | `trg_research_client_grant_guard` | grant_id immutable; the grant must be confirmed and not revoked; scopes must be within the grant's live items. |

In addition, the backend never hard-deletes most domain rows: MPAs are archived, components and ordinances are retired, users are soft-removed (`deleted_at`), and history tables are append-only. `ON DELETE RESTRICT` is therefore mainly a safety backstop. The only cascading FK is `meat_assessment_responses.assessment_id` (responses are deleted with their assessment).

## 6. Partial unique indexes acting as conditional cardinality

| Table | Index | Rule |
|---|---|---|
| `mpa_component_boundary_versions` | `uq_mpa_component_boundary_versions_current` | At most one `current` version per component. |
| `mpa_geometries` | `uq_mpa_geometries_current` | At most one current legacy geometry per MPA. |
| `approval_requests` | `uq_approval_requests_pending_boundary_version` | At most one pending boundary request per proposed version. |
| `notifications` | `uq_notifications_deduplication_key` | Deduplication key unique when present. |
| `ordinances` | `uq_ordinances_known_identity` | (issuing_body, ordinance_number, date_enacted) unique when date_enacted is known. |
| `ordinance_spatial_points` | `uq_ordinance_spatial_points_source_sequence` | Unique sequence per spatial source when set. |
| `ecosystem_records` | `uq_ecosystem_verified_baseline` | At most one verified baseline per (MPA, ecosystem type). |
| `research_api_claims` | `uq_research_api_claims_one_redeemed_per_request / _one_live_per_request / _client` | One redeemed and one live claim per request; a credential comes from at most one claim. |
| `research_access_requests` | `uq_research_access_requests_status_prefix / _status_hash` | Status-code prefix and digest unique when set. |
| `protected_authority_holders` | `uq_authority_holder_live_user / uq_authority_holder_live_bootstrap` | One non-revoked assignment per user; one live bootstrap assignment overall. |
| `authority_requests` | `uq_authority_request_open` | One open (proposed/accepted) request per (kind, subject). |
| `activity_icons` | `activity_icons_category_name_uq / _category_image_uq` | Unique name (case-insensitive) and unique image per category (expression indexes, not partial). |
| `users` | `idx_users_email_lower_unique` | Case-insensitive unique email (expression index). |
