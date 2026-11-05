-- Validation for database/ppc_mpa_schema.sql
-- Run after installing the schema. Every test row is rolled back.
-- Expected constraint failures are caught and reported as PASS.

BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.insert_schema_validation_spatial_point(
  p_spatial_source_id uuid,
  p_sequence_number integer,
  p_point_label text,
  p_raw_coordinate_text text,
  p_status spatial_point_status,
  p_verification_status verification_status,
  p_latitude numeric,
  p_longitude numeric
)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'ordinance_spatial_points'
      AND column_name = 'sequence_number'
  ) THEN
    EXECUTE
      'INSERT INTO ordinance_spatial_points (
         spatial_source_id, sequence_number, point_label, raw_coordinate_text,
         status, verification_status, latitude, longitude
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)'
    USING p_spatial_source_id, p_sequence_number, p_point_label,
      p_raw_coordinate_text, p_status, p_verification_status,
      p_latitude, p_longitude;
  ELSE
    INSERT INTO ordinance_spatial_points (
      spatial_source_id, point_label, raw_coordinate_text,
      status, verification_status, latitude, longitude
    )
    VALUES (
      p_spatial_source_id, p_point_label, p_raw_coordinate_text,
      p_status, p_verification_status, p_latitude, p_longitude
    );
  END IF;
END;
$$;

DO $$
DECLARE
  v_role_count integer;
  v_generated uuid;
BEGIN
  IF PostGIS_Version() IS NULL THEN
    RAISE EXCEPTION 'PostGIS is unavailable';
  END IF;
  SELECT count(*) INTO v_role_count FROM roles AS r WHERE r.role_code IN ('admin', 'staff');
  IF v_role_count <> 2 THEN
    RAISE EXCEPTION 'Expected admin and staff roles';
  END IF;
  v_generated := gen_random_uuid();
  IF v_generated IS NULL THEN
    RAISE EXCEPTION 'UUID generation failed';
  END IF;
  RAISE NOTICE 'PASS: PostGIS, seeded roles, and UUID defaults are available';
END $$;

DO $$
DECLARE
  v_admin_role uuid;
  v_user_id uuid;
  v_mpa_id uuid;
  v_ordinance_id uuid;
  v_spatial_source_id uuid;
  v_geometry_id uuid;
  v_check_mpa_id uuid;
  v_failed boolean := false;
