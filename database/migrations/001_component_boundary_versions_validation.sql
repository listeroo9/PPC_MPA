-- Validation for 001_component_boundary_versions.sql.
-- All fixture rows are rolled back; run only after applying the migration.

BEGIN;

DO $$
DECLARE
  v_user_id uuid;
  v_mpa_id uuid;
  v_other_mpa_id uuid;
  v_ordinance_id uuid;
  v_component_id uuid;
  v_other_component_id uuid;
  v_version_id uuid;
  v_rejected_version_id uuid;
  v_failed boolean := false;
  v_version_count integer;
BEGIN
  IF to_regclass('mpa_component_boundary_versions') IS NULL THEN
    RAISE EXCEPTION 'Missing mpa_component_boundary_versions table';
  END IF;

  INSERT INTO users (role_id, email, display_name, password_hash)
  SELECT r.role_id, 'phase10b1-validation@example.invalid', 'Phase 10B-1 Validation', 'test-hash'
  FROM roles AS r
  WHERE r.role_code = 'admin'
  RETURNING user_id INTO v_user_id;

  INSERT INTO mpas (name, mpa_type, status)
  VALUES ('Phase 10B-1 Validation MPA', 'core', 'active')
  RETURNING mpa_id INTO v_mpa_id;

  INSERT INTO mpas (name, mpa_type, status)
  VALUES ('Phase 10B-1 Other MPA', 'core', 'active')
  RETURNING mpa_id INTO v_other_mpa_id;

  INSERT INTO ordinances (ordinance_number, title, issuing_body)
  VALUES ('10B1-VALIDATION', 'Boundary Version Validation', 'Validation Authority')
  RETURNING ordinance_id INTO v_ordinance_id;

  INSERT INTO mpa_spatial_components (
    mpa_id, name, component_type, display_order, source_ordinance_id
  )
  VALUES (v_mpa_id, 'Parent component', 'reserve', 0, v_ordinance_id)
  RETURNING spatial_component_id INTO v_component_id;

  INSERT INTO mpa_spatial_components (mpa_id, name, component_type, display_order)
  VALUES (v_other_mpa_id, 'Other MPA component', 'reserve', 0)
  RETURNING spatial_component_id INTO v_other_component_id;

  v_failed := false;
  BEGIN
    INSERT INTO mpa_component_boundary_versions (spatial_component_id, geometry)
    VALUES (
      gen_random_uuid(),
      ST_GeomFromText(
        'MULTIPOLYGON(((118.68 9.68,118.69 9.68,118.69 9.69,118.68 9.69,118.68 9.68)))',
        4326
      )
    );
  EXCEPTION WHEN foreign_key_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'A boundary version with a missing component was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO mpa_spatial_components (
      mpa_id, parent_component_id, name, component_type, display_order
    )
    VALUES (v_mpa_id, v_other_component_id, 'Invalid cross-MPA child', 'zone', 0);
  EXCEPTION WHEN foreign_key_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Cross-MPA parent relationship was accepted';
  END IF;

  INSERT INTO mpa_spatial_components (
    mpa_id, parent_component_id, name, component_type, display_order
  )
  VALUES (v_mpa_id, v_component_id, 'Valid child', 'zone', 1);

  INSERT INTO mpa_component_boundary_versions (
    spatial_component_id, geometry, status, verification_status,
    source_ordinance_id, declared_area_ha, created_by
  )
  VALUES (
    v_component_id,
    ST_GeomFromText(
      'MULTIPOLYGON(((118.70 9.70,118.71 9.70,118.71 9.71,118.70 9.71,118.70 9.70)))',
      4326
    ),
    'current', 'unreviewed', v_ordinance_id, 12.5, v_user_id
  )
  RETURNING boundary_version_id INTO v_version_id;

  IF (SELECT ST_GeometryType(geometry) FROM mpa_component_boundary_versions WHERE boundary_version_id = v_version_id) <> 'ST_MultiPolygon'
     OR (SELECT ST_SRID(geometry) FROM mpa_component_boundary_versions WHERE boundary_version_id = v_version_id) <> 4326 THEN
    RAISE EXCEPTION 'Version geometry type or SRID was not preserved';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO mpa_component_boundary_versions (spatial_component_id, geometry, status)
    VALUES (
      v_component_id,
      ST_GeomFromText(
        'MULTIPOLYGON(((118.72 9.72,118.73 9.72,118.73 9.73,118.72 9.73,118.72 9.72)))',
        4326
      ),
      'current'
    );
  EXCEPTION WHEN unique_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'A second current version for the same component was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO mpa_component_boundary_versions (spatial_component_id, status)
    VALUES (v_component_id, 'current');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Current version without geometry was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO mpa_component_boundary_versions (
      spatial_component_id, geometry, status, verification_status
    )
    VALUES (
      v_component_id,
      ST_GeomFromText('MULTIPOLYGON EMPTY', 4326),
      'historical', 'verified'
    );
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Verified empty geometry was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_spatial_sources (
      ordinance_id, spatial_component_id, boundary_version_id,
      source_type, raw_coordinate_text
    )
    VALUES (
      v_ordinance_id, v_other_component_id, v_version_id,
      'unknown', 'component/version mismatch'
    );
  EXCEPTION WHEN foreign_key_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'A provenance source linked to the wrong component was accepted';
  END IF;

  INSERT INTO mpa_component_boundary_versions (
    spatial_component_id, geometry, status, verification_status
  )
  VALUES (
    v_component_id,
    ST_GeomFromText(
      'MULTIPOLYGON(((118.72 9.72,118.73 9.72,118.73 9.73,118.72 9.73,118.72 9.72)))',
      4326
    ),
    'rejected', 'rejected'
  )
  RETURNING boundary_version_id INTO v_rejected_version_id;
  IF (
    SELECT status FROM mpa_component_boundary_versions
    WHERE boundary_version_id = v_rejected_version_id
  ) <> 'rejected' THEN
    RAISE EXCEPTION 'Rejected version lifecycle was not preserved';
  END IF;

  INSERT INTO ordinance_spatial_sources (
    ordinance_id, spatial_component_id, boundary_version_id,
    source_type, raw_coordinate_text, verification_status
  )
  VALUES
    (v_ordinance_id, v_component_id, v_version_id, 'geographic-decimal', '118.70, 9.70', 'unreviewed'),
    (v_ordinance_id, v_component_id, v_version_id, 'unknown', 'source page 2', 'unresolved');

  IF (
    SELECT count(*) FROM ordinance_spatial_sources
    WHERE boundary_version_id = v_version_id
  ) <> 2 THEN
    RAISE EXCEPTION 'One-to-many version provenance relationship failed';
  END IF;

  UPDATE mpa_spatial_components
  SET status = 'retired', retired_at = now(), retired_by = v_user_id,
      retirement_reason = 'Validation fixture'
  WHERE spatial_component_id = v_component_id;

  SELECT count(*) INTO v_version_count
  FROM mpa_component_boundary_versions
  WHERE spatial_component_id = v_component_id;
  IF v_version_count <> 2 THEN
    RAISE EXCEPTION 'Retiring component removed or altered boundary history';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema()
      AND indexname = 'uq_mpa_component_boundary_versions_current'
  ) THEN
    RAISE EXCEPTION 'Missing one-current-version partial unique index';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema()
      AND indexname = 'idx_mpa_component_boundary_versions_geometry_gist'
      AND indexdef ILIKE '%USING gist%'
  ) THEN
    RAISE EXCEPTION 'Missing boundary-version geometry GiST index';
  END IF;

  RAISE NOTICE 'PASS: boundary-version, same-MPA hierarchy, current uniqueness, geometry, provenance, retirement, and GiST checks';
END $$;

ROLLBACK;
