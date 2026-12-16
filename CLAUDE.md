# CLAUDE.md — PPC MPA System

## Project identity
Puerto Princesa Marine Protected Area (MPA) Dynamic Management and Spatial Information System. It manages MPA records, spatial components and boundaries, ordinances (legal records), ecosystem inventories, MEAT management-effectiveness assessments and field incidents. It has a public map and information site, an Admin/Staff operational dashboard, and a read-only Researcher Data Access API.

## Technology architecture
- **Frontend** (repo root): React 18 + TypeScript + Vite 6 + Tailwind 4 (`src/styles/`), Radix/shadcn-style primitives (`src/app/components/ui`), React Router 7, Leaflet + Turf + proj4. Code lives in `src/app/` (`pages`, `components`, `components/ds` design-system pieces, `contexts`, `api` clients, `lib` pure logic with `*.test.ts`, `layouts`, `routes.tsx`). Alias `@` = `src`.
- **Backend** (`backend/`): Django 5.2 + DRF + SimpleJWT, Python 3.13, PostGIS via GeoDjango. Apps in `backend/apps/`: `domain` (unmanaged models, `services/`, `selectors/`), `api` (operational + public endpoints), `identity` (users, JWT, MFA, permissions), `research` (researcher credentials and datasets), `core` (throttles, cache, limits).
- **Database**: PostgreSQL/PostGIS. SQL is the schema authority: `database/ppc_mpa_schema.sql` plus ordered `database/migrations/NNN_*.sql`, each with a `*_validation.sql`.
- **Docs**: `backend/README.md` (runtime, security, limits) and `backend/apps/{domain,identity,research}/README.md` are the authoritative per-subsystem docs. Root `*_REPORT.md` files are historical, not rules.

## Domain invariants
The backend is the authorization authority; React route hiding is only UX (`backend/apps/identity/README.md`).
- **Roles**: only `admin` and `staff` exist (`IsAdmin`, `IsStaff`, `IsAdminOrStaff` in `identity/permissions.py`). "Public" is unauthenticated and needs an explicit `AllowAny` endpoint. Staff submit changes; only Admins approve/reject, verify/promote boundaries, manage users, system settings and audit logs. Staff calling an Admin route must get 403.
- **Research API**: researchers are scoped API clients, never dashboard users (no `researcher` role). Tokens are `ppcr_<prefix>_<secret>`, sent only in `Authorization: Bearer`, read-only (GET/HEAD/OPTIONS), scoped, revocable and rate-limited. Expiry is optional and Admin-set per credential: `expires_at` may be NULL (never expires); if set it must be in the future, and it is checked on every request. An expired credential is denied and cannot be rotated (`research/services.py`). Scopes: `mpas:read`, `spatial:read`, `ordinances:read`, `ecosystems:read`, `effectiveness:read`, `incident-stats:read`. Dashboard JWTs and research tokens must never authenticate each other's endpoints. No raw-incident scope exists.
- **MPAs and components**: MPA archive fields and legacy `deleted_at` are separate. Child component boundaries must lie within their active parent; hierarchy and same-MPA constraints are SQL-owned.
- **Boundaries**: `mpa_component_boundary_versions` is the authoritative geometry source; `mpa_spatial_components.boundary` is legacy and `mpa_geometries` is retained history. One current version per component. Public output uses Current + Verified versions, with the legacy column only as a labeled fallback. Pending/rejected versions are never published. Staff may submit a draft as pending; only Admins publish, reject, historicalize or record final verification.
- **Ordinances**: legal status (`active/amended/replaced/repealed`) is separate from administrative lifecycle status. `ordinance_mpas` links ordinances to MPAs. Related ordinances must share at least one MPA. Rules scope to the Entire MPA (NULL component) or an exact component, with no parent/child inheritance.
- **Approvals**: requester and reviewer must differ (service + DB constraint), except the explicit Admin self-review path added in migration 010. Approval services enforce outcomes. Pending/approved/rejected are tracked per request.
- **MEAT**: assessment states `draft → submitted → reviewed/returned`. A separate Admin-only lifecycle (`active`/`inactive`, migration 020, reason required) never changes that status; inactive assessments are read-only history. Only reviewed **and active** assessments are public, researcher-visible or counted in analytics. Scoring logic is in `src/app/lib/meatAssessment.ts` with `npm run test:meat-scoring`.
- **Ecosystems**: `record_kind` is `baseline` (declared coverage), `monitoring` (dated observation) or NULL (unclassified legacy). No baseline inference or area aggregation. Only verified records are researcher-visible; `SIMULATED` rows are never exposed.
- **Field incidents**: workflow `draft → pending_review → approved/returned`. Public output contains only approved incidents with a generalized location, never exact coordinates or reporter identity (`PublicIncidentReadSerializer`). Researchers receive only anonymous aggregates.
- **Area**: `declared_area_ha` (legal, from ordinances) is stored and shown separately from GIS-calculated area (`ST_Area(geometry::geography)/10000`, hectares). Calculation never overwrites declared values. Saved geometry is measured only by PostGIS on read (`calculated_area_ha`, `calculated_extent`), shown only beside the exact geometry/versions it measured; unsaved or hypothetical geometry gets a labelled proj4 estimate (`lib/gisArea.ts`), never the other way round. Incomplete geometry yields `None`, never a partial total.

