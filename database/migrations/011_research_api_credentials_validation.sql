-- Validation for 011_research_api_credentials.sql. Read-only checks; rolls back.
BEGIN;

DO $$
DECLARE
  expected record;
  missing_columns text[];
BEGIN
  IF to_regclass(current_schema() || '.research_api_clients') IS NULL THEN
    RAISE EXCEPTION 'research_api_clients table is missing';
  END IF;
  IF to_regclass(current_schema() || '.research_api_access_logs') IS NULL THEN
    RAISE EXCEPTION 'research_api_access_logs table is missing';
  END IF;

  SELECT array_agg(required.column_name) INTO missing_columns
  FROM (VALUES
    ('research_client_id'), ('name'), ('organization'), ('contact_email'),
    ('purpose'), ('status'), ('token_prefix'), ('token_hash'), ('scopes'),
    ('created_by'), ('created_at'), ('expires_at'), ('last_used_at'),
    ('revoked_at'), ('revoked_by'), ('revocation_reason'), ('rotated_from_client_id')
  ) AS required(column_name)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'research_api_clients'
      AND column_name = required.column_name
  );
  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION 'research_api_clients is missing columns: %', missing_columns;
  END IF;

  SELECT array_agg(required.column_name) INTO missing_columns
  FROM (VALUES
    ('access_log_id'), ('research_client_id'), ('requested_at'), ('method'),
    ('path'), ('status_code'), ('scope'), ('result_count'), ('ip_address'), ('user_agent')
  ) AS required(column_name)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'research_api_access_logs'
      AND column_name = required.column_name
  );
  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION 'research_api_access_logs is missing columns: %', missing_columns;
  END IF;

  -- No column may be able to hold a plaintext credential.
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name IN ('research_api_clients', 'research_api_access_logs')
      AND column_name ~* '(^token$|plain|secret|api_key|raw_token|authorization|full_token)'
  ) THEN
    RAISE EXCEPTION 'A research API table has a column that could store a plaintext credential';
  END IF;

  FOR expected IN
    SELECT * FROM (VALUES
      ('research_api_clients', 'uq_research_api_clients_token_prefix', 'u'),
      ('research_api_clients', 'uq_research_api_clients_token_hash', 'u'),
      ('research_api_clients', 'ck_research_api_clients_status', 'c'),
      ('research_api_clients', 'ck_research_api_clients_token_prefix_format', 'c'),
      ('research_api_clients', 'ck_research_api_clients_token_hash_format', 'c'),
      ('research_api_clients', 'ck_research_api_clients_scopes_allowed', 'c'),
      ('research_api_clients', 'ck_research_api_clients_revocation_consistency', 'c'),
      ('research_api_clients', 'ck_research_api_clients_expiry_after_creation', 'c'),
      ('research_api_access_logs', 'ck_research_api_access_logs_scope', 'c'),
      ('research_api_access_logs', 'ck_research_api_access_logs_path_has_no_query', 'c')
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

  -- created_by must be a mandatory Admin-user reference.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'research_api_clients'::regclass
      AND contype = 'f'
      AND confrelid = 'users'::regclass
      AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (created_by)%'
  ) OR EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'research_api_clients'
      AND column_name = 'created_by'
      AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'research_api_clients.created_by must be a NOT NULL users reference';
  END IF;

  -- Existing rows (if any) must satisfy the invariants.
  IF EXISTS (
    SELECT 1 FROM research_api_clients
    WHERE (status = 'revoked') <> (revoked_at IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'Research API client revocation state is inconsistent';
  END IF;
END $$;

-- Behavioural checks against throwaway rows; everything is rolled back.
DO $$
DECLARE
  admin_id uuid;
  probe_id uuid := gen_random_uuid();
  probe_grant uuid;
BEGIN
  SELECT user_id INTO admin_id FROM users LIMIT 1;
  IF admin_id IS NULL THEN
    RAISE NOTICE 'No users present; skipping behavioural research API constraint checks';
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

  INSERT INTO research_api_clients
    (research_client_id, name, organization, contact_email, purpose,
     token_prefix, token_hash, scopes, created_by)
  VALUES
    (probe_id, 'Validation probe', 'Validation', 'probe@example.invalid', 'Validation',
     '000000000000', repeat('0', 64), ARRAY['mpas:read'], admin_id);

  BEGIN
    INSERT INTO research_api_clients
      (name, organization, contact_email, purpose, token_prefix, token_hash, scopes, created_by)
    VALUES
      ('Duplicate prefix', 'Validation', 'probe@example.invalid', 'Validation',
       '000000000000', repeat('1', 64), ARRAY['mpas:read'], admin_id);
    RAISE EXCEPTION 'Duplicate token_prefix was accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_api_clients
      (name, organization, contact_email, purpose, token_prefix, token_hash, scopes, created_by)
    VALUES
      ('Write scope', 'Validation', 'probe@example.invalid', 'Validation',
       '111111111111', repeat('2', 64), ARRAY['mpas:write'], admin_id);
    RAISE EXCEPTION 'A write scope was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_api_clients
      (name, organization, contact_email, purpose, token_prefix, token_hash, scopes, created_by)
    VALUES
      ('Empty scopes', 'Validation', 'probe@example.invalid', 'Validation',
       '222222222222', repeat('3', 64), ARRAY[]::text[], admin_id);
    RAISE EXCEPTION 'An empty scope list was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    UPDATE research_api_clients SET status = 'revoked' WHERE research_client_id = probe_id;
    RAISE EXCEPTION 'Revocation without revoked_at was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO research_api_access_logs (research_client_id, method, path, status_code)
    VALUES (probe_id, 'GET', '/api/v1/research/x/?token=abc', 200);
    RAISE EXCEPTION 'An access-log path containing a query string was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

ROLLBACK;
