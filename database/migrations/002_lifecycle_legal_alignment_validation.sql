-- Validation for 002_lifecycle_legal_alignment.sql.
-- Requires migration 001 and 002. Fixture rows are rolled back.

BEGIN;

DO $$
DECLARE
  v_user_id uuid;
  v_mpa_id uuid;
  v_other_mpa_id uuid;
  v_ordinance_id uuid;
  v_repealed_ordinance_id uuid;
  v_component_id uuid;
  v_other_component_id uuid;
  v_version_id uuid;
  v_relationship_id uuid;
  v_rule_id uuid;
  v_failed boolean := false;
  v_count integer;
BEGIN
  IF to_regclass('mpa_component_boundary_versions') IS NULL THEN
    RAISE EXCEPTION 'Migration 001 is required before this validation';
  END IF;

  INSERT INTO users (role_id, email, display_name, password_hash)
  SELECT r.role_id, 'phase10b2-validation@example.invalid', 'Phase 10B-2 Validation', 'test-hash'
  FROM roles AS r
  WHERE r.role_code = 'admin'
  RETURNING user_id INTO v_user_id;

  INSERT INTO mpas (name, mpa_type, status)
  VALUES ('Phase 10B-2 Validation MPA', 'core', 'active')
  RETURNING mpa_id INTO v_mpa_id;
  INSERT INTO mpas (name, mpa_type, status)
  VALUES ('Phase 10B-2 Other MPA', 'core', 'active')
  RETURNING mpa_id INTO v_other_mpa_id;

  UPDATE mpas
  SET status = 'archived', archived_at = now(), archived_by = v_user_id,
      archive_reason = 'Validation fixture'
  WHERE mpa_id = v_mpa_id;
  UPDATE mpas
  SET status = 'active', archived_at = NULL, archived_by = NULL,
      archive_reason = NULL
  WHERE mpa_id = v_mpa_id;
  IF NOT EXISTS (SELECT 1 FROM mpas WHERE mpa_id = v_mpa_id AND status = 'active'
      AND archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL) THEN
    RAISE EXCEPTION 'MPA reactivation did not preserve identity or clear current archive metadata';
  END IF;

  v_failed := false;
  BEGIN
    UPDATE mpas SET status = 'archived', archived_at = NULL WHERE mpa_id = v_mpa_id;
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Archived MPA without archived_at was accepted';
  END IF;
  v_failed := false;
  BEGIN
    UPDATE mpas SET archived_at = now() WHERE mpa_id = v_mpa_id;
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Active MPA with current archive metadata was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO mpas (name, mpa_type, status)
    VALUES ('Invalid archived MPA without timestamp', 'core', 'archived');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'New archived MPA without archived_at was accepted';
  END IF;

  INSERT INTO ordinances (ordinance_number, title, issuing_body, legal_status)
  VALUES ('10B2-VALIDATION-ACTIVE', 'Validation active ordinance', 'Validation Authority', 'active')
  RETURNING ordinance_id INTO v_ordinance_id;
  INSERT INTO ordinances (ordinance_number, title, issuing_body, legal_status)
  VALUES ('10B2-VALIDATION-REPEALED', 'Validation repealed ordinance', 'Validation Authority', 'repealed')
  RETURNING ordinance_id INTO v_repealed_ordinance_id;

  INSERT INTO ordinance_relationships (
    source_ordinance_id, target_ordinance_id, relationship_type,
    effective_date, note, created_by
  )
  VALUES (v_repealed_ordinance_id, v_ordinance_id, 'amends',
          DATE '2026-01-02', 'Validation relationship note', v_user_id)
  RETURNING relationship_id INTO v_relationship_id;

  UPDATE ordinances
  SET lifecycle_status = 'retired', retired_at = now(), retired_by = v_user_id,
      retirement_reason = 'Validation fixture'
  WHERE ordinance_id = v_ordinance_id;
  IF NOT EXISTS (SELECT 1 FROM ordinances WHERE ordinance_id = v_ordinance_id
      AND lifecycle_status = 'retired' AND legal_status = 'active') THEN
    RAISE EXCEPTION 'Administrative retirement changed legal active status';
  END IF;
  UPDATE ordinances
  SET lifecycle_status = 'active', retired_at = NULL, retired_by = NULL,
      retirement_reason = NULL
  WHERE ordinance_id = v_ordinance_id;
  IF NOT EXISTS (SELECT 1 FROM ordinances WHERE ordinance_id = v_ordinance_id
      AND lifecycle_status = 'active' AND legal_status = 'active'
      AND retired_at IS NULL AND retired_by IS NULL AND retirement_reason IS NULL) THEN
    RAISE EXCEPTION 'Ordinance reactivation did not preserve identity/legal state';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ordinance_relationships
      WHERE relationship_id = v_relationship_id
        AND source_ordinance_id = v_repealed_ordinance_id
        AND target_ordinance_id = v_ordinance_id) THEN
    RAISE EXCEPTION 'Ordinance lifecycle changes removed legal relationship history';
  END IF;

  UPDATE ordinances
  SET lifecycle_status = 'active', legal_status = 'repealed'
  WHERE ordinance_id = v_repealed_ordinance_id;
  UPDATE ordinances
  SET lifecycle_status = 'retired', retired_at = now(), retired_by = v_user_id,
      retirement_reason = 'Administrative retirement validation'
  WHERE ordinance_id = v_repealed_ordinance_id;
  IF NOT EXISTS (SELECT 1 FROM ordinances WHERE ordinance_id = v_repealed_ordinance_id
      AND lifecycle_status = 'retired' AND legal_status = 'repealed') THEN
    RAISE EXCEPTION 'Administrative retirement changed legal repeal state';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM ordinances WHERE ordinance_id = v_repealed_ordinance_id
      AND legal_status = 'repealed' AND lifecycle_status = 'retired') THEN
    RAISE EXCEPTION 'Legally repealed ordinance was not representable as administratively retired';
  END IF;

  v_failed := false;
  BEGIN
    UPDATE ordinances SET lifecycle_status = 'retired', retired_at = NULL
    WHERE ordinance_id = v_ordinance_id;
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Retired ordinance without retired_at was accepted';
  END IF;
  v_failed := false;
  BEGIN
    UPDATE ordinances SET retired_at = now() WHERE ordinance_id = v_ordinance_id;
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Active ordinance with current retirement metadata was accepted';
  END IF;

  INSERT INTO ordinance_mpas (ordinance_id, mpa_id, is_primary)
  VALUES (v_ordinance_id, v_mpa_id, true),
         (v_repealed_ordinance_id, v_mpa_id, false);

  INSERT INTO mpa_spatial_components (
    mpa_id, name, component_type, source_ordinance_id
  )
  VALUES (v_mpa_id, 'Phase 10B-2 linked component', 'reserve', v_ordinance_id)
  RETURNING spatial_component_id INTO v_component_id;
  INSERT INTO mpa_spatial_components (mpa_id, name, component_type)
  VALUES (v_other_mpa_id, 'Phase 10B-2 unrelated component', 'reserve')
  RETURNING spatial_component_id INTO v_other_component_id;

  INSERT INTO mpa_component_boundary_versions (
    spatial_component_id, status, source_ordinance_id
  )
  VALUES (v_component_id, 'draft', v_ordinance_id)
  RETURNING boundary_version_id INTO v_version_id;

  UPDATE mpa_spatial_components
  SET status = 'retired', retired_at = now(), retired_by = v_user_id,
      retirement_reason = 'Validation fixture'
  WHERE spatial_component_id = v_component_id;
  UPDATE mpa_spatial_components
  SET status = 'active', retired_at = NULL, retired_by = NULL, retirement_reason = NULL
  WHERE spatial_component_id = v_component_id;
  IF NOT EXISTS (SELECT 1 FROM mpa_spatial_components
      WHERE spatial_component_id = v_component_id AND mpa_id = v_mpa_id
        AND status = 'active' AND retired_at IS NULL) THEN
    RAISE EXCEPTION 'Component reactivation changed identity or current lifecycle state';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM mpa_component_boundary_versions
      WHERE boundary_version_id = v_version_id
        AND spatial_component_id = v_component_id) THEN
    RAISE EXCEPTION 'Component retirement/reactivation removed boundary-version history';
  END IF;

  v_failed := false;
  BEGIN
    UPDATE mpa_spatial_components SET status = 'retired', retired_at = NULL
    WHERE spatial_component_id = v_component_id;
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Retired component without retired_at was accepted';
  END IF;
  v_failed := false;
  BEGIN
    UPDATE mpa_spatial_components SET retired_at = now()
    WHERE spatial_component_id = v_component_id;
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Active component with current retirement metadata was accepted';
  END IF;

  INSERT INTO ordinance_rules (
    ordinance_id, spatial_component_id, rule_type, description
  )
  VALUES (v_ordinance_id, v_component_id, 'permitted', 'Valid linked component rule')
  RETURNING rule_id INTO v_rule_id;

  IF NOT EXISTS (
    SELECT 1
    FROM ordinance_rules AS rule
    JOIN mpa_spatial_components AS component
      ON component.spatial_component_id = rule.spatial_component_id
    JOIN ordinance_mpas AS association
      ON association.ordinance_id = rule.ordinance_id
     AND association.mpa_id = component.mpa_id
    WHERE rule.rule_id = v_rule_id
  ) THEN
    RAISE EXCEPTION 'Rule scoped to an ordinance-linked component failed valid-scope check';
  END IF;

  INSERT INTO ordinance_rules (
    ordinance_id, spatial_component_id, rule_type, description
  )
  VALUES (v_ordinance_id, v_other_component_id, 'conditional', 'Intentionally invalid cross-MPA scope');

  SELECT count(*) INTO v_count
  FROM ordinance_rules AS rule
  JOIN mpa_spatial_components AS component
    ON component.spatial_component_id = rule.spatial_component_id
  WHERE rule.ordinance_id = v_ordinance_id
    AND NOT EXISTS (
      SELECT 1 FROM ordinance_mpas AS association
      WHERE association.ordinance_id = rule.ordinance_id
        AND association.mpa_id = component.mpa_id
    );
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Cross-MPA rule scope was not detected by validation predicate';
  END IF;

  INSERT INTO mpa_spatial_components (
    mpa_id, name, component_type, source_ordinance_id
  )
  VALUES (v_other_mpa_id, 'Invalid establishing source fixture', 'reserve', v_ordinance_id);

  IF NOT EXISTS (
    SELECT 1
    FROM mpa_spatial_components AS component
    WHERE component.mpa_id = v_other_mpa_id
      AND component.source_ordinance_id = v_ordinance_id
      AND NOT EXISTS (
        SELECT 1 FROM ordinance_mpas AS association
        WHERE association.ordinance_id = component.source_ordinance_id
          AND association.mpa_id = component.mpa_id
      )
  ) THEN
    RAISE EXCEPTION 'Cross-MPA establishing ordinance was not detected';
  END IF;

  INSERT INTO mpa_component_boundary_versions (
    spatial_component_id, status, source_ordinance_id
  )
  VALUES (v_other_component_id, 'draft', v_ordinance_id);
  IF NOT EXISTS (
    SELECT 1
    FROM mpa_component_boundary_versions AS version
    JOIN mpa_spatial_components AS component
      ON component.spatial_component_id = version.spatial_component_id
    WHERE component.spatial_component_id = v_other_component_id
      AND version.source_ordinance_id = v_ordinance_id
      AND NOT EXISTS (
        SELECT 1 FROM ordinance_mpas AS association
        WHERE association.ordinance_id = version.source_ordinance_id
          AND association.mpa_id = component.mpa_id
      )
  ) THEN
    RAISE EXCEPTION 'Cross-MPA revision source was not detected';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM ordinance_relationships
      WHERE relationship_id = v_relationship_id
        AND effective_date = DATE '2026-01-02'
        AND note = 'Validation relationship note') THEN
    RAISE EXCEPTION 'Relationship effective date/note did not persist';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_relationships (
      source_ordinance_id, target_ordinance_id, relationship_type
    )
    VALUES (v_ordinance_id, v_ordinance_id, 'references');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Self-link ordinance relationship was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_relationships (
      source_ordinance_id, target_ordinance_id, relationship_type
    )
    VALUES (v_repealed_ordinance_id, v_ordinance_id, 'amends');
  EXCEPTION WHEN unique_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Duplicate source/target/type relationship was accepted';
  END IF;

  v_failed := false;
  BEGIN
    DELETE FROM mpa_spatial_components WHERE spatial_component_id = v_component_id;
  EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Referenced component hard-delete was accepted';
  END IF;

  v_failed := false;
  BEGIN
    DELETE FROM ordinances WHERE ordinance_id = v_ordinance_id;
  EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Ordinance hard-delete with legal/spatial history was accepted';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_enum AS enum
    JOIN pg_type AS type ON type.oid = enum.enumtypid
    WHERE type.typname = 'ordinance_rule_type'
      AND enum.enumlabel = 'permitted'
  ) THEN
    RAISE EXCEPTION 'Missing permitted ordinance-rule type';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_indexes
      WHERE schemaname = current_schema()
        AND indexname = 'idx_ordinance_relationships_source')
     OR NOT EXISTS (SELECT 1 FROM pg_indexes
      WHERE schemaname = current_schema()
        AND indexname = 'idx_ordinance_relationships_target')
     OR NOT EXISTS (SELECT 1 FROM pg_indexes
      WHERE schemaname = current_schema()
        AND indexname = 'idx_ordinances_lifecycle_legal_status')
     OR NOT EXISTS (SELECT 1 FROM pg_indexes
      WHERE schemaname = current_schema()
        AND indexname = 'idx_mpa_components_status') THEN
    RAISE EXCEPTION 'Missing lifecycle or source/target ordinance relationship indexes';
  END IF;

  RAISE NOTICE 'PASS: lifecycle, legal distinction, relationships, permitted rules, same-MPA validation predicates, deletion protection, and indexes';
END $$;

ROLLBACK;
