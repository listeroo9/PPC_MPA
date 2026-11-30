# Authentication and role foundation

## Identity authority

`domain.User` and `domain.Role` remain unmanaged mappings to the SQL-owned
`users` and `roles` tables. The seeded stable role codes are `admin` and
`staff`; the API does not create an anonymous/Public user. Public access must be
explicitly granted per future public endpoint with `AllowAny`. Researcher API
credentials are a separate read-only, scoped, revocable, expiring, and
rate-limited credential model—not an operational dashboard role. Its
foundation lives in `apps/research` (Phase R1). `DomainUserJWTAuthentication`
declines (returns `None` for) `Bearer ppcr_…` research tokens, so they can
never authenticate an operational endpoint, and research views accept only
`ResearchAPIAuthentication`, so dashboard JWTs never authenticate there.

The backend, not React route hiding, is the authorization authority. A
Staff caller that manually requests an Admin-only route must receive 403.
`IsAdmin` means only `admin`; `IsStaff` means only `staff`; `IsAdminOrStaff`
means either operational role.

| Capability | Public | Staff | Admin |
|---|---:|---:|---:|
| Health endpoint | Yes | Yes | Yes |
| Approved/public read endpoints | Yes | Yes | Yes |
| Authenticated operational APIs | No | Yes | Yes |
| Submit operational changes | No | Yes | Yes |
| Approve/reject requests | No | No | Yes |
| Verify/promote boundaries | No | No | Yes |
| User/role management | No | No | Yes |
| System settings | No | No | Yes |
| Audit review | No | No | Yes |

These role checks are enforced by the backend. Approval services additionally
enforce that requester and reviewer differ, alongside the database constraint.

## Passwords and login

Login uses email because `users.email` is the authoritative unique identifier.
New account emails are trimmed and stored lowercase. The Phase 12I SQL
migration adds a unique index on `LOWER(email)` after checking for existing
case-insensitive duplicates; existing account values are not rewritten.
Authentication accepts email in any capitalization. Login does not reveal
whether the account exists, the password is wrong, or the account is
inactive/suspended.

New and changed passwords must use Django's configured `make_password` and
`check_password` hashers; passwords must be at least eight characters.
Plaintext and reversible storage are not supported. The SQL field is nullable
`text` named `password_hash` and does not declare its encoding. No existing
database credentials are included in tests or source.

## Login MFA and resend

Password login returns an opaque challenge, not tokens. The six-digit OTP is
stored only as a password hash and delivered through Django's configured email
backend. Development defaults to the console backend; production must use a
real email provider and rejects the console backend.

- `POST /api/v1/auth/login/verify/` accepts `{ "challenge_id": "...", "otp": "..." }`.
- `POST /api/v1/auth/login/resend/` accepts `{ "challenge_id": "..." }` and
  returns only the challenge ID and safe expiry/cooldown timestamps.
- OTPs expire after 300 seconds by default and allow at most five attempts.
- Resend has a server-enforced 60-second cooldown and a `5/min` per-client
  throttle. Early requests return 429 with `Retry-After`.
- Resend replaces the OTP hash on the same challenge, extends its OTP expiry,
  and never resets the attempt count. Expired, locked, consumed, invalidated, or
  no-longer-eligible account challenges cannot be resent.
- A challenge has a 900-second absolute lifetime by default, so resends cannot
  keep one password-authenticated login alive indefinitely.
- Email delivery is attempted before replacement state is saved. If delivery
  fails, the transaction preserves the previous OTP and timestamps.

These settings are configurable with `MFA_OTP_TTL_SECONDS`,
`MFA_MAX_ATTEMPTS`, `MFA_RESEND_COOLDOWN_SECONDS`,
`MFA_CHALLENGE_MAX_LIFETIME_SECONDS`, and `MFA_RESEND_THROTTLE_RATE`.

## Email ownership verification

The SQL-owned `users` table remains unchanged. Django identity storage records
email ownership separately with `identity_user_email_verifications`; a value
is trusted only when its verified address matches the current normalized
account email. Existing accounts without a matching verification record are
unverified. Admin-entered email addresses are not treated as proof of
ownership, and new accounts start unverified.

On password login, production requires an active Admin/Staff account with a
valid, verified email before sending a login-MFA challenge. If the password is
correct but ownership is not verified, the login endpoint starts an
`email_verification` challenge instead. Development permits unverified
`*.invalid` and `*.test` fixture addresses to use console login-MFA directly;
other unverified addresses follow the verification flow. Production always
requires verification.

