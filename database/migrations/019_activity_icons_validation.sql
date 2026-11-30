-- Validation for 019_activity_icons.sql. Structure, then behaviour on throw-away fixtures. Everything runs in one
-- transaction that ends in ROLLBACK, so nothing persists. Run it on a test database or a scratch restore.
BEGIN;

DO $$
DECLARE
  item text;
BEGIN
  IF to_regclass(current_schema() || '.activity_icons') IS NULL THEN RAISE EXCEPTION 'activity_icons is missing'; END IF;
  IF (SELECT attgenerated FROM pg_attribute WHERE attrelid = 'ordinance_rules'::regclass AND attname = 'custom_icon_id') IS DISTINCT FROM 's' THEN
    RAISE EXCEPTION 'ordinance_rules.custom_icon_id must be a stored generated column';
  END IF;
  FOREACH item IN ARRAY ARRAY['ordinance_rules_custom_icon_fk', 'ordinance_rules_custom_icon_format_chk', 'activity_icons_name_chk',
                              'activity_icons_category_chk', 'activity_icons_dimensions_chk', 'activity_icons_image_chk'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = item AND convalidated) THEN RAISE EXCEPTION '% is missing', item; END IF;
  END LOOP;
  IF (SELECT confdeltype FROM pg_constraint WHERE conname = 'ordinance_rules_custom_icon_fk') <> 'r' THEN
    RAISE EXCEPTION 'the custom icon foreign key must restrict deletion';
  END IF;
  FOREACH item IN ARRAY ARRAY['trg_activity_icons_guard', 'trg_activity_icons_capacity', 'trg_activity_icons_updated_at'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = item AND NOT tgisinternal) THEN RAISE EXCEPTION '% is missing', item; END IF;
  END LOOP;
  FOREACH item IN ARRAY ARRAY['activity_icons_category_name_uq', 'activity_icons_category_image_uq', 'ordinance_rules_custom_icon_idx'] LOOP
    IF to_regclass(current_schema() || '.' || item) IS NULL THEN RAISE EXCEPTION '% is missing', item; END IF;
  END LOOP;
END $$;

CREATE FUNCTION pg_temp.png(seed integer) RETURNS bytea LANGUAGE sql AS
$$ SELECT '\x89504e470d0a1a0a'::bytea || sha256(seed::text::bytea) || sha256(('b' || seed)::bytea) $$;

CREATE FUNCTION pg_temp.add_icon(icon_name text, icon_category text, seed integer) RETURNS uuid LANGUAGE sql AS
$$ INSERT INTO activity_icons (name, category, image, image_sha256, width, height)
   VALUES (icon_name, icon_category, pg_temp.png(seed), encode(sha256(pg_temp.png(seed)), 'hex'), 64, 64) RETURNING activity_icon_id $$;

