-- Validation for 004_approval_workflow_alignment.sql.
-- Requires migrations 001-004. All fixture rows are rolled back.

BEGIN;

DO $$
DECLARE
  v_user_id uuid;
  v_other_user_id uuid;
  v_mpa_id uuid;
  v_other_mpa_id uuid;
  v_ordinance_id uuid;
  v_component_id uuid;
  v_other_component_id uuid;
  v_version_id uuid;
  v_other_version_id uuid;
  v_pending_request_id uuid;
  v_pending_delete_request_id uuid;
  v_rejected_request_id uuid;
  v_ordinance_request_id uuid;
  v_component_request_id uuid;
  v_boundary_request_id uuid;
  v_notification_id uuid;
  v_failed boolean := false;
  v_type text;
BEGIN
  IF to_regclass('approval_requests') IS NULL
     OR to_regclass('mpa_component_boundary_versions') IS NULL THEN
    RAISE EXCEPTION 'Migrations 001-004 must be applied before validation';
  END IF;

  INSERT INTO users (role_id, email, display_name, password_hash)
  SELECT r.role_id, 'phase10b4-validation-admin@example.invalid', 'Phase 10B-4 Admin', 'test-hash'
  FROM roles AS r WHERE r.role_code = 'admin'
  RETURNING user_id INTO v_user_id;

  INSERT INTO users (role_id, email, display_name, password_hash)
  SELECT r.role_id, 'phase10b4-validation-staff@example.invalid', 'Phase 10B-4 Staff', 'test-hash'
  FROM roles AS r WHERE r.role_code = 'staff'
  RETURNING user_id INTO v_other_user_id;

  INSERT INTO mpas (name, mpa_type, status)
  VALUES ('Phase 10B-4 Validation MPA', 'core', 'active')
  RETURNING mpa_id INTO v_mpa_id;
  INSERT INTO mpas (name, mpa_type, status)
  VALUES ('Phase 10B-4 Other MPA', 'core', 'active')
  RETURNING mpa_id INTO v_other_mpa_id;

  INSERT INTO ordinances (ordinance_number, title, issuing_body)
  VALUES ('10B4-VALIDATION', 'Approval Validation Ordinance', 'Validation Authority')
  RETURNING ordinance_id INTO v_ordinance_id;

  INSERT INTO mpa_spatial_components (mpa_id, name, component_type)
  VALUES (v_mpa_id, 'Approval component', 'reserve')
  RETURNING spatial_component_id INTO v_component_id;
  INSERT INTO mpa_spatial_components (mpa_id, name, component_type)
  VALUES (v_other_mpa_id, 'Approval other component', 'reserve')
  RETURNING spatial_component_id INTO v_other_component_id;

  INSERT INTO mpa_component_boundary_versions (spatial_component_id, status)
  VALUES (v_component_id, 'draft')
  RETURNING boundary_version_id INTO v_version_id;
  INSERT INTO mpa_component_boundary_versions (spatial_component_id, status)
  VALUES (v_other_component_id, 'draft')
  RETURNING boundary_version_id INTO v_other_version_id;

  FOREACH v_type IN ARRAY ARRAY['mpa', 'mpa_boundary', 'mpa_component', 'ordinance'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_enum AS enum
      JOIN pg_type AS type ON type.oid = enum.enumtypid
      WHERE type.typname = 'approval_request_type' AND enum.enumlabel = v_type
    ) THEN
      RAISE EXCEPTION 'Missing approval request type %', v_type;
    END IF;
  END LOOP;

  FOREACH v_type IN ARRAY ARRAY['create', 'update', 'delete', 'archive', 'retire', 'reactivate'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_enum AS enum
      JOIN pg_type AS type ON type.oid = enum.enumtypid
      WHERE type.typname = 'approval_action' AND enum.enumlabel = v_type
    ) THEN
      RAISE EXCEPTION 'Missing approval action %', v_type;
    END IF;
  END LOOP;

  INSERT INTO approval_requests (
    request_type, action, requester_id, status, proposed_payload
  )
  VALUES ('mpa', 'create', v_other_user_id, 'pending', '{"name":"Proposed MPA"}')
  RETURNING approval_request_id INTO v_pending_request_id;
  IF EXISTS (
    SELECT 1 FROM approval_requests
    WHERE approval_request_id = v_pending_request_id AND target_mpa_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'MPA create request unexpectedly requires an existing target';
  END IF;

  UPDATE approval_requests
  SET status = 'approved', reviewer_id = v_user_id, reviewed_at = now(),
      result_mpa_id = v_mpa_id, approved_snapshot = '{"name":"Phase 10B-4 Validation MPA"}'
  WHERE approval_request_id = v_pending_request_id;

  INSERT INTO approval_requests (
    request_type, action, requester_id, target_mpa_id, status, proposed_payload
  )
  VALUES ('mpa', 'archive', v_other_user_id, v_mpa_id, 'pending', '{"archive":true}');

  INSERT INTO approval_requests (
    request_type, action, requester_id, target_ordinance_id,
    status, proposed_payload
  )
  VALUES ('ordinance', 'retire', v_other_user_id, v_ordinance_id,
          'pending', '{"retire":true}')
  RETURNING approval_request_id INTO v_ordinance_request_id;

  INSERT INTO approval_requests (
    request_type, action, requester_id, target_mpa_id, result_spatial_component_id,
    status, proposed_payload, reviewer_id, reviewed_at
  )
  VALUES ('mpa_component', 'create', v_other_user_id, v_mpa_id, v_component_id,
          'approved', '{"component":"new"}', v_user_id, now())
  RETURNING approval_request_id INTO v_component_request_id;
  IF NOT EXISTS (
    SELECT 1 FROM approval_requests
    WHERE approval_request_id = v_component_request_id
      AND result_spatial_component_id = v_component_id
      AND target_mpa_id = v_mpa_id
      AND status = 'approved'
  ) THEN
    RAISE EXCEPTION 'Approved component create result reference did not persist';
  END IF;

  INSERT INTO approval_requests (
    request_type, action, requester_id, status, proposed_payload,
    reviewer_id, reviewed_at, result_ordinance_id
  )
  VALUES ('ordinance', 'create', v_other_user_id, 'approved', '{"number":"new"}',
          v_user_id, now(), v_ordinance_id);

  INSERT INTO approval_requests (
    request_type, action, requester_id, target_spatial_component_id,
    target_boundary_version_id, status, proposed_payload
  )
  VALUES ('mpa_boundary', 'update', v_other_user_id, v_component_id,
          v_version_id, 'pending', '{"version":"proposed"}')
  RETURNING approval_request_id INTO v_boundary_request_id;

  UPDATE mpa_component_boundary_versions
  SET geometry = ST_GeomFromText(
    'MULTIPOLYGON(((118.70 9.70,118.71 9.70,118.71 9.71,118.70 9.71,118.70 9.70)))',
    4326
  )
  WHERE boundary_version_id = v_version_id;

  UPDATE approval_requests
  SET status = 'approved', reviewer_id = v_user_id, reviewed_at = now(),
      result_boundary_version_id = v_version_id,
      approved_snapshot = '{"geometry":"normalized approved state"}'
  WHERE approval_request_id = v_boundary_request_id;

  UPDATE mpa_component_boundary_versions
  SET status = 'current'
  WHERE boundary_version_id = v_version_id;

  v_failed := false;
  BEGIN
    INSERT INTO mpa_component_boundary_versions (
      spatial_component_id, geometry, status
    )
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
    RAISE EXCEPTION 'Phase 10B-1 current-version uniqueness was weakened';
  END IF;

  INSERT INTO approval_requests (
    request_type, action, requester_id, target_ordinance_id,
    status, proposed_payload
  )
  VALUES ('ordinance', 'update', v_other_user_id, v_ordinance_id,
          'pending', '{"update":true}');

  v_failed := false;
  BEGIN
    INSERT INTO approval_requests (
      request_type, action, requester_id, status, proposed_payload
    )
    VALUES ('mpa', 'update', v_other_user_id, 'pending', '{"invalid":true}');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'MPA update without a typed target was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO approval_requests (
      request_type, action, requester_id, status, proposed_payload
    )
    VALUES ('ordinance', 'retire', v_other_user_id, 'pending', '{"invalid":true}');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Ordinance retirement without a typed target was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO approval_requests (
      request_type, action, requester_id,
      target_spatial_component_id, status, proposed_payload
    )
    VALUES ('mpa_boundary', 'update', v_other_user_id,
            v_component_id, 'pending', '{"invalid":"missing version"}');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Boundary request without exact proposed version was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO approval_requests (
      request_type, action, requester_id,
      target_spatial_component_id, target_boundary_version_id,
      status, proposed_payload
    )
    VALUES ('mpa_boundary', 'update', v_other_user_id,
            v_component_id, v_other_version_id, 'pending', '{"invalid":true}');
  EXCEPTION WHEN foreign_key_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Boundary version/component target mismatch was accepted';
  END IF;

  v_failed := false;
  BEGIN
    UPDATE approval_requests
    SET status = 'approved', reviewer_id = v_user_id
    WHERE approval_request_id = v_ordinance_request_id;
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Final decision without reviewed_at was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO approval_requests (
      request_type, action, requester_id, target_ordinance_id,
      status, proposed_payload, reviewer_id
    )
    VALUES ('ordinance', 'update', v_other_user_id, v_ordinance_id,
            'pending', '{"invalid":"reviewer"}', v_user_id);
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Pending request with reviewer was accepted';
  END IF;

  v_failed := false;
  BEGIN
    UPDATE approval_requests
    SET status = 'approved', reviewed_at = now()
    WHERE approval_request_id = v_ordinance_request_id;
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Final decision without reviewer was accepted';
  END IF;

  v_failed := false;
  BEGIN
    UPDATE approval_requests
    SET status = 'approved', reviewer_id = v_other_user_id, reviewed_at = now()
    WHERE approval_request_id = v_ordinance_request_id;
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Self-approved request was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO approval_requests (
      request_type, action, requester_id, target_ordinance_id,
      status, proposed_payload, reviewer_id, reviewed_at
    )
    VALUES ('ordinance', 'update', v_other_user_id, v_ordinance_id,
            'rejected', '{"update":true}', v_user_id, now());
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Rejected request without a human-readable reason was accepted';
  END IF;

  INSERT INTO approval_requests (
    request_type, action, requester_id, target_ordinance_id,
    status, proposed_payload, reviewer_id, reviewed_at,
    rejection_reason
  )
  VALUES ('ordinance', 'update', v_other_user_id, v_ordinance_id,
          'rejected', '{"update":true}', v_user_id, now(), 'Needs correction')
  RETURNING approval_request_id INTO v_rejected_request_id;

  INSERT INTO approval_requests (
    request_type, action, requester_id, target_spatial_component_id,
    target_boundary_version_id, status, proposed_payload
  )
  VALUES ('mpa_boundary', 'update', v_user_id, v_other_component_id,
          v_other_version_id, 'pending', '{"second proposal":true}');

  v_failed := false;
  BEGIN
    INSERT INTO approval_requests (
      request_type, action, requester_id, target_spatial_component_id,
      target_boundary_version_id, status, proposed_payload
    )
    VALUES ('mpa_boundary', 'update', v_other_user_id, v_other_component_id,
            v_other_version_id, 'pending', '{"duplicate proposal":true}');
  EXCEPTION WHEN unique_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Duplicate pending request for exact boundary version was accepted';
  END IF;

  INSERT INTO notifications (
    recipient_user_id, request_id, mpa_id, notification_type,
    title, message, deduplication_key
  )
  VALUES (
    v_other_user_id, v_pending_request_id, v_mpa_id, 'approval_result',
    'Approved', 'MPA create approved', 'approval:' || v_pending_request_id || ':approved:staff'
  )
  RETURNING notification_id INTO v_notification_id;

  INSERT INTO approval_requests (
    request_type, action, requester_id, status, proposed_payload
  )
  VALUES ('mpa', 'create', v_other_user_id, 'pending', '{"name":"Pending delete notification test"}')
  RETURNING approval_request_id INTO v_pending_delete_request_id;

  UPDATE notifications
  SET request_id = v_pending_delete_request_id,
      deduplication_key = 'approval:' || v_pending_delete_request_id || ':submitted:staff'
  WHERE notification_id = v_notification_id;

  INSERT INTO notifications (
    recipient_user_id, notification_type, title, message, deduplication_key
  )
  VALUES (v_user_id, 'test', 'No key 1', 'Message 1', NULL),
         (v_user_id, 'test', 'No key 2', 'Message 2', NULL);

  v_failed := false;
  BEGIN
    INSERT INTO notifications (
      recipient_user_id, notification_type, title, message, deduplication_key
    )
    VALUES (
      v_user_id, 'test', 'Duplicate key', 'Message',
      'approval:' || v_pending_delete_request_id || ':submitted:staff'
    );
  EXCEPTION WHEN unique_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Duplicate non-NULL notification deduplication key was accepted';
  END IF;

  INSERT INTO audit_logs (
    actor_user_id, approval_request_id, action, status, module
  )
  VALUES (v_user_id, v_rejected_request_id, 'request_rejected', 'rejected', 'approvals');

  v_failed := false;
  BEGIN
    DELETE FROM approval_requests WHERE approval_request_id = v_rejected_request_id;
  EXCEPTION WHEN raise_exception THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Finalized approval request hard-delete was accepted';
  END IF;

  DELETE FROM approval_requests WHERE approval_request_id = v_pending_delete_request_id;
  IF NOT EXISTS (
    SELECT 1 FROM notifications
    WHERE notification_id = v_notification_id AND request_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Notification did not survive pending request deletion with request_id cleared';
  END IF;

  v_failed := false;
  BEGIN
    DELETE FROM mpa_component_boundary_versions
    WHERE boundary_version_id = v_version_id;
  EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Target boundary version referenced by approval was hard-deleted';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema()
      AND indexname = 'idx_approval_requests_requester_status_submitted'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema()
      AND indexname = 'idx_approval_requests_pending_queue'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema()
      AND indexname = 'uq_mpa_component_boundary_versions_current'
  ) THEN
    RAISE EXCEPTION 'Missing Staff/Admin/current-boundary indexes';
  END IF;

  RAISE NOTICE 'PASS: request/action enums, typed targets, decisions, self-approval, tracking, notification idempotency, retention, and boundary uniqueness';
END $$;

ROLLBACK;
