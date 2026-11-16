import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { FlaskConical, LogIn, Map } from 'lucide-react';

import { authTokenStore } from '../api/tokenStore';
import { useAuth } from '../contexts/AuthContext';
import { Button } from '../components/ui/button';
import { HeroMedia } from '../components/public/HeroMedia';
import { PublicHeader } from '../components/public/PublicHeader';
import { PublicWelcome } from '../components/public/PublicWelcome';
import { AboutSection } from '../components/landing/AboutSection';
import { usePublicShapes } from '../components/landing/art';
import { MapMoment, ProtectedWaters } from '../components/landing/ProtectedWaters';
import { EffectivenessSection, ResearchersSection, SiteFooter, StartBand } from '../components/landing/ProgramSections';
import { claimPublicWelcome, releasePublicWelcome } from '../lib/publicWelcome';
import { goToSection } from '../lib/sectionAnchor';
import { usePublicSystemSettings } from '../lib/systemSettings';

/**
 * The public Landing, as an editorial page: the hero (owned by the route entrance, never by scroll reveal), About, Understand protected
 * waters, the map moment, effectiveness and reporting, researchers, the three ways in once more, and the footer. Every section below the
 * hero is one scroll-reveal unit; see components/landing.
 */
export default function Landing() {
  const navigate = useNavigate();
  const { hash } = useLocation();
  const { isAuthenticated } = useAuth();
  const { settings } = usePublicSystemSettings();
  const shapes = usePublicShapes();

  useEffect(() => {
    if (isAuthenticated) navigate('/dashboard', { replace: true });
  }, [isAuthenticated, navigate]);

  // The one-time public welcome: decided once, the first time the Landing mounts in this tab (lib/publicWelcome.ts). The page renders and loads
  // underneath it; the page is inert while it is up, and focus goes to the start of the page when it leaves.
  const [welcome, setWelcome] = useState(() => claimPublicWelcome({ hash, signedIn: isAuthenticated || authTokenStore.getRefreshToken() !== null }));
  const page = useRef<HTMLDivElement>(null);
  const welcomeWasUp = useRef(welcome);
  useLayoutEffect(() => {
    if (welcome) {
      page.current?.setAttribute('inert', '');
    } else {
      page.current?.removeAttribute('inert');
      // focus can only land once the page is no longer inert: the logical start of the public page
      if (welcomeWasUp.current) document.getElementById('home')?.focus({ preventScroll: true });
    }
    welcomeWasUp.current = welcome;
  }, [welcome]);
  const finishWelcome = useCallback(() => { releasePublicWelcome(); setWelcome(false); }, []);

  // Arriving from another public page by "/#about" (the router put the hash in the URL before this page mounted).
  useLayoutEffect(() => {
    if (hash === '#about') goToSection('about', { instant: true });
  }, [hash]);

  return (
    <>
    <div ref={page} className="min-h-dvh bg-canvas text-fg">
      <a href="#home" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:text-fg">Skip to main content</a>
      <PublicHeader systemName={settings.systemInformation.name} current="home" about="page" signedIn={isAuthenticated} links={[]} showAccount={false} />

      <main id="home" tabIndex={-1} className="outline-none">
        {/* The hero sits on dark ocean imagery in BOTH themes: it re-applies the dark tokens for its subtree (the marine identity stays; everything below it follows the theme). */}
        <section aria-labelledby="landing-title" data-theme="dark" className="relative isolate overflow-hidden border-b border-line bg-canvas text-fg">
          <HeroMedia />
          <div className="motion-page-enter relative mx-auto grid min-h-[calc(100dvh-3.5rem)] max-w-7xl content-center gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,.8fr)] lg:items-center lg:gap-16 lg:px-8 lg:py-20">
            <div className="max-w-2xl">
              <p className="flex items-center gap-3 text-sm font-medium uppercase tracking-[0.18em] text-fg-secondary">
                Puerto Princesa
                <span className="h-px w-10 bg-line-strong" aria-hidden="true" />
              </p>
              <h1 id="landing-title" className="mt-4 font-display text-[2.75rem] font-semibold leading-[1.05] tracking-tight text-fg sm:text-6xl lg:text-7xl">
                Marine Protected <span className="text-link">Areas</span>
              </h1>
              <p className="mt-6 max-w-xl text-base leading-7 text-fg-secondary sm:text-lg">
                Explore the spatial and public management information behind Puerto Princesa&apos;s Marine Protected Areas, including locations, boundaries, ecosystems, conservation guidance, and available legal information.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Button asChild size="lg" className="h-12 px-6 text-base">
                  <Link to="/view-map"><Map aria-hidden="true" />Explore the map</Link>
                </Button>
                <Button asChild size="lg" variant="secondary" data-hero-cta="secondary" className="h-12 px-6 text-base">
                  <Link to="/researchers"><FlaskConical aria-hidden="true" />Researcher Portal</Link>
                </Button>
              </div>
            </div>

            <aside aria-labelledby="restricted-title" data-hero-surface="card" className="glass-strong w-full max-w-md rounded-lg p-6 lg:ml-auto">
              <p className="text-sm font-medium text-fg-secondary">Restricted access</p>
              <h2 id="restricted-title" className="mt-2 text-xl font-semibold text-fg">Admin &amp; Staff login</h2>
              <p className="mt-2 text-sm text-fg-secondary">Authorized management tools for the MPA management office.</p>
              <Button type="button" className="mt-5 h-12 w-full text-base" onClick={() => navigate('/login')}>
                <LogIn aria-hidden="true" />Log in
              </Button>
            </aside>
          </div>
        </section>

        <AboutSection description={settings.systemInformation.description} />
        <ProtectedWaters feature={shapes.feature} />
        <MapMoment shapes={shapes.all} published={shapes.published} />
        <EffectivenessSection />
        <ResearchersSection />
        <StartBand />
      </main>
      <SiteFooter settings={settings.systemInformation} />
    </div>
    {welcome && <PublicWelcome name={settings.systemInformation.name} onDone={finishWelcome} />}
    </>
  );
}
