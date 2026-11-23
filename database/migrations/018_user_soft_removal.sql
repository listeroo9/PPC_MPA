-- Migration 018: permanent account removal by soft deletion (users.deleted_at).
--
-- A removed account keeps its user_id, email, role and every historical reference (assessments, incidents, approvals,
-- MPA / ordinance / boundary authorship, audit logs, notifications, authority history). It is only marked removed, so
-- the foreign keys that reference users never have to cascade, null out or block.
--
-- SQL rules (the service layer also enforces them, but these are the backstop):
--   * a removed account can never be 'active'                (CHECK users_removed_not_active_chk)
--   * removal is permanent: deleted_at, status, role, email and password cannot be changed afterwards
--                                                            (trigger trg_users_removal_guard)
--   * the email stays reserved: users.email remains UNIQUE, so a historical identity is never silently reused
--
-- Additive and idempotent. No existing row changes (deleted_at is NULL for every current user), no table is rebuilt.
-- Requires: base schema (users) and set_updated_at().

BEGIN;

DO $$
BEGIN
  IF to_regclass(current_schema() || '.users') IS NULL THEN
    RAISE EXCEPTION 'Migration 018 requires the base schema (users)';
  END IF;
END $$;

ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_removed_not_active_chk' AND conrelid = 'users'::regclass
  ) THEN
    ALTER TABLE users ADD CONSTRAINT users_removed_not_active_chk CHECK (deleted_at IS NULL OR status <> 'active');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION users_removal_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.deleted_at IS NOT NULL AND (
       NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
    OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.role_id IS DISTINCT FROM OLD.role_id
    OR NEW.email IS DISTINCT FROM OLD.email
    OR NEW.password_hash IS DISTINCT FROM OLD.password_hash
  ) THEN
    RAISE EXCEPTION 'A removed account is permanent and cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_users_removal_guard ON users;
CREATE TRIGGER trg_users_removal_guard BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION users_removal_guard();

COMMIT;