BEGIN
  SELECT r.role_id INTO v_admin_role FROM roles AS r WHERE r.role_code = 'admin';
  INSERT INTO users (role_id, email, display_name, password_hash)
  VALUES (v_admin_role, 'schema-validation@example.invalid', 'Schema Validation User', 'test-hash')
  RETURNING user_id INTO v_user_id;

  INSERT INTO mpas (legacy_mpa_id, name, mpa_type, status, created_by)
  VALUES ('validation-mpa', 'Validation MPA', 'core', 'active', v_user_id)
  RETURNING mpa_id INTO v_mpa_id;

  INSERT INTO mpa_geometries (mpa_id, geometry, geometry_status, verification_status, is_current, created_by)
  VALUES
    (v_mpa_id, ST_GeomFromText('MULTIPOLYGON EMPTY', 4326), 'rejected', 'rejected', false, v_user_id),
    (v_mpa_id, ST_GeomFromText('MULTIPOLYGON EMPTY', 4326), 'candidate', 'unreviewed', false, v_user_id),
    (v_mpa_id, ST_GeomFromText('MULTIPOLYGON EMPTY', 4326), 'needs_review', 'unresolved', false, v_user_id),
    (v_mpa_id, ST_GeomFromText('MULTIPOLYGON(((118.70 9.70,118.71 9.70,118.71 9.71,118.70 9.71,118.70 9.70)))', 4326), 'published', 'verified', true, v_user_id);

  SELECT mg.geometry_id INTO v_geometry_id FROM mpa_geometries AS mg WHERE mg.mpa_id = v_mpa_id AND mg.is_current;
  IF v_geometry_id IS NULL THEN
    RAISE EXCEPTION 'Current geometry was not stored';
  END IF;

  -- A valid second current row must reach the partial unique index.
  v_failed := false;
  BEGIN
    INSERT INTO mpa_geometries (mpa_id, geometry, geometry_status, verification_status, is_current, created_by)
    VALUES (v_mpa_id, ST_GeomFromText('MULTIPOLYGON(((118.72 9.72,118.73 9.72,118.73 9.73,118.72 9.73,118.72 9.72)))', 4326), 'published', 'verified', true, v_user_id);
  EXCEPTION WHEN unique_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Second current geometry was accepted';
  END IF;

  INSERT INTO mpas (legacy_mpa_id, name, mpa_type, status, created_by)
  VALUES ('validation-current-check-mpa', 'Current Geometry Check MPA', 'core', 'active', v_user_id)
  RETURNING mpa_id INTO v_check_mpa_id;

  -- A current row without geometry must fail only the current-geometry CHECK.
  v_failed := false;
  BEGIN
    INSERT INTO mpa_geometries (mpa_id, geometry_status, verification_status, is_current, created_by)
    VALUES (v_check_mpa_id, 'published', 'verified', true, v_user_id);
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Current NULL geometry was accepted'; END IF;

  -- A valid geometry with candidate status must fail only the lifecycle-status CHECK.
  v_failed := false;
  BEGIN
    INSERT INTO mpa_geometries (mpa_id, geometry, geometry_status, verification_status, is_current, created_by)
    VALUES (v_check_mpa_id, ST_GeomFromText('MULTIPOLYGON(((118.74 9.74,118.75 9.74,118.75 9.75,118.74 9.75,118.74 9.74)))', 4326), 'candidate', 'verified', true, v_user_id);
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Current candidate geometry was accepted'; END IF;

  -- A published geometry without verified status must fail only the verification CHECK.
  v_failed := false;
  BEGIN
    INSERT INTO mpa_geometries (mpa_id, geometry, geometry_status, verification_status, is_current, created_by)
    VALUES (v_check_mpa_id, ST_GeomFromText('MULTIPOLYGON(((118.76 9.76,118.77 9.76,118.77 9.77,118.76 9.77,118.76 9.76)))', 4326), 'published', 'unresolved', true, v_user_id);
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Current unverified geometry was accepted'; END IF;

  INSERT INTO ordinances (ordinance_number, title, issuing_body, date_enacted, legal_status, created_by)
  VALUES ('VAL-001', 'Validation Ordinance', 'Validation Authority', NULL, 'active', v_user_id)
  RETURNING ordinance_id INTO v_ordinance_id;

  INSERT INTO ordinance_mpas (ordinance_id, mpa_id, is_primary)
  VALUES (v_ordinance_id, v_mpa_id, true);

  INSERT INTO ordinance_spatial_sources (ordinance_id, source_type, raw_coordinate_text, crs_raw_text, verification_status, unresolved_note)
  VALUES (v_ordinance_id, 'projected', '668917 1085836', NULL, 'unresolved', 'Unknown CRS requires verification')
  RETURNING spatial_source_id INTO v_spatial_source_id;

  PERFORM pg_temp.insert_schema_validation_spatial_point(
    v_spatial_source_id, 7, '7', 'unreadable',
    'unresolved', 'unresolved', NULL, NULL
  );

  IF (SELECT o.date_enacted FROM ordinances AS o WHERE o.ordinance_id = v_ordinance_id) IS NOT NULL THEN
    RAISE EXCEPTION 'Nullable ordinance date did not remain NULL';
  END IF;
  IF (SELECT osp.geometry FROM ordinance_spatial_points AS osp WHERE osp.spatial_source_id = v_spatial_source_id LIMIT 1) IS NOT NULL THEN
    RAISE EXCEPTION 'Unresolved point unexpectedly has geometry';
  END IF;
  RAISE NOTICE 'PASS: MPA geometry history/current rule, nullable ordinance date, projected raw source, and unresolved Point 7';
END $$;

DO $$
DECLARE
  v_authority uuid;
  v_failed boolean := false;
BEGIN
  SELECT r.role_id INTO v_authority FROM roles AS r WHERE r.role_code = 'admin';
  INSERT INTO ordinances (ordinance_number, title, issuing_body, date_enacted)
  VALUES ('VAL-DUP', 'Duplicate A', 'Validation Authority', DATE '2026-01-01');
  BEGIN
    INSERT INTO ordinances (ordinance_number, title, issuing_body, date_enacted)
    VALUES ('VAL-DUP', 'Duplicate B', 'Validation Authority', DATE '2026-01-01');
  EXCEPTION WHEN unique_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Known ordinance identity duplicate was accepted';
  END IF;
  INSERT INTO ordinances (ordinance_number, title, issuing_body, date_enacted)
  VALUES ('VAL-DUP', 'Unresolved Date Variant', 'Validation Authority', NULL);
  RAISE NOTICE 'PASS: Known ordinance identity duplicate rejected; NULL-date variant remains representable';