## UI and design conventions
- **Marine design system**: tokens in `src/styles/theme.css`; shared pieces in `src/app/components/ds` (PageHeader, DataTable, Field, StatusBadge, etc.). Reuse them; do not add ad-hoc one-off styling.
- **Themes**: Dark (default) and Light via `data-theme` on `<html>`; preference in `localStorage` key `mpa-theme`, applied pre-paint in `index.html`. Every UI change must work and keep AA contrast in both themes. Light overrides live in `light.css`.
- **Wallpaper** (`wallpaper.css`, `components/ShellWallpaper.tsx`): one fixed layer mounted once in `App.tsx`, holding both theme images so a theme switch is pure CSS. The wallpaper must never be an ancestor of a Leaflet map. Forced-colors and print show the flat canvas.
- **Glass** (`glass.css` is the only place blur/translucency is defined): variants `glass-soft|strong|overlay`, plus `[data-shell]` and `[data-glass-depth]`. Components use the classes, never `backdrop-blur-*`. Blur ≤ 10px, always an opaque fallback, solid under reduced transparency / forced colors / coarse pointers. A surface containing a map is opaque, with no `backdrop-filter` ancestor. Contract is tested by `lib/glass.test.ts`.
- **Welcome and motion**: public Landing welcome shows once per tab (`sessionStorage` key `mpa_public_welcome_seen`, `lib/publicWelcome.ts`); authenticated welcome is `WelcomeOverlay`. Route motion is in `motion.css` (≤ 260ms, opacity/small transforms only). Reduced motion is handled by one global rule in `theme.css`.
- **Theme transition**: `ThemeVeil` + `veil.css`, exactly 2,000ms (500 in / 1,000 transform / 500 out), linear easing, decorative and `aria-hidden`. Do not change timing without updating `lib/themeVeil.test.ts`.
- **Responsive and a11y**: layouts must work from phone width up with no horizontal overflow. Keep keyboard access, visible focus, labels, skip link and AA contrast. Browser tests run axe (`test-utils/axe.ts`).
- **Leaflet** (`leaflet.css`): panes use the project z-index scale (map 0–9, controls 10–19, floating 20–29, shell 30–39, menus 40–49, modals 50+). Do not raise Leaflet z-indexes or wrap maps in blur/transform/filter ancestors, or popups and dialogs break stacking.

