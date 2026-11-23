-- Validation for 017_protected_authority.sql.
-- Structure, then behavioural rule checks on throw-away fixtures. Everything runs in one
-- transaction that ends in ROLLBACK, so nothing persists. Run it on a test database or a scratch
-- restore, never to create authority. Concurrency is verified separately (two real connections):
-- backend/apps/domain/test_authority_schema.py.
BEGIN;

-- ------------------------------------------------------------------ structure
DO $$
DECLARE
  missing text[];
  expected text;
BEGIN
  FOREACH expected IN ARRAY ARRAY['protected_authority_holders', 'authority_requests'] LOOP
    IF to_regclass(current_schema() || '.' || expected) IS NULL THEN
      RAISE EXCEPTION '% table is missing', expected;
    END IF;
  END LOOP;

  SELECT array_agg(r.t || '.' || r.c) INTO missing
  FROM (VALUES
    ('protected_authority_holders', 'user_id'), ('protected_authority_holders', 'status'),
    ('protected_authority_holders', 'granted_how'), ('protected_authority_holders', 'revoked_at'),
    ('protected_authority_holders', 'totp_secret_enc'), ('protected_authority_holders', 'totp_last_counter'),
    ('protected_authority_holders', 'failed_attempts'), ('protected_authority_holders', 'locked_until'),
    ('authority_requests', 'kind'), ('authority_requests', 'subject_user_id'),
    ('authority_requests', 'cosigned_by'), ('authority_requests', 'not_before'),
    ('authority_requests', 'expires_at')
  ) AS r(t, c)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = r.t AND column_name = r.c
  );
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'missing columns: %', missing; END IF;

  SELECT array_agg(n) INTO missing
  FROM unnest(ARRAY[
    'trg_authority_holder_guard', 'trg_authority_last_holder', 'trg_authority_holder_user_guard',
    'trg_authority_request_guard'
  ]) AS n
  WHERE NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = n AND NOT tgisinternal);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'missing triggers: %', missing; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_authority_last_holder' AND tgdeferrable AND tginitdeferred
  ) THEN RAISE EXCEPTION 'last-holder trigger must be DEFERRABLE INITIALLY DEFERRED'; END IF;

END $$;

-- ------------------------------------------------------------------ behaviour
DO $$
DECLARE
  admin_role uuid; staff_role uuid;
  a uuid; b uuid; c uuid; s uuid;
  h_a uuid; h_b uuid; h_c uuid; h_boot uuid;
  r uuid;
  rejected boolean;
  initial_holder_count bigint;