END $$;

DO $$
DECLARE
  v_authority uuid;
  v_user_id uuid;
  v_mpa_id uuid;
  v_assessment_id uuid;
  v_item_id uuid;
  v_response_id uuid;
  v_failed boolean := false;
BEGIN
  SELECT r.role_id INTO v_authority FROM roles AS r WHERE r.role_code = 'admin';
  INSERT INTO users (role_id, email, display_name, password_hash)
  VALUES (v_authority, 'assessment-validation@example.invalid', 'Assessment Validation User', 'test-hash')
  RETURNING user_id INTO v_user_id;
  INSERT INTO mpas (name, mpa_type, status) VALUES ('Assessment Validation MPA', 'core', 'active') RETURNING mpa_id INTO v_mpa_id;
  INSERT INTO effectiveness_assessments (mpa_id, assessment_date, submitted_by, evaluator_name)
  VALUES (v_mpa_id, DATE '2026-01-01', v_user_id, 'Assessment Validation User') RETURNING assessment_id INTO v_assessment_id;
  INSERT INTO meat_items (item_code, level_number, section_code, title, guide_question, max_points, is_threshold, sequence_number)
  VALUES ('VAL.1', 1, 'VAL', 'Validation item', 'Validation question', 1, false, 9001)
  RETURNING meat_item_id INTO v_item_id;
  INSERT INTO meat_assessment_responses (assessment_id, meat_item_id, actual_points, remarks)
  VALUES (v_assessment_id, v_item_id, 1, 'Validation remark') RETURNING response_id INTO v_response_id;

  BEGIN
    INSERT INTO meat_assessment_responses (assessment_id, meat_item_id, actual_points)
    VALUES (v_assessment_id, v_item_id, 0);
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  WHEN unique_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Duplicate MEAT response was accepted'; END IF;

  v_failed := false;
  BEGIN
    UPDATE meat_assessment_responses SET actual_points = 2 WHERE response_id = v_response_id;
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Invalid MEAT point value was accepted'; END IF;
  RAISE NOTICE 'PASS: MEAT response uniqueness and point-value checks';
END $$;

DO $$
DECLARE
  v_authority uuid;
  v_user_id uuid;
  v_mpa_id uuid;
  v_assessment_id uuid;
  v_ordinance_id uuid;
  v_spatial_source_id uuid;
  v_failed boolean := false;
BEGIN
  SELECT r.role_id INTO v_authority FROM roles AS r WHERE r.role_code = 'admin';
  INSERT INTO users (role_id, email, display_name, password_hash)
  VALUES (v_authority, 'constraint-validation@example.invalid', 'Constraint Validation User', 'test-hash')
  RETURNING user_id INTO v_user_id;
  INSERT INTO mpas (name, mpa_type, status) VALUES ('Constraint Validation MPA', 'core', 'active') RETURNING mpa_id INTO v_mpa_id;
  INSERT INTO ordinances (ordinance_number, title, issuing_body) VALUES ('VAL-CHECK', 'Constraint Ordinance', 'Validation Authority') RETURNING ordinance_id INTO v_ordinance_id;
  INSERT INTO ordinance_spatial_sources (ordinance_id, source_type, verification_status)
  VALUES (v_ordinance_id, 'unknown', 'unresolved') RETURNING spatial_source_id INTO v_spatial_source_id;
  INSERT INTO effectiveness_assessments (mpa_id, assessment_date, submitted_by, evaluator_name)
  VALUES (v_mpa_id, DATE '2026-01-01', v_user_id, 'Constraint Validation User');

  PERFORM pg_temp.insert_schema_validation_spatial_point(
    v_spatial_source_id, 1, NULL, NULL, 'unresolved', 'unreviewed', NULL, NULL
  );
  PERFORM pg_temp.insert_schema_validation_spatial_point(
    v_spatial_source_id, 2, NULL, NULL, 'unresolved', 'unreviewed', 10, 20
  );

  v_failed := false;
  BEGIN
    PERFORM pg_temp.insert_schema_validation_spatial_point(
      v_spatial_source_id, 3, NULL, NULL, 'unresolved', 'unreviewed', 10, NULL
    );
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Latitude-only point was accepted'; END IF;

  v_failed := false;
  BEGIN
    PERFORM pg_temp.insert_schema_validation_spatial_point(
      v_spatial_source_id, 4, NULL, NULL, 'unresolved', 'unreviewed', NULL, 20
    );
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Longitude-only point was accepted'; END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_declared_areas (ordinance_id, declared_value, unit) VALUES (v_ordinance_id, -1, 'hectares');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Negative declared area was accepted'; END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_relationships (source_ordinance_id, target_ordinance_id, relationship_type)
    VALUES (v_ordinance_id, v_ordinance_id, 'references');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Self-relationship was accepted'; END IF;

  v_failed := false;
  BEGIN
    PERFORM pg_temp.insert_schema_validation_spatial_point(
      v_spatial_source_id, 5, NULL, NULL, 'unresolved', 'unreviewed', 95, 10
    );
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Invalid latitude was accepted'; END IF;

  v_failed := false;
  BEGIN
    PERFORM pg_temp.insert_schema_validation_spatial_point(
      v_spatial_source_id, 6, NULL, NULL, 'unresolved', 'unreviewed', 10, 200
    );
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Invalid longitude was accepted'; END IF;
  RAISE NOTICE 'PASS: Declared-area, self-relationship, latitude, and longitude checks';