- `POST /api/v1/auth/login/` starts email verification for a valid-password
  account when needed and returns a masked destination and challenge metadata.
- `POST /api/v1/auth/email-verification/verify/` accepts
  `{ "challenge_id": "...", "otp": "..." }`.
- `POST /api/v1/auth/email-verification/resend/` accepts
  `{ "challenge_id": "..." }`.
- The email-verification purpose is distinct from `login_mfa`, is bound to the
  normalized destination address, and uses the existing hashed six-digit OTP
  and 900-second absolute challenge lifetime. Its default OTP TTL is 300
  seconds, attempt limit five, and resend cooldown 60 seconds. Resend preserves
  attempts and replaces only the verification OTP.
- Successful ownership verification records the current email and timestamp,
  consumes the challenge, and issues no access token or refresh session. The
  user must sign in again to complete a separate login-MFA challenge.
- Admins may change an account email; the change is normalized and
  case-insensitively checked for uniqueness, clears prior verification,
  invalidates active identity challenges, and revokes refresh sessions.
  Self-profile editing remains limited to display name.
- Account lookup and challenge initiation require a valid password. Unknown
  accounts and invalid credentials retain the same generic login response.
  Verification and resend use opaque challenge IDs, return generic invalid
  challenge errors, and never expose the account role or full address.
- Login initiation shares the `auth_login` throttle (5/minute per client IP).
  Verification uses `auth_email_verify` (10/minute per client IP), and resend
  uses `auth_email_resend` (5/minute per client IP).

The verification-specific settings are `EMAIL_VERIFICATION_OTP_TTL_SECONDS`,
`EMAIL_VERIFICATION_MAX_ATTEMPTS`, `EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS`,
`EMAIL_VERIFY_THROTTLE_RATE`, and `EMAIL_RESEND_THROTTLE_RATE`. Development
uses the console email backend; production continues to require a real email
provider. Production uses Django's SMTP backend, configured with protected
runtime variables (`EMAIL_BACKEND`, `EMAIL_HOST`, `EMAIL_PORT`,
`EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD`, `EMAIL_USE_TLS` or `EMAIL_USE_SSL`,
and `DEFAULT_FROM_EMAIL`). Exactly one encrypted SMTP mode is required, the
sender must be syntactically valid and provider-verified, and delivery has a
bounded `EMAIL_TIMEOUT`. Provider credentials and sender/domain DNS verification
are deployment responsibilities; no provider credentials are committed.

## Tokens and endpoints

- `POST /api/v1/auth/login/` accepts `{ "email": "...", "password": "..." }`.
- `GET /api/v1/auth/me/` requires a bearer access token and returns a safe
  identity projection.
- `PATCH /api/v1/auth/me/` updates only the caller's display name.
- `POST /api/v1/auth/change-password/` verifies the current password, changes
  the password, clears any temporary-password requirement, and revokes all of
  the caller's refresh sessions.
- `POST /api/v1/auth/refresh/` consumes and rotates a refresh token.
- `POST /api/v1/auth/logout/` requires authentication and revokes that refresh
  token.
- `GET|POST /api/v1/auth/users/` lists or creates accounts for Admins.
- `GET|PATCH /api/v1/auth/users/{id}/` reads or updates display name, email,
  role, or status for Admins. Email changes clear verification.
- `POST /api/v1/auth/users/{id}/reset-password/` resets another account's
  password for Admins. Staff resets require only the temporary password and
  confirmation. Resetting another Admin additionally requires Protected
  Authority (the holder's `authority_password` + `authority_code`; see the
  Protected Authority section below), even when the target has active
  sessions. The recovery key is no longer used here. Both paths revoke target
  refresh sessions and require a password change before the target can use
  operational APIs. Access tokens are bound to their login (refresh-token family) and
  stop working when that login has no live refresh session left. Normal reset does not suspend an Admin;
  the target must sign in again, complete MFA, and change the temporary
  password. Emergency Recovery remains the separate containment path for
  suspected compromise.
- `GET /api/v1/health/` remains explicitly public.

### Restricted sessions (mandatory password change)

Deployed 2026-11-30 (`80aca17`, `f7984f6`). The Staff reset-to-new-password
workflow is developer-confirmed in production; the remaining rules below are
verified by the automated tests and local integrated runs.

