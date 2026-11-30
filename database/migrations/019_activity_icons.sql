-- Migration 019: persistent custom activity icons.
--
-- A custom icon is stored in the database (metadata + a normalized PNG) and referenced by a rule as
-- ordinance_rules.icon_key = 'custom:<uuid>'. Bundled and legacy icon_key values are not touched and stay valid.
--
-- SQL rules (the service layer also enforces them, but these are the backstop):
--   * a custom key must identify an existing icon, and a referenced icon cannot be deleted
--     (generated column ordinance_rules.custom_icon_id + foreign key ON DELETE RESTRICT)
--   * a key that starts with 'custom:' must be well formed               (ordinance_rules_custom_icon_format_chk)
--   * a stored image, its identity and its creation data never change    (trigger trg_activity_icons_guard)
--   * at most 200 custom icons, also under concurrent inserts            (trigger trg_activity_icons_capacity)
--   * unique name per category (ignoring case) and unique image per category
--
-- Additive and idempotent, one transaction. Refuses to run (changing nothing) if an existing icon_key already uses the 'custom:'
-- prefix or the server is older than PostgreSQL 12. Adding the generated column REWRITES ordinance_rules under an exclusive lock:
-- short for a small table; lock_timeout makes it fail instead of queueing behind a long transaction.
-- Requires: base schema (users, ordinance_rules) and set_updated_at().

BEGIN;

SET LOCAL lock_timeout = '10s';

DO $$
DECLARE
  bad bigint;
BEGIN
  IF current_setting('server_version_num')::integer < 120000 THEN
    RAISE EXCEPTION 'Migration 019 requires PostgreSQL 12 or later';
  END IF;
  IF to_regclass(current_schema() || '.ordinance_rules') IS NULL OR to_regclass(current_schema() || '.users') IS NULL THEN
    RAISE EXCEPTION 'Migration 019 requires the base schema (users, ordinance_rules)';
  END IF;
  -- First run only: afterwards the prefix is legitimately in use.
  IF to_regclass(current_schema() || '.activity_icons') IS NULL THEN
    SELECT count(*) INTO bad FROM ordinance_rules WHERE icon_key ~* '^\s*custom:';
    IF bad > 0 THEN
      RAISE EXCEPTION 'Migration 019 refused: % existing rule(s) already use the reserved ''custom:'' icon prefix', bad;
    END IF;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS activity_icons (
  activity_icon_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(80) NOT NULL,
  category varchar(16) NOT NULL,
  image bytea NOT NULL,
  image_sha256 char(64) NOT NULL,
  width smallint NOT NULL,
  height smallint NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT activity_icons_name_chk CHECK (name = btrim(name) AND name <> ''),
  CONSTRAINT activity_icons_category_chk CHECK (category IN ('allowed', 'prohibited')),
  CONSTRAINT activity_icons_dimensions_chk CHECK (width BETWEEN 1 AND 256 AND height BETWEEN 1 AND 256),
  CONSTRAINT activity_icons_image_chk CHECK (
    octet_length(image) BETWEEN 67 AND 307200
    AND substring(image FROM 1 FOR 8) = '\x89504e470d0a1a0a'::bytea
    AND image_sha256 = encode(sha256(image), 'hex')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS activity_icons_category_name_uq ON activity_icons (category, lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS activity_icons_category_image_uq ON activity_icons (category, image_sha256);

CREATE OR REPLACE FUNCTION activity_icons_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.activity_icon_id IS DISTINCT FROM OLD.activity_icon_id
    OR NEW.image IS DISTINCT FROM OLD.image
    OR NEW.image_sha256 IS DISTINCT FROM OLD.image_sha256
    OR NEW.width IS DISTINCT FROM OLD.width
    OR NEW.height IS DISTINCT FROM OLD.height
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (NEW.created_by IS DISTINCT FROM OLD.created_by AND NEW.created_by IS NOT NULL) THEN
    RAISE EXCEPTION 'A stored activity icon image is permanent and cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  -- The category says whether the pictogram means "allowed" or "prohibited": never change it under existing rules.
  IF NEW.category IS DISTINCT FROM OLD.category
    AND EXISTS (SELECT 1 FROM ordinance_rules WHERE custom_icon_id = OLD.activity_icon_id) THEN
    RAISE EXCEPTION 'The category of a referenced activity icon cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- The advisory lock makes counting and inserting one step for concurrent transactions. The service takes the same lock first.
CREATE OR REPLACE FUNCTION activity_icons_capacity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(7190190019);
  IF (SELECT count(*) FROM activity_icons) >= 200 THEN
    RAISE EXCEPTION 'The custom activity icon limit (200) has been reached' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_activity_icons_guard ON activity_icons;
CREATE TRIGGER trg_activity_icons_guard BEFORE UPDATE ON activity_icons FOR EACH ROW EXECUTE FUNCTION activity_icons_guard();
DROP TRIGGER IF EXISTS trg_activity_icons_capacity ON activity_icons;
CREATE TRIGGER trg_activity_icons_capacity BEFORE INSERT ON activity_icons FOR EACH ROW EXECUTE FUNCTION activity_icons_capacity();
DROP TRIGGER IF EXISTS trg_activity_icons_updated_at ON activity_icons;
CREATE TRIGGER trg_activity_icons_updated_at BEFORE UPDATE ON activity_icons FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE ordinance_rules ADD COLUMN IF NOT EXISTS custom_icon_id uuid GENERATED ALWAYS AS (
  CASE WHEN icon_key ~ '^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       THEN substr(icon_key, 8)::uuid END
) STORED;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ordinance_rules_custom_icon_fk' AND conrelid = 'ordinance_rules'::regclass) THEN
    ALTER TABLE ordinance_rules ADD CONSTRAINT ordinance_rules_custom_icon_fk
      FOREIGN KEY (custom_icon_id) REFERENCES activity_icons(activity_icon_id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ordinance_rules_custom_icon_format_chk' AND conrelid = 'ordinance_rules'::regclass) THEN
    ALTER TABLE ordinance_rules ADD CONSTRAINT ordinance_rules_custom_icon_format_chk
      CHECK (icon_key IS NULL OR icon_key !~* '^\s*custom:' OR custom_icon_id IS NOT NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS ordinance_rules_custom_icon_idx ON ordinance_rules (custom_icon_id) WHERE custom_icon_id IS NOT NULL;

COMMIT;
