-- Phase 2C-B: Researcher API dataset + target grants (migration 016).
--
-- Adds a two-dimensional access model on top of 011/012/014:
--   Dimension A  the dataset (one existing research scope per item)
--   Dimension B  the target records of that dataset (target_mode + explicit ids)
--
-- REQUESTED access (research_access_request_items / _targets) is stored apart
-- from APPROVED access (research_access_grants / _grant_items / _grant_item_targets).
-- A request never authorizes anything; only a grant does, and a credential
-- (research_api_clients.grant_id) only ever points at a grant.
--
-- Target modes
--   selected  researcher picked >= 1 explicit record; approval may only narrow.
--   assisted  researcher described the records (and may also pick some); an Admin
--             may add matching records (origin = admin_resolution). Those matches
--             make the grant 'pending' researcher confirmation, and no credential
--             can reference a grant whose confirmation is pending or declined.
--   all       every record currently eligible for the dataset (live eligibility,
--             evaluated per API request). Approval may keep 'all' or narrow it to
--             explicit records (origin = admin_narrowed_all). Only an 'all' request
--             item can produce an 'all' grant item.
--
-- Existing credentials keep exactly their current access: the backfill turns
-- every historical dataset scope into an explicit 'all' item (see section 5).
--
-- Enforcement split
--   SQL (this file): dataset<->target-kind pairing, one item per dataset, one
--     grant item per request item, target provenance, subset-of-request rules,
--     no widening on UPDATE, confirmation gating of credentials, and (deferred)
--     non-empty 'selected' target sets.
--   Service layer (backend/apps/research): request status <-> item decision
--     consistency, per-item target limits, target eligibility at request/review
--     time, and keeping the legacy scope arrays in sync. Those are re-checked by
--     016_research_access_targets_validation.sql.
--
-- Shape: ONE transaction. If any step (including the backfill invariants) fails,
-- nothing from this migration persists. Idempotent: re-running after success is
-- a no-op (IF NOT EXISTS / duplicate_object guards; backfill only fills gaps).
-- Requires: base schema, 011, 012, 014 (scope allowlist incl. incident-stats:read).

BEGIN;

-- ------------------------------------------------------------- 0. preconditions
DO $$
BEGIN
  IF to_regclass(current_schema() || '.research_api_clients') IS NULL
     OR to_regclass(current_schema() || '.research_api_access_logs') IS NULL THEN
    RAISE EXCEPTION 'Migration 016 requires migration 011 (research_api_clients, research_api_access_logs)';
  END IF;
  IF to_regclass(current_schema() || '.research_access_requests') IS NULL
     OR to_regclass(current_schema() || '.research_api_claims') IS NULL THEN
    RAISE EXCEPTION 'Migration 016 requires migration 012 (research_access_requests, research_api_claims)';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ck_research_api_clients_scopes_allowed'
      AND pg_get_constraintdef(oid) LIKE '%incident-stats:read%'
  ) THEN
    RAISE EXCEPTION 'Migration 016 requires migration 014 (incident-stats:read scope)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'gen_random_uuid') THEN
    RAISE EXCEPTION 'Migration 016 requires gen_random_uuid()';
  END IF;
END $$;

-- ------------------------------------------- 1. research_access_requests columns
ALTER TABLE research_access_requests
  ADD COLUMN IF NOT EXISTS requested_token_lifetime_days smallint,
  ADD COLUMN IF NOT EXISTS status_prefix varchar(16),
  ADD COLUMN IF NOT EXISTS status_hash char(64);

