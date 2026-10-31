-- Phase 10B-3: additive provenance and ecosystem semantic alignment.
-- Requires migrations 001_component_boundary_versions and 002_lifecycle_legal_alignment.

BEGIN;

ALTER TYPE coordinate_source_type ADD VALUE IF NOT EXISTS 'geographic-ddm';
ALTER TYPE coordinate_source_type ADD VALUE IF NOT EXISTS 'projected-xy';
ALTER TYPE coordinate_source_type ADD VALUE IF NOT EXISTS 'textual-boundary';
ALTER TYPE coordinate_source_type ADD VALUE IF NOT EXISTS 'map-reference';

DO $$ BEGIN
  CREATE TYPE ecosystem_record_kind AS ENUM ('baseline', 'monitoring');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE ordinance_spatial_sources
  ADD COLUMN IF NOT EXISTS source_x numeric,
  ADD COLUMN IF NOT EXISTS source_y numeric,
  ADD COLUMN IF NOT EXISTS map_reference_id uuid;

ALTER TABLE ordinance_map_references
  ADD COLUMN IF NOT EXISTS source_reference text;

ALTER TABLE ordinance_spatial_points
  ADD COLUMN IF NOT EXISTS sequence_number integer;

DO $$ BEGIN
  ALTER TABLE ordinance_spatial_points
    ADD CONSTRAINT ck_ordinance_spatial_points_sequence_positive
    CHECK (sequence_number IS NULL OR sequence_number > 0)
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE ordinance_spatial_points
  DROP CONSTRAINT IF EXISTS ck_ordinance_spatial_points_sequence_required_for_new_rows;

DO $$ BEGIN
  ALTER TABLE ordinance_spatial_sources
    ADD CONSTRAINT fk_ordinance_spatial_sources_map_reference
    FOREIGN KEY (map_reference_id)
    REFERENCES ordinance_map_references(map_reference_id)
    ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Strengthen existing source-document relationships used as spatial evidence.
-- Other source-document relationships retain their existing per-table policies.
ALTER TABLE ordinance_spatial_sources
  DROP CONSTRAINT IF EXISTS ordinance_spatial_sources_source_document_id_fkey;
DO $$ BEGIN
  ALTER TABLE ordinance_spatial_sources
    ADD CONSTRAINT fk_ordinance_spatial_sources_source_document
    FOREIGN KEY (source_document_id)
    REFERENCES source_documents(source_document_id)
    ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE ordinance_map_references
  DROP CONSTRAINT IF EXISTS ordinance_map_references_source_document_id_fkey;
DO $$ BEGIN
  ALTER TABLE ordinance_map_references
    ADD CONSTRAINT fk_ordinance_map_references_source_document
    FOREIGN KEY (source_document_id)
    REFERENCES source_documents(source_document_id)
    ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE ordinance_declared_areas
  DROP CONSTRAINT IF EXISTS ordinance_declared_areas_source_document_id_fkey;
DO $$ BEGIN
  ALTER TABLE ordinance_declared_areas
    ADD CONSTRAINT fk_ordinance_declared_areas_source_document
    FOREIGN KEY (source_document_id)
    REFERENCES source_documents(source_document_id)
    ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE ordinance_declared_areas
  ADD COLUMN IF NOT EXISTS raw_declared_value text,
  ADD COLUMN IF NOT EXISTS source_reference text;

ALTER TABLE ecosystem_records
  ADD COLUMN IF NOT EXISTS record_kind ecosystem_record_kind,
  ADD COLUMN IF NOT EXISTS source_document_id uuid;

DO $$ BEGIN
  ALTER TABLE ecosystem_records
    ADD CONSTRAINT fk_ecosystem_records_source_document
    FOREIGN KEY (source_document_id)
    REFERENCES source_documents(source_document_id)
    ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE ecosystem_records
    ADD CONSTRAINT ck_ecosystem_monitoring_requires_observation_date
    CHECK (record_kind IS DISTINCT FROM 'monitoring' OR observation_date IS NOT NULL)
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ordinance_spatial_points_source_sequence
  ON ordinance_spatial_points (spatial_source_id, sequence_number)
  WHERE sequence_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ordinance_spatial_sources_document
  ON ordinance_spatial_sources (source_document_id);

CREATE INDEX IF NOT EXISTS idx_ordinance_spatial_sources_ordinance_page
  ON ordinance_spatial_sources (ordinance_id, source_page);

CREATE INDEX IF NOT EXISTS idx_ordinance_spatial_sources_map_reference
  ON ordinance_spatial_sources (map_reference_id);

CREATE INDEX IF NOT EXISTS idx_ecosystem_records_mpa_kind
  ON ecosystem_records (mpa_id, record_kind);

