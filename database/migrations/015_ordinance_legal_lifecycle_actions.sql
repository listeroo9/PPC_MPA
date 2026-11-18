-- Phase 2B B8b: dedicated approval actions for Staff-proposed ordinance legal lifecycle operations.
-- Requires migrations 001 through 014 (approval_requests from 004, decision constraints from 010).
--
-- Adds the approval_action labels 'amend', 'replace' and 'repeal'. They are legal-layer operations on an
-- existing ordinance: the approval creates the new legal instrument (an ordinance) plus an amends, replaces or
-- repeals relationship to the target. They are deliberately NOT 'update' (a correction of the same record) and
-- NOT 'retire' (administrative availability, which never changes legal status).
--
-- Compatibility: ALTER TYPE ... ADD VALUE IF NOT EXISTS needs PostgreSQL 9.3+; running it inside a transaction block
-- needs PostgreSQL 12+, and a new label cannot be used until that transaction commits, which is why the labels are
-- committed first and only then referenced by the constraints below (the same two-step pattern as migration 004).
-- Enum labels cannot be removed, so this migration is roll-forward only.
--
-- Existing rows cannot carry the new labels, so every historical approval request stays valid and unchanged.
-- Existing constraints already require a target ordinance for any non-create ordinance action
-- (ck_approval_requests_target_by_type_action) and allow result_ordinance_id only on ordinance requests
-- (ck_approval_requests_result_by_type_action); the constraints below add what is specific to the legal actions.
-- No data and no other table is touched. Idempotent.

BEGIN;
ALTER TYPE approval_action ADD VALUE IF NOT EXISTS 'amend';
ALTER TYPE approval_action ADD VALUE IF NOT EXISTS 'replace';
ALTER TYPE approval_action ADD VALUE IF NOT EXISTS 'repeal';
COMMIT;

BEGIN;

-- Valid only for ordinance requests, and always about an existing target ordinance.
DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT ck_approval_requests_legal_lifecycle_target
    CHECK (
      action NOT IN ('amend', 'replace', 'repeal')
      OR (request_type = 'ordinance' AND target_ordinance_id IS NOT NULL)
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- An approved legal-layer request must reference the new instrument it created.
DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT ck_approval_requests_legal_lifecycle_result
    CHECK (
      action NOT IN ('amend', 'replace', 'repeal')
      OR status <> 'approved'
      OR result_ordinance_id IS NOT NULL
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

COMMENT ON CONSTRAINT ck_approval_requests_legal_lifecycle_target ON approval_requests IS
  'amend/replace/repeal are ordinance-only and require target_ordinance_id (the ordinance being amended, replaced or repealed).';
COMMENT ON CONSTRAINT ck_approval_requests_legal_lifecycle_result ON approval_requests IS
  'An approved amend/replace/repeal records result_ordinance_id (the new legal instrument). It never rewrites ordinances.legal_status.';

COMMIT;
