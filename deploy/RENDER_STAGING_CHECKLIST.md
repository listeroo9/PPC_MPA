# PPC MPA — Render staging verification checklist (P4A, prepared, not run)

Use with [`RENDER_STAGING_RUNBOOK.md`](RENDER_STAGING_RUNBOOK.md). Record the date, build id and result of each item in the owner's
own notes (not in this repository). Replace `<STATIC_ORIGIN>` and `<API_HOST>` with the staging values. **Never paste secrets, codes,
claim links or tokens into notes, tickets or chat.**

Legend: ☐ not run · each section ends with what a failure means.

## 0. Before creating anything (no cost yet)
- ☐ The owner has read the runbook's cost and approval gates (§7) and approved **G1** (paid API Web Service and Postgres) in writing.
- ☐ The five addresses are understood: `<STATIC_ORIGIN>` and `<API_HOST>` are the **public HTTPS** addresses used by browsers;
  `VITE_API_BASE_URL` = `https://<API_HOST>/api/v1`; `FRONTEND_BASE_URL` = `<STATIC_ORIGIN>`; the database and Key Value **internal**
  URLs go only into the API; the database **external** URL is used only by the operator's `psql`.
- ☐ Secrets will be generated offline and stored in the owner's vault; none is written in this repository, chat or notes.
- ☐ The repository state to deploy is committed and pushed by the owner (the assistant never commits or pushes).

## A. Safe before any real record exists
These need no real account data, no real mailbox and no official contact details. Run them first, in order.

### A1. Docker build and GeoDjango (API build log)
- ☐ The build reaches the step that prints `GDAL <version> | GEOS <version>` (the in-image library check) and finishes.
- ☐ The build log shows `COPY requirements.txt` found the file (build context is `backend/`).
- ☐ The service starts and Render marks it **Live** (it binds `$PORT`; start-up validation passed).
- ☐ The log shows Gunicorn workers booting with the expected worker count and **no** secret values, tracebacks or `DEBUG` notices.
  *Failure:* GDAL/GEOS error → keep the Dockerfile, set `GDAL_LIBRARY_PATH`/`GEOS_LIBRARY_PATH` or report; "missing production
  configuration" → the named variable is absent/invalid (§4 of the runbook).

### A1b. Render Shell compatibility (needs the paid API service to be Live)
Open the API service's **Shell** (Dashboard) or `render ssh <service>` (Render CLI). These commands only read; they change nothing.
- ☐ `id` shows `uid=10001(app)` (non-root) and `echo $HOME` prints `/home/app`.
- ☐ `ls -ld ~ ~/.ssh` shows both owned by `app`, and `~/.ssh` is `drwx------` (0700).
- ☐ `tty` prints a terminal device (for example `/dev/pts/0`), **not** "not a tty"; `python -c "import sys; print(sys.stdin.isatty())"` prints `True`.
- ☐ `python manage.py check` runs without a "missing production configuration" error (proves the service's environment variables are present in
  the Shell session). A warning about unapplied `auth`/`contenttypes` migrations is expected and must **not** be "fixed".
- ☐ Typing characters at a `getpass` prompt shows no echo (test with `python -c "import getpass; getpass.getpass('test: ')"` and type
  nothing sensitive).
  *Failure:* no terminal or no environment in the Dashboard Shell → try `render ssh`; if still failing, re-check Render's current
  Docker Shell requirements (home, `~/.ssh` 0700, login shell, no SSH server) before touching the image. Do not alter the provisioning
  commands to work around a shell problem.

### A2. Health check and HTTPS
- ☐ `curl -si https://<API_HOST>/api/v1/health/` → `200` and `{"status":"ok","service":"ppc-mpa-api"}`.
- ☐ `curl -si http://<API_HOST>/api/v1/health/` is allowed (health path is exempt) but any other path over `http://` redirects to
  `https://`: `curl -sI http://<API_HOST>/api/v1/public/mpas/` → `301` to https.
