-- Validation for 015_ordinance_legal_lifecycle_actions.sql.
-- Requires migrations 001-015. All fixture rows are rolled back.

BEGIN;

DO $$
DECLARE
  v_admin_id uuid;
  v_staff_id uuid;
  v_target_id uuid;
  v_result_id uuid;
  v_mpa_id uuid;
  v_action text;
  v_request_id uuid;
  v_count_before bigint;
BEGIN
  IF to_regclass('approval_requests') IS NULL THEN
    RAISE EXCEPTION 'Migrations 001-015 must be applied before validation';
  END IF;

  -- Labels exist and every earlier label is preserved.
  FOREACH v_action IN ARRAY ARRAY['create', 'update', 'delete', 'archive', 'retire', 'reactivate', 'amend', 'replace', 'repeal'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_enum AS enum
      JOIN pg_type AS type ON type.oid = enum.enumtypid
      WHERE type.typname = 'approval_action' AND enum.enumlabel = v_action
    ) THEN
      RAISE EXCEPTION 'Missing approval action %', v_action;
    END IF;
  END LOOP;

  FOREACH v_action IN ARRAY ARRAY[
    'ck_approval_requests_legal_lifecycle_target', 'ck_approval_requests_legal_lifecycle_result',
    'ck_approval_requests_target_by_type_action', 'ck_approval_requests_result_by_type_action'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = v_action AND conrelid = 'approval_requests'::regclass
    ) THEN
      RAISE EXCEPTION 'Missing constraint %', v_action;
    END IF;
  END LOOP;

  -- Both new constraints are validated (no historical row could violate them).
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'approval_requests'::regclass
      AND conname IN ('ck_approval_requests_legal_lifecycle_target', 'ck_approval_requests_legal_lifecycle_result')
      AND NOT convalidated
  ) THEN
    RAISE EXCEPTION 'Legal lifecycle constraints must be validated';
  END IF;

  INSERT INTO users (role_id, email, display_name, password_hash)
  SELECT r.role_id, 'b8b-validation-admin@example.invalid', 'B8b Admin', 'test-hash'
  FROM roles AS r WHERE r.role_code = 'admin'
  RETURNING user_id INTO v_admin_id;
  INSERT INTO users (role_id, email, display_name, password_hash)
  SELECT r.role_id, 'b8b-validation-staff@example.invalid', 'B8b Staff', 'test-hash'
  FROM roles AS r WHERE r.role_code = 'staff'
  RETURNING user_id INTO v_staff_id;
  INSERT INTO ordinances (ordinance_number, title, issuing_body)
  VALUES ('B8B-1', 'B8b Target', 'City Council') RETURNING ordinance_id INTO v_target_id;
  INSERT INTO ordinances (ordinance_number, title, issuing_body)
  VALUES ('B8B-2', 'B8b New Instrument', 'City Council') RETURNING ordinance_id INTO v_result_id;
  INSERT INTO mpas (name, mpa_type, status)
  VALUES ('B8b Validation MPA', 'marine sanctuary', 'active') RETURNING mpa_id INTO v_mpa_id;

  FOREACH v_action IN ARRAY ARRAY['amend', 'replace', 'repeal'] LOOP
    -- A pending request with a target ordinance is accepted.
    INSERT INTO approval_requests (request_type, action, requester_id, target_ordinance_id, status, proposed_payload)
    VALUES ('ordinance', v_action::approval_action, v_staff_id, v_target_id, 'pending', '{"proposal":true}')
    RETURNING approval_request_id INTO v_request_id;

    -- Without the target ordinance it is refused (also by the generic ordinance rule).
    BEGIN
      INSERT INTO approval_requests (request_type, action, requester_id, status, proposed_payload)
      VALUES ('ordinance', v_action::approval_action, v_staff_id, 'pending', '{"proposal":true}');
      RAISE EXCEPTION '% without a target ordinance was accepted', v_action;
    EXCEPTION WHEN check_violation THEN NULL;
    END;

    -- Only ordinance requests may use the legal actions.
    BEGIN
      INSERT INTO approval_requests (request_type, action, requester_id, target_mpa_id, status, proposed_payload)
      VALUES ('mpa', v_action::approval_action, v_staff_id, v_mpa_id, 'pending', '{"proposal":true}');
      RAISE EXCEPTION 'mpa % was accepted', v_action;
    EXCEPTION WHEN check_violation THEN NULL;
    END;

    -- Approval without the resulting ordinance is refused; with it, accepted.
    BEGIN
      UPDATE approval_requests
      SET status = 'approved', reviewer_id = v_admin_id, reviewed_at = now()
      WHERE approval_request_id = v_request_id;
      RAISE EXCEPTION 'approved % without result_ordinance_id was accepted', v_action;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    UPDATE approval_requests
    SET status = 'approved', reviewer_id = v_admin_id, reviewed_at = now(), result_ordinance_id = v_result_id
    WHERE approval_request_id = v_request_id;
    IF NOT EXISTS (
      SELECT 1 FROM approval_requests
      WHERE approval_request_id = v_request_id AND status = 'approved'
        AND target_ordinance_id = v_target_id AND result_ordinance_id = v_result_id
    ) THEN
      RAISE EXCEPTION 'Approved % result reference did not persist', v_action;
    END IF;

    -- A rejected request keeps no result.
    INSERT INTO approval_requests (request_type, action, requester_id, target_ordinance_id, status, proposed_payload,
                                   reviewer_id, reviewed_at, rejection_reason)
    VALUES ('ordinance', v_action::approval_action, v_staff_id, v_target_id, 'rejected', '{"proposal":true}',
            v_admin_id, now(), 'Not enacted.');
  END LOOP;

  -- Earlier operations are unaffected: ordinance create/update/retire still follow their own rules.
  INSERT INTO approval_requests (request_type, action, requester_id, status, proposed_payload)
  VALUES ('ordinance', 'create', v_staff_id, 'pending', '{"metadata":{}}');
  INSERT INTO approval_requests (request_type, action, requester_id, target_ordinance_id, status, proposed_payload)
  VALUES ('ordinance', 'update', v_staff_id, v_target_id, 'pending', '{"correction":true}');
  INSERT INTO approval_requests (request_type, action, requester_id, target_ordinance_id, status, proposed_payload)
  VALUES ('ordinance', 'retire', v_staff_id, v_target_id, 'pending', '{"retire":true}');

  -- Legal status is never touched by a request.
  IF EXISTS (SELECT 1 FROM ordinances WHERE ordinance_id = v_target_id AND legal_status <> 'active') THEN
    RAISE EXCEPTION 'ordinances.legal_status changed by an approval request';
  END IF;
END $$;

ROLLBACK;
