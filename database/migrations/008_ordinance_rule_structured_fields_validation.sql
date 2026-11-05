BEGIN;

DO $$
DECLARE
  v_ordinance_id uuid;
  v_failed boolean;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'ordinance_rules'
      AND column_name = 'rule_label'
      AND data_type = 'text'
      AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'ordinance_rules.rule_label is missing or misconfigured';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'ordinance_rules'
      AND column_name = 'penalty_amount'
      AND data_type = 'numeric'
      AND numeric_precision = 14
      AND numeric_scale = 2
      AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'ordinance_rules.penalty_amount is missing or misconfigured';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'ordinance_rules'
      AND column_name = 'penalty_currency'
      AND data_type = 'character'
      AND character_maximum_length = 3
      AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'ordinance_rules.penalty_currency is missing or misconfigured';
  END IF;

  IF (
    SELECT count(*)
    FROM pg_constraint
    WHERE conrelid = 'ordinance_rules'::regclass
      AND contype = 'c'
      AND convalidated
      AND conname IN (
        'ck_ordinance_rules_penalty_amount_valid',
        'ck_ordinance_rules_penalty_currency_valid'
      )
  ) <> 2 THEN
    RAISE EXCEPTION 'Ordinance rule penalty constraints are missing or unvalidated';
  END IF;

  INSERT INTO ordinances (ordinance_number, title, issuing_body)
  VALUES ('VAL-RULE-STRUCTURED', 'Rule Structure Validation', 'Validation Authority')
  RETURNING ordinance_id INTO v_ordinance_id;

  INSERT INTO ordinance_rules (
    ordinance_id, rule_type, rule_label, description
  )
  VALUES
    (v_ordinance_id, 'permitted', 'Fishing for subsistence', 'Legacy-compatible permitted rule'),
    (v_ordinance_id, 'prohibited', 'Blast fishing', 'Prohibited rule'),
    (v_ordinance_id, 'conditional', 'Seasonal access restriction', 'Conditional rule'),
    (v_ordinance_id, 'penalty', 'First offense', 'Penalty rule explanation'),
    (v_ordinance_id, 'penalty', NULL, 'Legacy penalty rule');

  IF NOT EXISTS (
    SELECT 1
    FROM ordinance_rules
    WHERE ordinance_id = v_ordinance_id
      AND rule_type = 'penalty'
      AND description = 'Legacy penalty rule'
      AND rule_label IS NULL
      AND penalty_amount IS NULL
      AND penalty_currency IS NULL
  ) THEN
    RAISE EXCEPTION 'Legacy rule with NULL structured fields was not accepted';
  END IF;

  INSERT INTO ordinance_rules (
    ordinance_id, rule_type, rule_label, description, penalty_amount, penalty_currency
  )
  VALUES (v_ordinance_id, 'penalty', 'First offense', 'Penalty explanation', 0, 'PHP');

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_rules (ordinance_id, rule_type, description, penalty_amount)
    VALUES (v_ordinance_id, 'penalty', 'Negative penalty', -0.01);
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Negative penalty amount was accepted'; END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_rules (ordinance_id, rule_type, description, penalty_amount)
    VALUES (v_ordinance_id, 'permitted', 'Invalid permitted penalty', 1);
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Penalty amount on a non-penalty rule was accepted'; END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_rules (ordinance_id, rule_type, description, penalty_currency)
    VALUES (v_ordinance_id, 'penalty', 'Currency without amount', 'PHP');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Penalty currency without an amount was accepted'; END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_rules (
      ordinance_id, rule_type, description, penalty_amount, penalty_currency
    )
    VALUES (v_ordinance_id, 'conditional', 'Currency on non-penalty', 1, 'PHP');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Penalty currency on a non-penalty rule was accepted'; END IF;

  v_failed := false;
  BEGIN
    INSERT INTO ordinance_rules (
      ordinance_id, rule_type, description, penalty_amount, penalty_currency
    )
    VALUES (v_ordinance_id, 'penalty', 'Invalid currency', 1, 'php');
  EXCEPTION WHEN check_violation THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'Non-uppercase currency code was accepted'; END IF;
END $$;

ROLLBACK;
