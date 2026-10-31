# Authentication and role foundation

## Identity authority

`domain.User` and `domain.Role` remain unmanaged mappings to the SQL-owned
`users` and `roles` tables. The seeded stable role codes are `admin` and
`staff`; the API does not create an anonymous/Public user. Public access must be
explicitly granted per future public endpoint with `AllowAny`. Researcher API
credentials are a separate future, read-only, scoped, revocable, expiring, and
rate-limited credential model—not an operational dashboard role.

The backend, not React route hiding, is the authorization authority. A
Staff caller that manually requests a future Admin-only route must receive 403.
`IsAdmin` means only `admin`; `IsStaff` means only `staff`; `IsAdminOrStaff`
means either operational role.

| Capability | Public | Staff | Admin |
|---|---:|---:|---:|
| Health endpoint | Yes | Yes | Yes |
| Future approved/public read endpoints | Yes | Yes | Yes |
| Authenticated operational APIs | No | Yes | Yes |
| Submit operational changes | No | Yes | Yes |
| Approve/reject requests | No | No | Yes |
| Verify/promote boundaries | No | No | Yes |
| User/role management | No | No | Yes |
| System settings | No | No | Yes |
| Audit review | No | No | Yes |

This table documents intended role semantics; domain endpoints and business
authorization are not implemented in this phase. In particular, future
approval services must enforce that requester and reviewer differ, alongside
the database constraint.

## Passwords and login

Login uses email because `users.email` is the authoritative unique identifier.
Its SQL unique constraint is case-sensitive, so the API performs a
case-insensitive lookup and fails closed if case variants create multiple
matches. Login does not reveal whether the account exists, the password is
wrong, or the account is inactive/suspended.

New and changed passwords must use Django's configured `make_password` and
`check_password` hashers; plaintext and reversible storage are not supported.
The SQL field is nullable `text` named `password_hash` and does not declare its
encoding. The shared database was not available for a safe password-format
inventory. Existing hashes therefore must be confirmed as Django-compatible
before deployment. If existing hashes use another scheme, add and test a
deliberate legacy hasher/upgrade path or arrange a controlled password reset
before enabling login; do not silently overwrite or assume compatibility.
No existing database credentials are included in tests or source.

## Tokens and endpoints

- `POST /api/v1/auth/login/` accepts `{ "email": "...", "password": "..." }`.
- `GET /api/v1/auth/me/` requires a bearer access token and returns a safe
  identity projection.
- `POST /api/v1/auth/refresh/` consumes and rotates a refresh token.
- `POST /api/v1/auth/logout/` requires authentication and revokes that refresh
  token.
- `GET /api/v1/health/` remains explicitly public.

Clients send access tokens in the `Authorization: Bearer <access-token>`
header. Access tokens default to 10 minutes; refresh tokens default to one day.
Both values can be configured through `ACCESS_TOKEN_MINUTES` and
`REFRESH_TOKEN_DAYS`. `JWT_SIGNING_KEY` may provide a separate secret; otherwise
the environment-provided Django `SECRET_KEY` is used. Secrets must never be
committed.

The custom DRF authenticator uses SimpleJWT token validation but resolves the
domain user, current status, and current role from PostgreSQL on each protected
request. Old tokens therefore do not preserve permissions after account
suspension or role changes. Refresh rotation/revocation state is stored in the
Django-owned `identity_refresh_token_sessions` infrastructure table. Logout
revokes the refresh token, not already issued access tokens; an access token
can remain usable until its short expiry, unless the account is disabled.
Expired/revoked refresh-session rows are retained for auditability in this
foundation; production operations should add a bounded retention/cleanup policy
before sustained use.

Login and refresh have configurable scoped throttles (default 5/minute and
20/minute). The default Django cache is process-local; deployments with multiple
workers must configure a shared cache for effective cluster-wide throttling.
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
and every domain table. Django auth and contenttypes apps are installed because
SimpleJWT imports framework auth model types; their migrations are deliberately
not applied. There is no `auth_user`, Django Group/Permission, session, or admin
table, and Admin and Staff are not duplicated in Django Groups. Applying all
Django migrations without selecting apps would create unrelated framework
tables and is outside this phase; apply only the `identity` infrastructure
migration when preparing this backend.

This phase adds no user-management, password-reset, MFA, approval, CRUD, public
data, or Researcher endpoints. Object-level authorization, Staff ownership
rules, approval authorization and atomicity, and audit orchestration belong to
future services. Authentication logs are intentionally omitted rather than
recording credentials or tokens.

For development, create users only in an isolated database through explicit
test fixtures or a future guarded bootstrap command. There is no default
credential or automatic Admin account.