DO $$
BEGIN
  ALTER TABLE research_access_requests ADD CONSTRAINT ck_research_access_requests_requested_lifetime_range
    CHECK (requested_token_lifetime_days IS NULL OR requested_token_lifetime_days BETWEEN 1 AND 90);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER TABLE research_access_requests ADD CONSTRAINT ck_research_access_requests_status_secret_pair
    CHECK ((status_prefix IS NULL) = (status_hash IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER TABLE research_access_requests ADD CONSTRAINT ck_research_access_requests_status_prefix_format
    CHECK (status_prefix IS NULL OR status_prefix ~ '^[0-9a-f]{12}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER TABLE research_access_requests ADD CONSTRAINT ck_research_access_requests_status_hash_format
    CHECK (status_hash IS NULL OR status_hash ~ '^[0-9a-f]{64}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_research_access_requests_status_prefix
  ON research_access_requests (status_prefix) WHERE status_prefix IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_research_access_requests_status_hash
  ON research_access_requests (status_hash) WHERE status_hash IS NOT NULL;

-- ---------------------------------------------------------- 2. requested access
CREATE TABLE IF NOT EXISTS research_access_request_items (
  request_item_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES research_access_requests(request_id) ON DELETE RESTRICT,
  scope varchar(64) NOT NULL,
  target_kind varchar(16) NOT NULL,
  target_mode varchar(16) NOT NULL,
  assisted_description text,
  decision varchar(16) NOT NULL DEFAULT 'pending',
  decided_at timestamptz,
  decided_by uuid REFERENCES users(user_id) ON DELETE RESTRICT,
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_research_access_request_items_scope UNIQUE (request_id, scope),
  CONSTRAINT uq_research_access_request_items_id_kind UNIQUE (request_item_id, target_kind),
  CONSTRAINT uq_research_access_request_items_id_scope UNIQUE (request_item_id, scope),
  CONSTRAINT ck_research_access_request_items_scope_kind CHECK (
    (scope = 'ordinances:read' AND target_kind = 'ordinance')
    OR (scope IN ('mpas:read', 'spatial:read', 'ecosystems:read', 'effectiveness:read', 'incident-stats:read')
        AND target_kind = 'mpa')
  ),
  CONSTRAINT ck_research_access_request_items_mode
    CHECK (target_mode IN ('selected', 'assisted', 'all')),
  CONSTRAINT ck_research_access_request_items_assisted_description CHECK (
    (target_mode = 'assisted' AND assisted_description IS NOT NULL
      AND btrim(assisted_description) <> '' AND char_length(assisted_description) <= 1000)
    OR (target_mode <> 'assisted' AND assisted_description IS NULL)
  ),
  CONSTRAINT ck_research_access_request_items_resolution_note CHECK (
    resolution_note IS NULL
    OR (target_mode = 'assisted' AND btrim(resolution_note) <> '' AND char_length(resolution_note) <= 2000)
  ),
  CONSTRAINT ck_research_access_request_items_decision
    CHECK (decision IN ('pending', 'approved', 'rejected')),
  CONSTRAINT ck_research_access_request_items_decision_consistency CHECK (
    (decision = 'pending' AND decided_at IS NULL AND decided_by IS NULL)
    OR (decision <> 'pending' AND decided_at IS NOT NULL AND decided_by IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_research_access_request_items_decided_by
  ON research_access_request_items (decided_by) WHERE decided_by IS NOT NULL;

CREATE TABLE IF NOT EXISTS research_access_request_item_targets (
  request_item_target_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_item_id uuid NOT NULL,
  target_kind varchar(16) NOT NULL,
  mpa_id uuid REFERENCES mpas(mpa_id) ON DELETE RESTRICT,
  ordinance_id uuid REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  origin varchar(24) NOT NULL,
  resolved_by uuid REFERENCES users(user_id) ON DELETE RESTRICT,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_research_access_request_item_targets_item_kind
    FOREIGN KEY (request_item_id, target_kind)
    REFERENCES research_access_request_items (request_item_id, target_kind) ON DELETE RESTRICT,
  CONSTRAINT ck_research_access_request_item_targets_kind CHECK (
    (target_kind = 'mpa' AND mpa_id IS NOT NULL AND ordinance_id IS NULL)
    OR (target_kind = 'ordinance' AND ordinance_id IS NOT NULL AND mpa_id IS NULL)
  ),
  CONSTRAINT ck_research_access_request_item_targets_origin
    CHECK (origin IN ('researcher', 'admin_resolution')),
  CONSTRAINT ck_research_access_request_item_targets_provenance CHECK (
    (origin = 'researcher' AND resolved_by IS NULL AND resolved_at IS NULL)
    OR (origin = 'admin_resolution' AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL)
  ),
  CONSTRAINT uq_research_access_request_item_targets_mpa UNIQUE (request_item_id, mpa_id),
  CONSTRAINT uq_research_access_request_item_targets_ordinance UNIQUE (request_item_id, ordinance_id),
  CONSTRAINT uq_research_access_request_item_targets_id_item UNIQUE (request_item_target_id, request_item_id)
);

CREATE INDEX IF NOT EXISTS idx_research_access_request_item_targets_mpa
  ON research_access_request_item_targets (mpa_id) WHERE mpa_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_research_access_request_item_targets_ordinance
  ON research_access_request_item_targets (ordinance_id) WHERE ordinance_id IS NOT NULL;

-- ----------------------------------------------------------- 3. approved access
CREATE TABLE IF NOT EXISTS research_access_grants (
  grant_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid REFERENCES research_access_requests(request_id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  researcher_confirmation varchar(16) NOT NULL DEFAULT 'not_required',
  researcher_responded_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(user_id) ON DELETE RESTRICT,
  revocation_reason text,
  CONSTRAINT uq_research_access_grants_request UNIQUE (request_id),
  CONSTRAINT ck_research_access_grants_confirmation
    CHECK (researcher_confirmation IN ('not_required', 'pending', 'accepted', 'declined')),
  CONSTRAINT ck_research_access_grants_confirmation_timestamp CHECK (
    (researcher_confirmation IN ('accepted', 'declined')) = (researcher_responded_at IS NOT NULL)
  ),
  -- A direct Admin-issued grant has no researcher request to confirm.
  CONSTRAINT ck_research_access_grants_direct_no_confirmation
    CHECK (request_id IS NOT NULL OR researcher_confirmation = 'not_required'),
  -- Declining the matched targets always ends the grant.
  CONSTRAINT ck_research_access_grants_declined_revoked
    CHECK (researcher_confirmation <> 'declined' OR revoked_at IS NOT NULL),
  -- revoked_by may be NULL only when the researcher (not an Admin) declined.
  CONSTRAINT ck_research_access_grants_revocation_consistency CHECK (
    (revoked_at IS NULL AND revoked_by IS NULL AND revocation_reason IS NULL)
    OR (revoked_at IS NOT NULL AND revocation_reason IS NOT NULL AND btrim(revocation_reason) <> ''
        AND (revoked_by IS NOT NULL OR researcher_confirmation = 'declined'))
  )
);

CREATE INDEX IF NOT EXISTS idx_research_access_grants_created_by
  ON research_access_grants (created_by);

CREATE TABLE IF NOT EXISTS research_access_grant_items (
  grant_item_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id uuid NOT NULL REFERENCES research_access_grants(grant_id) ON DELETE RESTRICT,
  scope varchar(64) NOT NULL,
  target_kind varchar(16) NOT NULL,
  target_mode varchar(16) NOT NULL,
  source_request_item_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(user_id) ON DELETE RESTRICT,
  revocation_reason text,
  -- MATCH SIMPLE: checked only when source_request_item_id is set; then the
  -- grant item's dataset must equal the request item's dataset.
  CONSTRAINT fk_research_access_grant_items_source_scope
    FOREIGN KEY (source_request_item_id, scope)
    REFERENCES research_access_request_items (request_item_id, scope) ON DELETE RESTRICT,
  CONSTRAINT uq_research_access_grant_items_scope UNIQUE (grant_id, scope),
  CONSTRAINT uq_research_access_grant_items_id_kind UNIQUE (grant_item_id, target_kind),
  CONSTRAINT uq_research_access_grant_items_source UNIQUE (source_request_item_id),
  CONSTRAINT ck_research_access_grant_items_scope_kind CHECK (
    (scope = 'ordinances:read' AND target_kind = 'ordinance')
    OR (scope IN ('mpas:read', 'spatial:read', 'ecosystems:read', 'effectiveness:read', 'incident-stats:read')
        AND target_kind = 'mpa')
  ),
  -- A grant never stores 'assisted': an approved assisted item becomes an
  -- explicit 'selected' grant item.
  CONSTRAINT ck_research_access_grant_items_mode CHECK (target_mode IN ('selected', 'all')),
  CONSTRAINT ck_research_access_grant_items_revocation_consistency CHECK (
    (revoked_at IS NULL AND revoked_by IS NULL AND revocation_reason IS NULL)
    OR (revoked_at IS NOT NULL AND revoked_by IS NOT NULL
        AND revocation_reason IS NOT NULL AND btrim(revocation_reason) <> '')
  )
);

CREATE TABLE IF NOT EXISTS research_access_grant_item_targets (
  grant_item_target_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_item_id uuid NOT NULL,
  target_kind varchar(16) NOT NULL,
  mpa_id uuid REFERENCES mpas(mpa_id) ON DELETE RESTRICT,
  ordinance_id uuid REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  origin varchar(24) NOT NULL,
  source_request_target_id uuid
    REFERENCES research_access_request_item_targets (request_item_target_id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_research_access_grant_item_targets_item_kind
    FOREIGN KEY (grant_item_id, target_kind)
    REFERENCES research_access_grant_items (grant_item_id, target_kind) ON DELETE RESTRICT,
  CONSTRAINT ck_research_access_grant_item_targets_kind CHECK (
    (target_kind = 'mpa' AND mpa_id IS NOT NULL AND ordinance_id IS NULL)
    OR (target_kind = 'ordinance' AND ordinance_id IS NOT NULL AND mpa_id IS NULL)
  ),
  CONSTRAINT ck_research_access_grant_item_targets_origin
    CHECK (origin IN ('researcher', 'admin_resolution', 'admin_narrowed_all', 'admin_issued')),
  -- Targets copied from the request keep a link to the exact requested row.
  CONSTRAINT ck_research_access_grant_item_targets_source_link CHECK (
    (origin IN ('researcher', 'admin_resolution')) = (source_request_target_id IS NOT NULL)
  ),
  CONSTRAINT uq_research_access_grant_item_targets_mpa UNIQUE (grant_item_id, mpa_id),
  CONSTRAINT uq_research_access_grant_item_targets_ordinance UNIQUE (grant_item_id, ordinance_id),
  CONSTRAINT uq_research_access_grant_item_targets_source UNIQUE (grant_item_id, source_request_target_id)
);

CREATE INDEX IF NOT EXISTS idx_research_access_grant_item_targets_mpa
  ON research_access_grant_item_targets (mpa_id) WHERE mpa_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_research_access_grant_item_targets_ordinance
  ON research_access_grant_item_targets (ordinance_id) WHERE ordinance_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_research_access_grant_item_targets_source
  ON research_access_grant_item_targets (source_request_target_id) WHERE source_request_target_id IS NOT NULL;

-- ------------------------------------------ 4. credential + access-log columns
ALTER TABLE research_api_clients
  ADD COLUMN IF NOT EXISTS grant_id uuid;
DO $$
BEGIN
  ALTER TABLE research_api_clients ADD CONSTRAINT fk_research_api_clients_grant
    FOREIGN KEY (grant_id) REFERENCES research_access_grants (grant_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
CREATE INDEX IF NOT EXISTS idx_research_api_clients_grant ON research_api_clients (grant_id);

ALTER TABLE research_api_access_logs
  ADD COLUMN IF NOT EXISTS grant_item_id uuid,
  ADD COLUMN IF NOT EXISTS target_filter_id uuid;
DO $$
BEGIN
  ALTER TABLE research_api_access_logs ADD CONSTRAINT fk_research_api_access_logs_grant_item
    FOREIGN KEY (grant_item_id) REFERENCES research_access_grant_items (grant_item_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
CREATE INDEX IF NOT EXISTS idx_research_api_access_logs_grant_item
  ON research_api_access_logs (grant_item_id) WHERE grant_item_id IS NOT NULL;

-- ------------------------------------------------- 5. backfill (gaps only)
-- Runs BEFORE the guard triggers in section 6 exist (it writes historical,
-- already-decided rows). Every historical dataset scope becomes an explicit
-- 'all' item, so no credential gains or loses access.
-- >>> 016 BACKFILL BEGIN
DO $$
DECLARE
  root record;
  new_grant uuid;
  problem text;
BEGIN
  -- 5a. Request items: one 'all' item per requested scope. Decision mirrors the
  --     request: approved iff the scope was granted (partial approvals keep
  --     their narrowing), rejected otherwise, pending while pending.
  INSERT INTO research_access_request_items
    (request_id, scope, target_kind, target_mode, decision, decided_at, decided_by, created_at)
  SELECT r.request_id, s.scope,
         CASE WHEN s.scope = 'ordinances:read' THEN 'ordinance' ELSE 'mpa' END,
         'all',
         CASE
           WHEN r.status = 'pending' THEN 'pending'
           WHEN r.status = 'approved' AND s.scope = ANY (r.granted_scopes) THEN 'approved'
           ELSE 'rejected'
         END,
         CASE WHEN r.status = 'pending' THEN NULL ELSE r.reviewed_at END,
         CASE WHEN r.status = 'pending' THEN NULL ELSE r.reviewed_by END,
         r.submitted_at
  FROM research_access_requests r
  CROSS JOIN LATERAL unnest(r.requested_scopes) AS s(scope)
  WHERE NOT EXISTS (SELECT 1 FROM research_access_request_items i WHERE i.request_id = r.request_id);

  -- 5b. One grant per approved request (claimed or not), created by the reviewer.
  INSERT INTO research_access_grants (request_id, created_by, created_at, researcher_confirmation)
  SELECT r.request_id, r.reviewed_by, r.reviewed_at, 'not_required'
  FROM research_access_requests r
  WHERE r.status = 'approved'
    AND NOT EXISTS (SELECT 1 FROM research_access_grants g WHERE g.request_id = r.request_id);

  INSERT INTO research_access_grant_items
    (grant_id, scope, target_kind, target_mode, source_request_item_id, created_at)
  SELECT g.grant_id, i.scope, i.target_kind, 'all', i.request_item_id, g.created_at
  FROM research_access_grants g
  JOIN research_access_request_items i ON i.request_id = g.request_id AND i.decision = 'approved'
  WHERE NOT EXISTS (SELECT 1 FROM research_access_grant_items gi WHERE gi.source_request_item_id = i.request_item_id);

  -- 5c. Credentials: walk each rotation chain from its root. A root redeemed
  --     from a claim uses that request's grant; any other root gets one direct
  --     grant (request_id NULL) whose 'all' items are the union of the chain's
  --     scopes. Effective access is later intersected with each client's own
  --     scopes, so the union never widens any single credential.
  FOR root IN
    SELECT c.research_client_id AS root_id, c.created_by, c.created_at, cl.request_id
    FROM research_api_clients c
    LEFT JOIN research_api_claims cl ON cl.research_client_id = c.research_client_id
    WHERE c.rotated_from_client_id IS NULL
    ORDER BY c.created_at, c.research_client_id
  LOOP
    IF NOT EXISTS (
      WITH RECURSIVE chain AS (
        SELECT research_client_id, grant_id FROM research_api_clients WHERE research_client_id = root.root_id
        UNION ALL
        SELECT c.research_client_id, c.grant_id FROM research_api_clients c
        JOIN chain ON c.rotated_from_client_id = chain.research_client_id
      )
      SELECT 1 FROM chain WHERE grant_id IS NULL
    ) THEN
      CONTINUE;
    END IF;

    IF root.request_id IS NOT NULL THEN
      SELECT grant_id INTO new_grant FROM research_access_grants WHERE request_id = root.request_id;
      IF new_grant IS NULL THEN
        RAISE EXCEPTION '016 backfill: claimed credential % has no grant for its request', root.root_id;
      END IF;
    ELSE
      INSERT INTO research_access_grants (created_by, created_at, researcher_confirmation)
      VALUES (root.created_by, root.created_at, 'not_required')
      RETURNING grant_id INTO new_grant;

      INSERT INTO research_access_grant_items (grant_id, scope, target_kind, target_mode, created_at)
      SELECT new_grant, s.scope,
             CASE WHEN s.scope = 'ordinances:read' THEN 'ordinance' ELSE 'mpa' END,
             'all', root.created_at
      FROM (
        WITH RECURSIVE chain AS (
          SELECT research_client_id, scopes FROM research_api_clients WHERE research_client_id = root.root_id
          UNION ALL
          SELECT c.research_client_id, c.scopes FROM research_api_clients c
          JOIN chain ON c.rotated_from_client_id = chain.research_client_id
        )
        SELECT DISTINCT unnest(scopes) AS scope FROM chain
      ) s;
    END IF;

    WITH RECURSIVE chain AS (
      SELECT research_client_id FROM research_api_clients WHERE research_client_id = root.root_id
      UNION ALL
      SELECT c.research_client_id FROM research_api_clients c
      JOIN chain ON c.rotated_from_client_id = chain.research_client_id
    )
    UPDATE research_api_clients c SET grant_id = new_grant
    FROM chain
    WHERE c.research_client_id = chain.research_client_id AND c.grant_id IS NULL;
  END LOOP;

  -- 5d. Invariants: abort the whole migration rather than change anyone's access.
  SELECT format('request %s: item scopes differ from requested_scopes', r.request_id) INTO problem
  FROM research_access_requests r
  WHERE NOT EXISTS (
    SELECT 1 FROM (SELECT array_agg(i.scope::text ORDER BY i.scope) AS scopes
                   FROM research_access_request_items i WHERE i.request_id = r.request_id) x
    WHERE x.scopes = (SELECT array_agg(s ORDER BY s) FROM unnest(r.requested_scopes) s)
  )
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '016 backfill invariant failed: %', problem; END IF;

  SELECT format('approved request %s: grant scopes differ from granted_scopes', r.request_id) INTO problem
  FROM research_access_requests r
  LEFT JOIN research_access_grants g ON g.request_id = r.request_id
  WHERE r.status = 'approved'
    AND (g.grant_id IS NULL OR (
      SELECT array_agg(gi.scope::text ORDER BY gi.scope) FROM research_access_grant_items gi WHERE gi.grant_id = g.grant_id
    ) IS DISTINCT FROM (SELECT array_agg(s ORDER BY s) FROM unnest(r.granted_scopes) s))
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '016 backfill invariant failed: %', problem; END IF;

  SELECT format('credential %s has no grant', research_client_id) INTO problem
  FROM research_api_clients WHERE grant_id IS NULL LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '016 backfill invariant failed: %', problem; END IF;

  SELECT format('credential %s has scopes outside its grant', c.research_client_id) INTO problem
  FROM research_api_clients c
  WHERE NOT (c.scopes <@ ARRAY(SELECT gi.scope::text FROM research_access_grant_items gi WHERE gi.grant_id = c.grant_id))
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '016 backfill invariant failed: %', problem; END IF;

  SELECT format('claimed credential %s is not on its request grant', cl.research_client_id) INTO problem
  FROM research_api_claims cl
  JOIN research_api_clients c ON c.research_client_id = cl.research_client_id
  JOIN research_access_grants g ON g.grant_id = c.grant_id
  WHERE g.request_id IS DISTINCT FROM cl.request_id
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '016 backfill invariant failed: %', problem; END IF;

  SELECT format('rotated credential %s does not share its predecessor grant', c.research_client_id) INTO problem
  FROM research_api_clients c
  JOIN research_api_clients p ON p.research_client_id = c.rotated_from_client_id
  WHERE c.grant_id IS DISTINCT FROM p.grant_id
  LIMIT 1;
  IF problem IS NOT NULL THEN RAISE EXCEPTION '016 backfill invariant failed: %', problem; END IF;
END $$;
-- <<< 016 BACKFILL END

ALTER TABLE research_api_clients ALTER COLUMN grant_id SET NOT NULL;

-- ------------------------------------------------- 6. guard triggers (immediate)
-- All raise SQLSTATE class 23 (integrity) so the application sees IntegrityError.
-- DELETE is never blocked here: removing a row can only narrow access, and the
-- ON DELETE RESTRICT foreign keys protect every referenced row.

CREATE OR REPLACE FUNCTION research_request_item_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  request_status varchar;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT status INTO request_status FROM research_access_requests WHERE request_id = NEW.request_id;
    IF request_status IS DISTINCT FROM 'pending' OR NEW.decision <> 'pending' THEN
      RAISE EXCEPTION 'Request items can only be added, undecided, to a pending access request'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.request_id IS DISTINCT FROM OLD.request_id
     OR NEW.scope IS DISTINCT FROM OLD.scope
     OR NEW.target_kind IS DISTINCT FROM OLD.target_kind
     OR NEW.target_mode IS DISTINCT FROM OLD.target_mode
     OR NEW.assisted_description IS DISTINCT FROM OLD.assisted_description
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'What a researcher requested cannot be changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.decision <> 'pending' AND (
       NEW.decision IS DISTINCT FROM OLD.decision
       OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NEW.decided_by IS DISTINCT FROM OLD.decided_by
       OR NEW.resolution_note IS DISTINCT FROM OLD.resolution_note) THEN
    RAISE EXCEPTION 'A decided request item is final'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_research_request_item_guard ON research_access_request_items;
CREATE TRIGGER trg_research_request_item_guard
  BEFORE INSERT OR UPDATE ON research_access_request_items
  FOR EACH ROW EXECUTE FUNCTION research_request_item_guard();

CREATE OR REPLACE FUNCTION research_request_target_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  item record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Requested targets are immutable'
      USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT i.target_mode, i.decision, r.status AS request_status
    INTO item
  FROM research_access_request_items i
  JOIN research_access_requests r ON r.request_id = i.request_id
  WHERE i.request_item_id = NEW.request_item_id;
  IF item.decision IS DISTINCT FROM 'pending' OR item.request_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Targets can only be added to an undecided item of a pending request'
      USING ERRCODE = 'check_violation';
  END IF;
  IF item.target_mode = 'all' THEN
    RAISE EXCEPTION 'An all-targets request item cannot list targets'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.origin = 'admin_resolution' AND item.target_mode <> 'assisted' THEN
    RAISE EXCEPTION 'Only an assisted request item can receive Admin-matched targets'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_research_request_target_guard ON research_access_request_item_targets;
CREATE TRIGGER trg_research_request_target_guard
  BEFORE INSERT OR UPDATE ON research_access_request_item_targets
  FOR EACH ROW EXECUTE FUNCTION research_request_target_guard();

CREATE OR REPLACE FUNCTION research_grant_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.request_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM research_access_requests WHERE request_id = NEW.request_id AND status = 'approved'
    ) THEN
      RAISE EXCEPTION 'A grant can only come from an approved access request'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.researcher_confirmation NOT IN ('not_required', 'pending') OR NEW.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'A new grant starts unconfirmed and unrevoked'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.request_id IS DISTINCT FROM OLD.request_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A grant''s origin cannot be changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.researcher_confirmation IS DISTINCT FROM OLD.researcher_confirmation
     AND NOT (OLD.researcher_confirmation = 'pending' AND NEW.researcher_confirmation IN ('accepted', 'declined')) THEN
    RAISE EXCEPTION 'Researcher confirmation can only move from pending to accepted or declined'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.researcher_responded_at IS NOT NULL
     AND NEW.researcher_responded_at IS DISTINCT FROM OLD.researcher_responded_at THEN
    RAISE EXCEPTION 'A researcher response is final'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (
       NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
       OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by
       OR NEW.revocation_reason IS DISTINCT FROM OLD.revocation_reason) THEN
    RAISE EXCEPTION 'A revoked grant cannot be restored or edited'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_research_grant_guard ON research_access_grants;
CREATE TRIGGER trg_research_grant_guard
  BEFORE INSERT OR UPDATE ON research_access_grants
  FOR EACH ROW EXECUTE FUNCTION research_grant_guard();

CREATE OR REPLACE FUNCTION research_grant_item_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent record;
  source record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.grant_id IS DISTINCT FROM OLD.grant_id
       OR NEW.scope IS DISTINCT FROM OLD.scope
       OR NEW.target_kind IS DISTINCT FROM OLD.target_kind
       OR NEW.target_mode IS DISTINCT FROM OLD.target_mode
       OR NEW.source_request_item_id IS DISTINCT FROM OLD.source_request_item_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'An approved grant item cannot be changed, only revoked'
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.revoked_at IS NOT NULL AND (
         NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
         OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by
         OR NEW.revocation_reason IS DISTINCT FROM OLD.revocation_reason) THEN
      RAISE EXCEPTION 'A revoked grant item cannot be restored or edited'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;

  SELECT request_id, revoked_at INTO parent FROM research_access_grants WHERE grant_id = NEW.grant_id;
  IF parent.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Items cannot be added to a revoked grant'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'A new grant item cannot start revoked'
      USING ERRCODE = 'check_violation';
  END IF;
  -- A grant's contents are frozen once any credential uses it, or (request grants)
  -- once any claim was issued for its request: approval writes the complete grant and
  -- issues the claim last, so an approved grant can never gain datasets afterwards,
  -- even before it is redeemed. Access can then only shrink, by revocation.
  IF EXISTS (SELECT 1 FROM research_api_clients WHERE grant_id = NEW.grant_id)
     OR EXISTS (
       SELECT 1 FROM research_access_grants g
       JOIN research_api_claims cl ON cl.request_id = g.request_id
       WHERE g.grant_id = NEW.grant_id
     ) THEN
    RAISE EXCEPTION 'An approved grant that was claimed or used cannot gain datasets'
      USING ERRCODE = 'check_violation';
  END IF;

  IF parent.request_id IS NULL THEN
    IF NEW.source_request_item_id IS NOT NULL THEN
      RAISE EXCEPTION 'A direct Admin grant has no request item'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.source_request_item_id IS NULL THEN
    RAISE EXCEPTION 'A request-based grant item must come from a request item (no unrequested datasets)'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT request_id, target_mode, decision INTO source
  FROM research_access_request_items WHERE request_item_id = NEW.source_request_item_id;
  IF source.request_id IS DISTINCT FROM parent.request_id THEN
    RAISE EXCEPTION 'A grant item must come from its own grant''s request'
      USING ERRCODE = 'check_violation';
  END IF;
  IF source.decision IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'Only an approved request item can be granted'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.target_mode = 'all' AND source.target_mode <> 'all' THEN
    RAISE EXCEPTION 'Only an all-targets request item can become an all-targets grant'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_research_grant_item_guard ON research_access_grant_items;
CREATE TRIGGER trg_research_grant_item_guard
  BEFORE INSERT OR UPDATE ON research_access_grant_items
  FOR EACH ROW EXECUTE FUNCTION research_grant_item_guard();

CREATE OR REPLACE FUNCTION research_grant_target_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  item record;
  requested record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Granted targets are immutable'
      USING ERRCODE = 'restrict_violation';
  END IF;

  SELECT gi.target_mode, gi.revoked_at, gi.source_request_item_id,
         g.request_id, g.researcher_confirmation, g.revoked_at AS grant_revoked_at,
         si.target_mode AS source_mode
    INTO item
  FROM research_access_grant_items gi
  JOIN research_access_grants g ON g.grant_id = gi.grant_id
  LEFT JOIN research_access_request_items si ON si.request_item_id = gi.source_request_item_id
  WHERE gi.grant_item_id = NEW.grant_item_id;

  IF item.target_mode <> 'selected' THEN
    RAISE EXCEPTION 'An all-targets grant item cannot list targets'
      USING ERRCODE = 'check_violation';
  END IF;
  IF item.revoked_at IS NOT NULL OR item.grant_revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Targets cannot be added to a revoked grant'
      USING ERRCODE = 'check_violation';
  END IF;
  -- Frozen once any credential uses the grant or any claim exists for its request:
  -- a narrowed-away or newly matched record can never be slipped into an approved grant.
  IF EXISTS (
    SELECT 1 FROM research_api_clients c
    JOIN research_access_grant_items gi ON gi.grant_id = c.grant_id
    WHERE gi.grant_item_id = NEW.grant_item_id
  ) OR EXISTS (
    SELECT 1 FROM research_access_grant_items gi
    JOIN research_access_grants g ON g.grant_id = gi.grant_id
    JOIN research_api_claims cl ON cl.request_id = g.request_id
    WHERE gi.grant_item_id = NEW.grant_item_id
  ) THEN
    RAISE EXCEPTION 'An approved grant that was claimed or used cannot gain targets'
      USING ERRCODE = 'check_violation';
  END IF;

  IF item.request_id IS NULL THEN
    IF NEW.origin <> 'admin_issued' THEN
      RAISE EXCEPTION 'Targets of a direct Admin grant must have origin admin_issued'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.origin = 'admin_issued' THEN
    RAISE EXCEPTION 'admin_issued targets belong only to direct Admin grants'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.origin = 'admin_narrowed_all' THEN
    IF item.source_mode IS DISTINCT FROM 'all' THEN
      RAISE EXCEPTION 'Only an all-targets request can be narrowed to Admin-chosen targets'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- origin researcher / admin_resolution: must be the exact requested row.
  SELECT request_item_id, origin, mpa_id, ordinance_id INTO requested
  FROM research_access_request_item_targets
  WHERE request_item_target_id = NEW.source_request_target_id;
  IF requested.request_item_id IS DISTINCT FROM item.source_request_item_id
     OR requested.origin IS DISTINCT FROM NEW.origin
     OR requested.mpa_id IS DISTINCT FROM NEW.mpa_id
     OR requested.ordinance_id IS DISTINCT FROM NEW.ordinance_id THEN
    RAISE EXCEPTION 'A granted target must be one the request contains (no widening)'
      USING ERRCODE = 'check_violation';
  END IF;
  -- Admin matches may only be attached while the researcher's confirmation is
  -- still outstanding, so everything accepted is exactly what was previewed.
  IF NEW.origin = 'admin_resolution' AND item.researcher_confirmation <> 'pending' THEN
    RAISE EXCEPTION 'Admin-matched targets can only be granted while researcher confirmation is pending'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_research_grant_target_guard ON research_access_grant_item_targets;
CREATE TRIGGER trg_research_grant_target_guard
  BEFORE INSERT OR UPDATE ON research_access_grant_item_targets
  FOR EACH ROW EXECUTE FUNCTION research_grant_target_guard();

CREATE OR REPLACE FUNCTION research_client_grant_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.grant_id IS NOT NULL AND NEW.grant_id IS DISTINCT FROM OLD.grant_id THEN
      RAISE EXCEPTION 'A credential''s grant cannot be changed'
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT (NEW.scopes <@ OLD.scopes) THEN
      RAISE EXCEPTION 'A credential''s scopes cannot be widened'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;

  SELECT researcher_confirmation, revoked_at INTO parent
  FROM research_access_grants WHERE grant_id = NEW.grant_id;
  IF parent.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'A credential cannot be issued on a revoked grant'
      USING ERRCODE = 'check_violation';
  END IF;
  IF parent.researcher_confirmation NOT IN ('not_required', 'accepted') THEN
    RAISE EXCEPTION 'A credential cannot be issued before the researcher confirms the matched targets'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (NEW.scopes <@ ARRAY(
    SELECT scope::text FROM research_access_grant_items
    WHERE grant_id = NEW.grant_id AND revoked_at IS NULL
  )) THEN
    RAISE EXCEPTION 'A credential''s scopes must be granted, unrevoked datasets of its grant'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_research_client_grant_guard ON research_api_clients;
CREATE TRIGGER trg_research_client_grant_guard
  BEFORE INSERT OR UPDATE OF grant_id, scopes ON research_api_clients
  FOR EACH ROW EXECUTE FUNCTION research_client_grant_guard();

-- -------------------------------------------- 7. deferred non-empty checks
-- Evaluated at COMMIT (or SET CONSTRAINTS ... IMMEDIATE), so an item and its
-- targets can be written in any order inside one transaction.

CREATE OR REPLACE FUNCTION research_request_item_targets_present()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  item_id uuid;
  item record;
BEGIN
  item_id := CASE WHEN TG_TABLE_NAME = 'research_access_request_items'
                  THEN NEW.request_item_id ELSE OLD.request_item_id END;
  SELECT target_mode, decision INTO item FROM research_access_request_items WHERE request_item_id = item_id;
  IF NOT FOUND THEN
    RETURN NULL;  -- the item itself was removed in this transaction
  END IF;
  IF item.target_mode = 'selected' AND NOT EXISTS (
    SELECT 1 FROM research_access_request_item_targets
    WHERE request_item_id = item_id AND origin = 'researcher'
  ) THEN
    RAISE EXCEPTION 'A selected request item needs at least one researcher-selected target'
      USING ERRCODE = 'check_violation';
  END IF;
  IF item.target_mode = 'assisted' AND item.decision = 'approved' AND NOT EXISTS (
    SELECT 1 FROM research_access_request_item_targets WHERE request_item_id = item_id
  ) THEN
    RAISE EXCEPTION 'An approved assisted request item needs at least one target'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_research_request_item_targets_present ON research_access_request_items;
CREATE CONSTRAINT TRIGGER trg_research_request_item_targets_present
  AFTER INSERT OR UPDATE ON research_access_request_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION research_request_item_targets_present();

DROP TRIGGER IF EXISTS trg_research_request_target_removed ON research_access_request_item_targets;
CREATE CONSTRAINT TRIGGER trg_research_request_target_removed
  AFTER DELETE ON research_access_request_item_targets
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION research_request_item_targets_present();

CREATE OR REPLACE FUNCTION research_grant_item_targets_present()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  item_id uuid;
  mode varchar;
BEGIN
  item_id := CASE WHEN TG_TABLE_NAME = 'research_access_grant_items'
                  THEN NEW.grant_item_id ELSE OLD.grant_item_id END;
  SELECT target_mode INTO mode FROM research_access_grant_items WHERE grant_item_id = item_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF mode = 'selected' AND NOT EXISTS (
    SELECT 1 FROM research_access_grant_item_targets WHERE grant_item_id = item_id
  ) THEN
    RAISE EXCEPTION 'A selected grant item needs at least one target'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_research_grant_item_targets_present ON research_access_grant_items;
CREATE CONSTRAINT TRIGGER trg_research_grant_item_targets_present
  AFTER INSERT ON research_access_grant_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION research_grant_item_targets_present();

DROP TRIGGER IF EXISTS trg_research_grant_target_removed ON research_access_grant_item_targets;
CREATE CONSTRAINT TRIGGER trg_research_grant_target_removed
  AFTER DELETE ON research_access_grant_item_targets
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION research_grant_item_targets_present();

-- ------------------------------------------------------------- 8. comments
COMMENT ON TABLE research_access_request_items IS
  'What a researcher REQUESTED: one dataset (scope) per item with its own target mode. Never an authorization.';
COMMENT ON COLUMN research_access_request_items.target_mode IS
  'selected = explicit researcher-picked records; assisted = researcher description (+ optional picks) that an Admin may match; all = every currently eligible record (live).';
COMMENT ON COLUMN research_access_request_items.assisted_description IS
  'Researcher''s own words describing the wanted records (assisted mode only). Internal; never published.';
COMMENT ON COLUMN research_access_request_items.resolution_note IS
  'Admin''s explanation of how the assisted description was matched to records. Internal.';
COMMENT ON TABLE research_access_request_item_targets IS
  'Requested target records. origin researcher = picked by the researcher; admin_resolution = matched by an Admin from an assisted description (needs researcher confirmation before any credential).';
COMMENT ON TABLE research_access_grants IS
  'APPROVED access. request_id NULL = direct Admin issue. Credentials reference a grant; rotation keeps the same grant.';
COMMENT ON COLUMN research_access_grants.researcher_confirmation IS
  'not_required, or pending -> accepted/declined when Admin-matched targets exist. No credential may reference a pending or declined grant.';
COMMENT ON TABLE research_access_grant_items IS
  'Approved dataset of a grant (one per scope) with selected targets or all (live eligibility). Only revoke columns may change.';
COMMENT ON TABLE research_access_grant_item_targets IS
  'Approved target records. origin: researcher / admin_resolution (copied from the request row), admin_narrowed_all (narrowing of an all request), admin_issued (direct grant).';
COMMENT ON COLUMN research_api_clients.grant_id IS
  'The grant this credential is authorized by. Immutable; rotation successors share it.';
COMMENT ON COLUMN research_api_access_logs.grant_item_id IS
  'Grant item that authorized the request (set by the enforcement layer from Phase 2C-C).';
COMMENT ON COLUMN research_access_requests.status_hash IS
  'Keyed digest of the one-time request-status code (Phase 2C-D). The plaintext code is never stored.';

COMMIT;
