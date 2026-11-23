-- Phase 3E-1B: Protected Account Authority database foundation (migration 017).
--
-- Two SQL-owned tables:
--   protected_authority_holders  who holds (or held) protected authority, with step-up credential state
--   authority_requests           proposals, cosigns and waiting periods for add / transfer / revoke / recovery
--
-- This migration grants authority to NOBODY. It only creates structure and the rules below.
--
-- Enforcement split
--   SQL (this file)
--     * one non-revoked assignment per user; one live bootstrap-origin assignment
--     * assignments are append-only (no DELETE); a revoked row never changes again
--     * allowed status moves: pending_enrollment -> active | revoked, active -> revoked
--     * required columns per status (an active holder has an enrolled credential)
--     * a holder must be an ACTIVE Admin when assigned and while the assignment is not revoked
--       (enforced on both tables: holders guard + users guard)
--     * the final active holder cannot be removed (deferred check, serialized by an advisory lock)
--     * request states, immutable identity columns, distinct proposer / cosigner, target cannot cosign
--   Service layer (backend, later phases)
--     * TOTP verification, password re-entry, replay counter, lockout logic
--     * who may propose / cosign / accept; waiting periods; cosign is by an ACTIVE holder
--     * "usable" holder beyond status+role (for example must_change_password)
--     * lock ordering with the existing Admin user locks (users first, then this file's advisory lock)
--     * add-before-remove sequencing for transfer and recovery
--
-- Serialization: every rule that reads holder + user state takes ONE transaction-scoped advisory
-- lock (authority_serialize()). It is held to the end of the transaction, so a second transaction
-- re-evaluates after the first has committed (READ COMMITTED). TRUNCATE and superuser/owner
-- maintenance bypass row triggers by design and are out of scope.
--
-- Shape: ONE transaction; idempotent (IF NOT EXISTS / CREATE OR REPLACE / DROP TRIGGER IF EXISTS).
-- Requires: base schema (users, roles, set_updated_at(), gen_random_uuid()).

BEGIN;

DO $$
BEGIN
  IF to_regclass(current_schema() || '.users') IS NULL
     OR to_regclass(current_schema() || '.roles') IS NULL THEN
    RAISE EXCEPTION 'Migration 017 requires the base schema (users, roles)';
  END IF;
  IF to_regprocedure('set_updated_at()') IS NULL THEN
    RAISE EXCEPTION 'Migration 017 requires set_updated_at() from the base schema';
  END IF;
END $$;

-- ------------------------------------------------------------------ tables
CREATE TABLE IF NOT EXISTS protected_authority_holders (
  holder_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  status varchar(24) NOT NULL DEFAULT 'pending_enrollment',
  granted_how varchar(16) NOT NULL,
  granted_by uuid REFERENCES users(user_id) ON DELETE RESTRICT,
  granted_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(user_id) ON DELETE RESTRICT,
  revoke_reason text,
  -- Step-up credential state. Written by the TOTP phase; this migration adds structure only.
  totp_secret_enc bytea,
  totp_enrolled_at timestamptz,
  totp_last_counter bigint,
  failed_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_authority_holder_status
    CHECK (status IN ('pending_enrollment', 'active', 'revoked')),
  CONSTRAINT chk_authority_holder_granted_how
    CHECK (granted_how IN ('bootstrap', 'transfer', 'recovery')),
  CONSTRAINT chk_authority_holder_granted_by
    CHECK (granted_by IS NOT NULL OR granted_how IN ('bootstrap', 'recovery')),
  CONSTRAINT chk_authority_holder_failed_attempts CHECK (failed_attempts >= 0),
  CONSTRAINT chk_authority_holder_counter
    CHECK (totp_last_counter IS NULL OR totp_last_counter >= 0),
  CONSTRAINT chk_authority_holder_status_columns CHECK (
    (status = 'pending_enrollment' AND activated_at IS NULL AND revoked_at IS NULL)
    OR (status = 'active'
        AND activated_at IS NOT NULL
        AND totp_enrolled_at IS NOT NULL
        AND totp_secret_enc IS NOT NULL
        AND revoked_at IS NULL)
    OR (status = 'revoked'
        AND revoked_at IS NOT NULL
        AND revoke_reason IS NOT NULL
        AND length(btrim(revoke_reason)) > 0)
  )
);

CREATE TABLE IF NOT EXISTS authority_requests (
  request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind varchar(16) NOT NULL,
  subject_user_id uuid NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  proposed_by uuid REFERENCES users(user_id) ON DELETE RESTRICT,
  cosigned_by uuid REFERENCES users(user_id) ON DELETE RESTRICT,
  cosigned_at timestamptz,
  state varchar(16) NOT NULL DEFAULT 'proposed',
  reason text,
  not_before timestamptz,
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_authority_request_kind
    CHECK (kind IN ('add', 'revoke', 'transfer', 'recovery')),
  CONSTRAINT chk_authority_request_state
    CHECK (state IN ('proposed', 'accepted', 'cancelled', 'completed', 'expired')),
  -- Only an operator-started recovery has no proposing user.
  CONSTRAINT chk_authority_request_proposer
    CHECK (proposed_by IS NOT NULL OR kind = 'recovery'),
  CONSTRAINT chk_authority_request_distinct_cosigner
    CHECK (cosigned_by IS NULL OR cosigned_by IS DISTINCT FROM proposed_by),
  CONSTRAINT chk_authority_request_target_cannot_cosign
    CHECK (cosigned_by IS NULL OR cosigned_by <> subject_user_id),
  CONSTRAINT chk_authority_request_nominee_not_proposer
    CHECK (kind NOT IN ('add', 'transfer') OR proposed_by IS DISTINCT FROM subject_user_id),
  CONSTRAINT chk_authority_request_cosign_pair
    CHECK ((cosigned_by IS NULL) = (cosigned_at IS NULL)),
  CONSTRAINT chk_authority_request_window
    CHECK ((not_before IS NULL OR not_before <= expires_at) AND expires_at > created_at),
  CONSTRAINT chk_authority_request_decided
    CHECK (
      (state IN ('proposed', 'accepted') AND decided_at IS NULL)
      OR (state IN ('cancelled', 'completed', 'expired') AND decided_at IS NOT NULL)
    )
);

-- ------------------------------------------------------------------ indexes
-- One non-revoked assignment per user.
CREATE UNIQUE INDEX IF NOT EXISTS uq_authority_holder_live_user
  ON protected_authority_holders (user_id) WHERE status <> 'revoked';
-- At most one live bootstrap-origin assignment (a failed bootstrap is revoked before it is retried).
CREATE UNIQUE INDEX IF NOT EXISTS uq_authority_holder_live_bootstrap
  ON protected_authority_holders ((true)) WHERE granted_how = 'bootstrap' AND status <> 'revoked';
CREATE INDEX IF NOT EXISTS idx_authority_holder_status
  ON protected_authority_holders (status);
-- One open request per (kind, subject).
CREATE UNIQUE INDEX IF NOT EXISTS uq_authority_request_open
  ON authority_requests (kind, subject_user_id) WHERE state IN ('proposed', 'accepted');
CREATE INDEX IF NOT EXISTS idx_authority_request_state
  ON authority_requests (state, expires_at);

-- ------------------------------------------------------------------ serialization
-- One global transaction-scoped advisory lock for every rule that reads holder + user state.
CREATE OR REPLACE FUNCTION authority_serialize()
RETURNS void
LANGUAGE sql
AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('ppc_mpa.protected_authority', 0));
$$;

