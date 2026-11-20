# Migration 016 — development database procedure (NOT executed on `ppc_mpa`; needs separate approval)

> **Phase 2C-G1 (2026-11-20):** the full procedure was rehearsed on a verified copy of `ppc_mpa` (section 9), including the rollback (section 7) and a real backend/frontend integration run. No defect was found in the migration or this procedure. Section 10 is the exact checklist for the Phase 2C-G2 rollout.

Migration: `016_research_access_targets.sql` (validation: `016_research_access_targets_validation.sql`).

**Purpose.** Adds the Researcher API's two-dimensional access storage:
- **Requested access:** `research_access_request_items` and `_item_targets`.
- **Approved access:** `research_access_grants`, `_grant_items` and `_grant_item_targets`.

Supporting changes:
- every credential now references a grant (`research_api_clients.grant_id`, NOT NULL after the backfill);
- access-log columns for later enforcement (`grant_item_id`, `target_filter_id`);
- request columns for the advisory requested lifetime and a future status code.

Guard triggers keep approvals inside the request, keep Admin-matched targets behind researcher confirmation, and stop credentials from using unconfirmed or revoked grants. Django `migrate` is never used; SQL is the schema authority.

The migration **has not been applied** to the development database `ppc_mpa`. It was built and tested only on the isolated `test_ppc_mpa` database that the test runner creates and drops.

**Revised in Phase 2C-D (still unapplied).** The guards on grant items and targets now also freeze a request grant once any claim exists for its request, not only once a credential exists. Approval writes the complete grant and issues the claim last, in one transaction, so an approved grant can never gain datasets or records afterwards. This is a trigger-body change only, with no new columns, and the backfill is unaffected. Re-run the full rehearsal (sections 3 to 5) with the current file.

## 1. What the static audit established

| Item | Finding |
|---|---|
| Order | Requires the base schema plus 011, 012 and 014. The file checks this itself and stops with an error if any is missing. It also needs `gen_random_uuid()`. It does not depend on 013 or 015, but in the repo it runs after them. |
| New objects | **Tables:** 5. **Columns:** 3 on `research_access_requests`, 1 on `research_api_clients`, 2 on `research_api_access_logs`. **Functions:** 8. **Triggers:** 6 immediate BEFORE triggers and 4 deferred constraint triggers. **Indexes:** see the file. None of these names existed before (Phase 2C-A preflight). |
| Existing constraints | None changed or dropped. The four 011/012/014 scope-array CHECKs are untouched, and the scope arrays are kept as derived summaries. |
| Data written | **Backfill (section 5 of the file):** every request gets one `all` item per requested scope. Each approved request gets one grant with an `all` item per granted scope. Each credential gets a grant: rotation chains share one grant, a claimed chain uses its request's grant, and a direct chain gets a direct grant over the union of the chain's scopes. **Not touched:** credential status, scopes, expiry, revocation and dates, and every column of `research_access_requests` and `research_api_claims`. |
| Fail-safe | Six invariants run at the end of the backfill. If any fails, the migration raises an error and the **whole transaction rolls back**. The invariants are: request items match `requested_scopes`; grant items match `granted_scopes`; every credential has a grant; credential scopes are within its grant; claimed credentials are on their request's grant; and rotation successors share their predecessor's grant. |
| Transaction shape | **One** `BEGIN … COMMIT`. Nothing persists unless everything succeeds. There are no enum changes, so no second transaction is needed (unlike 015). |
| Idempotence | Designed to be re-runnable after success: `IF NOT EXISTS`, `duplicate_object` guards, `DROP TRIGGER IF EXISTS` / `CREATE OR REPLACE`, and a backfill that only fills gaps. **Tested:** the backfill block's idempotency (a second run adds no rows). **Not tested:** re-running the whole file on an already-migrated database. Treat a second full run as unverified, and rehearse it on scratch first if you ever need it. |
| Locks | `ALTER TABLE research_api_clients ADD COLUMN … / SET NOT NULL` and `research_api_access_logs ADD COLUMN` take `ACCESS EXCLUSIVE` locks for one scan of small tables (38 credentials and 261 log rows in the 2C-A inventory). Stop the backend first. |
| Reversibility | Fully reversible before new-style data exists (section 7). |