END $$;

DO $$
DECLARE
  v_authority uuid;
  v_user_id uuid;
  v_source_mpa_id uuid;
  v_source_ordinance_id uuid;
  v_incident_id uuid;
  v_assessment_id uuid;
  v_before_ordinance integer;
  v_before_incident integer;
  v_before_assessment integer;
BEGIN
  SELECT r.role_id INTO v_authority FROM roles AS r WHERE r.role_code = 'admin';
  INSERT INTO users (role_id, email, display_name, password_hash)
  VALUES (v_authority, 'history-validation@example.invalid', 'History Validation User', 'test-hash')
  RETURNING user_id INTO v_user_id;
  INSERT INTO mpas (name, mpa_type, status) VALUES ('History Validation MPA', 'core', 'active') RETURNING mpa_id INTO v_source_mpa_id;
  INSERT INTO ordinances (ordinance_number, title, issuing_body) VALUES ('VAL-HISTORY', 'History Ordinance', 'Validation Authority') RETURNING ordinance_id INTO v_source_ordinance_id;
  INSERT INTO ordinance_mpas (ordinance_id, mpa_id) VALUES (v_source_ordinance_id, v_source_mpa_id);
  INSERT INTO effectiveness_assessments (mpa_id, assessment_date, submitted_by, evaluator_name)
  VALUES (v_source_mpa_id, DATE '2026-01-01', v_user_id, 'History Validation User') RETURNING assessment_id INTO v_assessment_id;
  INSERT INTO field_incidents (mpa_id, reported_by, violation_type, priority, status)
  VALUES (v_source_mpa_id, v_user_id, 'Validation incident', 'LOW', 'Open') RETURNING incident_id INTO v_incident_id;
  INSERT INTO audit_logs (actor_user_id, mpa_id, ordinance_id, action, status)
  VALUES (v_user_id, v_source_mpa_id, v_source_ordinance_id, 'Validation', 'Success');
  SELECT count(*) INTO v_before_ordinance FROM ordinance_mpas AS om WHERE om.mpa_id = v_source_mpa_id;
  SELECT count(*) INTO v_before_incident FROM field_incidents AS fi WHERE fi.mpa_id = v_source_mpa_id;
  SELECT count(*) INTO v_before_assessment FROM effectiveness_assessments AS ea WHERE ea.mpa_id = v_source_mpa_id;
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'mpas'
      AND column_name = 'archived_at'
  ) THEN
    EXECUTE
      'UPDATE mpas
       SET status = $1, deleted_at = now(), archived_at = now()
       WHERE mpa_id = $2'
    USING 'archived'::mpa_status, v_source_mpa_id;
  ELSE
    UPDATE mpas
    SET status = 'archived', deleted_at = now()
    WHERE mpas.mpa_id = v_source_mpa_id;
  END IF;
  IF (SELECT count(*) FROM ordinance_mpas AS om WHERE om.mpa_id = v_source_mpa_id) <> v_before_ordinance THEN RAISE EXCEPTION 'Ordinance link was deleted'; END IF;
  IF (SELECT count(*) FROM field_incidents AS fi WHERE fi.mpa_id = v_source_mpa_id) <> v_before_incident THEN RAISE EXCEPTION 'Incident history was deleted'; END IF;
  IF (SELECT count(*) FROM effectiveness_assessments AS ea WHERE ea.mpa_id = v_source_mpa_id) <> v_before_assessment THEN RAISE EXCEPTION 'Effectiveness history was deleted'; END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs AS al WHERE al.mpa_id = v_source_mpa_id AND al.ordinance_id = v_source_ordinance_id) THEN RAISE EXCEPTION 'Audit reference was deleted'; END IF;
  RAISE NOTICE 'PASS: MPA soft deletion preserves ordinance links, incidents, assessments, and audit history';
