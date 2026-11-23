# Migration 017 — Protected Account Authority foundation (NOT applied to `ppc_mpa`; needs separate approval)

Migration: `017_protected_authority.sql` (validation: `017_protected_authority_validation.sql`).

**Purpose.** Database foundation for the Protected Account Authority capability: two SQL-owned tables, their invariants and the Django unmanaged models. It grants authority to nobody and adds no endpoint, TOTP logic or UI.

**Status.** Built and verified only on the disposable `test_ppc_mpa` database that the test runner creates and drops. It has **not** been applied to the development database `ppc_mpa`. Django `migrate` is never used for it.

## 1. What it adds
| Object | Purpose |
|---|---|
| `protected_authority_holders` | Append-only assignment history: `pending_enrollment` → `active` → `revoked`, with provenance, revoke audit fields and step-up credential/lockout columns (`totp_secret_enc`, `totp_last_counter`, `failed_attempts`, `locked_until`). |
| `authority_requests` | Add / transfer / revoke / recovery proposals with cosign, `not_before` and expiry. Append-only; finished states are immutable. |
| `authority_serialize()` | One transaction-scoped advisory lock shared by every rule that reads holder + user state. |
| Triggers | `trg_authority_holder_guard`, `trg_authority_last_holder` (deferred), `trg_authority_holder_user_guard` (on `users`), `trg_authority_request_guard`, plus `set_updated_at`. |

## 2. Rules the database enforces
- One non-revoked assignment per user; one live bootstrap-origin assignment.
- No DELETE of assignments or requests; a revoked assignment never changes again (no resurrection).
- New assignments start `pending_enrollment`; allowed moves are pending → active | revoked and active → revoked.
- `active` requires `activated_at`, `totp_enrolled_at` and `totp_secret_enc`; `revoked` requires `revoked_at` and a non-blank reason.
- A holder must be an **active Admin** when assigned and while the assignment is not revoked (also enforced from `users`: suspend / deactivate / demote is refused until the assignment is revoked).
- Account deletion is refused (`ON DELETE RESTRICT` on every user foreign key).
- The last active holder cannot be removed: a deferred check at COMMIT, serialized by the advisory lock.
- Requests: proposer and cosigner differ, the target cannot cosign its own removal, a nominee cannot propose themselves, a cosign is permanent, states only move forward, one open request per (kind, subject).

## 3. Pending enrollment and failed bootstrap
- A bootstrap row starts `pending_enrollment`. This does not trip the last-holder rule (it fires only when an **active** row leaves `active`).
- Until the first holder is active there are zero active holders; the **service layer must fail closed** for Admin-target operations in that state.
- A pending row that never enrolls is revoked (pending → revoked is allowed and is not a last-holder event) and bootstrap is retried. The live-bootstrap unique index makes the retry possible only after that revoke.
- The database cannot know a bootstrap command refused because holders exist; the command checks that.

## 4. Recovery and transfer (add-before-remove)
The deferred check rejects any transaction that would COMMIT with zero active holders. Transfer and recovery therefore insert the successor as pending, leave the old holder(s) active, and revoke them **in the transaction that activates the successor**. There is intentionally no session-level bypass. A recovery whose nominee never enrolls simply expires.

## 5. Concurrency
Verified with separate real connections (`apps/domain/test_authority_schema.py`):
- Six rounds of two transactions revoking two different holders and committing simultaneously: exactly one commits, the other gets `restrict_violation`, one holder remains.
- A control that removes the lock from the check function shows the same race empties the holders (write skew), proving the lock is what prevents it.
- A second transaction demonstrably **waits** for the first, then is refused.
- A holder assignment and a user suspension of the same account serialize in both orders; the second is refused.
Assumes PostgreSQL's default READ COMMITTED isolation.

## 6. Limits (not enforceable here; service layer, later phases)
- TOTP verification, replay (`totp_last_counter`), password re-entry and lockout logic.
- Who may propose / cosign / accept, waiting periods, and that a cosigner is an active holder.
- "Usable" beyond status + role (for example `must_change_password`).
- **Lock ordering:** take the existing Admin user locks (`_lock_active_admin_ids`) first, then `authority_serialize()`, then holder rows. The triggers take the advisory lock after any row locks of the statement, so services must not take it earlier than the user locks.
- `TRUNCATE`, superuser/owner maintenance and `session_replication_role = replica` bypass row triggers (the test cleanup relies on `TRUNCATE`). Restrict database privileges accordingly.
- Locking: any transaction that changes a user's status or role takes the global advisory lock briefly; it is held to the end of the transaction.

## 7. Release order (important)
The unmanaged models are registered in the Django app, and `permanently_delete_managed_user` inspects every model that has a foreign key to `User`. **Apply migration 017 to a database before running the new backend code against it**; otherwise account deletion on that database fails with "relation does not exist". Other code paths do not read the new tables yet.

## 8. Rehearsal and rollback
1. Take and verify a backup; rehearse on a restored copy.
2. Apply `017_protected_authority.sql` once (single transaction, idempotent).
3. Run `017_protected_authority_validation.sql` on the **copy** (it needs zero holders and ends in ROLLBACK).
4. Rollback (only before any holder exists): `DROP TRIGGER trg_authority_holder_user_guard ON users;` then drop `authority_request_*`/`authority_holder_*` triggers and functions, `authority_user_is_active_admin_after`, `authority_user_is_active_admin`, `authority_serialize`, then `DROP TABLE authority_requests, protected_authority_holders;`. After a holder exists, rollback destroys authority history; do not do it without a decision.
