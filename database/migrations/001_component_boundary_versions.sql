-- Phase 10B-1: additive component boundary-version authority.
-- Run against the PostgreSQL/PostGIS schema in database/ppc_mpa_schema.sql.
-- Only valid, explicitly component-owned legacy boundaries are backfilled;
-- ambiguous MPA-level geometry and invalid legacy geometry remain untouched.

BEGIN;

DO $$ BEGIN
  CREATE TYPE boundary_version_status AS ENUM ('draft', 'pending', 'current', 'historical', 'rejected');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE spatial_component_status AS ENUM ('active', 'retired');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE mpa_spatial_components
  ADD COLUMN IF NOT EXISTS display_order integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS status spatial_component_status NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS retired_at timestamptz,
  ADD COLUMN IF NOT EXISTS retired_by uuid,
  ADD COLUMN IF NOT EXISTS retirement_reason text,
  ADD COLUMN IF NOT EXISTS source_ordinance_id uuid;

UPDATE mpa_spatial_components
SET source_ordinance_id = ordinance_id
WHERE source_ordinance_id IS NULL
  AND ordinance_id IS NOT NULL;

DO $$ BEGIN
  ALTER TABLE mpa_spatial_components
    ADD CONSTRAINT ck_mpa_spatial_components_display_order_nonnegative
    CHECK (display_order >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE mpa_spatial_components
    ADD CONSTRAINT fk_mpa_spatial_components_retired_by
    FOREIGN KEY (retired_by) REFERENCES users(user_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE mpa_spatial_components
    ADD CONSTRAINT fk_mpa_spatial_components_source_ordinance
    FOREIGN KEY (source_ordinance_id) REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE mpa_spatial_components
    ADD CONSTRAINT uq_mpa_spatial_components_id_mpa
    UNIQUE (spatial_component_id, mpa_id);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE mpa_spatial_components
    ADD CONSTRAINT fk_mpa_spatial_components_parent_same_mpa
    FOREIGN KEY (parent_component_id, mpa_id)
    REFERENCES mpa_spatial_components(spatial_component_id, mpa_id)
    ON DELETE RESTRICT
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE mpa_spatial_components
  VALIDATE CONSTRAINT fk_mpa_spatial_components_parent_same_mpa;

CREATE TABLE IF NOT EXISTS mpa_component_boundary_versions (
  boundary_version_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  spatial_component_id uuid NOT NULL
    REFERENCES mpa_spatial_components(spatial_component_id) ON DELETE RESTRICT,
  geometry geometry(MULTIPOLYGON, 4326),
  status boundary_version_status NOT NULL DEFAULT 'draft',
  verification_status verification_status,
  verified_by uuid REFERENCES users(user_id) ON DELETE RESTRICT,
  verified_at timestamptz,
  verification_note text,
  source_checked boolean,
  created_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  source_ordinance_id uuid REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  effective_date date,
  declared_area_ha numeric(14, 4),
  CONSTRAINT ck_mpa_component_boundary_versions_declared_area_nonnegative
    CHECK (declared_area_ha IS NULL OR declared_area_ha >= 0),
  CONSTRAINT ck_mpa_component_boundary_versions_current_usable_geometry
    CHECK (
      status <> 'current'
      OR (
        geometry IS NOT NULL
        AND NOT ST_IsEmpty(geometry)
        AND ST_IsValid(geometry)
      )
    ),
  CONSTRAINT ck_mpa_component_boundary_versions_verified_usable_geometry
    CHECK (
      verification_status IS DISTINCT FROM 'verified'
      OR (
        geometry IS NOT NULL
        AND NOT ST_IsEmpty(geometry)
        AND ST_IsValid(geometry)
      )
    )
);

-- A component row with its own usable boundary has an unambiguous component
-- identity. Preserve such geometry without inventing legal dates or sources;
-- leave invalid legacy geometries untouched in the compatibility column.
-- Existing "unreviewed" defaults are treated as unknown, not as explicit review.
INSERT INTO mpa_component_boundary_versions (
  spatial_component_id,
  geometry,
  status,
  verification_status,
  created_at
)
SELECT
  component.spatial_component_id,
  component.boundary,
  CASE
    WHEN component.geometry_status = 'rejected'
      OR component.verification_status = 'rejected'
      THEN 'rejected'::boundary_version_status
    WHEN component.geometry_status IN ('verified', 'published') THEN 'current'::boundary_version_status
    ELSE 'draft'::boundary_version_status
  END,
  NULLIF(component.verification_status, 'unreviewed'),
  now()
FROM mpa_spatial_components AS component
WHERE component.boundary IS NOT NULL
  AND NOT ST_IsEmpty(component.boundary)
  AND ST_IsValid(component.boundary)
  AND NOT EXISTS (
    SELECT 1
    FROM mpa_component_boundary_versions AS existing
    WHERE existing.spatial_component_id = component.spatial_component_id
  );

DO $$ BEGIN
  ALTER TABLE mpa_component_boundary_versions
    ADD CONSTRAINT uq_mpa_component_boundary_versions_id_component
    UNIQUE (boundary_version_id, spatial_component_id);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
END $$;

ALTER TABLE ordinance_spatial_sources
    ADD COLUMN IF NOT EXISTS boundary_version_id uuid;

DO $$ BEGIN
  ALTER TABLE ordinance_spatial_sources
    ADD CONSTRAINT ck_ordinance_spatial_sources_version_requires_component
    CHECK (boundary_version_id IS NULL OR spatial_component_id IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE ordinance_spatial_sources
    ADD CONSTRAINT fk_ordinance_spatial_sources_boundary_version_component
    FOREIGN KEY (boundary_version_id, spatial_component_id)
    REFERENCES mpa_component_boundary_versions(boundary_version_id, spatial_component_id)
    ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_mpa_components_mpa_parent_order
  ON mpa_spatial_components (mpa_id, parent_component_id, display_order);

CREATE INDEX IF NOT EXISTS idx_mpa_components_source_ordinance
  ON mpa_spatial_components (source_ordinance_id);

CREATE INDEX IF NOT EXISTS idx_mpa_boundary_versions_component_status
  ON mpa_component_boundary_versions (spatial_component_id, status);

CREATE INDEX IF NOT EXISTS idx_mpa_boundary_versions_verification_status
  ON mpa_component_boundary_versions (verification_status);

CREATE INDEX IF NOT EXISTS idx_mpa_boundary_versions_effective_date
  ON mpa_component_boundary_versions (effective_date);

CREATE INDEX IF NOT EXISTS idx_mpa_boundary_versions_source_ordinance
  ON mpa_component_boundary_versions (source_ordinance_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_mpa_component_boundary_versions_current
  ON mpa_component_boundary_versions (spatial_component_id)
  WHERE status = 'current';

CREATE INDEX IF NOT EXISTS idx_mpa_component_boundary_versions_geometry_gist
  ON mpa_component_boundary_versions USING GIST (geometry);

CREATE INDEX IF NOT EXISTS idx_ordinance_spatial_sources_boundary_version
  ON ordinance_spatial_sources (boundary_version_id);

DROP TRIGGER IF EXISTS trg_mpa_component_boundary_versions_updated_at
  ON mpa_component_boundary_versions;
CREATE TRIGGER trg_mpa_component_boundary_versions_updated_at
  BEFORE UPDATE ON mpa_component_boundary_versions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE mpa_component_boundary_versions IS
  'Future authoritative geometry history per stable spatial component. MPA extent is derived from eligible current component versions; publication eligibility is derived, not stored as a boolean.';
COMMENT ON TABLE mpa_spatial_components IS
  'Stable MPA component identity, hierarchy, display order, lifecycle, establishing source, and metadata. Boundary geometry history belongs in mpa_component_boundary_versions.';
COMMENT ON COLUMN mpa_component_boundary_versions.geometry IS
  'Canonical normalized version geometry: MULTIPOLYGON SRID 4326. Geometry is preserved as approved; validation must not silently repair or union it.';
COMMENT ON COLUMN mpa_component_boundary_versions.status IS
  'Version lifecycle, separate from verification_status. At most one current version per component is enforced by a partial unique index.';
COMMENT ON COLUMN mpa_component_boundary_versions.verification_status IS
  'Nullable to preserve legacy unknown verification distinctly from explicit unreviewed/unresolved state.';
COMMENT ON COLUMN mpa_component_boundary_versions.source_checked IS
  'Nullable when legacy source-check history is unknown; new review workflows should record true or false explicitly.';
COMMENT ON COLUMN mpa_component_boundary_versions.declared_area_ha IS
  'Source/legal declared area for this version; never replaced by calculated geometry area.';
COMMENT ON COLUMN mpa_component_boundary_versions.source_ordinance_id IS
  'Ordinance supporting this exact boundary revision; distinct from the component establishing ordinance.';
COMMENT ON COLUMN mpa_component_boundary_versions.created_at IS
  'Version-row creation time (migration time for legacy boundary backfills), not the version effective date.';
COMMENT ON COLUMN mpa_component_boundary_versions.effective_date IS
  'Nullable legal or operational effective date; distinct from created_at.';
COMMENT ON COLUMN mpa_component_boundary_versions.verified_by IS
  'Verification actor retained by RESTRICT semantics; inactive accounts do not erase verification attribution.';
COMMENT ON COLUMN ordinance_spatial_sources.boundary_version_id IS
  'Optional exact boundary-version provenance link. Multiple source records may support one boundary version; the composite FK ensures the linked component matches.';
COMMENT ON COLUMN mpa_spatial_components.ordinance_id IS
  'Legacy establishing-ordinance column retained for compatibility; source_ordinance_id is the future authoritative name.';
COMMENT ON COLUMN mpa_spatial_components.source_ordinance_id IS
  'Establishing/legal source for this stable component, distinct from a boundary-version revision source.';
COMMENT ON COLUMN mpa_spatial_components.status IS
  'Component lifecycle, independent of boundary-version lifecycle. Retiring a component preserves its ID and all version history.';
COMMENT ON COLUMN mpa_spatial_components.boundary IS
  'Legacy component geometry retained for compatibility. New authoritative writes belong in mpa_component_boundary_versions.';
COMMENT ON TABLE mpa_geometries IS
  'Legacy MPA-level geometry/history retained without destructive backfill. Not the future authoritative component-version write target; may later serve as read-only provenance or derived projection.';
COMMENT ON TABLE mpas IS
  'MPA identity and non-spatial attributes. Future boundary authority is component-version history; legacy MPA geometry remains preserved and is not the future write target.';

COMMENT ON INDEX uq_mpa_component_boundary_versions_current IS
  'Concurrency-safe guarantee of at most one current boundary version per spatial component.';
COMMENT ON INDEX idx_mpa_component_boundary_versions_geometry_gist IS
  'GiST index for future PostGIS spatial queries on authoritative component boundary versions.';

-- Canonical calculated-area expression: ST_Area(geometry::geography) / 10000.0.
-- Future MPA extent semantics: ST_Union geometry from active top-level components
-- whose current versions satisfy backend publication eligibility, then cast the union
-- to geography and divide ST_Area by 10000. No materialized extent is created here.
-- Future backend promotions must lock the component/current version, historicalize
-- the prior current version, promote and verify the proposal, decide the approval,
-- append audit history, and create notifications in one transaction.
-- Same-MPA parent membership is relationally enforced. Parent-cycle prevention
-- remains a backend/service validation responsibility in this migration.

COMMIT;
