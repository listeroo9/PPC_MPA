# Migration 020 — MEAT assessment lifecycle (Active / Inactive) (applied to production 2026-12-15; not applied to `ppc_mpa`)

Migration: `020_meat_assessment_lifecycle.sql` (validation: `020_meat_assessment_lifecycle_validation.sql`; read-only checks for a live database: `020_meat_assessment_lifecycle_precheck.sql`, `020_meat_assessment_lifecycle_postcheck.sql`).
Application release: `ce136c2` (later commits on `backup/before-rollback` are documentation only). Production before this release: both services at `71957b5`, migrations 001–019, Auto-Deploy off (developer-confirmed 2026-12-15).

**Purpose.** An Admin can deactivate a MEAT assessment that was submitted or reviewed by mistake, duplicated, or created for testing, and reactivate it later, each with a required reason. Nothing is deleted and the workflow status (draft / submitted / returned / reviewed) never changes. Inactive assessments stay readable in the operational record views and are excluded from recognized results: public MEAT (Public Map, View Map, Map Editor colouring), Analytics & Reports and their exports, the Dashboard figures, and the Researcher API.

**Status.** Verified on disposable databases only (test runner, `apps.api.test_meat_lifecycle_migration`, and a local dress rehearsal of the production runbook below with `psql` 18.6). **Applied to production on 2026-12-15** and the application released (developer-confirmed 2026-12-16; see "Production execution record" at the end). Not applied to the local development database `ppc_mpa` (checked 2026-12-16). Django `migrate` is never used.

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
3. **Check** with the read-only `020_meat_assessment_lifecycle_postcheck.sql`. The behavioural `020_meat_assessment_lifecycle_validation.sql` (ends in ROLLBACK; expects NOTICE "Migration 020 behavioural checks passed") belongs on a test database or a recovered copy, **not production**: it inserts throw-away users, an MPA and assessments inside its transaction and holds their locks while it runs.
4. **Deploy the backend.** The `EffectivenessAssessment` model now reads the lifecycle columns: running the new backend before step 2 makes every assessment query fail with a missing-column error.
5. **Deploy the frontend.**

## Compatibility
- **Old backend + migrated database:** works (the new columns have defaults and the old code never writes them). The old backend has no lifecycle routes, so nothing can be deactivated. **Verified 2026-12-15** with the `71957b5` backend source on a test database that includes 020: its public MEAT, research effectiveness, result-limit, cache-policy, domain and operational API tests gave the same results as without 020, and its full MEAT workflow (create, answers, submit, return, edit, resubmit, review) succeeded. The only difference is its schema-parity test, which reports the four new columns as unknown to the old model (expected; the model is unmanaged and selects only the columns it names).
- **New backend + old frontend:** works. The old frontend ignores the new fields and does not offer the actions. Backend-enforced consumers (public MEAT endpoints, Researcher API) already exclude inactive assessments. However, the old frontend's Analytics & Reports and Dashboard select reviewed assessments **on the client** from the operational list, so with the old frontend an inactive Reviewed assessment would still be counted there, and an old Management Effectiveness page would still show the Review/Return/Continue buttons for inactive records (the backend refuses them with 409). Deploy the frontend promptly after the backend.
- **Reverting to an older backend after inactive assessments exist** is unsafe: the old selectors do not know `lifecycle_status`, so **inactive assessments would re-enter recognized results** (public MEAT, Researcher API, analytics). The database guards stay in place (inactive rows remain frozen), but eligibility filtering is application code. If a revert is unavoidable, treat it as a data-exposure decision: list the inactive assessments first (`SELECT assessment_id, mpa_id, status FROM effectiveness_assessments WHERE lifecycle_status = 'inactive'`) and confirm that their re-exposure is acceptable.
- **Re-running the migration** never resets a lifecycle decision: `ADD COLUMN IF NOT EXISTS` leaves existing values untouched, constraints are added only if missing, and functions/triggers are replaced with the same definitions.

## Rollback
Roll-forward only. Before any assessment has been deactivated, the objects can be dropped by hand (`DROP TRIGGER ... ; DROP FUNCTION ... ; ALTER TABLE effectiveness_assessments DROP CONSTRAINT ..., DROP COLUMN ...; DROP TYPE assessment_lifecycle_status;` plus the index) together with reverting the application code. After deactivations exist, dropping the columns would silently restore invalid assessments to recognized results, so do not.

