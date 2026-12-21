# PPC MPA Complete System Knowledge Base

**Puerto Princesa Marine Protected Area (MPA) Dynamic Management and Spatial Information System**

| Item | Value |
|---|---|
| Document purpose | The technical reference for research-group members and their AI assistants during manuscript preparation |
| Prepared / revised | Prepared 2026-11-28. Revised 2026-12-01 (Icon Management production release), 2026-12-04 (releases `54bc756` to `297d88f`; flowchart revisions finalized, Section 21). **Revised 2026-12-13:** system polishing POL-01 to POL-06 (`49b08cc` to `71957b5`, Section 22.5), the Chapter 4 ERD documentation (Section 5.9) and participant terminology. **Revised 2026-12-15:** MEAT assessment lifecycle (Active/Inactive, migration 020; Sections 5, 11.7, 22.6), committed `ce136c2`. **Revised 2026-12-16:** migration 020 applied and the MEAT assessment lifecycle deployed to production on 2026-12-15 (developer-confirmed; Sections 20, 22.6). **Revised 2026-12-19:** spatial area releases `310e4c9`, `d0f94e8`, `6128132` and `144b739` accepted by the developer on desktop (Section 20) |
| Referenced source code | Repository branch `backup/before-rollback`, **HEAD `71957b5155599943428d1a3bf6cede91926cf389`** (confirmed 2026-12-13; equal to the local tracking ref `origin/backup/before-rollback`, so pushed to GitHub). Working tree: application code clean; `docs/erd/` and `screenshot/` are untracked. Modules unchanged since the 2026-11-28 reconstruction were not re-derived line by line; every module changed after it was reviewed again |
| Last deployment documented in repository or evidence records | Frontend and API (`ppc-mpa-frontend`, `ppc-mpa-api`) at `71957b5`, database migrations 001–019 (developer-confirmed, 2026-12-15; previously `56f2b31`, 2026-12-01). `https://ppc-mpa-frontend.onrender.com` and `https://ppc-mpa-api.onrender.com/api/v1` |
| Last developer-reported production acceptance | Releases up to `1aae6b3` (Analytics & Reports): `0f64386` (which contains `54bc756`), `1b30cdb`, `cc71d75`, `6010d63` and `1aae6b3`. Reported by the developer in conversations outside the Claude records; not independently verified; deployment dates and per-service commits not recorded (Section 20) |
| Production deployment | The MEAT assessment lifecycle (`ce136c2`, Section 22.6) was deployed to production on 2026-12-15 after migration 020 was applied (developer-confirmed 2026-12-16; the exact commit each service runs is to be verified in Render and is not recorded here). `aa41997` to `71957b5` (including POL-01 to POL-06) are deployed (developer-confirmed 2026-12-15). The spatial area releases `310e4c9`, `d0f94e8`, `6128132` and `144b739` are deployed and were accepted on desktop (developer-confirmed 2026-12-19; per-service commits and deployment dates to be verified in Render, not recorded here). A GitHub push does not deploy (Auto-Deploy is off for both services, developer-confirmed 2026-12-15; Section 20) |
| Method | Consolidated from the System Knowledge Reconstruction reports (Parts 1A, 1B, 2–7), the flowchart reports (FC-00 to FC-14), the authentication reports (Phases A–D and the final verification), the POL polishing records and commit messages, the ERD reference set (`docs/erd/`), repository documentation, and a re-check of the current source code. Where an older report and the current code disagree, the code is followed and the change is noted |

### How to read this document

Every statement is one of the following. When it matters, the type is labelled.

| Label | Meaning |
|---|---|
| **Implemented** | Read in the current source code |
| **Verified (local)** | Confirmed by tests or browser runs in a local or disposable environment, not on production |
| **Verified (production, anonymous)** | Confirmed by anonymous requests to the public production URLs |
| **Developer-confirmed** | Reported by the developers from manual use of production; not independently tested by the AI assistant |
| **Deployed; developer-confirmed** | The developer reported deploying the release and inspecting it in production (in conversations outside the Claude records). Not independently verified by the AI assistant; no timestamps or production test scenarios are recorded |
| **Developer-accepted (local review)** | The developer reviewed the change locally (screenshots, local runs) and accepted it before commit. This is **not** a production confirmation |
| **Committed; production acceptance not confirmed** | Pushed to GitHub and verified (local). No developer report of its deployment and acceptance is available. Do not describe it as deployed until the developer confirms it |
| **Historical** | True at an earlier date; kept for development-history context |
| **Unverified / unavailable** | Could not be confirmed from the code or records |

**Participant names.** The system has four participants: **Administrator**, **Staff**, **Public User** and **Researcher**. Administrator and Staff are the only authenticated management roles. A Public User has no account. A Researcher is an external API client, not a role. Protected Authority is an additional security assignment held by some Administrators, not a role. In technical text "Admin" is the short form of Administrator; quoted interface labels and code identifiers (for example "Send to Admin", `IsAdmin`) are kept verbatim. Earlier versions of this document and of FC-00 and FC-09 said "Public visitor" or "Visitor"; both the document and those diagrams were corrected on 2026-12-13 (Section 21).

Secrets, passwords, tokens, connection strings and personal account information are deliberately left out.

---

## Current system summary (2026-12-13)

**What it is.** A web application and installable PWA that keeps one official record of Puerto Princesa City's marine protected areas: legal basis (ordinances), verified boundaries, ecosystems, management-effectiveness (MEAT) assessments and field incidents.

**Who uses it**

| Participant | How | What they can do |
|---|---|---|
| Public User | No account | Read the public map, ordinance information and pictograms, MEAT summary, generalized incident summaries and reporting contacts |
| Staff | Login with emailed code | Record incidents and MEAT assessments; propose changes to MPAs, boundaries and ordinances through the same record forms the Administrator uses |
| Administrator | Login with emailed code | Everything above except writing and submitting incident reports and MEAT assessments, which is Staff-only; approve or apply changes; manage ecosystems, icons, users, settings and research access. Some Administrators also hold **Protected Authority** (a security assignment, not a role) |
| Researcher | API token, **not a user role** | Read only the datasets and records an Administrator granted |

**Main rules**
1. Staff changes are proposals; only an Admin makes them official.
2. Only information that passes the publication rules reaches the public or researchers. Each dataset has its own rules (Sections 6.8, 13.5 and 14).
3. Declared (legal) areas and calculated areas are separate values.
4. Ordinances are entered by hand. Nothing is extracted or interpreted automatically.
5. The server decides every permission.

