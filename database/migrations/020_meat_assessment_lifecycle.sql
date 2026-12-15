-- Migration 020: MEAT assessment lifecycle (Active / Inactive), separate from the workflow status.
--
-- An Admin can deactivate an assessment that was submitted or reviewed by mistake, duplicated, or created for testing, and
-- reactivate it later. Nothing is deleted. The workflow status (draft / submitted / returned / reviewed) never changes with a
-- lifecycle action. Inactive assessments are kept for historical record views, but they are excluded from recognized results
-- (public MEAT, Researcher API, analytics) by the application selectors.
--
-- Columns hold the LATEST lifecycle action (who, when, why), so the reason for a reactivation is kept as well; the full history
-- is in audit_logs (meat_assessment_deactivated / meat_assessment_reactivated).
--
-- SQL rules (the service layer enforces them too; these are the backstop):
--   * attribution is all-or-nothing, with a non-blank reason; an inactive row always has it   (effectiveness_lifecycle_action_chk)
--   * a lifecycle transition changes only lifecycle columns, with a new attribution;
--     while inactive, no assessment content and no attribution can change                   (trg_effectiveness_lifecycle_guard)
--   * responses of an inactive assessment cannot be inserted, updated, moved or deleted      (trg_meat_responses_inactive_guard)
--     (a cascade from a deleted parent is not blocked: direct database deletion is out of scope)
--
-- Additive and idempotent. Every existing assessment becomes 'active' through the column default when the column is first added;
-- re-running the migration never resets a lifecycle decision (ADD COLUMN IF NOT EXISTS does not touch existing values).
-- No existing assessment or response changes. Roll-forward only (an enum type is not removable while in use).
-- Requires: base schema (effectiveness_assessments, meat_assessment_responses, users) and set_updated_at().

BEGIN;

DO $$
BEGIN
  IF to_regclass(current_schema() || '.effectiveness_assessments') IS NULL
     OR to_regclass(current_schema() || '.meat_assessment_responses') IS NULL THEN
    RAISE EXCEPTION 'Migration 020 requires the base schema (effectiveness_assessments, meat_assessment_responses)';
  END IF;
END $$;

DO $$ BEGIN
  CREATE TYPE assessment_lifecycle_status AS ENUM ('active', 'inactive');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE effectiveness_assessments
  ADD COLUMN IF NOT EXISTS lifecycle_status assessment_lifecycle_status NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS lifecycle_changed_at timestamptz,
  ADD COLUMN IF NOT EXISTS lifecycle_changed_by uuid REFERENCES users(user_id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS lifecycle_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'effectiveness_lifecycle_action_chk' AND conrelid = 'effectiveness_assessments'::regclass
  ) THEN
    ALTER TABLE effectiveness_assessments ADD CONSTRAINT effectiveness_lifecycle_action_chk CHECK (
      (
        lifecycle_changed_at IS NULL AND lifecycle_changed_by IS NULL AND lifecycle_reason IS NULL
        AND lifecycle_status = 'active'
      )
      OR (
        lifecycle_changed_at IS NOT NULL AND lifecycle_changed_by IS NOT NULL
        AND lifecycle_reason IS NOT NULL AND btrim(lifecycle_reason) <> ''
      )
    );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION effectiveness_lifecycle_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  content_changed boolean;
  attribution_changed boolean;