## Development workflow
1. Inspect relevant files before changing anything.
2. Follow existing architecture and naming conventions.
3. Keep changes inside the approved scope.
4. Preserve established functionality and domain rules.
5. No speculative refactoring. A new dependency must be justified and explicitly approved by the user before it is added.
6. Prefer focused investigation over repeated repo-wide exploration.
7. Use targeted tests during implementation.
8. Run the appropriate final regression before requesting acceptance.
9. Report actual results, failures, retries and limitations.
10. Never claim a test passed without its completed result.

Windows notes: use PowerShell paths; warm the Vite dev server before once-per-session UI tests (welcome/veil) and avoid CPU-heavy work during browser regressions; for scripted file edits use UTF-8 and CRLF-aware, asserted replacements.

## Progress reporting and efficiency
- For substantial tasks, state the work briefly, work in focused batches with clear completion criteria, and report at meaningful checkpoints.
- Avoid redundant investigation and repeated full test runs.
- After repeated unsuccessful attempts, stop speculative debugging and report the blocker.
- Always give the final report in the active session; never promise background or asynchronous reports after execution ends.
- For substantial tasks the final report must list: files changed, verification actually completed (commands and results), failures and retries, remaining limitations, and the final status.
- End with exactly one status: `STATUS: READY FOR MANUAL REVIEW`, `STATUS: BLOCKED — USER ACTION REQUIRED`, or `STATUS: INCOMPLETE — ISSUES REMAIN`.

## Git and approval rules (mandatory)
- The user reviews and commits personally. Never commit, push, merge, rebase, reset or discard changes automatically.
- No branch switching without explicit approval. Do not stage unrelated files; preserve unrelated untracked assets (e.g. `src/assets/PWA_*.jpg`).
- Planning-only requests are read-only. Implement only when explicitly authorized, and never roll into the next phase on your own.

## Database and security precautions
- SQL (`database/`) is the schema authority; Django models are `managed = False`. Do not generate or run Django `migrate` against the domain database, and do not casually edit schema or migrations.
- Never expose or commit credentials, OTPs, signing keys (`RESEARCH_API_TOKEN_HMAC_KEY`, `EMERGENCY_RECOVERY_KEY_HASH`, `DJANGO_SECRET_KEY`), tokens or `.env*` contents.
- Preserve backend authorization, approval, throttling and MFA behavior. Avoid destructive database operations; run DB tests only against a known development database.
- Security-sensitive and schema-changing work requires explicit approval first.

## Build and test commands
Frontend (repo root; from `package.json`):
- `npm run dev` / `npm run dev:lan` — Vite dev server (LAN: see `backend/README.md`)
- `npm run build` — production build
- `npm run typecheck` — `tsc --noEmit`
- `npm run test:meat-scoring` — MEAT scoring unit tests
- `npm run ui:screenshots` — Playwright screenshots (`scripts/ui-screenshots.mjs`)
- Limitation: no aggregate frontend test runner or CI config exists (`package.json` has only `test:meat-scoring`). Other tests are `node:test` files (`src/app/lib|api/*.test.ts`, `src/app/pages/*.browser.test.ts`) run individually.
- Verified single-file unit run (Node 24): `node --test --experimental-strip-types src/app/lib/glass.test.ts` (6/6 passed when checked). Verified only for pure unit tests like this one.
- `*.browser.test.ts` files start their own Vite server and Playwright Chromium (`createServer` + `chromium` in each file). No browser-test command has been verified; check the file header and prerequisites, and report the exact command you ran.

Backend (from `backend/`, venv at `backend\.venv`, per `backend/README.md`):
- `python manage.py check`, `python manage.py runserver`
- `python manage.py check_database` — read-only DB check against a configured dev database
- `python manage.py test apps.core` (set `RUN_DATABASE_TESTS=true` for DB tests); other suites are `python manage.py test apps.<app>`. The test runner builds an isolated `test_` DB from the SQL files.

Optional later: split module-specific rules into `.claude/rules/` (frontend design system, backend domain, research API).
