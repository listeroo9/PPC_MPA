-- Validation for 016_research_access_targets.sql.
-- Structure, data invariants on EXISTING rows, and behavioural rule checks on
-- throw-away fixtures. Everything runs in one transaction that ends in ROLLBACK,
-- so nothing persists. Run it on a test database or a scratch restore.
BEGIN;

-- ------------------------------------------------------------------ structure
DO $$
DECLARE
  expected record;
  missing text[];
BEGIN
  FOR expected IN
    SELECT * FROM (VALUES
      ('research_access_request_items'), ('research_access_request_item_targets'),
      ('research_access_grants'), ('research_access_grant_items'), ('research_access_grant_item_targets')
    ) AS t(table_name)
  LOOP
    IF to_regclass(current_schema() || '.' || expected.table_name) IS NULL THEN
      RAISE EXCEPTION '% table is missing', expected.table_name;
    END IF;
  END LOOP;

  SELECT array_agg(r.table_name || '.' || r.column_name) INTO missing
  FROM (VALUES
    ('research_access_requests', 'requested_token_lifetime_days'),
    ('research_access_requests', 'status_prefix'),
    ('research_access_requests', 'status_hash'),
    ('research_access_request_items', 'target_mode'),
    ('research_access_request_items', 'assisted_description'),
    ('research_access_request_items', 'resolution_note'),
    ('research_access_request_items', 'decision'),
    ('research_access_request_item_targets', 'origin'),
    ('research_access_request_item_targets', 'resolved_by'),
    ('research_access_request_item_targets', 'resolved_at'),
    ('research_access_grants', 'researcher_confirmation'),
    ('research_access_grants', 'researcher_responded_at'),
    ('research_access_grant_items', 'source_request_item_id'),
    ('research_access_grant_item_targets', 'source_request_target_id'),
    ('research_api_clients', 'grant_id'),
    ('research_api_access_logs', 'grant_item_id'),
    ('research_api_access_logs', 'target_filter_id')
  ) AS r(table_name, column_name)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns c
    WHERE c.table_schema = current_schema() AND c.table_name = r.table_name AND c.column_name = r.column_name
  );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 016 columns missing: %', missing;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'research_api_clients'
      AND column_name = 'grant_id' AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'research_api_clients.grant_id must be NOT NULL';
  END IF;

  SELECT array_agg(n) INTO missing
  FROM unnest(ARRAY[
    'ck_research_access_request_items_scope_kind', 'ck_research_access_request_items_mode',
    'ck_research_access_request_items_assisted_description', 'ck_research_access_request_items_resolution_note',
    'ck_research_access_request_items_decision_consistency', 'uq_research_access_request_items_scope',
    'fk_research_access_request_item_targets_item_kind', 'ck_research_access_request_item_targets_kind',
    'ck_research_access_request_item_targets_provenance',
    'ck_research_access_grants_confirmation', 'ck_research_access_grants_confirmation_timestamp',
    'ck_research_access_grants_direct_no_confirmation', 'ck_research_access_grants_declined_revoked',
    'ck_research_access_grants_revocation_consistency', 'uq_research_access_grants_request',
    'fk_research_access_grant_items_source_scope', 'uq_research_access_grant_items_scope',
    'uq_research_access_grant_items_source', 'ck_research_access_grant_items_scope_kind',
    'ck_research_access_grant_items_mode', 'ck_research_access_grant_items_revocation_consistency',
    'fk_research_access_grant_item_targets_item_kind', 'ck_research_access_grant_item_targets_origin',
    'ck_research_access_grant_item_targets_source_link',
    'fk_research_api_clients_grant', 'fk_research_api_access_logs_grant_item',
    'ck_research_access_requests_requested_lifetime_range', 'ck_research_access_requests_status_secret_pair'
  ]) AS n
  WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = n AND convalidated);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 016 constraints missing or not validated: %', missing;
  END IF;

  SELECT array_agg(n) INTO missing
  FROM unnest(ARRAY[
    'trg_research_request_item_guard', 'trg_research_request_target_guard', 'trg_research_grant_guard',
    'trg_research_grant_item_guard', 'trg_research_grant_target_guard', 'trg_research_client_grant_guard'
  ]) AS n
  WHERE NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = n AND NOT tgisinternal AND tgenabled <> 'D');
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 016 guard triggers missing or disabled: %', missing;
  END IF;

  SELECT array_agg(n) INTO missing
  FROM unnest(ARRAY[
    'trg_research_request_item_targets_present', 'trg_research_request_target_removed',
    'trg_research_grant_item_targets_present', 'trg_research_grant_target_removed'
  ]) AS n
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = n AND tgconstraint <> 0 AND tgdeferrable AND tginitdeferred AND tgenabled <> 'D'
  );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 016 deferred constraint triggers missing or not deferred: %', missing;
  END IF;