BEGIN
  -- Everything except the lifecycle columns and updated_at (maintained by trg_effectiveness_updated_at).
  content_changed := (
    NEW.assessment_id, NEW.mpa_id, NEW.assessment_date, NEW.submitted_by, NEW.status,
    NEW.evaluator_name, NEW.evaluator_organization, NEW.evaluator_role, NEW.notes, NEW.admin_feedback,
    NEW.reviewed_by, NEW.reviewed_at, NEW.returned_by, NEW.returned_at, NEW.created_at
  ) IS DISTINCT FROM (
    OLD.assessment_id, OLD.mpa_id, OLD.assessment_date, OLD.submitted_by, OLD.status,
    OLD.evaluator_name, OLD.evaluator_organization, OLD.evaluator_role, OLD.notes, OLD.admin_feedback,
    OLD.reviewed_by, OLD.reviewed_at, OLD.returned_by, OLD.returned_at, OLD.created_at
  );
  attribution_changed := (NEW.lifecycle_changed_at, NEW.lifecycle_changed_by, NEW.lifecycle_reason)
    IS DISTINCT FROM (OLD.lifecycle_changed_at, OLD.lifecycle_changed_by, OLD.lifecycle_reason);

  IF NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status THEN
    -- A transition (deactivate or reactivate) is a lifecycle-only update with a fresh attribution.
    IF content_changed THEN
      RAISE EXCEPTION 'A MEAT assessment lifecycle change cannot modify assessment content' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.lifecycle_changed_at IS NULL OR NEW.lifecycle_changed_at IS NOT DISTINCT FROM OLD.lifecycle_changed_at THEN
      RAISE EXCEPTION 'A MEAT assessment lifecycle change must record a new action time' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.lifecycle_status = 'inactive' THEN
    -- An inactive assessment is frozen: no content and no attribution changes until it is reactivated.
    IF content_changed OR attribution_changed THEN
      RAISE EXCEPTION 'An inactive MEAT assessment cannot be changed until it is reactivated' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF attribution_changed THEN
    -- Active and staying active: the last lifecycle action is history and is only written by a transition.
    RAISE EXCEPTION 'MEAT assessment lifecycle attribution changes only with a lifecycle transition' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_effectiveness_lifecycle_guard ON effectiveness_assessments;
CREATE TRIGGER trg_effectiveness_lifecycle_guard
  BEFORE UPDATE ON effectiveness_assessments
  FOR EACH ROW EXECUTE FUNCTION effectiveness_lifecycle_guard();

-- Responses: the parent is read with FOR SHARE, so a write waits for (and then sees) a concurrent lifecycle change of the parent,
-- and a lifecycle change waits for a response write that already holds the share lock.
CREATE OR REPLACE FUNCTION meat_responses_inactive_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_ids uuid[];
  parent_id uuid;
  parent_lifecycle assessment_lifecycle_status;
BEGIN
  IF TG_OP = 'INSERT' THEN
    parent_ids := ARRAY[NEW.assessment_id];
  ELSIF TG_OP = 'DELETE' THEN
    parent_ids := ARRAY[OLD.assessment_id];
  ELSE
    parent_ids := ARRAY[OLD.assessment_id, NEW.assessment_id];
  END IF;
  FOREACH parent_id IN ARRAY parent_ids LOOP
    SELECT ea.lifecycle_status INTO parent_lifecycle
    FROM effectiveness_assessments AS ea
    WHERE ea.assessment_id = parent_id
    FOR SHARE;
    -- NOT FOUND: the parent is being deleted in this transaction (cascade) or is missing (the FK reports that). Not blocked here.
    IF FOUND AND parent_lifecycle = 'inactive' THEN
      RAISE EXCEPTION 'Responses of an inactive MEAT assessment cannot be changed until it is reactivated'
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_meat_responses_inactive_guard ON meat_assessment_responses;
CREATE TRIGGER trg_meat_responses_inactive_guard
  BEFORE INSERT OR UPDATE OR DELETE ON meat_assessment_responses
  FOR EACH ROW EXECUTE FUNCTION meat_responses_inactive_guard();

-- Recognized results: each MPA's latest active reviewed assessment.
CREATE INDEX IF NOT EXISTS idx_effectiveness_recognized
  ON effectiveness_assessments (mpa_id, assessment_date DESC, reviewed_at DESC)
  WHERE status = 'reviewed' AND lifecycle_status = 'active';

COMMENT ON COLUMN effectiveness_assessments.lifecycle_status IS
  'Administrative lifecycle (active/inactive), independent of the workflow status. Inactive assessments are kept for history and excluded from recognized results.';
COMMENT ON COLUMN effectiveness_assessments.lifecycle_changed_at IS 'Time of the latest lifecycle action (NULL: never changed).';
COMMENT ON COLUMN effectiveness_assessments.lifecycle_changed_by IS 'Admin who performed the latest lifecycle action.';
COMMENT ON COLUMN effectiveness_assessments.lifecycle_reason IS 'Reason given for the latest lifecycle action (deactivation or reactivation). Full history: audit_logs.';

COMMIT;
