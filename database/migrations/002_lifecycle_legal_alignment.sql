-- Phase 10B-2: additive lifecycle and legal-schema alignment.
-- Requires 001_component_boundary_versions.sql to be applied first.

BEGIN;

DO $$ BEGIN
  CREATE TYPE ordinance_lifecycle_status AS ENUM ('active', 'retired');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TYPE ordinance_rule_type ADD VALUE IF NOT EXISTS 'permitted';

ALTER TABLE mpas
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by uuid,
  ADD COLUMN IF NOT EXISTS archive_reason text;

DO $$ BEGIN
  ALTER TABLE mpas
    ADD CONSTRAINT fk_mpas_archived_by
    FOREIGN KEY (archived_by) REFERENCES users(user_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE mpas
  DROP CONSTRAINT IF EXISTS ck_mpas_archived_requires_timestamp;

-- Preserve editable legacy archived MPAs when their historical date is unknown.
CREATE OR REPLACE FUNCTION require_mpa_archive_timestamp()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'archived' AND NEW.archived_at IS NULL THEN
      RAISE EXCEPTION 'Archiving a new MPA requires archived_at'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status = 'archived' AND NEW.archived_at IS NULL
        AND (OLD.status IS DISTINCT FROM 'archived' OR OLD.archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Archiving an MPA requires archived_at; an existing archive date cannot be cleared'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_require_mpa_archive_timestamp ON mpas;
CREATE TRIGGER trg_require_mpa_archive_timestamp
  BEFORE INSERT OR UPDATE OF status, archived_at ON mpas
  FOR EACH ROW EXECUTE FUNCTION require_mpa_archive_timestamp();

DO $$ BEGIN
  ALTER TABLE mpas
    ADD CONSTRAINT ck_mpas_nonarchived_clears_archive_metadata
    CHECK (
      status = 'archived'
      OR (archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL)
    )
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE mpa_spatial_components
    ADD CONSTRAINT ck_mpa_components_retired_requires_timestamp
    CHECK (status <> 'retired' OR retired_at IS NOT NULL)
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE mpa_spatial_components
    ADD CONSTRAINT ck_mpa_components_active_clears_retirement_metadata
    CHECK (
      status = 'retired'
      OR (retired_at IS NULL AND retired_by IS NULL AND retirement_reason IS NULL)
    )
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE ordinances
  ADD COLUMN IF NOT EXISTS lifecycle_status ordinance_lifecycle_status NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS retired_at timestamptz,
  ADD COLUMN IF NOT EXISTS retired_by uuid,
  ADD COLUMN IF NOT EXISTS retirement_reason text;

DO $$ BEGIN
  ALTER TABLE ordinances
    ADD CONSTRAINT fk_ordinances_retired_by
    FOREIGN KEY (retired_by) REFERENCES users(user_id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE ordinances
    ADD CONSTRAINT ck_ordinances_retired_requires_timestamp
    CHECK (lifecycle_status <> 'retired' OR retired_at IS NOT NULL)
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE ordinances
    ADD CONSTRAINT ck_ordinances_active_clears_retirement_metadata
    CHECK (
      lifecycle_status = 'retired'
      OR (retired_at IS NULL AND retired_by IS NULL AND retirement_reason IS NULL)
    )
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE ordinance_relationships
  ADD COLUMN IF NOT EXISTS effective_date date,
  ADD COLUMN IF NOT EXISTS note text;

CREATE INDEX IF NOT EXISTS idx_ordinances_lifecycle_legal_status
  ON ordinances (lifecycle_status, legal_status);

CREATE INDEX IF NOT EXISTS idx_mpa_components_status
  ON mpa_spatial_components (status);

COMMENT ON COLUMN mpas.archived_at IS
  'Timestamp for the current archived state only. Clear archived_at, archived_by, and archive_reason on reactivation; retain event history in audit_logs.';
COMMENT ON COLUMN mpas.archived_by IS
  'Actor for the current archive event. RESTRICT preserves attribution; deactivate users rather than deleting them.';
COMMENT ON COLUMN mpas.archive_reason IS
  'Reason for the current archive event; historical reasons belong in audit_logs.';
COMMENT ON COLUMN mpas.deleted_at IS
  'Legacy soft-delete compatibility only; it is not an archive timestamp or lifecycle substitute.';
COMMENT ON COLUMN mpa_spatial_components.retired_at IS
  'Timestamp for the current retired state only. Clear current retirement metadata on reactivation; preserve the component ID and boundary-version history.';
COMMENT ON COLUMN mpa_spatial_components.retired_by IS
  'Actor for the current component retirement. RESTRICT preserves attribution; deactivate users rather than deleting them.';
COMMENT ON COLUMN mpa_spatial_components.retirement_reason IS
  'Reason for the current component retirement; historical lifecycle events belong in audit_logs.';
COMMENT ON COLUMN mpa_spatial_components.source_ordinance_id IS
  'Establishing ordinance should be linked to the component MPA. Cross-table association validation is performed by backend/service logic and validation SQL.';
COMMENT ON COLUMN ordinances.legal_status IS
  'Legal/history meaning (active, amended, replaced, repealed); independent of administrative lifecycle_status.';
COMMENT ON COLUMN ordinances.lifecycle_status IS
  'Administrative availability in the system (active or retired). Retirement never changes legal_status; reactivation retains ordinance identity and legal relationships.';
COMMENT ON COLUMN ordinances.retired_at IS
  'Timestamp for the current administrative retirement only. Clear current retirement metadata on reactivation; retain event history in audit_logs.';
COMMENT ON COLUMN ordinances.retired_by IS
  'Actor for current administrative retirement. RESTRICT preserves attribution; deactivate users rather than deleting them.';
COMMENT ON COLUMN ordinances.retirement_reason IS
  'Reason for current administrative retirement; historical lifecycle events belong in audit_logs.';
COMMENT ON COLUMN ordinances.is_active IS
  'Deprecated compatibility flag retained for legacy clients. It has historically overlapped legal and administrative semantics; lifecycle_status is the administrative source of truth for new backend integrations.';
COMMENT ON COLUMN ordinances.deleted_at IS
  'Legacy soft-delete compatibility only; it is distinct from legal repeal and administrative retirement.';
COMMENT ON COLUMN ordinance_relationships.effective_date IS
  'Legal effective date of this relationship; distinct from relationship creation time.';
COMMENT ON COLUMN ordinance_relationships.note IS
  'Relationship context or explanatory note.';
COMMENT ON COLUMN ordinance_rules.spatial_component_id IS
  'NULL means the rule applies to the entire MPA; non-NULL means exact scope to this component. The component MPA must be linked to the rule ordinance through ordinance_mpas; enforce on future writes in backend/service validation.';
COMMENT ON COLUMN ordinance_mpas.is_primary IS
  'Association annotation only. The current product does not require exactly one primary ordinance per MPA; no uniqueness constraint is imposed.';
COMMENT ON TABLE audit_logs IS
  'Append-oriented historical event stream. MPA archive, component retirement, and ordinance administrative lifecycle columns describe only current state.';

-- Same-MPA legality is many-to-many and crosses ordinance_mpas, ordinance_rules,
-- mpa_spatial_components, and boundary history. Backend writes must validate that
-- each scoped rule component and each component establishing/revision source
-- ordinance is linked to that component MPA. Migration validation also queries
-- these predicates without altering or rejecting historical links.
-- Existing relationships keep their source/target uniqueness and no-self-link constraints.
-- Existing is_active data is not backfilled: it previously mixed legal and
-- administrative state and cannot be mapped losslessly to lifecycle_status.
-- Reactivation preserves IDs and history, sets lifecycle status active, and clears
-- current lifecycle timestamp/actor/reason; audit_logs retains past events.

COMMIT;