END $$;

-- ------------------------------------------------ data invariants (real rows)
DO $$
DECLARE
  problem text;
BEGIN
  SELECT format('request %s has no items', r.request_id) INTO problem
  FROM research_access_requests r
  WHERE NOT EXISTS (SELECT 1 FROM research_access_request_items i WHERE i.request_id = r.request_id) LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('request %s: item scopes differ from requested_scopes', r.request_id) INTO problem
  FROM research_access_requests r
  WHERE (SELECT array_agg(i.scope::text ORDER BY i.scope) FROM research_access_request_items i WHERE i.request_id = r.request_id)
        IS DISTINCT FROM (SELECT array_agg(s ORDER BY s) FROM unnest(r.requested_scopes) s)
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('request %s (%s) has items whose decision does not match', r.request_id, r.status) INTO problem
  FROM research_access_requests r
  WHERE (r.status = 'pending' AND EXISTS (
           SELECT 1 FROM research_access_request_items i WHERE i.request_id = r.request_id AND i.decision <> 'pending'))
     OR (r.status = 'rejected' AND EXISTS (
           SELECT 1 FROM research_access_request_items i WHERE i.request_id = r.request_id AND i.decision <> 'rejected'))
     OR (r.status = 'approved' AND (
           EXISTS (SELECT 1 FROM research_access_request_items i WHERE i.request_id = r.request_id AND i.decision = 'pending')
           OR (SELECT array_agg(i.scope::text ORDER BY i.scope) FROM research_access_request_items i
               WHERE i.request_id = r.request_id AND i.decision = 'approved')
              IS DISTINCT FROM (SELECT array_agg(s ORDER BY s) FROM unnest(r.granted_scopes) s)))
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('request %s: grant presence does not match status %s', r.request_id, r.status) INTO problem
  FROM research_access_requests r
  WHERE (r.status = 'approved') <> EXISTS (SELECT 1 FROM research_access_grants g WHERE g.request_id = r.request_id)
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('approved request item %s has no grant item', i.request_item_id) INTO problem
  FROM research_access_request_items i
  WHERE i.decision = 'approved'
    AND NOT EXISTS (SELECT 1 FROM research_access_grant_items gi WHERE gi.source_request_item_id = i.request_item_id)
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('selected request item %s has no researcher target', i.request_item_id) INTO problem
  FROM research_access_request_items i
  WHERE i.target_mode = 'selected' AND NOT EXISTS (
    SELECT 1 FROM research_access_request_item_targets t WHERE t.request_item_id = i.request_item_id AND t.origin = 'researcher')
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('all-targets item %s lists targets', i.request_item_id) INTO problem
  FROM research_access_request_items i
  WHERE i.target_mode = 'all' AND EXISTS (
    SELECT 1 FROM research_access_request_item_targets t WHERE t.request_item_id = i.request_item_id)
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('selected grant item %s has no target', gi.grant_item_id) INTO problem
  FROM research_access_grant_items gi
  WHERE gi.target_mode = 'selected'
    AND NOT EXISTS (SELECT 1 FROM research_access_grant_item_targets t WHERE t.grant_item_id = gi.grant_item_id)
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('all-targets grant item %s lists targets', gi.grant_item_id) INTO problem
  FROM research_access_grant_items gi
  WHERE gi.target_mode = 'all'
    AND EXISTS (SELECT 1 FROM research_access_grant_item_targets t WHERE t.grant_item_id = gi.grant_item_id)
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('grant %s: confirmation %s does not match its Admin-matched targets', g.grant_id, g.researcher_confirmation) INTO problem
  FROM research_access_grants g
  WHERE (g.researcher_confirmation <> 'not_required') <> EXISTS (
    SELECT 1 FROM research_access_grant_items gi
    JOIN research_access_grant_item_targets t ON t.grant_item_id = gi.grant_item_id
    WHERE gi.grant_id = g.grant_id AND t.origin = 'admin_resolution')
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('credential %s references a grant that is pending or declined', c.research_client_id) INTO problem
  FROM research_api_clients c
  JOIN research_access_grants g ON g.grant_id = c.grant_id
  WHERE g.researcher_confirmation IN ('pending', 'declined')
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('credential %s has scopes outside its grant', c.research_client_id) INTO problem
  FROM research_api_clients c
  WHERE NOT (c.scopes <@ ARRAY(SELECT gi.scope::text FROM research_access_grant_items gi WHERE gi.grant_id = c.grant_id))
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('claimed credential %s is not on its request grant', cl.research_client_id) INTO problem
  FROM research_api_claims cl
  JOIN research_api_clients c ON c.research_client_id = cl.research_client_id
  JOIN research_access_grants g ON g.grant_id = c.grant_id
  WHERE g.request_id IS DISTINCT FROM cl.request_id
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('rotated credential %s does not share its predecessor grant', c.research_client_id) INTO problem
  FROM research_api_clients c
  JOIN research_api_clients p ON p.research_client_id = c.rotated_from_client_id
  WHERE c.grant_id IS DISTINCT FROM p.grant_id
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;

  SELECT format('direct credential %s is on a request grant without a claim', c.research_client_id) INTO problem
  FROM research_api_clients c
  JOIN research_access_grants g ON g.grant_id = c.grant_id
  WHERE g.request_id IS NOT NULL
    AND c.rotated_from_client_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM research_api_claims cl WHERE cl.research_client_id = c.research_client_id)
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem; END IF;
END $$;