BEGIN
  SELECT count(*) INTO initial_holder_count FROM protected_authority_holders;
  IF initial_holder_count <> 0 THEN
    RAISE EXCEPTION 'Validation needs a database with no authority holders (use a test database or scratch restore); found %', initial_holder_count;
  END IF;
  SELECT role_id INTO admin_role FROM roles WHERE role_code = 'admin';
  SELECT role_id INTO staff_role FROM roles WHERE role_code = 'staff';
  INSERT INTO users (role_id, email, display_name, status)
    VALUES (admin_role, 'v017-a-' || gen_random_uuid() || '@example.invalid', 'V017 A', 'active') RETURNING user_id INTO a;
  INSERT INTO users (role_id, email, display_name, status)
    VALUES (admin_role, 'v017-b-' || gen_random_uuid() || '@example.invalid', 'V017 B', 'active') RETURNING user_id INTO b;
  INSERT INTO users (role_id, email, display_name, status)
    VALUES (admin_role, 'v017-c-' || gen_random_uuid() || '@example.invalid', 'V017 C', 'active') RETURNING user_id INTO c;
  INSERT INTO users (role_id, email, display_name, status)
    VALUES (staff_role, 'v017-s-' || gen_random_uuid() || '@example.invalid', 'V017 S', 'active') RETURNING user_id INTO s;

  -- Existing deferred rules must be checkable inside this script.
  SET CONSTRAINTS ALL IMMEDIATE;

  -- A staff user cannot become a holder; a new row cannot start active.
  rejected := false;
  BEGIN
    INSERT INTO protected_authority_holders (user_id, granted_how) VALUES (s, 'bootstrap');
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a Staff user must not become a holder'; END IF;

  rejected := false;
  BEGIN
    INSERT INTO protected_authority_holders (user_id, granted_how, status, activated_at, totp_enrolled_at, totp_secret_enc)
      VALUES (a, 'bootstrap', 'active', now(), now(), '\x01');
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a new assignment must start pending_enrollment'; END IF;

  -- Bootstrap with zero active holders: a pending row is allowed and does not trip the last-holder rule.
  INSERT INTO protected_authority_holders (user_id, granted_how) VALUES (a, 'bootstrap') RETURNING holder_id INTO h_boot;
  h_a := h_boot;

  -- One live assignment per user; one live bootstrap row.
  rejected := false;
  BEGIN
    INSERT INTO protected_authority_holders (user_id, granted_how) VALUES (a, 'recovery');
  EXCEPTION WHEN unique_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'one live assignment per user'; END IF;
  rejected := false;
  BEGIN
    INSERT INTO protected_authority_holders (user_id, granted_how) VALUES (b, 'bootstrap');
  EXCEPTION WHEN unique_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'one live bootstrap assignment'; END IF;

  -- Activation needs an enrolled credential.
  rejected := false;
  BEGIN
    UPDATE protected_authority_holders SET status = 'active', activated_at = now() WHERE holder_id = h_a;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'active requires enrolled credential columns'; END IF;

  -- Failed bootstrap: a pending row can be revoked (not a last-holder event) and bootstrap retried.
  UPDATE protected_authority_holders SET status = 'revoked', revoked_at = now(), revoke_reason = 'bootstrap abandoned' WHERE holder_id = h_a;
  INSERT INTO protected_authority_holders (user_id, granted_how) VALUES (a, 'bootstrap') RETURNING holder_id INTO h_a;

  -- Pending -> active.
  UPDATE protected_authority_holders
    SET status = 'active', activated_at = now(), totp_enrolled_at = now(), totp_secret_enc = '\x01'
    WHERE holder_id = h_a;

  -- Failed attempts / counter updates on an active row do not trigger status rules.
  UPDATE protected_authority_holders SET failed_attempts = 2, totp_last_counter = 41 WHERE holder_id = h_a;

  -- Active -> pending is rejected; delete is rejected.
  rejected := false;
  BEGIN
    UPDATE protected_authority_holders SET status = 'pending_enrollment', activated_at = NULL WHERE holder_id = h_a;
  EXCEPTION WHEN restrict_violation OR check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'active must not return to pending'; END IF;
  rejected := false;
  BEGIN
    DELETE FROM protected_authority_holders WHERE holder_id = h_a;
  EXCEPTION WHEN restrict_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'authority history must not be deletable'; END IF;

  -- Last-holder protection.
  rejected := false;
  BEGIN
    UPDATE protected_authority_holders SET status = 'revoked', revoked_at = now(), revoke_reason = 'test' WHERE holder_id = h_a;
  EXCEPTION WHEN restrict_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'the last active holder must not be removable'; END IF;

  -- Users guard: a non-revoked holder cannot be suspended, deactivated or demoted.
  rejected := false;
  BEGIN UPDATE users SET status = 'suspended' WHERE user_id = a;
  EXCEPTION WHEN restrict_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a holder must not be suspendable'; END IF;
  rejected := false;
  BEGIN UPDATE users SET status = 'inactive' WHERE user_id = a;
  EXCEPTION WHEN restrict_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a holder must not be deactivatable'; END IF;
  rejected := false;
  BEGIN UPDATE users SET role_id = staff_role WHERE user_id = a;
  EXCEPTION WHEN restrict_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a holder must not be demotable'; END IF;
  -- Unrelated edits and non-holders are unaffected.
  UPDATE users SET display_name = 'V017 A renamed' WHERE user_id = a;
  UPDATE users SET status = 'suspended' WHERE user_id = c;
  UPDATE users SET status = 'active' WHERE user_id = c;
  -- A holder account cannot be deleted (RESTRICT foreign key).
  rejected := false;
  BEGIN DELETE FROM users WHERE user_id = a;
  EXCEPTION WHEN restrict_violation OR foreign_key_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a holder account must not be deletable'; END IF;

  -- Add before remove: add B (pending), activate B, then revoke A is allowed.
  INSERT INTO protected_authority_holders (user_id, granted_how, granted_by) VALUES (b, 'transfer', a) RETURNING holder_id INTO h_b;
  UPDATE protected_authority_holders
    SET status = 'active', activated_at = now(), totp_enrolled_at = now(), totp_secret_enc = '\x02'
    WHERE holder_id = h_b;
  UPDATE protected_authority_holders
    SET status = 'revoked', revoked_at = now(), revoked_by = b, revoke_reason = 'transfer' WHERE holder_id = h_a;

  -- Revoked rows never change again, so no resurrection.
  rejected := false;
  BEGIN
    UPDATE protected_authority_holders SET status = 'active', revoked_at = NULL WHERE holder_id = h_a;
  EXCEPTION WHEN restrict_violation OR check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a revoked assignment must not be reactivated'; END IF;
  rejected := false;
  BEGIN
    UPDATE protected_authority_holders SET revoke_reason = 'edited' WHERE holder_id = h_a;
  EXCEPTION WHEN restrict_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a revoked assignment must be immutable'; END IF;

  -- After revocation the former holder may be demoted/suspended, and may be granted again (new row).
  UPDATE users SET status = 'suspended' WHERE user_id = a;
  UPDATE users SET status = 'active' WHERE user_id = a;
  INSERT INTO protected_authority_holders (user_id, granted_how, granted_by) VALUES (a, 'transfer', b) RETURNING holder_id INTO h_c;

  -- Transfer needs a granter; provenance is immutable.
  rejected := false;
  BEGIN
    INSERT INTO protected_authority_holders (user_id, granted_how) VALUES (c, 'transfer');
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a transfer assignment needs granted_by'; END IF;
  rejected := false;
  BEGIN
    UPDATE protected_authority_holders SET granted_by = c WHERE holder_id = h_c;
  EXCEPTION WHEN restrict_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'provenance must be immutable'; END IF;

  -- ---------------------------------------------------------- authority_requests
  INSERT INTO authority_requests (kind, subject_user_id, proposed_by, expires_at)
    VALUES ('revoke', b, a, now() + interval '3 days') RETURNING request_id INTO r;

  rejected := false;
  BEGIN
    INSERT INTO authority_requests (kind, subject_user_id, proposed_by, expires_at)
      VALUES ('revoke', b, c, now() + interval '3 days');
  EXCEPTION WHEN unique_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'one open request per kind and subject'; END IF;

  -- Cosigner must differ from the proposer, and the target cannot cosign its own removal.
  rejected := false;
  BEGIN
    UPDATE authority_requests SET cosigned_by = a, cosigned_at = now() WHERE request_id = r;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'proposer and cosigner must differ'; END IF;
  rejected := false;
  BEGIN
    UPDATE authority_requests SET cosigned_by = b, cosigned_at = now() WHERE request_id = r;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'the target must not cosign its own removal'; END IF;
  UPDATE authority_requests SET cosigned_by = c, cosigned_at = now() WHERE request_id = r;

  -- A cosign is permanent; identity columns are immutable; states only move forward.
  rejected := false;
  BEGIN UPDATE authority_requests SET cosigned_by = a, cosigned_at = now() WHERE request_id = r;
  EXCEPTION WHEN restrict_violation OR check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a cosign must not change'; END IF;
  rejected := false;
  BEGIN UPDATE authority_requests SET subject_user_id = c WHERE request_id = r;
  EXCEPTION WHEN restrict_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'request identity must be immutable'; END IF;
  UPDATE authority_requests SET state = 'accepted' WHERE request_id = r;
  rejected := false;
  BEGIN UPDATE authority_requests SET state = 'proposed' WHERE request_id = r;
  EXCEPTION WHEN restrict_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'request states must move forward only'; END IF;
  UPDATE authority_requests SET state = 'completed', decided_at = now() WHERE request_id = r;
  rejected := false;
  BEGIN UPDATE authority_requests SET state = 'cancelled', decided_at = now() WHERE request_id = r;
  EXCEPTION WHEN restrict_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a finished request must be immutable'; END IF;
  rejected := false;
  BEGIN DELETE FROM authority_requests WHERE request_id = r;
  EXCEPTION WHEN restrict_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'request history must not be deletable'; END IF;

  -- Only a recovery request may lack a proposer; a nominee cannot propose themselves.
  rejected := false;
  BEGIN
    INSERT INTO authority_requests (kind, subject_user_id, expires_at) VALUES ('add', c, now() + interval '1 day');
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'only recovery may lack a proposer'; END IF;
  INSERT INTO authority_requests (kind, subject_user_id, expires_at) VALUES ('recovery', c, now() + interval '3 days');
  rejected := false;
  BEGIN
    INSERT INTO authority_requests (kind, subject_user_id, proposed_by, expires_at)
      VALUES ('transfer', c, c, now() + interval '1 day');
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a nominee must not propose themselves'; END IF;

  RAISE NOTICE 'Migration 017 behavioural checks passed';
END $$;

ROLLBACK;
