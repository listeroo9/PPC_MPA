BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'users'
      AND column_name = 'must_change_password'
      AND data_type = 'boolean'
      AND is_nullable = 'NO'
      AND column_default IN ('false', 'false::boolean')
  ) THEN
    RAISE EXCEPTION 'users.must_change_password is missing or misconfigured';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_index AS index_row
    JOIN pg_class AS table_row ON table_row.oid = index_row.indrelid
    JOIN pg_class AS index_name ON index_name.oid = index_row.indexrelid
    JOIN pg_namespace AS schema_row ON schema_row.oid = table_row.relnamespace
    WHERE schema_row.nspname = current_schema()
      AND table_row.relname = 'users'
      AND index_name.relname = 'idx_users_email_lower_unique'
      AND index_row.indisunique
      AND pg_get_expr(index_row.indexprs, index_row.indrelid) ILIKE '%lower%'
      AND pg_get_expr(index_row.indexprs, index_row.indrelid) ILIKE '%email%'
  ) THEN
    RAISE EXCEPTION 'Case-insensitive unique email index is missing';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM users
    GROUP BY lower(email)
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Case-insensitive duplicate emails exist after migration';
  END IF;
END $$;

ROLLBACK;
