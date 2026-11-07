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
  confirmation. Resetting another Admin additionally requires the acting
  Admin's current password and the configured `EMERGENCY_RECOVERY_KEY_HASH`
  secret, even when the target has active sessions. Both paths revoke target
  refresh sessions and require a password change before the target can use
  operational APIs. Access tokens are bound to their refresh session and stop
  working when that session is revoked. Normal reset does not suspend an Admin;
  the target must sign in again, complete MFA, and change the temporary
  password. Emergency Recovery remains the separate containment path for
  suspected compromise.
- `GET /api/v1/health/` remains explicitly public.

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
request. Access tokens also carry their refresh-session JTI; the authenticator
rejects tokens whose session is missing, expired, or revoked. Logout, refresh
rotation, password changes, Admin resets, role changes, and inactive/suspended
status transitions therefore make old access tokens unusable on the next
protected request. Already-authorized in-flight requests are not interrupted.
Refresh rotation/revocation state is stored in the Django-owned
`identity_refresh_token_sessions` infrastructure table. Password changes,
Admin password resets, role changes, and inactive/suspended status transitions
revoke all target refresh sessions. Access tokens without a matching refresh
session are rejected, including tokens issued before this binding was added.
Expired/revoked refresh-session rows are retained for auditability in this
foundation; production operations should add a bounded retention/cleanup policy
before sustained use.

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