## 1a. Development database facts (Phase 2C-A, read-only, 2026-11-19)

| Check | Result |
|---|---|
| Identity | `ppc_mpa` on 127.0.0.1:5432, PostgreSQL 18.6, PostGIS 3.6.2. The app role is superuser and owns all 36 public tables. |
| Migrations | 001–015 all present. The research tables match the repo SQL exactly. No 016 names exist. |
| Credentials | **Total:** 38. **Status:** 36 revoked, 2 active but expired, **0 live**. **Rotation:** 37 roots, 1 rotated successor. **Origin:** 22 roots claimed, 15 direct. Scopes are equal along every chain and equal to `granted_scopes` for every claimed credential, so the backfill invariants will hold. |
| Requests | **Total:** 26. 23 approved (2 narrowed by scope) and 3 rejected. 1 approved request was never redeemed. |

Re-run section 2 immediately before applying, because state can change.

## 2. Preconditions to confirm (read-only, on the development database)

```sql
SHOW server_version_num;                                    -- >= 130000 (built-in gen_random_uuid)
SELECT to_regclass('research_api_clients') IS NOT NULL AS has_011,
       to_regclass('research_access_requests') IS NOT NULL AS has_012,
       EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_research_api_clients_scopes_allowed'
                 AND pg_get_constraintdef(oid) LIKE '%incident-stats:read%') AS has_014;   -- all true
SELECT count(*) FROM pg_class WHERE relname IN ('research_access_request_items', 'research_access_request_item_targets',
  'research_access_grants', 'research_access_grant_items', 'research_access_grant_item_targets');            -- 0 before first apply
SELECT count(*) FROM information_schema.columns WHERE table_name = 'research_api_clients' AND column_name = 'grant_id';  -- 0
-- Backfill dry-check (all must be 0):
SELECT count(*) FROM research_api_claims cl JOIN research_api_clients c ON c.research_client_id = cl.research_client_id
 JOIN research_access_requests r ON r.request_id = cl.request_id
 WHERE NOT (c.scopes <@ r.granted_scopes);                                 -- claimed credential beyond its grant
SELECT count(*) FROM research_api_claims cl JOIN research_api_clients c ON c.research_client_id = cl.research_client_id
 WHERE c.rotated_from_client_id IS NOT NULL;                               -- claim attached to a non-root
SELECT count(*) FROM research_access_requests WHERE cardinality(requested_scopes) <> (SELECT count(DISTINCT s) FROM unnest(requested_scopes) s);  -- duplicate scopes
-- Quiet database:
SELECT pid, state, left(query, 80) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state <> 'idle';
```

If any dry-check is non-zero, stop and report. The backfill would abort on it rather than silently change access.

## 3. Backup and verification (before applying)

1. `pg_dump -Fc -f <backup-dir>/ppc_mpa_pre016_<yyyymmdd-hhmm>.dump ppc_mpa`. Keep the dump outside the repository.
2. Run `pg_restore --list <dump> | head`. It must list `research_api_clients`, `research_access_requests` and `research_api_claims`, and exit 0.
3. Restore into a scratch database (`createdb <SCRATCH_DB>`, then `pg_restore --no-owner -d <SCRATCH_DB> <dump>`). The `postgis` extension must be available. Compare `count(*)` of `research_api_clients`, `research_access_requests`, `research_api_claims`, `research_api_access_logs` and `audit_logs` with the source. **Never restore over `ppc_mpa`.**
4. **Rehearse on the scratch database first:** run sections 4 and 5 against `<SCRATCH_DB>`.

The PostgreSQL client tools are in `C:\Program Files\PostgreSQL\18\bin`; they are not on PATH.

## 4. Apply (stop on error; the file is its own single transaction)

```
psql -v ON_ERROR_STOP=1 -d <DB> -f database/migrations/016_research_access_targets.sql
```

- Do not add `-1`: the file already has `BEGIN … COMMIT`.
- Do not run Django `migrate`.
- If it fails, nothing was applied. Read the error, fix the cause (for example a dry-check above), and re-run.

## 5. Post-migration checks

