# Migration 015 — development database procedure (NOT executed; needs separate approval)

Migration: `015_ordinance_legal_lifecycle_actions.sql` (validation: `015_ordinance_legal_lifecycle_actions_validation.sql`).
Purpose: adds the `approval_action` labels `amend`, `replace`, `repeal` and two validated constraints on `approval_requests`, so Staff
legal lifecycle proposals (B8b/B8c) can be stored. It changes no data and no other table. Django `migrate` is never used; SQL is the
schema authority.

The migration **has not been applied** to the development database. On 2026-11-18 a read-only preflight (SELECT/SHOW inside a READ ONLY
transaction that was rolled back, via the project's own configured connection) confirmed the findings in section 1a. Section 2 repeats
the checks so you can re-run them immediately before applying (state can change).

## 1. What the static audit established

| Item | Finding |
|---|---|
| Order | Requires 001–014. It uses only objects created by the base schema, 004 (`approval_requests` target/result columns, `approval_request_type`/`approval_action`), and nothing from 010–014 except that they precede it. The isolated runner applies 001 → 015 in order and the 015 validation passes. |
| Enum | `approval_action` currently has `create, update, delete, archive, retire, reactivate` (base + 004). No file defines `amend`, `replace` or `repeal`, so `ADD VALUE IF NOT EXISTS` adds three new labels after the existing six. |
| Constraints | `ck_approval_requests_legal_lifecycle_target` and `ck_approval_requests_legal_lifecycle_result` do not exist in any earlier file. They are added validated (not `NOT VALID`): no existing row can carry a new label, so every historical row satisfies them. Existing constraints (`ck_approval_requests_target_by_type_action`, `…_result_by_type_action`, `…_decision_consistency`) are untouched. |
| Data | No `INSERT`/`UPDATE`/`DELETE`. Existing approval requests, ordinances and `legal_status` values are unchanged. |
| Idempotence | Re-running is safe: `ADD VALUE IF NOT EXISTS`, and each `ADD CONSTRAINT` is wrapped to ignore `duplicate_object`. |
| Transaction shape | Two steps: `BEGIN; ALTER TYPE … ADD VALUE ×3; COMMIT;` then `BEGIN; ADD CONSTRAINT ×2; COMMENT ×2; COMMIT;`. Do **not** wrap the file in a single transaction (`psql -1`): a new enum label cannot be used until its transaction commits. Same pattern as migration 004. |
| PostgreSQL | `ADD VALUE IF NOT EXISTS` needs 9.3+. `ADD VALUE` inside a transaction block needs **12+**. The isolated test server satisfies this (a test asserts `server_version_num >= 120000`). The development server is PostgreSQL 18.6 (preflight 2026-11-18), so this is satisfied; re-check with step 2a. |
| Locks | `ADD CONSTRAINT … CHECK` validates under an `ACCESS EXCLUSIVE` lock on `approval_requests` for the length of one table scan (small table). Run it when nothing is deciding or submitting approvals. |
| Reversibility | Enum labels cannot be removed (roll-forward only; unused labels are harmless). The constraints can be dropped (step 7). |

## 1a. Preflight of the development database (read-only, 2026-11-18)

| Check | Result |
|---|---|
| Identity | database `ppc_mpa` on 127.0.0.1:5432, role `postgres` (superuser, owner of `approval_requests`); not a test database; not a replica; 21 MB |
| Server | PostgreSQL 18.6 (x86_64-windows), PostGIS 3.6.2 |
| Migration state | No migration table exists for the SQL-owned schema (Django's `django_migrations` is unrelated), so state was inferred from objects: the signature objects of 001 through 014 are all present; none of 015 is |
| `approval_action` | exactly `create, update, delete, archive, retire, reactivate`; none of `amend/replace/repeal` exist; only `approval_requests.action` depends on the type; no function or view references it |
| Existing constraints | the four `ck_approval_requests_*` checks from 004/010 are present and all `NOT VALID` (as designed); neither 015 constraint name exists |
| Triggers | `trg_approvals_updated_at`, `trg_prevent_final_approval_request_delete` (final requests cannot be hard-deleted) |
| Data | 5 approval requests (mpa/archive rejected 1, mpa_boundary/update approved 1, mpa_component/retire pending 2 and rejected 1); 2 ordinances, none with a non-active recorded status; 0 ordinance relationships. No row can conflict with 015 |
| Activity | no other active sessions, none idle in transaction; only an `AccessShareLock` (this check itself) on `approval_requests`; table is 176 kB |
| Tools | `pg_dump`, `pg_restore`, `psql`, `createdb` exist in `C:\Program Files\PostgreSQL8in` but are **not on PATH**; C: has about 11 GB free |

## 2. Preconditions to confirm (read-only, on the development database)

Run with a read-only role if you have one. Replace `<DEV_DB>`; supply credentials from your own environment, never from files in the repo.

```sql
-- a) Server version: must be >= 120000.
SHOW server_version_num;

-- b) Earlier migrations are in place (all must return a row / true).
SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
 WHERE t.typname = 'approval_action' ORDER BY e.enumsortorder;          -- expect exactly: create, update, delete, archive, retire, reactivate
SELECT count(*) = 3 AS has_004_target_columns FROM information_schema.columns
 WHERE table_name = 'approval_requests' AND column_name IN ('target_ordinance_id', 'result_ordinance_id', 'approved_snapshot');
SELECT conname, convalidated FROM pg_constraint
 WHERE conrelid = 'approval_requests'::regclass AND conname LIKE 'ck_approval_requests_%' ORDER BY conname;
SELECT to_regclass('research_api_clients') IS NOT NULL AS has_011, to_regclass('research_access_requests') IS NOT NULL AS has_012;
SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_research_api_clients_scopes_allowed'
                 AND pg_get_constraintdef(oid) LIKE '%incident-stats:read%') AS has_014;

-- c) Nothing already uses the new names (all must be 0).
SELECT count(*) FROM pg_constraint WHERE conname LIKE 'ck_approval_requests_legal_lifecycle_%';
SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
 WHERE t.typname = 'approval_action' AND e.enumlabel IN ('amend', 'replace', 'repeal');

-- d) Quiet table: no long-running or idle-in-transaction sessions touching approvals.
SELECT pid, state, xact_start, left(query, 80) FROM pg_stat_activity
 WHERE datname = current_database() AND state <> 'idle' AND pid <> pg_backend_pid();
SELECT count(*) AS requests, count(*) FILTER (WHERE status = 'pending') AS pending FROM approval_requests;
```

Stop and report if (a) is below 120000, (b) shows a different label list or a missing prerequisite, or (c) is non-zero.

## 3. Backup and verification (before applying)

1. Take a custom-format dump of the development database and keep it outside the repository:
   `pg_dump -Fc -f <backup-dir>/ppc_mpa_pre015_<yyyymmdd-hhmm>.dump <DEV_DB>`
2. Verify it is readable: `pg_restore --list <backup-dir>/ppc_mpa_pre015_*.dump | head` must list `approval_requests`, `ordinances`, the `approval_action` type, and exit 0.
3. Prove it restores: create a scratch database, `pg_restore -d <SCRATCH_DB> …`, then compare `SELECT count(*)` for `approval_requests`, `ordinances`, `mpas`, `audit_logs` with the source.
   Restoring PostGIS data needs the `postgis` extension available in the scratch database (installed: 3.6.2); restore as the same superuser and use `--no-owner` if ownership differs. Never restore over `ppc_mpa` in place.
4. **Rehearse on the scratch restore first**: run sections 4 and 5 against `<SCRATCH_DB>`. Only proceed to the real database if every check passes there.

## 4. Apply (stop-on-error, no wrapping transaction)

Exact execution order inside the script, and what each step locks:

1. `BEGIN; ALTER TYPE approval_action ADD VALUE IF NOT EXISTS 'amend' / 'replace' / 'repeal'; COMMIT;` The labels become usable only after this commit (an enum label added in a transaction cannot be used in that same transaction). A short lock on the type; no table rewrite.
2. `BEGIN; ALTER TABLE approval_requests ADD CONSTRAINT ck_…_legal_lifecycle_target …; ADD CONSTRAINT ck_…_legal_lifecycle_result …; COMMENT ON CONSTRAINT ×2; COMMIT;` Each `ADD CONSTRAINT … CHECK` takes an `ACCESS EXCLUSIVE` lock on `approval_requests` and scans it once (5 rows today), so it is effectively instant; stop the dev server and any other session first anyway.
3. If step 2 fails after step 1 committed, the labels stay and the constraints are absent; fix the cause and simply re-run the whole script (idempotent).

```
psql -v ON_ERROR_STOP=1 -d <DEV_DB> -f database/migrations/015_ordinance_legal_lifecycle_actions.sql
```

No `-1`/`--single-transaction`. Do not run Django `migrate` or `makemigrations`.

## 5. Post-migration checks (read-only)

```sql
SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
 WHERE t.typname = 'approval_action' ORDER BY e.enumsortorder;   -- the original six, then amend, replace, repeal
SELECT conname, convalidated FROM pg_constraint
 WHERE conrelid = 'approval_requests'::regclass AND conname LIKE 'ck_approval_requests_legal_lifecycle_%';  -- 2 rows, both true
SELECT count(*) FROM approval_requests;                         -- unchanged from step 3.3
SELECT count(*) FROM ordinances WHERE legal_status <> 'active'; -- unchanged from before (no migration touches it)
```

Optional: run `015_ordinance_legal_lifecycle_actions_validation.sql` on the **scratch** restore (it inserts fixture rows and ends with `ROLLBACK`, so nothing persists, but run it where a mistake cannot matter). Then deploy the frontend and the backend (the backend registers the three operations at startup; see section 6 for the order).

## 6. Application order

1. Migration 015 on the database. 2. Frontend deploy (it must tolerate the new actions first). 3. Backend deploy (it starts accepting legal proposals). Before step 1 the backend cannot store a legal proposal (the enum label is missing); a frontend without the B8b validator change (it accepts the new actions) would fail to validate an approvals list that contains a pending legal proposal.

**One-way once used.** Treat the change as roll-forward for the application too. After the first legal proposal exists, the approvals list API contains `amend/replace/repeal` rows; pending ones can still be deleted, but approved and rejected ones are permanent (the delete trigger blocks them), so a release older than B8b/B8c can no longer be deployed safely (its frontend validator rejects the whole approvals list).

## 7. Rollback

- Before any rollback, count rows that use the new labels: `SELECT status, count(*) FROM approval_requests WHERE action IN ('amend','replace','repeal') GROUP BY 1;` If this returns rows, application code must not be rolled back below B8b/B8c (see section 6); only the constraints can be dropped.
- Constraints (safe, no data loss): `ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS ck_approval_requests_legal_lifecycle_target; ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS ck_approval_requests_legal_lifecycle_result;`
- Enum labels cannot be dropped (PostgreSQL has no `DROP VALUE`); removing them would need a new type and a table rewrite, which this project does not do. Leaving them is harmless while no row uses them.
- Full restore from the verified dump (section 3) is a last resort for a problem unrelated to the labels: it creates a NEW database and discards everything written after the backup; it is not an in-place undo of 015.

## 8. Sign-off checklist

- [ ] Version and prerequisite checks (2a–2d) clean
- [ ] Backup taken, listed, restored to scratch, counts match
- [ ] Rehearsal on scratch passed (apply, post-checks, validation script)
- [ ] Applied to the development database; post-checks match expectations
- [ ] Backend then frontend deployed; one Staff proposal and one Admin decision exercised manually
