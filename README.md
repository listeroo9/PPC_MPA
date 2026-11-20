
  # PPC MPA w/ staff

  This is a code bundle for PPC MPA w/ staff. The original project is available at https://www.figma.com/design/tmLBBSMiEg3KYhncTOZJHE/PPC-MPA-w--staff.

  ## Running the code

  Run `npm i` to install the dependencies.

  Run `npm run dev` to start the development server.
  

## Progressive Web App (installable)

The frontend is installable on supported desktop and mobile browsers. It is **not** an offline system: records, maps and approvals stay on the server, nothing is queued or saved offline, and an offline launch shows a static "You are offline" page.

- **Files**: `public/manifest.webmanifest`, `public/offline.html`, `public/icons/*` (generated from the canonical artwork; see **Icons** below), `src/sw/sw.template.js` (worker source), `scripts/vitePwaBuild.ts` (build step), `src/app/lib/serviceWorker.ts` (registration and update detection), `src/app/components/PwaUpdatePrompt.tsx` and `ChunkErrorBoundary.tsx` (user-controlled update UI).
- **Icons**: the canonical artwork is `src/assets/PWA_512x512.png` (and the designer's own 192px rendering `src/assets/PWA_192x192.png`): a pre-rounded blue tile with transparent corners. `node scripts/generate-pwa-icons.mjs` (deterministic; uses the Playwright Chromium canvas, no extra package) writes `public/icons/`:
  - `icon-192.png`, `icon-512.png` (manifest `purpose: "any"`): exact copies of the two source files; the rounded tile and its transparency are kept.
  - `icon-maskable-192.png`, `icon-maskable-512.png` (`purpose: "maskable"`): Android crops these to its own shape (circle, squircle, teardrop) and only the centre circle of radius 0.40 is guaranteed visible, so they are full-bleed and fully opaque, with the tile's gradient extended to the edges and the logo re-centred and scaled to within 0.36 of the centre. No rounded corners are baked in.
  - `apple-touch-icon.png` (180px): iOS ignores manifest icons, applies its own rounding and fills any transparency with black, so it gets the same opaque, full-bleed composition (logo within 0.40).
  - `favicon-32.png`: the 512 artwork downscaled once (transparency is fine in browser tabs).
  The script refuses missing, non-PNG or wrongly sized sources and fails if the logo would touch the tile rim. The older `src/assets/PWA_*.jpg` artwork is kept but no longer used.
- **Production builds only.** `npm run build` emits `sw.js` and `version.json` and adds `<meta name="mpa-build">` to `index.html`, all carrying one build identifier derived from the emitted asset names (it changes when any application asset changes). The dev server registers no service worker.
- **Caching rules**: the worker caches only the exact hashed `/assets/*` files and `/icons/*.png` of its own build (cache-first, bounded). It never intercepts or stores API calls, authenticated requests, non-GET requests, query-string URLs, other origins or navigations. Nothing private is ever written to Cache Storage.
- **Updates** are user-controlled: a new build raises a "new version" prompt; the page reloads only after the user chooses Reload. sessionStorage (session and welcome flags) survives the reload.
- **Tests**: `npm run test:pwa` (unit tests plus the two-build browser test, which builds the app twice into a temp directory and needs Playwright Chromium). Icon checks: `src/app/lib/pwaManifest.test.ts` (sizes, PNG validity, opacity of maskable and Apple icons, maskable safe zone measured on the logo pixels, manifest references) and `src/app/lib/pwaIconGenerator.browser.test.ts` (the generator is deterministic, `public/icons` is its current output, invalid sources fail).
- **Deployment requirements (verify on the production host)**: HTTPS; SPA fallback for unknown paths but **not** for real files (`/sw.js`, `/version.json`, `/manifest.webmanifest`, `/assets/*`); `Cache-Control: no-cache` for `sw.js`, `version.json`, `manifest.webmanifest`, `offline.html` and `index.html`; long-lived immutable caching for `/assets/*`.
- **Manual install**: Chrome/Edge desktop: install icon in the address bar (or menu, Install app). Android Chrome: menu, Install app / Add to Home screen. iOS Safari: Share, Add to Home Screen (iOS ignores the manifest icons and uses the 180px apple-touch-icon).
- **API URL guard**: `npm run build` fails unless `VITE_API_BASE_URL` is set (`.env.local` or the build environment; see `.env.example`). `https` URLs are accepted; plain `http` is accepted only for loopback hosts (local production preview). An `http` LAN URL needs the explicit build-time opt-in `MPA_ALLOW_INSECURE_API=true`; a public deployment must use `https` (an HTTPS-served app cannot call an `http` API). `npm run dev`, `dev:lan` and `vite preview` are not affected. Rules and tests: `scripts/apiBaseUrlGuard.ts`, `src/app/lib/apiBaseUrlGuard.test.ts`.

### Testing the production PWA locally (`npm run preview:pwa`)

`npm run dev` is for development only: it never registers a service worker, so there is no offline page, update prompt or real install there.
The production PWA runs only from a production build:

```powershell
npm run preview:pwa                 # build, then serve http://127.0.0.1:4173 (Ctrl+C stops it)
npm run preview:pwa -- --no-build   # serve the last preview build again
npm run preview:pwa -- --port 4180  # another loopback port
```

- **What it does** (`scripts/pwaPreview.ts`): builds the real production frontend (with `sw.js`, `version.json`, the build meta and the manifest) into a temp folder (`%TEMP%\mpa-pwa-preview`, never the repository) and serves it with `vite preview` on **127.0.0.1 only** (other hosts are refused).
- **API**: the preview forwards `/api/*` to your local Django dev server (default `http://127.0.0.1:8000`, change with `--api-target`), and the build's API URL is the preview's own origin (`http://127.0.0.1:4173/api/v1`). The app therefore talks to one origin: no CORS change on the backend, no `.env` edits, and the loopback URL is the case the production API guard already accepts. Start Django first (`runserver`) for pages that need data. Open the preview at `http://127.0.0.1:4173` (not `localhost`), so the page and the API share one origin.
- **Inspect the service worker**: Chrome/Edge DevTools, Application tab: *Service workers* (status "activated and is running", scope `/`), *Manifest* (identity, icons and the *Installability* section), *Cache storage* (only `mpa-shell-<build>` with `/offline.html` and `mpa-static-v1` with `/assets/*` and `/icons/*`; never `/api`).
- **Offline**: DevTools, Network, *Offline*, then open any page: the static "You are offline" page appears. Switch back online and reload: the app returns.
- **Updates**: keep a preview tab open, stop the preview, change something and run `npm run preview:pwa` again. Back in the old tab (switch away and back, or wait for the hourly check), "A new version is available." appears; the page reloads only when you press *Reload*.
- **Stale workers**: test in a separate browser profile (for example `msedge --user-data-dir=%TEMP%\pwa-test-profile` or a Chrome guest window) and use DevTools, Application, *Storage*, *Clear site data* when you want a clean start. Never clear your normal profile for this. A worker installed on `127.0.0.1:4173` does not affect the dev server on `:5173` (a different origin).
- **Tests**: `npm run test:pwa` includes `src/app/lib/pwaPreview.test.ts` (safe defaults, loopback-only, no insecure opt-in) and `src/app/pages/PwaPreview.browser.test.ts` (the real preview workflow: manifest, worker, installability, offline page, no API caching, user-confirmed update).

### Mobile testing (secure context required)

Service workers and a real install need HTTPS or `localhost`. Opening the dev server or the preview from a phone by LAN address (`http://<PC-IP>:...`) is not a secure context, so the PWA cannot work there.

- **Android (recommended, no certificates, nothing exposed on the network)**: connect the phone by USB and forward the preview port with `adb reverse`, so the phone's own `127.0.0.1:4173` (a secure context) reaches the preview on the PC:
  1. Install the Android SDK Platform-Tools (`adb`) on the PC. On the phone enable *Developer options* and *USB debugging*, connect by USB and accept the debugging prompt.
  2. On the PC: start Django, run `npm run preview:pwa`, then `adb reverse tcp:4173 tcp:4173`.
  3. On the phone, open `http://127.0.0.1:4173` in Chrome, then menu, *Install app*. API calls travel through the same forwarded port to the preview and on to Django on the PC.
  4. Remove the forwarding afterwards with `adb reverse --remove tcp:4173`.
- **iOS**: there is no `adb reverse`, so an iPhone needs real HTTPS. The options are (a) trusted local HTTPS (a local certificate authority installed and trusted on the PC and on the iPhone, an HTTPS preview bound to the LAN address, and a firewall rule), or (b) a controlled HTTPS test deployment with a real certificate. Both need explicit approval first (trust settings, firewall and network exposure); nothing in this repository changes them. Public tunnels are not used.
- **Not automatic**: installing platform tools, enabling USB debugging, installing or trusting certificates, firewall rules and any LAN or public exposure are manual steps that need the owner's approval.
