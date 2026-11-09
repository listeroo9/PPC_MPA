-- Phase 7A: minimum release mechanism for ecosystem records.
--
-- Ecosystem rows are manually entered, editable in place, carry a free-text `status` (the dev
-- data is explicitly marked SIMULATED) and have no review lifecycle, so none of them can be
-- trusted for Research publication. This migration adds the smallest Admin-controlled release
-- marker, fail-closed:
--
--   * `verification_status` (existing enum; ecosystems use only `unreviewed` | `verified`),
--     `verified_by`, `verified_at`. Every existing row becomes `unreviewed`; nothing is verified
--     automatically and no existing data is rewritten or converted.
--   * A `verified` row must be complete and traceable (CHECK below): classified kind, supported
--     type, a recorded area in canonical `hectares`, an observation date for monitoring rows,
--     provenance (a source document OR a non-blank source reference) and must not be marked
--     SIMULATED. Rows that are not verified stay unconstrained (legacy data is untouched).
--   * One verified `baseline` per (mpa, ecosystem type). There is deliberately NO uniqueness
--     rule for verified `monitoring` rows: the domain does not establish that one calendar date
--     identifies a single observation.
--   * A verified row is immutable until it is explicitly returned to `unreviewed`.
--
-- Safe to run more than once.

BEGIN;

ALTER TABLE ecosystem_records
  ADD COLUMN IF NOT EXISTS verification_status verification_status NOT NULL DEFAULT 'unreviewed',
  ADD COLUMN IF NOT EXISTS verified_by uuid,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'ecosystem_records'::regclass AND conname = 'fk_ecosystem_records_verified_by'
  ) THEN
    ALTER TABLE ecosystem_records
      ADD CONSTRAINT fk_ecosystem_records_verified_by
      FOREIGN KEY (verified_by) REFERENCES users(user_id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'ecosystem_records'::regclass AND conname = 'ck_ecosystem_verified_release_quality'
  ) THEN
    ALTER TABLE ecosystem_records
      ADD CONSTRAINT ck_ecosystem_verified_release_quality CHECK (
        verification_status IN ('unreviewed', 'verified')
        AND ((verification_status = 'verified') = (verified_at IS NOT NULL))
        AND (
          verification_status <> 'verified'
          OR (
            record_kind IS NOT NULL
            AND ecosystem_type IN ('mangrove', 'seagrass', 'coral-reef')
            AND area_value IS NOT NULL
            AND lower(btrim(area_unit)) = 'hectares'
            AND (record_kind <> 'monitoring' OR observation_date IS NOT NULL)
            AND (source_document_id IS NOT NULL OR nullif(btrim(source_reference), '') IS NOT NULL)
            AND (status IS NULL OR upper(btrim(status)) <> 'SIMULATED')
          )
        )
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ecosystem_verified_baseline
  ON ecosystem_records (mpa_id, ecosystem_type)
  WHERE verification_status = 'verified' AND record_kind = 'baseline';

CREATE INDEX IF NOT EXISTS idx_ecosystem_verified
  ON ecosystem_records (mpa_id, ecosystem_type, observation_date)
  WHERE verification_status = 'verified';

CREATE OR REPLACE FUNCTION ecosystem_verified_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.verification_status = 'verified' AND (
    NEW.mpa_id IS DISTINCT FROM OLD.mpa_id
    OR NEW.ecosystem_type IS DISTINCT FROM OLD.ecosystem_type
    OR NEW.area_value IS DISTINCT FROM OLD.area_value
    OR NEW.area_unit IS DISTINCT FROM OLD.area_unit
    OR NEW.record_kind IS DISTINCT FROM OLD.record_kind
    OR NEW.observation_date IS DISTINCT FROM OLD.observation_date
    OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.source_reference IS DISTINCT FROM OLD.source_reference
    OR NEW.source_document_id IS DISTINCT FROM OLD.source_document_id
    OR NEW.notes IS DISTINCT FROM OLD.notes
  ) THEN
    RAISE EXCEPTION 'A verified ecosystem record cannot be edited; return it to unreviewed first'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ecosystem_verified_immutable ON ecosystem_records;
CREATE TRIGGER trg_ecosystem_verified_immutable
  BEFORE UPDATE ON ecosystem_records
  FOR EACH ROW EXECUTE FUNCTION ecosystem_verified_immutable();

COMMENT ON COLUMN ecosystem_records.verification_status IS
  'unreviewed (default) or verified. Only verified rows are eligible for any future Research publication; verified rows are immutable until returned to unreviewed.';
COMMENT ON COLUMN ecosystem_records.verified_by IS
  'Admin who verified the record (internal; SET NULL if the user is removed).';
COMMENT ON COLUMN ecosystem_records.verified_at IS
  'When the record was verified; NULL unless verification_status = verified.';

COMMIT;