CREATE INDEX IF NOT EXISTS idx_ecosystem_records_monitoring_date
  ON ecosystem_records (mpa_id, observation_date)
  WHERE record_kind = 'monitoring';

CREATE INDEX IF NOT EXISTS idx_ecosystem_records_source_document
  ON ecosystem_records (source_document_id);

CREATE OR REPLACE FUNCTION prevent_boundary_provenance_hard_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'ordinance_spatial_sources'
     AND (to_jsonb(OLD)->>'boundary_version_id') IS NOT NULL THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Spatial provenance linked to boundary version % cannot be deleted or unlinked',
        to_jsonb(OLD)->>'boundary_version_id';
    ELSIF (to_jsonb(NEW)->>'boundary_version_id')
          IS DISTINCT FROM (to_jsonb(OLD)->>'boundary_version_id') THEN
      RAISE EXCEPTION 'Spatial provenance linked to boundary version % cannot be deleted or unlinked',
        to_jsonb(OLD)->>'boundary_version_id';
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'ordinance_spatial_points'
     AND EXISTS (
       SELECT 1
       FROM ordinance_spatial_sources AS source
       WHERE source.spatial_source_id = (to_jsonb(OLD)->>'spatial_source_id')::uuid
         AND source.boundary_version_id IS NOT NULL
     ) THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Points supporting a boundary version cannot be deleted or unlinked';
    ELSIF (to_jsonb(NEW)->>'spatial_source_id')
          IS DISTINCT FROM (to_jsonb(OLD)->>'spatial_source_id') THEN
      RAISE EXCEPTION 'Points supporting a boundary version cannot be deleted or unlinked';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION require_sequence_for_new_spatial_points()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.sequence_number IS NULL THEN
    RAISE EXCEPTION 'New spatial points require a positive sequence number'
      USING ERRCODE = 'check_violation';
  ELSIF TG_OP = 'UPDATE'
        AND OLD.sequence_number IS NOT NULL
        AND NEW.sequence_number IS NULL THEN
    RAISE EXCEPTION 'Spatial point sequence numbers cannot be cleared'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_require_sequence_for_new_spatial_points
  ON ordinance_spatial_points;
CREATE TRIGGER trg_require_sequence_for_new_spatial_points
  BEFORE INSERT OR UPDATE ON ordinance_spatial_points
  FOR EACH ROW EXECUTE FUNCTION require_sequence_for_new_spatial_points();

DROP TRIGGER IF EXISTS trg_preserve_boundary_spatial_source
  ON ordinance_spatial_sources;
CREATE TRIGGER trg_preserve_boundary_spatial_source
  BEFORE UPDATE OR DELETE ON ordinance_spatial_sources
  FOR EACH ROW EXECUTE FUNCTION prevent_boundary_provenance_hard_delete();

DROP TRIGGER IF EXISTS trg_preserve_boundary_spatial_point
  ON ordinance_spatial_points;
CREATE TRIGGER trg_preserve_boundary_spatial_point
  BEFORE UPDATE OR DELETE ON ordinance_spatial_points
  FOR EACH ROW EXECUTE FUNCTION prevent_boundary_provenance_hard_delete();

COMMENT ON TYPE coordinate_source_type IS
  'Source representation type, distinct from canonical boundary geometry. geographic-dms/ddm/decimal are angular source formats; projected-xy/projected/local-grid/bearing-distance preserve non-longitude/latitude sources; textual-boundary and map-reference may legitimately have no points.';
COMMENT ON COLUMN ordinance_spatial_sources.raw_legal_description IS
  'Verbatim legal boundary wording from the source; never overwritten during normalization.';
COMMENT ON COLUMN ordinance_spatial_sources.raw_coordinate_text IS
  'Verbatim source coordinate representation; do not reconstruct from normalized coordinates.';
COMMENT ON COLUMN ordinance_spatial_sources.source_x IS
  'Original projected/local-grid X value. Not longitude; retain source units, datum, projection, and EPSG separately.';
COMMENT ON COLUMN ordinance_spatial_sources.source_y IS
  'Original projected/local-grid Y value. Not latitude; retain source units, datum, projection, and EPSG separately.';
COMMENT ON COLUMN ordinance_spatial_sources.epsg_code IS
  'Nullable source CRS identifier; do not infer EPSG:4326 for ambiguous projected or textual sources.';
COMMENT ON COLUMN ordinance_spatial_sources.datum IS
  'Source datum, preserved independently from the normalized boundary-version SRID 4326.';
COMMENT ON COLUMN ordinance_spatial_sources.source_document_id IS
  'Source document identity, storage key, and checksum remain in source_documents; RESTRICT prevents deletion of linked spatial evidence.';
