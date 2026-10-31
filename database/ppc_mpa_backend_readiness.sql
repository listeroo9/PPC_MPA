-- Read-only backend-readiness diagnostics.
-- Run only after ppc_mpa_schema.sql and migrations 001-004.
-- Returned rows are review candidates, not automatic data-cleanup instructions.

SELECT
  current_setting('server_version') AS postgresql_version,
  PostGIS_Full_Version() AS postgis_version;

SELECT
  relation.relname AS table_name,
  constraint_row.conname AS constraint_name,
  constraint_row.contype AS constraint_type,
  constraint_row.convalidated AS validated
FROM pg_constraint AS constraint_row
JOIN pg_class AS relation
  ON relation.oid = constraint_row.conrelid
JOIN pg_namespace AS schema_row
  ON schema_row.oid = relation.relnamespace
WHERE schema_row.nspname = current_schema()
  AND NOT constraint_row.convalidated
ORDER BY relation.relname, constraint_row.conname;

SELECT
  'scoped_rule_without_linked_mpa' AS issue,
  rule.rule_id::text AS record_id,
  component.mpa_id::text AS mpa_id
FROM ordinance_rules AS rule
JOIN mpa_spatial_components AS component
  ON component.spatial_component_id = rule.spatial_component_id
WHERE rule.spatial_component_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM ordinance_mpas AS association
    WHERE association.ordinance_id = rule.ordinance_id
      AND association.mpa_id = component.mpa_id
  )
UNION ALL
SELECT
  'component_establishing_ordinance_not_linked_to_mpa',
  component.spatial_component_id::text,
  component.mpa_id::text
FROM mpa_spatial_components AS component
WHERE component.source_ordinance_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM ordinance_mpas AS association
    WHERE association.ordinance_id = component.source_ordinance_id
      AND association.mpa_id = component.mpa_id
  )
UNION ALL
SELECT
  'boundary_version_source_ordinance_not_linked_to_mpa',
  version.boundary_version_id::text,
  component.mpa_id::text
FROM mpa_component_boundary_versions AS version
JOIN mpa_spatial_components AS component
  ON component.spatial_component_id = version.spatial_component_id
WHERE version.source_ordinance_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM ordinance_mpas AS association
    WHERE association.ordinance_id = version.source_ordinance_id
      AND association.mpa_id = component.mpa_id
  )
ORDER BY issue, record_id;

SELECT
  request.approval_request_id,
  request.target_mpa_id,
  request.target_spatial_component_id,
  request.target_boundary_version_id,
  request.result_spatial_component_id,
  request.result_boundary_version_id
FROM approval_requests AS request
LEFT JOIN mpa_spatial_components AS target_component
  ON target_component.spatial_component_id = request.target_spatial_component_id
LEFT JOIN mpa_component_boundary_versions AS target_version
  ON target_version.boundary_version_id = request.target_boundary_version_id
LEFT JOIN mpa_spatial_components AS result_component
  ON result_component.spatial_component_id = request.result_spatial_component_id
LEFT JOIN mpa_component_boundary_versions AS result_version
  ON result_version.boundary_version_id = request.result_boundary_version_id
WHERE
  (request.target_spatial_component_id IS NOT NULL
    AND request.target_mpa_id IS NOT NULL
    AND target_component.mpa_id IS DISTINCT FROM request.target_mpa_id)
  OR (request.target_boundary_version_id IS NOT NULL
    AND target_version.spatial_component_id
      IS DISTINCT FROM request.target_spatial_component_id)
  OR (request.result_spatial_component_id IS NOT NULL
    AND request.target_mpa_id IS NOT NULL
    AND result_component.mpa_id IS DISTINCT FROM request.target_mpa_id)
  OR (request.result_boundary_version_id IS NOT NULL
    AND result_version.spatial_component_id
      IS DISTINCT FROM request.target_spatial_component_id)
  OR (request.result_boundary_version_id IS NOT NULL
    AND request.result_boundary_version_id
      IS DISTINCT FROM request.target_boundary_version_id)
ORDER BY request.approval_request_id;

SELECT
  component.spatial_component_id,
  component.mpa_id,
  component.name,
  component.geometry_status,
  component.verification_status,
  ST_IsValid(component.boundary) AS legacy_boundary_is_valid,
  ST_IsEmpty(component.boundary) AS legacy_boundary_is_empty
FROM mpa_spatial_components AS component
WHERE component.boundary IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM mpa_component_boundary_versions AS version
    WHERE version.spatial_component_id = component.spatial_component_id
  )
ORDER BY component.mpa_id, component.name;

SELECT
  mpa.mpa_id,
  mpa.name,
  mpa.deleted_at,
  mpa.archived_at
FROM mpas AS mpa
WHERE mpa.status = 'archived'
  AND mpa.archived_at IS NULL
ORDER BY mpa.name, mpa.mpa_id;

SELECT
  'legacy_mpa_geometry_rows' AS geometry_store,
  count(*) AS row_count
FROM mpa_geometries
UNION ALL
SELECT
  'component_inline_boundary_rows',
  count(*)
FROM mpa_spatial_components
WHERE boundary IS NOT NULL
UNION ALL
SELECT
  'component_boundary_version_rows',
  count(*)
FROM mpa_component_boundary_versions
ORDER BY geometry_store;

SELECT
  request.approval_request_id,
  request.request_type,
  request.action,
  request.status,
  request.target_mpa_id,
  request.target_spatial_component_id,
  request.target_boundary_version_id,
  request.target_ordinance_id
FROM approval_requests AS request
WHERE
  (request.request_type = 'mpa'
    AND ((request.action = 'create' AND request.target_mpa_id IS NOT NULL)
      OR (request.action <> 'create' AND request.target_mpa_id IS NULL)))
  OR (request.request_type = 'mpa_component'
    AND ((request.action = 'create' AND request.target_mpa_id IS NULL)
      OR (request.action <> 'create' AND request.target_spatial_component_id IS NULL)))
  OR (request.request_type = 'mpa_boundary'
    AND (request.target_spatial_component_id IS NULL
      OR request.target_boundary_version_id IS NULL))
  OR (request.request_type = 'ordinance'
    AND ((request.action = 'create' AND request.target_ordinance_id IS NOT NULL)
      OR (request.action <> 'create' AND request.target_ordinance_id IS NULL)))
ORDER BY request.submitted_at, request.approval_request_id;

SELECT
  record.ecosystem_record_id,
  record.mpa_id,
  record.ecosystem_type,
  record.area_value,
  record.area_unit,
  record.observation_date
FROM ecosystem_records AS record
WHERE record.record_kind IS NULL
ORDER BY record.mpa_id, record.ecosystem_type, record.created_at;

SELECT
  relation.relname AS table_name,
  index_row.relname AS index_name,
  index_state.indisvalid AS valid,
  index_state.indisready AS ready
FROM pg_index AS index_state
JOIN pg_class AS relation
  ON relation.oid = index_state.indrelid
JOIN pg_class AS index_row
  ON index_row.oid = index_state.indexrelid
JOIN pg_namespace AS schema_row
  ON schema_row.oid = relation.relnamespace
WHERE schema_row.nspname = current_schema()
  AND (NOT index_state.indisvalid OR NOT index_state.indisready)
ORDER BY relation.relname, index_row.relname;