While `users.must_change_password` is set, an otherwise valid session is
restricted to exactly three operations, matched by method and route
(`DomainUserJWTAuthentication.password_change_operations`):

| Operation | Purpose |
|---|---|
| `GET /auth/me/` | Read the caller's own account (the same fields login returns), so the client can open the password-change screen after login, reload or in a new tab |
| `POST /auth/change-password/` | Complete the change |
| `POST /auth/logout/` | End this login |

Everything else answers 401, including `PATCH /auth/me/`. `POST /auth/refresh/`
is not an authenticated endpoint and is unchanged (rotation keeps the
restriction). The role permission classes refuse these accounts independently.
`test_restricted_sessions.py` walks every registered route and method, so a new
endpoint is refused by default and covered without editing the test.

Administrative password reset is a **containment control** for compromised
accounts, not only help with a forgotten password. It replaces the password,
revokes every session of the account, cancels a pending login code and forces a
change. The owner returns with the temporary password and an emailed code, sets
a new password (which again ends every session) and signs in with it. Deliver
the temporary password through a trusted channel and confirm that the owner
controls the registered mailbox.

Login completion is consistent with these changes: `verify_login_mfa_challenge`
consumes the code and issues the session in one transaction while the user row
is locked, and every account-security operation locks the same row before
revoking sessions. Keep that order (user, then challenge, then session) in new
code. Tests: `test_login_consistency.py`.

Clients send access tokens in the `Authorization: Bearer <access-token>`
header. Access tokens default to 10 minutes; refresh tokens default to seven days.
Both values can be configured through `ACCESS_TOKEN_MINUTES` and
`REFRESH_TOKEN_DAYS`. `JWT_SIGNING_KEY` may provide a separate secret; otherwise
the environment-provided Django `SECRET_KEY` is used. Secrets must never be
committed.

Refresh sessions have an absolute seven-day lifetime per issued token. Refresh
rotation revokes the previous token and issues a replacement with a new
seven-day lifetime, so the session window slides while the user continues to
refresh. Changing the configured lifetime does not change expiry already
persisted for issued refresh tokens or their session rows.

The custom DRF authenticator uses SimpleJWT token validation but resolves the
domain user, current status, and current role from PostgreSQL on each protected
request. Access tokens also carry their refresh-session JTI, which identifies the
login (refresh-token family); the authenticator rejects tokens whose login has
no unrevoked, unexpired refresh session. Logout, password changes, Admin
resets, role changes, email changes, and inactive/suspended status transitions
therefore make old access tokens unusable on the next protected request.
Refresh rotation does not: it keeps exactly one live session per login, so the
other tabs of that login continue to work until their access tokens expire. Already-authorized in-flight requests are not interrupted.
Refresh rotation/revocation state is stored in the Django-owned
`identity_refresh_token_sessions` infrastructure table. Password changes,
Admin password resets, role changes, and inactive/suspended status transitions
revoke all target refresh sessions. Access tokens without a matching refresh
session are rejected, including tokens issued before this binding was added.
Expired/revoked refresh-session rows are retained for auditability in this
foundation; production operations should add a bounded retention/cleanup policy
before sustained use.

Refresh-token replay protection (no schema change). All refresh tokens of one login form a family: the first token's `jti` is the
family id and each rotation is `<family>.<random>`; legacy plain `jti`s are their own family. A rotated token is always refused and
never yields credentials. If a rotated token (one with a newer token in its family) is presented more than
`REFRESH_REPLAY_GRACE_SECONDS` (default 10) after rotation, the whole family is revoked (the login's current refresh token and, through
the session binding, its access tokens) and `event=refresh_replay_detected` is logged. Inside the window it is only refused, because a
duplicated browser tab or a retry after a lost response looks identical. Other logins of the same user are never touched. Tokens
revoked by logout, password change or deactivation have no successor and are not treated as replay; expired tokens fail at decode and
are never theft. Limitations: a stolen token replayed inside the window is refused but not escalated; a stale
copy of a rotated token presented after the window signs that login out in all its tabs (the user logs in again; browser tabs share the
newest token in `localStorage` and coordinate renewal, see `src/app/api/tokenStore.ts` and `client.ts`, so they do not normally present one); replay of a token issued
before this change is detected only after its first rotation.

