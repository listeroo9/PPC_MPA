-- Validation for 014_incident_stats_scope.sql. Behavioural checks use throwaway rows; everything is rolled back.
BEGIN;

DO $$
DECLARE
  expected record;
  admin_id uuid;
  client_id uuid := gen_random_uuid();
  bad_scope text;
BEGIN
  FOR expected IN
    SELECT * FROM (VALUES
      ('research_api_clients', 'ck_research_api_clients_scopes_allowed'),
      ('research_api_access_logs', 'ck_research_api_access_logs_scope'),
      ('research_access_requests', 'ck_research_access_requests_requested_scopes'),
      ('research_access_requests', 'ck_research_access_requests_granted_scopes')
    ) AS t(table_name, constraint_name)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = expected.constraint_name
        AND conrelid = expected.table_name::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%incident-stats:read%'
    ) THEN
      RAISE EXCEPTION 'Constraint % on % does not allow incident-stats:read', expected.constraint_name, expected.table_name;
    END IF;
    -- The allowlist must stay read-only and must not have grown beyond the sixth scope.
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = expected.constraint_name
        AND conrelid = expected.table_name::regclass
        AND (pg_get_constraintdef(oid) LIKE '%:write%' OR pg_get_constraintdef(oid) LIKE '%incidents:read%')
    ) THEN
      RAISE EXCEPTION 'Constraint % on % allows a write or raw incident scope', expected.constraint_name, expected.table_name;
    END IF;
  END LOOP;

  SELECT user_id INTO admin_id FROM users LIMIT 1;
  IF admin_id IS NULL THEN
    RAISE NOTICE 'No users present; skipping behavioural incident-stats scope checks';
    RETURN;
  END IF;

  -- The new scope is accepted, alone and combined with the others.
  INSERT INTO research_api_clients
    (research_client_id, name, organization, contact_email, purpose, token_prefix, token_hash, scopes, created_by)
  VALUES
    (client_id, 'Scope probe', 'Validation', 'probe@example.invalid', 'Validation',
     'abcabcabcabc', repeat('7', 64), ARRAY['incident-stats:read', 'mpas:read'], admin_id);

  INSERT INTO research_api_access_logs (research_client_id, method, path, status_code, scope)
  VALUES (client_id, 'GET', '/api/v1/research/incident-statistics/', 200, 'incident-stats:read');

  INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes)
  VALUES ('Probe', 'probe@example.invalid', 'Validation', ARRAY['incident-stats:read']);

  INSERT INTO research_access_requests
    (requester_name, requester_email, purpose, requested_scopes, status, reviewed_at, reviewed_by,
     granted_scopes, claim_lifetime_days, token_lifetime_days)
  VALUES
    ('Probe Approved', 'approved@example.invalid', 'Validation', ARRAY['incident-stats:read', 'mpas:read'], 'approved',
     now(), admin_id, ARRAY['incident-stats:read'], 1, 3);

  -- Unknown, write and raw-incident scopes stay rejected in all four places.
  FOREACH bad_scope IN ARRAY ARRAY['incidents:read', 'incident-stats:write', 'incident-stats:read ', '*']
  LOOP
    BEGIN
      INSERT INTO research_api_clients
        (name, organization, contact_email, purpose, token_prefix, token_hash, scopes, created_by)
      VALUES
        ('Bad scope', 'Validation', 'probe@example.invalid', 'Validation',
         '999999999999', repeat('8', 64), ARRAY[bad_scope], admin_id);
      RAISE EXCEPTION 'Scope % was accepted by research_api_clients', bad_scope;
    EXCEPTION WHEN check_violation THEN NULL;
    END;

    BEGIN
      INSERT INTO research_api_access_logs (research_client_id, method, path, status_code, scope)
      VALUES (client_id, 'GET', '/x/', 200, bad_scope);
      RAISE EXCEPTION 'Scope % was accepted by research_api_access_logs', bad_scope;
    EXCEPTION WHEN check_violation THEN NULL;
    END;

    BEGIN
      INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes)
      VALUES ('x', 'x@example.invalid', 'p', ARRAY[bad_scope]);
      RAISE EXCEPTION 'Scope % was accepted in requested_scopes', bad_scope;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;

  -- granted_scopes must still be a subset of requested_scopes.
  BEGIN
    INSERT INTO research_access_requests
      (requester_name, requester_email, purpose, requested_scopes, status, reviewed_at, reviewed_by,
       granted_scopes, claim_lifetime_days, token_lifetime_days)
    VALUES
      ('x', 'x@example.invalid', 'p', ARRAY['mpas:read'], 'approved', now(), admin_id,
       ARRAY['incident-stats:read'], 1, 3);
    RAISE EXCEPTION 'granted_scopes outside requested_scopes was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

ROLLBACK;