## Limits
- Direct database deletion of assessments is unchanged and out of scope (responses still cascade; the guard does not block a cascade).
- Because `reviewed_by` / `returned_by` are protected while inactive, a hard delete of a user who reviewed or returned an inactive assessment is refused (their `ON DELETE SET NULL` would modify a frozen row). Users are only soft-removed (migration 018), so this does not affect the application.
- A superuser can bypass triggers.

## Production release runbook

Owner-run. Executed against production on 2026-12-15; the confirmed results are in "Production execution record" at the end. **Do not run 020 again.**

**Stop rule.** Every `psql` command runs with `ON_ERROR_STOP` (`--set=ON_ERROR_STOP=1` on the command line; the check scripts also set it), so the first SQL error ends the script with a non-zero exit code. After every command, read the printed exit code and the output: **any non-zero exit code, any `ERROR` line, or any `f` in a check means stop**. Do not continue to the next step until the cause is understood. Times are short: 020 adds columns with a constant default (no table rewrite), validates a CHECK and an FK on small tables, and builds one small index. In the local rehearsal it took 0.1 s.

### Prerequisites (owner actions in Render and locally)
1. **Auto-Deploy stays off** on `ppc-mpa-frontend` and `ppc-mpa-api` (confirmed 2026-12-15). Pushing does not deploy; every deploy below is a Manual Deploy.
2. **Backup readiness (database Recovery page) — mandatory · Checkpoint 0.** Create a fresh **logical export** and wait until Render shows it as completed. Confirm that **Point-in-Time Recovery** is available and covers the release window. **Step 3 must not start until both are confirmed;** without them the migration is not run. Never use Render's logical-export restore command against production (it drops and recreates objects); a recovery is a **new** instance.
3. **Connection from your computer.** Use the database's *External* connection details. Keep them in a password manager or `%APPDATA%\postgresql\pgpass.conf`, never in the repository, a script or a command line. If the database restricts inbound IPs, allow your current IP for the session and remove the rule afterwards.
4. **Client:** `C:\Program Files\PostgreSQL\18\bin\psql.exe` (18.6, verified locally). Run from the latest `backup/before-rollback` commit (documentation-only after `ce136c2`) with a clean `database/` folder (`git status --short database` prints nothing), so the committed SQL is what runs.
5. **No environment-variable changes** are needed on either service (none were added between `71957b5` and `ce136c2`). If `DATABASE_URL` must change for another reason (for example a credential rotation), apply it on `ppc-mpa-api` with **Save and deploy** (reuses the existing build) and verify it took effect before continuing; on 2026-12-15 **Save only** followed by **Restart service** did not apply the new value (see *Credential rotation before 020*). Never use *Save, rebuild, and deploy* or *Deploy latest commit* before Step 4 passes.
6. Pick a quiet period. Adding the FK briefly locks `users` against writes (sign-ins write to it); `lock_timeout` makes the migration stop after 10 s instead of queuing.

### PowerShell session (once)
```powershell
$psql = "C:\Program Files\PostgreSQL\18\bin\psql.exe"
$env:PGHOST = "<external host>"; $env:PGPORT = "5432"; $env:PGDATABASE = "<database>"; $env:PGUSER = "<user>"
# password from pgpass.conf (preferred) or typed at the prompt; do not set it in history
$env:PGSSLMODE = "verify-full"; $env:PGSSLROOTCERT = "system"
# TLS as in the 019 preflight (verify-full). If psql cannot load the "system" root store on this Windows client, set
# PGSSLROOTCERT to the path of a trusted CA bundle file instead; do not lower PGSSLMODE without deciding so explicitly.
$out = "$env:USERPROFILE\Documents\MPA_Evidence\2026-12-XX_Migration020"   # private, outside the repository
New-Item -ItemType Directory -Force $out | Out-Null
```

