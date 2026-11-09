-- Phase R4A: Research access requests and one-time claims.
--
-- A researcher (no dashboard account) submits an access request. An Admin
-- approves or rejects it. Approval creates a one-time claim secret; redeeming it
-- exactly once creates the real research_api_clients credential, whose lifetime
-- starts at the claim. Researchers are NOT users: nothing here touches roles or
-- users except the reviewing Admin reference.
--
-- Requester email is UNVERIFIED, so no uniqueness is enforced on it (otherwise
-- anyone could block another person's email by submitting first).
-- Only the public claim prefix and a keyed HMAC-SHA256 digest of the claim
-- secret are stored; the plaintext claim secret is never persisted.

BEGIN;

CREATE TABLE IF NOT EXISTS research_access_requests (
  request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_name varchar(200) NOT NULL,
  requester_email varchar(320) NOT NULL,
  organization varchar(255),
  purpose text NOT NULL,
  requested_scopes text[] NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'pending',
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES users(user_id) ON DELETE RESTRICT,
  granted_scopes text[],
  claim_lifetime_days smallint,
  token_lifetime_days smallint,
  admin_note text,
  CONSTRAINT ck_research_access_requests_status
    CHECK (status IN ('pending', 'approved', 'rejected')),
  CONSTRAINT ck_research_access_requests_required_text
    CHECK (
      btrim(requester_name) <> ''
      AND btrim(requester_email) <> ''
      AND btrim(purpose) <> ''
    ),
  CONSTRAINT ck_research_access_requests_organization_optional
    CHECK (organization IS NULL OR btrim(organization) <> ''),
  CONSTRAINT ck_research_access_requests_requested_scopes
    CHECK (
      cardinality(requested_scopes) >= 1
      AND array_position(requested_scopes, NULL) IS NULL
      AND requested_scopes <@ ARRAY[
        'mpas:read',
        'spatial:read',
        'ordinances:read',
        'ecosystems:read',
        'effectiveness:read'
      ]::text[]
    ),
  CONSTRAINT ck_research_access_requests_granted_scopes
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
          'effectiveness:read'
        ]::text[]
      )
    ),
  -- Range bounds only; the exact presets live in code so they can change
  -- without a migration.
  CONSTRAINT ck_research_access_requests_claim_lifetime_range
    CHECK (claim_lifetime_days IS NULL OR claim_lifetime_days BETWEEN 1 AND 30),
  CONSTRAINT ck_research_access_requests_token_lifetime_range
    CHECK (token_lifetime_days IS NULL OR token_lifetime_days BETWEEN 1 AND 90),
  CONSTRAINT ck_research_access_requests_state_consistency
    CHECK (
      (
        status = 'pending'
        AND reviewed_at IS NULL
        AND reviewed_by IS NULL
        AND granted_scopes IS NULL
        AND claim_lifetime_days IS NULL
        AND token_lifetime_days IS NULL
      )
      OR (
        status = 'approved'
        AND reviewed_at IS NOT NULL
        AND reviewed_by IS NOT NULL
        AND granted_scopes IS NOT NULL
        AND claim_lifetime_days IS NOT NULL
        AND token_lifetime_days IS NOT NULL
      )
      OR (
        status = 'rejected'
        AND reviewed_at IS NOT NULL
        AND reviewed_by IS NOT NULL
        AND granted_scopes IS NULL
        AND claim_lifetime_days IS NULL
        AND token_lifetime_days IS NULL
        AND admin_note IS NOT NULL
        AND btrim(admin_note) <> ''
      )
    )
);

CREATE INDEX IF NOT EXISTS idx_research_access_requests_status
  ON research_access_requests (status, submitted_at DESC);
-- Admin lookup only: deliberately NOT unique (email is unverified).
CREATE INDEX IF NOT EXISTS idx_research_access_requests_email
  ON research_access_requests (lower(requester_email));
CREATE INDEX IF NOT EXISTS idx_research_access_requests_reviewed_by
  ON research_access_requests (reviewed_by);

COMMENT ON TABLE research_access_requests IS
  'Researcher access requests (no account). Admin approves/rejects; approval yields a one-time claim. Requester email is unverified.';
COMMENT ON COLUMN research_access_requests.requester_email IS
  'Unverified contact email supplied by the requester; never proof of identity and intentionally not unique.';
COMMENT ON COLUMN research_access_requests.token_lifetime_days IS
  'API token lifetime chosen by the Admin; the token expiry is computed from the moment the claim is redeemed.';

CREATE TABLE IF NOT EXISTS research_api_claims (
  claim_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES research_access_requests(request_id) ON DELETE RESTRICT,
  research_client_id uuid REFERENCES research_api_clients(research_client_id) ON DELETE RESTRICT,
  claim_prefix varchar(16) NOT NULL,
  claim_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  invalidated_at timestamptz,
  CONSTRAINT uq_research_api_claims_prefix UNIQUE (claim_prefix),
  CONSTRAINT uq_research_api_claims_hash UNIQUE (claim_hash),
  CONSTRAINT ck_research_api_claims_prefix_format
    CHECK (claim_prefix ~ '^[0-9a-f]{12}$'),
  CONSTRAINT ck_research_api_claims_hash_format
    CHECK (claim_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT ck_research_api_claims_expiry_after_creation
    CHECK (expires_at > created_at),
  CONSTRAINT ck_research_api_claims_claimed_consistency
    CHECK ((claimed_at IS NULL) = (research_client_id IS NULL)),
  CONSTRAINT ck_research_api_claims_claimed_within_window
    CHECK (claimed_at IS NULL OR claimed_at <= expires_at),
  CONSTRAINT ck_research_api_claims_invalidated_after_creation
    CHECK (invalidated_at IS NULL OR invalidated_at >= created_at),
  -- A redeemed claim is never invalidated and an invalidated one is never redeemed.
  CONSTRAINT ck_research_api_claims_claimed_xor_invalidated
    CHECK (NOT (claimed_at IS NOT NULL AND invalidated_at IS NOT NULL))
);

-- At most one redeemed claim per request: database backstop for "prevent reuse".
CREATE UNIQUE INDEX IF NOT EXISTS uq_research_api_claims_one_redeemed_per_request
  ON research_api_claims (request_id)
  WHERE claimed_at IS NOT NULL;

-- At most one live (unclaimed and not invalidated) claim per request: database
-- backstop for re-issue races. Re-issue must invalidate every older live claim,
-- including time-expired ones, before inserting the new claim.
CREATE UNIQUE INDEX IF NOT EXISTS uq_research_api_claims_one_live_per_request
  ON research_api_claims (request_id)
  WHERE claimed_at IS NULL AND invalidated_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_research_api_claims_client
  ON research_api_claims (research_client_id)
  WHERE research_client_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_research_api_claims_request
  ON research_api_claims (request_id, created_at DESC);

COMMENT ON TABLE research_api_claims IS
  'One-time claim secrets for approved research access requests. Stores only a prefix and a keyed digest; never the plaintext secret.';
COMMENT ON COLUMN research_api_claims.claim_hash IS
  'Hex HMAC-SHA256 of the full claim secret under a domain-separated server key. The plaintext claim secret is never stored.';
COMMENT ON COLUMN research_api_claims.invalidated_at IS
  'Set when an Admin re-issues the claim. A claim is redeemable only while claimed_at and invalidated_at are NULL and now < expires_at.';

COMMIT;
