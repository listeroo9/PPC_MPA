
  # PPC MPA w/ staff

  This is a code bundle for PPC MPA w/ staff. The original project is available at https://www.figma.com/design/tmLBBSMiEg3KYhncTOZJHE/PPC-MPA-w--staff.

  ## Running the code

  Run `npm i` to install the dependencies.

  Run `npm run dev` to start the development server.
  

## Progressive Web App (installable)

The frontend is installable on supported desktop and mobile browsers. It is **not** an offline system: records, maps and approvals stay on the server, nothing is queued or saved offline, and an offline launch shows a static "You are offline" page.

- **Files**: `public/manifest.webmanifest`, `public/offline.html`, `public/icons/*` (PNG copies of the approved `src/assets/PWA_*.jpg`, regenerated with `node scripts/generate-pwa-icons.mjs`), `src/sw/sw.template.js` (worker source), `scripts/vitePwaBuild.ts` (build step), `src/app/lib/serviceWorker.ts` (registration and update detection), `src/app/components/PwaUpdatePrompt.tsx` and `ChunkErrorBoundary.tsx` (user-controlled update UI).
- **Production builds only.** `npm run build` emits `sw.js` and `version.json` and adds `<meta name="mpa-build">` to `index.html`, all carrying one build identifier derived from the emitted asset names (it changes when any application asset changes). The dev server registers no service worker.
- **Caching rules**: the worker caches only the exact hashed `/assets/*` files and `/icons/*.png` of its own build (cache-first, bounded). It never intercepts or stores API calls, authenticated requests, non-GET requests, query-string URLs, other origins or navigations. Nothing private is ever written to Cache Storage.
- **Updates** are user-controlled: a new build raises a "new version" prompt; the page reloads only after the user chooses Reload. sessionStorage (session and welcome flags) survives the reload.
- **Tests**: `npm run test:pwa` (unit tests plus the two-build browser test, which builds the app twice into a temp directory and needs Playwright Chromium).
- **Deployment requirements (verify on the production host)**: HTTPS; SPA fallback for unknown paths but **not** for real files (`/sw.js`, `/version.json`, `/manifest.webmanifest`, `/assets/*`); `Cache-Control: no-cache` for `sw.js`, `version.json`, `manifest.webmanifest`, `offline.html` and `index.html`; long-lived immutable caching for `/assets/*`.
- **Manual install**: Chrome/Edge desktop: install icon in the address bar (or menu, Install app). Android Chrome: menu, Install app / Add to Home screen. iOS Safari: Share, Add to Home Screen (iOS ignores the manifest icons and uses the 180px apple-touch-icon).
- **API URL guard**: `npm run build` fails unless `VITE_API_BASE_URL` is set (`.env.local` or the build environment; see `.env.example`). `https` URLs are accepted; plain `http` is accepted only for loopback hosts (local production preview). An `http` LAN URL needs the explicit build-time opt-in `MPA_ALLOW_INSECURE_API=true`; a public deployment must use `https` (an HTTPS-served app cannot call an `http` API). `npm run dev`, `dev:lan` and `vite preview` are not affected. Rules and tests: `scripts/apiBaseUrlGuard.ts`, `src/app/lib/apiBaseUrlGuard.test.ts`.
