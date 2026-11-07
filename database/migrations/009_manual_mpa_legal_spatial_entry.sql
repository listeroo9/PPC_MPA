BEGIN;

ALTER TABLE mpas
  ADD COLUMN IF NOT EXISTS short_name varchar(255),
  ADD COLUMN IF NOT EXISTS sitio varchar(255),
  ADD COLUMN IF NOT EXISTS municipality varchar(255),
  ADD COLUMN IF NOT EXISTS province varchar(255),
  ADD COLUMN IF NOT EXISTS declared_area_ha numeric(14, 4);

DO $$ BEGIN
  ALTER TABLE mpas
    ADD CONSTRAINT ck_mpas_declared_area_nonnegative
    CHECK (declared_area_ha IS NULL OR declared_area_ha >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE mpa_component_boundary_versions
  ADD COLUMN IF NOT EXISTS coordinate_source jsonb;

COMMENT ON COLUMN mpas.short_name IS
  'Optional short user-facing name for the MPA.';
COMMENT ON COLUMN mpas.declared_area_ha IS
  'Optional MPA-wide declared area; distinct from calculated GIS area and component declared areas.';
COMMENT ON COLUMN mpa_component_boundary_versions.coordinate_source IS
  'Original coordinate input metadata retained alongside the normalized boundary geometry.';

COMMIT;