CREATE FUNCTION pg_temp.refused(statement text, expected text, message text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  state text := NULL;
BEGIN
  BEGIN
    EXECUTE statement;
  EXCEPTION WHEN OTHERS THEN state := SQLSTATE;
  END;
  IF state IS NULL THEN RAISE EXCEPTION 'accepted: %', message; END IF;
  IF state <> expected THEN RAISE EXCEPTION '% was refused with % instead of %', message, state, expected; END IF;
END $$;

DO $$
DECLARE
  icon uuid; other uuid; ord uuid; existing bigint;
BEGIN
  SELECT count(*) INTO existing FROM activity_icons;
  icon := pg_temp.add_icon('V019 Snorkeling', 'allowed', 1);
  other := pg_temp.add_icon('V019 Unused', 'allowed', 2);
  PERFORM pg_temp.add_icon('V019 Snorkeling', 'prohibited', 1);  -- same name and image in the other category is allowed
  INSERT INTO ordinances (ordinance_number, title, issuing_body) VALUES ('V019', 'V019', 'V019') RETURNING ordinance_id INTO ord;

  -- bundled, legacy and absent keys are untouched; a custom key is linked
  INSERT INTO ordinance_rules (ordinance_id, rule_type, description, icon_key)
    VALUES (ord, 'prohibited', 'x', 'no_fishing.png'), (ord, 'prohibited', 'x', 'legacy key'), (ord, 'prohibited', 'x', NULL),
           (ord, 'permitted', 'x', 'custom:' || icon);
  IF (SELECT count(*) FROM ordinance_rules WHERE ordinance_id = ord AND custom_icon_id IS NULL) <> 3
     OR (SELECT count(*) FROM ordinance_rules WHERE custom_icon_id = icon) <> 1 THEN
    RAISE EXCEPTION 'custom_icon_id is not derived correctly';
  END IF;

  PERFORM pg_temp.refused(format('INSERT INTO ordinance_rules (ordinance_id, rule_type, description, icon_key) VALUES (%L, ''permitted'', ''x'', ''custom:%s'')', ord, gen_random_uuid()), '23503', 'an unknown custom icon');
  PERFORM pg_temp.refused(format('INSERT INTO ordinance_rules (ordinance_id, rule_type, description, icon_key) VALUES (%L, ''permitted'', ''x'', ''custom:abc'')', ord), '23514', 'a malformed custom key');
  PERFORM pg_temp.refused(format('INSERT INTO ordinance_rules (ordinance_id, rule_type, description, icon_key) VALUES (%L, ''permitted'', ''x'', '' CUSTOM:%s'')', ord, icon), '23514', 'a custom key in another spelling');
  PERFORM pg_temp.refused(format('UPDATE ordinance_rules SET custom_icon_id = %L WHERE ordinance_id = %L', icon, ord), '428C9', 'writing the generated column');

  PERFORM pg_temp.refused(format('DELETE FROM activity_icons WHERE activity_icon_id = %L', icon), '23001', 'deleting a referenced icon');
  PERFORM pg_temp.refused(format('UPDATE activity_icons SET category = ''prohibited'', name = ''V019 moved'' WHERE activity_icon_id = %L', icon), '23514', 'recategorizing a referenced icon');
  DELETE FROM activity_icons WHERE activity_icon_id = other;
  UPDATE activity_icons SET name = 'V019 Renamed', is_active = false WHERE activity_icon_id = icon;
  UPDATE activity_icons SET is_active = true WHERE activity_icon_id = icon;

  PERFORM pg_temp.refused(format('UPDATE activity_icons SET image = %L, image_sha256 = encode(sha256(%L::bytea), ''hex'') WHERE activity_icon_id = %L', pg_temp.png(9), pg_temp.png(9), icon), '23514', 'replacing a stored image');
  PERFORM pg_temp.refused(format('UPDATE activity_icons SET width = 10 WHERE activity_icon_id = %L', icon), '23514', 'changing stored dimensions');
  PERFORM pg_temp.refused(format('UPDATE activity_icons SET activity_icon_id = gen_random_uuid() WHERE activity_icon_id = %L', icon), '23514', 'changing the identifier');
  PERFORM pg_temp.refused($q$SELECT pg_temp.add_icon('v019 RENAMED', 'allowed', 3)$q$, '23505', 'a duplicate name in another case');
  PERFORM pg_temp.refused($q$SELECT pg_temp.add_icon('V019 Other', 'allowed', 1)$q$, '23505', 'a duplicate image');
  PERFORM pg_temp.refused($q$SELECT pg_temp.add_icon('V019 Other', 'conditional', 4)$q$, '23514', 'an unknown category');
  PERFORM pg_temp.refused($q$SELECT pg_temp.add_icon(' V019 spaced ', 'allowed', 5)$q$, '23514', 'an untrimmed name');
  PERFORM pg_temp.refused($q$INSERT INTO activity_icons (name, category, image, image_sha256, width, height) VALUES ('V019 h', 'allowed', pg_temp.png(6), repeat('0', 64), 1, 1)$q$, '23514', 'a wrong hash');
  PERFORM pg_temp.refused($q$INSERT INTO activity_icons (name, category, image, image_sha256, width, height) VALUES ('V019 w', 'allowed', pg_temp.png(7), encode(sha256(pg_temp.png(7)), 'hex'), 257, 1)$q$, '23514', 'oversized dimensions');
  PERFORM pg_temp.refused($q$INSERT INTO activity_icons (name, category, image, image_sha256, width, height) SELECT 'V019 s', 'allowed', b, encode(sha256(b), 'hex'), 1, 1 FROM (SELECT '<svg/>'::bytea || decode(repeat('00', 100), 'hex') AS b) t$q$, '23514', 'bytes that are not a PNG');
  PERFORM pg_temp.refused($q$INSERT INTO activity_icons (name, category, image, image_sha256, width, height) SELECT 'V019 b', 'allowed', b, encode(sha256(b), 'hex'), 1, 1 FROM (SELECT pg_temp.png(8) || decode(repeat('00', 307200), 'hex') AS b) t$q$, '23514', 'an oversized image');

  -- capacity
  FOR n IN (SELECT count(*)::integer FROM activity_icons)..199 LOOP
    PERFORM pg_temp.add_icon('V019 fill ' || n, 'allowed', 1000 + n);
  END LOOP;
  IF (SELECT count(*) FROM activity_icons) <> 200 THEN RAISE EXCEPTION 'expected 200 icons'; END IF;
  PERFORM pg_temp.refused($q$SELECT pg_temp.add_icon('V019 over', 'allowed', 5000)$q$, '23514', 'icon 201');

  RAISE NOTICE 'Migration 019 behavioural checks passed (% icons existed before)', existing;
END $$;

ROLLBACK;
