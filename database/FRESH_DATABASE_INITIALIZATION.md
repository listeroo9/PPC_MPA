# Fresh production database initialization (PostgreSQL 18 + PostGIS)

Note: the rehearsal drove the same files and order through Python/psycopg and the Django commands; the PowerShell/`psql`
wrappers below were not run verbatim.

Status: rehearsed end to end on a disposable `test_` database (steps 1–6 and the Django checks). Step 7 uses the new
`create_first_admin` command, verified by automated tests on a disposable `test_` database only. Never run any of this against
`ppc_mpa` or any database that already holds real data.

This procedure is for a **brand-new, empty** database. It does not migrate data from development, and it never runs a
blanket `python manage.py migrate` (Django owns only the four `identity` migrations; SQL owns everything else).

## Who runs what
| Layer | Owner | How it is applied |
|---|---|---|
| Domain schema (`database/ppc_mpa_schema.sql`, `migrations/001`–`019`) | SQL | `psql`, in numeric order, once |
| `identity_refresh_token_sessions`, `identity_login_mfa_challenges`, `identity_user_email_verifications`, `django_migrations` | Django | `python manage.py migrate identity` only |
| `auth`, `contenttypes` and their tables | nobody | **never created** in this database (verified) |

Run every command from a trusted operator machine with `psql` and the backend virtual environment, using the database's
**external** connection string held in a shell variable (never typed into a file, a script argument list or this repository).
Render documents `CREATE EXTENSION` support for PostGIS; confirm in your Render workspace that the database user may create
`postgis` and `pgcrypto` (not verified here).

```powershell
$env:PPC_DB_URL = "<external connection string, entered at the prompt, never committed>"
```

## Sequence

### 1. Create the database and confirm the server
Create the PostgreSQL 18 instance in the Render dashboard (a paid plan: free databases expire and have no backups).
```powershell
psql $env:PPC_DB_URL -c "select version();" -c "select name from pg_available_extensions where name in ('postgis','pgcrypto');"
```
Expect PostgreSQL 18 and both extensions listed.

### 2. Extensions
Nothing separate to run: `ppc_mpa_schema.sql` begins with `CREATE EXTENSION IF NOT EXISTS postgis;` and `pgcrypto`. If it fails
with a permission error, stop and fix the database role; do not continue.

### 3. Base schema and SQL migrations (strict order)
From the repository root. `ON_ERROR_STOP` makes psql stop at the first failure. Do **not** use `-1`/`--single-transaction`:
the files manage their own transactions (and `010` has none).
```powershell
$files = @("database/ppc_mpa_schema.sql") + (Get-ChildItem database/migrations -Filter "0*.sql" |
  Where-Object { $_.Name -notlike "*_validation.sql" } | Sort-Object Name | ForEach-Object { "database/migrations/$($_.Name)" })
$files   # review: base, then 001 … 019 (20 files)
foreach ($f in $files) { psql $env:PPC_DB_URL -v ON_ERROR_STOP=1 -f $f; if ($LASTEXITCODE -ne 0) { Write-Error "FAILED: $f"; break } }
```

### 4. Django identity migrations only
```powershell
cd backend
# production environment variables for the target (DJANGO_DEBUG unset/false, DATABASE_URL = the same database, etc.) must be set in this shell
python manage.py migrate identity
```
Expect exactly `identity.0001` … `0004`. Do **not** run `migrate` without the `identity` label.

### 5. Validation scripts
They create fixtures inside a transaction and end in `ROLLBACK`, so they leave nothing behind, but they need an **empty**
database (`017` requires zero holders). Run them **before** any account exists. Use the same set the Django test runner uses:
```powershell
$validations = @("019","018","017","016","015","014","013","012","011","010","009","008") | ForEach-Object { "database/migrations/${_}_*_validation.sql" }
foreach ($pattern in $validations) { Get-ChildItem $pattern | ForEach-Object { psql $env:PPC_DB_URL -v ON_ERROR_STOP=1 -f $_.FullName } }
psql $env:PPC_DB_URL -v ON_ERROR_STOP=1 -f database/ppc_mpa_schema_validation.sql
```
Do **not** run `001`–`007` validations on a finished database: they test the state *at that point in history*. In the rehearsal
`004_…_validation.sql` fails with "Self-approved request was accepted" because migration `010` deliberately allows the Admin
self-review path. That failure is expected and not a defect.

### 6. Integrity and readiness checks (read-only)
```powershell
psql $env:PPC_DB_URL -f database/ppc_mpa_backend_readiness.sql
python manage.py check_database
python manage.py check
```
Expected state of a fresh database (observed in the rehearsal): extensions `postgis`, `pgcrypto`; 44 public tables (43 were observed
before migration 019 added `activity_icons`) including the
three `identity_*` tables and `django_migrations` (4 identity rows only); no `auth_*` or `django_content_type` tables; roles
`admin` and `staff`; 48 MEAT catalog items; **0** users, MPAs, ordinances, audit rows, notifications, system settings,
authority holders and research clients; no invalid indexes. Several constraints are listed by `pg_constraint` as *not validated*:
they were added `NOT VALID` on purpose (to protect legacy rows) and still enforce every new or updated row.

