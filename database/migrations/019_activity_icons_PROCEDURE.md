# Migration 019 — Persistent custom activity icons (applied to production on 2026-12-01)

Migration: `019_activity_icons.sql` (validation: `019_activity_icons_validation.sql`).

**Purpose.** Stores custom activity icons in PostgreSQL and lets ordinance rules reference them safely. The earlier browser-local icon storage was retired and never replaced.

**Status.** Verified on disposable databases and rehearsed on a recovered copy of production (below). **Applied to production on 2026-12-01: 6 of 6 checks, 42 compared tables unchanged.** Do not run it there again. The steps below are kept for other databases and for reference.

> **Rollout order matters.** Apply this migration **before** running the updated backend. Back up first.

## What it adds
| Object | Purpose |
|---|---|
| `activity_icons` | Name, category, normalized PNG (at most 300 KB, 256 x 256), SHA-256, active flag, creator. At most 200 rows |
| `ordinance_rules.custom_icon_id` | Generated from `icon_key` (`custom:<uuid>`); NULL for bundled, legacy and empty keys. Written by PostgreSQL only and deliberately not mapped in Django |
| `ordinance_rules_custom_icon_fk` | A custom key must exist; a referenced icon cannot be deleted |
| `ordinance_rules_custom_icon_format_chk` | A key that starts with `custom:` must be well formed |
| `trg_activity_icons_guard` | The image and identity never change; the category cannot change while a rule uses the icon |
| `trg_activity_icons_capacity` | 200-icon limit, also under concurrent inserts |
| Unique indexes | Name (ignoring case) and image, per category |

No existing value changes.

## Pre-checks (read-only, on the target)
```sql
SHOW server_version;                                                          -- 18 expected; only 18 is verified. The validation script expects PostgreSQL 18 error codes
SELECT count(*) FROM ordinance_rules WHERE icon_key ~* '^\s*custom:';         -- must be 0; otherwise 019 refuses
SELECT count(*), pg_size_pretty(pg_total_relation_size('ordinance_rules')) FROM ordinance_rules;
SELECT pg_size_pretty(pg_database_size(current_database()));                  -- see Storage
SELECT pid, state, now() - xact_start AS age FROM pg_stat_activity WHERE xact_start IS NOT NULL ORDER BY 3 DESC;  -- without query text: it can contain personal data
```
Confirm a recent backup **and** that restoring it works before continuing.

## Storage
- A full library is 200 icons x 300 KB, about 60 MB in the worst case; typical 256 x 256 pictograms are far smaller. Each backup grows by the same amount.
- The migration briefly needs a second copy of `ordinance_rules` (table and indexes) while it is rewritten.
- Require free database storage of at least **150 MB plus twice the current size of `ordinance_rules`**, and confirm that the plan's storage limit leaves normal growth on top of that.

## Backup and restore check
1. Note the row counts of `ordinances`, `ordinance_rules`, `approval_requests`, `users` and `mpas`.
2. On Render (paid database): create a logical **export** on the database's Recovery page (kept seven days) and, for the rehearsal, use **Point-in-Time Recovery**,
   which creates a **new, separate** instance and leaves the original untouched. No production data leaves Render that way. Free databases have neither.
   Without Point-in-Time Recovery: `pg_dump --format=custom --no-owner --no-acl --file=<private path outside the repository>.dump`, with the connection in the
   `PG*` environment variables (never in the command line), then `pg_restore --no-owner --no-acl --exit-on-error` into a new empty database.
3. **Never** use Render's documented restore command for logical exports against the production database: it drops and recreates objects.
4. Compare the row counts and checksums, then on the copy: apply 019, run `019_activity_icons_validation.sql`, and start the new backend against it once.
5. Keep the dump until the release is accepted. Never commit it.

## Apply and verify
1. Choose a quiet period. Adding the generated column rewrites `ordinance_rules` under an exclusive lock: short for a small table. `lock_timeout` is 10 s, so it fails cleanly instead of blocking the application behind a long transaction; run it again later.
2. Run `019_activity_icons.sql` (idempotent, one transaction).
3. Run `019_activity_icons_validation.sql` on a **restored copy**, not on production: it ends in ROLLBACK, but it fills the library to 200 icons inside its transaction and holds locks while it runs.
4. On production, confirm: `SELECT count(*) FROM activity_icons;` returns 0 and `SELECT count(*) FROM ordinance_rules WHERE custom_icon_id IS NOT NULL;` returns 0.

