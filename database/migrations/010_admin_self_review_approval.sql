-- Admins may approve or reject their own requests; role authorization is
-- enforced by the approval service rather than requester/reviewer inequality.
ALTER TABLE approval_requests
  DROP CONSTRAINT IF EXISTS ck_approval_requests_decision_consistency;

ALTER TABLE approval_requests
  ADD CONSTRAINT ck_approval_requests_decision_consistency
  CHECK (
    (
      status = 'pending'
      AND reviewer_id IS NULL
      AND reviewed_at IS NULL
    )
    OR (
      status IN ('approved', 'rejected')
      AND reviewer_id IS NOT NULL
      AND reviewed_at IS NOT NULL
    )
  )
  NOT VALID;