COMMENT ON COLUMN ordinance_spatial_sources.source_reference IS
  'Flexible source locator such as section, annex, map sheet, or textual label; source_page remains the optional numeric page.';
COMMENT ON COLUMN ordinance_spatial_sources.boundary_version_id IS
  'One boundary version may have multiple spatial provenance records. The composite FK preserves same-component linkage; differing ordinance IDs are allowed where multiple legal/supporting sources apply.';
COMMENT ON COLUMN ordinance_spatial_sources.verification_status IS
  'Source-record review state, distinct from boundary-version verification and the version-level source_checked decision.';
COMMENT ON COLUMN mpa_component_boundary_versions.source_checked IS
  'Reviewer confirmation that the source aligns with the version. It does not assert geometry validity, legal currency, or verification of every point.';
COMMENT ON COLUMN ordinance_spatial_points.sequence_number IS
  'Positive order within a source for reconstructing coordinate sequences. Nullable only for legacy rows whose original order is unknown; new coordinate-list writes should supply it.';
COMMENT ON COLUMN ordinance_spatial_points.raw_coordinate_text IS
  'Original point token/text. Normalized latitude, longitude, and geometry never replace this source representation.';
COMMENT ON COLUMN ordinance_spatial_points.candidate_first IS
  'Unmodified first parsed candidate value; for projected sources it is not assumed to be longitude.';
COMMENT ON COLUMN ordinance_spatial_points.candidate_second IS
  'Unmodified second parsed candidate value; for projected sources it is not assumed to be latitude.';
COMMENT ON COLUMN ordinance_spatial_points.geometry IS
  'Normalized POINT SRID 4326 only; raw projected/source coordinates remain in source metadata and raw token fields.';
COMMENT ON COLUMN ordinance_map_references.source_reference IS
  'Flexible map locator such as annex, map sheet, or textual label, supplementing numeric source_page.';
COMMENT ON COLUMN ordinance_declared_areas.raw_declared_value IS
  'Original area value text when available; declared numeric value and unit remain separate from calculated PostGIS area.';
COMMENT ON COLUMN ordinance_declared_areas.source_reference IS
  'Flexible declaration locator such as section, annex, map sheet, or textual label.';
COMMENT ON COLUMN ordinance_declared_areas.declared_value IS
  'Source-declared area in unit; not a calculated geometry area. Canonical geometry area is ST_Area(geometry::geography) / 10000.0 hectares.';
COMMENT ON COLUMN ordinance_declared_areas.unit IS
  'Source-declared area unit, retained as provided for compatibility; conversion is not inferred by this migration.';
COMMENT ON TABLE ecosystem_records IS
  'MPA-level ecosystem data with explicit baseline versus monitoring semantics. Baseline describes declared/inventory coverage; monitoring is a dated observation. Legacy rows remain NULL-kind until safely classified.';
COMMENT ON COLUMN ecosystem_records.record_kind IS
  'baseline means declared/inventory ecosystem coverage, not an observation; monitoring means a time-based observation and requires observation_date for new rows.';
COMMENT ON COLUMN ecosystem_records.observation_date IS
  'Required for monitoring records; optional for baseline coverage.';
COMMENT ON COLUMN ecosystem_records.source_document_id IS
  'Optional supporting document; RESTRICT preserves source attribution and evidence.';
COMMENT ON COLUMN ecosystem_records.source_reference IS
  'Source locator for baseline or monitoring context; does not replace the raw source document.';
COMMENT ON COLUMN ecosystem_records.area_value IS
  'Recorded area in area_unit. Baseline coverage is separate from calculated geometry area and monitoring observations are not automatically additive.';
COMMENT ON COLUMN source_documents.storage_key IS
  'External storage locator; document binaries are not stored in PostgreSQL. Existing checksums are preserved without recomputation.';

-- No ecosystem rows are backfilled: the SQL table allows observation_date, but
-- existing rows have no record_kind and may represent baseline or monitoring.
-- No coordinate text, CRS, datum, geometry, checksum, or provenance is fabricated.
-- Source documents remain one-ordinance-owned; shared documents would need an
-- explicit future many-to-many design rather than weakening this ownership model.
-- Approved historical provenance should be corrected through controlled append/
-- revision workflows, not silently deleted or unlinked. Boundary-linked source
-- rows and their points reject hard deletion and link-breaking updates; controlled
-- corrections to other source fields remain a backend audit/workflow responsibility.
-- Canonical geometry remains geometry(MULTIPOLYGON, 4326); use geography only for
-- geodesic calculations, including ST_Area(geometry::geography) / 10000.0.

COMMIT;
