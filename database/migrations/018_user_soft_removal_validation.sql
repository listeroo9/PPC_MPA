-- Validation for 018_user_soft_removal.sql. Structure, then behaviour on throw-away fixtures. Everything runs in one
-- transaction that ends in ROLLBACK, so nothing persists. Run it on a test database or a scratch restore.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'deleted_at'
  ) THEN RAISE EXCEPTION 'users.deleted_at is missing'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_removed_not_active_chk' AND conrelid = 'users'::regclass) THEN
    RAISE EXCEPTION 'users_removed_not_active_chk is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_users_removal_guard' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'trg_users_removal_guard is missing';
  END IF;
END $$;

DO $$
DECLARE
  staff_role uuid; admin_role uuid; u uuid; mpa uuid; rejected boolean;
BEGIN
  SELECT role_id INTO staff_role FROM roles WHERE role_code = 'staff';
  SELECT role_id INTO admin_role FROM roles WHERE role_code = 'admin';
  INSERT INTO users (role_id, email, display_name, status)
    VALUES (staff_role, 'v018-' || gen_random_uuid() || '@example.invalid', 'V018 Staff', 'active') RETURNING user_id INTO u;
  INSERT INTO mpas (name, mpa_type, created_by) VALUES ('V018 MPA', 'marine sanctuary', u) RETURNING mpa_id INTO mpa;

  -- An active account cannot be marked removed without leaving 'active'.
  rejected := false;
  BEGIN
    UPDATE users SET deleted_at = now() WHERE user_id = u;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a removed account must not stay active'; END IF;

  -- Removal keeps the row and every historical reference.
  UPDATE users SET status = 'inactive', deleted_at = now(), password_hash = NULL WHERE user_id = u;
  IF NOT EXISTS (SELECT 1 FROM mpas WHERE mpa_id = mpa AND created_by = u) THEN
    RAISE EXCEPTION 'removal must preserve historical references';
  END IF;

  -- Removal is permanent.
  rejected := false;
  BEGIN UPDATE users SET deleted_at = NULL WHERE user_id = u;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'removal must not be undone'; END IF;
  rejected := false;
  BEGIN UPDATE users SET status = 'suspended' WHERE user_id = u;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a removed account must not change status'; END IF;
  rejected := false;
  BEGIN UPDATE users SET role_id = admin_role WHERE user_id = u;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a removed account must not change role'; END IF;
  rejected := false;
  BEGIN UPDATE users SET email = 'v018-changed@example.invalid' WHERE user_id = u;
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a removed account must not change email'; END IF;

  -- The email stays reserved.
  rejected := false;
  BEGIN
    INSERT INTO users (role_id, email, display_name) SELECT staff_role, email, 'Duplicate' FROM users WHERE user_id = u;
  EXCEPTION WHEN unique_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'a removed account email must stay reserved'; END IF;

  RAISE NOTICE 'Migration 018 behavioural checks passed';
END $$;

ROLLBACK;
