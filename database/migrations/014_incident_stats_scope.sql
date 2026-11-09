-- Phase R8A: add the `incident-stats:read` Research scope to the scope allowlists.
--
-- The scope allowlist is enforced by CHECK constraints in four places (011, 012). This migration only
-- widens those allowlists by ONE read-only scope. No incident, MPA or any other domain data or schema is
-- touched, and every existing row stays valid (the new list is a strict superset of the old one).
-- Idempotent: a constraint that already lists the scope is left alone.
--
-- Constraints re-created:
--   research_api_clients.ck_research_api_clients_scopes_allowed          (011)
--   research_api_access_logs.ck_research_api_access_logs_scope           (011)
--   research_access_requests.ck_research_access_requests_requested_scopes (012)
--   research_access_requests.ck_research_access_requests_granted_scopes   (012, keeps granted <@ requested)

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ck_research_api_clients_scopes_allowed'
      AND conrelid = 'research_api_clients'::regclass
      AND pg_get_constraintdef(oid) LIKE '%incident-stats:read%'
  ) THEN
    ALTER TABLE research_api_clients DROP CONSTRAINT IF EXISTS ck_research_api_clients_scopes_allowed;
    ALTER TABLE research_api_clients
      ADD CONSTRAINT ck_research_api_clients_scopes_allowed
      CHECK (
        cardinality(scopes) >= 1
        AND array_position(scopes, NULL) IS NULL
        AND scopes <@ ARRAY[
          'mpas:read',
          'spatial:read',
          'ordinances:read',
          'ecosystems:read',
          'effectiveness:read',
          'incident-stats:read'
        ]::text[]
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ck_research_api_access_logs_scope'
      AND conrelid = 'research_api_access_logs'::regclass
      AND pg_get_constraintdef(oid) LIKE '%incident-stats:read%'
  ) THEN
    ALTER TABLE research_api_access_logs DROP CONSTRAINT IF EXISTS ck_research_api_access_logs_scope;
    ALTER TABLE research_api_access_logs
      ADD CONSTRAINT ck_research_api_access_logs_scope
      CHECK (
        scope IS NULL
        OR scope IN (
          'mpas:read',
          'spatial:read',
          'ordinances:read',
          'ecosystems:read',
          'effectiveness:read',
          'incident-stats:read'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ck_research_access_requests_requested_scopes'
      AND conrelid = 'research_access_requests'::regclass
      AND pg_get_constraintdef(oid) LIKE '%incident-stats:read%'
  ) THEN
    ALTER TABLE research_access_requests DROP CONSTRAINT IF EXISTS ck_research_access_requests_requested_scopes;
    ALTER TABLE research_access_requests
      ADD CONSTRAINT ck_research_access_requests_requested_scopes
      CHECK (
        cardinality(requested_scopes) >= 1
        AND array_position(requested_scopes, NULL) IS NULL
        AND requested_scopes <@ ARRAY[
          'mpas:read',
          'spatial:read',
          'ordinances:read',
          'ecosystems:read',
          'effectiveness:read',
          'incident-stats:read'
        ]::text[]
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ck_research_access_requests_granted_scopes'
      AND conrelid = 'research_access_requests'::regclass
      AND pg_get_constraintdef(oid) LIKE '%incident-stats:read%'
  ) THEN
    ALTER TABLE research_access_requests DROP CONSTRAINT IF EXISTS ck_research_access_requests_granted_scopes;
    ALTER TABLE research_access_requests
      ADD CONSTRAINT ck_research_access_requests_granted_scopes
      CHECK (
        granted_scopes IS NULL
        OR (
          cardinality(granted_scopes) >= 1
          AND array_position(granted_scopes, NULL) IS NULL
          AND granted_scopes <@ requested_scopes
          AND granted_scopes <@ ARRAY[
            'mpas:read',
            'spatial:read',
            'ordinances:read',
            'ecosystems:read',
            'effectiveness:read',
            'incident-stats:read'
          ]::text[]
        )
      );
  END IF;
END $$;

COMMIT;