### Step 1 — Record the "before" state of the running application (`71957b5`)
```powershell
curl.exe -s -o NUL -w "%{http_code}`n" https://ppc-mpa-api.onrender.com/api/v1/health/                                  # 200
curl.exe -s https://ppc-mpa-api.onrender.com/api/v1/public/meat-effectiveness/ -o "$out\public_meat_before.json"
(Get-FileHash "$out\public_meat_before.json").Hash
```
Note, as an Administrator, the Management Effectiveness total, the Dashboard MEAT figures and the Analytics & Reports MEAT figures (or screenshots in `$out`).

### Step 2 — Read-only pre-check · **Checkpoint A**
```powershell
$env:PGOPTIONS = "-c default_transaction_read_only=on"
& $psql --no-psqlrc --set=ON_ERROR_STOP=1 -f database\migrations\020_meat_assessment_lifecycle_precheck.sql *> "$out\precheck.txt"; $LASTEXITCODE; Get-Content "$out\precheck.txt"
Remove-Item Env:PGOPTIONS
```
Expected: exit code `0`; `read_only` = on; PostgreSQL 18.x; every value in section 2 is `t`; no open transaction older than a few seconds. **Record the counts and both md5 values.** Stop on any `f`: the database is not in the expected 019 state (or 020 is already present: then only run Step 4).

### Step 3 — Apply migration 020 · **Checkpoint B**
**Gate:** run only after Checkpoint 0 (backup and recovery confirmed) and Checkpoint A (pre-check passed), and with the owner's explicit go-ahead.
Write down the UTC time first (the Point-in-Time Recovery target "just before 020").
```powershell
(Get-Date).ToUniversalTime().ToString("u")
& $psql --no-psqlrc --set=ON_ERROR_STOP=1 -c "SET lock_timeout = '10s'" -f database\migrations\020_meat_assessment_lifecycle.sql *> "$out\apply.txt"; $LASTEXITCODE; Get-Content "$out\apply.txt"
```
Expected: exit code `0`, output ends with `COMMIT`. Two NOTICEs "trigger … does not exist, skipping" are normal on the first run.
If it reports `canceling statement due to lock timeout` (exit 3): the transaction rolled back and **nothing changed**. Wait for a quieter moment and run Step 3 again. Any other error: stop; nothing was committed.

### Step 4 — Read-only post-check · **Checkpoint C**
```powershell
$env:PGOPTIONS = "-c default_transaction_read_only=on"
& $psql --no-psqlrc --set=ON_ERROR_STOP=1 -f database\migrations\020_meat_assessment_lifecycle_postcheck.sql *> "$out\postcheck.txt"; $LASTEXITCODE; Get-Content "$out\postcheck.txt"
Remove-Item Env:PGOPTIONS
```
Expected: exit code `0`; every value in section 1 is `t`; `all_active_untouched` = `t` and `inactive` = 0; counts and **both md5 values identical to Step 2**. Any difference: **do not deploy**. The old application keeps working on the migrated schema; investigate first.
Do not run the behavioural validation script on production, and there is no need to run 020 a second time.

### Step 5 — The running old application still works · **Checkpoint D**
Health 200; `public/meat-effectiveness/` downloaded again has the same hash as in Step 1; Management Effectiveness, Dashboard and Reports show the Step 1 figures.

### Step 6 — Deploy the backend (`ppc-mpa-api`) · **Checkpoint E**
Render → `ppc-mpa-api` → Manual Deploy → **Deploy latest commit** (documentation-only after `ce136c2`; same application code). If the build fails, the old version keeps running on the migrated database (Step 5).
```powershell
curl.exe -s -o NUL -w "%{http_code}`n" https://ppc-mpa-api.onrender.com/api/v1/health/                                                            # 200
curl.exe -s -o NUL -w "%{http_code}`n" -X POST https://ppc-mpa-api.onrender.com/api/v1/meat-assessments/00000000-0000-0000-0000-000000000000/deactivate/   # 401 (404 = old version still running)
curl.exe -s https://ppc-mpa-api.onrender.com/api/v1/public/meat-effectiveness/ -o "$out\public_meat_after.json"; (Get-FileHash "$out\public_meat_after.json").Hash   # same as Step 1
```
The public hash stays the same because every assessment is Active and the new review-time ordering picks the same assessments as before. If it differs, compare the two files before going on; a difference is expected only if someone reviewed an assessment or changed the public date setting in between.
Until the frontend is deployed, the old frontend may still show Review/Return buttons; nothing can be deactivated yet, so its figures are still correct.

### Step 7 — Deploy the frontend (`ppc-mpa-frontend`) · **Checkpoint F**
Render → `ppc-mpa-frontend` → Manual Deploy → **Deploy latest commit**. Reload the application; an installed PWA picks up the new version through its update prompt.

### Step 8 — Production acceptance (read-only by default)
1. Administrator, Management Effectiveness: **Active** is selected; its total equals the Step 1 total; **Inactive** shows none; **All** equals Active. No Inactive badges.
2. Open a Reviewed assessment: **Deactivate Assessment** is offered. Open the dialog and press Deactivate with an empty reason: it is refused with the reason message. **Cancel.** (Nothing is written.)
3. Staff account: no Deactivate or Reactivate button anywhere.
4. Dashboard and Analytics & Reports: MEAT figures equal Step 1. Public map in Management Effectiveness mode: unchanged.
5. Optional, only for a genuinely mistaken, duplicate or test assessment: deactivating it **is** the intended use. Afterwards it shows Inactive with your reason; the submitting Staff member is notified; it leaves the public map, Dashboard, Reports and the Researcher API; the next active Reviewed assessment of that MPA (if any) is shown instead. Do **not** deactivate and reactivate a valid assessment only as a test: the attribution stays on the record and Staff receive notifications.
Keep the evidence folder until the release is accepted; never commit it.

### Rollback decisions
| Situation | Action |
|---|---|
| Step 3 stopped on lock timeout | Nothing changed. Retry later. |
| Step 4 differs from Step 2 | Do not deploy. The old application runs normally on 020. Investigate; restore only if data is actually wrong (Point-in-Time Recovery to the Step 3 time, as a new instance). |
| Backend build or start fails (Step 6) | The old backend keeps running on 020. Fix forward. |
| Application problem after Step 6/7, **no** assessment deactivated yet (`SELECT count(*) FROM effectiveness_assessments WHERE lifecycle_status = 'inactive'` = 0) | Redeploy `71957b5` on both services (frontend and backend). **Keep 020.** |
| Application problem after an assessment **was deactivated** | Prefer fixing forward. An older backend has no lifecycle eligibility: Inactive assessments would re-enter the public map, Researcher API, Dashboard and Reports. Revert only as an explicit data-exposure decision, after listing them (`SELECT assessment_id, mpa_id, status FROM effectiveness_assessments WHERE lifecycle_status = 'inactive'`). |
| Schema rollback | Not planned. Never drop the 020 objects once any assessment has been deactivated. |

### Credential rotation before 020 (production, 2026-12-15)
A production database credential was exposed during connection troubleshooting, so it was rotated after Checkpoint A and before Step 3. Values, host names and user names are kept out of this record.
1. Render → `ppc-mpa-db` → Info → Credential Rotation → **+ New default credential**.
2. Read-only rights check with the new credential, before any service used it: owner rights on `effectiveness_assessments` and `meat_assessment_responses`, `REFERENCES` on `users`, `CREATE` on schema `public`: all `t`; no public table without SELECT/INSERT/UPDATE/DELETE. Exit codes 0.
3. `ppc-mpa-api` `DATABASE_URL` set to the new Internal URL with **Save only**, then **Restart service**. The service stayed at `71957b5` and the checked endpoints answered.
4. `pg_stat_activity` showed 0 connections for the old user; the old (original) credential was then deleted in Render, which revokes its login.
5. **Incident:** afterwards `/health/` still returned 200 (it does not query the database) but `public/meat-effectiveness/` returned **500**, and the database log showed `FATAL` for the original role, which is no longer permitted to log in. The running backend was still using the old `DATABASE_URL`: the restart had not applied the saved value. The empty `pg_stat_activity` snapshot did not prove the switch either, because the backend holds connections only while serving requests (`DB_CONN_MAX_AGE`, default 60 s).
6. **Correction:** the environment was saved again with **Save and deploy**. `public/meat-effectiveness/` returned 200 and its SHA-256 matched the Step 1 baseline exactly. Duration of the 500 responses: not recorded.
7. Read-only rights check repeated with the new credential after the revocation: unchanged, all `t`. Pre-check repeated (Checkpoint A′): all `t`, counts and both md5 values identical to Checkpoint A. No data changed.

**Lesson for future rotations:** apply `DATABASE_URL` with **Save and deploy**; prove the switch with an endpoint that queries the database (not `/health/`) and a sign-in, while the old credential still works; only then delete the old credential.

### Local dress rehearsal (2026-12-15, disposable database, PostgreSQL 18.6, synthetic data)
Same commands and scripts as above: pre-check read-only and all `t`; 020 refused in a read-only session; behind a conflicting lock it stopped after 10.1 s and the pre-check was unchanged; applied in 0.1 s; post-check all `t` with identical counts and md5 values; behavioural validation passed; after a deactivation, re-applying 020 kept the assessment Inactive with its attribution and left the responses unchanged. Not rehearsed: a Render recovered copy, the logical export restore, the Render builds.

## Production execution record (2026-12-15; developer-confirmed 2026-12-16)
Only the following results are confirmed:
1. Migration 020 executed successfully, and its structural verification (the read-only post-check) passed.
2. Existing assessment records and their responses were preserved.
3. An assessment was deactivated successfully.
4. The deactivation reason is shown in the assessment details modal.
5. After the deactivation, the map's Management Effectiveness result for that MPA changed from "Under Establish" to "No Reviewed Assessment".

Not recorded as confirmed: the remaining Step 8 acceptance checks (1–4), timings, and the exact commit each Render service runs (to be verified in Render; repository HEAD is not assumed to be deployed).
