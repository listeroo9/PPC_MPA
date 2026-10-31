-- Phase 10B-4: approval, target, notification, and transaction-integrity alignment.
-- Requires migrations 001_component_boundary_versions through 003_provenance_ecosystem_alignment.
-- Commit enum additions before using their new labels in schema expressions.

BEGIN;
ALTER TYPE approval_request_type ADD VALUE IF NOT EXISTS 'mpa';
ALTER TYPE approval_request_type ADD VALUE IF NOT EXISTS 'mpa_component';

ALTER TYPE approval_action ADD VALUE IF NOT EXISTS 'archive';
ALTER TYPE approval_action ADD VALUE IF NOT EXISTS 'retire';
ALTER TYPE approval_action ADD VALUE IF NOT EXISTS 'reactivate';
COMMIT;

BEGIN;

ALTER TABLE approval_requests
  ADD COLUMN IF NOT EXISTS target_mpa_id uuid,
  ADD COLUMN IF NOT EXISTS target_spatial_component_id uuid,
  ADD COLUMN IF NOT EXISTS target_boundary_version_id uuid,
  ADD COLUMN IF NOT EXISTS target_ordinance_id uuid,
  ADD COLUMN IF NOT EXISTS result_mpa_id uuid,
  ADD COLUMN IF NOT EXISTS result_spatial_component_id uuid,
  ADD COLUMN IF NOT EXISTS result_boundary_version_id uuid,
  ADD COLUMN IF NOT EXISTS result_ordinance_id uuid,
  ADD COLUMN IF NOT EXISTS decision_note text,
  ADD COLUMN IF NOT EXISTS approved_snapshot jsonb;

-- Preserve reviewer attribution for finalized workflow history. User accounts
-- should be deactivated rather than deleted, consistent with requester retention.
ALTER TABLE approval_requests
  DROP CONSTRAINT IF EXISTS approval_requests_reviewer_id_fkey;
DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT fk_approval_requests_reviewer
    FOREIGN KEY (reviewer_id) REFERENCES users(user_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT fk_approval_requests_target_mpa
    FOREIGN KEY (target_mpa_id) REFERENCES mpas(mpa_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT fk_approval_requests_target_component
    FOREIGN KEY (target_spatial_component_id)
    REFERENCES mpa_spatial_components(spatial_component_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT fk_approval_requests_target_component_mpa
    FOREIGN KEY (target_spatial_component_id, target_mpa_id)
    REFERENCES mpa_spatial_components(spatial_component_id, mpa_id)
    ON DELETE RESTRICT
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT fk_approval_requests_target_boundary_version
    FOREIGN KEY (target_boundary_version_id)
    REFERENCES mpa_component_boundary_versions(boundary_version_id)
    ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT fk_approval_requests_target_boundary_component
    FOREIGN KEY (target_boundary_version_id, target_spatial_component_id)
    REFERENCES mpa_component_boundary_versions(boundary_version_id, spatial_component_id)
    ON DELETE RESTRICT
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT fk_approval_requests_target_ordinance
    FOREIGN KEY (target_ordinance_id) REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT fk_approval_requests_result_mpa
    FOREIGN KEY (result_mpa_id) REFERENCES mpas(mpa_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT fk_approval_requests_result_component
    FOREIGN KEY (result_spatial_component_id)
    REFERENCES mpa_spatial_components(spatial_component_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT fk_approval_requests_result_component_mpa
    FOREIGN KEY (result_spatial_component_id, target_mpa_id)
    REFERENCES mpa_spatial_components(spatial_component_id, mpa_id)
    ON DELETE RESTRICT
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT fk_approval_requests_result_boundary_version
    FOREIGN KEY (result_boundary_version_id)
    REFERENCES mpa_component_boundary_versions(boundary_version_id)
    ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT fk_approval_requests_result_ordinance
    FOREIGN KEY (result_ordinance_id) REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT ck_approval_requests_target_by_type_action
    CHECK (
      (request_type <> 'mpa' OR
        (action = 'create' AND target_mpa_id IS NULL)
        OR (action <> 'create' AND target_mpa_id IS NOT NULL))
      AND (request_type <> 'mpa_component' OR
        (action = 'create' AND target_spatial_component_id IS NULL AND target_mpa_id IS NOT NULL)
        OR (action <> 'create' AND target_spatial_component_id IS NOT NULL))
      AND (request_type <> 'mpa_boundary' OR
        (target_spatial_component_id IS NOT NULL AND target_boundary_version_id IS NOT NULL))
      AND (request_type <> 'ordinance' OR
        (action = 'create' AND target_ordinance_id IS NULL)
        OR (action <> 'create' AND target_ordinance_id IS NOT NULL))
      AND (target_boundary_version_id IS NULL OR target_spatial_component_id IS NOT NULL)
      AND (target_spatial_component_id IS NULL OR target_mpa_id IS NULL OR request_type IN ('mpa_component', 'mpa_boundary'))
      AND (target_mpa_id IS NULL OR target_spatial_component_id IS NOT NULL OR request_type IN ('mpa', 'mpa_component'))
      AND (target_ordinance_id IS NULL OR request_type = 'ordinance')
    )
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT ck_approval_requests_result_by_type_action
    CHECK (
      (status <> 'approved' OR request_type <> 'mpa' OR action <> 'create' OR result_mpa_id IS NOT NULL)
      AND (status <> 'approved' OR request_type <> 'mpa_component' OR action <> 'create'
        OR result_spatial_component_id IS NOT NULL)
      AND (status <> 'approved' OR request_type <> 'mpa_boundary' OR result_boundary_version_id IS NOT NULL)
      AND (status <> 'approved' OR request_type <> 'mpa_boundary'
        OR result_boundary_version_id = target_boundary_version_id)
      AND (status <> 'approved' OR request_type <> 'ordinance' OR action <> 'create'
        OR result_ordinance_id IS NOT NULL)
      AND (result_mpa_id IS NULL OR request_type = 'mpa')
      AND (result_spatial_component_id IS NULL OR request_type = 'mpa_component')
      AND (result_boundary_version_id IS NULL OR request_type = 'mpa_boundary')
      AND (result_ordinance_id IS NULL OR request_type = 'ordinance')
      AND (status = 'approved' OR (
        result_mpa_id IS NULL
        AND result_spatial_component_id IS NULL
        AND result_boundary_version_id IS NULL
        AND result_ordinance_id IS NULL
      ))
    )
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT ck_approval_requests_decision_consistency
    CHECK (
      (
        status = 'pending'
        AND reviewer_id IS NULL
        AND reviewed_at IS NULL
      )
      OR (
        status IN ('approved', 'rejected')
        AND reviewer_id IS NOT NULL
        AND reviewed_at IS NOT NULL
        AND reviewer_id <> requester_id
      )
    )
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE approval_requests
    ADD CONSTRAINT ck_approval_requests_rejection_reason
    CHECK (
      status <> 'rejected'
      OR COALESCE(
        NULLIF(btrim(rejection_reason), ''),
        NULLIF(btrim(decision_note), '')
      ) IS NOT NULL
    )
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- A finalized request is historical workflow data. Pending requests may be
-- removed only when no other RESTRICT-linked history refers to them.
CREATE OR REPLACE FUNCTION prevent_final_approval_request_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Finalized approval request % cannot be hard-deleted',
      OLD.approval_request_id;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_final_approval_request_delete
  ON approval_requests;
CREATE TRIGGER trg_prevent_final_approval_request_delete
  BEFORE DELETE ON approval_requests
  FOR EACH ROW EXECUTE FUNCTION prevent_final_approval_request_delete();

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS spatial_component_id uuid,
  ADD COLUMN IF NOT EXISTS boundary_version_id uuid,
  ADD COLUMN IF NOT EXISTS deduplication_key text;

DO $$ BEGIN
  ALTER TABLE notifications
    ADD CONSTRAINT fk_notifications_spatial_component
    FOREIGN KEY (spatial_component_id)
    REFERENCES mpa_spatial_components(spatial_component_id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE notifications
    ADD CONSTRAINT fk_notifications_boundary_version
    FOREIGN KEY (boundary_version_id)
    REFERENCES mpa_component_boundary_versions(boundary_version_id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS approval_request_id uuid;

DO $$ BEGIN
  ALTER TABLE audit_logs
    ADD CONSTRAINT fk_audit_logs_approval_request
    FOREIGN KEY (approval_request_id)
    REFERENCES approval_requests(approval_request_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_approval_requests_requester_status_submitted
  ON approval_requests (requester_id, status, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_approval_requests_pending_queue
  ON approval_requests (request_type, submitted_at)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_approval_requests_target_mpa
  ON approval_requests (target_mpa_id)
  WHERE target_mpa_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_approval_requests_target_component
  ON approval_requests (target_spatial_component_id)
  WHERE target_spatial_component_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_approval_requests_target_boundary_version
  ON approval_requests (target_boundary_version_id)
  WHERE target_boundary_version_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_approval_requests_target_ordinance
  ON approval_requests (target_ordinance_id)
  WHERE target_ordinance_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_approval_requests_pending_boundary_version
  ON approval_requests (target_boundary_version_id)
  WHERE request_type = 'mpa_boundary'
    AND status = 'pending'
    AND target_boundary_version_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_request
  ON notifications (request_id)
  WHERE request_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_deduplication_key
  ON notifications (deduplication_key)
  WHERE deduplication_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_audit_logs_approval_request
  ON audit_logs (approval_request_id)
  WHERE approval_request_id IS NOT NULL;

COMMENT ON COLUMN approval_requests.target_entity_type IS
  'Legacy generic target compatibility fields. New backend writes should use typed target_* columns.';
COMMENT ON COLUMN approval_requests.target_entity_id IS
  'Legacy generic target compatibility field; typed target references provide relational integrity for new workflows.';
COMMENT ON COLUMN approval_requests.target_mpa_id IS
  'Existing MPA target for update/archive workflows; omitted for create until result_mpa_id is recorded.';
COMMENT ON COLUMN approval_requests.target_spatial_component_id IS
  'Exact component target for component lifecycle and boundary revision workflows.';
COMMENT ON COLUMN approval_requests.target_boundary_version_id IS
  'Exact proposed boundary version for approval; component/version composite FK prevents mismatched targets.';
COMMENT ON COLUMN approval_requests.target_ordinance_id IS
  'Existing ordinance target for update/retire/reactivate workflows; omitted for create until result_ordinance_id is recorded.';
COMMENT ON COLUMN approval_requests.result_mpa_id IS
  'Normalized MPA created by an approved MPA create request.';
COMMENT ON COLUMN approval_requests.result_spatial_component_id IS
  'Normalized component created by an approved component create request.';
COMMENT ON COLUMN approval_requests.result_boundary_version_id IS
  'Boundary version that was actually promoted by an approved boundary request; normally the exact proposed target version.';
COMMENT ON COLUMN approval_requests.result_ordinance_id IS
  'Normalized ordinance created by an approved ordinance create request.';
COMMENT ON COLUMN approval_requests.proposed_payload IS
  'Submission-time JSONB snapshot. Typed target/result columns hold query-critical identity and FKs.';
COMMENT ON COLUMN approval_requests.previous_snapshot IS
  'Pre-change JSONB snapshot retained for update/lifecycle review and history.';
COMMENT ON COLUMN approval_requests.approved_snapshot IS
  'Optional snapshot of committed normalized state when approval transforms the proposal; the backend must preserve it after finalization.';
COMMENT ON COLUMN approval_requests.decision_note IS
  'Human-readable final decision context. Rejections also retain their explicit rejection_reason for Staff tracking.';
COMMENT ON COLUMN approval_requests.requester_id IS
  'Explicit submitting user; indexed with status and submitted_at for Staff request tracking.';
COMMENT ON COLUMN approval_requests.reviewer_id IS
  'Final decision actor. Self-approval is prohibited; user deletion is restricted to preserve attribution.';
COMMENT ON COLUMN approval_requests.status IS
  'Only pending, approved, and rejected. Final rows are retained; dynamic lifecycle eligibility is checked transactionally by the backend.';
COMMENT ON COLUMN notifications.request_id IS
  'Optional approval request link; SET NULL preserves delivered notification if a pending request is removed.';
COMMENT ON COLUMN notifications.deduplication_key IS
  'Optional stable backend-supplied retry key; unique when non-NULL to prevent duplicate workflow notifications.';
COMMENT ON COLUMN notifications.spatial_component_id IS
  'Optional typed component context; SET NULL preserves the delivered notification if context is removed.';
COMMENT ON COLUMN notifications.boundary_version_id IS
  'Optional typed boundary-version context; SET NULL preserves the delivered notification if context is removed.';
COMMENT ON COLUMN audit_logs.approval_request_id IS
  'Explicit approval-decision traceability. RESTRICT prevents deleting a linked request and losing the audit association.';
COMMENT ON TABLE approval_requests IS
  'Retained workflow requests with submission/decision context. Final rows cannot be hard-deleted; the backend must prevent edits after finalization and commit entity changes, result links, decision, audit, and notification atomically.';

-- Use request_type plus action for MPA create/update/archive; component
-- create/update/retire/reactivate; boundary proposal; and ordinance
-- create/update/retire/reactivate. Legal repeal remains an ordinance legal_status,
-- never an administrative retire action.
-- The generic target columns and snapshots remain for compatibility; do not make
-- JSONB the only source of query-critical target identity.
-- Database constraints preserve final decision shape and block final hard-delete,
-- but do not freeze final-row columns; the backend must make finalized requests
-- immutable and allow edits only to pending requests under controlled rules.
-- No approved_snapshot is required for every request: preserve proposed_payload,
-- previous_snapshot, normalized result IDs, decision metadata, and the linked audit.
-- Current frontend separates Staff submission from Admin review, so a requester
-- cannot decide their own request. Backend must also enforce role authorization.
-- Boundary approval must, in one transaction: lock the pending request; lock the
-- component/current version; validate the proposal; historicalize old current;
-- promote/verify the proposal; finalize the request; append audit; enqueue/create
-- notification. The existing unique-current partial index remains authoritative
-- under races. MPA/ordinance create or update, result IDs, request status, audit,
-- and notifications likewise commit atomically.
-- Do not duplicate pending-request uniqueness for broad MPA/ordinance updates;
-- only one pending approval is enforced for an exact proposed boundary version.
-- Role enforcement, state eligibility, and pending-request edits are backend policy.

COMMIT;
