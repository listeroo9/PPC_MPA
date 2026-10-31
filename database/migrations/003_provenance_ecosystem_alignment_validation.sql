-- Validation for 003_provenance_ecosystem_alignment.sql.
-- Requires migrations 001-003. All fixture rows are rolled back.

BEGIN;

DO $$
DECLARE
  v_user_id uuid;
  v_mpa_id uuid;
  v_ordinance_id uuid;
  v_source_document_id uuid;
  v_map_reference_id uuid;
  v_component_id uuid;
  v_other_component_id uuid;
  v_boundary_version_id uuid;
  v_spatial_source_id uuid;
  v_text_source_id uuid;
  v_map_source_id uuid;
  v_point_id uuid;
  v_failed boolean := false;
  v_count integer;
  v_type text;
BEGIN
  IF to_regclass('mpa_component_boundary_versions') IS NULL
     OR to_regclass('ecosystem_records') IS NULL THEN
    RAISE EXCEPTION 'Migrations 001-003 must be applied before validation';
  END IF;

  INSERT INTO users (role_id, email, display_name, password_hash)
  SELECT r.role_id, 'phase10b3-validation@example.invalid', 'Phase 10B-3 Validation', 'test-hash'
  FROM roles AS r
  WHERE r.role_code = 'admin'
  RETURNING user_id INTO v_user_id;

  INSERT INTO mpas (name, mpa_type, status)
  VALUES ('Phase 10B-3 Validation MPA', 'core', 'active')
  RETURNING mpa_id INTO v_mpa_id;

  INSERT INTO ordinances (ordinance_number, title, issuing_body)
  VALUES ('10B3-VALIDATION', 'Provenance Validation', 'Validation Authority')
  RETURNING ordinance_id INTO v_ordinance_id;

  INSERT INTO ordinance_mpas (ordinance_id, mpa_id)
  VALUES (v_ordinance_id, v_mpa_id);

  INSERT INTO source_documents (
    ordinance_id, file_name, document_type, mime_type,
    storage_key, checksum, uploaded_by
  )
  VALUES (
    v_ordinance_id, 'phase10b3-source.pdf', 'ordinance', 'application/pdf',
    'validation/phase10b3-source.pdf', 'preserve-this-checksum', v_user_id
  )
  RETURNING source_document_id INTO v_source_document_id;

  INSERT INTO mpa_spatial_components (mpa_id, name, component_type)
  VALUES (v_mpa_id, 'Provenance component', 'reserve')
  RETURNING spatial_component_id INTO v_component_id;
  INSERT INTO mpa_spatial_components (mpa_id, name, component_type)
  VALUES (v_mpa_id, 'Other provenance component', 'reserve')
  RETURNING spatial_component_id INTO v_other_component_id;

  INSERT INTO mpa_component_boundary_versions (spatial_component_id, status)
  VALUES (v_component_id, 'draft')
  RETURNING boundary_version_id INTO v_boundary_version_id;

  INSERT INTO ordinance_map_references (
    ordinance_id, source_document_id, label, reference_type,
    description, source_page, source_reference
  )
  VALUES (
    v_ordinance_id, v_source_document_id, 'Annex map', 'annex',
    'Map sheet showing the boundary', 4, 'Annex B, Map Sheet 2'
  )
  RETURNING map_reference_id INTO v_map_reference_id;

  INSERT INTO ordinance_spatial_sources (
    ordinance_id, spatial_component_id, boundary_version_id,
    source_document_id, map_reference_id, source_type,
    raw_coordinate_text, source_page, source_reference,
    datum, projection, grid_zone, units, epsg_code, source_x, source_y
  )
  VALUES (
    v_ordinance_id, v_component_id, v_boundary_version_id,
    v_source_document_id, v_map_reference_id, 'projected-xy',
    'E 423581.22 N 1078612.54', 3, 'Annex A, Table 1',
    'PRS92', 'Transverse Mercator', 'Zone 3', 'metres', NULL,
    423581.22, 1078612.54
  )
  RETURNING spatial_source_id INTO v_spatial_source_id;

  INSERT INTO ordinance_spatial_sources (
    ordinance_id, spatial_component_id, boundary_version_id,
    source_document_id, source_type, raw_legal_description, source_reference
  )
  VALUES (
    v_ordinance_id, v_component_id, v_boundary_version_id,
    v_source_document_id, 'textual-boundary',
    'Following the coastline northward to Point A.', 'Section 4, Boundary Description'
  )
  RETURNING spatial_source_id INTO v_text_source_id;

  INSERT INTO ordinance_spatial_sources (
    ordinance_id, spatial_component_id, boundary_version_id,
    source_document_id, map_reference_id, source_type, source_reference
  )
  VALUES (
    v_ordinance_id, v_component_id, v_boundary_version_id,
    v_source_document_id, v_map_reference_id, 'map-reference', 'Annex B, Map Sheet 2'
  )
  RETURNING spatial_source_id INTO v_map_source_id;

  SELECT count(*) INTO v_count
  FROM ordinance_spatial_sources
  WHERE boundary_version_id = v_boundary_version_id;
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'One-to-many boundary provenance relationship failed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM ordinance_spatial_sources
    WHERE spatial_source_id = v_spatial_source_id
      AND raw_coordinate_text = 'E 423581.22 N 1078612.54'
      AND source_x = 423581.22 AND source_y = 1078612.54
      AND datum = 'PRS92' AND epsg_code IS NULL
      AND source_document_id = v_source_document_id
      AND boundary_version_id = v_boundary_version_id
  ) THEN
    RAISE EXCEPTION 'Raw projected source/document/version metadata did not persist';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM source_documents
    WHERE source_document_id = v_source_document_id
      AND checksum = 'preserve-this-checksum'
      AND storage_key = 'validation/phase10b3-source.pdf'
  ) THEN
    RAISE EXCEPTION 'Source-document storage/checksum metadata did not persist';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM ordinance_spatial_sources
    WHERE spatial_source_id = v_text_source_id
      AND raw_legal_description = 'Following the coastline northward to Point A.'
  ) OR EXISTS (
    SELECT 1 FROM ordinance_spatial_points
    WHERE spatial_source_id = v_text_source_id
  ) THEN
    RAISE EXCEPTION 'Textual boundary source required or fabricated coordinate points';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM ordinance_spatial_sources
    WHERE spatial_source_id = v_map_source_id
      AND source_type = 'map-reference'
  ) OR EXISTS (
    SELECT 1 FROM ordinance_spatial_points
    WHERE spatial_source_id = v_map_source_id
  ) THEN
    RAISE EXCEPTION 'Map-reference source required or fabricated coordinate points';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_spatial_sources (
      ordinance_id, spatial_component_id, boundary_version_id, source_type
    )
    VALUES (
      v_ordinance_id, v_other_component_id, v_boundary_version_id, 'unknown'
    );
  EXCEPTION WHEN foreign_key_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Cross-component boundary provenance was accepted';
  END IF;

  INSERT INTO ordinance_spatial_points (
    spatial_source_id, sequence_number, point_label,
    raw_coordinate_text, raw_row_text, candidate_first, candidate_second,
    status, longitude, latitude, geometry, source_page
  )
  VALUES (
    v_spatial_source_id, 1, 'Point A',
    'E 423581.22 N 1078612.54', 'Point A: E 423581.22 N 1078612.54',
    '423581.22', '1078612.54', 'verified',
    118.70, 9.70, ST_SetSRID(ST_MakePoint(118.70, 9.70), 4326), 3
  )
  RETURNING spatial_point_id INTO v_point_id;

  INSERT INTO ordinance_spatial_points (
    spatial_source_id, sequence_number, point_label,
    raw_coordinate_text, status
  )
  VALUES (
    v_spatial_source_id, 2, 'Point B', '09°44''12.4" N, 118°42''06.3" E',
    'unreviewed'
  );

  IF NOT EXISTS (
    SELECT 1 FROM ordinance_spatial_points
    WHERE spatial_point_id = v_point_id
      AND sequence_number = 1 AND point_label = 'Point A'
      AND raw_coordinate_text = 'E 423581.22 N 1078612.54'
      AND longitude = 118.70 AND latitude = 9.70
      AND ST_SRID(geometry) = 4326
  ) THEN
    RAISE EXCEPTION 'Ordered raw/normalized point data did not persist';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_spatial_points (spatial_source_id, sequence_number, raw_coordinate_text)
    VALUES (v_spatial_source_id, 1, 'duplicate sequence');
  EXCEPTION WHEN unique_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Duplicate point sequence within source was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_spatial_points (spatial_source_id, sequence_number)
    VALUES (v_spatial_source_id, 0);
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Non-positive point sequence was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_spatial_points (spatial_source_id, raw_coordinate_text)
    VALUES (v_spatial_source_id, 'legacy order must not be used by new point rows');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'New point without stable sequence number was accepted';
  END IF;

  v_failed := false;
  BEGIN
    DELETE FROM ordinance_spatial_points WHERE spatial_point_id = v_point_id;
  EXCEPTION WHEN raise_exception THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Boundary-linked point hard-delete was accepted';
  END IF;

  v_failed := false;
  BEGIN
    UPDATE ordinance_spatial_points
    SET spatial_source_id = v_text_source_id
    WHERE spatial_point_id = v_point_id;
  EXCEPTION WHEN raise_exception THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Boundary-linked point reassignment was accepted';
  END IF;

  v_failed := false;
  BEGIN
    DELETE FROM ordinance_spatial_sources WHERE spatial_source_id = v_text_source_id;
  EXCEPTION WHEN raise_exception THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Boundary-linked source hard-delete was accepted';
  END IF;

  v_failed := false;
  BEGIN
    UPDATE ordinance_spatial_sources
    SET boundary_version_id = NULL
    WHERE spatial_source_id = v_text_source_id;
  EXCEPTION WHEN raise_exception THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Boundary-linked source detachment was accepted';
  END IF;

  v_failed := false;
  BEGIN
    DELETE FROM source_documents WHERE source_document_id = v_source_document_id;
  EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Spatial evidence source document hard-delete was accepted';
  END IF;

  INSERT INTO ordinance_declared_areas (
    ordinance_id, source_document_id, declared_value, unit,
    raw_declared_value, source_reference, source_page
  )
  VALUES (
    v_ordinance_id, v_source_document_id, 12.5, 'hectares',
    '12.5 ha', 'Section 3, Declared Area', 2
  );
  IF NOT EXISTS (
    SELECT 1 FROM ordinance_declared_areas
    WHERE raw_declared_value = '12.5 ha'
      AND declared_value = 12.5 AND unit = 'hectares'
      AND source_reference = 'Section 3, Declared Area'
  ) THEN
    RAISE EXCEPTION 'Declared-area provenance did not persist distinctly';
  END IF;

  INSERT INTO ecosystem_records (
    mpa_id, ecosystem_type, area_value, area_unit, record_kind, status, notes
  )
  VALUES (
    v_mpa_id, 'mangrove', 4.5, 'hectares', 'baseline', 'declared', 'Inventory coverage'
  );

  v_failed := false;
  BEGIN
    INSERT INTO ecosystem_records (
      mpa_id, ecosystem_type, area_value, area_unit, record_kind
    )
    VALUES (v_mpa_id, 'seagrass', 6.0, 'hectares', 'monitoring');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Monitoring record without observation_date was accepted';
  END IF;

  INSERT INTO ecosystem_records (
    mpa_id, ecosystem_type, area_value, area_unit,
    observation_date, record_kind, source_document_id, source_reference
  )
  VALUES (
    v_mpa_id, 'seagrass', 6.0, 'hectares',
    DATE '2026-03-14', 'monitoring', v_source_document_id, 'Field survey'
  );

  INSERT INTO ecosystem_records (
    mpa_id, ecosystem_type, area_value, area_unit, record_kind
  )
  VALUES (v_mpa_id, 'coral-reef', 8.25, 'hectares', 'baseline');

  INSERT INTO ecosystem_records (
    mpa_id, ecosystem_type, area_value, area_unit
  )
  VALUES (v_mpa_id, 'mangrove', 1.25, 'hectares');

  IF NOT EXISTS (
    SELECT 1 FROM ecosystem_records
    WHERE mpa_id = v_mpa_id AND record_kind = 'baseline'
      AND observation_date IS NULL AND area_value = 4.5
  ) OR NOT EXISTS (
    SELECT 1 FROM ecosystem_records
    WHERE mpa_id = v_mpa_id AND record_kind = 'monitoring'
      AND observation_date = DATE '2026-03-14' AND area_value = 6.0
  ) THEN
    RAISE EXCEPTION 'Baseline/monitoring classification semantics failed';
  END IF;

  SELECT count(*) INTO v_count
  FROM ecosystem_records
  WHERE mpa_id = v_mpa_id AND record_kind IS NULL;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Legacy unclassified ecosystem rows were not preserved as unknown';
  END IF;

  FOREACH v_type IN ARRAY ARRAY[
    'geographic-dms', 'geographic-decimal', 'projected', 'local-grid',
    'bearing-distance', 'unknown', 'geographic-ddm', 'projected-xy',
    'textual-boundary', 'map-reference'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_enum AS enum
      JOIN pg_type AS type ON type.oid = enum.enumtypid
      WHERE type.typname = 'coordinate_source_type'
        AND enum.enumlabel = v_type
    ) THEN
      RAISE EXCEPTION 'Missing coordinate-source value %', v_type;
    END IF;
    INSERT INTO ordinance_spatial_sources (
      ordinance_id, spatial_component_id, source_type, raw_coordinate_text
    )
    VALUES (
      v_ordinance_id, v_component_id,
      v_type::coordinate_source_type, 'enum acceptance validation'
    );
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema()
      AND indexname = 'uq_ordinance_spatial_points_source_sequence'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema()
      AND indexname = 'idx_ecosystem_records_mpa_kind'
  ) THEN
    RAISE EXCEPTION 'Missing point-sequence or ecosystem-classification index';
  END IF;

  RAISE NOTICE 'PASS: coordinate-source values, raw/normalized provenance, ordered points, FK protection, declared areas, and ecosystem classification';
END $$;

ROLLBACK;
