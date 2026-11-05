-- Ordinance rule labels and structured penalty values.
-- Existing rules remain unchanged; new fields are nullable for compatibility.

BEGIN;

ALTER TABLE ordinance_rules
  ADD COLUMN IF NOT EXISTS rule_label text,
  ADD COLUMN IF NOT EXISTS penalty_amount numeric(14,2),
  ADD COLUMN IF NOT EXISTS penalty_currency char(3);

DO $$ BEGIN
  ALTER TABLE ordinance_rules
    ADD CONSTRAINT ck_ordinance_rules_penalty_amount_valid
    CHECK (
      penalty_amount IS NULL
      OR (penalty_amount >= 0 AND rule_type = 'penalty')
    )
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE ordinance_rules
    ADD CONSTRAINT ck_ordinance_rules_penalty_currency_valid
    CHECK (
      penalty_currency IS NULL
      OR (
        rule_type = 'penalty'
        AND penalty_amount IS NOT NULL
        AND penalty_currency ~ '^[A-Z]{3}$'
      )
    )
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE ordinance_rules
  VALIDATE CONSTRAINT ck_ordinance_rules_penalty_amount_valid;

ALTER TABLE ordinance_rules
  VALIDATE CONSTRAINT ck_ordinance_rules_penalty_currency_valid;

COMMIT;
