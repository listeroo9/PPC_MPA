BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'approval_requests'::regclass
      AND conname = 'ck_approval_requests_decision_consistency'
      AND pg_get_constraintdef(oid) LIKE '%reviewer_id <> requester_id%'
  ) THEN
    RAISE EXCEPTION 'Admin self-approval is still blocked by the database constraint';
  END IF;
END $$;

ROLLBACK;
