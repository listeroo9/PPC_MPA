# Migration 018 — Permanent account removal by soft deletion (NOT applied to `ppc_mpa`; needs separate approval)

Migration: `018_user_soft_removal.sql` (validation: `018_user_soft_removal_validation.sql`).

**Purpose.** "Permanent Delete" in User Management removes an account from operation without deleting anything it did. Many tables reference `users(user_id)` (assessments, incidents, approvals, authorship, audit, notifications, authority history), so physical deletion is blocked or would null the author. Removal therefore marks the existing row.

**Status.** Built and verified only on the disposable `test_ppc_mpa` database created by the test runner. **Not** applied to `ppc_mpa`. Django `migrate` is never used.

> **Rollout order matters.** The `User` model now includes `deleted_at`. Apply this migration to a database **before** running the updated backend against it; otherwise every query that loads users fails with a missing-column error. Take a backup first.

## What it adds
| Object | Purpose |
|---|---|
| `users.deleted_at timestamptz` (NULL = not removed) | The removal marker. No existing row changes. |
| `users_removed_not_active_chk` | `deleted_at IS NULL OR status <> 'active'`: a removed account can never be active. |
| `trg_users_removal_guard` | After removal, `deleted_at`, `status`, `role_id`, `email` and `password_hash` cannot change. |

## Behaviour (service layer, `account_services.permanently_delete_managed_user`)
- Keeps the row, `user_id`, email, role and every historical reference.
- Sets `deleted_at`, `status = 'inactive'`, clears `password_hash`; revokes refresh sessions; invalidates and removes pending login and verification challenges.
- Because `status` is `inactive`, every existing `status = 'active'` check (login, OTP, refresh, access tokens, notifications, active-Admin counts, authority) already refuses the account.
- User Management lists, detail, edit, reset, delete and emergency recovery treat removed accounts as not found.
- The email stays reserved (`users.email` is still UNIQUE); creating or editing another account with it is refused with an explicit message.
- Admin targets still require Protected Authority; holders, pending holders, yourself and the last active usable Admin are still refused.

## Apply and verify (on a copy first)
1. Back up. Run `018_user_soft_removal.sql` (idempotent, one transaction).
2. Run `018_user_soft_removal_validation.sql` (ends in ROLLBACK; expects NOTICE "Migration 018 behavioural checks passed").
3. Existing accounts are unaffected: `SELECT count(*) FROM users WHERE deleted_at IS NOT NULL;` returns 0.

## Rollback
Not needed for correctness: the column is nullable and unused until a removal happens. To undo before any removal: `DROP TRIGGER trg_users_removal_guard ON users; DROP FUNCTION users_removal_guard(); ALTER TABLE users DROP CONSTRAINT users_removed_not_active_chk; ALTER TABLE users DROP COLUMN deleted_at;` (and revert the application code). After removals exist, dropping the column would make removed accounts operational again, so do not.

## Limits
- Removal cannot be undone through the application or database triggers (by design). A superuser can bypass triggers.
- No retention or privacy-erasure feature: personal data (name, email) of a removed account is retained for attribution.
