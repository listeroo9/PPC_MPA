-- Puerto Princesa MPA Dynamic Management and Spatial Information System
-- PostgreSQL 18 + PostGIS physical schema
-- This file creates structure only. It does not migrate prototype data.
-- Large source files belong in object storage or a filesystem; storage_key is required.

BEGIN;

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$ BEGIN CREATE TYPE user_status AS ENUM ('active', 'inactive', 'suspended'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE mpa_status AS ENUM ('active', 'pending', 'review', 'archived'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE geometry_lifecycle_status AS ENUM ('candidate', 'needs_review', 'verified', 'published', 'rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE verification_status AS ENUM ('unreviewed', 'reviewed', 'verified', 'rejected', 'unresolved'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE ordinance_status AS ENUM ('active', 'amended', 'replaced', 'repealed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE ordinance_rule_type AS ENUM ('prohibited', 'conditional', 'exception', 'penalty', 'management', 'governance', 'other'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE ordinance_relationship_type AS ENUM ('amends', 'replaces', 'repeals', 'references'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE coordinate_source_type AS ENUM ('geographic-dms', 'geographic-decimal', 'projected', 'local-grid', 'bearing-distance', 'unknown'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE spatial_point_status AS ENUM ('unresolved', 'unreviewed', 'verified', 'rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE assessment_status AS ENUM ('draft', 'submitted', 'reviewed', 'returned'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE incident_review_status AS ENUM ('draft', 'pending_review', 'approved', 'returned'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE incident_report_source AS ENUM ('staff_observation', 'witness_report', 'patrol_report', 'phone_radio', 'barangay_agency_referral', 'other'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE incident_location_certainty AS ENUM ('exact', 'approximate', 'unknown'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE approval_request_type AS ENUM ('ordinance', 'mpa_boundary'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE approval_action AS ENUM ('create', 'update', 'delete'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE approval_status AS ENUM ('pending', 'approved', 'rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TABLE IF NOT EXISTS roles (
  role_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role_code varchar(32) NOT NULL UNIQUE,
  role_name varchar(100) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  user_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role_id uuid NOT NULL REFERENCES roles(role_id) ON DELETE RESTRICT,
  email varchar(320) NOT NULL UNIQUE,
  display_name varchar(200) NOT NULL,
  password_hash text,
  must_change_password boolean NOT NULL DEFAULT false,
  status user_status NOT NULL DEFAULT 'active',
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mpas (
  mpa_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_mpa_id varchar(100) UNIQUE,
  name varchar(255) NOT NULL,
  short_name varchar(255),
  mpa_type varchar(64) NOT NULL,
  sitio varchar(255),
  barangay varchar(255),
  municipality varchar(255),
  province varchar(255),
  declared_area_ha numeric(14, 4),
  location_description text,
  status mpa_status NOT NULL DEFAULT 'active',
  date_established date,
  public_description text,
  public_history text,
  created_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT ck_mpas_declared_area_nonnegative
    CHECK (declared_area_ha IS NULL OR declared_area_ha >= 0)
);

CREATE TABLE IF NOT EXISTS ordinances (
  ordinance_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_ordinance_id varchar(100) UNIQUE,
  ordinance_number varchar(100) NOT NULL,
  title text NOT NULL,
  summary text,
  date_enacted date,
  effectivity_date date,
  issuing_body varchar(255) NOT NULL,
  source_reference text,
  legal_status ordinance_status NOT NULL DEFAULT 'active',
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE IF NOT EXISTS mpa_geometries (
  geometry_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mpa_id uuid NOT NULL REFERENCES mpas(mpa_id) ON DELETE RESTRICT,
  geometry geometry(MULTIPOLYGON, 4326),
  geometry_status geometry_lifecycle_status NOT NULL DEFAULT 'candidate',
  verification_status verification_status NOT NULL DEFAULT 'unreviewed',
  source_type varchar(64),
  is_current boolean NOT NULL DEFAULT false,
  verified_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  verified_at timestamptz,
  created_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    is_current = false
    OR (
      geometry IS NOT NULL
      AND geometry_status IN ('verified', 'published')
      AND verification_status = 'verified'
    )
  )
);

CREATE TABLE IF NOT EXISTS mpa_spatial_components (
  spatial_component_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mpa_id uuid NOT NULL REFERENCES mpas(mpa_id) ON DELETE RESTRICT,
  ordinance_id uuid REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  parent_component_id uuid REFERENCES mpa_spatial_components(spatial_component_id) ON DELETE RESTRICT,
  name varchar(255) NOT NULL,
  component_type varchar(100) NOT NULL,
  zone_name varchar(255),
  site_name varchar(255),
  boundary_description text,
  boundary geometry(MULTIPOLYGON, 4326),
  geometry_status geometry_lifecycle_status NOT NULL DEFAULT 'candidate',
  verification_status verification_status NOT NULL DEFAULT 'unreviewed',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ordinance_mpas (
  ordinance_id uuid NOT NULL REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  mpa_id uuid NOT NULL REFERENCES mpas(mpa_id) ON DELETE RESTRICT,
  relationship_scope varchar(64) NOT NULL DEFAULT 'applicable',
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ordinance_id, mpa_id)
);

CREATE TABLE IF NOT EXISTS source_documents (
  source_document_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ordinance_id uuid NOT NULL REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  file_name varchar(500) NOT NULL,
  document_type varchar(100),
  mime_type varchar(150),
  storage_key text NOT NULL,
  page_count integer CHECK (page_count IS NULL OR page_count >= 0),
  checksum varchar(128),
  uploaded_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  verification_status verification_status NOT NULL DEFAULT 'unreviewed',
  metadata jsonb
);

CREATE TABLE IF NOT EXISTS ordinance_dates (
  ordinance_date_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ordinance_id uuid NOT NULL REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  date_role varchar(64) NOT NULL,
  date_value date NOT NULL,
  source_document_id uuid REFERENCES source_documents(source_document_id) ON DELETE SET NULL,
  source_page integer CHECK (source_page IS NULL OR source_page > 0),
  verification_status verification_status NOT NULL DEFAULT 'unreviewed',
  provenance jsonb
);

CREATE TABLE IF NOT EXISTS ordinance_sections (
  section_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ordinance_id uuid NOT NULL REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  source_document_id uuid REFERENCES source_documents(source_document_id) ON DELETE SET NULL,
  section_label varchar(100) NOT NULL,
  sequence_number integer NOT NULL CHECK (sequence_number >= 0),
  title text,
  content text NOT NULL,
  category varchar(80),
  source_page integer CHECK (source_page IS NULL OR source_page > 0),
  source_reference text,
  verification_status verification_status NOT NULL DEFAULT 'unreviewed',
  provenance jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ordinance_id, section_label)
);

CREATE TABLE IF NOT EXISTS ordinance_rules (
  rule_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ordinance_id uuid NOT NULL REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  section_id uuid REFERENCES ordinance_sections(section_id) ON DELETE RESTRICT,
  spatial_component_id uuid REFERENCES mpa_spatial_components(spatial_component_id) ON DELETE RESTRICT,
  source_document_id uuid REFERENCES source_documents(source_document_id) ON DELETE SET NULL,
  rule_type ordinance_rule_type NOT NULL,
  description text NOT NULL,
  scope varchar(80),
  icon_key varchar(100),
  source_page integer CHECK (source_page IS NULL OR source_page > 0),
  verification_status verification_status NOT NULL DEFAULT 'unreviewed',
  provenance jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ordinance_relationships (
  relationship_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_ordinance_id uuid NOT NULL REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  target_ordinance_id uuid NOT NULL REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  relationship_type ordinance_relationship_type NOT NULL,
  affected_section varchar(100),
  source_document_id uuid REFERENCES source_documents(source_document_id) ON DELETE SET NULL,
  source_page integer CHECK (source_page IS NULL OR source_page > 0),
  source_reference text,
  verification_status verification_status NOT NULL DEFAULT 'unreviewed',
  created_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_ordinance_id, target_ordinance_id, relationship_type),
  CHECK (source_ordinance_id <> target_ordinance_id)
);

CREATE TABLE IF NOT EXISTS ordinance_declared_areas (
  declared_area_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ordinance_id uuid NOT NULL REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  spatial_component_id uuid REFERENCES mpa_spatial_components(spatial_component_id) ON DELETE RESTRICT,
  source_document_id uuid REFERENCES source_documents(source_document_id) ON DELETE SET NULL,
  area_name varchar(255),
  declared_value numeric(14,4) NOT NULL CHECK (declared_value >= 0),
  unit varchar(32) NOT NULL,
  scope text,
  area_type varchar(80),
  source_page integer CHECK (source_page IS NULL OR source_page > 0),
  verification_status verification_status NOT NULL DEFAULT 'unreviewed',
  provenance jsonb
);

CREATE TABLE IF NOT EXISTS ordinance_map_references (
  map_reference_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ordinance_id uuid NOT NULL REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  source_document_id uuid REFERENCES source_documents(source_document_id) ON DELETE SET NULL,
  label varchar(255) NOT NULL,
  reference_type varchar(64) NOT NULL,
  description text,
  source_page integer CHECK (source_page IS NULL OR source_page > 0),
  verification_status verification_status NOT NULL DEFAULT 'unreviewed',
  provenance jsonb
);

CREATE TABLE IF NOT EXISTS ordinance_spatial_sources (
  spatial_source_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ordinance_id uuid NOT NULL REFERENCES ordinances(ordinance_id) ON DELETE RESTRICT,
  spatial_component_id uuid REFERENCES mpa_spatial_components(spatial_component_id) ON DELETE RESTRICT,
  source_document_id uuid REFERENCES source_documents(source_document_id) ON DELETE SET NULL,
  source_type coordinate_source_type NOT NULL DEFAULT 'unknown',
  coordinate_table_label varchar(255),
  raw_legal_description text,
  raw_coordinate_text text,
  source_page integer CHECK (source_page IS NULL OR source_page > 0),
  source_reference text,
  axis_description text,
  units varchar(64),
  crs_raw_text text,
  datum text,
  projection text,
  grid_zone text,
  epsg_code varchar(32),
  verification_status verification_status NOT NULL DEFAULT 'unreviewed',
  unresolved_note text,
  provenance jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ordinance_spatial_points (
  spatial_point_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  spatial_source_id uuid NOT NULL REFERENCES ordinance_spatial_sources(spatial_source_id) ON DELETE RESTRICT,
  point_label varchar(100),
  raw_coordinate_text text,
  raw_row_text text,
  candidate_first text,
  candidate_second text,
  status spatial_point_status NOT NULL DEFAULT 'unresolved',
  source_note text,
  latitude numeric(10,7),
  longitude numeric(10,7),
  geometry geometry(POINT, 4326),
  verification_status verification_status NOT NULL DEFAULT 'unreviewed',
  source_page integer CHECK (source_page IS NULL OR source_page > 0),
  CHECK ((latitude IS NULL AND longitude IS NULL) OR (latitude IS NOT NULL AND longitude IS NOT NULL)),
  CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180)
);

CREATE TABLE IF NOT EXISTS effectiveness_assessments (
  assessment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mpa_id uuid NOT NULL REFERENCES mpas(mpa_id) ON DELETE RESTRICT,
  assessment_date date NOT NULL,
  submitted_by uuid NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  status assessment_status NOT NULL DEFAULT 'draft',
  evaluator_name varchar(200) NOT NULL,
  evaluator_organization varchar(255),
  evaluator_role varchar(128),
  notes text,
  admin_feedback text,
  reviewed_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  returned_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  returned_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS meat_items (
  meat_item_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_code varchar(16) NOT NULL UNIQUE,
  level_number integer NOT NULL CHECK (level_number BETWEEN 1 AND 4),
  section_code varchar(16),
  title text NOT NULL,
  guide_question text NOT NULL,
  verification_guidance text,
  max_points smallint NOT NULL CHECK (max_points IN (1, 3)),
  is_threshold boolean NOT NULL DEFAULT false,
  sequence_number integer NOT NULL UNIQUE CHECK (sequence_number > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS meat_assessment_responses (
  response_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id uuid NOT NULL REFERENCES effectiveness_assessments(assessment_id) ON DELETE CASCADE,
  meat_item_id uuid NOT NULL REFERENCES meat_items(meat_item_id) ON DELETE RESTRICT,
  actual_points smallint CHECK (actual_points IS NULL OR actual_points IN (0, 1, 3)),
  remarks text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (assessment_id, meat_item_id)
);

CREATE TABLE IF NOT EXISTS ecosystem_records (
  ecosystem_record_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mpa_id uuid NOT NULL REFERENCES mpas(mpa_id) ON DELETE RESTRICT,
  ecosystem_type varchar(64) NOT NULL,
  area_value numeric(14,4) CHECK (area_value IS NULL OR area_value >= 0),
  area_unit varchar(32) NOT NULL DEFAULT 'hectares',
  observation_date date,
  status varchar(32),
  source_reference text,
  recorded_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS field_incidents (
  incident_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mpa_id uuid REFERENCES mpas(mpa_id) ON DELETE RESTRICT,
  reported_by uuid NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  violation_type varchar(150),
  severity varchar(32),
  priority varchar(32),
  status varchar(32) NOT NULL DEFAULT 'Open',
  suspects text,
  evidence_description text,
  location_description text,
  raw_location_text text,
  location geometry(POINT, 4326),
  notes text,
  occurred_at timestamptz,
  report_source incident_report_source,
  source_description text,
  location_certainty incident_location_certainty,
  incident_narrative text,
  immediate_action text,
  immediate_response_required boolean NOT NULL DEFAULT false,
  review_status incident_review_status NOT NULL DEFAULT 'draft',
  reviewed_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  review_feedback text,
  reported_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_field_incidents_operational_status
    CHECK (status IN ('Open', 'Investigating', 'Resolved', 'Archived')),
  CONSTRAINT ck_field_incidents_location_range
    CHECK (location IS NULL OR (
      ST_X(location) BETWEEN -180 AND 180
      AND ST_Y(location) BETWEEN -90 AND 90
    ))
);

CREATE TABLE IF NOT EXISTS field_incident_analysis (
  analysis_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL UNIQUE REFERENCES field_incidents(incident_id) ON DELETE RESTRICT,
  summary text,
  recommended_action text,
  suggested_severity varchar(32),
  priority_level varchar(32),
  detected_risk_factors jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS approval_requests (
  approval_request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_request_id varchar(100),
  request_type approval_request_type NOT NULL,
  action approval_action NOT NULL,
  requester_id uuid NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  reviewer_id uuid REFERENCES users(user_id) ON DELETE SET NULL,
  target_entity_type varchar(100),
  target_entity_id uuid,
  status approval_status NOT NULL DEFAULT 'pending',
  reason text,
  rejection_reason text,
  approval_notes text,
  proposed_payload jsonb NOT NULL,
  previous_snapshot jsonb,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  notification_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id uuid NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  request_id uuid REFERENCES approval_requests(approval_request_id) ON DELETE SET NULL,
  mpa_id uuid REFERENCES mpas(mpa_id) ON DELETE SET NULL,
  ordinance_id uuid REFERENCES ordinances(ordinance_id) ON DELETE SET NULL,
  notification_type varchar(100) NOT NULL,
  title varchar(255) NOT NULL,
  message text NOT NULL,
  rejection_reason text,
  is_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);

CREATE TABLE IF NOT EXISTS audit_logs (
  audit_log_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid REFERENCES users(user_id) ON DELETE SET NULL,
  action varchar(150) NOT NULL,
  entity_type varchar(100),
  entity_id uuid,
  mpa_id uuid REFERENCES mpas(mpa_id) ON DELETE SET NULL,
  ordinance_id uuid REFERENCES ordinances(ordinance_id) ON DELETE SET NULL,
  status varchar(32) NOT NULL,
  module varchar(100),
  target_label text,
  details text,
  metadata jsonb,
  ip_address inet,
  device varchar(64),
  browser text,
  severity varchar(32),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS system_settings (
  setting_key varchar(100) PRIMARY KEY,
  setting_value jsonb NOT NULL,
  updated_by uuid REFERENCES users(user_id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_users_role_id ON users(role_id);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower_unique ON users (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_mpas_name ON mpas(name);
CREATE INDEX IF NOT EXISTS idx_mpas_mpa_type ON mpas(mpa_type);
CREATE INDEX IF NOT EXISTS idx_mpas_status ON mpas(status);
CREATE INDEX IF NOT EXISTS idx_mpas_barangay ON mpas(barangay);
CREATE INDEX IF NOT EXISTS idx_mpa_geometries_mpa_id ON mpa_geometries(mpa_id);
CREATE INDEX IF NOT EXISTS idx_mpa_geometries_status ON mpa_geometries(geometry_status);
CREATE INDEX IF NOT EXISTS idx_mpa_components_mpa_id ON mpa_spatial_components(mpa_id);
CREATE INDEX IF NOT EXISTS idx_mpa_components_ordinance_id ON mpa_spatial_components(ordinance_id);
CREATE INDEX IF NOT EXISTS idx_mpa_components_type ON mpa_spatial_components(component_type);
CREATE INDEX IF NOT EXISTS idx_ordinance_mpas_mpa_id ON ordinance_mpas(mpa_id);
CREATE INDEX IF NOT EXISTS idx_ordinances_number ON ordinances(ordinance_number);
CREATE INDEX IF NOT EXISTS idx_ordinances_status ON ordinances(legal_status);
CREATE INDEX IF NOT EXISTS idx_ordinances_date ON ordinances(date_enacted);
CREATE INDEX IF NOT EXISTS idx_source_documents_ordinance ON source_documents(ordinance_id);
CREATE INDEX IF NOT EXISTS idx_ordinance_dates_ordinance ON ordinance_dates(ordinance_id);
CREATE INDEX IF NOT EXISTS idx_ordinance_sections_ordinance ON ordinance_sections(ordinance_id);
CREATE INDEX IF NOT EXISTS idx_ordinance_sections_order ON ordinance_sections(ordinance_id, sequence_number);
CREATE INDEX IF NOT EXISTS idx_ordinance_rules_ordinance ON ordinance_rules(ordinance_id);
CREATE INDEX IF NOT EXISTS idx_ordinance_rules_type ON ordinance_rules(ordinance_id, rule_type);
CREATE INDEX IF NOT EXISTS idx_ordinance_relationships_source ON ordinance_relationships(source_ordinance_id);
CREATE INDEX IF NOT EXISTS idx_ordinance_relationships_target ON ordinance_relationships(target_ordinance_id);
CREATE INDEX IF NOT EXISTS idx_declared_areas_ordinance ON ordinance_declared_areas(ordinance_id);
CREATE INDEX IF NOT EXISTS idx_spatial_sources_ordinance ON ordinance_spatial_sources(ordinance_id);
CREATE INDEX IF NOT EXISTS idx_spatial_sources_type ON ordinance_spatial_sources(source_type);
CREATE INDEX IF NOT EXISTS idx_spatial_points_source ON ordinance_spatial_points(spatial_source_id);
CREATE INDEX IF NOT EXISTS idx_effectiveness_mpa_status_date ON effectiveness_assessments(mpa_id, status, assessment_date);
CREATE INDEX IF NOT EXISTS idx_meat_responses_assessment_id ON meat_assessment_responses(assessment_id);
CREATE INDEX IF NOT EXISTS idx_meat_responses_item_id ON meat_assessment_responses(meat_item_id);
CREATE INDEX IF NOT EXISTS idx_ecosystem_mpa_type ON ecosystem_records(mpa_id, ecosystem_type);
CREATE INDEX IF NOT EXISTS idx_incidents_mpa_status_date ON field_incidents(mpa_id, status, reported_at);
CREATE INDEX IF NOT EXISTS idx_incidents_review_status_date ON field_incidents(review_status, reported_at);
CREATE INDEX IF NOT EXISTS idx_incidents_reporter_review_status ON field_incidents(reported_by, review_status);
CREATE INDEX IF NOT EXISTS idx_approval_status_type_date ON approval_requests(status, request_type, submitted_at);
CREATE INDEX IF NOT EXISTS idx_notifications_recipient_read_date ON notifications(recipient_user_id, is_read, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_mpa_geometries_current
  ON mpa_geometries (mpa_id)
  WHERE is_current = true;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ordinances_known_identity
  ON ordinances (issuing_body, ordinance_number, date_enacted)
  WHERE date_enacted IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mpa_geometries_geometry_gist ON mpa_geometries USING GIST (geometry);
CREATE INDEX IF NOT EXISTS idx_mpa_components_boundary_gist ON mpa_spatial_components USING GIST (boundary);
CREATE INDEX IF NOT EXISTS idx_field_incidents_location_gist ON field_incidents USING GIST (location);
CREATE INDEX IF NOT EXISTS idx_ordinance_spatial_points_geometry_gist ON ordinance_spatial_points USING GIST (geometry);

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_mpas_updated_at ON mpas;
CREATE TRIGGER trg_mpas_updated_at BEFORE UPDATE ON mpas FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_ordinances_updated_at ON ordinances;
CREATE TRIGGER trg_ordinances_updated_at BEFORE UPDATE ON ordinances FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_mpa_geometries_updated_at ON mpa_geometries;
CREATE TRIGGER trg_mpa_geometries_updated_at BEFORE UPDATE ON mpa_geometries FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_mpa_components_updated_at ON mpa_spatial_components;
CREATE TRIGGER trg_mpa_components_updated_at BEFORE UPDATE ON mpa_spatial_components FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_ordinance_sections_updated_at ON ordinance_sections;
CREATE TRIGGER trg_ordinance_sections_updated_at BEFORE UPDATE ON ordinance_sections FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_ordinance_rules_updated_at ON ordinance_rules;
CREATE TRIGGER trg_ordinance_rules_updated_at BEFORE UPDATE ON ordinance_rules FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_spatial_sources_updated_at ON ordinance_spatial_sources;
CREATE TRIGGER trg_spatial_sources_updated_at BEFORE UPDATE ON ordinance_spatial_sources FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_effectiveness_updated_at ON effectiveness_assessments;
CREATE TRIGGER trg_effectiveness_updated_at BEFORE UPDATE ON effectiveness_assessments FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_meat_responses_updated_at ON meat_assessment_responses;
CREATE TRIGGER trg_meat_responses_updated_at BEFORE UPDATE ON meat_assessment_responses FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_ecosystem_updated_at ON ecosystem_records;
CREATE TRIGGER trg_ecosystem_updated_at BEFORE UPDATE ON ecosystem_records FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_incidents_updated_at ON field_incidents;
CREATE TRIGGER trg_incidents_updated_at BEFORE UPDATE ON field_incidents FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_approvals_updated_at ON approval_requests;
CREATE TRIGGER trg_approvals_updated_at BEFORE UPDATE ON approval_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO roles (role_code, role_name)
VALUES ('admin', 'Administrator'), ('staff', 'Staff')
ON CONFLICT (role_code) DO NOTHING;

COMMENT ON TABLE mpas IS 'MPA identity and non-spatial attributes. Boundary geometry is authoritative in mpa_geometries.';
COMMENT ON COLUMN mpas.mpa_type IS 'Whole-MPA classification; not an internal management zone or component type.';
COMMENT ON TABLE mpa_geometries IS 'Versioned authoritative MPA boundary geometry. At most one current row per MPA.';
COMMENT ON COLUMN mpa_geometries.geometry IS 'PostGIS MULTIPOLYGON SRID 4326; nullable and reserved for verified WGS84-compatible geometry.';
COMMENT ON COLUMN mpa_geometries.is_current IS 'Only one row per MPA may be true, enforced by a partial unique index.';
COMMENT ON COLUMN mpa_spatial_components.component_type IS 'Internal management zone/component classification, distinct from mpas.mpa_type.';
COMMENT ON COLUMN mpa_spatial_components.boundary IS 'PostGIS MULTIPOLYGON SRID 4326 for verified component geometry only.';
COMMENT ON COLUMN ordinances.date_enacted IS 'Nullable because source date may be unreadable or unresolved; no fabricated dates.';
COMMENT ON COLUMN ordinance_declared_areas.declared_value IS 'Legal/source-declared area. Never overwritten by GIS-computed area.';
COMMENT ON COLUMN ordinance_spatial_sources.raw_coordinate_text IS 'Source coordinate text preserved verbatim; no CRS inference or automatic conversion.';
COMMENT ON COLUMN ordinance_spatial_points.geometry IS 'PostGIS POINT SRID 4326 only after point verification; unresolved points remain NULL.';
COMMENT ON COLUMN approval_requests.proposed_payload IS 'Exact workflow snapshot; normalized approved data belongs in domain tables.';
COMMENT ON TABLE source_documents IS 'Core ordinance source-document registry. Binary files remain in persistent external storage.';
COMMENT ON COLUMN source_documents.storage_key IS 'Required external storage path/object key; database does not store large document binaries.';
COMMENT ON TABLE audit_logs IS 'Append-oriented audit history; references use SET NULL rather than cascade deletion.';

COMMIT;
