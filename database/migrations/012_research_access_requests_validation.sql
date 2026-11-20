-- Validation for 012_research_access_requests.sql. Read-only checks; rolls back.
BEGIN;

DO $$
DECLARE
  expected record;
  missing_columns text[];
BEGIN
  IF to_regclass(current_schema() || '.research_access_requests') IS NULL THEN
    RAISE EXCEPTION 'research_access_requests table is missing';
  END IF;
  IF to_regclass(current_schema() || '.research_api_claims') IS NULL THEN
    RAISE EXCEPTION 'research_api_claims table is missing';
  END IF;

  SELECT array_agg(required.column_name) INTO missing_columns
  FROM (VALUES
    ('request_id'), ('requester_name'), ('requester_email'), ('organization'), ('purpose'),
    ('requested_scopes'), ('status'), ('submitted_at'), ('reviewed_at'), ('reviewed_by'),
    ('granted_scopes'), ('claim_lifetime_days'), ('token_lifetime_days'), ('admin_note')
  ) AS required(column_name)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'research_access_requests'
      AND column_name = required.column_name
  );
  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION 'research_access_requests is missing columns: %', missing_columns;
  END IF;

  SELECT array_agg(required.column_name) INTO missing_columns
  FROM (VALUES
    ('claim_id'), ('request_id'), ('research_client_id'), ('claim_prefix'), ('claim_hash'),
    ('created_at'), ('expires_at'), ('claimed_at'), ('invalidated_at')
  ) AS required(column_name)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'research_api_claims'
      AND column_name = required.column_name
  );
  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION 'research_api_claims is missing columns: %', missing_columns;
  END IF;

  -- organization must be optional; the other required identity fields must not be.
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'research_access_requests'
      AND column_name = 'organization' AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'research_access_requests.organization must be nullable';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'research_access_requests'
      AND column_name IN ('requester_name', 'requester_email', 'purpose', 'requested_scopes', 'status')
      AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'requester_name, requester_email, purpose, requested_scopes and status must be NOT NULL';
  END IF;

  -- No column may be able to hold a plaintext claim secret.
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name IN ('research_access_requests', 'research_api_claims')
      AND column_name ~* '(^token$|^claim$|^secret|plain|_secret|raw_|authorization|full_)'
  ) THEN
    RAISE EXCEPTION 'A research access table has a column that could store a plaintext secret';
  END IF;

  FOR expected IN
    SELECT * FROM (VALUES
      ('research_access_requests', 'ck_research_access_requests_status', 'c'),
      ('research_access_requests', 'ck_research_access_requests_required_text', 'c'),
      ('research_access_requests', 'ck_research_access_requests_organization_optional', 'c'),
      ('research_access_requests', 'ck_research_access_requests_requested_scopes', 'c'),
      ('research_access_requests', 'ck_research_access_requests_granted_scopes', 'c'),
      ('research_access_requests', 'ck_research_access_requests_claim_lifetime_range', 'c'),
      ('research_access_requests', 'ck_research_access_requests_token_lifetime_range', 'c'),
      ('research_access_requests', 'ck_research_access_requests_state_consistency', 'c'),
      ('research_api_claims', 'uq_research_api_claims_prefix', 'u'),
      ('research_api_claims', 'uq_research_api_claims_hash', 'u'),
      ('research_api_claims', 'ck_research_api_claims_prefix_format', 'c'),
      ('research_api_claims', 'ck_research_api_claims_hash_format', 'c'),
      ('research_api_claims', 'ck_research_api_claims_expiry_after_creation', 'c'),
      ('research_api_claims', 'ck_research_api_claims_claimed_consistency', 'c'),
      ('research_api_claims', 'ck_research_api_claims_claimed_within_window', 'c'),
      ('research_api_claims', 'ck_research_api_claims_invalidated_after_creation', 'c'),
      ('research_api_claims', 'ck_research_api_claims_claimed_xor_invalidated', 'c')
    ) AS rows(table_name, constraint_name, constraint_type)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = (current_schema() || '.' || expected.table_name)::regclass
        AND conname = expected.constraint_name
        AND contype = expected.constraint_type::"char"
        AND convalidated
    ) THEN
      RAISE EXCEPTION 'Constraint % on % is missing or not validated',
        expected.constraint_name, expected.table_name;
    END IF;
  END LOOP;

  FOR expected IN
    SELECT * FROM (VALUES
      ('uq_research_api_claims_one_redeemed_per_request'),
      ('uq_research_api_claims_one_live_per_request'),
      ('uq_research_api_claims_client')
    ) AS rows(index_name)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'research_api_claims'
        AND indexname = expected.index_name AND indexdef ILIKE 'CREATE UNIQUE INDEX%'
    ) THEN
      RAISE EXCEPTION 'Unique index % is missing', expected.index_name;
    END IF;
  END LOOP;

  -- The expiry rule must stay the natural "expires_at > created_at".
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'research_api_claims'::regclass
      AND conname = 'ck_research_api_claims_expiry_after_creation'
      AND pg_get_constraintdef(oid) LIKE '%expires_at > created_at%'
  ) THEN
    RAISE EXCEPTION 'research_api_claims expiry constraint must be expires_at > created_at';
  END IF;

  -- The requester email must NOT be unique (it is unverified).
  IF EXISTS (
    SELECT 1 FROM pg_index AS index_row
    JOIN pg_class AS table_row ON table_row.oid = index_row.indrelid
    JOIN pg_attribute AS attribute ON attribute.attrelid = table_row.oid
      AND attribute.attnum = ANY (index_row.indkey)
    WHERE table_row.relname = 'research_access_requests'
      AND index_row.indisunique
      AND attribute.attname = 'requester_email'
  ) OR EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema() AND tablename = 'research_access_requests'
      AND indexdef ILIKE 'CREATE UNIQUE INDEX%' AND indexdef ILIKE '%requester_email%'
  ) THEN
    RAISE EXCEPTION 'requester_email must not carry any uniqueness rule';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'research_access_requests'::regclass
      AND contype = 'f' AND confrelid = 'users'::regclass
      AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (reviewed_by)%'
  ) THEN
    RAISE EXCEPTION 'research_access_requests.reviewed_by must reference users';
  END IF;

  -- Existing rows (if any) must satisfy the lifecycle invariants.
  IF EXISTS (
    SELECT 1 FROM research_api_claims WHERE (claimed_at IS NULL) <> (research_client_id IS NULL)
  ) THEN
    RAISE EXCEPTION 'Research API claim client linkage is inconsistent';
  END IF;