Login and refresh have configurable scoped throttles (default 5/minute and
20/minute). The default Django cache is process-local; deployments with multiple
workers must configure a shared cache for effective cluster-wide throttling.
Admin-target password resets have a dedicated `3/min` DRF throttle by default.
It uses Django's configured cache; the default local-memory cache is not shared
across workers, so production deployments must configure a shared cache or an
equivalent shared ingress limit.

Passwords, bearer headers, and token values must never be logged.

Bearer headers are not ambient browser cookies, so the API does not use cookie
authentication or require CSRF tokens for these endpoints. Keep CSRF middleware
enabled. Production must use HTTPS. Do not store long-lived tokens in browser
`localStorage` without a deliberate XSS threat assessment. Frontend integration
must later decide the storage/refresh design (for example memory with a secure
HttpOnly refresh-cookie strategy) and update CORS/CSRF policy accordingly.

## Ownership and scope

The only Django-owned application data table introduced here is
`identity_refresh_token_sessions`, required for refresh rotation and logout
revocation. Django's `django_migrations` metadata table is also created when
that migration is applied. The SQL schema continues to own `users`, `roles`,
and every domain table. The Phase 12I SQL migration adds the
`users.must_change_password` field and case-insensitive email index without
rewriting account rows. Django auth and contenttypes apps are installed because
SimpleJWT imports framework auth model types; their migrations are deliberately
not applied. There is no `auth_user`, Django Group/Permission, session, or admin
table, and Admin and Staff are not duplicated in Django Groups. Applying all
Django migrations without selecting apps would create unrelated framework
tables and is outside this phase; apply only the `identity` infrastructure
migration when preparing this backend.

Account/profile operations write backend audit events without passwords,
hashes, or token values. Account deletion, email changes, profile images,
per-user theme preferences, SMS/push/TOTP, and forgot-password email recovery
are intentionally out of scope. Accounts are deactivated or suspended rather
than hard-deleted. A temporary Admin-reset notification is stored through the
existing in-app notification service.

Admins create accounts through the protected account API. There is no default
credential or automatic Admin account. Database-backed integration tests use
transaction rollback so test accounts, audit rows, notifications, and refresh
sessions are not retained.

## Protected Authority for Admin-to-Admin operations (Phase 3E-3A, NOT yet released)

These user-management operations require an active **Protected Authority holder** (not just `IsAdmin`):
suspending, deactivating or reactivating an Admin; any role change involving Admin (demotion, Staff-to-Admin
promotion); creating an Admin; changing **another** Admin's email; and resetting another Admin's password. The
holder sends `authority_password` (their current password) and `authority_code` (a fresh authenticator code)
in the same `PATCH /auth/users/{id}/`, `POST /auth/users/` or `POST /auth/users/{id}/reset-password/` body.
Refusals return `403` with `code` `protected_authority_required` or `protected_authority_verification_failed`.
Staff management, display-name edits and an Admin's own email are unchanged.

