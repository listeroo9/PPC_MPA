-- Phase R1: Research Data Access API credential foundation.
--
-- Research API clients are external, read-only API credentials. They are NOT
-- dashboard users: no row is added to roles/users, and clients never use the
-- login, MFA, or JWT refresh-session flows.
--
-- Credentials have the form  ppcr_<token_prefix>_<secret>.  Only the public
-- prefix and a keyed HMAC-SHA256 digest of the full token are stored; the
-- plaintext token is shown once at issue time and is never persisted.

BEGIN;

CREATE TABLE IF NOT EXISTS research_api_clients (
  research_client_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(200) NOT NULL,
  organization varchar(255) NOT NULL,
  contact_email varchar(320) NOT NULL,
  purpose text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'active',
  token_prefix varchar(16) NOT NULL,
  token_hash char(64) NOT NULL,
  scopes text[] NOT NULL,
  created_by uuid NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(user_id) ON DELETE RESTRICT,
  revocation_reason text,
  rotated_from_client_id uuid REFERENCES research_api_clients(research_client_id) ON DELETE RESTRICT,
  CONSTRAINT uq_research_api_clients_token_prefix UNIQUE (token_prefix),
  CONSTRAINT uq_research_api_clients_token_hash UNIQUE (token_hash),
  CONSTRAINT ck_research_api_clients_status
    CHECK (status IN ('active', 'revoked')),
  CONSTRAINT ck_research_api_clients_token_prefix_format
    CHECK (token_prefix ~ '^[0-9a-f]{12}$'),
  CONSTRAINT ck_research_api_clients_token_hash_format
    CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT ck_research_api_clients_scopes_allowed
    CHECK (
      cardinality(scopes) >= 1
      AND array_position(scopes, NULL) IS NULL
      AND scopes <@ ARRAY[
        'mpas:read',
        'spatial:read',
        'ordinances:read',
        'ecosystems:read',
        'effectiveness:read'
      ]::text[]
    ),
  CONSTRAINT ck_research_api_clients_revocation_consistency
    CHECK (
      (status = 'active' AND revoked_at IS NULL AND revoked_by IS NULL AND revocation_reason IS NULL)
      OR (status = 'revoked' AND revoked_at IS NOT NULL)
    ),
  CONSTRAINT ck_research_api_clients_expiry_after_creation
    CHECK (expires_at IS NULL OR expires_at > created_at),
  CONSTRAINT ck_research_api_clients_required_text
    CHECK (
      btrim(name) <> ''
      AND btrim(organization) <> ''
      AND btrim(contact_email) <> ''
      AND btrim(purpose) <> ''
    ),
  CONSTRAINT ck_research_api_clients_not_self_rotated
    CHECK (rotated_from_client_id IS NULL OR rotated_from_client_id <> research_client_id)
);

CREATE INDEX IF NOT EXISTS idx_research_api_clients_status
  ON research_api_clients (status, expires_at);
CREATE INDEX IF NOT EXISTS idx_research_api_clients_created_by
  ON research_api_clients (created_by);

COMMENT ON TABLE research_api_clients IS
  'Admin-issued, read-only, scoped Research API credentials for external clients. Not dashboard users.';
COMMENT ON COLUMN research_api_clients.token_prefix IS
  'Public lookup prefix embedded in ppcr_<prefix>_<secret>; safe to display.';
COMMENT ON COLUMN research_api_clients.token_hash IS
  'Hex HMAC-SHA256 of the full token under a server-side key. The plaintext token is never stored.';
COMMENT ON COLUMN research_api_clients.status IS
  'active or revoked. Expiry is evaluated from expires_at at request time.';

CREATE TABLE IF NOT EXISTS research_api_access_logs (
  access_log_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  research_client_id uuid NOT NULL REFERENCES research_api_clients(research_client_id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT now(),
  method varchar(10) NOT NULL,
  path varchar(2048) NOT NULL,
  status_code smallint NOT NULL,
  scope varchar(64),
  result_count integer,
  ip_address inet,
  user_agent varchar(512),
  CONSTRAINT ck_research_api_access_logs_method
    CHECK (method ~ '^[A-Z]{1,10}$'),
  CONSTRAINT ck_research_api_access_logs_status_code
    CHECK (status_code BETWEEN 100 AND 599),
  CONSTRAINT ck_research_api_access_logs_result_count
    CHECK (result_count IS NULL OR result_count >= 0),
  CONSTRAINT ck_research_api_access_logs_scope
    CHECK (
      scope IS NULL
      OR scope IN (
        'mpas:read',
        'spatial:read',
        'ordinances:read',
        'ecosystems:read',
        'effectiveness:read'
      )
    ),
  CONSTRAINT ck_research_api_access_logs_path_has_no_query
    CHECK (position('?' IN path) = 0)
);

CREATE INDEX IF NOT EXISTS idx_research_api_access_logs_client_time
  ON research_api_access_logs (research_client_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_research_api_access_logs_time
  ON research_api_access_logs (requested_at DESC);

COMMENT ON TABLE research_api_access_logs IS
  'Per-request Research API access metadata. Never stores credentials, Authorization headers, token hashes, or query strings.';

COMMIT;