END $$;

-- Behavioural checks against throwaway rows; everything is rolled back.
DO $$
DECLARE
  admin_id uuid;
  pending_id uuid := gen_random_uuid();
  approved_id uuid := gen_random_uuid();
  other_approved_id uuid := gen_random_uuid();
  client_one uuid := gen_random_uuid();
  client_two uuid := gen_random_uuid();
  probe_grant uuid;
BEGIN
  SELECT user_id INTO admin_id FROM users LIMIT 1;
  IF admin_id IS NULL THEN
    RAISE NOTICE 'No users present; skipping behavioural research access constraint checks';
    RETURN;
  END IF;

  -- Schema-aware fixture (added in Phase 2C-C). From migration 016 every credential
  -- must reference a grant (research_api_clients.grant_id NOT NULL). When that column
  -- exists, this block's throwaway credentials get a throwaway direct grant that covers
  -- every dataset, used as the column default for this rolled-back transaction only.
  -- On a pre-016 schema nothing changes. No assertion below is altered or removed.
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'research_api_clients' AND column_name = 'grant_id'
  ) THEN
    EXECUTE 'INSERT INTO research_access_grants (created_by) VALUES ($1) RETURNING grant_id'
      INTO probe_grant USING admin_id;
    EXECUTE $grant$
      INSERT INTO research_access_grant_items (grant_id, scope, target_kind, target_mode)
      SELECT $1, s, CASE WHEN s = 'ordinances:read' THEN 'ordinance' ELSE 'mpa' END, 'all'
      FROM unnest(ARRAY['mpas:read', 'spatial:read', 'ordinances:read', 'ecosystems:read',
                        'effectiveness:read', 'incident-stats:read']) AS s
    $grant$ USING probe_grant;
    EXECUTE format('ALTER TABLE research_api_clients ALTER COLUMN grant_id SET DEFAULT %L', probe_grant);
  END IF;

  -- ===== must SUCCEED =====
  -- NULL organization is allowed; duplicate email across pending requests is allowed.
  INSERT INTO research_access_requests (request_id, requester_name, requester_email, organization, purpose, requested_scopes)
  VALUES (pending_id, 'Probe One', 'same@example.invalid', NULL, 'Validation', ARRAY['mpas:read']);
  INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes)
  VALUES ('Probe Two', 'SAME@example.invalid', 'Validation', ARRAY['mpas:read']);

  INSERT INTO research_access_requests
    (request_id, requester_name, requester_email, purpose, requested_scopes, status, reviewed_at, reviewed_by,
     granted_scopes, claim_lifetime_days, token_lifetime_days)
  VALUES
    (approved_id, 'Probe Approved', 'a@example.invalid', 'Validation', ARRAY['mpas:read', 'spatial:read'], 'approved',
     now(), admin_id, ARRAY['mpas:read'], 1, 3),
    (other_approved_id, 'Probe Approved 2', 'b@example.invalid', 'Validation', ARRAY['mpas:read'], 'approved',
     now(), admin_id, ARRAY['mpas:read'], 3, 7);

  INSERT INTO research_api_clients (research_client_id, name, organization, contact_email, purpose, token_prefix, token_hash, scopes, created_by)
  VALUES
    (client_one, 'Probe client 1', 'Validation', 'c1@example.invalid', 'Validation', 'c0c0c0c0c0c0', repeat('1', 64), ARRAY['mpas:read'], admin_id),
    (client_two, 'Probe client 2', 'Validation', 'c2@example.invalid', 'Validation', 'c1c1c1c1c1c1', repeat('2', 64), ARRAY['mpas:read'], admin_id);

  -- An invalidated claim followed by a new live claim for the same request is the re-issue path.
  INSERT INTO research_api_claims (request_id, claim_prefix, claim_hash, created_at, expires_at, invalidated_at)
  VALUES (approved_id, 'a0a0a0a0a0a0', repeat('a', 64), now(), now() + interval '1 day', now());
  INSERT INTO research_api_claims (request_id, claim_prefix, claim_hash, created_at, expires_at)
  VALUES (approved_id, 'a1a1a1a1a1a1', repeat('b', 64), now(), now() + interval '1 day');

  -- ===== must be REJECTED =====
  BEGIN
    INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes)
    VALUES ('x', 'x@example.invalid', 'p', ARRAY['mpas:write']);
    RAISE EXCEPTION 'A write scope was accepted in requested_scopes';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes)
    VALUES ('x', 'x@example.invalid', 'p', ARRAY[]::text[]);
    RAISE EXCEPTION 'Empty requested_scopes were accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_access_requests (requester_name, requester_email, organization, purpose, requested_scopes)
    VALUES ('x', 'x@example.invalid', '   ', 'p', ARRAY['mpas:read']);
    RAISE EXCEPTION 'A blank organization string was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes, status, reviewed_at, reviewed_by,
                                          granted_scopes, claim_lifetime_days, token_lifetime_days)
    VALUES ('x', 'x@example.invalid', 'p', ARRAY['mpas:read'], 'approved', now(), admin_id,
            ARRAY['spatial:read'], 1, 3);
    RAISE EXCEPTION 'granted_scopes outside requested_scopes were accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes, status, reviewed_at, reviewed_by,
                                          granted_scopes)
    VALUES ('x', 'x@example.invalid', 'p', ARRAY['mpas:read'], 'approved', now(), admin_id, ARRAY['mpas:read']);
    RAISE EXCEPTION 'An approved request without lifetimes was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes, status, reviewed_at, reviewed_by)
    VALUES ('x', 'x@example.invalid', 'p', ARRAY['mpas:read'], 'rejected', now(), admin_id);
    RAISE EXCEPTION 'A rejection without an admin note was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    UPDATE research_access_requests SET status = 'approved' WHERE request_id = pending_id;
    RAISE EXCEPTION 'A pending request was approved without reviewer, scopes and lifetimes';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes, status, reviewed_at, reviewed_by,
                                          granted_scopes, claim_lifetime_days, token_lifetime_days)
    VALUES ('x', 'x@example.invalid', 'p', ARRAY['mpas:read'], 'approved', now(), admin_id, ARRAY['mpas:read'], 1, 365);
    RAISE EXCEPTION 'An out-of-range token lifetime was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_api_claims (request_id, claim_prefix, claim_hash, created_at, expires_at, claimed_at)
    VALUES (other_approved_id, 'b0b0b0b0b0b0', repeat('c', 64), now(), now() + interval '1 day', now());
    RAISE EXCEPTION 'A claimed claim without a client was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_api_claims (request_id, claim_prefix, claim_hash, created_at, expires_at)
    VALUES (other_approved_id, 'b1b1b1b1b1b1', repeat('d', 64), now(), now());
    RAISE EXCEPTION 'expires_at equal to created_at was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_api_claims (request_id, claim_prefix, claim_hash, created_at, expires_at, claimed_at, invalidated_at, research_client_id)
    VALUES (other_approved_id, 'b2b2b2b2b2b2', repeat('e', 64), now(), now() + interval '1 day', now(), now(), client_one);
    RAISE EXCEPTION 'A claim both claimed and invalidated was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_api_claims (request_id, claim_prefix, claim_hash, created_at, expires_at, invalidated_at)
    VALUES (other_approved_id, 'b3b3b3b3b3b3', repeat('f', 64), now(), now() + interval '1 day', now() - interval '1 hour');
    RAISE EXCEPTION 'invalidated_at before created_at was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    -- approved_id already has one live claim (the re-issued one).
    INSERT INTO research_api_claims (request_id, claim_prefix, claim_hash, created_at, expires_at)
    VALUES (approved_id, 'b4b4b4b4b4b4', repeat('0', 64), now(), now() + interval '1 day');
    RAISE EXCEPTION 'A second live claim for one request was accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- One redeemed claim per request.
  INSERT INTO research_api_claims (request_id, claim_prefix, claim_hash, created_at, expires_at, claimed_at, research_client_id)
  VALUES (other_approved_id, 'b5b5b5b5b5b5', repeat('3', 64), now(), now() + interval '1 day', now(), client_one);
  BEGIN
    INSERT INTO research_api_claims (request_id, claim_prefix, claim_hash, created_at, expires_at, claimed_at, research_client_id)
    VALUES (other_approved_id, 'b6b6b6b6b6b6', repeat('4', 64), now(), now() + interval '1 day', now(), client_two);
    RAISE EXCEPTION 'A second redeemed claim for one request was accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_api_claims (request_id, claim_prefix, claim_hash, created_at, expires_at)
    VALUES (approved_id, 'a1a1a1a1a1a1', repeat('5', 64), now(), now() + interval '1 day');
    RAISE EXCEPTION 'A duplicate claim prefix was accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END $$;

ROLLBACK;
