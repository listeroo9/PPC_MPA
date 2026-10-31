-- Phase 12G: authoritative field incident review and reporting workflow.
-- Existing incident records are retained and become approved operational history.

BEGIN;

DO $$ BEGIN
  CREATE TYPE incident_review_status AS ENUM ('draft', 'pending_review', 'approved', 'returned');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE incident_report_source AS ENUM (
    'staff_observation',
    'witness_report',
    'patrol_report',
    'phone_radio',
    'barangay_agency_referral',
    'other'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE incident_location_certainty AS ENUM ('exact', 'approximate', 'unknown');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE field_incidents
  ADD COLUMN IF NOT EXISTS report_source incident_report_source,
  ADD COLUMN IF NOT EXISTS source_description text,
  ADD COLUMN IF NOT EXISTS location_certainty incident_location_certainty,
  ADD COLUMN IF NOT EXISTS incident_narrative text,
  ADD COLUMN IF NOT EXISTS immediate_action text,
  ADD COLUMN IF NOT EXISTS immediate_response_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS review_status incident_review_status,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_feedback text;

-- Preserve pre-workflow incident records as approved history. Newly inserted
-- records receive the draft default after this backfill.
UPDATE field_incidents
SET review_status = 'approved'
WHERE review_status IS NULL;

ALTER TABLE field_incidents
  ALTER COLUMN violation_type DROP NOT NULL,
  ALTER COLUMN priority DROP NOT NULL,
  ALTER COLUMN status SET DEFAULT 'Open',
  ALTER COLUMN review_status SET DEFAULT 'draft',
  ALTER COLUMN review_status SET NOT NULL;

DO $$ BEGIN
  ALTER TABLE field_incidents
    ADD CONSTRAINT fk_field_incidents_reviewed_by
    FOREIGN KEY (reviewed_by) REFERENCES users(user_id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE field_incidents
    ADD CONSTRAINT ck_field_incidents_operational_status
    CHECK (status IN ('Open', 'Investigating', 'Resolved', 'Archived'))
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE field_incidents
    ADD CONSTRAINT ck_field_incidents_location_range
    CHECK (location IS NULL OR (
      ST_X(location) BETWEEN -180 AND 180
      AND ST_Y(location) BETWEEN -90 AND 90
    ))
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE field_incidents
  VALIDATE CONSTRAINT ck_field_incidents_operational_status,
  VALIDATE CONSTRAINT ck_field_incidents_location_range;

CREATE INDEX IF NOT EXISTS idx_incidents_review_status_date
  ON field_incidents(review_status, reported_at);
CREATE INDEX IF NOT EXISTS idx_incidents_reporter_review_status
  ON field_incidents(reported_by, review_status);

COMMIT;