### 7. First Admin (`create_first_admin`)
Run once, from an interactive terminal with the production environment set for the target database (the same shell as step 4).
```powershell
cd backend
python manage.py create_first_admin
```
There are **no arguments and no flags**; nothing secret is ever passed on the command line. Prompts, in order:
1. `Display name for the first Admin:`
2. `Email address (it will be verified by an emailed code at first sign-in):` — use a **real mailbox the owner controls**.
3. `Password (not shown):` then `Repeat the password:` — typed twice, never echoed. Policy: 8–64 characters, at least one
   number, at least one special character, and not a commonly used password.
4. A masked summary (`j***@example.org (admin, active)`), then `Type CREATE to create the account:`. Anything else writes nothing.

Behavior and guards:
- Refuses when run non-interactively (scripts, pipes, CI) and refuses **before prompting** if any Admin account row already
  exists (any status, including removed). There is no override; it is only for the first Admin of a new system.
- Creation is one transaction under a database advisory lock, so two simultaneous attempts cannot both succeed.
- The password is stored only as the application's standard password hash. The account is `active` and is **not** forced to change
  its password (the owner just chose it). The email is stored **unverified**.
- One audit entry (`first_admin_created`, high severity, no actor) is written without the email, password or hash.
- It assigns **no** Protected Authority and adds no API endpoint or login path.

**Never use a demo, seed, development or "temporary" credential in production**, and never insert an Admin row by hand. The
`seed_demo_*` commands create accounts with known passwords and must not be run against a production database.

### 8. First sign-in, then Protected Authority bootstrap and enrollment
1. **Outbound email must already work** (production SMTP configured and tested): the first sign-in requires an emailed
   ownership code, because the email is unverified. (The `.test`/`.invalid` development bypass exists only when
   `DJANGO_DEBUG=true`.)
2. The owner signs in with the email and password; the app emails a one-time **email-verification code** (5 minutes by default,
   limited attempts, resend cooldown). After entering it, the sign-in continues as normal (login code step as configured).
3. Set a new production `AUTHORITY_TOTP_ENCRYPTION_KEY` (a Fernet key generated offline, never the development key) and apply
   migration `017` (already done in step 3).
4. On the server or operator machine: `python manage.py bootstrap_protected_authority --dry-run`, then without `--dry-run`;
   enter the owner's email and type `BOOTSTRAP`. This creates a **pending** assignment valid for 7 days.
5. The owner then completes Protected Authority enrollment in the app: current password, an **emailed enrollment code**, then
   scanning the authenticator secret (shown once) and confirming a TOTP code. Authority is not active until that confirmation.

### 9. Application readiness
Start the API; `GET /api/v1/health/` returns 200 and the first Admin signs in. In production an unverified Admin must complete
**email verification** (an emailed one-time code) at first sign-in, so SMTP must work before that first login. (The
development bypass for `.test` / `.invalid` addresses applies only when `DJANGO_DEBUG=true`.)

## Failure and recovery
- **`create_first_admin` refuses** ("already initialized"): an Admin row exists. Do not force it; sign in with that account. If
  it was created with a wrong email or forgotten password and **no other data exists yet**, recreate the database (below); once
  the system has real data, use the existing Admin recovery procedures instead (Emergency Recovery needs the recovery key).
- **Mistyped email** (the verification code never arrives): while the database is still brand-new, recreate it and rerun steps
  1–7. Do not edit the row by hand.
- **Command interrupted or failed**: nothing is written (single transaction). Fix the stated cause and run it again.
- **Verification email not delivered**: fix SMTP first; the account stays unverified and the next sign-in resends a code
  (60-second cooldown).
- **Before any real account or record exists** (a fresh database): a failure in steps 1–6 is recovered by dropping and
  recreating the database, then repeating from step 1. Files with their own `BEGIN`/`COMMIT` roll back as a unit, but `010`
  has no transaction and can apply partially, so do not try to resume mid-sequence on a database you did not recreate.
- Re-applying `017` and `018` on a populated disposable database succeeded (they are idempotent). Do not assume the other files are.
- A validation script failure (other than the documented `004` case) means the schema is wrong: stop, recreate, and investigate.
- **After the first Admin exists:** never drop the database. Restore from the provider's backup and rehearse the restore first;
  keep `AUTHORITY_TOTP_ENCRYPTION_KEY` and the other secrets backed up **separately** from the database (losing the key makes every
  enrolled authenticator unusable).
- If `migrate identity` fails, fix the cause and re-run it; applied identity migrations are recorded in `django_migrations`.
- Never run blanket `migrate` to "fix" a warning about unapplied `auth`/`contenttypes` migrations: that is expected and must stay.