CREATE OR REPLACE FUNCTION authority_user_is_active_admin(candidate uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM users u JOIN roles r ON r.role_id = u.role_id
    WHERE u.user_id = candidate AND u.status = 'active' AND r.role_code = 'admin'
  );
$$;

-- ------------------------------------------------------------------ holder guard
CREATE OR REPLACE FUNCTION authority_holder_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Authority assignment history cannot be deleted'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    PERFORM authority_serialize();
    IF NEW.status <> 'pending_enrollment' THEN
      RAISE EXCEPTION 'A new authority assignment must start as pending_enrollment'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT authority_user_is_active_admin(NEW.user_id) THEN
      RAISE EXCEPTION 'An authority holder must be an active Admin'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF OLD.status = 'revoked' THEN
    RAISE EXCEPTION 'A revoked authority assignment cannot be changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.holder_id <> OLD.holder_id
     OR NEW.user_id <> OLD.user_id
     OR NEW.granted_how <> OLD.granted_how
     OR NEW.granted_at <> OLD.granted_at
     OR NEW.granted_by IS DISTINCT FROM OLD.granted_by THEN
    RAISE EXCEPTION 'Authority assignment identity and provenance are immutable'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT (
      (OLD.status = 'pending_enrollment' AND NEW.status IN ('active', 'revoked'))
      OR (OLD.status = 'active' AND NEW.status = 'revoked')
    ) THEN
      RAISE EXCEPTION 'Invalid authority status change % -> %', OLD.status, NEW.status
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'active' THEN
      PERFORM authority_serialize();
      IF NOT authority_user_is_active_admin(NEW.user_id) THEN
        RAISE EXCEPTION 'An authority holder must be an active Admin'
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_authority_holder_guard ON protected_authority_holders;
CREATE TRIGGER trg_authority_holder_guard
  BEFORE INSERT OR UPDATE OR DELETE ON protected_authority_holders
  FOR EACH ROW EXECUTE FUNCTION authority_holder_guard();