**Permanent deletion of an Admin (Phase 3E-3D).** `DELETE /auth/users/{id}/` for an Admin target additionally
needs an active holder: the existing `current_password` (verified as the holder's password) plus a fresh
`authority_code`, bound to that exact target. Staff deletion is unchanged (current password only). An active or
pending holder is never deletable (400), and the self-deletion rule and last-usable-Admin guard still apply after
authorization. "Deletion" is a soft removal (migration 018, `users.deleted_at`; see the backend README): the row and all
historical references stay, the account is inactive, passwordless and unusable, and a revoked former holder can be removed
with its authority history kept. Only an active holder is told why a removal is impossible, and only then is a code spent,
so a removal that cannot succeed never burns one.

**Emergency Recover Admin (Phase 3E-3C).** `POST /auth/users/{id}/emergency-recover/` additionally requires an
active holder: `current_password` (verified as the holder's password) plus a fresh `authority_code`, bound to
that exact target. The Recovery Key and `confirm_target` requirements are unchanged, so with
`EMERGENCY_RECOVERY_KEY_HASH` unset the endpoint stays unavailable (and no code is spent). An active or pending
holder is never a valid target, whoever asks (400, audited as `target_is_authority_holder`); database
protections can no longer surface as a server error.

**Admin password reset no longer uses the recovery key (Phase 3E-3B).** The routine Admin-to-Admin reset
authorizes with the holder's password + TOTP + active assignment. The former `current_password` and
`recovery_key` fields are rejected on that route (400). `EMERGENCY_RECOVERY_KEY_HASH` now matters only for
Emergency Recover Admin. Email change and reset keep their existing effects: refresh sessions and pending
login challenges are invalidated, email verification is reset (email change), the target is forced to change
the temporary password (reset), and no password, code or token is audited. An active or pending holder's
account cannot be taken over through email change or reset by anyone; the assignment must be revoked first.

- The gate fails closed: no holder, a pending or revoked assignment, an unset or malformed
  `AUTHORITY_TOTP_ENCRYPTION_KEY`, a locked holder, a wrong password and a wrong or replayed code are all denied.
  There is no fallback to plain `IsAdmin`.
- Each authorization is bound to the actor, operation, target and exact change, expires after 120 seconds, and
  is re-checked inside the account transaction (`authority_authorization.py`).
- A holder cannot be suspended, deactivated or demoted until the assignment is revoked.

**Deployment prerequisites.** Migration `017_protected_authority.sql` must be applied, a holder must be
enrolled (`authority_enrollment`, no endpoint or bootstrap command exists yet), and
`AUTHORITY_TOTP_ENCRYPTION_KEY` must be set. Until then Admin-to-Admin status, role and Admin-creation
operations are denied (on a database without migration 017 they fail with a server error instead). The
current React User Management screen does not send the credentials, so those actions will be refused until
the authority UI exists. Do not deploy this change to a database that has not been migrated.

### Creating the first Admin of a new system

`python manage.py create_first_admin` (interactive terminal only; no arguments) creates the very first Admin in an empty
database, because every other Admin is created by a signed-in Admin with a Protected Authority holder. It refuses if any Admin
row exists, runs in one transaction under an advisory lock (concurrent attempts cannot both succeed), validates the password
with the existing new-password policy, stores only the standard hash, leaves the email **unverified** (first sign-in emails the
normal ownership code), assigns **no** authority and writes one audit entry without sensitive values. It has no API and is not
account management. Procedure: `database/FRESH_DATABASE_INITIALIZATION.md`. Code: `first_admin.py`; tests: `test_first_admin.py`.

### Bootstrapping the first Protected Authority holder (Phase 3E-4A)

`python manage.py bootstrap_protected_authority` (server terminal only; `--dry-run` checks without writing)
creates the FIRST **pending** assignment for an existing, active, usable Admin. It never activates authority and
never creates a TOTP credential: the nominee must still complete enrollment (`authority_enrollment`) with their
own password and authenticator.

- The account is typed at a prompt (not an argument, so it never lands in shell history); the operator sees a
  masked summary and must type `BOOTSTRAP`. It refuses non-interactive use, and there is no override flag.
- It refuses when any active holder exists (use the transfer workflow instead) or while another pending
  assignment is still valid (7 days). An expired pending **bootstrap** may be replaced: the old row is revoked and
  kept, never deleted. Concurrent attempts are serialized (Admin row locks, then the authority advisory lock; the
  database unique indexes are the final backstop); exactly one wins.
- It fails closed if migration 017 is missing. Each outcome is audited (no actor, severity high, no credentials).
- Nothing assigns authority automatically at startup, during migration, or through any API. The Recovery Key is not
  involved.
- **Deadline:** a bootstrap assignment must be enrolled within 7 days. Enrollment (begin, confirm and the final
  activation, on server time) refuses an expired one; expiry only refuses, it never revokes or deletes. A later
  bootstrap may replace it. The frontend enrollment screens are still missing.

### Enrollment API (Phase 3E-4B)

Admin JWT required; the account is always the signed-in user (no request field names a user). Under
`/api/v1/auth/authority/enrollment/`:

- `GET /` : `{pending, deadline}` for the caller's own enrollable assignment.
- `POST /challenge/` `{current_password}` : emails an enrollment-specific code. It is stored as purpose
  `authority_enrollment:<session digest>` in the existing challenge table, so it is bound to the account, the
  signed-in session and the email address, is short lived, limited to a few attempts, consumed once, and can never
  be used for login (or the reverse). A new code invalidates earlier ones; a resend cooldown applies.
- `POST /begin/` `{current_password, challenge_id, email_code}` : consumes that code, then returns
  `{secret, otpauthUri}` ONCE (stored only encrypted; never in a URL, log or audit row).
- `POST /confirm/` `{current_password, authenticator_code}` : replay-protected TOTP check, then activation.

Every response is `no-store`. Failures are generic (400), lockout and cooldown return 429 with `Retry-After`, and a
missing `AUTHORITY_TOTP_ENCRYPTION_KEY` returns 503. Rate limits: `AUTHORITY_ENROLLMENT_CHALLENGE_RATE` (5/hour)
and `AUTHORITY_ENROLLMENT_RATE` (20/hour), per signed-in user. A pending holder has no authority until `confirm`
succeeds.

### Adding another holder: nomination (Phase 3E-4C-A)

Lifecycle: a holder **proposes** (`proposed`), another holder **cosigns** when two or more holders exist, the
nominee **accepts** (`accepted`, which creates their `pending_enrollment` assignment, `granted_how = 'transfer'`),
then the nominee completes the normal enrollment workflow (`active`; the request becomes `completed`). Cancelling,
declining or letting it expire gives nobody authority.

Routes under `/api/v1/auth/authority/nominations/` (Admin JWT; `no-store` responses):
`GET /` (own nominations, or all open ones for a holder), `POST /` `{nominee_user_id, note?, authority_password,
authority_code}`, `POST /{id}/cosign/` and `/{id}/cancel/` (holder credentials), `POST /{id}/accept/` and
`/{id}/decline/` `{current_password}` (the signed-in nominee only).

- Holder actions need password + fresh TOTP, bound to the operation, the nominee and the request, and are
  re-checked in the service. Only holders learn why a nomination cannot proceed, and only then is a code spent.
- With exactly one active holder the first may nominate the second alone. With two or more, acceptance is refused
  until ANOTHER active holder (not the proposer, never the nominee) has cosigned; the count is taken at acceptance.
- No self-nomination; the nominee must be an active, usable Admin without a live assignment; one open proposal
  per nominee (database unique index, concurrent attempts serialize).
- Deadlines: a proposal is valid 7 days; an accepted nominee must enroll within 3 days, enforced at every
  enrollment step including final activation. Stale proposals are marked expired when observed; a stale pending
  assignment is revoked (kept in history) when the nominee is nominated again. Activation of a transfer-origin
  assignment also requires its accepted request to still be open.
- Not implemented: revoking an active holder, voluntary step-down, institutional recovery, and any frontend.

### Voluntary step-down (Phase 3E-4C-B)

`POST /api/v1/auth/authority/step-down/` `{authority_password, authority_code, confirm: true}` lets an ACTIVE holder
relinquish their OWN authority (no field names a user; nothing can revoke another holder). It is refused unless
another active holder whose account is an active, usable Admin (not forced to change its password) would remain;
pending, revoked and unusable holders do not count. The count is retaken inside the transaction under the authority
advisory lock, so simultaneous step-downs cannot leave nobody. The assignment is revoked (kept in history, never
reactivated); the Admin account itself is untouched and keeps its normal Admin permissions, but loses every protected
operation immediately, and earlier authorizations stop working. Authority can only return through a new nomination and
enrollment (a new row). Open nominations the holder proposed can no longer be accepted; an already accepted nominee may
still finish enrolling. Refusals use `403` (verification) or `400` with a code such as `no_successor`.

### Involuntary revocation (Phase 3E-4D-A)

Ordinary institutional revocation of an ACTIVE holder by two independent holders. Routes under
`/api/v1/auth/authority/revocations/` (Admin JWT; every action needs the holder's password + fresh authenticator code,
bound to the operation, the target and the request): `GET /` (open proposals; visible to every active holder, the target
included), `POST /` `{target_user_id, note?, authority_password, authority_code}`, `POST /{id}/approve/`,
`POST /{id}/cancel/`.

- Proposer and approver are two DIFFERENT usable active holders, neither being the target; the target cannot propose,
  approve or cancel; only the proposer can cancel. Never one holder alone.
- At least two usable non-target holders must exist to propose and again at approval (usable = active assignment on an
  active Admin account not forced to change its password), so ordinary revocation can never remove the last usable
  holder. With fewer, it is refused (`insufficient_holders`).
- The approval records the cosign and revokes the target's assignment in the SAME transaction, after rechecking
  everything under the project's lock order. Proposals last 3 days; expiry is processed when observed. One open
  proposal per target; concurrent approvals revoke once.
- The assignment is revoked (kept in history, never reactivated); the target's Admin account is untouched and keeps
  ordinary Admin permissions, but loses every protected operation at once. The target is notified. No credentials are
  audited.
- There is no other way to revoke another holder. Break-glass and offline-custodian recovery are NOT implemented.
