-- Migration 020 pre-check. READ-ONLY: run in a read-only session (PGOPTIONS='-c default_transaction_read_only=on').
-- Record every result; the post-check must reproduce the counts and both md5 values exactly.
\set ON_ERROR_STOP on
SET TIME ZONE 'UTC';
SET DateStyle = 'ISO, YMD';
SET extra_float_digits = 3;
BEGIN READ ONLY;

\echo '1. Server and session'
SELECT current_setting('server_version') AS server_version,
       (SELECT extversion FROM pg_extension WHERE extname = 'postgis') AS postgis,
       current_setting('transaction_read_only') AS read_only;

\echo '2. Expected migration state: 018 and 019 present, 020 absent (all must be t)'
SELECT
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'deleted_at') AS has_018,
  to_regclass('public.activity_icons') IS NOT NULL AS has_019,
  to_regtype('public.assessment_lifecycle_status') IS NULL AS no_020_type,
  NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'effectiveness_assessments' AND column_name LIKE 'lifecycle%') AS no_020_columns,
  NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname IN ('trg_effectiveness_lifecycle_guard', 'trg_meat_responses_inactive_guard')) AS no_020_triggers,
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'effectiveness_assessments') = 16 AS assessments_has_16_columns,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_effectiveness_updated_at' AND NOT tgisinternal) AS has_updated_at_trigger,
  (SELECT count(*) FROM meat_items) = 48 AS catalog_has_48_items;

\echo '3. Assessments by workflow status, and responses'
SELECT status::text AS status, count(*) FROM effectiveness_assessments GROUP BY 1 ORDER BY 1;
SELECT count(*) AS assessments, (SELECT count(*) FROM meat_assessment_responses) AS responses FROM effectiveness_assessments;

\echo '4. Preservation fingerprints (record both values)'
SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.assessment_id), '')) AS assessments_md5
FROM (SELECT assessment_id, mpa_id, assessment_date, submitted_by, status, evaluator_name, evaluator_organization, evaluator_role,
             notes, admin_feedback, reviewed_by, reviewed_at, returned_by, returned_at, created_at, updated_at
      FROM effectiveness_assessments) t;
SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.response_id), '')) AS responses_md5 FROM meat_assessment_responses t;

\echo '5. Open transactions (no query text). Anything older than a few seconds: wait'
SELECT pid, state, now() - xact_start AS age FROM pg_stat_activity
WHERE xact_start IS NOT NULL AND pid <> pg_backend_pid() ORDER BY 3 DESC;

\echo '6. Size (020 adds no table copy; for the record)'
SELECT pg_size_pretty(pg_database_size(current_database())) AS database_size,
       pg_size_pretty(pg_total_relation_size('effectiveness_assessments')) AS assessments_size;

COMMIT;
