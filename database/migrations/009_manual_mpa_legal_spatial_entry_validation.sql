DO $$
DECLARE
  v_valid boolean;
BEGIN
  SELECT
    (SELECT data_type = 'character varying' AND character_maximum_length = 255
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'mpas'
        AND column_name = 'short_name')
    AND
    (SELECT data_type = 'character varying' AND character_maximum_length = 255
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'mpas'
        AND column_name = 'sitio')
    AND
    (SELECT data_type = 'character varying' AND character_maximum_length = 255
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'mpas'
        AND column_name = 'municipality')
    AND
    (SELECT data_type = 'character varying' AND character_maximum_length = 255
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'mpas'
        AND column_name = 'province')
    AND
    (SELECT data_type = 'numeric' AND numeric_precision = 14 AND numeric_scale = 4
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'mpas'
        AND column_name = 'declared_area_ha')
    AND
    (SELECT data_type = 'jsonb'
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'mpa_component_boundary_versions'
        AND column_name = 'coordinate_source')
    AND EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'mpas'::regclass
        AND conname = 'ck_mpas_declared_area_nonnegative'
    )
  INTO v_valid;

  IF NOT COALESCE(v_valid, false) THEN
    RAISE EXCEPTION 'Manual MPA entry schema validation failed.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM mpas
    WHERE declared_area_ha < 0
  ) THEN
    RAISE EXCEPTION 'Negative MPA declared area exists.';
  END IF;
END $$;