- ☐ A request with a forged host is rejected: `curl -si -H "Host: evil.example" https://<API_HOST>/api/v1/health/` → `400`.
- ☐ Response headers include `Strict-Transport-Security` (3600 s at first), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`.

### A3. Static site routing and caching (replace the origin; run each with `curl -sI`)
- ☐ `/` and a deep link such as `/dashboard/ordinances`, `/view-map`, `/research/claim` return `200` HTML (rewrite works); refreshing
  a deep link in the browser keeps the page.
- ☐ `/sw.js` returns `200`, a JavaScript content type and `Cache-Control: no-cache` (not the HTML shell).
- ☐ `/version.json` returns JSON with `Cache-Control: no-store`; its `buildId` equals the `<meta name="mpa-build">` in `/`.
- ☐ `/manifest.webmanifest`, `/offline.html` return their own content with `no-cache`.
- ☐ `/index.html` and `/` return `no-cache`.
- ☐ A hashed file such as `/assets/<name>-<hash>.js` returns `public, max-age=31536000, immutable`; `/icons/icon-192.png` returns the one-day rule.
- ☐ A path that should not exist, `/assets/does-not-exist.js`, is understood (it falls back to the HTML shell by design; note it).
  *Failure:* wrong header → check rule order/paths (a broader `/*` rule can interfere; report which header won).

### A4. CORS and frontend/backend integration
- ☐ Preflight from the staging origin is allowed:
  `curl -si -X OPTIONS https://<API_HOST>/api/v1/system-settings/public/ -H "Origin: <STATIC_ORIGIN>" -H "Access-Control-Request-Method: GET"`
  → `Access-Control-Allow-Origin: <STATIC_ORIGIN>`; the same request with `Origin: https://other.example` returns **no** allow-origin header.
- ☐ Browser dev tools on `<STATIC_ORIGIN>/view-map`: API requests go to `https://<API_HOST>/api/v1/…`, no CORS or mixed-content errors,
  no request to a loopback address.
- ☐ The empty-database public map loads (no MPAs yet) without errors; the login page loads.

### A5. PWA (Chrome desktop and one phone)
- ☐ The app is installable (install prompt/menu entry) and opens standalone with the correct name and icon.
- ☐ Application → Service Workers shows `sw.js` activated, scope `/`; only same-origin static files are in the cache (no API responses).
- ☐ Offline: with the network disabled, reloading a page shows `/offline.html`; going back online restores the app.
- ☐ Update flow: after a second deploy with a visible change, an open tab shows the update prompt (detected through the worker and
  `/version.json`), and accepting it loads the new build id.

### A6. Proxy client-IP and throttling (needs no accounts)
- ☐ From two different networks (for example a home line and a phone hotspot), request an anonymous throttled endpoint repeatedly
  and watch the API log: record whether the logged/throttled client address differs per network or is always the same proxy address.
- ☐ Decide (do not change anything yet): if every client shares one address, anonymous and login limits are effectively global —
  report this to the owner before launch; a code/config change needs separate approval.

### A7. Empty-database readiness (after §5 steps 6a–6d, before the first Admin)
- ☐ Validation scripts `008`–`018` and the schema validation passed; `python manage.py check_database` (Shell) is clean.
- ☐ `GET /api/v1/public/mpas/` and the other public list endpoints return empty results, not errors; `GET /api/v1/system-settings/public/` returns the (placeholder)
  contact values — **note them**, they are fixed in B3.
- ☐ Logs show no secrets.

### A8. Interactive-command terminal check (after the database is initialized, before the first Admin) — writes nothing
- ☐ In the API Shell run `python manage.py create_first_admin`. Expected: it reaches the first prompt, `Display name for the first Admin:`
  (proving a terminal is present). **Press Ctrl+C immediately** and confirm it exits without creating anything. If it instead says it
  must be run from an interactive terminal, the Shell has no terminal: use `render ssh`, or run it from an operator machine.
- ☐ `python manage.py bootstrap_protected_authority --dry-run` correctly refuses with "must be run from an interactive terminal" when
  piped (`echo | python manage.py bootstrap_protected_authority --dry-run`) and, in the real terminal, asks for the Admin email (press
  Ctrl+C; nothing is written). (It cannot nominate anyone until the first Admin exists.)
- ☐ Confirm no Admin exists yet (`create_first_admin` did not refuse) and no Protected Authority holder exists.

## B. Requires explicit owner approval
All of B needs the owner's approval for the specific item (runbook §7 gates G3 to G9) and a working paid API service.
Each item below uses a real mailbox, creates real accounts or records, or exposes official data. Obtain the owner's approval for the
specific item first, and use disposable data where the item says so.

### B1. OTP email delivery (real SMTP; uses a controlled mailbox owned by the project)
- ☐ Gmail app password and sender entered in the API environment by the owner; service redeployed.
- ☐ First-Admin creation (runbook §5 step e) and first sign-in: the **verification email** arrives, subject `PPC MPA: Verify your email
  address`, shows the code, the stated validity (matches `EMAIL_VERIFICATION_OTP_TTL_SECONDS`, e.g. "5 minutes") and an expiry time in
  Philippine time; the HTML and plain-text versions agree; nothing is in spam (if it is, record the SPF/DKIM situation).
- ☐ Entering the code completes verification; a wrong code is refused; resend honours the cooldown; the code cannot be reused.
- ☐ A later sign-in sends the **login code** email (`PPC MPA: Your sign-in verification code`) and works.
  *Failure:* nothing arrives → check the Render plan allows SMTP ports, the app-password/2-Step Verification, sender = login address.

### B2. Initial Admin and Protected Authority
- ☐ `bootstrap_protected_authority --dry-run` passes, then the real run creates a **pending** assignment (7-day window).
- ☐ In the app the owner completes enrollment: current password → emailed **enrollment code** (`PPC MPA: Protected Authority enrollment code`)
  → authenticator secret shown once → TOTP confirmed. Authority is active only afterwards.
- ☐ `AUTHORITY_TOTP_ENCRYPTION_KEY` is stored in the owner's vault, separate from the database backup.
- ☐ A Staff account created afterwards cannot reach Admin-only routes (HTTP 403).

### B3. Official public reporting contact values
- ☐ The owner supplies the **confirmed official** office name, phone and email (never guessed or copied from the placeholders).
- ☐ An Admin enters them in System Settings; the public "Reporting Info" panel shows them with working `tel:` and `mailto:` links;
  the placeholder values (`mpa@puertoprincesampa.gov`, `+63 (48) 434-1234`) appear nowhere.

### B4. Public and authenticated maps (needs data)
- ☐ Using **disposable** records only: create a test MPA with a component and a boundary; staff submits, Admin approves; the public map
  shows only the Current + Verified boundary (a pending or rejected one never appears).
- ☐ Public and authenticated maps render tiles and boundaries, popups and dialogs stack correctly, no console errors, mobile layout OK.
- ☐ Remove the disposable records (or recreate the database) before real data is entered.

### B5. Ordinance functionality (disposable data)
- ☐ Register an ordinance (Admin) and propose one (Staff); the Issuing Body requirement and error messages behave as in development.
- ☐ Link it to the test MPA; rules scoped to the entire MPA and to a component show correctly; amend/replace/repeal proposals need Admin approval.

### B6. Researcher API claim links (real email, disposable requester)
- ☐ Submit a research access request from the public portal with a mailbox the project controls; every active Admin receives the
  `PPC MPA: New research data access request` email with a link to the staging Admin page on `<STATIC_ORIGIN>`.
- ☐ Approve it: the requester email's link is exactly `<STATIC_ORIGIN>/research/claim#ppcc_…` (secret in the **fragment**, no query
  string, no localhost or other host), the expiry shows in Philippine time, and the text and HTML agree.
- ☐ Opening the link on a fresh browser profile shows the claim page; redeeming gives a token **once**; a second use fails generically;
  the token works only on read-only research endpoints and not on dashboard routes, and a dashboard login token does not work on them.
- ☐ A rejection email is generic (no internal note, no link).
- ☐ No claim secret or token appears in the Render logs.

### B7. Launch gate — do **not** make the site public until every box here is checked
- ☐ Real SMTP delivery verified (B1) including a mailbox that is **not** the owner's own, if the owner wants that assurance.
- ☐ Initial Admin, email verification, login codes and Protected Authority enrollment verified (B1, B2).
- ☐ Proxy client-IP and throttling behaviour understood and, if needed, a reviewed fix approved and tested (A6).
- ☐ Official public contact details confirmed and entered (B3).
- ☐ No demo, development or placeholder credential or data exists in the database; no development account was copied.
- ☐ No secret appears in the repository, the image build log, the service logs or any note.

### B8. Production-readiness decisions that need sign-off before launch
- ☐ Final custom domains (then update `CORS_ALLOWED_ORIGINS`, `FRONTEND_BASE_URL`, `DJANGO_ALLOWED_HOSTS`, the static site's
  `VITE_API_BASE_URL` and rebuild); raise `DJANGO_SECURE_HSTS_SECONDS` only after HTTPS is stable on the final domain.
- ☐ Backups: restore rehearsal of the paid database; throttle/IP decision from A6; plan sizes confirmed against real load.
