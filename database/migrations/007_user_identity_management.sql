-- Phase 12I: backend-authoritative profiles and account management.
-- Existing identities and password hashes are preserved.

BEGIN;

DO $$
DECLARE
  duplicate_group_count bigint;
BEGIN
  SELECT count(*) INTO duplicate_group_count
  FROM (
    SELECT lower(email)
    FROM users
    GROUP BY lower(email)
    HAVING count(*) > 1
  ) AS duplicate_groups;

  IF duplicate_group_count > 0 THEN
    RAISE EXCEPTION
      'Cannot enforce case-insensitive email uniqueness: % duplicate groups exist',
      duplicate_group_count;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower_unique
  ON users (LOWER(email));

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;

COMMIT;
