-- Validation for 013_ecosystem_verification.sql. All fixture rows are rolled back.
BEGIN;

DO $$
DECLARE
  v_user_id uuid;
  v_mpa_id uuid;
  v_doc_ordinance_id uuid;
  v_document_id uuid;
  v_unverified uuid;
  v_a uuid;
  v_b uuid;
  v_failed boolean;
  v_count integer;
  v_missing text[];
BEGIN
  SELECT array_agg(required.column_name) INTO v_missing
  FROM (VALUES ('verification_status'), ('verified_by'), ('verified_at')) AS required(column_name)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'ecosystem_records'
      AND column_name = required.column_name
  );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'ecosystem_records is missing columns: %', v_missing;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_ecosystem_verified_release_quality')
     OR NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'uq_ecosystem_verified_baseline')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_ecosystem_verified_immutable') THEN
    RAISE EXCEPTION 'ecosystem verification constraint, index or trigger is missing';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'ecosystem_records' AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%observation_date%') THEN
    RAISE EXCEPTION 'Verified monitoring records must NOT have a uniqueness rule';
  END IF;

  INSERT INTO users (role_id, email, display_name, password_hash)
  SELECT r.role_id, 'phase7a-validation@example.invalid', 'Phase 7A Validation', 'test-hash'
  FROM roles AS r WHERE r.role_code = 'admin'
  RETURNING user_id INTO v_user_id;
  INSERT INTO mpas (name, mpa_type, status)
  VALUES ('Phase 7A Validation MPA', 'core', 'active') RETURNING mpa_id INTO v_mpa_id;
  INSERT INTO ordinances (ordinance_number, title, issuing_body)
  VALUES ('7A-VALIDATION', 'Ecosystem Verification Validation', 'Validation Authority')
  RETURNING ordinance_id INTO v_doc_ordinance_id;
  INSERT INTO source_documents (ordinance_id, file_name, storage_key)
  VALUES (v_doc_ordinance_id, 'validation.pdf', 'validation/validation.pdf')
  RETURNING source_document_id INTO v_document_id;

  -- New rows default to unreviewed and are unconstrained (legacy-style rows are accepted).
  INSERT INTO ecosystem_records (mpa_id, ecosystem_type, area_value, area_unit, record_kind, status)
  VALUES (v_mpa_id, 'mangrove', 1.0, 'ha', 'baseline', 'SIMULATED')
  RETURNING ecosystem_record_id INTO v_unverified;
  IF (SELECT verification_status FROM ecosystem_records WHERE ecosystem_record_id = v_unverified) <> 'unreviewed' THEN
    RAISE EXCEPTION 'New ecosystem rows must default to unreviewed';
  END IF;

  -- A SIMULATED row can never be verified, nor can a row without a reference, with a non-hectare unit, etc.
  v_failed := false;
  BEGIN
    UPDATE ecosystem_records SET verification_status = 'verified', verified_at = now() WHERE ecosystem_record_id = v_unverified;
  EXCEPTION WHEN check_violation THEN v_failed := true; END;
  IF NOT v_failed THEN RAISE EXCEPTION 'A SIMULATED / ha / unsourced row was verified'; END IF;

  -- Build a valid baseline candidate and test each requirement in isolation.
  INSERT INTO ecosystem_records (mpa_id, ecosystem_type, area_value, area_unit, record_kind, source_reference)
  VALUES (v_mpa_id, 'seagrass', 10.5, ' Hectares ', 'baseline', '  Survey 2026  ')
  RETURNING ecosystem_record_id INTO v_a;

  FOR v_count IN 1..7 LOOP
    v_failed := false;
    BEGIN
      IF v_count = 1 THEN
        UPDATE ecosystem_records SET record_kind = NULL, verification_status = 'verified', verified_at = now() WHERE ecosystem_record_id = v_a;
      ELSIF v_count = 2 THEN
        UPDATE ecosystem_records SET area_value = NULL, verification_status = 'verified', verified_at = now() WHERE ecosystem_record_id = v_a;
      ELSIF v_count = 3 THEN
        UPDATE ecosystem_records SET area_unit = 'ha', verification_status = 'verified', verified_at = now() WHERE ecosystem_record_id = v_a;
      ELSIF v_count = 4 THEN
        UPDATE ecosystem_records SET source_reference = '   ', verification_status = 'verified', verified_at = now() WHERE ecosystem_record_id = v_a;
      ELSIF v_count = 5 THEN
        UPDATE ecosystem_records SET source_reference = NULL, verification_status = 'verified', verified_at = now() WHERE ecosystem_record_id = v_a;
      ELSIF v_count = 6 THEN
        UPDATE ecosystem_records SET status = ' simulated ', verification_status = 'verified', verified_at = now() WHERE ecosystem_record_id = v_a;
      ELSE
        UPDATE ecosystem_records SET verification_status = 'verified' WHERE ecosystem_record_id = v_a;  -- no verified_at
      END IF;
    EXCEPTION WHEN check_violation THEN v_failed := true; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'Verification requirement % was not enforced', v_count; END IF;
  END LOOP;

  -- Valid verification: trimmed hectares + non-blank reference.
  UPDATE ecosystem_records SET verification_status = 'verified', verified_at = now(), verified_by = v_user_id WHERE ecosystem_record_id = v_a;

  -- A source document alone is enough provenance.
  INSERT INTO ecosystem_records (mpa_id, ecosystem_type, area_value, area_unit, record_kind, observation_date, source_document_id, verification_status, verified_at)
  VALUES (v_mpa_id, 'coral-reef', 3.0, 'hectares', 'monitoring', DATE '2026-02-01', v_document_id, 'verified', now());

  -- Monitoring needs an observation date.
  v_failed := false;
  BEGIN
    INSERT INTO ecosystem_records (mpa_id, ecosystem_type, area_value, area_unit, record_kind, source_reference, verification_status, verified_at)
    VALUES (v_mpa_id, 'coral-reef', 3.0, 'hectares', 'monitoring', 'x', 'verified', now());
  EXCEPTION WHEN check_violation THEN v_failed := true; END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Verified monitoring row without a date was accepted'; END IF;

  -- Only unreviewed|verified are allowed for ecosystems.
  v_failed := false;
  BEGIN
    UPDATE ecosystem_records SET verification_status = 'rejected' WHERE ecosystem_record_id = v_unverified;
  EXCEPTION WHEN check_violation THEN v_failed := true; END;
  IF NOT v_failed THEN RAISE EXCEPTION 'A non unreviewed/verified ecosystem state was accepted'; END IF;

  -- One verified baseline per MPA/type; unreviewed duplicates remain allowed.
  INSERT INTO ecosystem_records (mpa_id, ecosystem_type, area_value, area_unit, record_kind, source_reference)
  VALUES (v_mpa_id, 'seagrass', 11.0, 'hectares', 'baseline', 'Other survey')
  RETURNING ecosystem_record_id INTO v_b;
  v_failed := false;
  BEGIN
    UPDATE ecosystem_records SET verification_status = 'verified', verified_at = now() WHERE ecosystem_record_id = v_b;
  EXCEPTION WHEN unique_violation THEN v_failed := true; END;
  IF NOT v_failed THEN RAISE EXCEPTION 'A second verified baseline for the same MPA/type was accepted'; END IF;

  -- Several verified monitoring rows for the same MPA/type/date may coexist.
  INSERT INTO ecosystem_records (mpa_id, ecosystem_type, area_value, area_unit, record_kind, observation_date, source_reference, verification_status, verified_at)
  VALUES (v_mpa_id, 'mangrove', 2.0, 'hectares', 'monitoring', DATE '2026-03-03', 'Survey A', 'verified', now()),
         (v_mpa_id, 'mangrove', 2.2, 'hectares', 'monitoring', DATE '2026-03-03', 'Survey B', 'verified', now());
  SELECT count(*) INTO v_count FROM ecosystem_records
  WHERE mpa_id = v_mpa_id AND ecosystem_type = 'mangrove' AND record_kind = 'monitoring' AND verification_status = 'verified';
  IF v_count <> 2 THEN RAISE EXCEPTION 'Verified monitoring records for the same type/date must coexist'; END IF;

  -- A verified row is immutable.
  v_failed := false;
  BEGIN
    UPDATE ecosystem_records SET area_value = 99 WHERE ecosystem_record_id = v_a;
  EXCEPTION WHEN restrict_violation THEN v_failed := true; END;
  IF NOT v_failed THEN RAISE EXCEPTION 'A verified ecosystem record was edited'; END IF;
  v_failed := false;
  BEGIN
    UPDATE ecosystem_records SET notes = 'changed' WHERE ecosystem_record_id = v_a;
  EXCEPTION WHEN restrict_violation THEN v_failed := true; END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Notes of a verified ecosystem record were edited'; END IF;

  -- Returning to unreviewed (and clearing verified_at) is the only way back; then edits work again.
  UPDATE ecosystem_records SET verification_status = 'unreviewed', verified_at = NULL, verified_by = NULL WHERE ecosystem_record_id = v_a;
  UPDATE ecosystem_records SET area_value = 12 WHERE ecosystem_record_id = v_a;
END $$;

ROLLBACK;