**Built with:** React and TypeScript (frontend), Django REST Framework (the system's own REST API), PostgreSQL with PostGIS, Render Key Value (Redis-compatible cache), Gmail SMTP (email delivery only), hosted on Render.

**Deployed additions (to `56f2b31`):** public ordinance information with activity pictograms; persistent sign-in; mandatory password change after a reset; security release (DRF 3.18.3, UTF-8 JSON only); **Activity Icon Management** (Section 7.4).

**Latest additions (2026-12-02 to 2026-12-03; Section 22.4):**
- **Deployed; developer-confirmed in production (`54bc756` to `1aae6b3`):** IT expert interface feedback (login notice, page headers, pagination, notification preview, settings actions); MPA establishment dates in registration and ordinance workflows; ordinance enactment and effectivity dates with legal-date correction integrity; MEAT results in Analytics & Reports.
- **Deployed (`aa41997` to `297d88f`; both services at `71957b5`, developer-confirmed 2026-12-15):** MEAT results on View Map; public MEAT eligibility and assessment-date disclosure enforced on the server; guided form validation; duplicate-submission protection for manual MPA entry.

**System polishing (2026-12-08; Section 22.5). Developer-accepted (local review); committed, pushed and deployed (both services at `71957b5`, developer-confirmed 2026-12-15):**
- **POL-01:** whole-MPA classification policy. Only "Locally Managed MPA" and "NIPAS Protected Seascape" can be newly assigned; earlier and legacy classifications stay on the records that hold them (6.1).
- **POL-02, POL-02a, POL-02b:** one shared map interface for the public map, View Map and Map Editor, with three colour modes (Component Type by default, MPA Classification, Management Effectiveness), a responsive header, and the same name labels in the Map Editor as in View Map (6.9, 14, 15).
- **POL-03:** Administrator and Staff edit an existing MPA in the same record form; for Staff the edit becomes proposals (6.3, 8.1).
- **POL-04:** date-input calendar icons follow the theme (15).
- **POL-05:** an MPA establishment date cannot be in the future; "today" is the Asia/Manila calendar date (6.3).

**MEAT assessment lifecycle (2026-12-15; Sections 11.7 and 22.6). Implemented and verified locally; committed (`ce136c2`) and pushed; deployed to production on 2026-12-15 after migration 020 (developer-confirmed; Section 20):** an Administrator can deactivate or reactivate a MEAT assessment with a required reason. The workflow status never changes; an Inactive assessment is read-only history and is excluded from public results, maps, dashboards, Analytics & Reports and the Researcher API.
- **POL-06:** component retire/reactivate are only the dedicated workspace lifecycle actions; the record form no longer offers controls that were never saved (6.2).

**Not in the system:** public sign-up, public incident submission, document upload, offline use, sensors or real-time monitoring, machine learning, a researcher dashboard (Section 1.3). Limitations: Section 24.

---

## Table of contents

1. [System Overview](#1-system-overview)
2. [Complete Technology Stack](#2-complete-technology-stack)
3. [System Architecture](#3-system-architecture)
4. [User Roles and Access Permissions](#4-user-roles-and-access-permissions)
5. [Database Architecture and ERD](#5-database-architecture-and-erd)
6. [MPA and Spatial Information Management](#6-mpa-and-spatial-information-management)
7. [Ordinance and Legal Information Management](#7-ordinance-and-legal-information-management)
8. [Administrative Approval and Notifications](#8-administrative-approval-and-notifications)
9. [Field Incident Reporting](#9-field-incident-reporting)
10. [Ecosystem Information Management](#10-ecosystem-information-management)
11. [MPA MEAT Assessment](#11-mpa-meat-assessment)
12. [Authentication and Account Security](#12-authentication-and-account-security)
13. [Researcher API](#13-researcher-api)
14. [Public Information Interface](#14-public-information-interface)
15. [Frontend and PWA Implementation](#15-frontend-and-pwa-implementation)
16. [Reports, Analytics and Data Exports](#16-reports-analytics-and-data-exports)
17. [Security Architecture and Assessment](#17-security-architecture-and-assessment)
18. [Performance Optimization](#18-performance-optimization)
19. [Testing and Verification](#19-testing-and-verification)
20. [Production Deployment](#20-production-deployment)
21. [System Flowcharts](#21-system-flowcharts)
22. [Development History and Methodology](#22-development-history-and-methodology)
23. [Manuscript Accuracy Guidelines](#23-manuscript-accuracy-guidelines)
24. [Known Limitations and Unverified Information](#24-known-limitations-and-unverified-information)
25. [Knowledge-Verification Summary](#25-knowledge-verification-summary)

---

## 1. System Overview

### 1.1 Identity and purpose
- **Name:** Puerto Princesa Marine Protected Area (MPA) Dynamic Management and Spatial Information System. The code, emails and documentation shorten it to **"PPC MPA"**.
- **Purpose:** one system of record for Puerto Princesa City's marine protected areas. It covers:
  - the legal basis of each MPA (ordinances);
  - authoritative spatial boundaries, kept as versions and verified;
  - ecosystem inventories;
  - MEAT management-effectiveness assessments;
  - field enforcement incidents.

  Changes from Staff go through Admin review. Approved information is published to the public. Approved data is shared with outside researchers through a controlled, read-only API.
- **Operating environment:** the MPA management office. The production system names the organization "Puerto Princesa City Environment and Natural Resources Office" (from public System Settings). The system is a web application and an installable Progressive Web App, hosted on Render.
- **Geographic coverage:** MPAs within Puerto Princesa City, Palawan, Philippines. On 2026-11-28 the public production map showed records under 18 distinct MPA and component names, including Chicken Island, Lacson Reef, Pambato Reef, Puntod Ilis, Santos Reef, Tabang Cove and Turtle Bay/Binunsalian Bay Marine Sanctuaries (verified (production, anonymous)). The repository's `Ordinance/` folder holds 21 city ordinance PDFs (O-192 of 2002 to O-902 of 2018) and one coordinate CSV for Ordinance 325. These are the manually reviewed source documents.
- **Research objectives:** the research group's **four approved research objectives are not in the repository or in any record available to the AI assistant**. They must come from the research group's own manuscript. **Do not infer or invent them.**

### 1.2 Implemented modules

| Area | Module (interface name) |
|---|---|
| Public | Landing page; Public Map; Reporting Info (official contact guidance) |
| Research access | Researcher Portal (request access, request status, claim, data download, API guide); Research Data Access API |
| Spatial and legal | View Map; Map Editor (MPA records, components, boundaries); Ordinances; Icon Library (activity icons, opened from the MPA form and the ordinance editor) |
| Environmental and operational | Field Incident Log and Field Incident Management; Ecosystem Inventory; Management Effectiveness (MEAT) |
| Governance | Admin Approvals; Notifications; Audit Logs |
| Administration | User Management (with Protected Authority); System Settings; Research Data Requests; Research API Access; Analytics & Reports |
| Account | Login with email OTP; Profile; forced password change |

### 1.3 Scope boundaries
Not part of the system, and verified absent from the code:
- no self sign-up, no forgot-password email flow, no SMS or push;
- no public incident submission;
- no document or attachment upload. The only upload is an Admin's small activity-icon image (Section 7.4); the API accepts JSON only;
- no automated extraction or interpretation of ordinance documents;
- no real-time environmental sensing;
- no raw-incident access for researchers;
- no researcher dashboard role.

### 1.4 Current status (2026-12-15)
- **Implementation:** all modules above are implemented at `71957b5`. Known partial implementations are listed in Section 24.
- **Deployment:** live on Render since 2026-11-24, with migration 019 in the production database; deployments are started manually. The last deployment documented in repository or evidence records is `56f2b31` on both services (developer-confirmed, 2026-12-01). The developer has since reported deploying and accepting the releases up to `1aae6b3` (Section 20).
- **Deployed (developer-confirmed 2026-12-15):** both Render services ran `71957b5` before the MEAT lifecycle release, so `aa41997`, `5721f92`, `471537d`, `297d88f` (Section 22.4) and the polishing commits `49b08cc`, `9d7e51e`, `f9e43b8`, `7f4b1b4`, `71957b5` (Section 22.5) are in production. None needed a database migration.
- **Deployed 2026-12-15 (developer-confirmed 2026-12-16):** the MEAT assessment lifecycle (`ce136c2`, Section 22.6), after migration 020 was applied to production (migration → API → frontend). The exact commit each service now runs is to be verified in Render; it is not recorded here.
- **Production confirmation is partial.** Section 19.3 lists what was not checked in production.
- **Documentation:**
  - 15 Mermaid flowcharts (FC-00 to FC-14) with SVG and PNG exports are committed in `docs/flowcharts/`. FC-01 is superseded by FC-01a, FC-01b and FC-01c. Nine diagrams were revised and accepted on 2026-12-04. On 2026-12-13, FC-00 and FC-09 were corrected for the Public User term and FC-09 for the three POL-02 map colour modes, and re-rendered (Section 21).
  - The Chapter 4 ERD set (42 application-owned tables; 13 modular manuscript figures M1 to M8c and 7 overview panels) is in `docs/erd/`. It is **finalized but not committed** (untracked at `71957b5`). No schema file changed after its baseline, so it is valid for `71957b5` (Section 5.9).

---

## 2. Complete Technology Stack

### 2.1 Frontend (repository root, `package.json`)

| Technology | Version | Responsibility |
|---|---|---|
| React | 18.3.1 | UI library |
| TypeScript | ~5.7.3 | Static typing |
| Vite | 6.3.5 | Dev server and production build; custom PWA build plugin (`scripts/vitePwaBuild.ts`) |
| Tailwind CSS (`@tailwindcss/vite`) | 4.1.12 | Utility styling, driven by design tokens in `src/styles/theme.css` |
| Radix UI primitives (shadcn-style) | 1.x–2.x per package | Accessible dialogs, selects, tabs, menus and other controls (`src/app/components/ui`) |
| React Router | 7.13.0 | Routing with lazy route chunks |
| Leaflet | ^1.9.4 | Interactive maps. Basemaps: OpenStreetMap tiles (Street) and Esri World Imagery tiles (Satellite), both public third-party tile services with visible attribution (`lib/mapTiles.ts`) |
| Turf | ^7.3.5 | Client-side geometry checks (overlap, duplicate and containment diagnostics); not used for any displayed area |
| proj4 | ^2.20.8 | UTM Zone 51N (EPSG:32651) to WGS84 conversion of entered coordinates; ellipsoidal (LAEA on WGS84) area **estimates** for unsaved or hypothetical geometry (`lib/gisArea.ts`) |
| Recharts | 2.15.2 | Charts (Ecosystem, Reports) |
| jsPDF | ^4.2.1 | PDF report generation in the browser; loaded only when a PDF is generated (REPORT-03B) |
| jspdf-autotable | 5.0.9 (exact; REPORT-03B, not deployed) | Report PDF tables: measured row heights, page breaks, repeated headers. MIT, no dependencies, loaded with jsPDF |
| Noto Sans Report (`src/assets/fonts/`) | built from Noto Sans, Noto Sans Math, Noto Sans Symbols 2 | Embedded report PDF font (Regular, Bold). SIL OFL 1.1; provenance and hashes in `src/assets/fonts/README.md` |
| fflate | 0.8.3 | In-browser `.xlsx` and ZIP creation for researcher downloads |
| sonner | 2.0.3 | Toast notifications |
| lucide-react | 0.487.0 | Icons |
| react-hook-form, date-fns, cmdk, vaul, embla | — | Supporting UI utilities |
| Fonts (`@fontsource-variable`) | — | Source Sans 3 (UI), Source Serif 4 (editorial Landing headings) |

### 2.2 Backend (`backend/requirements.txt`)

| Technology | Version | Responsibility |
|---|---|---|
| Python | 3.13 | Runtime |
| Django | 5.2.18 | Web framework; GeoDjango for PostGIS |
| Django REST Framework | 3.18.3 | REST API, permissions, throttling, pagination |
| djangorestframework-simplejwt / PyJWT | 5.5.1 / 2.15.1 | JWT access and refresh tokens |
| django-cors-headers | 4.9.0 | CORS allow-list |
| psycopg (binary) | 3.3.6 | PostgreSQL driver |
| redis | 6.4.0 | Shared cache and throttle counters (production) |
| Pillow | 13.0.0 | Validates and re-encodes uploaded icon PNGs |
| cryptography | 50.0.2 | Fernet encryption of Protected Authority TOTP secrets |
| gunicorn | 23.0.0 | Production WSGI server |
| python-dotenv | 1.2.4 | Local development `.env` loading (development only) |

### 2.3 Data, geospatial, infrastructure and tooling

| Area | Technology | Notes |
|---|---|---|
| Database | PostgreSQL 18.7 and PostGIS 3.6.2 in production, with pgcrypto | SQL-owned schema (`database/`) |
| Geometry | PostGIS `geometry(MULTIPOLYGON, 4326)` and `geometry(POINT, 4326)`; GiST indexes | Area = `ST_Area(geometry::geography) / 10000` hectares |
| Cache / throttling | Render Key Value (Redis-compatible) via `CACHE_URL` | Required for production startup |
| Email | Django SMTP backend with Gmail (STARTTLS 587 or SSL 465, Google app password) | Development uses the console backend |
| Container | Docker `python:3.13-slim-bookworm` with GDAL, GEOS, PROJ | `backend/Dockerfile`; the build fails if GDAL or GEOS can't load |
| Hosting | Render: Static Site (frontend), Docker Web Service (API), PostgreSQL, Key Value | Section 20 |
| PWA | Web manifest, custom service worker (`src/sw/sw.template.js`), `version.json` update detection | No third-party PWA library |
| Testing | Node `node:test` (TypeScript via `--experimental-strip-types`), Playwright ^1.60.0 (Chromium), `@axe-core/playwright` 4.14.0, Django test runner with an isolated `test_` database | Section 19 |
| Diagrams | Mermaid 11.4.1 (rendered in Chromium) | `docs/flowcharts/` |

---

## 3. System Architecture

### 3.1 Overview
The frontend is a React single-page application that talks to the system's own Django REST API over HTTPS using JSON. Requests carry a Bearer token in the `Authorization` header; there are no authentication cookies. The API reads and writes a PostgreSQL/PostGIS database whose schema is defined by SQL files. Render Key Value (Redis-compatible) holds throttle counters and the public response cache. Gmail SMTP delivers one-time codes and research-access emails. All parts run as Render managed services; the project operates no physical servers or network devices of its own.

```
Public User / Administrator / Staff / Researcher browser            Researcher's own API client
or installed PWA (React SPA from Render Static Site, service        (research token, read-only)
worker; Researcher Portal and Data Explorer use the research token)
        │ HTTPS + JSON, Authorization: Bearer <dashboard JWT>               │ HTTPS, Bearer ppcr_… token
        │ (public endpoints: no token)                                      │
        ▼                                                                   ▼
Django REST API on a Render Docker Web Service (Gunicorn)
  ├─ public endpoints (anonymous, read-only)
  ├─ Administrator/Staff endpoints (dashboard JWT + role check)
  └─ Researcher API endpoints (research token + scope/grant check)
        │                       ├──► Render Key Value (throttles, public cache)
        │                       └──► Gmail SMTP (OTP and research emails; delivery only)
        ▼
Render PostgreSQL + PostGIS (schema = database/ppc_mpa_schema.sql + migrations 001–019)

Browser map tiles: OpenStreetMap (Street) and Esri World Imagery (Satellite), loaded directly by the browser
```

**The system's own API and its outside services (for the manuscript's architecture text):**
- **Django REST Framework implements the system's own REST API.** It is not a third-party API. The React frontend reads and writes every record through it; the browser never connects to the database.
- **Three groups of endpoints with different access rules** (Section 3.4; `backend/config/urls.py`):
  - **authenticated Admin and Staff endpoints:** a dashboard access token, then a role check on the server. The sign-in steps themselves (login, code verification, token renewal) are reachable without a token and are rate-limited;
  - **public endpoints:** anonymous and read-only, returning only what the publication rules allow;
  - **Researcher API endpoints:** a research token only, read-only, limited to the granted datasets and records, rate-limited and logged.
  Dashboard tokens and research tokens never authenticate each other's endpoints.
- **Email one-time codes are generated and verified by the system itself.** The server creates a random 6-digit code (`identity/services.py`, `secrets.randbelow`), stores only its hash, and checks the code the user enters against that hash, with expiry and attempt limits (Section 12.2).
- **Gmail SMTP only delivers email.** It sends the codes, Protected Authority enrollment codes and research notices. It does not create or check codes, and it is not part of the REST API. Its settings come from the deployment environment (Section 20).
- **Protected Authority codes are different.** They are time-based codes (TOTP) produced by the Admin's authenticator app from a secret shared at enrollment, and checked by the server (Section 12.9). They are never emailed.

### 3.2 Frontend (`src/app/`)
- **`routes.tsx`:** public, auth and researcher routes sit under `PublicRouteLayout`; dashboard routes sit under `/dashboard` inside `RootLayout`, which holds the sidebar, header, mobile drawer, skip link and logout confirmation.
  - Route access is checked by `ProtectedRoute`. Admin also satisfies routes that require `staff`.
  - All pages except the entry pages are lazy-loaded and preloaded when idle (`lib/routeChunks.ts`).
- **`contexts/`:** `AuthContext`, `MpaContext`, `SpatialContext` (loads only on demand), `OrdinanceContext`, `ApprovalContext`, `EcosystemContext`.
- **`api/`:** typed clients over one `ApiClient` (`api/client.ts`). It adds the Bearer token, checks response shapes, refreshes the session after a 401 (coordinated across tabs, Section 12), handles errors with `ApiError`, and supports `AbortSignal`.
- **`lib/`:** pure logic with unit tests (coordinates, MEAT scoring, approvals, transitions and others).
- **`components/ds/`:** the shared design-system pieces. **`components/ui/`:** the Radix primitives.
- **`components/spatial/`:** the shared map interface used by the public map, View Map and Map Editor (POL-02): `MpaListPanel`, `MapSearchField`, `SelectedMpaHeader`, `SpatialSelectionPanel`, `MapLegend`, `MapColorModeSelector`, `useMapColorMode`, `SpatialWorkspace` (6.9).
- **`components/ManualMpaEntryForm.tsx`:** the one MPA record form for creating, viewing and editing an MPA, used by Administrator and Staff on the Map Editor and the Ordinances page (POL-03, 6.3).
- **`layouts/navigation.ts`:** the single source for menu groups and which role sees each item.

### 3.3 Backend (`backend/`)

| App | Responsibility |
|---|---|
| `apps/core` | Throttle base classes that refuse requests if the cache is down, cache configuration, bounded UTF-8 JSON parser, request-size limits, middleware (cache policy, slow-request logging), health endpoint, `check_database` command |
| `apps/domain` | Unmanaged ORM models for the SQL tables, `selectors/` (reads), `services/` (validation, lifecycle, approvals, publication, public ordinances, spatial, MEAT, incidents, ecosystems, ordinances, activity icons) |
| `apps/api` | Operational and public REST views and serializers |
| `apps/identity` | Login, MFA, JWT sessions, account management, Protected Authority, first-Admin and bootstrap commands |
| `apps/research` | Research credentials, requests, grants, claims and data endpoints |

### 3.4 REST API namespaces (`backend/config/urls.py`)

| Prefix | Purpose | Access |
|---|---|---|
| `/api/v1/health/` | Liveness (no database probe) | Public |
| `/api/v1/auth/…` | Login, OTP, refresh, logout, me, password, accounts, Protected Authority | Mixed |
| `/api/v1/…` | Operational modules (MPAs, components, boundaries, ordinances, approvals, incidents, MEAT, ecosystems, notifications, audit logs, settings) | Admin / Staff |
| `/api/v1/public/…` | Public MPAs, per-MPA ordinance information, MEAT summaries, incident summaries, public settings, icon image bytes | Anonymous (Public User) |
| `/api/v1/activity-icons/…` | Icon Library: list, add, edit, archive, restore, delete | Admin; Staff read active icons only |
| `/api/v1/public/research-access/…` | Research request, status, catalog, claim preview, redeem and decline | Anonymous, throttled |
| `/api/v1/admin/research-…` | Research credentials, grants, access requests | Admin |
| `/api/v1/research/…` | Research data API (read-only) | Research token only |

### 3.5 Spatial processing (who does what)
- **Browser:**
  - parses typed coordinates (DD, DMS, DDM);
  - converts UTM 51N with proj4;
  - builds one closed ring per component;
  - shows an area preview;
  - renders maps in Leaflet.
- **Backend:**
  - validates geometry (MultiPolygon, SRID 4326, valid, coordinates in range, at most 50,000 vertices);
  - checks containment in the parent component (PostGIS);
  - calculates area in hectares (`ST_Area(geometry::geography)/10000`);
  - resolves which boundary is published;
  - unions top-level components into the MPA extent.

### 3.6 Authentication and authorization architecture
Summary (full detail in Section 12):
- **Dashboard sessions:** 10-minute JWT access tokens held in memory, and 7-day rotating refresh tokens held in `localStorage` (current design).
- **Session tracking:** every refresh session is stored in `identity_refresh_token_sessions`.
- **Authorization:** every protected request is checked on the server with `IsAdmin`, `IsStaff` or `IsAdminOrStaff`, which also require an active account with no pending password change.
- **Protected Authority:** an extra password + authenticator-code check for Admin-to-Admin operations.
- **Research API:** a completely separate token scheme (`ppcr_…`). Each scheme refuses the other's tokens.

### 3.7 Public information architecture
The public pages call anonymous endpoints only:
- public MPA projection (cached for 600 s, invalidated when the data changes);
- applicable ordinance information per MPA (cached on the server, invalidated after each ordinance change; never kept by browsers);
- public settings (cached for 60 s);
- activity icon images by identifier (cacheable for one day);
- latest reviewed MEAT per MPA;
- approved incident summaries.

The server decides what is eligible; Section 14 lists the rules.

### 3.8 Researcher API architecture
Two dimensions of access:
- the **dataset**, given as a scope;
- the **target records** within that dataset.

Requests, approved grants, one-time claims and credentials are separate records. Every request made with a valid credential is logged, including refused ones. Requests refused earlier (credential in the address, per-IP limit, failed authentication) create no research access log (Section 13.4).

### 3.9 Production deployment architecture
Render runs a Static Site for the frontend, a Docker Web Service (Gunicorn) for the API, Render PostgreSQL with PostGIS, and Render Key Value (Redis-compatible). Gmail SMTP is an external email service reached by the API. The browser calls the API across origins, with CORS limited to the frontend origin (Section 20). HTTPS and the static-site CDN (Cloudflare, Section 15) are provided by Render's platform; no dedicated network devices or self-managed servers are part of the system, and none is documented.

---

## 4. User Roles and Access Permissions

### 4.1 Roles and access mechanisms
The database has **exactly two authenticated roles**: `admin` (Administrator) and `staff` (Staff) (`identity/permissions.py`). Everyone else is either a Public User (anonymous) or a Researcher (external API client).

| Participant | Type | How access works | Capabilities |
|---|---|---|---|
| **Administrator (Admin)** | Authenticated management role | Email + password, then an emailed 6-digit OTP | What Staff can do, **except** creating, editing and submitting incident reports and MEAT assessments (Staff-only), plus:<br>• approve or reject requests<br>• apply changes directly (MPA records, boundaries, ordinances)<br>• approve or return incidents<br>• review or return MEAT assessments<br>• create, edit and verify ecosystem records<br>• manage the Icon Library (activity icons)<br>• user management, system settings, audit logs<br>• analytics and reports<br>• research requests and credentials |
| **Staff** | Authenticated management role | Same login | • read operational data<br>• submit change proposals for Administrator approval, using the same MPA record form as the Administrator (POL-03), including choosing active activity icons<br>• create and submit field incident reports<br>• create, answer and submit MEAT assessments<br>• read-only ecosystem view; notifications; own profile |
| **Public User** | Anonymous, no account | None | Landing page, public map (eligible MPAs and boundaries), latest reviewed MEAT summary, generalized approved-incident summaries, Reporting Info, Researcher Portal pages |
| **Researcher** | External API client, **not a role** | `ppcr_…` token from an approved, claimed request, or issued directly by an Administrator | Read-only access to granted datasets and records; no dashboard access |
| *Protected Authority* | **An additional security assignment of an Administrator, not a role or participant** | The Administrator enrolls an authenticator app (TOTP) | Required for Admin-to-Admin operations (Section 12.9) |

### 4.2 Enforcement
- The backend decides every permission; hiding things in the React interface is only for convenience. A Staff user calling an Admin endpoint gets **403**.
- Every operational endpoint declares its permission class, for example:
  - creating, editing and submitting incident reports and MEAT assessments is `IsStaff`, so an Admin is refused (403);
  - approving and reviewing them is `IsAdmin`;
  - writing ecosystem records is `IsAdmin`;
  - managing activity icons is `IsAdmin`; listing active icons is `IsAdminOrStaff`.
- An Admin may decide their own approval request. Migration 010 removed the rule that requester and reviewer must differ, and the audit log records both.
- Researchers never receive database credentials. Their tokens can't access dashboard endpoints, and dashboard tokens can't access research endpoints.

### 4.3 Role-specific navigation (`layouts/navigation.ts`)

| Group | Item | Admin | Staff |
|---|---|:-:|:-:|
| Overview | Management Overview / **Staff Overview**; Notifications | ✓ | ✓ |
| Field & Spatial | View Map (→ "Edit map" → Map Editor) | ✓ | ✓ |
| | Field Incident Log | — (creating reports is refused for Admins) | ✓ |
| | Field Incident Management | ✓ | ✓ |
| Records & Assessment | Ordinances, Ecosystem Inventory, Management Effectiveness | ✓ | ✓ (Ecosystem read-only) |
| Review & Reports | Admin Approvals, Analytics & Reports | ✓ | — |
| Administration | User Management, System Settings, Audit Logs | ✓ | — |
| Research Access | Research Data Requests, Research API Access | ✓ | — |

Action buttons are labelled by role. The same action is a direct action for Admins and a proposal for Staff, for example "Edit MPA metadata" versus "Propose metadata change", "Edit" versus "Propose change" in an MPA record, or "Register Ordinance" versus "Propose Ordinance". Since POL-03 both labels open the **same** form; only the submit step differs (Admins: "Save MPA Record" for a new record, "Save Changes" or "Save metadata" for an edit; Staff: "Send to Admin" for a new record, "Submit proposal" for an edit, "Retry remaining" after a partly failed submission).

---

## 5. Database Architecture and ERD

### 5.1 Schema authority
- **SQL owns the schema:** `database/ppc_mpa_schema.sql` plus migrations `001`–`020`, most of them paired with a `*_validation.sql` script. Django models are `managed = False`.
- **Django owns three tables only:** the identity tables in Section 5.6.
- **Table counts:** **42 application-owned tables** (the principal database entities): 39 SQL-owned domain tables plus 3 Django-created `identity_*` tables. A fresh database has **44 public tables**: the 42 plus `django_migrations` and PostGIS `spatial_ref_sys`. If the manuscript counts only SQL-owned tables, the figure is 39 (`docs/erd/DATABASE_ERD_REFERENCE.md` §1). It starts with only the `admin`/`staff` roles and the 48 MEAT catalog items (`database/FRESH_DATABASE_INITIALIZATION.md`).
- **No schema change between migration 019 and the MEAT lifecycle work.** None of the releases from `54bc756` to `71957b5` (including POL-01 to POL-06) added a migration or changed a schema file. **Migration 020** (MEAT assessment lifecycle, 2026-12-15) is the next schema change; it was committed in `ce136c2` and applied to production on 2026-12-15 (developer-confirmed); it is not applied to the local development database `ppc_mpa` (checked 2026-12-16) (11.7). POL-01 and POL-05 are **application-enforced** rules in backend services, not database constraints.
- **Spatial types:** `geometry(MULTIPOLYGON, 4326)` for boundaries, `geometry(POINT, 4326)` for incident locations and legacy points; WGS84 (EPSG:4326). Geodesic area uses the `geography` cast. Entered UTM coordinates (EPSG:32651) are converted before storage.

**Status labels used below:**
- **Active:** read and written at runtime.
- **Partial:** read (and sometimes deleted), but no current runtime path creates rows.
- **Legacy:** kept only for compatibility.
- **Reserved:** structure exists, but the values or paths are unused.
- **Dormant:** structure and backend storage exist, but no current interface or runtime path uses them.

These runtime-status labels are a different axis from the ERD reference's record classification (Operational, Security, Configuration, Audit, Junction, Historical). The ERD reference lists, for example, `ordinance_sections` and the M4 provenance tables as "Operational" by kind of record; their **runtime status** is still partial or dormant as stated here.

### 5.2 MPAs and spatial tables

| Table | Purpose and key fields | Status |
|---|---|---|
| `mpas` | MPA identity and attributes: name, `mpa_type` (whole-MPA classification; free `varchar(64)` in SQL, values governed by the POL-01 service rule in 6.1), sitio/barangay/municipality/province, `date_established` (no future date for new or changed values, POL-05), **`declared_area_ha`** (legal value), `status` (`active/pending/review/archived`), archive fields, legacy `deleted_at` | **Active.** Only `active` and `archived` are produced at runtime. `deleted_at` is never set, only filtered |
| `mpa_spatial_components` | Component hierarchy: `parent_component_id` (same-MPA foreign key), `component_type` (supported values: `reserve`, `sanctuary`, `fish-sanctuary`, `zone`, `reef`, `island`, `buffer`; drives the Component Type map colouring, 6.9), `display_order`, `status` (`active/retired`), `source_ordinance_id`. Legacy columns: `boundary`, `geometry_status`, `verification_status`, `ordinance_id` | **Active** (the legacy columns are never written) |
| `mpa_component_boundary_versions` | **Authoritative boundary geometry.** `geometry`; `status` (`draft/pending/current/historical/rejected`); separate `verification_status`; verifier and note; `source_ordinance_id`, `effective_date`, `declared_area_ha`; `coordinate_source` JSON (original coordinate input). At most one `current` per component (partial unique index) | **Active** |
| `mpa_geometries` | Original MPA-level geometry | **Legacy:** no runtime use; superseded by component versions (migration 001) |

### 5.3 Ordinance tables

| Table | Purpose | Status |
|---|---|---|
| `ordinances` | Legal instrument: number, title, issuing body, dates. **`legal_status`** (`active/amended/replaced/repealed`) is kept separate from **`lifecycle_status`** (`active/retired`). Also legacy `is_active` and `deleted_at` | **Active.** Deletion is a hard delete for erroneous, test or duplicate records |
| `ordinance_mpas` | Many-to-many ordinance ↔ MPA links (`relationship_scope`, `is_primary`) | **Active** |
| `ordinance_rules` | Rules: type (permitted, prohibited, conditional, penalty, …), label, description, penalty amount and currency, `icon_key`. Scope is the **entire MPA (NULL component)** or **one exact component**, with no parent/child inheritance | **Active** |
| `activity_icons` | Custom activity icons (image in the database); `ordinance_rules.custom_icon_id` references it (7.4) | **Active** (migration 019) |
| `ordinance_relationships` | `amends/replaces/repeals/references` between ordinances, with effective date and note | **Active** |
| `ordinance_dates` | Dated roles (adoption, approval, …) | **Active** |
| `ordinance_sections` | Section text | **Partial / dormant.** Backend storage and Admin API only. **No frontend creates or edits sections**, and they are excluded from the Researcher API. **Must not be described as an operational feature** |
| `source_documents` | Document registry (storage key, metadata) | **Partial.** Read and deleted only; nothing creates rows. No upload exists; sources are recorded as **text references** |
| `ordinance_declared_areas` | Declared areas cited by ordinances | **Partial** (read by the Researcher API; no runtime creator) |
| `ordinance_spatial_sources`, `ordinance_spatial_points`, `ordinance_map_references` | Raw coordinate tables, points, map exhibits | **Dormant / legacy provenance** (only checked when deleting). New coordinate input is stored in `mpa_component_boundary_versions.coordinate_source` |

### 5.4 Workflow, operational and settings tables

| Table | Purpose | Status |
|---|---|---|
| `approval_requests` | Staff proposals and Admin decisions: typed target and result foreign keys, `proposed_payload`, snapshots, decision fields, `status` (`pending/approved/rejected`) | **Active.** The action value `delete` is reserved |
| `notifications` | In-app notifications, with a deduplication key | **Active** |
| `audit_logs` | Event history (actor, action, entity, status, severity, metadata, IP, device) | **Active** |
| `system_settings` | One JSON document, key `mpa_system_settings` | **Active** |
| `ecosystem_records` | Habitat records; `record_kind` `baseline/monitoring/NULL`; `verification_status` (only `unreviewed/verified` used) | **Active** |
| `effectiveness_assessments` | **The MEAT assessment** header (status, evaluator, feedback, reviewer) and, from migration 020, the Admin lifecycle (`lifecycle_status` `active/inactive`, `lifecycle_changed_at`, `lifecycle_changed_by`, `lifecycle_reason`) | **Active.** No score columns: scores are calculated when read |
| `meat_items` | The fixed 48-item MEAT 2011 catalog (seeded by migration 005) | **Active** (reference data) |
| `meat_assessment_responses` | One answer per item per assessment (`actual_points`, remarks) | **Active** |
| `field_incidents` | Incident reports: `review_status` (`draft/pending_review/approved/returned`) and operational `status` (`Open/Investigating/Resolved/Archived`) | **Active** |
| `field_incident_analysis` | Rule-based keyword analysis, one row per incident | **Active** |

### 5.5 Research tables (migrations 011, 012, 014, 016)

| Table | Holds |
|---|---|
| `research_access_requests` | Anonymous request (unverified email), status, status-code hash |
| `research_access_request_items` / `_item_targets` | **Requested** datasets (`selected/assisted/all`) and records |
| `research_access_grants` / `_grant_items` / `_grant_item_targets` | **Approved** access, which can't be wider than the request; the confirmation state; revocations |
| `research_api_claims` | One-time claim secret (stored as prefix + HMAC) |
| `research_api_clients` | Credential: `token_prefix`, HMAC `token_hash`, optional `expires_at`, status, `grant_id` |
| `research_api_access_logs` | One row per authenticated research request |

All active.

### 5.6 Identity and Protected Authority tables

| Table | Owner | Purpose |
|---|---|---|
| `roles` | SQL | `admin`, `staff` |
| `users` | SQL | Accounts: case-insensitive unique email, `password_hash`, `must_change_password`, `status` (`active/inactive/suspended`), `deleted_at` (soft removal, migration 018) |
| `identity_refresh_token_sessions` | Django | One row per issued refresh token (`jti`, user, expiry, revocation). Rotations form a **login family** (`<family>.<random>`) |
| `identity_user_email_verifications` | Django | Proven email ownership |
| `identity_login_mfa_challenges` | Django | Hashed OTP challenges; `purpose` is `login_mfa`, `email_verification` or `authority_enrollment:<digest>` |
| `protected_authority_holders` | SQL (017) | Authority assignments (`pending_enrollment/active/revoked`), Fernet-encrypted TOTP secret, lockout counters. The `recovery` origin is reserved |
| `authority_requests` | SQL (017) | Nominations (`add`) and revocations (`revoke`). `transfer` and `recovery` are **reserved** |

### 5.7 Integrity rules enforced in SQL (selection)
- **Spatial:**
  - same-MPA parent foreign keys;
  - one current boundary version per component;
  - geometry must be valid when a version is `current` or `verified`;
  - provenance linked to boundaries can't be hard-deleted (003).
- **Lifecycle:** archive and retire metadata must be consistent (002).
- **Approvals:** request shape by type and action; decision consistency; finalized requests can't be deleted; one pending request per boundary version (004/015).
- **Ecosystems:** monitoring records need a date; verified records must meet release quality, are unique per baseline, and can't be edited (003/013).
- **Incidents:** operational-status and coordinate-range checks (006).
- **Accounts:** case-insensitive email uniqueness (007); a removed account can never change again (018).
- **Research access (016 triggers):** grants are a subset of the request and can't be widened; grants freeze once a claim exists; a credential can't use a pending, declined or revoked grant.
- **MEAT lifecycle (020):** lifecycle attribution is all-or-nothing with a non-blank reason, and Inactive requires it; a lifecycle transition may change only the lifecycle columns and must carry a new action time; an Inactive assessment cannot change content or attribution; responses cannot be inserted, changed, deleted or moved while the old or new parent assessment is Inactive.
- **Activity icons (019):** immutable image and identifier; unique name and image per category; at most 200 icons; a rule's custom icon must exist and can't be deleted while referenced; the category of a referenced icon can't change.
- **Protected Authority (017):** append-only assignments, the holder must remain an active Admin, and a commit with zero active holders is refused.

### 5.8 Migration history

| # | Change |
|---|---|
| 001 | Component boundary versions become the authoritative geometry; component status and ordering; same-MPA parent foreign key |
| 002 | MPA archive, component retirement and ordinance lifecycle; legal status separated from administrative status |
| 003 | Provenance alignment; ecosystem `record_kind`; delete guards on boundary provenance |
| 004 | Typed approval targets and results, decision rules, notification deduplication, audit link to approvals |
| 005 | MEAT 2011 catalog (48 items) |
| 006 | Field incident review workflow |
| 007 | Case-insensitive unique email; `must_change_password` |
| 008 | Structured rule labels and penalties |
| 009 | Manual MPA entry fields; `coordinate_source` on boundary versions |
| 010 | Admin self-review allowed (requester ≠ reviewer removed) |
| 011 / 012 / 014 | Research credentials and access logs; requests and claims; incident-statistics scope |
| 013 | Ecosystem verification |
| 015 | Approval actions for ordinance amend, replace and repeal |
| 016 | Research dataset + target grants |
| 017 | Protected Authority |
| 018 | Soft account removal |
| 019 | Custom activity icons (7.4). Applied to production on 2026-12-01 |
| 020 | MEAT assessment lifecycle: Active/Inactive, attribution, guards and a recognized-result index (11.7). Committed in `ce136c2`; **applied to production 2026-12-15** (developer-confirmed); not applied to the local development database `ppc_mpa` (checked 2026-12-16) |

**Note:** the base schema file has been partly updated over time. It already contains a few columns that later migrations also add with `IF NOT EXISTS`. A fresh installation runs base → 001 → … → 020. Production is at 020 (applied 2026-12-15, developer-confirmed).

### 5.9 ERD documentation (Chapter 4) and guidance

**Status:** finalized ERD set in `docs/erd/`, prepared 2026-12-05 against schema baseline `58cedb5` (SQL schema + migrations 001–019, Django `identity` migrations 0001–0004). **Not committed** (untracked at `71957b5`); awaiting the developer's commit. No schema file changed between `58cedb5` and `71957b5`, so the set describes the current schema. It is **derived from the repository files**; no live database was compared, so production equivalence is not verified (ERD reference §9.4).

**Coverage:** 42 application-owned tables (39 SQL + 3 `identity_*`); 557 columns; 116 distinct foreign-key relationships (117 constraints, because a fresh build creates a duplicate FK on `field_incidents.reviewed_by`, ERD reference §9.1); 35 of the FKs are actor-attribution links to `users` (created_by, reviewed_by …), marked `uuid -> users` rather than drawn; logical references (no FK) such as the identity tables → `users` and the polymorphic `approval_requests`/`audit_logs` entity references are marked separately.

**Two sets:**

| Set | Files | Use |
|---|---|---|
| Technical reference | `DATABASE_ERD_REFERENCE.md`, `DATABASE_DATA_DICTIONARY.md` (every column), `DATABASE_RELATIONSHIP_INVENTORY.md` (every FK, trigger guard and conditional rule); Mermaid sources `erd-00` (master, all 42 tables and columns), `erd-01` and panels `01a`–`01d` (overview), `erd-m1` to `erd-m8`; renders in `rendered/` | The complete technical source; appendix or supplementary material |
| **Manuscript set** | `docs/erd/manuscript/`: **13 modular figures** and **7 overview panels**, SVG plus PNG (≥ 300 dpi at the recommended width, every printed text ≥ 8 pt), indexed in `MANUSCRIPT_ERD_INDEX.md`. Generators: `docs/erd/tools/` | Chapter 4 figures. Figure numbers are intentionally not assigned |

**The 13 modular manuscript figures** (each of the 42 tables is a principal entity in exactly one module):

| Figure | Content | Principal tables |
|---|---|---|
| M1 | Identity, sessions and Protected Authority | 7 |
| M2 | MPAs, spatial components, boundary versions, legacy MPA geometry | 4 |
| M3a | Ordinance records (ordinances, MPA links, dates, sections, relationships, source documents) | 6 (with M3b: 8) |
| M3b | Ordinance rules and activity icons | 2 |
| M4a | Declared areas and map references | 2 (with M4b: 4) |
| M4b | Spatial sources and source points | 2 |
| M5a | Approval requests | 1 (with M5b: 4) |
| M5b | Notifications, audit logs and system settings | 3 |
| M6 | Field incidents, incident analysis, ecosystem records | 3 |
| M7 | MEAT assessments, items and responses | 3 |
| M8a | Research access requests, requested datasets and records, one-time claims | 4 (with M8b, M8c: 9) |
| M8b | Research access grants, granted datasets and records | 3 |
| M8c | Research credentials and access logs | 2 |

The 7 overview panels (`ov-1` to `ov-7`) show the whole schema by keys only, one functional area per panel. Notation: crow's foot; solid line = physical FK; dashed = logical reference; `LR` = polymorphic logical reference explained in the diagram note.

**Runtime status must be stated beside the figures** (Sections 5.2 to 5.6): **legacy** `mpa_geometries` and the legacy component columns; **partial** `source_documents` and `ordinance_declared_areas`; **dormant** `ordinance_sections`, `ordinance_spatial_sources`, `ordinance_spatial_points`, `ordinance_map_references`; **reserved** values (MPA `pending`/`review`, approval action `delete`, authority `transfer`/`recovery`, the holder origin `recovery`). The figures draw these tables because they exist physically; presence in an ERD is not evidence of a working feature.

**Core entities to draw (if a single simplified ERD is needed):**
- `mpas` 1─* `mpa_spatial_components` (self-reference: parent) 1─* `mpa_component_boundary_versions`
- `ordinances` *─* `mpas` (via `ordinance_mpas`); `ordinances` 1─* `ordinance_rules` (optional component); `ordinance_relationships`; `ordinance_dates`
- `activity_icons` 1─* `ordinance_rules` (optional; foreign key `custom_icon_id`, generated from `icon_key`, delete restricted); `users` 1─* `activity_icons` (`created_by`, optional)
- `approval_requests` (typed targets → MPA, component, boundary version, ordinance)
- `ecosystem_records`; `effectiveness_assessments` 1─* `meat_assessment_responses` *─1 `meat_items`
- `field_incidents` 1─1 `field_incident_analysis`
- `users`, `roles`, `notifications`, `audit_logs`

Show identity, Protected Authority and research tables as separate subsystem diagrams.

**Exclude from the core ERD, or label as legacy or dormant:** `mpa_geometries`, `ordinance_sections`, `source_documents`, `ordinance_spatial_*`, `ordinance_map_references`, `ordinance_declared_areas`.

---

## 6. MPA and Spatial Information Management

### 6.1 Records and the component hierarchy
- **MPA record fields:** name, short name, classification (`mpa_type`), sitio, location, municipality, province, date established, **declared legal area (ha)**, public description and history.
- **Whole-MPA classification policy (POL-01, `9d7e51e`; `domain/services/mpas.py`, `lib/mpaClassificationStyle.ts`):**
  - The adopted framework has two classes: **Locally Managed MPA** (`locally-managed`, the registration default) and **NIPAS Protected Seascape** (`nipas-seascape`). Only these can be **newly assigned**: on registration, on a changed `mpa_type`, in Staff proposals and at approval. Any other new value is refused (`mpa_type_unsupported`).
  - **Earlier classifications** (Marine Sanctuary, Marine Reserve, offered by earlier versions) and **legacy** zone-style values (core, buffer, multiple-use, fishery-reserve) are **kept as recorded** on existing MPAs, kept on unrelated edits, and never rewritten or inferred. They are shown with the suffix "(earlier classification)" and have their own map colours; an unknown stored value is shown as written and marked "unrecognized classification".
  - Proposals already pending before the policy are approved under the rules they were submitted under; every new submission is validated under the policy (developer-accepted).
  - The whole-MPA classification is distinct from the **component type** of each spatial component (Section 5.2): the same words ("Marine Sanctuary") can occur at both levels, so each display names the level it shows.
  - No migration: the policy is a service rule, not a database constraint.
- **Components:** a tree inside one MPA. The parent must be in the same MPA and active, and the tree can't contain cycles (`domain/services/spatial_components.py`).
- **Editing:** Admins edit directly (changed fields only, `PATCH /mpas/<id>/`). Staff submit `mpa:update` and related proposals from the same form (6.3).
- **Archive:** archiving an MPA makes its metadata and components read-only.
- **Retirement:** retiring a component is refused while it has active children. Reactivating one requires an active parent that still contains its boundary.

### 6.2 Map Editor (`/dashboard/map/edit`, `pages/MapEditor.tsx`)
The workspace offers actions by role (`lib/workspaceActions.ts`):

| Situation | Admin | Staff |
|---|---|---|
| Add an MPA | "Add MPA Record" (direct) | Same form, submitted as an `mpa:create` proposal |
| Edit metadata | "Edit MPA metadata" | "Propose metadata change" |
| Archive or reactivate | "Archive MPA" / "Reactivate MPA" | "Request archive" / "Request reactivation" |
| New component | "Add component" | "Propose new component" |
| Retire or reactivate a component | "Retire component" / "Reactivate component" | "Request retirement" / "Request component reactivation" |
| Boundary | "Create boundary" / "Create boundary revision" | "Create initial boundary draft" / "Propose boundary revision" |

Archiving or retiring something that would remove an MPA from the public map requires an explicit Admin acknowledgement ("I understand and want to remove this MPA from the public map.").

- **Lifecycle actions are workspace-only (POL-06, `49b08cc`):** archive/reactivate of an MPA and retire/reactivate of a component are available **only** as the workspace actions above, each with its own required reason (Admin: direct and audited; Staff: a request reviewed by an Admin). **Corrected:** earlier, the MPA record form also showed Retire/Reactivate controls for components, but the record save never persisted them. They were removed for both roles. In edit mode the form lists retired components read-only ("Show retired components") with a note pointing to the workspace actions; only an unsaved new component can still be removed in the form.
- **Map:** the Map Editor uses the shared map interface (colour modes, list, search, legend; 6.9). Since POL-02b (`7f4b1b4`) it draws the same MPA and component **name labels** as View Map, for Admin and Staff. A Draft or Pending boundary keeps its status chip even where a name is drawn, so a proposed geometry is not read as the accepted boundary.
- **Header (POL-02a, `f9e43b8`):** the page header responds to the content width, not the window: from about 59.5rem the title and actions share one row, and the colour-mode buttons show full names only when the header is at least 65rem wide (short names otherwise). Inside the dashboard the header band has the standard page-header insets.

### 6.3 The MPA record form and coordinate entry (`ManualMpaEntryForm`, `ManualBoundaryComponentCard`, `lib/manualCoordinates.ts`)

**One form for both management roles (POL-03, `49b08cc`).** The same record form creates, views and edits an MPA for Administrator and Staff, on the Map Editor and from the Ordinances page:
- **Scopes:** the full record (metadata, legal basis, components, boundaries) or the **metadata scope** opened by "Edit MPA metadata" / "Propose metadata change" (Map Editor workspace and Ordinances page). The former separate metadata dialog (`MpaMetadataDialog`) was **deleted**.
- **Administrator edit:** a changed-fields-only save with a same-field conflict check against the record read just before the write (`submitMpaMetadataChanges`, `lib/mpaMetadataChanges.ts`); changes to the declared area still require a justification and source.
- **Staff edit:** a read-only official record offers "Propose change", which opens the **same** form. On "Submit proposal" the edit is mapped to the existing approval request types (`lib/recordProposalPlan.ts`): `mpa/update` for record fields, `mpa_component/update` and `mpa_component/create` for components, and `mpa_boundary/update` for the Staff user's own boundary draft. It is never an `mpa/create`. Nothing changes until an Admin approves (Section 8).
- **Partial or uncertain submission:** a client-side ledger (`lib/recordProposalSubmission.ts`) records which requests were sent; after a failure the button becomes "Retry remaining" and does not resend accepted parts. If a failure leaves it unclear whether a request was stored, it is compared by content with the Staff user's visible requests; anything short of one exact match is reported as uncertain, not assumed.
- **Boundaries in edit mode:** the full-record scope shows each existing component's coordinates. Changing an existing component's geometry is allowed only when the user ticks "Treat coordinate, provenance, or declared-area edits as a data-entry correction to the current version"; legal boundary changes use the boundary revision action (6.4). The form never applies a geometry directly: an Administrator's correction is saved as a boundary **Draft** (an existing draft is updated); a Staff correction becomes the Staff user's own draft submitted as `mpa_boundary/update`, refused for legacy geometry, while another boundary for the component awaits review, or while another user's draft exists. A new component is proposed without a boundary.
- **Lifecycle:** no retire/reactivate in the form (POL-06, 6.2). The form can't be closed while it is submitting.

**Coordinate entry (new records, and corrections in edit mode as above):**
- **Coordinate formats:**
  - Decimal Degrees (DD)
  - Degrees Minutes Seconds (DMS)
  - Degrees Decimal Minutes (DDM)
  - UTM / Projected Coordinates (**accepted only as WGS84 UTM Zone 51N, EPSG:32651**, northern hemisphere; converted with proj4)
  - "Other / As Written in Source": keeps the source text and creates **no geometry**
- **Range checks:** DMS minutes 0–59 and seconds below 60; DDM decimal minutes below 60.
- **Polygon construction:** at least **3 valid points** are needed. Each component becomes **one closed outer ring with no holes** (closed automatically), and an area preview is shown.
- **Saving (Admin):** `POST /manual-mpa-entries/` creates, in one transaction, the MPA, its legal basis (ordinance, dates, MPA link, rules) and its components. Boundaries are saved as **Drafts** unless the Admin marks them to apply immediately, in which case they become Current and Verified.
- **Saving (Staff):** the same payload is submitted for approval. If approved, the boundaries become **unpublished Drafts**.
- **Required and optional parts:** an MPA name, a legal basis (ordinance number, title and issuing body) and at least one component with a name and role are required. Coordinates are optional: a component without them is saved without a boundary and is not published. Activity rules and icons are optional.
- **Date established (`cc71d75`; deployed; developer-confirmed):** optional in create, edit and view modes; view shows "Not recorded" when blank. It is sent as the MPA's `date_established` for both Admin registration and Staff `mpa:create` proposals, and Admin review shows it. It belongs to the MPA record, not to an ordinance. MEAT submission still requires it (Section 11.4).
- **No future establishment date (POL-05, `71957b5`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15):**
  - Valid: a past date, today, or blank. A **future** date is refused by the server (`mpa_date_established_future`) for Admin direct edits, the API and Staff proposals.
  - **"Today" is the Asia/Manila calendar date:** the backend uses `timezone.localdate()` with `TIME_ZONE = "Asia/Manila"`; the form uses the same calendar date (`manilaTodayIso()`, `lib/establishmentDate.ts`) whatever the browser's time zone, limits the date picker to it and shows the error beside the field.
  - Only a new or changed value is checked: a record that already holds a later date keeps it on unrelated edits.
  - A pending Staff proposal is **checked again at approval**, with no exception for proposals submitted before the rule (unlike POL-01). Both decisions were developer-accepted.
  - A partly typed date is treated as invalid, not as blank.
- **Legal-basis dates (`6010d63`; deployed; developer-confirmed):** Enacted and Effectivity dates are optional inputs and are stored with a new ordinance. If the entry reuses an existing ordinance, its recorded dates are kept: a different or newly supplied date is refused, never overwritten or filled in.
- **Guided validation (`471537d`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15):** "Save MPA Record" and "Send to Admin" stay clickable. A blocked save marks every invalid field, shows its message beside it, scrolls to and focuses the first one, keeps all entries and sends nothing (Section 15). The general required-field warning appears only after a save attempt.
- **Duplicate-submission protection (`297d88f`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15):** while a save or proposal is pending, the action shows "Saving…" or "Sending…" and is disabled, and repeated clicks in the same instant send only one request. After success or failure the action is available again; entries are kept and a failed request can be retried.

### 6.4 Revising existing boundaries (`BackendBoundaryDraftDialog`)
- **Input:** the revised boundary is **pasted as GeoJSON text** (Polygon or MultiPolygon; holes are kept). Typed coordinates are available when creating a new MPA record and, as a data-entry correction of the current entry, in the record form's edit mode (6.3); a legal boundary revision uses this dialog.
- **Optional fields:** source ordinance, effective date, declared area (labelled as "declared metadata, not GIS-calculated area").
- **Actions:**
  - "Save Draft": by the author or an Admin.
  - "Submit for Approval": Staff; the version becomes Pending.
  - "Apply Boundary": Admin; the version becomes Current and Verified.

### 6.5 Validation (`domain/services/spatial.py`, `boundary_versions.py`)
- **Geometry:** MultiPolygon, SRID 4326, valid, finite coordinates within range, rings closed, at most 50,000 vertices.
- **Containment:** a child component must lie inside its active parent. Touching the edge is allowed, and up to 0.0001 ha outside is tolerated. A parent revision must still contain its active children.
- **When checks run:** at draft save, draft edit, submission and Admin application, and again at approval.

### 6.6 Boundary version lifecycle (FC-13)
- **Transitions:**
  - Draft → Pending (submit) or → Current (Admin applies)
  - Pending → Current (Admin approves) or → Rejected (Admin rejects)
  - Current → Historical (when a newer version becomes Current)
  - An Admin can also apply a new boundary directly, so it becomes Current without passing through Draft.
- **Verification status:**
  - Draft and Pending: not set
  - Current: Verified
  - Rejected: Rejected
  - Historical: unchanged from when it was Current
- **Effect of rejection:** the existing Current version is kept unchanged.
- **Not available:** a Draft can't be discarded. The code allows Draft → Rejected in principle, but no runtime path uses it.

### 6.7 Areas
- **Declared area** (`declared_area_ha` on the MPA, the boundary version or the ordinance): the legal value, entered by hand from the ordinance.
- **Calculated area:** `ST_Area(geometry::geography)/10000` hectares (PostGIS, WGS84 ellipsoid). It **never overwrites** declared values.
  - **One authority for saved geometry.** Every area of a saved boundary, on every surface (public map, View Map, Map Editor, MPA Record, approvals, Reports and exports, Research API), is this PostGIS value, computed on read by the backend on exactly the geometry it returns. Responses carry it as `calculated_area_ha` (boundary details, approval target boundary, each public component) and `calculated_extent {area_ha, complete, boundary_version_ids}` (operational MPA responses). Nothing is stored: no migration, no area column, no change to any geometry.
  - **Bound to its geometry.** The client shows a server value only beside the geometry (or, for an extent, the exact set of current versions) it measured. Once a geometry is edited, or the displayed selection differs (pending/draft display, a stale extent), the value is dropped; saved geometry without a matching server value shows "not available", never an estimate.
  - **Estimated area.** Only unsaved or hypothetical geometry (drawing, an unsaved edit, a proposal preview, a mixed Admin display) gets a client estimate, always labelled "Estimated … (not saved)". It uses proj4 (Lambert azimuthal equal-area on WGS84, centred per polygon). Validated against PostGIS on 37 reference shapes: worst relative error 7.7e-6; accepted tolerance max(1e-5 relative, 1e-6 ha) for polygons up to 51 km across between 4°N and 14°N. Outside that range the estimate carries an "approximate" note; above 110 km or across the antimeridian no estimate is shown.
  - **Three distinct figures:** declared (legal, entered), calculated (PostGIS, saved geometry) and estimated (proj4, unsaved geometry). Display precision is 3 decimals; full precision is kept internally.
  - **Accepted limitations (2026-12-16 release):** per-version areas in the Map Editor's legacy history list are covered by unit tests only (that card is not rendered for backend records; version areas are browser-verified through the MPA Record). `MapEditor.historical.test.ts` still times out at line 675 (pre-existing), which also masks a later step (line 801) whose mocks do not yet supply `calculated_area_ha`. Pre-existing failures, unchanged by this work: backend 4 (ecosystem command validation, field-incident lifecycle, Phase 2B proposal round trip, MEAT staff lifecycle projection); frontend unit 13 (`authority` 4, `identity` 2, `researchClients` 2, `researchRequests` 2, `welcomeSession` 1, `LogoutConfirmDialog` 1, `ManualMpaEntryForm` 1).
  - **Whole-MPA declared area in Reports (implemented 2026-12-17, `144b739`; deployed, desktop acceptance developer-confirmed 2026-12-19):** Analytics & Reports (table, Details dialog, CSV, PDF and print) shows only the MPA record's officially recorded `declared_area_ha`, and "Not recorded" when there is none. Earlier it fell back to the sum of the components' declared areas, presented unlabelled as the MPA's declared area; that fallback is removed (`declaredMpaAreaHa` in `src/app/lib/dashboardReportSelectors.ts`). Component declared areas remain per boundary version and are never summed into a whole-MPA declaration. Frontend-only; no record changed.
- **MPA extent:** the union of **top-level** components only, so children don't inflate it. If any active top-level component lacks usable geometry, the extent area is `None`; a partial total is never shown.

### 6.8 Publication rules
- **Public map** (`domain/services/publication.py`):
  - The MPA must be active and not archived; components must be active.
  - For each component, use the Current version if its verification is Verified **or unknown (legacy NULL)** and its geometry is valid. Otherwise use the latest eligible Historical version. The legacy `component.boundary` column (labelled "legacy") is used **only when the component has no boundary version at all**; a component whose versions are all ineligible has no public boundary.
  - Every active top-level component must resolve, or the MPA isn't published.
  - Pending and rejected versions are never shown.
- **Researcher spatial API (stricter):** only Current **and** Verified versions with valid geometry. No legacy, historical or unknown-verification fallback.

### 6.9 View Map (`/dashboard/map`, `pages/AuthenticatedMap.tsx`; Admin and Staff, read-only)
- **List and search:** active, non-archived MPAs, including those not eligible for the public map. The count can therefore be higher than the public one.
- **Details:** MPA information, components and boundary versions, ordinance rules with titles, descriptions, scope and pictograms, and legal relationships.
- **Map tools:** the shared colour-mode selector (below), approved-incident layer, basemap (Street / Satellite), Fit all, name labels, and "Edit map" (opens the Map Editor).
- **Shared map interface (POL-02, `9d7e51e`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15).** The public map, View Map and the Map Editor (Administrator and Staff) share one MPA list, search field, selected-MPA header, legend, colour-mode selector and colour state (`components/spatial/`). Specialized maps (ordinance preview, incident maps) are unchanged. **Colour modes** ("Map colours"):

  | Mode | Colours by | Notes |
  |---|---|---|
  | **Component Type** (default) | Each spatial component's stored `component_type`: seven types (Marine Sanctuary, Fish Sanctuary, Reserve, Reef, Zone, Buffer Zone, Island), each with a colour and a glyph beside its name; plus "Unrecognized type" and "Type not recorded (whole-MPA boundary)" when present | Parents that have children are drawn with a reduced fill. Colours are cartographic only, not a legal permission or an effectiveness result. Colour is never the only cue |
  | **MPA Classification** | The whole-MPA `mpa_type` (POL-01, 6.1) | The legend lists the two adopted classes always, and earlier, legacy or unclassified values only when present, separately marked |
  | **Management Effectiveness** | The latest Reviewed MEAT result (unchanged logic, Section 11.5) | Shown only after its data has loaded; otherwise the map stays on the previous mode |

  Accepted presentation limitation: the Buffer Zone colour (`#facc15`) has weak contrast on the Street basemap (developer-accepted).
- **Management Effectiveness of a selected MPA (`aa41997`, `5721f92`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15):** shows the backend's latest Reviewed MEAT result (level, rating, total score and, if public date display is on, the evaluation date), the same for Admin and Staff. The data comes from the **public** latest-reviewed projection, read once for every selection. A Reviewed assessment without a calculable result reads "not calculable". Loading, a failed load and absence are worded differently.
- **Limitations:**
  - the ordinance section follows `publicMap.showOrdinanceInformation`, so turning that setting off hides it here too;
  - because the effectiveness item uses the public projection, an active MPA that is **not publicly listed** shows no result here ("No published reviewed assessment…"), and the evaluation date is hidden when public date display is off. Admins see such results in Management Effectiveness and in Analytics & Reports.
  - the same applies to the **Management Effectiveness colour mode in View Map and the Map Editor** (POL-02): it covers publicly listed MPAs only. The signed-in maps' legend says so, so "no reviewed assessment" and "not publicly disclosed" stay distinguishable (developer-accepted; deferred).
- **Corrected (historical):** before `aa41997` this text always said that no reviewed assessment was available, because its list was never filled.

---

## 7. Ordinance and Legal Information Management

### 7.1 Manual processing
Ordinances are **reviewed and entered by hand** by Admin or Staff users from the city ordinance documents. The system **does not extract text, interpret legal meaning, or OCR documents**. Sources are recorded as **text references** ("Source / Legal Reference"); no document upload exists.

### 7.2 Ordinances page (`pages/BackendOrdinances.tsx`, `components/OrdinanceRecordEditor.tsx`, `domain/services/ordinance_commands.py`)
- **Register:** "Register Ordinance" (Admin, direct) or "Propose Ordinance" (Staff, `ordinance:create`).
  - Fields: Ordinance Number, Title, Issuing Body (required); Enacted and Effectivity dates (optional inputs); Source / Legal Reference; linked MPAs. Recorded Adoption and Approval dates, including the historical role names `adopted`, `approved` and `mayor_approved`, are shown separately and never merged (`6010d63`; deployed; developer-confirmed).
  - Each selected or linked MPA shows its own Date established (read-only). Admins can open "Edit MPA metadata", and Staff "Propose MPA metadata change", for that MPA; that write is separate from the ordinance write (`cc71d75`; deployed; developer-confirmed). Since POL-03 (`49b08cc`) these open the shared MPA record form in its metadata scope (6.3), with the same POL-01 classification and POL-05 date rules.
  - Rule groups: Permitted activity, Prohibited activity, Restriction / condition, Offense / violation, plus penalties (amount ≥ 0, 3-letter currency).
  - Rule scope: Entire MPA or one exact component.
  - Activity icon: one of 14 bundled pictograms or a custom icon from the Icon Library (7.4), or none.
- **Correct:** changes the stored record of the same instrument. A reason and a source reference are required.
  - **Legal-date correction integrity (`6010d63`; deployed; developer-confirmed; `domain/services/legal_date_integrity.py`):** Enacted and Effectivity can be corrected; Adoption and Approval stay read-only. When either date changes, the server compares the legal outcome before and after the correction for every affected MPA and ordinance, today and on every future legal-event date in scope:
    - **refused, and no confirmation can override it:** a relationship effective date that newly falls (or falls further) before its target's effectivity date, or enactment date if no effectivity is recorded; a legal outcome that becomes ambiguous; more than 200 event dates to assess ("not assessable");
    - **confirmation required:** a valid correction that changes an MPA's legal state or governing ordinance, an ordinance's legal effect, makes a date floor unknown, or moves effectivity across today. The user sees the assessed impact and confirms that exact change ("Confirm and save the correction"); any different change or impact needs a new confirmation;
    - unchanged or reduced historical problems are not blocked, and historical relationships are never rewritten.
  - The same rules apply to Admin direct corrections and Staff proposals. Staff confirm when submitting; at approval the assessment runs again and only the reviewer's own confirmation counts (Section 8.2).
- **Amend, replace, repeal:** each creates **a new instrument plus a relationship** to the target. The target must share an MPA and must not already be replaced or repealed. The relationship's effective date may not be earlier than the target's effectivity date (or enactment date, if no effectivity is recorded); since `6010d63` this applies to Admin direct actions as well as Staff proposals. The new instrument's own dates are separate from the relationship's effective date. Staff submit `ordinance:amend|replace|repeal`.
- **Other confirmations:** an ordinance number already used by an active ordinance needs confirmation that the instrument is legally distinct.
- **Legal effect:** derived from relationships and dates (`domain/selectors/legal.py`); the page shows badges such as "Amended", "Repealed", "Change scheduled" and "Ambiguous". Staff-provided citations are recorded as unverified.
- **Delete (Admin):**
  1. Choose a reason (erroneous, test, duplicate), optionally a duplicate to merge into, and enter your current password.
  2. Deletion is blocked if the record has dependents.
  3. From the block, a **force delete** (password required) removes the record and its links; a snapshot is kept in the audit log.

### 7.3 Limitations
- **Retire/reactivate an ordinance:** backend endpoints exist, but no routed screen offers them.
- **Ordinance sections:** stored in the backend only; dormant in the interface (Section 5.3).
- **Bundled pictograms:** all 14 are Prohibited icons. An Allowed icon exists only if an Admin adds one (7.4).
- **Public map:** shows applicable ordinance information through `GET /api/v1/public/mpas/<id>/ordinance/` (Section 14). Verified (local); verified (production, anonymous) 2026-11-29; developer-confirmed visually.
- **Pictograms:** the ordinance dialog, the Admin map and the public map share `components/ds/ActivityIcon.tsx`. A missing or unknown icon key shows no image. Verified (local); developer-confirmed visually 2026-11-29.

### 7.4 Activity Icon Management

**Status:** implemented; verified (local); **deployed 2026-12-01**. What was confirmed in production is listed at the end.

**Purpose.** A pictogram helps people recognize an allowed or prohibited activity at a glance. Until 2026-11-01, custom icons were kept in the browser of one device. When browser storage was retired, they had no replacement, so only the 14 bundled pictograms remained, all of them Prohibited. Activity Icon Management restores custom icons with central, persistent storage, so every user and device sees the same library.

**Bundled and custom icons**

| | Bundled | Custom |
|---|---|---|
| Source | 14 PNG files shipped with the frontend | Uploaded by an Admin, stored in PostgreSQL |
| Category | Prohibited only | Allowed or Prohibited |
| Value in a rule (`icon_key`) | File name | `custom:<identifier>` |
| Can be edited, archived or deleted | No | Yes, within the rules below |

File names and identifiers are never shown to users. Older free-text values stay valid and show no image.

**Where it is opened.** Admins: the icon picker in the MPA record form or the ordinance editor → **Icon Library**. It has search and the filters All, Allowed, Prohibited and Archived.

**What each role can do**

| Action | Admin | Staff | Public User / Researcher |
|---|:-:|:-:|:-:|
| See the library | All icons | Active icons, in the picker | — |
| Choose an icon for a rule | ✓ | ✓, in a proposal | — |
| Add, rename, change category, archive, restore, delete | ✓ | — (403) | — |
| See pictograms on public rules | ✓ | ✓ | Public User: ✓ |

Anonymous and restricted sessions get 401 from the library. Research tokens give no access to it.

**Image processing**
1. **Browser:** accepts PNG, JPEG or WebP, up to 5 MB and 4096 × 4096 pixels. It refuses SVG, GIF, animated and fully transparent images. It fits the picture inside 256 × 256 without stretching, cropping or enlarging, keeps transparency, and converts it to PNG.
2. **Server:** accepts only one still PNG of at most 300 KB and 256 × 256, sent inside JSON. Pillow decodes every pixel and a new PNG is built from the pixels, so metadata is not kept. The original file is not stored.

**Limits:** 200 custom icons, archived ones included; names up to 80 characters; name (ignoring case) and image unique within a category; 30 changes per minute per user.

**Operations**

| Operation | Rule |
|---|---|
| Add | New identifier; starts active |
| Rename | Always possible; every rule keeps its icon |
| Change category | Only if no rule and no pending proposal uses the icon |
| Archive | Hidden from the picker. Existing rules keep showing it |
| Restore | Can be chosen again |
| Delete | Permanent. Only if no rule and no pending proposal uses it |
| Replace the image | **Not available.** Stored images never change |

**Intended replacement workflow:** add the new icon → reassign the rules through a normal correction or proposal → archive the old icon. Nothing is reassigned automatically.

**Assignment rules (server)**
- Allowed icons only on permitted activities, Prohibited icons only on prohibited activities, no custom icon on other rule types.
- A **new** assignment needs an active icon. An unchanged icon is not checked again, so an archived icon never blocks an unrelated edit.
- Rules of an amendment, replacement or repeal are new assignments. Those forms start with no rules, so nothing is copied.
- Removing an icon means choosing **No icon** and saving.

**Proposals and approval.** A proposal is checked when it is submitted and again when it is approved. While it is pending, its icon can't be deleted or change category. The review shows the current and proposed icons with their names. Approval is refused, with the reason, if the icon was archived meanwhile. Rejection changes nothing and releases the icon.

**Integrity.** Row locks order simultaneous work; a foreign key is the final safeguard. Creating, updating, archiving, restoring and deleting are audited, without image bytes.

**Public image.** `GET /api/v1/public/activity-icons/<id>/image/` returns only the PNG: no list, name or metadata. **Anyone with the direct address can open it, whatever the ordinance disclosure setting, and a browser may keep it for a day, even after deletion.** The form warns that images may be public.

**Shown in:** MPA record (view, edit, new entry), ordinance editor and details, legal operations, approval review, View Map (Admin and Staff), public map. The Researcher API does not provide icons.

**Schema (migration 019)**

| Object | Content |
|---|---|
| `activity_icons` | `activity_icon_id` uuid PK; `name` varchar(80); `category` `allowed`/`prohibited`; `image` bytea (67 B to 300 KB, PNG signature); `image_sha256` char(64), checked against the bytes; `width`, `height` 1 to 256; `is_active`; `created_by` → `users` (SET NULL); `created_at`; `updated_at` |
| Unique indexes | (`category`, `lower(name)`) and (`category`, `image_sha256`) |
| `ordinance_rules.custom_icon_id` | Generated from `icon_key`; FK → `activity_icons` ON DELETE RESTRICT; partial index; NULL for bundled, older and empty values. Not a Django field, so proposal snapshots do not change |
| `ordinance_rules_custom_icon_format_chk` | A value starting with `custom:` must be well formed |
| Triggers | `trg_activity_icons_guard` (immutable image; category of a referenced icon), `trg_activity_icons_capacity` (200), `trg_activity_icons_updated_at` |

**What is confirmed, and how**

| Behaviour | Production (developer-confirmed) | Local tests |
|---|:-:|:-:|
| Upload of a 256 × 256 PNG, creation and storage | ✓ | ✓ |
| Editing the details of a custom icon | ✓ | ✓ |
| Archiving | ✓ | ✓ |
| Bundled icons can't be deleted | ✓ | ✓ |
| Library refuses an anonymous request (401); unknown image gives 404 | ✓ | ✓ |
| JPEG and WebP conversion; refused files | Not checked | ✓ |
| Restoration | Not checked | ✓ |
| Deletion of an unused icon; refusal for a used one | Not checked | ✓ |
| Persistence after an API restart | Not checked | ✓ |
| Staff restrictions | Not checked | ✓ |
| Assignment to an ordinance rule | Not checked | ✓ |
| Proposal and approval | Not checked | ✓ |
| Pictogram on the public map, View Map and MPA record | Not checked | ✓ |

**Known limits:** Firefox decodes the readable part of a damaged PNG instead of refusing it; the preview shows what will be stored, and the server still validates it. A component that no longer exists, or an unavailable related ordinance, is still described with its record id.

---

## 8. Administrative Approval and Notifications

### 8.1 Proposal operations (`domain/services/approvals/`)
- **Request types:**
  - `mpa`: create, update, archive, reactivate
  - `mpa_component`: create, update, retire, reactivate
  - `mpa_boundary`: update
  - `ordinance`: create, update, amend, replace, repeal
- **Submission (`POST /approvals/`):**
  1. The proposal is validated without saving anything (dry run), including any activity icon (7.4).
  2. A duplicate pending action for the same record is refused.
  3. The request is saved as **Pending** with a snapshot of the current record.
  4. All active Admins are notified.
- **Client-side confirmations:** "Possible duplicate MPA", "This is a legally distinct instrument", a justification and source for changes to the declared area.
- **Staff record edits (POL-03):** one Staff edit of an MPA record can produce several of the requests above (`mpa/update`, `mpa_component/update`, `mpa_component/create`, own-draft `mpa_boundary/update`); each is a separate Pending request reviewed on its own (6.3). The boundary submission carries no reason, and the form says so.
- **Rules re-checked at approval (Section 8.2):** the POL-01 classification rule (except for proposals pending before the policy) and the POL-05 no-future-date rule (no exception).

### 8.2 Review (`pages/AdminApprovals.tsx`)
- **Approve:**
  1. The reviewer is reloaded (must be an active Admin) and the records are locked.
  2. The current record is compared with the submission snapshot (`ensure_not_stale`) and the proposal is validated again. If either fails, the reviewer sees "This proposal is outdated" or "This proposal no longer passes validation", with the option "Reject as outdated".
  3. If the change would remove an MPA from the public map, it is refused unless the Admin acknowledges that.
  4. For an ordinance correction that changes Enacted or Effectivity, the legal-date assessment runs again against the current records. A conflict refuses the approval. A change in legal standing is refused until the reviewer confirms the assessed impact; the requester's confirmation from submission is never reused (`6010d63`; deployed; developer-confirmed). A refused approval leaves the request Pending.
  5. The change is applied, the request marked Approved, and the audit entry and notification written, all in **one transaction**.
- **Reject:** a reason is required. A proposed boundary becomes Rejected.
- **Resubmitting:** there is no "resubmit"; a new request is required. Requests can't be cancelled.

### 8.3 Notifications and audit
- **Notifications:** in-app only (`notifications`). They cover approval submissions and decisions, MEAT and incident workflow events, account events, authority revocation and research requests. The Notifications page has a "Request tracking" tab for Staff.
- **Email:** used only for login and verification codes, authority enrollment codes, and research claim and rejection notices.
- **Audit:** every write service records an audit row; credentials are never recorded. Audit Logs (Admin) shows them read-only with filters and a detail sheet.

---

## 9. Field Incident Reporting

- **New Field Incident header:** the back button sits inside the page-header band, aligned with the form, with a clear gap above it. Verified (local); developer-confirmed visually 2026-11-29.
- **Calendar icon (corrected by POL-04, `71957b5`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15):** the native calendar icon of "Occurred at (if known)" used to be black on the dark input. All native date and time inputs now follow the theme, so the icon is visible in Dark and Light (Section 15).

**Sources:** `pages/FieldIncidentLog.tsx` (Staff), `pages/FieldIncidentManagement.tsx` (Admin and Staff), `domain/services/incidents.py`.

- **Preparing a report:** "New Field Incident" asks for:
  - affected MPA;
  - report source (Staff observation, Witness report, Patrol report, Phone or radio, Barangay or agency referral, Other);
  - severity and operational priority;
  - occurred at;
  - location certainty (Exact, Approximate, Unknown), with optional latitude/longitude or "Choose point on map", and a location description;
  - narrative, immediate action, "Immediate response is required";
  - internal evidence and notes.
- **Drafts:** "Save draft" can be done repeatedly. Only the reporter can edit, and only while the report is Draft or Returned.
- **Submit:** requires complete details and an active MPA. Exact location needs both coordinates; approximate location needs a description. The report becomes **Pending Review** and Admins are notified.
  - **Order of checks (`471537d`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15):** "Submit for review" first checks the submission requirements in the browser (`lib/incidentFormValidation.ts`, which mirrors the server's rules). If any is missing, nothing is saved or sent; each missing field is marked and the first is focused. Otherwise the draft is saved and then submitted, and the server checks everything again, including whether the MPA is still active (the browser cannot check that).
  - "Save draft" still accepts an incomplete report; only a half-entered latitude/longitude pair blocks it.
- **Admin review:**
  - "Approve report": review status Approved, operational status **Open**.
  - "Return to Staff": feedback is required; the reporter revises and resubmits.
- **Operational status (approved reports only):**
  - Staff: Open ↔ Investigating; Investigating → Resolved; Resolved → Investigating or Open.
  - Admin only: **Archived** (final).
- **Rule-based analysis:** a keyword-based classification, recomputed on every draft save. It produces a summary, recommended action, suggested severity and priority, and risk factors (e.g. cyanide, dynamite, trawling, oil spill, coral) and is shown as "Rule-based operational assessment". It is **not machine learning or AI**.
- **Public restrictions:** only approved, non-archived incidents appear, as per-MPA summaries. The location is shown as a general area, with dates only and **no coordinates or reporter identity** (`PublicIncidentReadSerializer`).
- **Researcher restrictions:** only **anonymous yearly aggregates** per MPA. Severity and resolution breakdowns are suppressed when a group has fewer than 5 incidents. No raw-incident access exists.

---

## 10. Ecosystem Information Management

**Sources:** `pages/EcosystemInventory.tsx`, `domain/services/ecosystems.py`, migration 013.

- **Record kinds:**
  - **Baseline:** declared or inventory coverage.
  - **Monitoring:** a dated observation; the observation date is required.
  - Legacy records may have no kind.
- **Fields:** MPA, ecosystem type (e.g. Mangrove, Seagrass, Coral reef), area value and unit, observation date, status (free text), source reference, notes.
- **Who can write:** **Admins only**; Staff can view. Records of archived MPAs can't be changed.
- **Verify:** release checks require a supported kind, area recorded in **hectares**, provenance (a source), a date for monitoring records, and a status that is **not `SIMULATED`**. Only one verified baseline is allowed per MPA and ecosystem type.
  - A verified record **can't be edited** (database trigger) until it is returned with "Return to unreviewed".
- **Research eligibility:** only verified records are released through the Researcher API.
- **Limitations:** values are entered manually; there is no environmental sensing. The **public map does not show ecosystem values**: the public projection has none, so the section reads "Ecosystem coverage is not published on this map." (deployed 2026-11-29; text confirmed in the production bundle).

---

## 11. MPA MEAT Assessment

**Sources:** `domain/services/meat.py` (the scoring authority and lifecycle service), `src/app/lib/meatAssessment.ts` (browser preview), `pages/ManagementEffectiveness.tsx`, `components/MeatLifecycleDialog.tsx`, migrations 005 and 020.

### 11.1 Instrument and catalog
- **Instrument:** the **MPA MEAT 2011** tool ("MPA MEAT Assessments (2011 Tool)").
- **Catalog:** a fixed set of **48 items**, seeded by migration 005, which refuses to run if the data doesn't match.
- **Item fields:** `item_code` (e.g. `1.2.1`), `level_number` (1–4), `section_code`, `title`, `guide_question`, `verification_guidance` (shown as "Example means of verification"), `max_points` (**1 or 3**), `is_threshold`, `sequence_number`.

| Level | Items | Maximum points | Threshold items |
|---|---|---|---|
| 1 | 17 | 27 | 5 |
| 2 | 9 | 15 | 3 |
| 3 | 11 | 21 | 5 |
| 4 | 11 | 21 | 5 |
| **Total** | **48** | **84** | **18** |

### 11.2 Responses
- **Points:** each response stores `actual_points`, which must be **0 or the item's maximum** (no partial credit), plus remarks. An item left unanswered counts as 0 in calculations.
- **Submission:** all 48 items must be answered.

### 11.3 Calculation (performed when read; never stored)
- **Score:** points are summed per level, and the total cumulative score is the sum of all levels.
- **MPA age:** whole years between the MPA's `date_established` and the assessment date. Submission requires an establishment date.
- **Management Level** is achieved cumulatively: each level requires the previous one.

| Management Level | Cumulative score required | Minimum MPA age | Threshold items |
|---|---|---|---|
| Established (Level 1) | Level 1 score ≥ **20** | ≥ **1** year | All Level 1 threshold items at full points |
| Strengthened (Level 2) | Level 1+2 ≥ **31** | ≥ **3** years | All Level 2 threshold items at full points |
| Sustained (Level 3) | Level 1+2+3 ≥ **47** | ≥ **5** years | All Level 3 threshold items at full points |
| Institutionalized (Level 4) | Total ≥ **63** | ≥ **7** years | All Level 4 threshold items at full points |
| Under Establishment | Level 1 not achieved | — | — |

**Overall rating** (from the total cumulative score):

| Total | Rating |
|---|---|
| < 24 | Fair |
| exactly 24 | **"Unresolved (24)"** (the reference bands meet at 24, so the code labels it unresolved rather than choosing a band) |
| 25–39 | Good |
| 40–61 | Very Good |
| ≥ 62 | Excellent |

**Management focus scores:** actual and maximum points and a percentage for nine focus areas, using fixed item lists: management-plan, management-body, legal-instrument, community-participation, financing, IEC, enforcement, monitoring-evaluation and site-development (`MEAT_FOCUS_ITEM_CODES`).

### 11.4 Workflow
1. Staff use "New Assessment" (active MPA, evaluation date, evaluator name, organization and role). Only Staff can create assessments.
2. Staff answer the items. The browser shows a live preview of progress, overall rating, management level, threshold status and age eligibility.
3. "Save Draft": allowed for the owner while the assessment is Draft or Returned.
4. "Submit Assessment" → "Confirm and Submit". The server checks that all 48 items are answered, an establishment date exists, and a result can be calculated. The assessment becomes **Submitted**, editing locks, and Admins are notified.
5. Admin "Review":
   - **Return** (reason required): status **Returned**, Staff notified; Staff revise and resubmit.
   - **Mark Reviewed** (checked again on the server): status **Reviewed**, reviewer recorded.
6. All assessments are kept as history. There is no deletion; an Administrator can make an assessment Inactive instead (11.7).

### 11.5 Where results appear
- **Public map:** the **latest active Reviewed assessment per MPA** (by assessment date, then review time, then identifier; 11.7), shown as an effectiveness summary and used for "Effectiveness" map colouring.
  - **Eligibility (`aa41997`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15):** the public endpoints return a result only for MPAs that are active, not archived, not deleted **and** publicly listed by the public MPA projection. Before this change the endpoints did not check publication, although the map itself showed only published MPAs.
  - **Assessment-date disclosure (`5721f92`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15):** System Settings "Show date metadata in public effectiveness views" (`effectiveness.showAssessmentDates`, on by default) is read on every request. When it is off, the evaluation date **and** the result's age in years are withheld (the age, together with the public establishment date, would reveal the evaluation date). Everything else is unchanged.
  - **States shown:** a result; "A reviewed assessment exists, but its result is currently unavailable" (Reviewed but not calculable); "No reviewed effectiveness assessment available"; and a separate message when the results cannot be loaded.
- **View Map and Map Editor (Admin and Staff):** the same public projection, so the same eligibility and date rules, both for View Map's selected-MPA item and for the Management Effectiveness colour mode of both maps (Section 6.9).
- **Researcher API:** **all active** Reviewed assessments that pass integrity checks (48 responses and an establishment date), without evaluator or reviewer identities. Unchanged by the public eligibility and date setting.
- **Analytics & Reports (Admin; `1aae6b3`; deployed; developer-confirmed):** every active Reviewed assessment from the authenticated list (the active filter is part of the uncommitted lifecycle work, 11.7), with the backend-calculated result and its dates (Section 16).
- **Management Effectiveness pages:** the authenticated records, with dates; an Active / Inactive / All filter (default Active) once the lifecycle work is accepted (11.7).
- **Score presentation:** the total cumulative score has a maximum of **84** (48 items; Section 11.1). The public summary and the assessment results page show it as "N / 84"; Analytics & Reports shows "total score N" without a denominator. **63** is the minimum total score for Level 4 (Institutionalized), not the maximum score; reaching it does not by itself give Level 4, which also needs Level 3, all Level 4 threshold items at full points and an MPA age of at least 7 years (Section 11.3).

### 11.6 Differences from the paper instrument (implementation notes)
- The result is recalculated from the MPA's **current** `date_established`; it isn't a snapshot taken at assessment time.
- The 24-point boundary case is shown as "Unresolved (24)".
- The legacy 0–100 colour bands in `lib/effectivenessStorage.ts` (Good/Moderate/Needs Attention/Critical) come from an earlier version and are **not** the MEAT rating.
- Whether this digital mapping exactly matches the official MEAT 2011 guidebook has not been checked against the guidebook. **The research group should confirm it.**

### 11.7 Assessment lifecycle: Active and Inactive (migration 020; committed `ce136c2`; deployed to production 2026-12-15)
**Purpose:** a data-integrity correction. An Administrator can withdraw an assessment that was submitted or reviewed by mistake, duplicated or created for testing, without deleting it.

- **Two separate attributes:** the workflow status (`draft/submitted/returned/reviewed`) and the lifecycle (`active/inactive`). A lifecycle action never changes the workflow status. All existing assessments start Active; none is deactivated automatically.
- **Who:** Administrators only (`IsAdmin`; Staff receive 403). The server re-checks that the Administrator is active inside the transaction.
- **Actions:** **Deactivate Assessment** and **Reactivate Assessment**, allowed in all four workflow statuses. Each needs a reason (trimmed, at most 4,000 characters). The row records the latest action (Administrator, time, reason); every action is written to the audit log with the reason, the previous and new lifecycle and the unchanged workflow status. The submitting Staff member receives an in-app notification.
- **Inactive means read-only history:** editing, saving answers, submission, return and review are refused (409 `meat_assessment_inactive`). Inactive records stay visible to Administrators, and to their Staff owner, with an Inactive badge and a notice showing who changed it, when and why.
- **Reactivation** restores the assessment exactly as it was: same workflow status, no new review. A reactivated Submitted assessment returns to the review queue. The MPA is not re-checked; public visibility still depends on the existing eligibility rules (11.5).
- **Recognized result:** `status = reviewed` **and** `lifecycle_status = active`, plus the existing MPA and integrity rules. This applies to the public endpoints (and so the public map, View Map and Map Editor), the Researcher API, Analytics & Reports and its exports, and the Dashboard figures. If the latest assessment of an MPA is deactivated, the next active Reviewed assessment becomes its result; if none remains, the existing "no reviewed assessment" states appear. A zero score is never shown in its place.
- **Ordering of "latest":** assessment date, then **review time** (`reviewed_at`, an assessment without one sorts last), then identifier. It used to be the last update time, which a deactivate-and-reactivate would have changed. For assessments reviewed through the application the review time equals the old last-update time, so earlier selections do not change (checked on the development database: no reviewed assessment there at the time). The backend and the browser order identically.
- **Database guards (020):** see 5.7. Concurrent actions are serialized by row locks; deactivation and a workflow command on the same assessment cannot both take effect against an Inactive record.
- **Management Effectiveness page:** an Active / Inactive / All filter (server-side, default Active); Deactivate and Reactivate buttons for Administrators in the list and in the assessment view; a confirmation dialog that explains the effects and requires the reason.
- **Caching:** no server cache holds MEAT or research results, so nothing needs to be cleared. Pages already open, and reports already downloaded, keep the older data until they are refreshed or revisited.
- **Deployment:** migration 020, then the backend, then the frontend. An older backend reverted after Inactive assessments exist would count them again as recognized results (`database/migrations/020_meat_assessment_lifecycle_PROCEDURE.md`).

---

## 12. Authentication and Account Security

This section describes the **current** implementation: `1fd7189` (2026-11-28) with the corrections of `80aca17` and `f7984f6` (2026-11-30, Section 12.13). The releases after them did not change authentication on the server; `54bc756` changed only the login screen's agreement presentation (12.2).

> **Superseded design:** the earlier design kept the refresh token in **`sessionStorage`**. Closing a tab, opening a new tab, restarting the browser or relaunching the PWA therefore ended the session, and a page reload during a temporary server failure logged the user out. That design and its behaviour are **historical** and must not be described as current.

### 12.1 Accounts
- **First Admin:** created on the server with `python manage.py create_first_admin`, an interactive terminal command. It refuses if any Admin exists, and the email starts unverified. There is no default account.
- **Other accounts:** created by Admins in User Management (`POST /auth/users/`). Creating an **Admin** account also requires Protected Authority (12.9).
  - Emails are normalized and unique regardless of case.
  - New accounts start with unverified email.
  - An initial password set by an Admin does **not** force a password change; only a reset or emergency recovery does.
- **Password policy** (applies only when a password is set; `identity/password_policy.py`, mirrored in `lib/passwordPolicy.ts`): 8–64 characters, at least one number and one special character, not a common password. No upper/lower-case rule, no expiry, no forced rotation.
- **Password storage:** Django PBKDF2 hashing (1,000,000 iterations in Django 5.2).

### 12.2 Login and email OTP (`identity/views.py`, `identity/services.py`, `pages/Login.tsx`)
1. **Password step:** email and password → `POST /auth/login/`.
   - **Terms and Privacy notice (`54bc756`; deployed; developer-confirmed):** a notice under "Log in" reads "By logging in, you agree to our Terms and Conditions" and links both policies, which can be read before signing in. The earlier "I agree" checkbox was removed; it was only a browser-side gate and was never sent to or stored by the server. **Historical:** before `54bc756` the checkbox had to be ticked before "Log in" was enabled.
   - Wrong credentials, inactive accounts and unknown accounts all get **one generic error**.
   - Throttled to 5 attempts per minute.
2. **Email ownership:** if the email is unverified (always enforced in production), an **email verification code** is sent instead. A successful verification issues **no session**; the user signs in again.
3. **Login OTP:** a 6-digit code is emailed and stored only as a hash.
   - Valid for 300 s, with at most 5 attempts.
   - Resend has a 60 s cooldown and its own throttle; the challenge expires 900 s after it starts.
   - Email-verification codes and login codes are separate purposes and can't be used for each other.
4. **Success:** an access token and a refresh token are issued, and `last_login_at` is recorded.
5. **Forced password change:** if `must_change_password` is set, only reading the own account, changing the password and logging out work until the password is changed (12.13).
6. **Error wording:** if the code is accepted but the account request that follows is refused, the login page now says so instead of reporting a wrong or expired code.

### 12.3 Tokens and lifetimes

| Item | Value | Configuration |
|---|---|---|
| Access token (JWT) | **10 minutes** | `ACCESS_TOKEN_MINUTES` |
| Refresh token / refresh session | **7 days, sliding.** Each rotation issues a new token with a fresh 7 days; there is **no absolute maximum** | `REFRESH_TOKEN_DAYS` |
| Replay grace window | 10 seconds | `REFRESH_REPLAY_GRACE_SECONDS` |
| Signing key | `JWT_SIGNING_KEY` (falls back to `DJANGO_SECRET_KEY`) | Render environment |

### 12.4 Storage (current)
- **Refresh token:** in **`localStorage`**, key `mpa_auth_refresh`. It is persistent and shared by every tab of the browser profile, so a session survives reloads, closed tabs, browser restarts and PWA relaunches.
- **Access token:** **only in each tab's memory**; it is never stored.
- **Welcome flag:** the "authenticated Welcome shown" flag stays per tab, in `sessionStorage`.
- **Migration from `sessionStorage` (one time, key `mpa_auth_storage_v2`):**
  - The first tab loaded after the update may move its old `sessionStorage` token across, but only if no persistent token exists yet.
  - After that, any remaining legacy tokens are discarded, so an old tab can't overwrite a newer login or bring back a logged-out one.
- **Sources:** `api/tokenStore.ts`.

### 12.5 Renewal and cross-tab coordination (`api/client.ts`)
- **Renewal trigger:** when an API call returns **401**, the client refreshes the session once and retries the call. There is no background timer. On page load the saved session is restored the same way.
- **One refresh at a time:** across all tabs of the browser profile, via the **Web Locks API** (lock name `mpa-auth-refresh`). The newest token is read *inside* the lock, so a tab that waited uses the token another tab has just rotated.
- **Another account signed in elsewhere:** a tab never presents a token from a different login; its session ends instead (`SESSION_REPLACED`).
- **Token changed mid-refresh:** if the shared token changes during a refresh (a logout or another login in another tab), the response is thrown away and the session it created is revoked.
- **Browsers without Web Locks:** the refused tab waits briefly for another tab's rotated token and retries once with it. It never triggers replay revocation itself.
- **Cross-tab logout:**
  - The `storage` event tells other tabs when the shared token is removed (logout, expiry, revocation) or replaced by a different login, and those tabs stop using their session.
  - A tab removes the shared token only if it belongs to that tab's own login.

### 12.6 Login-family validation (backend, `identity/authentication.py`)
- **Login family:** all refresh tokens from one login (the first token's `jti` is the family; rotations are `<family>.<random>`).
- **Rule:** an access token **stays valid while its login family still has a live (unrevoked, unexpired) refresh session**. This changed in `1fd7189`: previously the access token was bound to one specific refresh token, so a refresh in one tab cut off every other tab.
- **What ends the login, in every tab:** logout, password change, Admin reset, role or status change, emergency recovery, account removal and replay detection all revoke the family, or all of the user's sessions. The account's current status and role are re-read from the database on every protected request.

### 12.7 Logout and replay
- **Logout:** a confirmation dialog ("Are you sure you want to log out?"). Forced logouts skip it.
  - `POST /auth/logout/` revokes the **whole login family**, even if the presented token was already rotated by another tab.
  - It locks the user record in the same order as rotation, so no live successor token is left behind.
- **Refresh rotation:** a rotated token is always refused. If it is replayed **more than 10 s after rotation**, the whole family is revoked and `refresh_replay_detected` is logged. Inside the window it is only refused, because a retry or a second tab looks the same.

### 12.8 Temporary-failure recovery ("Phase B", commit `52540ff`; `contexts/AuthContext.tsx`, `lib/sessionRestore.ts`, `components/ProtectedRoute.tsx`)
- **Temporary failures** (no connection, 5xx, 429; `isTemporaryApiFailure`) **keep the saved session.** Earlier, any error at page load cleared it.
- **Screen:** "can't reach the server", with **Try again** and **Sign in again**. These options appear only on protected pages. Sign in again removes the saved session from this browser profile only; the server session is not revoked. The text says the sign-in information is saved in this browser (it used to say "in this tab") and doesn't promise that restoration will succeed.
- **Automatic retries:** after 5 s, 15 s, 30 s and 60 s, then only when the user taps Try again or the browser comes back online. A server `Retry-After` is honoured, capped at 5 minutes. Each attempt makes at most one refresh request.
- **No early rendering:** nothing protected is shown until the account is verified.
- **Partial success:** if the refresh succeeded but `/auth/me/` failed, retries repeat only `/auth/me/`, so the token isn't rotated twice.
- **Definitive failures** (refused refresh, revoked session, inactive account, unsupported role, malformed response) still clear the session.

### 12.9 Protected Authority (`identity/authority_*.py`, migration 017)
- **Purpose:** a security review on 2026-11-23 found that any Admin could suspend, demote or promote another Admin without re-authenticating. Protected Authority adds a step-up check for **Admin-to-Admin operations**:
  - creating or promoting an Admin;
  - changing another Admin's role, status or email;
  - resetting another Admin's password;
  - deleting an Admin;
  - Emergency Recover Admin.
- **Not a role:** it is a status held by selected Admins.
- **Check:**
  - the actor is an active holder;
  - the actor enters their password and a fresh, unused **TOTP code** (5 failures lock it for 15 minutes);
  - the authorization is bound to the actor, operation, target and exact change, and expires after **120 s**;
  - the service re-checks it inside the transaction;
  - if the key or holder is missing, everything is refused.
- **Holder protection:** a holder can't be suspended, deactivated, demoted, re-emailed, reset or removed by another Admin while the assignment is active.
- **Enrollment** (Profile → "Finish Protected Authority setup"):
  1. Enter your password.
  2. Enter the code emailed to you.
  3. The authenticator secret is shown once.
  4. Enter an authenticator code before the deadline.
  5. Authority becomes active.

  The secret is stored encrypted with Fernet (`AUTHORITY_TOTP_ENCRYPTION_KEY`).
- **Where each part runs:**
  - **Command line only:** the first holder, via `bootstrap_protected_authority`.
  - **API only (no screens):** nomination, cosign, accept, decline; step-down; revocation by two holders.
  - **Reserved, not implemented:** institutional or break-glass recovery, offline custodians.
- **Safeguard:** the database refuses any commit that would leave zero active holders.

### 12.10 Account management (FC-12)
- **Edit:** display name, email, role, status. You can't change your own role or status, and the last active usable Admin can't be removed.
  - An email change clears verification and ends the account's sessions.
  - Role changes, suspension and deactivation end its sessions. Reactivation does not restore them.
- **Reset password:** Staff targets need no extra check; Admin targets require Protected Authority. The temporary password forces a change at next login, the account's sessions end and the user is notified.
- **Soft removal:** you can't remove yourself; Admin targets require Protected Authority. The account becomes inactive, its password is cleared and its sessions are revoked. History is kept and the email stays reserved (migration 018).
- **Emergency Recover Admin:** requires all of the following:
  - the recovery key (only its hash is stored, in `EMERGENCY_RECOVERY_KEY_HASH`, required for production startup);
  - the actor's password and authenticator code;
  - the target is an active Admin who is not a holder;
  - target confirmation.

  It suspends the target, sets a temporary password shown once, ends the target's sessions, notifies Admins and records a reactivation deadline. Reactivating the account is a separate Edit, allowed only after that deadline.

### 12.11 Authentication throttling
- Login: 5/min
- Refresh: 20/min
- OTP verification and resend: dedicated limits
- Admin password reset, emergency recovery and account deletion: 3/min
- Authority enrollment: 5/hour (code request) and 20/hour (steps)

All throttles refuse with **503** if the shared cache (Redis) is unavailable, so a cache outage never disables them.

### 12.12 Accepted trade-offs and remaining limitations
- **Refresh token in `localStorage`:** any script running on the page can read it, so a cross-site scripting (XSS) flaw could expose it. This was **accepted** to get persistence without new infrastructure.
  - An HttpOnly-cookie design with the API on the same origin was assessed ("Phase C"). The developer **cancelled** it: no additional projects, services or paid upgrades.
  - Mitigations: the Claude Red security assessment found no XSS; access tokens stay in memory; refresh tokens rotate with replay detection; every request is checked on the server.
- **Sliding 7-day window:** an active session can be extended indefinitely.
- **Developer-confirmed in production (2026-11-28):**
  - the `mpa_auth_refresh` key is present in `localStorage`;
  - closing an authenticated tab and reopening the dashboard more than 10 minutes later restores the session without login;
  - opening `/` while authenticated briefly shows the landing page, then redirects to the dashboard.
- **Not yet verified:** the full 7-day duration, every multi-tab production scenario, and PWA persistence on physical devices.

### 12.13 Mandatory password change and account containment (`80aca17`, `f7984f6`; deployed 2026-11-30)

**Status:** deployed on both services. **Developer-confirmed in production:** an Admin resets a Staff password; the Staff user signs in with the temporary password; the password-change page appears; after the change the login page opens; the Staff user signs in with the new password and reaches the Staff dashboard. Everything else in this section is verified locally unless stated otherwise.

**Security purpose.** Administrative password reset is a **containment control** for compromised accounts, particularly Staff accounts. It is not only help with a forgotten password.
- **Cut off the intruder:** the password is replaced, every session of the account is revoked on every device, and a login that is waiting for its code is cancelled. Old access and refresh tokens are refused, so reloading, refreshing or using another tab or device doesn't help. Other accounts are not affected.
- **Let the owner back in:** the temporary password, then the emailed code, then a mandatory password change, then a new login with the new password.
- **After the change:** every session of the account is revoked again, and both earlier passwords are refused.
- **Admin targets:** reset requires Protected Authority. Emergency recovery also suspends the account, which can be reactivated only after a safety deadline.
- **Operational requirement:** deliver the temporary password through a trusted channel, and confirm the owner controls the registered mailbox.

**Defect (resolved).** An affected user (reset Staff, reset Admin, or recovered and reactivated Admin) could not finish signing in. After the code was accepted, the client asked for the account, the server refused, and the client cleared the session and returned to login. The message wrongly blamed the code. Containment worked; legitimate recovery did not.

**Historical cause.** `34f2a92` (2026-11-01) allowed the account read for these accounts. `a237d2f` (2026-11-03, email OTP) removed it and added a test that expected the refusal.

**Correction.** `DomainUserJWTAuthentication.password_change_operations`, exact method and route:

| Operation | Allowed |
|---|---|
| Read own account (`GET /auth/me/`; the same fields login returns) | Yes |
| Change password (`POST /auth/change-password/`) | Yes |
| Log out (`POST /auth/logout/`) | Yes |
| Renew tokens | Unchanged; the new session is still restricted |
| Update own profile and every other management operation | No |
| Public pages and public APIs | As for any Public User |

The role permission classes refuse these accounts independently.

**Completion.** Rejected attempts (wrong current password, policy, confirmation, reuse) keep the user on the screen and signed in. **Log out** is available on the screen, with the usual confirmation. Cancel changes nothing. When the server confirms, the current login is revoked in all its tabs and other independent sessions are unaffected. If the server can't be reached, the login ends in this browser with a notice, and the server session stays valid until it expires or is revoked.

**For the manuscript (FC-01, FC-12):** logout ends one login; password change and administrative reset end all of the account's sessions on all devices.

**Login consistency.** Accepting the login code and issuing the session happen in one database transaction while the account row is locked. Password change, reset, suspension, deactivation, role or email change and emergency recovery lock the same row before ending sessions. Either the change comes first and the login is refused, or the login comes first and its session is ended with the others. Reactivation never restores an ended session. A failed attempt is still counted, and a failure while issuing leaves no session and doesn't spend the code. Source: `verify_login_mfa_challenge`; tests: `test_login_consistency.py`.

**Remaining limitations**
- **Not confirmed in production:** session revocation across devices and tabs, refusal of the previous password, page and API restrictions before the change, rejected attempts, the Log out button, reset of an Admin, emergency recovery, and the concurrent-login cases.
- **Known technical limitation (accepted):** two operations on the same accounts at the same instant can conflict in the database; one is rolled back with an error and leaves no session. The Admin checks the account and repeats it.
- One deliberate weakening (removing the reset's explicit row lock) isn't detected by a test; by code reading it is equivalent, because the update itself locks the row.
- Other endpoints answer 401 to a restricted session, so a future page that calls one would end the session. The current pages don't.

---

## 13. Researcher API

### 13.1 Concepts

| Concept | Meaning | Table |
|---|---|---|
| Request | What a researcher asked for (datasets and records); **grants nothing** | `research_access_requests`, `_items`, `_item_targets` |
| Grant | What an Admin approved; **never wider** than the request | `research_access_grants`, `_grant_items`, `_grant_item_targets` |
| Claim | A one-time secret that converts an approved request into a credential | `research_api_claims` |
| Credential | A `ppcr_<prefix>_<secret>` token belonging to one grant | `research_api_clients` |

Researchers are **API clients**, not users: they have no login, no MFA and no dashboard. They never receive database credentials.

### 13.2 Request and claim (FC-07; pages `/researchers/*`, `/research/claim`)
1. **Request** (`/researchers/request`):
   - Researcher details and purpose.
   - Datasets, each with a target mode:
     - **selected:** "One record" or "Several records";
     - **assisted:** "Let the administrator decide", a description of up to 1,000 characters, optionally with some picks;
     - **all:** "All eligible records".
   - An advisory access duration (1/3/7/14/30 days).
   - Throttled to 5 per hour.
   - The researcher receives a **reference** and a one-time **status code** (`ppcs_…`).
2. **Status** (`/researchers/request-status`): shows Waiting for review, Partly approved, Not approved, Waiting for your confirmation, Ready to claim, Access claimed, and so on.
3. **Admin review** (Research Data Requests), dataset by dataset:
   - Selected requests can be narrowed to a subset.
   - All requests can stay all or be narrowed to explicit records.
   - Assisted requests: the Admin adds matching records (a resolution note is required), which then need the researcher's confirmation.
   - The Admin sets the claim window (1/3/7 days) and the token lifetime, then chooses "Approve and email claim link".
   - Reject: an internal note; the researcher gets a generic email.
   - "Re-issue claim" is available only while the claim is unused.
4. **Claim** (`/research/claim#ppcc_…`): the secret is in the URL fragment, which is never sent to the server.
   - The preview labels records "Selected by you", "Matched by an administrator" or "Chosen by an administrator".
   - If there are matched records, the researcher accepts or declines them. Declining revokes the grant.
   - "Claim my access" shows the token **once**, with a warning before leaving the page. The fragment stays in the address bar until the tab closes, so a refresh doesn't break the link (fix of 2026-11-23).
   - A lost token is never shown again: the Admin revokes the credential and the researcher submits a new request.

### 13.3 Admin credential management (FC-14; Research API Access)
- **Direct issue:** client details, datasets (specific or all records), optional future expiry. This creates a grant with no request plus a credential; the token is shown once.
- **Rotate:** only if the credential is active and not expired, and its grant is still usable with at least one dataset. The new token keeps the **same grant and expiry**; the old one is revoked and revoked datasets stay revoked.
- **Revoke credential** (reason required in the interface) and **revoke dataset** (one grant item, reason required): both take effect on the next request.
- An Admin **cannot revoke a whole grant directly**. A grant is revoked only when the researcher declines matched records.
- Access logs are shown per credential.

### 13.4 Request authorization (FC-08; `research/views.py`, `authentication.py`, `access_scope.py`)
Checks in order:

| # | Check | Result if it fails | Logged? |
|---|---|---|---|
| 1 | Credential in a query parameter (`api_key`, `token`, …) | 400 | No |
| 2 | Per-IP attempt limit (240/min), applied before authentication | 429 (503 if the cache is down) | No |
| 3 | Authentication: prefix lookup, constant-time HMAC comparison, active, `expires_at` NULL or in the future, grant usable | 401, always the same message | No |
| 4 | Scope (credential scopes ∩ unrevoked grant items) | 403 | Yes |
| 5 | Per-client rate limit (120/min) | 429 (503 if the cache is down; this case **is** logged, unlike step 2) | Yes |
| 6 | Method must be GET, HEAD or OPTIONS | 405 | Yes |
| 7 | Requested records within the grant | Detail outside the grant → **404** (same as missing); list filter outside the grant → **empty 200 page**; malformed filter → 400 | Yes |
| 8 | Eligible, publishable records returned; headers `Cache-Control: private, no-store`, `Vary: Authorization` | — | Yes |

Each logged row records client, method, path (no query string), status, scope, result count, IP, user agent and grant item. A dashboard JWT is refused (401), and a research token is refused by dashboard endpoints.

### 13.5 Datasets and eligibility

| Scope | Endpoints | Eligibility | Never exposed |
|---|---|---|---|
| `mpas:read` | `/research/mpas/`, `/mpas/{id}/` | Active, non-archived MPAs | Creator and archive metadata |
| `spatial:read` | `/mpas/{id}/boundary/`, `.geojson`, `/mpas.geojson` | **Current + Verified** versions only; extent = union of top-level components, `null` if incomplete | Verification notes, `coordinate_source` |
| `ordinances:read` | `/ordinances/`, `/ordinances/{id}/` | Every ordinance as recorded (all legal and lifecycle states); rejected nested rows omitted; **no sections** | Reasons, actors, provenance, file names |
| `effectiveness:read` | `/effectiveness-assessments/…` | **Reviewed and active** assessments (lifecycle, 11.7) with 48 responses and an establishment date; result calculated when read | Evaluator, reviewer, notes, feedback |
| `ecosystems:read` | `/ecosystems/…` | **Verified** records only | Recorder, verifier, notes, status, provenance |
| `incident-stats:read` | `/incident-statistics/` | Approved incidents, **aggregated per MPA per reporting year** (Asia/Manila); breakdowns suppressed below 5 | IDs, coordinates, text, people |
| — | `/research/access/` | The caller's own effective access | — |

**API response formats:** JSON (paginated, `page_size` ≤ 100) and **GeoJSON** (RFC 7946) for spatial endpoints.

### 13.6 Research Data Explorer (`/researchers/data`) and exports
- **Flow:** paste the token → "Check access" (`/research/access/`) → choose a dataset and a format → download.
- **Download behaviour:** the browser fetches every page and checks consistency; any problem blocks the download rather than producing a partial file. The token lives only in page memory.
- **Browser-generated formats** (created in the browser, **not** API formats):
  - **Excel (.xlsx)**, the default for tabular datasets;
  - **JSON**;
  - **GeoJSON** (spatial default) or attributes-only Excel;
  - **ZIP** "All available datasets", built with `fflate`.
- **API guide:** `/researchers/api-guide`.

---

## 14. Public Information Interface

- **Landing (`/`):**
  - A welcome sequence plays once per tab (key `mpa_public_welcome_seen`).
  - Sections: Understand protected waters, The public map, Management zones, Legal basis, Marine ecosystems, Effectiveness and reporting, For researchers, Management tools.
  - Links to the Public map, Researcher Portal and "Admin & Staff login".
- **Public map (`/view-map`):**
  - Eligible MPAs (rules in 6.8), from a cached server projection.
  - Search by name or barangay; the shared colour modes **Component Type** (default), **MPA Classification** and **Management Effectiveness** (latest Reviewed MEAT), with a matching legend (POL-02, Section 6.9); basemap switch; an approved-incidents layer; MPA and component name labels.
  - On phones, a bottom sheet with list, summary and full-detail views; the colour-mode buttons use short names ("Components", "Classification", "Effectiveness").
  - **Phone summary areas (MOBILE-01; committed and pushed as `cfa3fb7` on 2026-12-19, frontend-only; deployed, developer-reported 2026-12-20; see Section 20 for the scope of the smartphone confirmation):** below the MPA name the summary lists each boundary component with its own figures on its row ("Calculated 6.238 ha · Declared 6.400 ha" for Site 4), or in a "Boundary component" block for a single-component MPA, followed by a labelled "Whole MPA" block (calculated GIS area; declared legal area only when recorded; classification and location). Component values use the saved-geometry server value only ("Calculated area not available" when missing) and never the whole-MPA total; an unrecorded declared value is omitted. A different MPA starts its summary at the top; a selected component's row is brought into view only when hidden. The Legend stays above the open sheet (also at 320×568); on a very short map (for example 320×568 at 150% text) "Fit all" and the Legend share one top row as square icon buttons (names kept for assistive technology), and phone and touch-screen controls are at least 44×44 px (colour modes, Reporting Info, map zoom on touch screens only). **Map credit and short screens (MOBILE-01 D, same status):** the map credit ("© OpenStreetMap contributors", linked to the OSM copyright page; on the satellite map the current text "Tiles © Esri", while the provider's service metadata publishes "Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community", an open decision) is measured, and the phone layout keeps every map control, an open Legend and the half sheet clear of it, so it is never covered (OSM tile usage policy: attribution must not be hidden beneath UI, behind toggles or off-screen). On a short portrait phone screen (under 34rem of height in the page's own rem, so the visitor's text size counts; for example 320×568 or 360×740 at 150% text) the strip above the map is one row (search, icon-only Incidents, and a "Map colours" menu button with the three full names as a radio menu), and the summary shows the selected component first ("Selected component", its name, its own calculated and recorded declared areas) above the action buttons. Opening the Legend when it would have less than about one entry of room folds the half sheet away (closing it brings the sheet back); in the one-row layout the Legend comes first and "Fit all" (to its right) steps aside while the Legend is open, so the Legend button never moves under the finger. Normal phone sizes and text are pixel-identical to before. On those constrained screens the Public Map also drops Leaflet's optional "Leaflet |" prefix from the credit (the provider credits are kept in full) and its header is not pinned: it scrolls away with the page and returns with normal scrolling (other public pages, desktop and normal phone sizes keep the pinned header). Folding and reopening the sheet returns its summary to the same scroll position; the selection is kept throughout. The phone map still has no Street/Satellite switch (unchanged; it follows the Admin's public default basemap). Limitation: at 320×568 with 200% text the search row needs two rows and the page is about 180–190 px taller than the screen, so the visitor scrolls down to see the whole map; while the map runs past the bottom of the screen the credit (and every map control above it) is lifted to the bottom of the visible part of the map, so the attribution is on screen and uncovered from first load in every scroll position (the controls use the one-row layout there), and the selected component's box is taller than the sheet body there, so its last line needs a short scroll inside the sheet. Before this, component areas appeared only in Full details (2026-12-19 mobile audit).
  - **Open compliance concern (satellite credit, MOBILE-01, 2026-12-19):** the satellite map credits "Tiles © Esri". The Esri World Imagery service metadata (`copyrightText`) reads "Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community". The applicable Esri attribution requirements are not yet confirmed (the Esri terms pages could not be read by automated fetch); the credit is unchanged until they are, and no attribution may be removed or weakened meanwhile.
  - The public map uses the same list, search, selected-MPA header and legend components as View Map and the Map Editor (POL-02). What it may show is unchanged (publication rules, 6.8).
- **MPA details:**
  - **Overview:** type, location, established date, calculated map area, boundary components.
  - **Effectiveness:** the latest Reviewed MEAT summary (level, score, rating and, only if public date display is enabled, the evaluation date); otherwise a statement that none exists, that a Reviewed result cannot be calculated, or that results could not be loaded. Only publicly listed MPAs have a result (Section 11.5).
  - **Approved Field Incidents:** counts and recent items with "General area within {MPA}"; dates only, no coordinates or reporter.
  - **Visibility settings do different things:** MPA information off means **no MPA is published** at all; ordinance information off hides only the legal section; ecosystem information off hides only the ecosystem section. No setting hides the effectiveness or incident sections; the date setting only withholds the evaluation date (11.5).
- **Reporting Info:**
  - What can be reported, what to prepare, how to report.
  - Responsible-office contact email and phone, from System Settings.
  - There is **no public reporting form**.
- **Limitations:**
  - **Ordinances:** the public map shows the governing ordinance, its rules' pictograms (bundled or custom) and its permitted, prohibited, conditional, exception and penalty rules (rejected rules are hidden). What is withheld depends on the state (table at the end of this section). Only the latest amendment is shown, separately and never merged. Implemented in `6796639`; deployed (verified (production, anonymous), 2026-11-29).
  - **Area figures:** with the spatial area standardization (implemented 2026-12-16, `310e4c9`; deployed, desktop acceptance developer-confirmed 2026-12-19, Section 20), every surface shows the PostGIS value for saved geometry (see 6.7). Before it, the Admin map calculated area on a sphere (Turf), about 0.41% higher than the public map's PostGIS figure for the same geometry.
  - **Ecosystems:** the public projection has no ecosystem values, so that section shows "Ecosystem coverage is not published on this map." (deployed 2026-11-29; text confirmed in the production bundle).
  - **Ordinance eligibility:** only MPAs in the public MPA projection; any other id returns 404. States: `current`, `amended`, `none`, `repealed`, `replaced`, `not_yet_effective`, `undetermined`, `not_disclosed`. `publicMap.showOrdinanceInformation` hides all legal content at once. An unrecorded effectivity date is shown as unconfirmed. Responses are `private, no-store` and are never kept by the service worker.
  - **Declared area (public declared-area transparency, implemented 2026-12-17, `6128132`; deployed, desktop acceptance developer-confirmed 2026-12-19; fields verified (production, anonymous) 2026-12-19):** the public map shows the declared legal area beside the calculated GIS area, never instead of it (e.g. Site 4: calculated 6.238 ha, declared 6.400 ha). The public payload carries `declared_area_ha` on the MPA (the MPA record's officially recorded value) and on each component (the value of exactly the boundary version published: current verified, or the historical fallback's own value; `null` for legacy geometry). Pending, draft and rejected versions are never published, so their values never appear. A whole-MPA value is never summed from components or derived from GIS; when none is recorded, only the calculated area is shown (no "Not recorded" line). No source, justification or reviewer details are public. Before this change the public projection had no declared area.
- **Separation from administration:** public pages call anonymous endpoints only. All management actions require login.

**What each public ordinance state discloses**

| State | Shown | Meaning |
|---|---|---|
| `current`, `amended` | Ordinance identity, dates and rules (for `amended`, also the latest amendment, separately) | In effect according to the records |
| `not_yet_effective` | Number, title, issuing body, recorded legal status and dates, including the effectivity date. **No rules** | The governing ordinance has a recorded effectivity date in the future |
| `none` | A notice | No applicable ordinance **is recorded**. Not proof that none exists in law |
| `repealed`, `replaced` | A notice | Recorded as ended, with no current successor identified |
| `undetermined` | A notice | The records don't establish which ordinance governs, for example conflicting amendments or an amendment that fails a publication check |
| `not_disclosed` | A notice | An ordinance is retired, or ordinance disclosure is off. **Information withheld, not absent** |

A failed request shows "Legal information is temporarily unavailable" with Retry. It says nothing about whether an ordinance exists.

---

## 15. Frontend and PWA Implementation

- **Structure:** Section 3.2. Navigation comes from `layouts/navigation.ts`.
  - On large screens the dashboard has a fixed sidebar; below that, a drawer that opens from the left edge.
  - Page transitions are direction-aware (`lib/pageTransition.ts`).
- **Design system:**
  - "Marine" design tokens in `src/styles/theme.css`, with Dark (default) and Light themes.
  - Theme is set by `data-theme` on `<html>`, stored in localStorage key `mpa-theme`, and applied before the first paint.
  - A fixed marine wave wallpaper sits behind everything, never behind a map.
  - Restrained glass effects (`glass.css`, blur ≤ 10 px, opaque fallbacks) and shared `ds/` components.
  - A 2,000 ms theme-change animation ("veil").
  - A 4-second startup scene for the public and authenticated welcomes.
  - The reduced-motion system setting is respected everywhere.
- **Maps:** Leaflet with OpenStreetMap (Street) and Esri World Imagery (Satellite) tiles, with attribution; a project-wide layering scale (z-index). Name labels placed outside boundaries are drawn on the public map, View Map and (since POL-02b) the Map Editor. The three general-purpose maps share one interface and colour-mode state (POL-02, Section 6.9); their header layout uses container queries on the page content width (POL-02a).
- **Date and time inputs (POL-04, `71957b5`):** one global rule in `styles/globals.css` gives every native date, date-time, month, time and week input the theme's colour scheme (`color-scheme: var(--scheme, dark)`), so the browser's calendar icon is visible in both Dark and Light. The MEAT form's forced dark scheme was removed, so its date input now follows Light mode too. Evidence: before/after screenshots in `screenshot/POL-04/` (untracked).
- **Forms and dialogs:**
  - Radix dialogs and sheets, kept on screen until their exit animation ends (`DialogPresence`).
  - Nested dialogs close only the top layer.
  - "Discard unsaved changes?" guards; required-field markers; inline validation messages.
  - Disabled actions explain why they're unavailable; toast feedback.
  - **Guided validation and error recovery (`471537d`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15):** after a blocked save or submission, every invalid field gets a red border (`aria-invalid`) and its own message beside it (linked with `aria-describedby`). The first invalid field is revealed, scrolled into view inside its own scroll container and focused. Errors appear only after an attempt, clear one by one as values become valid, and never move focus while the user types. Entered values are kept and nothing is sent. Shared pieces: `lib/guidedValidation.ts`, `components/ds/useGuidedValidation.ts`, `FieldErrorText` in `ds/Field.tsx`. Applied to the MPA record form (new entry, edit and metadata scope, including the POL-05 date error), ordinance registration and correction, and the field incident form; Ecosystem record entry and User Management are not yet covered (Section 24). It changes how errors are presented, not the validation rules; the server still checks every write.
  - **In-flight protection:** save and submit actions are disabled while their request is pending (`297d88f` added a synchronous guard to manual MPA entry, which lacked one).
- **Interface consistency (`54bc756`, `0f64386`, `1b30cdb`; deployed; developer-confirmed):** page headers no longer overlap the next block; figure strips are part of their page header; the login button sits in the public header; pointer cursors on every enabled control; Ordinances shows five cards per page (counts cover every matching ordinance; no refetch on page change); a header bell opens a preview of the five most recent notifications; System Settings puts its status, Cancel and Save Changes at the end of the page.
- **Accessibility:** skip link, visible focus, labelled controls, AA contrast checked by tests, axe tests in the browser, keyboard tests.
- **PWA:**
  - Manifest: `id` and `start_url` `/`, standalone display, name "PPC MPA", 192/512 px icons in "any" and "maskable" variants.
  - **Service worker** (`src/sw/sw.template.js`), deny by default:
    - It caches **only** this build's hashed `/assets/*` files and `/icons/*.png`.
    - Page navigations always go to the network, with a static **offline page** as the fallback.
    - It never handles the API, map tiles, `Authorization` requests or non-GET requests, and never stores app data or `index.html`.
  - **Updates:** a waiting service worker and polling of `/version.json`. A prompt asks the user to reload ("Nothing reloads automatically").
  - **Offline:** **the system is not usable offline.** Only the offline fallback page is available.
- **Authentication persistence:** see 12.4. The service worker never stores tokens.
- **Install troubleshooting (2026-11-24):**
  - Android installs stalled at about 90%.
  - Render's CDN (Cloudflare) was re-encoding icons; `Cache-Control: no-transform` on `/icons/*` fixed that, but the stall remained.
  - The cause was traced to the device or Google Play side.
  - The developers report PWA testing on multiple devices. The final Android outcome is not recorded.

---

## 16. Reports, Analytics and Data Exports

- **Analytics & Reports** (`pages/Reports.tsx`, Admin only):
  - Report types: Comprehensive, Management, Effectiveness, Field, Ecosystem, Ordinance.
  - Filters: MPA, MPA status, assessment year (by evaluation date).
  - "Generate report" shows a preview; "Download PDF" uses the shared PDF layout (REPORT-03B entry below). Printing (REPORT-04B entry below): **"Print analytics"** on the Analytics tab, **"Print report (PDF)"** in the Report Builder, and the browser's own Ctrl+P. Exports (REPORT-02): the Analytics tab's **"Export MPA monitoring CSV"** and the Report Builder's **"Export report CSV"** (or **"Export report ZIP (CSV files)"** for Comprehensive); see the REPORT-02 entry below.
  - **MEAT results (`1aae6b3`; deployed; developer-confirmed):** Reviewed assessments only, read from every page of the authenticated MEAT list with the backend-calculated result (`calculate_meat_result` is the only scoring authority). An incomplete or changing page set is reported as an error, never as partial data. A Reviewed assessment without a result is shown as not calculable. The monitoring table shows the latest Reviewed assessment per MPA in the selected year, in the public map's order. The Management effectiveness section shows counts by management level and by rating, plus not calculable. There are **no percentages, averages or completion-based scores**. The Management Effectiveness Report lists every Reviewed assessment.
  - **Spatial data:** component hierarchy and current boundaries come from the shared spatial data, so calculated areas and component counts are real. Loading, failed (with retry) and empty states are distinct.
  - **Layout:** full-width effectiveness and monitoring sections; a compact seven-column monitoring table with a Details dialog; five MPAs per page. Figures, CSV, PDF and print cover every MPA in scope. A page-wide Refresh reloads all data and marks an existing preview as outdated.
  - Ordinance labels never repeat a stored "Ordinance No." prefix, and no raw ids appear in report text.
  - **REPORT-02: report data integrity and export correctness (implemented and locally verified 2026-12-20; frontend-only; committed and pushed 2026-12-20 as "fix: improve report data integrity, dataset availability handling and CSV export accuracy"; **not deployed**: planned for the combined production deployment after REPORT-03 and REPORT-04).** Pure logic: `lib/reportIntegrity.ts`, `lib/reportExport.ts`, `lib/csv.ts`, and the area total in `lib/reportSpatial.ts`. No backend, API, SQL, migration or record change.
    - **Required datasets.** A report is refused while one of its required datasets is loading or failed, with a message naming the dataset:

      | Report | Required datasets |
      |---|---|
      | MPA Management Summary | MPA records (scope), spatial, MEAT, legal |
      | Management Effectiveness | MPA records, MEAT |
      | Field Operations | MPA records, approved incidents |
      | Ecosystem Inventory | MPA records, ecosystem records |
      | Ordinance Summary | MPA records, legal |
      | Comprehensive | all six |
      | Analytics "Export MPA monitoring CSV" | MPA records, spatial, MEAT, legal |

      Every other figure a report shows is optional. A still-loading optional figure reads "Not available (still loading when generated)" and a failed one "Unavailable (could not be loaded)", never 0. On screen the figures show "Loading" or "Unavailable". A loaded empty list is a real 0. A failed MPA list blocks every report and export, because the report scope cannot be established. Every on-screen figure counted over the scope (MPAs in scope, calculated area, reviewed assessments, open incidents, legal associations, field operations, baseline coverage) then reads "Unavailable" ("Loading" while the list loads), never 0.
    - **Spatial data.**
      - A component or boundary *load failure* is a technical failure. It blocks the Management and Comprehensive reports and the monitoring CSV. The other four reports state the calculated area as unavailable.
      - An MPA with no active components, or without a complete set of current boundaries, is a legitimate gap. It is labelled per MPA, and exports go ahead.
      - The headline calculated area is the sum of the per-MPA PostGIS extents:
        - complete only when every MPA in scope is measured;
        - otherwise labelled in the value itself ("X ha (partial: N of M MPAs)"), with the excluded MPAs explained;
        - no total at all while spatial data is loading or after a technical failure.
      - Nothing is ever substituted for a missing extent: no 0, no declared area, no component sum.
      - The area description is corrected: PostGIS takes the geometric union of each MPA's active top-level components (overlaps counted once), and the headline sums the per-MPA extents. Declared (legal) areas stay separate and are never summed or replaced by component values.
    - **Assessment year.** It filters MEAT assessments only, and the PDF header, preview and filter card say so. Incidents, ecosystem records and ordinances are not date-filtered; no new date filtering was added. Baseline coverage reads "No qualifying baseline record" instead of "0.000 ha". A recorded 0 ha baseline is kept as 0. Empty report sections carry a message.
    - **Report content.**
      - **Field Operations:** MPA, the occurrence date (Asia/Manila; "Not recorded" when missing, never the report date), violation, status, priority and location. The PDF omits the incident UUID; the CSV keeps the full ID and the UTC timestamp. The backend has no human-readable incident reference.
      - **Never exported:** coordinates, reporter identity, suspects, evidence, narrative and immediate action, notes, reviewer and review feedback, and automated analysis (`FIELD_INCIDENT_EXCLUDED_FIELDS`). Only approved incidents are included.
      - **Ecosystem Inventory:** record kind, observation date, status, verification and source. Notes appear only in the CSV. They come from the same Admin/Staff ecosystem endpoint the page already reads, and the Reports page itself is Admin-only.
      - **MEAT:** the effectiveness records add the evaluator, the review date, and the level or the reason a result is not calculable. Only reviewed and active assessments appear.
      - **MPA Management Summary:** shows the barangay and a "Linked legal history" section.
    - **Legal history.** Ordinance tables and the history text add a **"Current Legal Effect"** column (the system's determination from the recorded ordinances and their relationships through the backend legal resolver; not an independent legal ruling) next to the unchanged recorded legal status and administrative lifecycle:
      - Only the current governing ordinance (and its latest amendment) reads as in effect.
      - Other records read "Ambiguous: … not determined", "Historical: recorded as repealed / replaced (superseded) / amended; not the current legal basis", "Linked record; not the current legal basis" or "Retired record (administrative); not the current legal basis".
    - **Exports.**
      - The Analytics export is always the MPA monitoring table (every MPA in scope, across pagination; `mpa-monitoring.csv`). It is independent of the Builder's report type.
      - The Builder exports its selected type:
        - `mpa-management-report.csv`
        - `effectiveness-report.csv`
        - `field-incident-report.csv`
        - `ecosystem-report.csv`
        - `ordinance-report.csv`
        - Comprehensive: a ZIP, `PPC_MPA_Comprehensive_MPA_Report_<all_years|year>_<Manila date>.zip`.
      - The ZIP holds:
        - `00-summary.csv`: Section, Item, Value, Note. It records the report, system, generation time (Asia/Manila), filters, dataset availability, the record count of each file and the headline figures; the area is at full precision and labelled partial when partial, and the declared area is "Not summed".
        - `01-mpa-monitoring.csv`
        - `02-spatial-components.csv`
        - `03-meat-latest-per-mpa.csv`
        - `04-meat-reviewed-assessments.csv`
        - `05-ecosystem-records.csv`
        - `06-field-incidents.csv`
        - `07-ordinances-legal-history.csv`

        Each file holds only its own dataset. CSV numbers keep full precision (for example 21.829012 and 12345.6789).
    - **CSV protection.** All CSV files, including those in the ZIP, go through `lib/csv.ts`:
      - Every cell is quoted and embedded quotes are doubled. Line breaks stay inside the cell. Files start with a UTF-8 byte-order mark.
      - **Formula-injection protection:** a text cell whose first character, after any leading whitespace or control characters, is `= + - @` (or a full-width form), or which starts with a tab or carriage return, gets a leading apostrophe.
      - Plain numbers, including negatives and full precision, dates, ISO timestamps and UUIDs are unchanged. Stored values are never modified.
      - **Limitations:** the apostrophe is visible in plain-text tools and some importers; text such as "+63 912…" or "-- note" also gets it; spreadsheets may display long numbers with limited precision.
    - **Verified locally (2026-12-20):**
      - Unit tests: `csv` 4/4, `reportExport` 3/3, `reportIntegrity` 9/9, `reportSpatial` 5/5, `reportCopy` 3/3, `ecosystemRecords` 6/6, `meatReporting` 15/15, `dashboardReportSelectors` 12/12, `npm run test:meat-scoring` 12/12.
      - Browser tests: `ReportsIntegrity.browser.test.ts` 7/7 (normal, empty, loading, partial failure, complete failure, each dataset failing alone, Staff denied); `Reports.browser.test.ts` 11/11.
      - `npm run typecheck` is clean and the production build succeeds.
      - Evidence: `screenshot/REPORT-02/final/` (untracked).
    - **Not changed by REPORT-02; later phases:** the PDF layout engine and the remaining REPORT-01 layout defects (row heights, equal column widths, rows taller than a page, no repeated table headers, orphan headings, unwrapped subtitle and footer, Helvetica/WinAnsi without ₱ ≥ → ✓, the browser-local generation date in the PDF header) and browser printing (clipped to one page, dark theme, chrome printed, Builder print without tables). Professional formatting is also later. Browser tests compare PDF text without whitespace because of the current mid-word wrapping.
  - **REPORT-03B: PDF layout and professional formatting (implemented and locally verified 2026-12-20; manually reviewed and accepted by the developer 2026-12-20 (normal, empty and stress PDFs); frontend-only; committed and pushed 2026-12-20 as "feat: standardize PDF report generation with Unicode support and reliable multipage layouts"; **not deployed**: production deployment pending, planned for the combined deployment after REPORT-04).** It changes only how the downloaded PDFs are laid out. Report figures, dataset guards, CSV and ZIP exports, MEAT eligibility and scoring, PostGIS areas, declared areas and the assessment-year filter are unchanged. No backend, API, SQL, migration or record change.
    - **Architecture:**
      - `lib/pdfLayout.ts` is the shared engine (class `ReportPdf`): A4 pages with per-section orientation (each section sets portrait or landscape, and continuation pages keep it), and the design tokens.
      - Tables use `jspdf-autotable`: row heights come from the actual font, rows that fit a page are not split, larger rows continue on the next page, headers repeat on every page, column widths follow the content and never go below the widest word, and empty tables show a full-width message.
      - A heading is drawn together with the start of what follows it (a note, a table's header and first row, or a record's first lines), so no page ends with a heading or a table header. A first row taller than a page starts under its heading and continues on the next page.
      - Paragraphs, notes and legal record blocks split across pages, with "(continued)" on record blocks.
      - The engine also writes the contents page numbers, and the header and footer on every page.
      - `lib/reportPdfDocument.ts` lays out the six report types from a plain model (`ReportPdfModel`). `Reports.tsx` builds that model from the same helpers that produce the on-screen preview and CSVs.
      - `lib/pdfText.ts` normalises text (NFC), formats dates and gives the generation time in Asia/Manila.
      - `lib/reportPdfToolkit.ts` loads jsPDF, jspdf-autotable and the fonts only when the first PDF is generated, so they are not in the initial page load or the Reports page chunk.
    - **Font:** "Noto Sans Report" Regular and Bold, embedded as subsets (about 55 KB per PDF).
      - Built by `scripts/report-font/build_report_font.py` from Noto Sans plus the arrows, operators and symbols it lacks (Noto Sans Math, Noto Sans Symbols 2).
      - Draws Filipino and other Latin text (ñ Ñ), and ₱ ≥ ≤ ° → ✓ and similar symbols.
      - Any character the font cannot draw appears as a visible `[U+XXXX]` label, never as a silent wrong glyph, and page 1 then carries a notice. Invisible format characters it cannot draw are removed.
    - **Formatting standards:**
      - 43 pt (about 15 mm) margins.
      - Header: "PUERTO PRINCESA", the configured system name (wrapped to two lines and shrunk if long) and the report title. A name too long even then is shortened with "…" in the header only, and page 1 then states it in full ("System: …").
      - Footer: the report title, the generation time (Asia/Manila) and "Page X of Y".
      - Navy headings and table headers, restrained teal accents, light zebra rows and rules.
      - Type sizes: title 21 pt, headings 13 pt, table headers 8.6 pt, body 9.5 pt, footer 8 pt.
      - Numbers are right-aligned. Areas are shown in ha to 3 decimals; an ecosystem record's stored hectare unit is shown as "ha" and other units as recorded. Dates appear as "01 Feb 2026". An MPA's status and type are capitalised as on screen ("Active · Marine Sanctuary"). These are PDF display rules only: CSVs keep the stored values, units and ISO dates.
    - **Layout per report type:**
      - Comprehensive: a portrait overview with a contents list (page numbers are calculated), then chapters for MPA monitoring (landscape), management effectiveness (portrait), field operations and ecosystem records (landscape) and the ordinance register (portrait).
      - Management: landscape monitoring, then a portrait "Linked legal history".
      - Effectiveness and Ordinance: portrait. Field and Ecosystem: landscape.
      - Monitoring tables show a short legal reference. The full title, recorded legal status, administrative lifecycle and Current Legal Effect are in the legal section's record blocks, with the full title and no ellipsis.
      - Current Legal Effect remains the system's determination from the recorded ordinances and their relationships, not a legal ruling.
    - **Verification (local):**
      - Unit tests: `lib/pdfText.test.ts` 5/5; `lib/reportPdfDocument.test.ts` 14/14. They check margins, header and footer bands, A4 sizes, no blank pages, numbering, repeated headers, headings kept with content, page-tall rows, long system names, identical wrapping in every row, unbroken words, full titles, Unicode and the absence of demo labels.
      - The REPORT-02 unit suites still pass.
      - Browser tests: `ReportsIntegrity.browser.test.ts` 8/8 (one new: a failed font download gives a visible error, re-enables the button and the next attempt succeeds) and `Reports.browser.test.ts` 11/11. Both now read PDF text through its embedded-font mapping (`test-utils/pdfExtract.ts`).
      - `npm run typecheck` is clean and the production build succeeds.
      - Rendered pages were inspected visually. Evidence: `screenshot/REPORT-03/after/` (untracked; see its `INDEX.md`).
      - The REPORT-01 layout defects, each with the check that shows it is fixed:
        - L1 (text crossing row borders) and L2 (equal columns, mid-word breaks, overflow into the next row): no overlapping text spans in any downloaded evidence PDF; unit tests for unbroken words and margins.
        - L3 (rows taller than a page drawn through the footer): footer-band unit test; the page-tall-row unit test.
        - L4 (no repeated table headers): unit test for repeated headers.
        - L5 (orphaned headings): unit test checking that no page ends with a heading or table header; scan of every evidence PDF.
        - L6 (long system name and subtitle off the page, hidden page number): long-system-name, margin and page-numbering unit tests.
        - L7 (₱ ≥ → ✓ garbled): Unicode unit test.
        - L8 (the same name wrapping differently in different rows): unit test for identical wrapping.
        - L9 (raw lowercase stored values): browser assertion "Active · Marine Sanctuary"; scan of the normal-data PDFs.
    - **Remaining limitations:**
      - Browser printing (P1–P4: clipped to one page, dark theme, chrome printed, Builder print without tables) was not part of REPORT-03B; corrected locally by REPORT-04B (entry below).
      - jsPDF reads only Basic Multilingual Plane characters from the font, and the font has Latin, Greek and Cyrillic but no other scripts; other characters appear as `[U+XXXX]`.
      - No text shaping, kerning or right-to-left text.
      - Symbols taken from the donor fonts are regular weight inside bold text.
      - The first PDF needs the font files to be downloaded (about 370 KB per weight), so offline generation needs them cached. A failed font download shows "Unable to generate the PDF report." and the next attempt loads again. If the PDF code itself (a JavaScript chunk) cannot be loaded, for example after a deployment replaced it, the browser keeps that failure until the page is reloaded.
      - Small reports are larger (about 55 to 85 KB) because of the embedded font.
      - Keeping a heading with its first content can leave up to about 110 pt (roughly 4 cm) blank at the foot of a page.
      - The footer note (report title and generation time) is shortened with "…" if it cannot fit beside the page number. It repeats information that page 1 states in full, and with the six fixed report titles it fits.
  - **REPORT-04B: browser printing (implemented and locally verified 2026-12-20; generated print documents manually reviewed and accepted; committed and pushed together with REPORT-04C; frontend-only; production deployment pending).** The hybrid approach approved after the REPORT-04A investigation:
    - **Print analytics** (Analytics tab only): the browser prints the Analytics tab as displayed. That means every MPA matching the filters, across all table pages, and the same figures and tables as on screen. It is independent of the Report Builder's report type. It is refused, with a message, while the MPA list is loading or unavailable. No new formal PDF design.
    - **Print report (PDF)** (Report Builder, beside the CSV/ZIP export of a current preview): builds the approved REPORT-03B PDF through the same function and guards as Download PDF (generated, not outdated, required datasets loaded). The document is identical apart from its generation time.
      - It opens the PDF in a new tab (opened inside the click, before any wait, so popup blockers allow it), and the user prints from the browser's PDF viewer. There is no hidden frame and no automatic print dialog.
      - Popup blocked: the PDF is downloaded instead, with a notice.
      - Tab closed while the PDF is prepared: printing is cancelled.
      - Generation failure: the pending tab is closed, so no blank tab is left.
      - Object URLs are revoked only once their tab is closed, checked at the next print and when the page unmounts.
      - The tab first says "Preparing the PDF report". Just before the PDF is loaded it says the PDF may have been downloaded instead, for browsers set to download PDFs.
      - Helper: `src/app/lib/reportPrint.ts`.
    - **Ctrl+P (not intercepted) and the print stylesheet** `src/styles/print.css`: every rule sits inside `@media print` and under `:root[data-print-scope="reports"]`. Reports sets that marker on `<html>` while it is mounted, so other pages print exactly as before.
      - The page prints on light paper in either theme. The Light theme tokens are copied into `print.css`, with white surfaces; `src/app/lib/printStyles.test.ts` keeps the copy identical to `theme.css`.
      - The shell's viewport height and scroll containers are released, so the page runs over as many A4 sheets as it needs.
      - The app header, sidebar, tabs, buttons, page links, notifications and dialogs are not printed.
      - Table headers repeat on each sheet. A row is kept on one sheet when it fits; a row taller than a sheet continues on the next one. Text wraps instead of being clipped.
    - **Print identification** (print only, both tabs): the configured system name; the tab or report title; the selected MPA or all MPAs; the lifecycle filter; the assessment year, stated as applying to MEAT assessments only; and "Prepared for printing" with the Asia/Manila time.
      - That time is set when printing starts: by Print analytics, and by the browser's `beforeprint` event for Ctrl+P.
      - Datasets still loading or unavailable are listed by name; their figures read "Loading" or "Unavailable", never zero.
      - A browser print without the MPA list carries a notice that no MPA figures could be printed.
      - On the Report Builder tab a notice reads: "Report preview. For the complete formatted report, use Print report (PDF) in the Report Builder." It also says when no report has been generated or the preview is outdated.
    - **Unchanged:** the REPORT-02 data guards, the REPORT-03B PDF design, CSV and ZIP exports, MEAT eligibility, declared and calculated areas, partial-area disclosures, role restrictions and incident privacy exclusions. No new dependency; no backend, API or database change. On screen only the button labels and the Print report (PDF) guidance changed.
    - **Verification (local, Chromium headless):** `ReportsPrint.browser.test.ts` (7 tests), the `reportPrint` and `printStyles` unit tests, both earlier Reports browser suites, typecheck and production build. Evidence: `screenshot/REPORT-04/after/` (untracked; see its `INDEX.md`).
    - **Needs manual confirmation:**
      - the real Ctrl+P dialog and its timestamp;
      - the PDF tab showing the PDF, and its viewer's Print, in Chrome, Edge, Firefox and Safari;
      - Chrome set to download PDFs;
      - a real popup blocker;
      - repeated table headers in Firefox and Safari;
      - physical A4 output.
    - **Limitations:**
      - On iOS and Android the PDF tab depends on the device's viewer.
      - Browsers may add their own headers and footers (URL, date), and users can change the scale.
      - Very long stored legal titles made the Analytics HTML print long (the stress fixture printed about 50 sheets); REPORT-04C reduced this to 9 sheets. The formatted PDF remains the formal document.
      - HTML printouts are not tagged PDFs.
  - **REPORT-04C: concise Analytics monitoring printout (implemented and locally verified 2026-12-20; generated print documents, including the unnumbered-ordinance and oversized-title cases, manually reviewed and accepted; committed and pushed together with REPORT-04B; frontend-only; production deployment pending).** The printed Analytics tab (Print analytics and Ctrl+P on the Analytics tab) is a monitoring summary. The formal PDF reports are the detailed documents.
    - **Printed monitoring table:**
      - MPA name, lifecycle status and barangay; type.
      - Calculated GIS area and declared legal area, labelled separately.
      - **Components:** "14 active / 10 top-level / 4 nested" on three lines. Loading, unavailable and "No active components recorded" keep their own wording, never zero.
      - Latest reviewed MEAT result: level, rating, score and assessment date.
      - **Legal basis:** the resolved standing, then the reference by number:
        - Current: "Ordinance No. …".
        - Amended: "Ordinance No. …, as amended by Ordinance No. …" (the resolver's latest amendment).
        - Ambiguous: "N candidate ordinances / Current legal basis undetermined." No candidate is named as the basis.
        - Repealed, replaced and none: the resolver's own wording.
        - Loading and unavailable: "Backend legal data loading" and "unavailable".
        - A missing number: the cell says "Unnumbered ordinance" (the governing ordinance, or "as amended by Unnumbered ordinance").
          - Its complete recorded title prints once, in a print-only full-width row under that MPA's row: "<MPA> — Unnumbered ordinance (<role>)".
          - The role is the resolver-derived wording the formal reports use: current governing ordinance; current governing ordinance (as amended); latest amendment of the current governing ordinance.
          - No truncation and no smaller font.
          - The detail row is kept on the same sheet as its MPA row while its titles total 2,500 characters or fewer (`PRINT_DETAIL_KEEP_LIMIT`). A longer title flows on from where the table already is, because keeping a row taller than a sheet together only pushed the table to a new sheet and left the previous one half empty (seen in testing).
          - With neither number nor title: "Unnumbered ordinance (no number or title recorded)", with no detail row.
          - Ambiguous candidates never get a detail row.
          - Missing details: "Ordinance details unavailable".
      - A plain "Linked legal records: N" count. No effect is inferred from it.
      - Helper: `src/app/lib/printMonitoring.ts`; spatial counts come from `ReportSpatial.counts`.
    - **Not repeated in the printout:** component names, spatial provenance (establishing ordinance and current boundary source), full ordinance titles and the legal history. They remain in:
      - the on-screen Details dialog;
      - the MPA Management Summary and Comprehensive MPA Report PDFs (components table with "Establishing ordinance" and "Current boundary source ordinance" since REPORT-05B; legal register with full titles and "Current Legal Effect");
      - the Ordinance Summary PDF;
      - the monitoring CSV and the Comprehensive ZIP.

      A print-only note under the table says so.
    - **Pagination:** the effectiveness card and the three summary cards are kept whole. Ordinary rows are kept on one sheet; taller rows continue under the repeated header.
    - **Unchanged:** the on-screen Analytics view, the Report Builder preview and printing, Print report (PDF), formal PDF contents, CSV and ZIP exports, legal resolution, MEAT eligibility and scoring, areas, permissions and privacy.
      - Formal PDFs had the same text as REPORT-04B (12 of 12, generation time masked).
      - CSV and ZIP were byte-identical to the REPORT-03 evidence for the same fixtures.
    - **Measured (Chromium, A4):**
      - Normal Analytics: 4 → 3 sheets.
      - 62-MPA stress Analytics: 50 → 9 sheets. Continuation sheets with an empty MPA column: 24 → 0.
      - Evidence: `screenshot/REPORT-04/after-04c/` (untracked; see its `INDEX.md`).
    - **Unnumbered titles (final refinement):** a 1,451-character unnumbered title used to fill the narrow Legal basis column for about 1.3 sheets. It now takes about 16 full-width lines under its MPA. The legal-states print holds 12 MPAs on 4 sheets, with no unlabelled continuation.
      - The continuation check (`screenshot/REPORT-04/tools/report04c-compare.py`) flags any sheet whose first table line is not a record start or a named detail row, even when named records share that sheet.
    - **Over-a-sheet title (tested):** a 10,600-character unnumbered title (`Lx` fixture) prints once, in full, unclipped, on 4 sheets. It starts under its labelled heading and continues under the repeated table header.
    - **Limitation (accepted at manual review):** that continued part has no MPA name beside it, because browsers cannot repeat a row's label on the next sheet. The heading at the start of the row names the MPA.
    - `break-before: avoid` on a table row is not guaranteed in every browser. If a detail row is separated from its MPA row, its heading still names the MPA.
    - **Review status (REPORT-04B and REPORT-04C):** the generated print documents (Chromium headless PDFs and their page images) were manually reviewed and accepted, including the print layout and paper-efficiency improvements. **Not yet verified:** the real browser print dialogs and PDF viewers (Chrome, Edge, Firefox, Safari), a real popup blocker, mobile devices and physical printer output. **Production deployment pending** (frontend-only; no backend dependency).
  - **REPORT-05B: Spatial Components and Sources PDF reference clarification (implemented 2026-12-21; manually reviewed and accepted 2026-12-22; committed together with REPORT-05C; frontend-only; production deployment pending).** Follows the REPORT-05A read-only investigation (accepted 2026-12-21).
    - **What the two columns are:** "Establishing ordinance" is the component's own establishing source (`mpa_spatial_components.source_ordinance_id`); "Current boundary source ordinance" is the ordinance recorded on the component's current boundary version (`mpa_component_boundary_versions.source_ordinance_id`). They are separate records; identical values are legitimate (manual MPA entry assigns the one Legal Basis ordinance to both, and a boundary draft pre-fills the current source). Neither is substituted for the other when missing.
    - **Change (formal PDFs only):** in the Management Summary and Comprehensive PDFs the columns were renamed from "Established by" / "Current boundary source", and an ordinance is cited by its number only ("Ordinance No. 340") when its actual ordinance id is among the same MPA's entries in the legal section of the same PDF ("Linked legal history" / "Ordinance register") and its displayed number is unique there. Otherwise the complete reference is kept: number and full title for an unnumbered ordinance, a duplicate displayed number or an ordinance not listed for that MPA; when duplicate numbers also share a title, the recorded issuing body and enactment date are added (nothing is invented). Stated conditions are unchanged ("no establishing source recorded", "no source recorded", "no current boundary", loading, unavailable, "Not applicable"). A note under the table names the legal section and, only when it applies, why a reference is given in full.
    - **Refinement after manual PDF review (2026-12-21): ordinances sharing a number and title.** One rule set (`lib/reportPdfSources.ts`) now identifies an ordinance the same way in the components table, the MPA monitoring table's Ordinance column and the legal section, all matched by ordinance id per MPA.
      - A legal-section entry that shares its displayed number and title with another entry of the same MPA shows the recorded issuing body and enactment date (only those recorded).
      - Where those do not tell every such entry apart (two are told apart only by a detail recorded for both and different), each gets a report reference ("R1", "R2", …): assigned in register order for that report only, never a recorded number or a database id, and cited with the ordinance in both MPA tables.
      - The monitoring table cites the governing ordinance by number only when that is unique in the MPA's entries. Otherwise it gives the complete reference, with the same details and report reference. An unnumbered governing ordinance now gives its title, where it previously read only "Unnumbered ordinance".
      - "Reading the register" and the note under the components table (which also counts the monitoring table's citations) explain the details and report references only when they occur. Ordinary, uniquely identified ordinances are unchanged.
      - The Ordinance Report PDF register is not changed by this refinement.
    - **Code:** `lib/reportPdfSources.ts` (pure; loaded with the PDF code); `lib/reportSpatial.ts` now also gives each source as data (`establishedSource`, `currentBoundarySource`) beside the unchanged text; `Reports.tsx` builds the PDF rows from them; `lib/reportPdfDocument.ts` headings and note. The REPORT-03B layout, column weights and engine are unchanged.
    - **Unchanged:** Analytics printing (REPORT-04), CSV and ZIP exports, the Reports Details panel, MPA Details, Map Editor, approvals, the MPA Record form, records and relationships, legal resolution, MEAT scoring and spatial calculations. No backend, API, database, migration or dependency change.
    - **Verification (local):** unit tests `lib/reportPdfSources.test.ts` 12/12 after the refinement (7 before it; the refinement added namesakes with different bodies, identical or missing details, a detail recorded for one alone, report references never exposing ids, and the monitoring citation counted in the note, and changed one expectation of an uncommitted REPORT-05B test: an unnumbered namesake pair where one records nothing now gets report references; covered before the refinement: identical, different, amended, historical, duplicate numbers, unnumbered, long titles, missing sources, absent from the register, shared ordinances, stated conditions, and every number-only citation resolving to one register entry), `lib/reportPdfDocument.test.ts` 16/16 (one new layout test, and one for register details), `lib/reportSpatial.test.ts` 6/6 (one new), and the other report suites (`reportPrint`, `reportExport`, `reportIntegrity`, `reportCopy`, `dashboardReportSelectors`) unchanged and passing; browser suites `Reports` 11/11, `ReportsIntegrity` 8/8, `ReportsPrint` 7/7 (re-run after the refinement: same results); `npm run typecheck` clean; production build succeeds, also after the refinement (built with a placeholder HTTPS API URL because of the local build guard); `git diff --check` clean.
    - **Evidence:** `screenshot/REPORT-05/` (untracked; see its `INDEX.md`): before/after app PDFs for the screenshot's repeated-title case, every special case, normal and stress data. Pages: repeated-title Management 6 → 4, Comprehensive 9 → 7; special cases 14 → 8 and 17 → 11 (9 and 12 after the refinement, whose monitoring rows are longer); a new insufficient-details sample: Management 5, Comprehensive 8; stress 53 → 36 and 136 → 119; normal unchanged (4 and 7). Every CSV and ZIP file byte-identical except the generation time; Analytics print identical except the generation time.
    - **Outstanding findings (REPORT-05A; separate follow-ups, not implemented):** see Section 24 (establishing ordinance for later components; ordinance unlinking and boundary-version sources; soft-deleted source validation).
  - **REPORT-05C: legal register consistency and pagination (implemented 2026-12-22; manually reviewed and accepted 2026-12-22; committed together with REPORT-05B; frontend-only; production deployment pending).** Follows the accepted REPORT-05B.
    - **Ordinance Report PDF:** its register now uses the same identification as REPORT-05B (same code path in `Reports.tsx`: `pdfReportReferences`, `pdfRegisterDetails`, `pdfRegisterNote`).
      - Namesakes (same number and title, same MPA) show the recorded issuing body and enactment date, and report references (R1, R2, …) where those do not tell them apart.
      - Its note leaves out "and is cited with it in the MPA tables", because that report has no MPA tables (`pdfRegisterNote(..., citedInMpaTables)`).
    - **"Reading the register" now opens the register** in the Management Summary, Comprehensive and Ordinance Report PDFs: it sits under the section heading (or chapter title), before the first record. It is kept on one page with the heading and the first record's start (`ReportPdf.callout(..., keepWith)` with `recordBlockStart`, the same reservation `recordBlock` makes). With no records, it precedes the "no ordinances" message.
    - **Page outcome:**
      - **No change for C and D**, the samples with long records: C-management 9, C-comprehensive 12, D-management 5, D-comprehensive 8. The register pages were already full, so the last page now holds the final record instead of the note alone. Records are kept whole (REPORT-03B).
      - **Stress:** one page more (Management 36 → 37, Comprehensive 119 → 120). The note used to fit in the space left on the last page; at the top it moves every later page break. The text is identical.
      - **Unchanged elsewhere:** normal, repeated-title and every Ordinance Report sample.
      - Saving paper further would need records to continue across pages, a change to the accepted layout that was not made.
      - **Accepted trade-off (2026-12-22):** the remaining whitespace on final register pages and the extra stress-report page are accepted. Records stay whole (REPORT-03B pagination rules unchanged).
    - **Unchanged:** the REPORT-05B citations, headings and details; Analytics print; CSV and ZIP exports (byte-identical apart from the generation time); screens; legal resolution; backend.
    - **Verification (local):**
      - unit `reportPdfSources` 13/13 and `reportPdfDocument` 17/17 (new: the Ordinance Report wording; the note before the first record, on the page of its heading, never alone on the last page, in every scenario of the three PDFs);
      - other report, print, PDF-text and research-export suites passing;
      - browser `Reports` 11/11, `ReportsIntegrity` 8/8, `ReportsPrint` 7/7;
      - typecheck clean, production build succeeds (placeholder API URL), `git diff --check` clean;
      - comprehensive contents page references match the chapter pages in every sample.
    - **Evidence:** `screenshot/REPORT-05/report05c/` (and `before-05c/`, the Ordinance Report rendered from `bfe655a`, which equals 05B for that report); see `INDEX.md`.
  - **Corrected (historical):** before `1aae6b3` the effectiveness dataset was always empty (a hard-coded empty list since the 2026-11-01 move away from browser storage), so no MEAT result appeared in reports or exports.
- **Dashboard indicators:** for example Active MPAs, Pending Approvals, Reviewed MEAT Assessments, Open Incidents, plus staff work queues. Charts use Recharts.
- **Research exports:** Section 13.6.
- **Audit Logs** (Admin, read-only): search and filters by status, user, action, module, MPA, role and date; a detail sheet for each event. Entries can't be edited or deleted in the interface.
- **System Settings** (Admin; one document in `system_settings`, changes audited):

| Group | Settings | Effect |
|---|---|---|
| System Information | Name, organization, description, contact email and phone | Shown in the interface and in Reporting Info |
| Map Configuration | Basemap, coordinate display, centre, zoom | Defaults of the maps |
| Public Map | Ecosystem coverage, MPA information, ordinance information, basemap | What the public map may show. Turning ordinance information off hides all public legal content at once, **but not icon images opened by their direct address** |
| Research data catalog | Enable, list MPAs, list ordinances (off by default) | What a researcher can choose from when requesting data; never grants access |
| Management Effectiveness | Reporting frequencies, "Show date metadata in public effectiveness views", notify on returned assessment | The date setting withholds the evaluation date and age from the public MEAT results when off (`5721f92`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15). Reporting frequencies and notify on returned assessment have **no effect** |
| System Maintenance | Restore default settings | Resets the document |

  The "conservation overview" toggle and the stored notification preferences also have **no effect**.

---

## 17. Security Architecture and Assessment

### 17.1 Controls

| Control | Where enforced |
|---|---|
| Authorization by role and Protected Authority | DRF permission classes and services |
| Separate dashboard and research authentication | Separate authenticators; tokens refused across schemes |
| Password hashing (PBKDF2); OTP, claim and status codes stored as hashes; research tokens as HMAC; TOTP secrets encrypted (Fernet) | Identity and research services |
| Session revocation, login-family binding, rotation with replay detection | `identity/authentication.py`, `services.py` |
| Throttling that refuses (503) if Redis is unavailable | `core/throttles.py` |
| Request limits: 2 MiB JSON, nesting depth 100, 50,000 vertices, page size ≤ 100, search ≤ 200 characters, JSON only, decoded as UTF-8 only | `core/parsers.py`, `core/middleware.py`, `core/request_limits.py`, `core/pagination.py` |
| Input validation | Serializers, services, SQL constraints and triggers |
| Uploaded icon images: PNG only, every pixel decoded, rebuilt without metadata, size and count limits, served with `nosniff` and a restrictive content policy | `services/icon_images.py`, `api/activity_icon_views.py`, migration 019 |
| CORS allow-list without credentials; HSTS, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`; DEBUG off by default; startup validation of production settings | `config/settings.py`, `core/runtime_config.py` |
| Transactions, row and advisory locks, unique indexes | Services and SQL |
| Audit logs (no credentials); per-request research access logs | Services |
| Public privacy (generalized incidents; eligible boundaries only); minimal researcher data | Serializers and selectors |

### 17.2 Assessments and fixes (2026-11-23)
- **Phase 3A review** of four developer-reported problems:
  - **Audit Logs failed to load:** approval statuses weren't recognized by the frontend parser. **Fixed.**
  - **"This claim link is missing or incomplete":** the claim page removed the URL fragment on load. **Fixed:** the fragment is now kept. Lost-token guidance was added.
  - **"Emergency recovery is unavailable":** the recovery-key hash wasn't configured (development). **Resolved by configuration:** the production hash was set on Render.
  - **Admins could change other Admins without extra checks.** **Fixed** by building Protected Authority.
- **Claude Red assessment** (disposable environment; about 200 checks, 126 routes × 4 identities, about 1,800 injection probes, real Chromium): **no critical, high or medium findings**. Three Low findings, all remediated:
  - **F1 weak passwords:** fixed by the password policy.
  - **F2 no refresh-token replay detection:** fixed by family revocation.
  - **F3 DEBUG page reachable on the LAN in development:** fixed in the documentation; the development server binds to localhost.
- **Authentication session reliability (2026-11-28):**
  - Reloading during a temporary failure logged users out: fixed by Phase B (`52540ff`).
  - The `sessionStorage` design prevented persistence, and access tokens bound to one refresh token broke other tabs: fixed in `1fd7189`.

- **Security release (2026-11-30, `e635bca` and `38aa55a`; deployed):** Django REST framework was upgraded to 3.18.3 to correct two published availability advisories that applied to this API, and JSON request bodies are accepted only as UTF-8. Error formats and existing clients were preserved. No exploitation is known or claimed. Details: `backend/README.md`, "Dependency security".

### 17.3 Dependency advisories (checked 2026-12-01)
- **Backend:** no published advisory for the 14 pinned packages (OSV).
- **Frontend:** `npm audit` reports **10 packages (1 critical, 6 high, 1 moderate, 2 low)**. Earlier checks covered production dependencies only (2 packages); the other 8 are build and development tools, which are not part of the published website.

| Package (installed) | Highest | Used in | Assessment |
|---|---|---|---|
| `react-router` 7.13.0 (direct) | High | **Production website** | Not applicable as used: most entries concern server rendering, RSC or framework mode; the rest need attacker-supplied navigation targets or `redirect()`, which this client-only application does not use |
| `dompurify` 3.4.14 (through jsPDF) | Low | **Production website** (optional part of jsPDF) | Not applicable as used: the PDF export draws text and shapes and never converts HTML |
| `vite` 6.3.5 (direct) | High | Development and build | Not in production. Affects a **developer's computer while the development server runs**. The most serious entries need it to be exposed to a network (`npm run dev:lan`); some others concern Windows |
| `tar` 7.5.13 (through Tailwind's build package) | Critical | Installation and build | Needs a malicious archive; the build extracts none from users |
| `postcss` 8.5.14, `nanoid` 3.3.12, `source-map-js` 1.2.1 | High | Build | Need malicious CSS or source maps; only the project's own are processed |
| `browserslist` 4.28.2, `baseline-browser-mapping` 2.10.27, `@babel/core` 7.29.0 | High, Moderate, Low | Build | Need malicious build input |

- **Conclusion:** no finding blocks the production release. Updating Vite is the one recommended maintenance task, reviewed separately. Until then, avoid `dev:lan` on shared networks and stop the development server when it is not needed.
- React Router's and DOMPurify's applicability was judged from the source code, not by testing. It must be reviewed again if server rendering, user-supplied links or HTML-to-PDF is ever added.

### 17.4 Remaining limitations
- `NUM_PROXIES = 0`: behind Render's proxy, all clients may share one throttle bucket. Not verified in production.
- Refresh token in `localStorage` (12.12).
- No per-account lockout for password guessing; the per-IP limit and OTP step mitigate this.
- Known development-tool advisories are not yet updated (17.3).
- The API runs with one worker process in production, so one slow request delays the others.
- **No absolute security is claimed. The system holds no security certification.**

---

## 18. Performance Optimization

All figures below are **local measurements** from 2026-11-23:
- production build;
- disposable database with 3 MPAs and 8 components;
- headless Chromium on localhost;
- network throttling simulated where stated;
- single runs.

They show **direction, not real-world speed. No production performance measurements exist.**

**Baseline audit:**
- Pages reached first paint in 0.15–0.45 s unthrottled, and API medians were under 16 ms.
- Two structural problems:
  1. dashboard pages made **23–31 API calls** because spatial data loaded on every page;
  2. a **single 632 KB (gzip) JavaScript bundle** was downloaded on every page.

**O1: on-demand spatial loading** (`contexts/SpatialContext.tsx`, `useSpatialDemand()` in the map and ordinance pages):

| Page | API calls before → after |
|---|---|
| Dashboard | 27 → 13 |
| Audit Logs | 25 → 11 |
| User Management | 24 → 10 |

- Time until the network goes idle on the Dashboard, with +150 ms simulated latency: 2,233 ms → 1,016 ms.
- Trade-off: the first visit to the map from another page now loads the spatial data at that moment.

**O2: route-level code splitting and preloading** (`lib/routeChunks.ts`, `routes.tsx`):
- Every page except Landing, Login, Access Denied, Not Found and the forced password change is lazy-loaded.
- Pages are preloaded when the browser is idle, except on Save-Data or 2G connections.

| Measure | Before | After |
|---|---|---|
| Main bundle (gzip) | 632 KB | 171 KB |
| JavaScript at load, Landing / Login | 618 KB | 167 KB |
| JavaScript at load, public map | 618 KB | 361 KB |
| First paint, throttled (100 ms, 4 Mbps, 4× CPU): public pages | 2.4–2.9 s | 1.1–1.5 s |
| Public map boundaries on screen | 3.2 s | 2.6 s |

**Earlier caching (2026-11-02):**
- the public MPA projection is cached for 600 s and public settings for 60 s, both in Redis and invalidated when the underlying data changes;
- hashed assets are cached by the service worker and by Render's headers (immutable for one year).

**Final verification:** **GO**. No regression was attributable to O1 or O2. `ThemeTransition.browser.test.ts` remained intermittently flaky, independent of these changes.

---

## 19. Testing and Verification

### 19.1 What the tests cover
This section covers **software verification**. It is **not** the formal research evaluation: no stakeholder survey, usability study or ISO-style quality evaluation is recorded here. It is also **not** the MEAT assessment of MPAs.

| Category | What is verified | Where |
|---|---|---|
| Frontend unit tests | Logic and design contracts (MEAT scoring, coordinates, approvals, tokens, glass, wallpaper, theme veil, PWA policy, session restore and persistence) | 122 `node:test` files in `src/app/{lib,api,pages,components}`, run one file at a time; `npm run test:meat-scoring`, `npm run test:pwa` |
| Browser tests (mocked API) | Real Chromium with the real React app and a mocked API: interaction, dialogs, focus, keyboard, motion, themes, maps | 68 `*.browser.test.ts` files, each starting Vite and Playwright |
| Live-backend browser tests | Real Django, database and React together | `test-utils/phase2bLiveE2e.ts`, `phase2cLiveIntegration.ts`, `phase2eHLiveE2e.ts`; backend `test_live_*` (`RUN_LIVE_E2E=true`) |
| Accessibility | axe rules with a stored baseline | `test-utils/axe.ts`, `a11y-baseline.json` |
| Visual and pixel checks | Wallpaper contrast, veil continuity, welcome timing | Wallpaper, ThemeTransition, Motion, PublicWelcome tests |
| Backend tests | Services, permissions, API contracts, throttling, identity, Protected Authority, research enforcement; run on an isolated `test_` database built from the SQL files | 87 `test*.py` files; `RUN_DATABASE_TESTS=true python manage.py test apps.<app>` |
| SQL validation | Constraints and triggers checked with fixtures, then rolled back | `database/migrations/*_validation.sql` |
| Security | Claude Red assessment (17.2) | Scripts outside the repository |
| PWA | Production build: manifest, service worker, offline page, updates | `npm run test:pwa` |

### 19.2 Recorded results (each run is separate; do not add them together)

| Date | Run | Result | Environment |
|---|---|---|---|
| 2026-11-15 | Frontend unit + browser (D5) | 710 unit; 35 browser suites / 925 tests; 0 failures | Mocked API |
| 2026-11-18 / 2026-11-20 | Backend full suite | 713 tests; **34 failures** that already existed before Phase 2B (26 identity, 5 throttling, 3 API) | Isolated test database |
| 2026-11-20 | PWA, production build | 43/43 | Local |
| 2026-11-23 | Frontend regression (end of 2F-I) | 921/921 unit; 59/60 browser suites (one timeout that passed when re-run alone); PWA 57/57; typecheck clean | Mocked API; production build |
| 2026-11-23 | Identity + throttling (3E-0) | 36/36. The 26 identity and 5 throttling failures were **resolved** (stale tests); one real defect was fixed (`last_login_at` was not recorded after MFA login) | Isolated test database |
| 2026-11-23 | Claude Red | No critical, high or medium findings | Disposable stack |
| 2026-11-23 | Claim-link fix | 18/18 checks in real Chromium | Disposable stack |
| 2026-11-28 | Phase B (session restore) | Browser tests in real Chromium, against the mocked API and the live local backend | Local |
| 2026-11-28 | Final authentication verification | **Full identity suite: 311 tests, OK**; LogoutConfirm 8/8; persistence and cross-tab scenarios against the local development backend | Isolated test database; local |

**2026-11-29, public ordinance corrections: automated verification (local, before deployment):**
- Full backend suite on the isolated test database: 1,147 tests with the same 4 problem tests as the original code (`1fd7189`: 1,119 tests). Three are the `apps.api.tests` failures recorded earlier. One is `ApplicationThrottleTests.test_authenticated_requests_are_limited_per_user_not_shared`, whose test class forbids the database query that `auth-me` now makes.
- Frontend unit files: 111 pass; the same 8 fail as on the original code.
- Real production build, real service worker and real Django in Chromium: the development database (anonymous, read-only) and a disposable test database (all legal states, Admin map, New Field Incident, disclosure setting).
- **Staff repeal and replacement proposals:** verified through the real forms, the real approvals page and an isolated test database: submission, pending requests, Admin approval and rejection, 403 for Staff on Admin actions, legal safeguards, and an immediate public update after approval. Two `OrdinanceLegalEffect.browser.test.ts` tests had timed out because they did not fill Issuing Body, which the form has required since `39e0600`. The tests were corrected (8/8); the application was not changed.
- **Per-user throttling:** the fourth backend problem test was a test-environment fault. It was moved to a database-enabled class that uses real tokens. Verified: separate limits per user, one limit across a user's logins, unchanged session validation, and 503 when the cache is unavailable. Configured limits were not changed.
- **Final full backend suite (same day, after the throttling test correction):** 1,149 tests; only the three `apps.api.tests` problems below remain.
- **Remaining historical failures:** the three `apps.api.tests` failures and the eight frontend unit files: `welcomeSession`, `authority`, `identity`, `researchClients`, `researchRequests`, `LogoutConfirmDialog`, `ManualMpaEntryForm` and `MapEditor.historical`.

**2026-11-29, production state: anonymous checks (read-only, by the AI assistant):**
- All 9 published MPAs return 200 with `private, no-store` and state `current`. The responses contain only the allow-listed fields.
- Chicken Island: ordinance 340 with 4 permitted, 5 prohibited, 4 conditional and 4 penalty rules; all 5 prohibited rules have an icon.
- Turtle Bay and Binunsalian Bay: an ordinance with no registered rules. No ordinance has an effectivity date.
- Unknown MPA id: 404. `/ordinances/` and `/mpas/` without login: 401.
- The bundle contains the new notices and the corrected incident wrapper; the old "no safe public ordinance projection" text is gone.
- The disclosure setting is on. The order of deployment, and whether it was turned off first, were not observed.

**2026-11-29, developer-confirmed manual visual review (not automated testing):** the developer inspected the corrected interfaces, supplied three desktop dark-mode screenshots, and closed the three reported issues:
1. The Public Map shows ordinance information and activity pictograms.
2. The authenticated View Map shows titles, descriptions, scopes and pictograms instead of icon file names.
3. The New Field Incident header is placed correctly, without overlap.

The screenshots show no address bar. Their MPA counts (9 public, 11 Admin) and areas match production.

**2026-11-30, mandatory password change in production:** developer-confirmed manual workflow (listed in 12.13). Not automated testing.

**2026-11-29 and 2026-11-30, mandatory password change (local, before deployment):**
- **Integrated:** the real production build, real Django server, isolated test database, real login screens and the codes from the generated emails. Reset Staff, reset Admin and recovered Admin all reach the password screen. Verified: two devices and a second tab cut off by a reset; reload; new tab; 12 direct page attempts; rejected and successful changes; suspended, inactive and revoked sessions; logout confirmed, cancelled and unconfirmed.
- **Substituted in that run:** the authenticator check, a shortened recovery waiting period, and raised request limits. The connection failures were simulated. Normal limits were checked separately over HTTP (login 5, refresh 20, code verification 10 per minute).
- **Route access:** 127 API routes with Admin and Staff restricted sessions; only the three operations are reached. `backend/apps/identity/test_restricted_sessions.py` (19 tests) keeps this check in the repository.
- **Mutation checks:** 10 of 10 deliberate weakenings were detected, then removed.
- **Regression:** backend 1,168 tests, with the three historical `apps.api.tests` problems and one identity test that still expected the old refusal. That expectation was corrected; see the identity result below. Frontend unit files: 111 pass, the same 8 historical failures. Typecheck and build clean.
- **Identity, throttling and cache policy after that correction:** 351 tests, all pass (2026-11-30). The full backend suite was not repeated after that one test expectation changed.
- **Targeted browser suites (mocked API):** 14 suites, 99 tests, all pass (authentication, session restore, logout, account administration, shell, glass and Light mode).

- **Login consistency (2026-11-30):** 13 tests with real concurrent transactions, ordered by the database's own lock information; both orders for nine account changes, rollback, concurrent correct and wrong codes, rotation and reactivation. Full backend suite: 1,180 tests, only the three historical problems; identity, throttling and cache policy: 363 of 363 (both before the thirteenth test was added; it passes). The integrated browser run was repeated on the corrected source and passes.

**2026-11-30, Activity Icon Management (local; no production data or service was used):**
- **Backend:** full suite, 1,243 tests: 1 failure, 2 errors, 2 skipped. The three failing tests are identical to the historical baseline. `manage.py check`: no issues.
- **Frontend:** TypeScript clean; production build passed (placeholder HTTPS API URL). 112 test files pass and 8 fail; the same 8 files failed before this work.
- **Browser suites (mocked API, Chromium):** 24 suites, 209 tests, all passed.
- **Integrated:** real production build, real Django, isolated PostgreSQL database with 019. All management operations; stored pixels checked for proportions, edges and transparency; reassignment; archived, No icon, approval, concurrency and disclosure rules. The backend ran as its own process and was stopped and started again with an empty cache: icons and assignments were identical (database persistence, not browser cache). Public map and Icon Library in Chromium, Firefox and WebKit.
- **Other engines:** Firefox 13 of 14 interface tests (the damaged-PNG difference in 7.4). WebKit 14 of 14 with adapted test steps; 7 of 14 without them, because WebKit does not focus a button on a mouse click and some steps do not wait. WebKit on Windows is **not** a test on Safari devices.
- **Final acceptance (same day):** real backend and production build in Chromium: complete Admin lifecycle, rejected and approved proposals, amendment on the public map, keyboard use. Picker, library, editor, MPA record and public panel inspected and scanned with axe in both themes on phone, tablet and desktop sizes. It found and corrected three picker and editor defects: a squeezed picker heading on phones, cut-off icon names in the picker, and an icon button whose accessible name hid the current icon. Migration, backup, restore and rollback were rehearsed (see the migration 019 procedure).
- **Dependency advisories:** Section 17.3.

**2026-11-30, security release and combined branch:**
- **Security branch (local):** full backend suite on the first commit, 1,194 tests, only the three historical problems; 23 permanent security tests; targeted suites and login, public and approval browser flows after the second commit.
- **Render build:** the Docker image built and started with DRF 3.18.3 (before Icon Management).
- **Production (developer-confirmed):** Admin login with code, session after reload, public map and ordinance information, dashboard records, Researcher API retrieval, logout. Other locally tested scenarios were not checked in production.
- **Combined branch (local, Icon Management with the security release):** 1,266 tests, only the three historical problems; TypeScript and production build clean; icon upload, assignment, proposal, approval, public map and new-MPA flows passed on the combined code.
- **Public map selection:** one earlier failure of "clicking a boundary selects its MPA"; 60 of 60 later runs passed and it was not reproduced. **Intermittent; cause not proven.**

**2026-11-30 and 2026-12-01, production migration and release (performed by the developer; results reported to the AI assistant):**

| Step | Result |
|---|---|
| Read-only database preflight | 12 of 12 checks |
| Point-in-Time Recovery | **Verified:** a recovered copy opened with the same record counts as production |
| Migration 019 rehearsal on that copy | 18 of 18 checks: migration, structure, behaviour, rollback before any icon, repetition; existing records identical. The copy was then deleted |
| Logical exports | Created and kept in Render; **not restore-tested** |
| **Migration 019 on production** | **6 of 6 checks**, 3.2 s including connection; 42 compared tables unchanged |
| Push and deployment of `56f2b31` | Both services; Docker build with Pillow 13.0.0 and DRF 3.18.3; production frontend build |
| API after deployment | Health 200; icon library without login 401; unknown public icon 404; 15 minutes of logs without critical errors |
| Icon Management in the interface | The production items in 7.4 |

A successful migration proves the database change, **not** every application feature. Features checked only locally are listed in 7.4 and 19.3.

**2026-12-02 and 2026-12-03, releases `54bc756` to `297d88f` (local verification by the AI assistant; targeted tests; no production check by the AI assistant. Production acceptance of the releases up to `1aae6b3` is developer-reported, Section 20):**
- **Method:** each change was verified with the unit and browser tests of the files it touched (mocked API, Chromium), TypeScript and one production build with a placeholder API address. Backend changes (`6010d63`, `aa41997`, `5721f92`) were verified with targeted suites on the isolated test database. **No full frontend or backend regression was run** for these releases.
- **Added permanent tests:** `test_legal_date_integrity.py` (including concurrency), manual-entry and MPA-create proposal tests, `test_public_meat_eligibility.py` (collection and detail; inactive, archived, deleted and unpublished MPAs; unreviewed statuses; latest selection; date setting on and off); `meatReporting`, `ordinanceNumber`, `reportSpatial`, `guidedValidation` unit tests; `Reports`, `AuthenticatedMapEffectiveness`, `PublicMapEffectiveness`, `OrdinanceLegalDates`, `GuidedValidation` browser suites.
- **Recorded results of the last two releases:** guided validation (`471537d`): `guidedValidation` 4/4, `ComplexForms` 5/5, `GuidedValidation` browser 4/4, `OrdinanceLegalDates` 10/10, `StaffProposals` 21/21, `MapEditor.add-mpa` 1/1, and further affected suites; axe without serious or critical findings with errors shown. Duplicate-submission guard (`297d88f`): `GuidedValidation` 6/6 (Admin and Staff: three clicks in one instant send one request; a failure allows one retry), `MapEditor.add-mpa` 1/1; a deliberate removal of the guard was detected (three requests).
- **Known failing tests carried forward (not caused by these releases, not fixed):** `ManualMpaEntryForm.test.ts` "Component Name *" (stale source assertion; fails at the parent commit too); `MeatAssessmentWorkflowIntegrationTests` (expects a bare list from a paginated endpoint); `Pwa.update.browser.test.ts` 2 of 6 (fail on an untouched copy); an intermittent focus failure in `Phase2FD`; and the historical frontend unit files and three `apps.api.tests` failures listed above.
- **Evidence (outside the repository, not committed):** `Documents\MPA_Evidence\2026-12-02_*` and `2026-12-03_Guided_Validation`, each with a `VERIFICATION.md` and screenshots in both themes.

**2026-12-07 and 2026-12-08, system polishing POL-01 to POL-06 (`49b08cc` to `71957b5`; local verification by the AI assistant; developer-accepted after local review; no production check):**
- **Method:** targeted unit and browser suites of the files each change touched (mocked API, Chromium) and, for the backend rules of POL-01 and POL-05, targeted Django suites on the isolated test database. TypeScript checks and local production builds were part of the workflow (a local build needs `MPA_ALLOW_INSECURE_API=true` because of the LAN development API address), but their results are not recorded in the available records. **No full frontend or backend regression was run.** Exact pass counts per suite were not kept in the repository records and are not restated here.
- **Permanent tests added or extended (from the commits):**
  - POL-03/06: `recordProposalPlan`, `recordProposalSubmission`, `mpaMetadataChanges`, `recordMetadataPatch` unit tests; `MpaRecordEditing`, `StaffProposals`, `MapEditorWorkspaceActions`, `GuidedValidation` browser suites.
  - POL-01/02: backend `test_mpa_create_operation`, `test_mpa_operations` and `apps/api/tests.py` (create, update and proposal refusals; unrelated-edit preservation; pending-proposal compatibility); `spatialComponentTypes`, `mpaClassificationStyle`, `publicMeatEffectiveness` unit tests; `PublicMapEffectiveness`, `PublicMapSelectionLabels` browser suites.
  - POL-02b: a `MapEditor` source test for the shared labels; `MapMarkers` browser suite applies the View Map rule to both pages.
  - POL-04/05: `establishmentDate` unit tests (Manila date, held future date, partly typed date); backend tests for direct edits, the API and proposals revalidated at approval; `StaffProposals` browser cases.
- **Recorded results:** `PublicMapSelectionLabels` ran a clean 30/0 after POL-02a, its first clean full run (earlier runs each had one different flaky test that passed alone). The POL-02a header layout was measured at eight window sizes with no clipping or horizontal overflow (`screenshot/POL-02a/README.md`). Legend scrolling was reachable in 27 of 27 measured cases.
- **Baseline failures (not caused by POL; verified during POL-01/02 on an unmodified `git archive` copy of the then-current HEAD, `49b08cc`):** frontend unit files `authority` (4), `identity` (2), `researchClients` (2), `researchRequests` (2), `LogoutConfirmDialog` (1), `welcomeSession` (1), `ManualMpaEntryForm` "Component Name *" (1), `MapEditor.historical` (1, a timeout; at the POL-03 stage it showed a "View Map" strict-mode violation); `Phase2FD` "Cancel returns focus" (intermittent; "AlertDialog returns focus" timed out once in a full file run and passed alone); backend `apps.api.tests` 3 failures (the historical three).
- **Evidence (untracked, fixture data only):** `screenshot/POL-01-02/`, `POL-02a/`, `POL-02b/`, `POL-03/`, `POL-04/`, Admin and Staff, Dark and Light, desktop and phone. All screenshots use mocked API responses and invented "Fixture" records; no backend or database was contacted.
- **Limitation:** the POL-02b safeguard that keeps Draft/Pending status chips beside drawn names is verified by a **source test only**; the fixture could not reproduce an Admin draft being loaded.

### 19.3 Not yet verified
- **Commits deployed without a recorded production check** (`aa41997`, `5721f92`, `471537d`, `297d88f`; Section 22.4): the developer confirmed on 2026-12-15 that both services run `71957b5`, which contains them, but no production check of these features is recorded. Before describing them as accepted in production, check at least: View Map and public map effectiveness with the date setting on and off; a public MEAT result absent for an unpublished MPA; guided validation on one form; a single submission after repeated clicks in manual MPA entry.
- **Polishing commits** (`49b08cc`, `9d7e51e`, `f9e43b8`, `7f4b1b4`, `71957b5`; Section 22.5): pushed; no deployment recorded. Deploy the API with or before the frontend (POL-01 and POL-05 change backend validation; an old frontend on the new API would offer the earlier classes and get a refusal). After deployment check at least: a Staff "Propose change" creating the expected Pending requests; the classification choices offered (two adopted classes) and an earlier class kept on an unrelated edit; a future establishment date refused (and today accepted, by the Manila date); the three colour modes and legends on the public map, View Map and Map Editor; Map Editor name labels with a Draft/Pending chip; the calendar icon in Light and Dark; no retire/reactivate controls in the record form.
- **Developer-confirmed releases** (`0f64386` including `54bc756`, `1b30cdb`, `cc71d75`, `6010d63`, `1aae6b3`): accepted by the developer in production; the AI assistant has not checked them there, and no list of the scenarios inspected is recorded.
- A full frontend browser regression and a full backend suite on `297d88f` or on `71957b5`.
- Activity Icon Management in production: everything marked "Not checked" in 7.4; caching behind Render's CDN; physical phones and Safari.
- The security release in production beyond these confirmed checks: deployed commit, Admin login with code, session after a reload, public map and ordinance information, dashboard records, Researcher API retrieval, logout.
- Restoring a logical database export.
- Public ordinance corrections (`6796639`), on production:
  - the legal accuracy of the 9 production ordinances against their official texts (no review is recorded);
  - switching between MPAs, Do's/Don'ts, Retry and penalty display in the browser;
  - turning `showOrdinanceInformation` off and on, and a public update after a real correction, approval, retirement or deletion;
  - amended, repealed, replaced, future and undetermined states (no production record is in these states);
  - New Field Incident and the two maps on phones and tablets and in Light mode;
  - Staff repeal and replacement submission (verified locally only);
  - second-tab behaviour and throttling;
  - an installed PWA updating, and offline behaviour.
- The parts of the mandatory password change listed as not confirmed in production (12.13).
- A full frontend browser regression after 2026-11-23 (only targeted suites were run; the full backend suite was run on 2026-11-29).
- On production:
  - the full 7-day session;
  - all multi-tab scenarios;
  - PWA session persistence on physical devices;
  - throttling behind Render's proxy;
  - the Render staging checklist (no record that it was executed);
  - performance under real network conditions.

---

## 20. Production Deployment

| Component | Render service | Details |
|---|---|---|
| Frontend | **Static Site** `ppc-mpa-frontend` → `https://ppc-mpa-frontend.onrender.com` | Build `npm ci && npm run build`, publish `dist`. `VITE_API_BASE_URL` is set at build time. A rewrite `/* → /index.html` serves the app for every route. Cache headers are set per path (`/sw.js` no-cache, `/version.json` no-store, `/assets/*` immutable for one year, `/icons/*` with `max-age=86400, no-transform`) |
| API | **Docker Web Service** `ppc-mpa-api` → `https://ppc-mpa-api.onrender.com/api/v1` | `backend/Dockerfile` (`python:3.13-slim-bookworm` with GDAL, GEOS, PROJ; runs as a non-root user) started by **Gunicorn** (`config/gunicorn_conf.py`) with **one worker** (Render sets `WEB_CONCURRENCY=1`). Health check at `/api/v1/health/` |
| Database | Render **PostgreSQL 18.7** with **PostGIS 3.6.2**, Singapore | At the migration: 11 MPAs, 12 ordinances, 158 rules, 21 MB of 5 GB. Point-in-Time Recovery (three days). Set up by an operator: base schema → migrations 001–018 → validation scripts → `manage.py migrate identity` → `create_first_admin` → first sign-in with email verification → `bootstrap_protected_authority` → enrollment (`database/FRESH_DATABASE_INITIALIZATION.md`). Migration 019 was added on 2026-12-01 |
| Cache | Render **Key Value** (Redis-compatible), `CACHE_URL` | Required for production startup |
| Email | **Gmail SMTP** (app password, TLS) | Sends OTPs, enrollment codes and research notices |

- **Required configuration (names only):**
  - `DJANGO_SECRET_KEY`, `DATABASE_URL`, `CACHE_URL`;
  - `CORS_ALLOWED_ORIGINS`, `FRONTEND_BASE_URL`, `DJANGO_ALLOWED_HOSTS` (or Render's hostname);
  - the `EMAIL_*` settings and `DEFAULT_FROM_EMAIL`;
  - `EMERGENCY_RECOVERY_KEY_HASH`, `AUTHORITY_TOTP_ENCRYPTION_KEY`;
  - optionally `JWT_SIGNING_KEY` and `RESEARCH_API_TOKEN_HMAC_KEY`.

  Values are never committed.
- **Deployed source:** Render builds from the GitHub branch `backup/before-rollback`. **Auto-Deploy is off for both services**; each deployment is started by hand. The local `main` branch is an older line that has never been pushed.
- **Timeline:**
  - 2026-11-24: services created and configured, production keys generated locally and entered in Render, PWA icon headers fixed.
  - **Developer-confirmed:** both services running, database initialized and validated, Gmail SMTP working, first Admin registered, Protected Authority active, PWA tested on multiple devices.
  - 2026-11-28: the authentication fixes (`52540ff`, `1fd7189`) were deployed. The frontend bundle was checked anonymously (12.12 lists the developer-confirmed behaviour).
  - 2026-11-29: `6796639` and `7e2841e` were pushed and deployed by the developer. Both services were checked anonymously (Section 19).
  - 2026-11-30: `fad0315`, `80aca17` and `f7984f6` were pushed. The developer deployed both services at `f7984f6` and confirmed the mandatory password change (12.13). No migration, configuration or infrastructure change.
  - 2026-11-30: `e635bca` and `38aa55a` (DRF 3.18.3 and UTF-8 request bodies) were pushed. The API was deployed at `38aa55a`; Render deployed the unchanged frontend automatically (developer-reported). Render log: Docker build and start succeeded, one Gunicorn worker. Developer-confirmed: the seven checks in `backend/README.md` ("Dependency security"). No migration.
  - 2026-12-01: migration 019 was applied to production, then `56f2b31` (Icon Management, documentation and the merged security release) was pushed and deployed: API first, then frontend. Order for future releases that change the schema: migration → push → API → frontend.
  - 2026-12-02 to 2026-12-03: `54bc756` to `297d88f` were committed and pushed to GitHub. **Developer-reported (outside the Claude records):** the releases `0f64386` (containing `54bc756`), `1b30cdb`, `cc71d75`, `6010d63` and `1aae6b3` were deployed and inspected successfully in production. Deployment dates, the order of services and the commit running on each service were not recorded, and the AI assistant did not verify them. No migration was needed. **Not confirmed:** deployment and acceptance of `aa41997`, `5721f92`, `471537d` and `297d88f`. Because `aa41997` and `5721f92` change public MEAT responses, deploy the API before the frontend.
  - 2026-12-08: the polishing commits `49b08cc` (POL-03, POL-06), `9d7e51e` (POL-01, POL-02), `f9e43b8` (POL-02a), `7f4b1b4` (POL-02b) and `71957b5` (POL-04, POL-05) were committed and pushed to GitHub after developer acceptance. **Deployed:** on 2026-12-15 the developer confirmed that both services (`ppc-mpa-frontend`, `ppc-mpa-api`) run `71957b5`, which contains every commit from `aa41997` to `71957b5`; deployment dates were not recorded. No migration was needed. `49b08cc`, `f9e43b8` and `7f4b1b4` are frontend-only; `9d7e51e` and `71957b5` include backend rules, so the API must be deployed with or before the frontend.
  - 2026-12-15: the MEAT assessment lifecycle (`ce136c2`, migration 020) was committed and pushed; the push alone did not deploy (Auto-Deploy is off on both services). The same day migration 020 was applied to production and the lifecycle was deployed, in the order back up, apply and validate migration 020, deploy the API, then the frontend (`database/migrations/020_meat_assessment_lifecycle_PROCEDURE.md`; developer-confirmed 2026-12-16). Confirmed production checks: Section 22.6.
  - 2026-12-16 to 2026-12-17: the spatial area releases were committed and pushed: `310e4c9` (PostGIS as the single calculated-area authority, proj4 labelled estimates; API and frontend), `d0f94e8` (Map Editor spatial panel; frontend), `6128132` (public declared areas, public cache key `public:mpas:v3`; API and frontend) and `144b739` (Reports shows only the official MPA declared area; frontend). No migration, SQL or record change. **Deployed; developer-confirmed (desktop acceptance, reported 2026-12-19):** the developer deployed them and accepted them on desktop (Site 4: calculated 6.238 ha, declared 6.400 ha on the Public Map and View Map). Deployment dates and the exact commit each service runs are not recorded; they are to be verified in Render. **Verified (production, anonymous), 2026-12-19:** `GET /api/v1/public/mpas/` returned 9 MPAs, each with `declared_area_ha` on the MPA and `calculated_area_ha` and `declared_area_ha` on every component (Turtle Bay: 5 components, Site 4 6.2384 ha calculated, 6.4000 declared; Pambato Reef: 2 components), which is consistent with `6128132` or later (the fields prove compatibility, not an exact commit). The anonymous production frontend bundle contains the public declared-area mapping (`6128132`) and the Map Editor panel's "open version details to load" text (`d0f94e8`), consistent with `6128132` or later; `144b739` has no distinctive string and was not checked. Phone acceptance is not part of this confirmation: in the deployed version the per-component areas appear on phones only in Full details (2026-12-19 mobile audit). MOBILE-01 (Section 14, phone summary areas) addresses this (see the next entry).
  - 2026-12-19 to 2026-12-20: MOBILE-01 (phone summary areas, map credit and short-screen layout; Section 14) was committed and pushed as `cfa3fb7` (frontend-only; no API, migration, SQL or record change; rollback reference `144b739`). **Deployed; developer-reported (2026-12-20):** the developer reported that MOBILE-01 is deployed. **Developer-confirmed on a physical smartphone (2026-12-20):** the individual boundary component areas are now visible in the phone summary. This confirms only that item. The other MOBILE-01 behaviours (short-screen layout, map credit placement, Legend folding, 44 px controls, large-text sizes and landscape) have not been confirmed on a physical device; their evidence is the local browser tests and emulated screenshots of 2026-12-19. The deployment date and the exact frontend commit are not recorded; they are to be verified in Render.
- **Production state (developer-confirmed 2026-12-16):** migrations 001–020; the MEAT assessment lifecycle is deployed on both services (2026-12-15). Before that release both services ran `71957b5` with migrations 001–019. The exact commit each service now runs is to be verified in Render.
- **Rollback of the current release:** redeploy the previous version of a service and **keep migration 019**; earlier code works with it. The icon structures must not be dropped once icons exist.
- **Backups:** Point-in-Time Recovery was tested (19.2). Logical exports exist but have not been restore-tested.
- **Historical document:** `deploy/RENDER_STAGING_RUNBOOK.md` describes the plan before the first deployment.
- **Leftover files:** `deploy/rewrite-compat/` is a throwaway test harness from Phase D1 (the cookie architecture that was cancelled). It is not part of production.

---

## 21. System Flowcharts

**Files:** each diagram has a Mermaid source `docs/flowcharts/fc-NN-*.mmd`, an SVG in `rendered/`, a 4× PNG in `rendered/png/`, and a Google Docs PNG (≤ 24 MP) in `rendered/png-google-docs/`. All are committed (FC-00 to FC-11 in `b86de20`; FC-12 to FC-14 and the PNGs in `52540ff`). FC-04 and FC-09 were updated and re-rendered on 2026-11-29; FC-01a to FC-01c were added on 2026-11-30 (`25fd3ad`). On 2026-12-04 nine diagrams were revised and re-rendered after the consistency investigation: FC-00, FC-01b, FC-02, FC-03, FC-04, FC-07, FC-08, FC-09 and FC-12 (36 files; final status below). On 2026-12-13 FC-00 and FC-09 were corrected again and re-rendered (8 files; "After closure" below).

**Conventions:**
- `flowchart TD` in grayscale (Mermaid "neutral" theme).
- Shapes: rounded Start/End, rectangles for processes, diamonds for decisions with labelled branches, parallelograms for input/output, cylinders for database writes, double-bordered boxes for references to other flowcharts, dashed boxes for errors.
- No endpoint paths, function names or HTTP codes in the diagrams.
- FC-13 is a `stateDiagram-v2`.

**Figure numbers** (supplied by the developer at closure, 2026-12-04; the research group owns the numbering): FC-00 Figure 3.3; FC-01a, FC-01b and FC-01c Figures 3.4a, 3.4b and 3.4c (two sheets); FC-02 to FC-14 Figures 3.5 to 3.17 in order. The superseded FC-01 has no figure number.

| ID | Title (file header) | Actors | Key decisions and outcomes | Main references |
|---|---|---|---|---|
| FC-00 | Overall System Flowchart (parent) | Public User, Researcher, Staff, Administrator | Who uses the system → FC-1a to FC-1c / FC-9 / FC-7, FC-8; role → shared modules (FC-3, 4, 5, 6, 11) and Admin-only functions: FC-12 account management, and a separate box for system settings and audit logs; Staff changes → FC-2; only protected actions on Admin accounts → FC-10 | `routes.tsx`, `navigation.ts` |
| FC-01 | User Authentication and Role-Based Access (**superseded** by FC-01a to FC-01c; describes the system before persistent sign-in) | Admin, Staff | Kept for history; do not use in the manuscript | `identity/views.py`, `Login.tsx` |
| FC-01a | Session Restoration (Figure 3.4a) | Admin, Staff | Application opened → saved session? → renew and check account → restored, refused, or temporary failure (kept; on protected pages, Try again or Sign in again); without a session, protected pages lead to login and public pages stay available | `AuthContext.tsx`, `sessionRestore.ts`, `ProtectedRoute.tsx` |
| FC-01b | Login and Verification (Figure 3.4b) | Admin, Staff | Enter email and password (no agreement checkbox; a notice links the Terms and Privacy Policy) → email verified? → code → purpose → session issued → account information received? | `identity/views.py`, `services.py`, `Login.tsx` |
| FC-01c | Authorized Access, Renewal and Logout (Figure 3.4c, two sheets) | Admin, Staff | Password change required? → role; logout confirmed, cancelled or unconfirmed; per-request authentication, then authorization; renewal | `authentication.py`, `permissions.py`, `client.ts`, `RequiredPasswordChange.tsx` |
| FC-02 | Staff Proposal and Admin Approval | Staff, Admin | Valid without saving? (errors or a required confirmation → revise or confirm) → duplicate pending? → Pending → Admin decision; independent revalidation; approval refused if stale or invalid; public-visibility or legal-impact confirmation by the reviewing Admin, independent of the requester's; a refused approval leaves the request Pending; reject requires a reason and a new request | `domain/services/approvals/` |
| FC-03 | MPA Record and Spatial Boundary Management | Admin, Staff | New record with legal basis, components and optional establishment date → coordinates provided? (no → continue without geometry; no boundary version only if geometry, source text and declared area are all absent); coordinate format (DD/DMS/DDM; UTM 51N or source text only); at least 3 points → single-ring polygon; GeoJSON text for revisions; server checks; Admin applies or Staff goes through FC-2; Current + Verified, previous becomes Historical | `MapEditor.tsx`, `boundary_versions.py` |
| FC-04 | Ordinance Management | Admin, Staff | Register, correct, amend/replace/repeal with optional activity icons; server checks including the effective-date floor and legal-date correction integrity; one confirmation decision for confirmable ordinance-number and legal-impact warnings (confirm or decline; non-confirmable failures cannot be overridden); delete (password, dependencies, merge, force delete) | `BackendOrdinances.tsx`, `ordinance_commands.py` |
| FC-05 | Field Incident Reporting and Review | Staff, Admin | Draft → required details → Pending Review → return or approve → operational status changes → Archived (Admin only); public summary | `incidents.py` |
| FC-06 | MEAT Management-Effectiveness Assessment | Staff, Admin | 48 items → server check → Submitted → return or Mark Reviewed (checked again) → result calculated when read → latest active reviewed shown publicly; separate Admin deactivate/reactivate branch with a required reason (2026-12-15, 11.7) | `meat.py` |
| FC-07 | Researcher Access Request and Credential Issuance | Researcher, Admin | Datasets and records requested → reject or approve (no wider than requested) → claim email delivered? (re-issue) → claim valid? → matched records awaiting confirmation? → accept, or decline (grant revoked, live claims invalidated) → explicit claim → credential shown once → FC-8 | `access_requests.py` |
| FC-08 | Researcher API Request Authorization | Research client | One sheet. Before authentication (unlogged): credential not in the URL → network-address limit → credential and grant valid. After authentication (logged): credential ∩ grant datasets → credential limit → read-only → list filter valid, if applicable → eligible records within the grant → list (possibly empty) or single record (generic not found); temporary limit-service unavailability; dataset table in the manuscript | `research/views.py` |
| FC-09 | Public Information Access | Public User | Welcome once per tab → server publication rules: MPA information setting → active and not archived → per component, eligible Current or newest eligible Historical boundary; legacy geometry only if no boundary versions exist → every main component? → map coloured by the selected mode (Component Type by default, MPA Classification, or Management Effectiveness) → details (ecosystems if enabled) → Reviewed MEAT result, absent or not calculable (date only if enabled) → generalized incidents → legal section if enabled (or why withheld) → reporting contacts | `PublicMapViewer.tsx`, `publication.py` |
| FC-10 | Protected Authority: Enrollment and Step-Up Authorization | Admin | A: assignment (command line / API only); B: enrollment (password → email code → secret → TOTP); C: protected action (holder? → password and code → same action within 120 s) | `authority_*.py` |
| FC-11 | Ecosystem Inventory and Verification | Admin (Staff view only) | Add or edit (blocked while Verified); baseline or monitoring (date); verify (release checks; one baseline) → researchers through FC-8 | `ecosystems.py` |
| FC-12 | Admin User Account Management | Admin | Basic checks → affects an Admin? → holder protection → FC-10 → last usable Admin / reactivation deadline → save, end sessions → FC-1a to FC-1c; emergency recovery path (key → target → FC-10 → suspend, temporary password shown once) | `account_services.py` |
| FC-13 | Boundary Version Lifecycle (state diagram) | Admin, Staff | Draft, Pending, Current, Rejected, Historical, each with its verification status | `lifecycle.py`, `boundary_versions.py` |
| FC-14 | Research Credential Rotation and Revocation | Admin | Inspect; issue directly; rotate (active and not expired; grant usable); revoke credential; revoke dataset → FC-8 | `research/services.py` |

**Final status (2026-12-04, closure).** All 15 flowchart groups were reviewed by the developer (with ChatGPT) against the consistency handover, and every planned diagram revision was made and accepted. **No mandatory diagram revision remains.** Full record, finding resolutions and accepted wording: `docs/flowcharts/FLOWCHART_CONSISTENCY_HANDOVER.md`, Section 0. The investigation-stage classifications remain in its Section 2.

| Figure | Diagram | Final treatment |
|---|---|---|
| 3.3 | FC-00 | Diagram revised (FC-1a to FC-1c reference; FC-12 subprocess; settings and audit logs separate; only protected Admin-account actions to FC-10); manuscript revisions prepared |
| 3.4a | FC-01a | Retained |
| 3.4b | FC-01b | Diagram revised ("Enter email and password"); manuscript wording corrected (as recorded in the developer's final matrix) |
| 3.4c | FC-01c | Both sheets retained |
| 3.5 | FC-02 | Diagram revised (four labels: required confirmation, revise or confirm, public visibility or legal impact, Admin's own confirmation); manuscript revisions prepared |
| 3.6 | FC-03 | Diagram revised (legal basis, optional establishment date, "Coordinates provided?", "Continue without geometry"); manuscript revisions prepared |
| 3.7 | FC-04 | Diagram revised (inputs and icons, effective-date floor, legal-date integrity, one generalized confirmation decision); manuscript revisions prepared |
| 3.8 | FC-05 | Diagram retained; manuscript clarification (browser check before submission, authoritative server check) |
| 3.9 | FC-06 | Diagram retained in the 2026-12 review; manuscript clarification (84 maximum; 63 is the Level 4 minimum, not the maximum or denominator; result display rules). **Revised 2026-12-15 for the MEAT lifecycle (11.7): Admin deactivate/reactivate branch, Active conditions in the server checks, latest active Reviewed result; uncommitted; matching manuscript text not prepared** |
| 3.10 | FC-07 | Diagram revised (datasets and records; claim validated before accept or decline; decline only for matched records); manuscript revisions prepared |
| 3.11 | FC-08 | Major structural revision (one sheet; unlogged before authentication, logged after); manuscript explanation and six-dataset eligibility table prepared (13.4, 13.5) |
| 3.12 | FC-09 | Partial structural revision (publication setting, per-component boundary order, legacy only without versions, disclosure settings, MEAT states); manuscript revisions prepared |
| 3.13 | FC-10 | Diagram and manuscript retained |
| 3.14 | FC-11 | Diagram retained; optional manuscript clarification (no public ecosystem values; Verified records through the Researcher API) |
| 3.15 | FC-12 | Cross-reference revised ("FC-1a to FC-1c Authentication and session handling at next sign-in"); five manuscript cross-reference corrections applied (developer-confirmed) |
| 3.16 | FC-13 | Diagram retained; minor manuscript clarification (a failed approval may leave a version Pending; Researcher API uses Current and Verified only) |
| 3.17 | FC-14 | Diagram and manuscript retained |
| — | FC-01 | Superseded by FC-01a to FC-01c; kept as history; not a manuscript figure |

**Counts:** 15 groups reviewed; 9 diagrams revised (36 files: Mermaid, SVG, PNG and Google Docs PNG each); 6 groups retained without diagram change (FC-05, FC-06, FC-10, FC-11, FC-13, FC-14); FC-01a and both FC-01c sheets also retained.

**Manuscript status:** the manuscript is kept in Google Docs by the developer and was not inspected or edited by the AI assistant. Only the five FC-12 cross-reference corrections are explicitly developer-confirmed as applied. The developer's final matrix records the FC-01b manuscript wording as corrected. The other revisions are prepared; their insertion is not confirmed.

**Accepted presentation limitations:** one edge crossing each in FC-03 and FC-08 (layout only). The FC-09 "Server publication rules" title is moved left by an embedded SVG style rule; viewers that ignore embedded styling may show it centred, while the PNGs include the adjustment. SVG labels may render blank in Word, LibreOffice or Inkscape; use the PNGs.

**No new flowcharts are needed** for Analytics & Reports, guided validation, duplicate-submission protection, View Map information retrieval or assessment-date disclosure; these are explained in prose. A dedicated Activity Icon Management diagram is **deferred**; the feature is explained in prose (7.4). Existing figure assignments are preserved; no new FC or figure numbers are assigned. All flowchart decisions are resolved and implemented (handover Section 9): FC-08 uses one sheet with a dataset-eligibility table and keeps both request-limit checks; FC-04 has one generalized confirmation decision (ordinance number in use, change in legal standing) while non-confirmable failures stay on the error path; FC-09 loading failures are described in prose; FC-00 has no FC-14 or Analytics box (O6); FC-00 and FC-12 now use the FC-1a to FC-1c reference (O5).

**After closure (2026-12-13 correction).** The 2026-12-04 closure applied to the system as of `297d88f`. After the POL polishing (`71957b5`) a limited documentation correction was made; no new consistency investigation was opened (handover Section 0.7):
- **FC-00:** "Public visitor" → "Public User" (branch label and end node). Structure unchanged.
- **FC-09:** "Visitor" → "Public User" throughout. The map node now reads "Show MPA on map, coloured by the selected mode: Component Type (default), MPA Classification, or Management Effectiveness (latest Reviewed MEAT result, where available)" (POL-02). Structure, decisions and publication logic unchanged.
- Both were re-rendered with Mermaid 11.4.1 using the original output conventions (the renderer first reproduced the committed files byte for byte). Mermaid source, SVG, PNG and Google Docs PNG changed for each; figure numbers are unchanged (3.3 and 3.12). The manuscript figure text should be updated to match; insertion is not confirmed.
- **FC-03** is unchanged: POL-03 (Staff edits through the same form, mapped to existing proposal types), POL-05 (no future establishment date) and POL-06 (lifecycle only through workspace actions) do not change its flow, and **FC-02** already covers Staff proposals and Admin approval; they are explained in prose (6.2, 6.3, 8.1). FC-03 shows existing boundaries revised by pasted GeoJSON; the record form's data-entry correction of coordinates (an older Admin path, now also available to Staff as a proposal, 6.3) is not drawn, and whether to mention it in the manuscript is the developer's decision.
- Other diagrams use "Admin" as the short form of Administrator, which this document accepts. No new flowchart or figure number is assigned.

**Notes that remain true:**
- **FC-01:** superseded on 2026-11-30 by FC-01a, FC-01b and FC-01c, which show persistent sign-in, temporary failures, mandatory password change, cross-tab behaviour and logout outcomes. FC-01c has two sheets for readability. Off-page connectors are drawn as home plates at render time.
- **FC-12:** "end the account's sessions" remains correct: password changes, administrative resets, emergency recovery, account removal, and email, role, suspension or deactivation changes revoke **all** sessions of the affected account. Only ordinary logout ends a single login family (12.13).
- **FC-09:** the "Ecosystems" section is always empty in practice (Section 14).

---

## 22. Development History and Methodology

### 22.1 Method
Development was **iterative and incremental**, carried out in short, bounded phases with the AI coding assistant (Claude Code).
- **Phase structure:** each phase followed planning → (read-only investigation) → developer approval → focused implementation → targeted tests → developer's manual visual and functional review → **developer-authorized commit** (made by the developer, or by the AI assistant when the developer authorizes that commit).
- **Developer rules:**
  - The AI commits or pushes only with explicit authorization for that commit or push. The developer performs production database operations and deployments manually.
  - No automatic move to the next phase.
  - Defects are reproduced before they are fixed.
  - Failures are not called "pre-existing" without baseline evidence.
  - Secrets and the real database stay untouched; tests run on disposable `test_` databases.
- **Adjustment after very long runs:** on 2026-11-22 the developer flagged a 5-hour run with repeated full regressions. Later phases used targeted tests and kept full regressions for checkpoints.

The practice had short iterations, continuous feedback from the developer, incremental delivery and regular verification. This describes how the software was built. **It is not an approved research methodology**; the research group states and justifies its own.

### 22.2 Milestones (commits on `backup/before-rollback`)

| Dates (2026) | Milestone | Commits |
|---|---|---|
| Before Oct 31 | "Phase 12" prototype; details not recoverable | `5a6ce52` (baseline) |
| Oct 31 – Nov 1 | Moved from browser storage to the backend as the authority: MEAT, incidents, notifications, users | `c4db23e` … `4de572f` |
| Nov 1–3 | Hardening: emergency recovery, throttling, Redis cache, public caching, request limits, email OTP MFA, email verification, production email, token revocation | `e682d7e` … `e747fe2` |
| Nov 3 | Rollback incident: work preserved on `backup/before-rollback`, which became the working branch | `b5abd99` |
| Nov 4–8 | MPA entry restored; ordinance registration and legal layer; spatial workflow | `717ec80` … `078dd39` |
| Nov 7–10 | Research Data Access API R1–R10 | `ba1e46b` … `d158848` |
| Nov 10–15 | UI redesign (design system, shell, screens, maps, public pages), accessibility, motion, **Light Mode** (D5) | `6290d62` … `3a3641b` |
| Nov 16–17 | Presentation polish (welcome and theme veil), marine wallpaper and glass, installable PWA, project rules file (CLAUDE.md) | `8e7f568`, `c396635`, `5d7d207`, `af335c4` |
| Nov 17–19 | Phase 2B: Staff proposals and Admin approvals | `787d803` |
| Nov 19–20 | Phase 2C: targeted researcher access (dataset + record grants) | `ff13e01` |
| Nov 20 | Phase 2D: PWA improvements and security | `d2350ff` |
| Nov 20–21 | Phase 2E: Map Editor consolidation; role-aware lifecycle | `202745e`, `57ac929`, `f4e7813` |
| Nov 21–23 | Phase 2F: UI/UX audit; public map; dedicated mobile explorer | `22f5229`, `9a4efda` |
| Nov 23 | Phase 3: security (audit-log fix, claim link, Protected Authority, account removal, Claude Red F1–F3) | `d9455e8` |
| Nov 23 | Performance O1 and O2 | `de58cc9` |
| Nov 24 | Form labels and reporting guidance; deployment preparation; **Render deployment** | `39e0600`, `f34db96`, `2b924fb` |
| Nov 25 | Logout confirmation dialog | `bee8321`, `a7d5cc5` |
| Nov 27 | Chapter 3 flowcharts FC-00 to FC-11 | `b86de20` |
| Nov 28 | Session reliability Phase B; FC-12 to FC-14 and PNG exports | `52540ff` |
| Nov 28 | Persistent sign-in and cross-tab coordination | `1fd7189` |
| Nov 29 | Public ordinance information and map corrections | `6796639` |
| Nov 30 | Mandatory password change restored; login and session issuance in one transaction | `80aca17`, `f7984f6` |
| Nov 30 | FC-01 revised into three authentication figures | `3b49a94`, `25fd3ad` |
| Nov 30 | Security release: DRF 3.18.3, UTF-8 JSON request bodies | `e635bca`, `38aa55a` |
| Nov 30 – Dec 1 | Activity Icon Management; migration 019; production release | `0602f62`, `3f252dc`, `3975d96`, `2ffb73c`, `56f2b31` |
| Dec 1 | Knowledge base consolidation and flowchart consistency handover | `3aee7d8` |
| Dec 2 | IT expert interface feedback, Phase 1 and 2 (22.4) | `54bc756`, `0f64386`, `1b30cdb` |
| Dec 2 | MPA establishment dates in registration and ordinance workflows (UX-11) | `cc71d75` |
| Dec 2 | Ordinance legal dates and legal-date correction integrity (UX-11B) | `6010d63` |
| Dec 2 | Analytics & Reports: MEAT results, spatial data, pagination, exports | `1aae6b3` |
| Dec 2 | View Map MEAT result; public MEAT eligibility; assessment-date disclosure setting enforced | `aa41997`, `5721f92` |
| Dec 3 | Guided form validation; manual MPA duplicate-submission protection | `471537d`, `297d88f` |
| Dec 4 | Knowledge base revision and post-revision flowchart handover | `416b52e` |
| Dec 4 | Flowchart revisions finalized: nine diagrams revised, all 15 groups reviewed (Section 21) | `58cedb5` |
| Dec 5 | Chapter 4 ERD documentation: technical reference and manuscript set (Section 5.9) | Not committed (`docs/erd/`, untracked) |
| Dec 7–8 | POL-03 shared record form; POL-06 lifecycle correction (22.5) | `49b08cc` |
| Dec 8 | POL-01 classification policy; POL-02 shared map interface; POL-02a responsive header; POL-02b Map Editor labels | `9d7e51e`, `f9e43b8`, `7f4b1b4` |
| Dec 8 | POL-04 theme-aware date inputs; POL-05 establishment date validation | `71957b5` |
### 22.3 Architectural decisions
- **SQL owns the schema;** Django models are unmanaged.
- **Two roles only.** Researchers are API clients. Protected Authority is a status, not a role.
- **Boundary authority:** per-component boundary versions, not MPA-level geometry.
- **Legal vs administrative status:** kept separate. Declared areas and calculated areas are kept separate.
- **Approvals:** Admin self-review is allowed (migration 010).
- **Researcher access:** requests never grant access directly; grants can only narrow a request.
- **Activity icons:** stored in PostgreSQL rather than in files or the browser, with images that never change, so rules and history always show what was recorded.
- **Classification policy (POL-01, 2026-12-08):** two adopted whole-MPA classes for new assignments; earlier and legacy values preserved, never migrated or inferred; enforced as a service rule without a schema change.
- **One interface per task (POL-02, POL-03):** one shared map interface for the three general-purpose maps and one MPA record form for both management roles; role differences are in the submit step and in server authorization, not in separate screens.
- **Security scope freeze (2026-11-23):** "a university capstone, not a production-grade institutional identity platform". Institutional recovery was deferred.
- **Authentication persistence (2026-11-28):** the simplest option was chosen, `localStorage` plus cross-tab coordination. The HttpOnly-cookie and same-origin proxy architecture was cancelled.

### 22.4 IT expert feedback and releases after `56f2b31` (2026-12-02 to 2026-12-03)

An IT expert reviewed the system and gave interface and usability feedback, identified as UX-01, UX-02 and so on. The complete feedback list is **not stored in the repository**; this section records only what the commits and the developer's instructions show. Production status per release is given in the table; "developer-confirmed" means reported by the developer, not checked by the AI assistant (Section 20).

| Feedback | What was done | Commit | Status |
|---|---|---|---|
| UX-01, UX-02 | Public entry points: "Admin & Staff Login" in the public header; restricted-access card removed from the Landing page | `54bc756`, `0f64386` | Implemented; deployed, developer-confirmed |
| UX-04 | Login agreement checkbox replaced by a Terms and Privacy notice under "Log in" (12.2) | `54bc756`, `0f64386` | Implemented; deployed, developer-confirmed |
| UX-06 | Page headers no longer overlap; figure strips integrated into page headers | `54bc756`, `0f64386`, `1b30cdb` | Implemented; deployed, developer-confirmed |
| UX-07, UX-08, UX-09, UX-12, UX-13, UX-25 | Pointer-cursor policy (UX-07 partly), figure layout, Analytics & Reports header, Ordinances pagination (UX-13), Refresh placement, notification preview, System Settings actions at the bottom of the page (UX-25) | `1b30cdb` | Implemented; deployed, developer-confirmed |
| UX-11 | MPA "Date established" in registration and in the ordinance workflows | `cc71d75` | Implemented; deployed, developer-confirmed |
| UX-11B | Ordinance enactment and effectivity dates; legal-date correction integrity | `6010d63` | Implemented; deployed, developer-confirmed |
| Tooltip recommendation | **Developer's clarification:** it concerns guided form validation and error recovery (marking invalid fields, scrolling to and focusing the first one), not hover tooltips. Implemented as guided validation (Section 15) | `471537d` | Implemented, verified (local); production acceptance not confirmed |
| "API Name" | **Provisional interpretation (developer):** probably a technical question about how OTP email is delivered, not a request to change the system. The answer is in Section 3.1: the system's own REST API (Django REST Framework), codes generated and verified internally, Gmail SMTP for delivery only. To be confirmed with the IT expert | — | No change made |
| UX-17 to UX-22 | Cosmetic improvements | — | **Deferred** by the developer |
| Persistent local storage of unfinished forms | — | — | **Not introduced** (excluded by the developer) |

Other corrections found by the developer in the same period, not IT expert items: MEAT results in Analytics & Reports (`1aae6b3`); View Map effectiveness, public MEAT eligibility and the assessment-date setting (`aa41997`, `5721f92`); manual MPA duplicate submissions (`297d88f`).

Feedback identifiers not named above (for example UX-03, UX-05, UX-10, UX-14 to UX-16, UX-23, UX-24) have **no recorded status** in the repository. Their status must come from the developer's own feedback record.

### 22.5 System polishing POL-01 to POL-06 (2026-12-07 to 2026-12-08)

A polishing cycle after the IT expert releases. Each item was implemented, verified locally with targeted tests (19.2), reviewed and **accepted by the developer locally** before commit, then pushed. **Deployed:** the developer confirmed on 2026-12-15 that both services run `71957b5`, so every item is in production (Section 20); deployment dates were not recorded. No item needed a database migration.

| Item | What changed | Where described | Commit | Layer |
|---|---|---|---|---|
| POL-01 | Whole-MPA classification policy: only Locally Managed MPA and NIPAS Protected Seascape newly assignable; earlier and legacy values kept; pending proposals grandfathered. Component-type colours and glyphs for spatial component visualization | 6.1, 6.9 | `9d7e51e` | Backend + frontend |
| POL-02 | Shared map interface (list, search, selected header, legend, colour modes) for the public map, View Map and Map Editor; Component Type default | 6.9, 14 | `9d7e51e` | Frontend |
| POL-02a | Responsive map header (container queries) and dashboard band insets | 6.2, 15 | `f9e43b8` | Frontend |
| POL-02b | Map Editor name labels consistent with View Map; Draft/Pending chips kept | 6.2 | `7f4b1b4` | Frontend |
| POL-03 | Shared Administrator and Staff MPA record form; Staff edits become existing proposal types; `MpaMetadataDialog` removed; changed-only Admin save with conflict check | 6.3, 8.1 | `49b08cc` | Frontend |
| POL-04 | Theme-aware calendar icons on all native date/time inputs | 9, 15 | `71957b5` | Frontend (CSS) |
| POL-05 | No future MPA establishment date; Asia/Manila calendar date; revalidated at approval | 6.3, 8.1 | `71957b5` | Backend + frontend |
| POL-06 | Record lifecycle correction: unsaved in-form Retire/Reactivate removed; lifecycle only through workspace actions | 6.2 | `49b08cc` | Frontend |

**Developer decisions recorded with the cycle:** Component Type as the default colouring; the component palette, including the low-contrast Buffer Zone colour; a reduced fill for parent components; earlier classes kept as recorded; grandfathering of proposals pending before POL-01; a held future establishment date kept on unrelated edits; future-dated pending proposals refused at approval (no grandfathering for POL-05).

### 22.6 MEAT assessment lifecycle (2026-12-15)

A corrective data-integrity enhancement, not part of the polishing cycle. Planned from an investigation of the repository at `f8c3b64`, approved by the developer, then implemented. **Committed in `ce136c2` and pushed after developer acceptance (local review of tests and 14 screenshots); deployed to production on 2026-12-15 after migration 020 (developer-confirmed 2026-12-16).** Behaviour: Section 11.7.

| Layer | Change |
|---|---|
| Database | Migration 020 with validation script and procedure (`database/migrations/020_meat_assessment_lifecycle*`) |
| Backend | `set_meat_assessment_lifecycle` service; inactive checks in edit, save, submit, return and review; `deactivate/` and `reactivate/` endpoints (Admin); list filters `lifecycle` and `status`; active-only public and research selectors; review-time ordering |
| Frontend | Lifecycle filter, badges, notice and actions in Management Effectiveness; `MeatLifecycleDialog`; active-only Analytics & Reports and Dashboard figures |
| Documentation | Backend READMEs, CLAUDE.md, this knowledge base, ERD set (M7, master, counts), FC-06 |

**Developer decisions:** lifecycle actions in all four workflow statuses; no MPA re-check on reactivation; in-app notification to the submitting Staff member; Active / Inactive / All filter with Active as the default; tie-break on review time; no server cache invalidation (none exists for MEAT); no application deletion.

**Verification (local only; isolated `test_` database built from the SQL files including 020):**
- New backend tests: `apps.api.test_meat_lifecycle` (authorization, reasons, every workflow status, frozen inactive records, filters, public fallback, same-date ordering, no lifecycle data in public or research output, SQL guards, re-application of 020) and `apps.api.test_meat_lifecycle_concurrency` (real concurrent transactions: deactivation against review, return, submission, edit, answer saving and direct response writes, in both orders; duplicate lifecycle actions). Research: inactive assessments omitted and lifecycle details never exposed. `apps.api.test_meat_lifecycle_migration` (disposable databases): 020's first application leaves existing assessments and responses unchanged and Active; validation and repeat runs keep an Inactive decision; fresh and upgraded schemas are identical.
- Backend regression `apps.api apps.domain apps.research apps.identity.test_migration_verification apps.core`: 985 tests; the same four failures as the unchanged `f8c3b64` baseline (966 tests), no new failure after adjusting the migration 019 test to the presence of 020. Full `apps.identity`: 343 tests, OK (the new RESTRICT link to `users` breaks no account test).
- Frontend: production build succeeds (local, with the LAN API override); typecheck clean; MEAT scoring 12/12 (unchanged); unit tests for workflow, public effectiveness, reporting and pagination pass; browser tests for the lifecycle page (dark, light, phone), MEAT interaction, complex forms, Reports and both map effectiveness views pass (two timing failures under load passed on an isolated re-run).
- **Not verified locally:** the migration on the local development database `ppc_mpa` (not applied there).

**Production verification (release 2026-12-15; developer-confirmed 2026-12-16; only these checks are confirmed):**
- Migration 020 executed successfully, and its structural verification (the read-only post-check) passed.
- Existing assessment records and their responses were preserved.
- An assessment was deactivated successfully.
- The deactivation reason is shown in the assessment details modal.
- After the deactivation, the map's Management Effectiveness result for that MPA changed from "Under Establish" to "No Reviewed Assessment".
- Not recorded as confirmed: the remaining Step 8 acceptance checks (1–4), timings, and the exact commit each Render service runs (to be verified in Render; repository HEAD is not assumed to be deployed).

---

## 23. Manuscript Accuracy Guidelines

1. **Describe as implemented:** everything in Sections 6–16 that isn't marked partial, dormant or reserved.
2. **Replace these outdated descriptions:**
   - "sessions end when the tab closes" (sessionStorage) → persistent sign-in (Section 12);
   - "the Render deployment was not executed" → deployed;
   - "requester and reviewer must differ" → Admin self-review is allowed;
   - "boundaries stored as MPA geometry" → component boundary versions;
   - "users accept the Terms and Conditions with a checkbox before logging in" → a notice states that logging in means agreement (12.2);
   - "Analytics & Reports does not include MEAT results" → it shows Reviewed results calculated by the server (Section 16);
   - "View Map always shows no reviewed assessment" → it shows the latest published Reviewed result (6.9);
   - "the assessment-date setting has no effect" → it withholds public evaluation dates and age (11.5);
   - ordinance dates as "Adoption/Approval/Effectivity" only → Enacted and Effectivity are entry fields; corrections are integrity-checked (7.2);
   - "the map is coloured by classification or effectiveness" → three modes, Component Type by default, shared by the public map, View Map and Map Editor (6.9);
   - MPA types such as Marine Sanctuary or Marine Reserve as current choices → only Locally Managed MPA and NIPAS Protected Seascape can be newly assigned; earlier values remain on existing records (6.1);
   - "Staff use a separate metadata dialog" or "Staff and Admin have different MPA forms" → one shared record form; Staff edits become proposals (6.3);
   - "components can be retired or reactivated in the MPA record form" → only through the workspace lifecycle actions (6.2);
   - "any establishment date can be entered" → no future date, judged by the Asia/Manila calendar date (6.3);
   - "Guest", "Public visitor" or "Visitor" as a participant → Public User.
3. **Don't describe these dormant structures as features:**
   - ordinance section management;
   - document upload or `source_documents`;
   - `ordinance_spatial_*` and map references;
   - `mpa_geometries`;
   - MPA `pending`/`review` statuses;
   - approval action `delete`;
   - authority `transfer`/`recovery`;
   - ordinance retire/reactivate screens.
4. **Participants, roles and access mechanisms:** use the four participant names **Administrator**, **Staff**, **Public User** and **Researcher** (not "Guest", "Public visitor" or "Visitor"). Administrator and Staff are the only two authenticated management roles. A Public User is anonymous. A Researcher is an API client, not a user role. Protected Authority is an additional Administrator security assignment (a step-up check), not a separate role.
5. **Ordinances are entered by hand.** The system does **not** extract, OCR or legally interpret ordinance documents.
6. **Areas:** declared legal area (from ordinances) and GIS-calculated area (`ST_Area`) are different values. Calculation never replaces the legal value.
7. **Environmental reporting** means manually entered field incident reports and ecosystem inventory records. It is **not** real-time environmental monitoring or sensing.
8. **MEAT results are not software evaluation results.** MEAT scores rate MPA management effectiveness. Software quality or usability evaluation, if any, is a separate research activity and is not documented here.
9. **Formats:** the API returns JSON and GeoJSON. Excel, ZIP and attributes-only spreadsheets are **generated in the browser** by the Research Data Explorer.
10. **Testing:** the developer's software tests (Section 19) are not formal research evaluation, stakeholder surveys or user-acceptance studies.
11. **Deployment claims:** only claim behaviour that is confirmed (Section 20). Don't claim 7-day, multi-tab or device PWA persistence has been verified, or claim production performance figures.
12. **Public interface:** the public map shows ordinance information, rules and pictograms, within the disclosure rules. Don't claim that it shows ecosystem values, unpublished MPAs or a consolidated legal text.
13. **Activity Icon Management:** describe it as implemented and deployed. Don't claim image replacement, Staff management, file storage on a server disk, or production confirmation of the items marked "Not checked" in 7.4.
14. **Database:** **42 application-owned tables** (39 SQL-owned domain tables + 3 Django `identity_*` tables; 44 public tables in a fresh database), migrations 001–020 in production (020, the MEAT lifecycle, applied 2026-12-15, developer-confirmed; 11.7). Use the 13 modular manuscript ERD figures (M1, M2, M3a, M3b, M4a, M4b, M5a, M5b, M6, M7, M8a, M8b, M8c) and the 7 overview panels from `docs/erd/manuscript/`, and state the runtime status of legacy, partial, dormant and reserved structures beside them (5.9). A successful migration is not evidence that every feature was tested in production.
15. **Sections of the manuscript to review:** ERD, schema and data dictionary (`activity_icons`, `custom_icon_id`); architecture and technology stack (Pillow, DRF 3.18.3, icon image endpoint, and the API and email distinctions in 3.1); authentication and login; MPA registration and establishment dates; ordinance registration, correction and legal integrity; Staff proposals and Admin approvals; field incident validation and submission; MEAT integrity and result display; public information and disclosure controls; Analytics & Reports; Activity Icon Management; guided validation and duplicate-submission protection; MPA classification and component-type map colouring (POL-01, POL-02); the shared record form and Staff proposals (POL-03); establishment-date rules (POL-05); user roles and participant names table; user-interface documentation; security; deployment; limitations; and the flowcharts listed in Section 21.
16. **Confirm from the research group's own records:**
   - the four research objectives;
   - the respondents, evaluation instruments and results;
   - official MEAT guidebook conformance;
   - the official office contact details;
   - which MPAs and ordinances are officially in scope;
   - any figure numbering (the developer supplied Figures 3.3 to 3.17 for the flowcharts at closure; Section 21).
17. **Deployment status of recent features:** the releases up to `1aae6b3` may be described as deployed, citing developer confirmation, not independent verification. Describe `aa41997`, `5721f92`, `471537d`, `297d88f` and the polishing commits `49b08cc` to `71957b5` (POL-01 to POL-06) as implemented, verified locally and pushed until the developer confirms their deployment (Section 20). A GitHub push is not a deployment. Developer acceptance after local review is not production confirmation. The MEAT assessment lifecycle (`ce136c2`, migration 020) may be described as deployed on 2026-12-15, citing developer confirmation; describe as verified in production only the checks listed in Section 22.6.
18. **MEAT score:** the maximum total cumulative score is 84 (48 items). 63 is the **minimum total score** for Level 4 (Institutionalized), not the maximum and not an automatic qualification: Level 4 also requires Levels 1–3, all Level 4 threshold items at full points, and an MPA age of at least 7 years. Results are calculated by the server whenever they are read; no score is stored.
19. **Architecture:** the REST API is the system's own (Django REST Framework). Do not describe Gmail as the source or verifier of one-time codes, and do not equate emailed codes with the authenticator-app codes of Protected Authority (Section 3.1).

---

## 24. Known Limitations and Unverified Information

| Item | Classification |
|---|---|
| `aa41997`, `5721f92`, `471537d`, `297d88f` (Section 22.4) | Implemented and verified (local); **deployed** (both services at `71957b5`, developer-confirmed 2026-12-15, not independently verified) |
| Polishing commits `49b08cc` to `71957b5` (POL-01 to POL-06, Section 22.5) | Implemented, verified (local), developer-accepted, pushed; **deployed** (both services at `71957b5`, developer-confirmed 2026-12-15, not independently verified) |
| MEAT assessment lifecycle (migration 020, Section 11.7) | Implemented and verified (local, isolated test database); developer-accepted after review of screenshots; committed (`ce136c2`) and pushed; **migration 020 applied to production and the lifecycle deployed on 2026-12-15** (developer-confirmed; confirmed production checks in Section 22.6); not applied to the local development database `ppc_mpa` |
| After a lifecycle action, pages already open elsewhere (maps, Dashboard, Analytics & Reports) and reports already downloaded keep the older result until refreshed or revisited; the public MEAT endpoints send no cache headers (unchanged) | Accepted architecture limitation (11.7) |
| Reverting to a backend older than the lifecycle work after Inactive assessments exist would count them again in public, research and report results | Deployment risk; documented in the migration 020 procedure |
| A database superuser, or direct SQL `DELETE`, can bypass the lifecycle guards; there is no application deletion | Out of scope by decision (11.7) |
| Map Management Effectiveness colouring in View Map and the Map Editor uses the public projection, so it covers publicly listed MPAs only (legend note explains it) | Current implementation limitation (accepted, POL-02) |
| Buffer Zone component colour has weak contrast on the Street basemap | Accepted presentation limitation (POL-02) |
| POL-02b Draft/Pending chip safeguard verified by a source test only | Unverified in a real draft-loading scenario |
| FC-00 and FC-09 corrected 2026-12-13 (Public User; FC-09 three map colour modes); the matching manuscript figure text for Figures 3.3 and 3.12 is not confirmed as updated | Manuscript follow-up (Section 21) |
| Chapter 4 ERD set in `docs/erd/` is finalized but **not committed**; it is derived from repository files, not compared with the production database | Pending developer commit; production schema equivalence unverified (5.9) |
| View Map's effectiveness item uses the public projection: an active MPA that is not publicly listed shows no result there, and dates follow the public setting (6.9) | Current implementation limitation (by design of `aa41997`) |
| Dashboard aggregates receive an empty assessment list (`Dashboard.tsx`, `getDashboardAggregates(…, [])`); the visible Dashboard MEAT counts use real data and are correct | Code hygiene; deferred |
| Guided validation not yet applied to Ecosystem record entry and User Management | Deferred |
| Analytics & Reports shows "total score N" without "/ 84", while the public summary and results page show "N / 84" | Minor presentation difference; not a defect (11.5) |
| Ordinance correction cannot change Adoption or Approval dates; historical date-role names are only displayed | Deferred (UX-11B) |
| After a failed MPA reload on the Ordinances page, other linked MPAs show "Unavailable" until Refresh; "primary · primary" remains in the older Staff "Affected MPAs" list and the legal-standing panel. (The earlier item "the Map Editor Admin metadata save sends the whole form" is superseded: since POL-03 the Admin save sends changed fields only with a conflict check. Whether raw server error text can still appear was not re-checked.) | Deferred minor items (UX-11) |
| IT expert items UX-17 to UX-22 (cosmetic) | Deferred IT expert recommendations (22.4) |
| Public map shows no ecosystem values, and only the latest amendment of an ordinance | Current implementation limitation |
| Admin map area (sphere) is about 0.41% above the public and PostGIS area (ellipsoid) | Known inconsistency; GIS area standardization is a separate outstanding task |
| Components added after initial MPA entry (Map Editor, approved Staff proposals) can never receive an establishing ordinance: the create and update APIs have no such field; only manual MPA entry assigns it. Such components show "no establishing source recorded" | Outstanding workflow gap (REPORT-05A); not implemented |
| Removing an ordinance's link to an MPA is refused when a component's establishing ordinance cites it, but not when a boundary version's source cites it (`_validate_association_removal_dependencies`), so a boundary source can point to an ordinance no longer linked to the MPA (the PDF then gives it in full) | Outstanding backend guard gap (REPORT-05A); confirmed from code, not reproduced |
| A boundary source ordinance is accepted even when soft-deleted (`_resolve_source_ordinance` does not filter `deleted_at`), unlike a component's establishing ordinance | Outstanding minor validation inconsistency (REPORT-05A) |
| Other pages that use `space-y` around the page header may overlap it | Unverified; not measured |
| Public ordinance information, shared pictograms, the New Field Incident header and the ecosystem wording | Verified (local); deployed; partly verified (production, anonymous); the three reported issues are developer-confirmed and closed. Remaining production checks: Section 19.3 |
| Mandatory password change could not be completed (regression `a237d2f`) | Resolved: deployed at `f7984f6`; the Staff workflow is developer-confirmed in production (12.13) |
| Ordinance retire/reactivate has no screen | Current implementation limitation |
| Flowchart presentation: one accepted edge crossing each in FC-03 and FC-08; FC-09's group-title position relies on an embedded SVG style rule (PNGs unaffected); SVG labels may render blank outside browsers (Section 21) | Accepted presentation limitation; not a functional issue |
| Insertion of the prepared flowchart manuscript revisions into the Google Docs manuscript, except the five FC-12 cross-references (developer-confirmed) and the FC-01b wording (recorded as corrected in the developer's matrix) | Unverified; the manuscript is outside the repository |
| Activity Icon Management (7.4) | Implemented, verified (local) and deployed 2026-12-01; partly developer-confirmed in production (table in 7.4). Image replacement and a server-side image cache purge do not exist by design |
| Logical database exports | Created, not restore-tested. Point-in-Time Recovery is verified |
| `BackendOrdinanceAdminTools.tsx` is never imported (unreachable) | Current implementation limitation (code hygiene) |
| Development-tool dependency advisories (17.3) | Deferred maintenance; not a production blocker |
| `LIST_SERIALIZER_ERRORS_AS_DICT` compatibility setting must be replaced before DRF 3.20 | Deferred maintenance |
| A legal boundary revision requires pasting GeoJSON text (typed coordinates only for new MPAs and for data-entry corrections in the record form, 6.3); no draft discard; approval requests can't be cancelled | Current implementation limitation |
| Some System Settings have no effect: notification preferences, assessment frequencies, notify on returned assessment, conservation overview (Section 16). The public assessment-date setting is enforced since `5721f92` | Current implementation limitation |
| About half of `MapEditor.tsx` is unreachable legacy code; several components are never imported | Current implementation limitation (code hygiene) |
| 13 empty placeholder files (`seed_demo_*`, `reconstruct_real_mpas`, `ingest_ordinance_sources`, their tests, `ordinancePresentation.ts`) | Current implementation limitation; origin unrecoverable |
| Refresh token in `localStorage`; sliding 7-day refresh with no absolute maximum; Admin self-review; no per-account login lockout | Accepted architectural or security trade-off |
| Protected Authority nomination, step-down and revocation have no screens; first holder via command line | Accepted (security scope freeze) |
| Institutional or break-glass authority recovery; authority `transfer`/`recovery`; approval action `delete`; MPA `pending`/`review`; ordinance sections and provenance tables; `mpa_geometries` | Dormant or reserved functionality |
| Production checks listed in 19.3, including the full 7-day session; multi-tab and device PWA persistence; throttle behaviour behind Render's proxy; production performance; final Android PWA install outcome; staging checklist execution | Unverified production behaviour |
| `ThemeTransition` browser test is intermittently flaky; three historical `apps.api.tests` failures remain (re-run 2026-11-29); no full frontend browser regression after 2026-11-23 and no full backend suite after 2026-11-30; failing tests listed in 19.2 for `ManualMpaEntryForm` "Component Name *", `MeatAssessmentWorkflowIntegrationTests`, `Pwa.update` (2 of 6) and an intermittent `Phase2FD` focus test | Unverified or open test items |
| Reason for the Nov 3 rollback; contents of the empty files; roadmap Phases 3–4; ChatGPT-side manuscript discussions | Information unavailable from the source code or records |
| Four research objectives; proposal-stage design; evaluation instruments and results; official MEAT guidebook conformance; official contact details | Research information requiring confirmation from the research group |

**Corrected earlier and not current defects:**
- Audit Logs loading error.
- Claim link breaking on refresh.
- Emergency recovery being unavailable.
- Weak passwords.
- Refresh replay.
- Sessions lost when a tab closes or during temporary outages.
- Other tabs logged out by a refresh in one tab.
- `last_login_at` not recorded after MFA login.
- PWA icon re-encoding by the CDN.
- Public map claiming that no ordinance was recorded.
- Icon file names shown instead of pictograms.
- Password change impossible after an administrative reset.
- Custom activity icons unavailable.
- Analytics & Reports without MEAT results (`1aae6b3`; deployed; developer-confirmed).
- View Map "Management Effectiveness" always empty (`aa41997`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15).
- Public MEAT endpoints not checking whether an MPA is published (`aa41997`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15).
- Assessment-date setting without effect (`5721f92`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15).
- Manual MPA entry able to send the same record twice on repeated clicks (`297d88f`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15).
- Repeated "Ordinance No." prefix in Reports and map ordinance details (`1aae6b3`, `aa41997`).
- Component Retire/Reactivate controls in the MPA record form that were never saved (POL-06, `49b08cc`; deployed: both services at `71957b5`, developer-confirmed 2026-12-15).
- A separate, inconsistent MPA metadata dialog for Staff (POL-03, `49b08cc`; replaced by the shared record form).
- Legacy zone-style classifications drawn in the colours of current classes (POL-01, `9d7e51e`; each recorded value now has its own colour).
- No name labels in the Map Editor (POL-02b, `7f4b1b4`).
- Map Editor header pushing its actions onto a separate row on laptop screens (POL-02a, `f9e43b8`).
- Black calendar icon on dark date inputs (for example "Occurred at (if known)"), and the MEAT date input forced to a dark scheme in Light mode (POL-04, `71957b5`).
- Future MPA establishment dates accepted (POL-05, `71957b5`).

(All items above from POL-01 to POL-06: deployed; both services at `71957b5`, developer-confirmed 2026-12-15.)

---

## 25. Knowledge-Verification Summary

| Area | Basis |
|---|---|
| Architecture, modules, roles, database, workflows, MEAT rules, Researcher API | Implemented (source re-checked for this document: MEAT constants, authentication storage and coordination, backend login-family validation) |
| Authentication changes (Phase B, persistence, cross-tab) | Implemented (`52540ff`, `1fd7189`); verified locally (identity suite 311/311, browser scenarios against the local backend); deployed frontend bundle confirmed anonymously; behaviour developer-confirmed in production |
| Security assessment and remediation | Historical session records (2026-11-23) plus current code |
| Performance | Historical local measurements (2026-11-23) |
| Deployment | Developer-confirmed (2026-11-24 to 2026-12-01) plus anonymous production checks (2026-11-24, -28, -29); later releases up to `1aae6b3` developer-reported only (Section 20) |
| Activity Icon Management | Implemented (`0602f62`, `3f252dc`); verified locally; migration and release developer-performed; interface partly developer-confirmed (7.4) |
| Public ordinance information, mandatory password change, security release | Implemented; verified locally; deployed; partly confirmed in production (19.2, 19.3) |
| Releases `54bc756` to `297d88f` (22.4) | Implemented (source re-checked 2026-12-04 for the changed modules); verified locally with targeted tests (19.2). Up to `1aae6b3`: deployed, developer-confirmed (not independently verified). `aa41997` to `297d88f`: deployed at `71957b5` (developer-confirmed 2026-12-15) |
| Polishing POL-01 to POL-06 (22.5) | Implemented (source re-checked 2026-12-13 at `71957b5`: `services/mpas.py`, `lib/mpaClassificationStyle.ts`, `lib/spatialComponentTypes.ts`, `components/spatial/`, `ManualMpaEntryForm.tsx`, `lib/mpaMetadataChanges.ts`, `lib/establishmentDate.ts`, `styles/globals.css`, `SimpleMapView.tsx`); verified locally with targeted tests; developer-accepted after local review; pushed; deployed at `71957b5` (developer-confirmed 2026-12-15) |
| ERD documentation (5.9) | `docs/erd/` reference and manuscript index (uncommitted); schema files unchanged between its baseline `58cedb5` and `71957b5` (checked with `git diff`) |
| Architecture clarification (API groups, OTP generation and delivery, Render services, tile providers) | Implemented (`config/urls.py`, `identity/services.py`, `lib/mapTiles.ts`); hosting per Section 20 |
| MEAT score maximum (84) | Catalogue seed (`database/migrations/005_meat_catalog_seed.sql`: 48 items, 84 points, 18 threshold items) and backend calculation |
| IT expert feedback status | Commits and developer instructions; the complete feedback list is not in the repository |
| Flowcharts | Repository files (`docs/flowcharts/`), generated from code-verified inventories; checked against `297d88f`; nine revised and accepted by the developer on 2026-12-04, all 15 groups reviewed (Section 21; handover Section 0). Re-read against `71957b5` on 2026-12-13; FC-00 and FC-09 corrected and re-rendered the same day (Section 21; handover Section 0.7) |
| Research objectives, evaluation, proposal content | **Not available.** Must be supplied by the research group |

*End of document.*
