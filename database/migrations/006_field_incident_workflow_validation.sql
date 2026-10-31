BEGIN;

DO $$
DECLARE
  v_invalid_status_count bigint;
  v_duplicate_analysis_count bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'field_incidents'
      AND column_name = 'review_status'
      AND udt_name = 'incident_review_status'
      AND is_nullable = 'NO'
      AND column_default LIKE '%draft%'
  ) THEN
    RAISE EXCEPTION 'field_incidents.review_status is missing or misconfigured';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_type WHERE typname = 'incident_review_status'
  ) OR (
    SELECT array_agg(enumlabel::text ORDER BY enumsortorder)
    FROM pg_enum
    WHERE enumtypid = 'incident_review_status'::regtype
  ) IS DISTINCT FROM ARRAY['draft', 'pending_review', 'approved', 'returned']::text[] THEN
    RAISE EXCEPTION 'incident_review_status values do not match the workflow contract';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint AS constraint_row
    JOIN pg_attribute AS attribute_row
      ON attribute_row.attrelid = constraint_row.conrelid
     AND attribute_row.attnum = ANY(constraint_row.conkey)
    WHERE constraint_row.conrelid = 'field_incidents'::regclass
      AND constraint_row.contype = 'f'
      AND attribute_row.attname = 'reviewed_by'
      AND constraint_row.confdeltype = 'n'
  ) THEN
    RAISE EXCEPTION 'reviewed_by must reference users with ON DELETE SET NULL';
  END IF;

  IF (
    SELECT is_nullable FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'field_incidents'
      AND column_name = 'reviewed_at'
  ) <> 'YES' OR (
    SELECT is_nullable FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'field_incidents'
      AND column_name = 'review_feedback'
  ) <> 'YES' THEN
    RAISE EXCEPTION 'review timestamp and feedback must be nullable';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(ARRAY[
      'report_source',
      'source_description',
      'location_certainty',
      'incident_narrative',
      'immediate_action',
      'immediate_response_required'
    ]) AS required_column(column_name)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns AS actual_column
      WHERE actual_column.table_schema = current_schema()
        AND actual_column.table_name = 'field_incidents'
        AND actual_column.column_name = required_column.column_name
    )
  ) THEN
    RAISE EXCEPTION 'One or more incident reporting columns are missing';
  END IF;

  SELECT count(*) INTO v_invalid_status_count
  FROM field_incidents
  WHERE review_status NOT IN ('draft', 'pending_review', 'approved', 'returned')
     OR status NOT IN ('Open', 'Investigating', 'Resolved', 'Archived');
  IF v_invalid_status_count > 0 THEN
    RAISE EXCEPTION 'Found % incidents with invalid review or operational status',
      v_invalid_status_count;
  END IF;

  SELECT count(*) INTO v_duplicate_analysis_count
  FROM (
    SELECT incident_id
    FROM field_incident_analysis
    GROUP BY incident_id
    HAVING count(*) > 1
  ) AS duplicate_rows;
  IF v_duplicate_analysis_count > 0 THEN
    RAISE EXCEPTION 'Analysis is not one-to-one with incidents';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM geometry_columns
    WHERE f_table_schema = current_schema()
      AND f_table_name = 'field_incidents'
      AND f_geometry_column = 'location'
      AND type = 'POINT'
      AND srid = 4326
  ) THEN
    RAISE EXCEPTION 'field_incidents.location must remain POINT(4326)';
  END IF;
END $$;

ROLLBACK;