DROP TRIGGER IF EXISTS trg_authority_holder_updated_at ON protected_authority_holders;
CREATE TRIGGER trg_authority_holder_updated_at
  BEFORE UPDATE ON protected_authority_holders
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------------ last-holder protection
-- Deferred: a transaction may revoke one holder and activate its successor (add-before-remove),
-- but it may not COMMIT with no active holder. Fires only when an ACTIVE row leaves 'active', so
-- the initial bootstrap (pending only) and failed-bootstrap cleanup never trigger it.
CREATE OR REPLACE FUNCTION authority_last_holder_check()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM authority_serialize();
  -- Evaluated after the lock is held, so a concurrent transaction's committed change is visible.
  IF NOT EXISTS (SELECT 1 FROM protected_authority_holders WHERE status = 'active') THEN
    RAISE EXCEPTION 'The last active protected authority holder cannot be removed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_authority_last_holder ON protected_authority_holders;
CREATE CONSTRAINT TRIGGER trg_authority_last_holder
  AFTER UPDATE ON protected_authority_holders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (OLD.status = 'active' AND NEW.status IS DISTINCT FROM 'active')
  EXECUTE FUNCTION authority_last_holder_check();

-- ------------------------------------------------------------------ users guard
-- A user with a non-revoked assignment must stay an active Admin. Revoke the assignment first
-- (same transaction is fine). Account DELETE is already blocked by the RESTRICT foreign keys.
CREATE OR REPLACE FUNCTION authority_holder_user_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM authority_serialize();
  IF EXISTS (
    SELECT 1 FROM protected_authority_holders
    WHERE user_id = NEW.user_id AND status <> 'revoked'
  ) AND NOT authority_user_is_active_admin_after(NEW.status, NEW.role_id) THEN
    RAISE EXCEPTION 'A protected authority holder cannot be suspended, deactivated or demoted; revoke the assignment first'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION authority_user_is_active_admin_after(new_status user_status, new_role uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT new_status = 'active'
    AND EXISTS (SELECT 1 FROM roles WHERE role_id = new_role AND role_code = 'admin');
$$;

DROP TRIGGER IF EXISTS trg_authority_holder_user_guard ON users;
CREATE TRIGGER trg_authority_holder_user_guard
  BEFORE UPDATE OF status, role_id ON users
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.role_id IS DISTINCT FROM NEW.role_id)
  EXECUTE FUNCTION authority_holder_user_guard();

-- ------------------------------------------------------------------ request guard
CREATE OR REPLACE FUNCTION authority_request_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Authority request history cannot be deleted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'proposed' THEN
      RAISE EXCEPTION 'A new authority request must start as proposed'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.state IN ('cancelled', 'completed', 'expired') THEN
    RAISE EXCEPTION 'A finished authority request cannot be changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.request_id <> OLD.request_id
     OR NEW.kind <> OLD.kind
     OR NEW.subject_user_id <> OLD.subject_user_id
     OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by
     OR NEW.created_at <> OLD.created_at
     OR NEW.reason IS DISTINCT FROM OLD.reason THEN
    RAISE EXCEPTION 'Authority request identity is immutable'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.cosigned_by IS NOT NULL
     AND (NEW.cosigned_by IS DISTINCT FROM OLD.cosigned_by
          OR NEW.cosigned_at IS DISTINCT FROM OLD.cosigned_at) THEN
    RAISE EXCEPTION 'An authority request cosign cannot be changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.state <> OLD.state AND NOT (
    (OLD.state = 'proposed' AND NEW.state IN ('accepted', 'cancelled', 'completed', 'expired'))
    OR (OLD.state = 'accepted' AND NEW.state IN ('cancelled', 'completed', 'expired'))
  ) THEN
    RAISE EXCEPTION 'Invalid authority request state change % -> %', OLD.state, NEW.state
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_authority_request_guard ON authority_requests;
CREATE TRIGGER trg_authority_request_guard
  BEFORE INSERT OR UPDATE OR DELETE ON authority_requests
  FOR EACH ROW EXECUTE FUNCTION authority_request_guard();

DROP TRIGGER IF EXISTS trg_authority_request_updated_at ON authority_requests;
CREATE TRIGGER trg_authority_request_updated_at
  BEFORE UPDATE ON authority_requests
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------------ documentation
COMMENT ON TABLE protected_authority_holders IS
  'Protected Account Authority assignments. Append-only history: a row is pending_enrollment, active or revoked and is never deleted or resurrected. Authority is granted only by services/commands, never by this migration.';
COMMENT ON COLUMN protected_authority_holders.totp_secret_enc IS
  'Encrypted TOTP secret (written by the step-up phase). Never plaintext.';
COMMENT ON COLUMN protected_authority_holders.totp_last_counter IS
  'Last accepted TOTP time-step; a code is accepted only for a larger counter (replay protection).';
COMMENT ON COLUMN protected_authority_holders.failed_attempts IS
  'Step-up lockout state (logic is implemented in the service layer).';
COMMENT ON TABLE authority_requests IS
  'Proposals for adding, transferring or revoking authority, and operator-started recovery. Append-only; terminal states are immutable.';
COMMENT ON FUNCTION authority_serialize() IS
  'Transaction-scoped advisory lock shared by all holder/user authority rules. Services take it after the existing Admin user locks.';

COMMIT;