## Release order
0. Auto-Deploy off for both services. Apply 019 **before** pushing the release, so that no deployment can start the new code without it.
1. Pre-checks, storage and backup above. Pillow advisories checked again **on the day** (`backend/README.md`).
2. Apply 019 to production. The **running (old) backend keeps working**: it neither reads nor writes the new objects.
3. Deploy the **backend**. The image build is the real check of the Linux Pillow wheel: if it fails, the running version stays. Confirm `/api/v1/health/`, then that `/api/v1/activity-icons/` without login returns 401 (404 would mean the old version).
4. Deploy the **frontend**.
5. Verify manually: Admin adds, renames, archives, restores and deletes a disposable icon; Staff can select but not manage; a correction shows its icon on the Admin map, the MPA record and the public map; the icon survives a backend restart; bundled pictograms are unchanged; the disclosure setting still hides rules. Remove the disposable data.

A backend deployed before 019 fails on icon requests and on every rule write that uses a custom icon. A frontend deployed before the backend shows "Custom icons could not be loaded"; bundled icons keep working.

## Rollback
- **Application problem:** redeploy the previous version and **keep 019**. The previous code neither names nor needs the new objects. Rules that use custom icons simply show no image.
- **Before any custom icon is assigned** (`SELECT count(*) FROM ordinance_rules WHERE custom_icon_id IS NOT NULL` = 0, and no pending proposal contains `custom:`): the objects may be dropped with the script below (rehearsed; it refuses if any icon exists or is referenced).
- **After assignment: never drop them.** The images exist nowhere else. Correct forward, or restore the pre-migration backup and accept losing every later change.

### Schema rollback script (only before any icon exists)
```sql
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE ordinance_rules, approval_requests, activity_icons IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM activity_icons) OR EXISTS (SELECT 1 FROM ordinance_rules WHERE icon_key ~* '^\s*custom:')
     OR EXISTS (SELECT 1 FROM approval_requests WHERE status = 'pending' AND proposed_payload::text ~* 'custom:') THEN
    RAISE EXCEPTION 'icons exist or are in use: keep migration 019';
  END IF;
END $$;
ALTER TABLE ordinance_rules DROP CONSTRAINT ordinance_rules_custom_icon_fk;
ALTER TABLE ordinance_rules DROP CONSTRAINT ordinance_rules_custom_icon_format_chk;
ALTER TABLE ordinance_rules DROP COLUMN custom_icon_id;
DROP TABLE activity_icons;
DROP FUNCTION activity_icons_guard();
DROP FUNCTION activity_icons_capacity();
COMMIT;
```

## Rehearsal (2026-11-30, disposable databases, PostgreSQL 18)
26 ordinances, 375 rules, 2 proposals, created by the previous backend version:
- `pg_dump` and `pg_restore` into an empty database: rows identical in every compared table, before 019 and again with icons in use.
- 019 took under a second, changed no existing row, and is repeatable. Behind a long transaction it stopped at 10 s and left nothing.
- The previous backend returned identical responses before and after 019 and could still write ordinances. The new backend returned the same responses.
- Code rollback with icons in use: the previous backend reads and edits those rules and keeps their icon keys.
- Repeated against the deployed security release (`38aa55a`) and the combined code, with the same results. A read-only session refuses 019.
- The fixtures of this local rehearsal are synthetic.

## Production preflight and Render rehearsal (run by the owner; results reviewed from the owner's sanitized report)
**Read-only preflight on production (2026-11-30):** TLS verify-full; read-only session and transaction; PostgreSQL 18.7, PostGIS 3.6.2; 11 MPAs, 12 ordinances,
158 rules; all twelve checks true; `ordinance_rules` 128 kB; about 4.89 GB free against 150 MB required. Nothing was changed.

**Rehearsal on a Point-in-Time Recovery instance** (no service connected; deleted afterward): **18 of 18 checks passed.**

| Verified | Result |
|---|---|
| Recovery | The recovered copy opened with the same counts as production |
| Migration | Applied in 3 s including the connection; structure checks passed |
| Data preservation | Checksums of all 42 compared tables identical after every stage |
| Behavioural validation | Passed; left nothing behind |
| Schema rollback before any icon | Removed every 019 object; records identical |
| Repeatability | Applied again in 2 s; a third run was harmless |

- **Not verified by it:** the logical export (created and kept in Render, **not restore-tested**), the new application code on Render, the Docker build with Pillow.

**Production (2026-12-01).** Guarded read-only preflight 12 of 12, then the migration: 6 of 6 checks in 3.2 s including the connection; existing records identical. The
behavioural validation and the schema rollback were **not** run on production. The application release followed (`56f2b31`): the Docker build with Pillow 13.0.0 succeeded,
health 200, icon library without login 401, unknown public icon 404. A custom icon exists there, so the schema rollback script below refuses by design.
- Render's dashboard states that databases are billed and prorated by the second.

## Limits
- Database backups include the images.
- A custom key is checked by SQL for existence and form. Category match and active state are enforced by the service, because they depend on whether the assignment is new.
