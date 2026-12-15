-- Migration 020 post-check. READ-ONLY: run in a read-only session (PGOPTIONS='-c default_transaction_read_only=on').
-- Counts and both md5 values must equal the pre-check exactly.
\set ON_ERROR_STOP on
SET TIME ZONE 'UTC';
SET DateStyle = 'ISO, YMD';
SET extra_float_digits = 3;
BEGIN READ ONLY;

\echo '1. Structure (all must be t)'
SELECT
  to_regtype('public.assessment_lifecycle_status') IS NOT NULL AS has_type,
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'effectiveness_assessments'
     AND column_name IN ('lifecycle_status', 'lifecycle_changed_at', 'lifecycle_changed_by', 'lifecycle_reason')) = 4 AS has_4_columns,
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'effectiveness_assessments'
     AND column_name = 'lifecycle_status' AND is_nullable = 'NO' AND column_default LIKE '''active''%') AS status_not_null_default_active,
  EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'effectiveness_lifecycle_action_chk' AND convalidated) AS has_validated_check,
  (SELECT count(*) FROM pg_constraint WHERE conrelid = 'effectiveness_assessments'::regclass AND contype = 'f'
     AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'effectiveness_assessments'::regclass AND attname = 'lifecycle_changed_by')]::smallint[]) = 1 AS has_one_fk,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_effectiveness_lifecycle_guard' AND tgenabled = 'O') AS has_assessment_guard,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_meat_responses_inactive_guard' AND tgenabled = 'O') AS has_response_guard,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_effectiveness_updated_at' AND tgenabled = 'O') AS updated_at_trigger_kept,
  to_regclass('public.idx_effectiveness_recognized') IS NOT NULL AS has_index;

\echo '2. Lifecycle state. Immediately after the first run: every assessment active, no attribution (must be t)'
SELECT count(*) FILTER (WHERE lifecycle_status = 'active' AND lifecycle_changed_at IS NULL AND lifecycle_changed_by IS NULL AND lifecycle_reason IS NULL) = count(*) AS all_active_untouched,
       count(*) FILTER (WHERE lifecycle_status = 'inactive') AS inactive
FROM effectiveness_assessments;

\echo '3. Same counts as the pre-check'
SELECT status::text AS status, count(*) FROM effectiveness_assessments GROUP BY 1 ORDER BY 1;
SELECT count(*) AS assessments, (SELECT count(*) FROM meat_assessment_responses) AS responses FROM effectiveness_assessments;

\echo '4. Same fingerprints as the pre-check'
SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.assessment_id), '')) AS assessments_md5
FROM (SELECT assessment_id, mpa_id, assessment_date, submitted_by, status, evaluator_name, evaluator_organization, evaluator_role,
             notes, admin_feedback, reviewed_by, reviewed_at, returned_by, returned_at, created_at, updated_at
      FROM effectiveness_assessments) t;
SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.response_id), '')) AS responses_md5 FROM meat_assessment_responses t;

COMMIT;