```sql
SELECT count(*) FROM research_api_clients WHERE grant_id IS NULL;                     -- 0
SELECT count(*), count(DISTINCT grant_id) FROM research_api_clients;                  -- 38 credentials; grants <= roots (37)
SELECT target_mode, count(*) FROM research_access_grant_items GROUP BY 1;             -- only 'all'
SELECT target_mode, decision, count(*) FROM research_access_request_items GROUP BY 1, 2;  -- only 'all'; pending/approved/rejected
SELECT researcher_confirmation, count(*) FROM research_access_grants GROUP BY 1;      -- only not_required
SELECT status, count(*) FROM research_api_clients GROUP BY 1;                         -- unchanged from before (36 revoked / 2 active)
```

**Running the validation file:**
- `016_research_access_targets_validation.sql` checks structure and every data invariant, then behaviour on throw-away fixtures, and ends with `ROLLBACK`.
- Run it on the **scratch** restore. Its behavioural section inserts fixtures (always rolled back), so run it where a mistake cannot matter.

**Older validation files (resolved in Phase 2C-C):**
- The behavioural blocks of `011`/`012`/`014` insert throwaway credentials. Before Phase 2C-C they did so without a `grant_id`, so after 016 they failed on any database that has users.
- They now carry a schema-aware fixture. When `research_api_clients.grant_id` exists, they create a throwaway direct grant and use it as that column's default inside their own rolled-back transaction. On pre-016 schemas nothing changes, and no assertion was altered or removed.
- `apps.research.test_legacy_validations` runs all three (and 016) with a committed user, and also proves that without the fixture they fail.
- So all four files can be run on the scratch restore after 016.

## 6. Deployment order (backend and database together)

016 and the Phase 2C-B backend must go live **together**:

1. Stop the backend.
2. Apply 016 (section 4).
3. Start the Phase 2C-B backend.

**What breaks if they're mismatched:**
- **Old backend on a post-016 database:** issuing, claiming and rotating credentials fail (`grant_id` is NOT NULL). Reading research data still works.
- **New backend on a pre-016 database:** fails on the missing tables and columns.

No frontend change is involved: the external API behaviour is unchanged in 2C-B.

**Since Phase 2C-D/E/F/G1 the deployable unit is larger:** the backend and the frontend of the same working tree must go live together with 016. In particular, the researcher status page now requires the `access` field (Phase 2C-G1), the Admin credential pages read `revoked_scopes`, and the data page reads `GET /research/access/`. None of these exist on a pre-016 backend.

## 7. Rollback

**Is rollback still safe?**
- Rollback is safe while every grant and request item is backfill-shaped (`all` only, no targets, no confirmation).
- Check first:
  ```sql
  SELECT (SELECT count(*) FROM research_access_request_item_targets) AS request_targets,
         (SELECT count(*) FROM research_access_grant_item_targets) AS grant_targets,
         (SELECT count(*) FROM research_access_grants WHERE researcher_confirmation <> 'not_required') AS confirmations;
  ```
- If all three are 0, the rollback loses no authorization information: the scope arrays still hold every credential's datasets.
- Otherwise, stop: later-phase data exists, and rollback must be planned separately.

**Steps.** Stop the backend, roll the backend back to before 2C-B, then:

```sql
BEGIN;
DROP TRIGGER IF EXISTS trg_research_client_grant_guard ON research_api_clients;
ALTER TABLE research_api_access_logs DROP CONSTRAINT IF EXISTS fk_research_api_access_logs_grant_item;
ALTER TABLE research_api_access_logs DROP COLUMN IF EXISTS grant_item_id, DROP COLUMN IF EXISTS target_filter_id;
ALTER TABLE research_api_clients DROP CONSTRAINT IF EXISTS fk_research_api_clients_grant;
ALTER TABLE research_api_clients DROP COLUMN IF EXISTS grant_id;
DROP TABLE IF EXISTS research_access_grant_item_targets, research_access_grant_items, research_access_grants,
                     research_access_request_item_targets, research_access_request_items;
DROP FUNCTION IF EXISTS research_request_item_guard(), research_request_target_guard(), research_grant_guard(),
                        research_grant_item_guard(), research_grant_target_guard(), research_client_grant_guard(),
                        research_request_item_targets_present(), research_grant_item_targets_present();
DROP INDEX IF EXISTS uq_research_access_requests_status_prefix, uq_research_access_requests_status_hash;
ALTER TABLE research_access_requests
  DROP CONSTRAINT IF EXISTS ck_research_access_requests_requested_lifetime_range,
  DROP CONSTRAINT IF EXISTS ck_research_access_requests_status_secret_pair,
  DROP CONSTRAINT IF EXISTS ck_research_access_requests_status_prefix_format,
  DROP CONSTRAINT IF EXISTS ck_research_access_requests_status_hash_format,
  DROP COLUMN IF EXISTS requested_token_lifetime_days,
  DROP COLUMN IF EXISTS status_prefix,
  DROP COLUMN IF EXISTS status_hash;
COMMIT;
```

