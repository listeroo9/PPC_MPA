-- Validation for 020_meat_assessment_lifecycle.sql. Structure, then behaviour on throw-away fixtures. Everything runs in one
-- transaction that ends in ROLLBACK, so nothing persists. Run it on a test database or a scratch restore.
-- It makes no assumption about existing rows (inactive assessments may legitimately exist once the feature is in operation);
-- it only checks that every existing row satisfies the lifecycle CHECK, which PostgreSQL already guarantees for a validated CHECK.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'assessment_lifecycle_status') THEN
    RAISE EXCEPTION 'type assessment_lifecycle_status is missing';
  END IF;
  IF (
    SELECT count(*) FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'effectiveness_assessments'
      AND column_name IN ('lifecycle_status', 'lifecycle_changed_at', 'lifecycle_changed_by', 'lifecycle_reason')
  ) <> 4 THEN RAISE EXCEPTION 'effectiveness_assessments lifecycle columns are missing'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'effectiveness_assessments'
      AND column_name = 'lifecycle_status' AND is_nullable = 'NO' AND column_default LIKE '''active''%'
  ) THEN RAISE EXCEPTION 'lifecycle_status must be NOT NULL DEFAULT active'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'effectiveness_lifecycle_action_chk'
      AND conrelid = 'effectiveness_assessments'::regclass AND convalidated
  ) THEN RAISE EXCEPTION 'effectiveness_lifecycle_action_chk is missing or not validated'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_effectiveness_lifecycle_guard' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'trg_effectiveness_lifecycle_guard is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_meat_responses_inactive_guard' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'trg_meat_responses_inactive_guard is missing';
  END IF;
  IF to_regclass(current_schema() || '.idx_effectiveness_recognized') IS NULL THEN
    RAISE EXCEPTION 'idx_effectiveness_recognized is missing';
  END IF;
END $$;

DO $$
DECLARE
  staff_role uuid; admin_role uuid; staff_id uuid; admin_id uuid; mpa uuid; a uuid; b uuid; item uuid; other_item uuid;
  r uuid; rejected boolean; row_status assessment_status; row_lifecycle assessment_lifecycle_status;
BEGIN
  SELECT role_id INTO staff_role FROM roles WHERE role_code = 'staff';
  SELECT role_id INTO admin_role FROM roles WHERE role_code = 'admin';
  INSERT INTO users (role_id, email, display_name, status)
    VALUES (staff_role, 'v020-s-' || gen_random_uuid() || '@example.invalid', 'V020 Staff', 'active') RETURNING user_id INTO staff_id;
  INSERT INTO users (role_id, email, display_name, status)
    VALUES (admin_role, 'v020-a-' || gen_random_uuid() || '@example.invalid', 'V020 Admin', 'active') RETURNING user_id INTO admin_id;
  INSERT INTO mpas (name, mpa_type, created_by) VALUES ('V020 MPA', 'marine sanctuary', staff_id) RETURNING mpa_id INTO mpa;
  SELECT meat_item_id INTO item FROM meat_items ORDER BY sequence_number LIMIT 1;
  SELECT meat_item_id INTO other_item FROM meat_items ORDER BY sequence_number OFFSET 1 LIMIT 1;

  INSERT INTO effectiveness_assessments (mpa_id, assessment_date, submitted_by, evaluator_name, status, reviewed_by, reviewed_at)
    VALUES (mpa, DATE '2024-06-01', staff_id, 'V020', 'reviewed', admin_id, now()) RETURNING assessment_id INTO a;
  INSERT INTO effectiveness_assessments (mpa_id, assessment_date, submitted_by, evaluator_name)
    VALUES (mpa, DATE '2024-07-01', staff_id, 'V020 draft') RETURNING assessment_id INTO b;
  INSERT INTO meat_assessment_responses (assessment_id, meat_item_id, actual_points) VALUES (a, item, 1) RETURNING response_id INTO r;

  -- New assessments start active with no attribution.
  IF (SELECT lifecycle_status FROM effectiveness_assessments WHERE assessment_id = a) <> 'active'
     OR (SELECT lifecycle_changed_at FROM effectiveness_assessments WHERE assessment_id = a) IS NOT NULL THEN
    RAISE EXCEPTION 'a new assessment must start active without attribution';
  END IF;

  -- Deactivation requires attribution and a non-blank reason.
  rejected := false;
  BEGIN UPDATE effectiveness_assessments SET lifecycle_status = 'inactive' WHERE assessment_id = a;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'deactivation without attribution must be rejected'; END IF;
  rejected := false;
  BEGIN
    UPDATE effectiveness_assessments
      SET lifecycle_status = 'inactive', lifecycle_changed_at = now(), lifecycle_changed_by = admin_id, lifecycle_reason = '   '
      WHERE assessment_id = a;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a blank lifecycle reason must be rejected'; END IF;

  -- A transition cannot be combined with any content change.
  rejected := false;
  BEGIN
    UPDATE effectiveness_assessments
      SET lifecycle_status = 'inactive', lifecycle_changed_at = now(), lifecycle_changed_by = admin_id, lifecycle_reason = 'Test',
          status = 'submitted'
      WHERE assessment_id = a;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'deactivation must not change the workflow status'; END IF;
  rejected := false;
  BEGIN
    UPDATE effectiveness_assessments
      SET lifecycle_status = 'inactive', lifecycle_changed_at = now(), lifecycle_changed_by = admin_id, lifecycle_reason = 'Test',
          notes = 'changed'
      WHERE assessment_id = a;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'deactivation must not change assessment content'; END IF;

  -- A valid deactivation keeps the workflow status and the responses.
  UPDATE effectiveness_assessments
    SET lifecycle_status = 'inactive', lifecycle_changed_at = clock_timestamp(), lifecycle_changed_by = admin_id,
        lifecycle_reason = 'Created for testing'
    WHERE assessment_id = a;
  SELECT status, lifecycle_status INTO row_status, row_lifecycle FROM effectiveness_assessments WHERE assessment_id = a;
  IF row_status <> 'reviewed' OR row_lifecycle <> 'inactive' THEN RAISE EXCEPTION 'deactivation must keep the workflow status'; END IF;
  IF NOT EXISTS (SELECT 1 FROM meat_assessment_responses WHERE response_id = r) THEN
    RAISE EXCEPTION 'deactivation must keep responses';
  END IF;

  -- An inactive assessment is frozen.
  rejected := false;
  BEGIN UPDATE effectiveness_assessments SET status = 'returned' WHERE assessment_id = a;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'an inactive assessment must not change status'; END IF;
  rejected := false;
  BEGIN UPDATE effectiveness_assessments SET evaluator_name = 'changed' WHERE assessment_id = a;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'an inactive assessment must not change content'; END IF;
  rejected := false;
  BEGIN UPDATE effectiveness_assessments SET lifecycle_reason = 'rewritten' WHERE assessment_id = a;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'an inactive assessment must not change its attribution'; END IF;

  -- Responses of an inactive assessment cannot be inserted, updated, deleted, or moved in or out.
  rejected := false;
  BEGIN INSERT INTO meat_assessment_responses (assessment_id, meat_item_id, actual_points) VALUES (a, other_item, 0);
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'inserting a response of an inactive assessment must be rejected'; END IF;
  rejected := false;
  BEGIN UPDATE meat_assessment_responses SET actual_points = 0 WHERE response_id = r;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'updating a response of an inactive assessment must be rejected'; END IF;
  rejected := false;
  BEGIN DELETE FROM meat_assessment_responses WHERE response_id = r;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'deleting a response of an inactive assessment must be rejected'; END IF;
  rejected := false;
  BEGIN UPDATE meat_assessment_responses SET assessment_id = b WHERE response_id = r;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'moving a response out of an inactive assessment must be rejected'; END IF;
  INSERT INTO meat_assessment_responses (assessment_id, meat_item_id, actual_points) VALUES (b, item, 0);
  rejected := false;
  BEGIN UPDATE meat_assessment_responses SET assessment_id = a WHERE assessment_id = b AND meat_item_id = item;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'moving a response into an inactive assessment must be rejected'; END IF;

  -- Reactivation is lifecycle-only and needs a new attribution.
  rejected := false;
  BEGIN
    UPDATE effectiveness_assessments
      SET lifecycle_status = 'active', lifecycle_changed_at = clock_timestamp(), lifecycle_reason = 'Restored',
          assessment_date = DATE '2025-01-01'
      WHERE assessment_id = a;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'reactivation must not change the assessment date'; END IF;
  rejected := false;
  BEGIN
    UPDATE effectiveness_assessments
      SET lifecycle_status = 'active', lifecycle_changed_at = clock_timestamp(), lifecycle_reason = 'Restored',
          reviewed_at = now() - interval '1 day'
      WHERE assessment_id = a;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'reactivation must not change review details'; END IF;
  rejected := false;
  BEGIN UPDATE effectiveness_assessments SET lifecycle_status = 'active' WHERE assessment_id = a;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'reactivation without a new action time must be rejected'; END IF;
  UPDATE effectiveness_assessments
    SET lifecycle_status = 'active', lifecycle_changed_at = clock_timestamp(), lifecycle_reason = 'Deactivated in error'
    WHERE assessment_id = a;
  SELECT status, lifecycle_status INTO row_status, row_lifecycle FROM effectiveness_assessments WHERE assessment_id = a;
  IF row_status <> 'reviewed' OR row_lifecycle <> 'active' THEN RAISE EXCEPTION 'reactivation must keep the workflow status'; END IF;

  -- Active again: content may change through the workflow, attribution may not change outside a transition.
  UPDATE meat_assessment_responses SET actual_points = 0 WHERE response_id = r;
  rejected := false;
  BEGIN UPDATE effectiveness_assessments SET lifecycle_reason = 'rewritten' WHERE assessment_id = a;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'attribution must change only with a transition'; END IF;

  RAISE NOTICE 'Migration 020 behavioural checks passed';
END $$;

ROLLBACK;
