-- Phase 12F: verify the exact MEAT item codes and scoring metadata.
BEGIN;

CREATE TEMP TABLE expected_meat_item_metadata (
  item_code varchar(16) PRIMARY KEY,
  level_number integer NOT NULL,
  max_points smallint NOT NULL,
  is_threshold boolean NOT NULL,
  sequence_number integer NOT NULL UNIQUE
) ON COMMIT DROP;

INSERT INTO expected_meat_item_metadata VALUES
('1.1.1', 1, 1, false, 1), ('1.1.2', 1, 1, false, 2), ('1.1.3', 1, 3, true, 3),
('1.2.1', 1, 1, false, 4), ('1.2.2', 1, 1, false, 5), ('1.2.3', 1, 1, false, 6), ('1.2.4', 1, 3, true, 7),
('1.3.1', 1, 1, false, 8), ('1.3.2', 1, 1, false, 9), ('1.3.3', 1, 3, true, 10),
('1.4.1', 1, 1, false, 11), ('1.4.2', 1, 3, true, 12), ('1.4.3', 1, 3, true, 13),
('1.4.4', 1, 1, false, 14), ('1.4.5', 1, 1, false, 15), ('1.4.6', 1, 1, false, 16), ('1.4.7', 1, 1, false, 17),
('2.1.1', 2, 1, false, 18), ('2.1.2', 2, 1, false, 19), ('2.1.3', 2, 3, true, 20),
('2.1.4', 2, 3, true, 21), ('2.1.5', 2, 3, true, 22), ('2.1.6', 2, 1, false, 23),
('2.1.7', 2, 1, false, 24), ('2.1.8', 2, 1, false, 25), ('2.1.9', 2, 1, false, 26),
('3.1.1', 3, 1, false, 27), ('3.1.2', 3, 3, true, 28), ('3.1.3', 3, 1, false, 29),
('3.1.4', 3, 3, true, 30), ('3.1.5', 3, 1, false, 31), ('3.1.6', 3, 3, true, 32),
('3.1.7', 3, 3, true, 33), ('3.1.8', 3, 1, false, 34), ('3.1.9', 3, 1, false, 35),
('3.1.10', 3, 3, true, 36), ('3.1.11', 3, 1, false, 37),
('4.1.1', 4, 1, false, 38), ('4.1.2', 4, 3, true, 39), ('4.1.3', 4, 1, false, 40),
('4.1.4', 4, 1, false, 41), ('4.1.5', 4, 3, true, 42), ('4.1.6', 4, 3, true, 43),
('4.1.7', 4, 3, true, 44), ('4.1.8', 4, 1, false, 45), ('4.1.9', 4, 1, false, 46),
('4.1.10', 4, 1, false, 47), ('4.1.11', 4, 3, true, 48);

DO $$
DECLARE
  discrepancy text;
BEGIN
  IF (SELECT count(*) FROM expected_meat_item_metadata) <> 48 THEN
    RAISE EXCEPTION 'Expected MEAT item manifest must contain exactly 48 rows.';
  END IF;
  IF (SELECT count(*) FROM meat_items) <> 48 THEN
    RAISE EXCEPTION 'Expected 48 MEAT catalog rows; found %.', (SELECT count(*) FROM meat_items);
  END IF;
  IF (SELECT count(DISTINCT item_code) FROM meat_items) <> 48 THEN
    RAISE EXCEPTION 'MEAT catalog item_code values are not unique.';
  END IF;
  IF (SELECT count(DISTINCT sequence_number) FROM meat_items) <> 48 THEN
    RAISE EXCEPTION 'MEAT catalog sequence_number values are not unique.';
  END IF;

  SELECT string_agg(expected.item_code, ', ' ORDER BY expected.item_code)
    INTO discrepancy
  FROM expected_meat_item_metadata AS expected
  LEFT JOIN meat_items AS actual USING (item_code)
  WHERE actual.item_code IS NULL;
  IF discrepancy IS NOT NULL THEN
    RAISE EXCEPTION 'Missing expected MEAT item codes: %', discrepancy;
  END IF;

  SELECT string_agg(actual.item_code, ', ' ORDER BY actual.item_code)
    INTO discrepancy
  FROM meat_items AS actual
  LEFT JOIN expected_meat_item_metadata AS expected USING (item_code)
  WHERE expected.item_code IS NULL;
  IF discrepancy IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected MEAT item codes: %', discrepancy;
  END IF;

  SELECT string_agg(expected.item_code, ', ' ORDER BY expected.item_code)
    INTO discrepancy
  FROM expected_meat_item_metadata AS expected
  JOIN meat_items AS actual USING (item_code)
  WHERE ROW(actual.level_number, actual.max_points, actual.is_threshold, actual.sequence_number)
        IS DISTINCT FROM
        ROW(expected.level_number, expected.max_points, expected.is_threshold, expected.sequence_number);
  IF discrepancy IS NOT NULL THEN
    RAISE EXCEPTION 'MEAT scoring metadata differs for item codes: %', discrepancy;
  END IF;

  IF EXISTS (SELECT 1 FROM meat_items WHERE level_number NOT BETWEEN 1 AND 4)
     OR EXISTS (SELECT 1 FROM meat_items WHERE max_points NOT IN (1, 3))
     OR EXISTS (SELECT 1 FROM meat_items WHERE sequence_number <= 0) THEN
    RAISE EXCEPTION 'MEAT catalog contains invalid level, maximum points, or sequence values.';
  END IF;
END $$;

SELECT level_number, count(*) AS item_count
FROM meat_items
GROUP BY level_number
ORDER BY level_number;

COMMIT;
