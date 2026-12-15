# Migration 020 — MEAT assessment lifecycle (Active / Inactive) (NOT applied to `ppc_mpa` or production; needs separate approval)

Migration: `020_meat_assessment_lifecycle.sql` (validation: `020_meat_assessment_lifecycle_validation.sql`).

**Purpose.** An Admin can deactivate a MEAT assessment that was submitted or reviewed by mistake, duplicated, or created for testing, and reactivate it later, each with a required reason. Nothing is deleted and the workflow status (draft / submitted / returned / reviewed) never changes. Inactive assessments stay readable in the operational record views and are excluded from recognized results: public MEAT (Public Map, View Map, Map Editor colouring), Analytics & Reports and their exports, the Dashboard figures, and the Researcher API.

**Status.** Built and verified only on the disposable `test_ppc_mpa` database created by the test runner. **Not** applied to `ppc_mpa` or to production. Django `migrate` is never used.

## What it adds
| Object | Purpose |
|---|---|
| type `assessment_lifecycle_status` (`active`, `inactive`) | Lifecycle designation, separate from `assessment_status`. |
| `effectiveness_assessments.lifecycle_status` `NOT NULL DEFAULT 'active'` | Every existing assessment is `active` when the column is first added. |
| `lifecycle_changed_at`, `lifecycle_changed_by` (FK `users`, `ON DELETE RESTRICT`), `lifecycle_reason` | The latest lifecycle action (deactivation or reactivation). Full history: `audit_logs`. |
| `effectiveness_lifecycle_action_chk` | Attribution is all NULL (never changed, active) or all set with a non-blank reason; inactive always has it. |
| `trg_effectiveness_lifecycle_guard` | A transition changes only lifecycle columns and must record a new action time; an inactive row cannot change content or attribution; attribution changes only with a transition. |
| `trg_meat_responses_inactive_guard` | Responses of an inactive assessment cannot be inserted, updated, deleted, or moved in or out (checks the old and the new parent; reads the parent `FOR SHARE`). A cascade from a deleted parent is not blocked. |
| `idx_effectiveness_recognized` (partial) | Latest active reviewed assessment per MPA. |

Protected content (unchanged by any lifecycle transition, frozen while inactive): `assessment_id`, `mpa_id`, `assessment_date`, `submitted_by`, `status`, `evaluator_name`, `evaluator_organization`, `evaluator_role`, `notes`, `admin_feedback`, `reviewed_by`, `reviewed_at`, `returned_by`, `returned_at`, `created_at`. `updated_at` is still maintained by `trg_effectiveness_updated_at`.

## Deployment order (mandatory)
1. **Back up** the database.
2. **Apply** `020_meat_assessment_lifecycle.sql` (one transaction, idempotent).
3. **Validate** with `020_meat_assessment_lifecycle_validation.sql` (ends in ROLLBACK; expects NOTICE "Migration 020 behavioural checks passed").
4. **Deploy the backend.** The `EffectivenessAssessment` model now reads the lifecycle columns: running the new backend before step 2 makes every assessment query fail with a missing-column error.
5. **Deploy the frontend.**

## Compatibility
- **Old backend + migrated database:** works (the new columns have defaults and the old code never writes them). The old backend has no lifecycle routes, so nothing can be deactivated.
- **New backend + old frontend:** works. The old frontend ignores the new fields and does not offer the actions. Backend-enforced consumers (public MEAT endpoints, Researcher API) already exclude inactive assessments. However, the old frontend's Analytics & Reports and Dashboard select reviewed assessments **on the client** from the operational list, so with the old frontend an inactive Reviewed assessment would still be counted there, and an old Management Effectiveness page would still show the Review/Return/Continue buttons for inactive records (the backend refuses them with 409). Deploy the frontend promptly after the backend.
- **Reverting to an older backend after inactive assessments exist** is unsafe: the old selectors do not know `lifecycle_status`, so **inactive assessments would re-enter recognized results** (public MEAT, Researcher API, analytics). The database guards stay in place (inactive rows remain frozen), but eligibility filtering is application code. If a revert is unavoidable, treat it as a data-exposure decision: list the inactive assessments first (`SELECT assessment_id, mpa_id, status FROM effectiveness_assessments WHERE lifecycle_status = 'inactive'`) and confirm that their re-exposure is acceptable.
- **Re-running the migration** never resets a lifecycle decision: `ADD COLUMN IF NOT EXISTS` leaves existing values untouched, constraints are added only if missing, and functions/triggers are replaced with the same definitions.

## Rollback
Roll-forward only. Before any assessment has been deactivated, the objects can be dropped by hand (`DROP TRIGGER ... ; DROP FUNCTION ... ; ALTER TABLE effectiveness_assessments DROP CONSTRAINT ..., DROP COLUMN ...; DROP TYPE assessment_lifecycle_status;` plus the index) together with reverting the application code. After deactivations exist, dropping the columns would silently restore invalid assessments to recognized results, so do not.

## Limits
- Direct database deletion of assessments is unchanged and out of scope (responses still cascade; the guard does not block a cascade).
- Because `reviewed_by` / `returned_by` are protected while inactive, a hard delete of a user who reviewed or returned an inactive assessment is refused (their `ON DELETE SET NULL` would modify a frozen row). Users are only soft-removed (migration 018), so this does not affect the application.
- A superuser can bypass triggers.