END $$;

DO $$
DECLARE
  v_ordinance_id uuid;
  v_failed boolean;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'ordinance_rules'
      AND column_name = 'rule_label'
      AND data_type = 'text'
      AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'ordinance_rules.rule_label is missing or misconfigured';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'ordinance_rules'
      AND column_name = 'penalty_amount'
      AND data_type = 'numeric'
      AND numeric_precision = 14
      AND numeric_scale = 2
      AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'ordinance_rules.penalty_amount is missing or misconfigured';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'ordinance_rules'
      AND column_name = 'penalty_currency'
      AND data_type = 'character'
      AND character_maximum_length = 3
      AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'ordinance_rules.penalty_currency is missing or misconfigured';
  END IF;

  IF (
    SELECT count(*)
    FROM pg_constraint
    WHERE conrelid = 'ordinance_rules'::regclass
      AND contype = 'c'
      AND convalidated
      AND conname IN (
        'ck_ordinance_rules_penalty_amount_valid',
        'ck_ordinance_rules_penalty_currency_valid'
      )
  ) <> 2 THEN
    RAISE EXCEPTION 'Ordinance rule penalty constraints are missing or unvalidated';
  END IF;

  INSERT INTO ordinances (ordinance_number, title, issuing_body)
  VALUES (
    'VAL-RULE-' || substr(gen_random_uuid()::text, 1, 8),
    'Rule Structure Validation',
    'Validation Authority'
  )
  RETURNING ordinance_id INTO v_ordinance_id;

  INSERT INTO ordinance_rules (ordinance_id, rule_type, description)
  VALUES (v_ordinance_id, 'conditional', 'Legacy rule with NULL structured fields');

  INSERT INTO ordinance_rules (ordinance_id, rule_type, rule_label, description)
  VALUES
    (v_ordinance_id, 'permitted', 'Fishing for subsistence', 'Permitted rule'),
    (v_ordinance_id, 'prohibited', 'Blast fishing', 'Prohibited rule'),
    (v_ordinance_id, 'conditional', 'Seasonal access restriction', 'Conditional rule'),
    (v_ordinance_id, 'penalty', 'First offense', 'Penalty rule');

  INSERT INTO ordinance_rules (
    ordinance_id, rule_type, rule_label, description, penalty_amount, penalty_currency
  )
  VALUES (v_ordinance_id, 'penalty', 'First offense', 'Penalty explanation', 0, 'PHP');

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_rules (ordinance_id, rule_type, description, penalty_amount)
    VALUES (v_ordinance_id, 'penalty', 'Negative penalty', -0.01);
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Negative penalty amount was accepted'; END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_rules (ordinance_id, rule_type, description, penalty_amount)
    VALUES (v_ordinance_id, 'permitted', 'Invalid permitted penalty', 1);
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Penalty amount on a non-penalty rule was accepted'; END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_rules (ordinance_id, rule_type, description, penalty_currency)
    VALUES (v_ordinance_id, 'penalty', 'Currency without amount', 'PHP');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Penalty currency without an amount was accepted'; END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_rules (
      ordinance_id, rule_type, description, penalty_amount, penalty_currency
    )
    VALUES (v_ordinance_id, 'conditional', 'Currency on non-penalty', 1, 'PHP');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Penalty currency on a non-penalty rule was accepted'; END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_rules (
      ordinance_id, rule_type, description, penalty_amount, penalty_currency
    )
    VALUES (v_ordinance_id, 'penalty', 'Invalid currency', 1, 'php');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Non-uppercase currency code was accepted'; END IF;

  RAISE NOTICE 'PASS: nullable Ordinance rule fields, numeric precision, penalty constraints, and currency format';
END $$;

ROLLBACK;

-- Manual follow-up query, if desired after installation:
-- SELECT PostGIS_Version();
-- SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name;