-- ------------------------------------------------- behaviour (own fixtures)
DO $$
DECLARE
  admin_id uuid;
  mpa_a uuid := gen_random_uuid();
  mpa_b uuid := gen_random_uuid();
  ord_x uuid := gen_random_uuid();
  req uuid;
  item_sel uuid;
  item_asst uuid;
  item_all uuid;
  rt_a uuid;
  rt_match uuid;
  g uuid;
  gi uuid;
  rejected boolean;
BEGIN
  INSERT INTO users (role_id, email, display_name, status)
  SELECT role_id, 'v016-' || gen_random_uuid() || '@example.invalid', 'V016 Admin', 'active'
  FROM roles WHERE role_code = 'admin'
  RETURNING user_id INTO admin_id;
  INSERT INTO mpas (mpa_id, name, mpa_type) VALUES (mpa_a, 'V016 A', 'reserve'), (mpa_b, 'V016 B', 'reserve');
  INSERT INTO ordinances (ordinance_id, ordinance_number, title, issuing_body)
  VALUES (ord_x, 'V016-1', 'V016 ordinance', 'V016 body');

  INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes)
  VALUES ('V016', 'v016@example.invalid', 'validation', ARRAY['mpas:read', 'ecosystems:read', 'ordinances:read'])
  RETURNING request_id INTO req;

  -- Dataset <-> target kind pairing.
  rejected := false;
  BEGIN
    INSERT INTO research_access_request_items (request_id, scope, target_kind, target_mode)
    VALUES (req, 'ordinances:read', 'mpa', 'all');
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'ordinances:read must target ordinances'; END IF;

  INSERT INTO research_access_request_items (request_id, scope, target_kind, target_mode)
  VALUES (req, 'mpas:read', 'mpa', 'selected') RETURNING request_item_id INTO item_sel;
  INSERT INTO research_access_request_items (request_id, scope, target_kind, target_mode, assisted_description)
  VALUES (req, 'ordinances:read', 'ordinance', 'assisted', 'The ordinance that created reserve A')
  RETURNING request_item_id INTO item_asst;
  INSERT INTO research_access_request_items (request_id, scope, target_kind, target_mode)
  VALUES (req, 'ecosystems:read', 'mpa', 'all') RETURNING request_item_id INTO item_all;

  -- Duplicate dataset in one request.
  rejected := false;
  BEGIN
    INSERT INTO research_access_request_items (request_id, scope, target_kind, target_mode)
    VALUES (req, 'mpas:read', 'mpa', 'all');
  EXCEPTION WHEN unique_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'duplicate dataset items must be rejected'; END IF;

  -- Deferred: a selected item with no target fails when checked.
  rejected := false;
  BEGIN
    SET CONSTRAINTS trg_research_request_item_targets_present IMMEDIATE;
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  SET CONSTRAINTS ALL DEFERRED;
  IF NOT rejected THEN RAISE EXCEPTION 'selected item without targets must fail the deferred check'; END IF;

  INSERT INTO research_access_request_item_targets (request_item_id, target_kind, mpa_id, origin)
  VALUES (item_sel, 'mpa', mpa_a, 'researcher') RETURNING request_item_target_id INTO rt_a;
  INSERT INTO research_access_request_item_targets (request_item_id, target_kind, mpa_id, origin)
  VALUES (item_sel, 'mpa', mpa_b, 'researcher');
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;

  -- Target kind must match the item; all-mode items cannot list targets;
  -- Admin matches only on assisted items.
  rejected := false;
  BEGIN
    INSERT INTO research_access_request_item_targets (request_item_id, target_kind, ordinance_id, origin)
    VALUES (item_sel, 'ordinance', ord_x, 'researcher');
  EXCEPTION WHEN foreign_key_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'target kind must match its item'; END IF;
  rejected := false;
  BEGIN
    INSERT INTO research_access_request_item_targets (request_item_id, target_kind, mpa_id, origin)
    VALUES (item_all, 'mpa', mpa_a, 'researcher');
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'all-targets items must not list targets'; END IF;
  rejected := false;
  BEGIN
    INSERT INTO research_access_request_item_targets (request_item_id, target_kind, mpa_id, origin, resolved_by, resolved_at)
    VALUES (item_sel, 'mpa', gen_random_uuid(), 'admin_resolution', admin_id, now());
  EXCEPTION WHEN check_violation OR foreign_key_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'Admin matches must be refused on selected items'; END IF;

  -- Admin matches the assisted description (provenance required).
  INSERT INTO research_access_request_item_targets (request_item_id, target_kind, ordinance_id, origin, resolved_by, resolved_at)
  VALUES (item_asst, 'ordinance', ord_x, 'admin_resolution', admin_id, now()) RETURNING request_item_target_id INTO rt_match;
  UPDATE research_access_request_items SET resolution_note = 'Matched by ordinance number' WHERE request_item_id = item_asst;

  -- Decide and approve.
  UPDATE research_access_request_items SET decision = 'approved', decided_at = now(), decided_by = admin_id
  WHERE request_id = req;
  UPDATE research_access_requests
     SET status = 'approved', reviewed_at = now(), reviewed_by = admin_id,
         granted_scopes = ARRAY['ecosystems:read', 'mpas:read', 'ordinances:read'],
         claim_lifetime_days = 1, token_lifetime_days = 3
   WHERE request_id = req;

  -- Requested data is immutable after the decision.
  rejected := false;
  BEGIN
    UPDATE research_access_request_items SET target_mode = 'all' WHERE request_item_id = item_sel;
  EXCEPTION WHEN restrict_violation OR check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'requested mode must be immutable'; END IF;

  INSERT INTO research_access_grants (request_id, created_by, researcher_confirmation)
  VALUES (req, admin_id, 'pending') RETURNING grant_id INTO g;

  -- An assisted item can never become an all-targets grant.
  rejected := false;
  BEGIN
    INSERT INTO research_access_grant_items (grant_id, scope, target_kind, target_mode, source_request_item_id)
    VALUES (g, 'ordinances:read', 'ordinance', 'all', item_asst);
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'assisted must not become all'; END IF;

  -- Selected item: narrowed to A only (subset), never widened.
  INSERT INTO research_access_grant_items (grant_id, scope, target_kind, target_mode, source_request_item_id)
  VALUES (g, 'mpas:read', 'mpa', 'selected', item_sel) RETURNING grant_item_id INTO gi;
  INSERT INTO research_access_grant_item_targets (grant_item_id, target_kind, mpa_id, origin, source_request_target_id)
  VALUES (gi, 'mpa', mpa_a, 'researcher', rt_a);
  rejected := false;
  BEGIN
    INSERT INTO research_access_grant_item_targets (grant_item_id, target_kind, mpa_id, origin)
    VALUES (gi, 'mpa', mpa_b, 'admin_narrowed_all');
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'a selected item must not be widened by Admin targets'; END IF;

  INSERT INTO research_access_grant_items (grant_id, scope, target_kind, target_mode, source_request_item_id)
  VALUES (g, 'ordinances:read', 'ordinance', 'selected', item_asst) RETURNING grant_item_id INTO gi;
  INSERT INTO research_access_grant_item_targets (grant_item_id, target_kind, ordinance_id, origin, source_request_target_id)
  VALUES (gi, 'ordinance', ord_x, 'admin_resolution', rt_match);
  INSERT INTO research_access_grant_items (grant_id, scope, target_kind, target_mode, source_request_item_id)
  VALUES (g, 'ecosystems:read', 'mpa', 'all', item_all);
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;

  -- No credential before the researcher confirms the Admin match.
  rejected := false;
  BEGIN
    INSERT INTO research_api_clients (name, organization, contact_email, purpose, token_prefix, token_hash, scopes, created_by, grant_id)
    VALUES ('V016', 'Org', 'v016@example.invalid', 'validation', '0123456789ab', repeat('a', 64),
            ARRAY['mpas:read'], admin_id, g);
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'credential must not be issued before confirmation'; END IF;

  UPDATE research_access_grants SET researcher_confirmation = 'accepted', researcher_responded_at = now() WHERE grant_id = g;
  INSERT INTO research_api_clients (name, organization, contact_email, purpose, token_prefix, token_hash, scopes, created_by, grant_id)
  VALUES ('V016', 'Org', 'v016@example.invalid', 'validation', '0123456789ab', repeat('a', 64),
          ARRAY['mpas:read', 'ordinances:read'], admin_id, g);

  -- Credential scopes cannot exceed the grant; confirmation is final.
  rejected := false;
  BEGIN
    INSERT INTO research_api_clients (name, organization, contact_email, purpose, token_prefix, token_hash, scopes, created_by, grant_id)
    VALUES ('V016', 'Org', 'v016@example.invalid', 'validation', 'ba9876543210', repeat('b', 64),
            ARRAY['spatial:read'], admin_id, g);
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'credential scopes must be within the grant'; END IF;
  rejected := false;
  BEGIN
    UPDATE research_access_grants SET researcher_confirmation = 'pending', researcher_responded_at = NULL WHERE grant_id = g;
  EXCEPTION WHEN restrict_violation OR check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'researcher confirmation must be final'; END IF;

  RAISE NOTICE 'Migration 016 behavioural checks passed';
END $$;

ROLLBACK;