The full restore from the verified dump (section 3) is a last resort: it creates a NEW database and discards everything written after the backup.

## 8. Sign-off checklist

- [ ] Preconditions and dry-checks (section 2) clean
- [ ] Backup taken, listed, restored to scratch, counts match
- [ ] Rehearsal on scratch passed: apply, post-checks, 016 validation
- [ ] Backend stopped; 016 applied to the development database; post-checks match
- [ ] Phase 2C-B backend started; one direct issue, one request → approve → claim, and one rotation exercised manually, then revoked

## 9. Rehearsal record (Phase 2C-G1, 2026-11-20)

Environment: PostgreSQL 18.6 on 127.0.0.1:5432 (the same server as `ppc_mpa`). All work on `ppc_mpa` was read-only
(sessions forced to `default_transaction_read_only=on`; a test write was refused). Rehearsal databases were created under new,
previously unused names and never replaced anything.

| Step | Result |
|---|---|
| Preconditions (section 2) on `ppc_mpa` | 001–015 present; no 016 objects; all three dry-checks 0; no other active sessions |
| Baseline fingerprint of `ppc_mpa` | row count + md5 of every row of all 37 public tables, plus schema object counts (184 relations, 440 constraints, 20 triggers, 819 functions) |
| Backup | `pg_dump -Fc` of `ppc_mpa` (409 KB); `pg_restore --list` lists all five key tables (exit 0) |
| Restore | `ppc_mpa_rehearsal_016_20261120` created, restored with `--exit-on-error`; fingerprint **identical** to `ppc_mpa` |
| Apply (section 4) | current file (with the Phase 2C-D claim-freeze guard) applied in 0.4 s, one `COMMIT`; only expected `DROP TRIGGER IF EXISTS` notices |
| Post-checks (section 5) | 38 credentials, 0 without a grant, 37 distinct grants (the rotated successor shares its root's); grant items all `all` (71); request items 52 approved / 12 rejected; grants 23 request + 15 direct, all `not_required`; statuses unchanged (36 revoked, 2 active-but-expired, **0 live**); 0 targets; 0 revocations |
| Backfill equivalence | every credential's effective datasets (scopes ∩ unrevoked grant items) equal its scopes; claimed credentials on their request's grant; rotation successor on its predecessor's grant; every approved request has a grant matching `granted_scopes`; request items match `requested_scopes` — all 0 mismatches |
| Structure | 5 tables; 6 immediate + 4 deferred (`DEFERRABLE INITIALLY DEFERRED`) triggers; 17 FKs and 31 indexes on the new tables; `grant_id` NOT NULL; the five new nullable columns present |
| Validation SQL | 016, 011, 012 and 014 validation files: exit 0, no errors, each ends in `ROLLBACK`; row counts unchanged afterwards |
| Django models | every concrete field of every unmanaged `apps.domain` model (491) exists with compatible nullability; every model queried; `manage.py check` and `check_database` pass |
| Rollback (section 7) | on a second disposable copy `ppc_mpa_rehearsal_016_20261120_rollback`: restore → apply → the three safety counts 0 → the section 7 SQL (extracted verbatim) → fingerprint **identical** to the original `ppc_mpa` (content and schema object counts) |
| Real integration | the current backend (`runserver`, own port, `DB_NAME` from process env only) and the React app (own Vite port, `VITE_API_BASE_URL` from process env only) against the rehearsal DB: `src/app/test-utils/phase2cLiveIntegration.ts`, 14/14 steps, plus a supplementary real-HTTP block (effectiveness and incident statistics through selected grants, a 3-page filtered walk). Not exercised: dashboard login/MFA (sessions were minted), the production frontend build (Vite dev server) |
| `ppc_mpa` afterwards | fingerprint identical to the baseline |

## 10. Phase 2C-G2 deployment checklist (requires separate approval)

**Before the window**
1. Confirm the code to deploy is the reviewed Phase 2C working tree (backend + frontend + `database/migrations/016_*`), committed by the owner.
2. Re-run section 2 on `ppc_mpa` (read-only). Any non-zero dry-check: stop. Re-count live credentials
   (`status = 'active' AND (expires_at IS NULL OR expires_at > now())`); the rehearsal found 0. If any are live, tell their holders first.
3. Take a **durable** backup (not a temp folder; the Phase 2C-G1 rehearsal dump in a temporary scratch folder does NOT count as the G2 backup): `pg_dump -Fc -f <durable-backup-dir>/ppc_mpa_pre016_<yyyymmdd-hhmm>.dump ppc_mpa`. Never overwrite an existing file.
4. Verify it: `pg_restore --list` (exit 0, key tables present); restore into a NEW scratch DB and compare a content fingerprint (row counts + md5 per table) with `ppc_mpa`. Record the dump's size and SHA-256.
5. Optional but recommended: re-run sections 4–5 and the validation files on that scratch restore (the rehearsal above took < 1 minute).

**Maintenance window (backend stopped)**
6. Stop the backend process(es) that use `ppc_mpa` and any other clients (the LAN dev server, shells). Confirm with
   `SELECT pid, application_name, state FROM pg_stat_activity WHERE datname = 'ppc_mpa' AND pid <> pg_backend_pid();` (expect none).
   The frontend may stay up, but it will show errors until step 9.
7. Apply: `psql -v ON_ERROR_STOP=1 -d ppc_mpa -f database/migrations/016_research_access_targets.sql` (no `-1`; no Django `migrate`).
   On any error: nothing was applied (single transaction). Stop, keep the backend on the OLD code, investigate.
8. Run the section 5 post-checks and expect the section 9 numbers (re-derived from the step 2 inventory if it changed).
   Run the four validation files **only on the scratch restore**, not on `ppc_mpa` (their behavioural blocks insert fixtures, even though they roll back).
9. Start the new backend (current working tree). `manage.py check` and `manage.py check_database` must pass.
9a. Deploy the frontend from the SAME tree: a production build (`npm run build`) whose `VITE_API_BASE_URL` is the real https API URL, or
    restart the dev server for development use. Ask users to hard-refresh: the status page now requires the `access` field and the
    credential pages read `revoked_scopes`, which only the new backend provides.

**Post-migration API checks (no real researcher data is changed)**
10. Anonymous: `GET /api/v1/public/research-access/catalog/` → 200, `ordinances:read` has `direct_selection: false`; `?dataset=ordinances:read` → 404.
11. Existing credentials: none is live (0 live in section 1a), so the research API answers 401 to any old token (see section 1a). Do not reactivate any.
12. Admin (a real Admin session): the credential list loads with `revoked_scopes` on every row; one credential detail shows its grant.
13. **(Writes to `ppc_mpa`; only inside the approved G2 window.)** A throwaway end-to-end check, then cleanup: direct-issue one credential with `@example.invalid` contact for one dataset `all`
    → `GET /research/access/` 200 → one list call 200 → an ungranted dataset 403 → revoke it → 401. Revoke only what was created here.

**If something fails after step 7**
- Behaviour problem in the new backend: prefer fixing forward; the database change is backward-safe for reads.
- Must undo: stop the backend, roll the backend back to before Phase 2C-B, run section 7's safety counts. If all three are 0, run
  the section 7 SQL (rehearsed: it restores the exact pre-016 state). If any is non-zero, do NOT run it: later-phase data exists.
- Last resort: restore the step 3 dump into a NEW database and repoint the backend; never restore over `ppc_mpa`.
