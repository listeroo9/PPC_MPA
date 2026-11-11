import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Anchor, CheckCircle2, FlaskConical, Leaf, LogIn, Map, MapPinned, Shield } from 'lucide-react';

import { useAuth } from '../contexts/AuthContext';
import { Button } from '../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { HeroMedia } from '../components/public/HeroMedia';
import { PublicHeader } from '../components/public/PublicHeader';
import { usePublicSystemSettings } from '../lib/systemSettings';

const exploreItems = [
  { title: 'MPA Information', description: 'Explore protected area locations, boundaries, zone types, and public descriptions.', icon: MapPinned },
  { title: 'Marine Ecosystems', description: 'Learn about mangrove, seagrass, and coral reef coverage where information is available.', icon: Leaf },
  { title: 'Management Zones', description: 'Understand how protected areas are organized into different conservation and use zones.', icon: Anchor },
  { title: 'Conservation Guidance', description: 'Review practical guidance for responsible activity in and around protected areas.', icon: Shield },
  { title: 'Legal Basis', description: 'View public ordinance and legal-basis information when it is available for an MPA.', icon: CheckCircle2 },
];

export default function Landing() {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const { settings } = usePublicSystemSettings();
  const [showAbout, setShowAbout] = useState(false);

  useEffect(() => {
    if (isAuthenticated) navigate('/dashboard', { replace: true });
  }, [isAuthenticated, navigate]);

  return (
    <div className="min-h-dvh bg-canvas text-fg">
      <a href="#home" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:text-fg">Skip to main content</a>
      <PublicHeader systemName={settings.systemInformation.name} current="home" onAbout={() => setShowAbout(true)} signedIn={isAuthenticated} links={[]} showAccount={false} />

      <main id="home" tabIndex={-1} className="outline-none">
        <section aria-labelledby="landing-title" className="relative isolate overflow-hidden border-b border-line">
          <HeroMedia />
          <div className="relative mx-auto grid min-h-[calc(100dvh-3.5rem)] max-w-7xl content-center gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,.8fr)] lg:items-center lg:gap-16 lg:px-8 lg:py-20">
            <div className="max-w-2xl">
              <p className="flex items-center gap-3 text-sm font-medium uppercase tracking-[0.18em] text-fg-secondary">
                Puerto Princesa
                <span className="h-px w-10 bg-line-strong" aria-hidden="true" />
              </p>
              <h1 id="landing-title" className="mt-4 text-5xl font-semibold leading-[1.05] tracking-tight text-fg sm:text-6xl lg:text-7xl">
                Marine Protected <span className="text-link">Areas</span>
              </h1>
              <p className="mt-6 max-w-xl text-base leading-7 text-fg-secondary sm:text-lg">
                Explore the spatial and public management information behind Puerto Princesa&apos;s Marine Protected Areas, including locations, boundaries, ecosystems, conservation guidance, and available legal information.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Button asChild size="lg" className="h-12 px-6 text-base">
                  <Link to="/view-map"><Map aria-hidden="true" />Explore the map</Link>
                </Button>
                <Button asChild size="lg" variant="outline" className="h-12 px-6 text-base">
                  <Link to="/researchers"><FlaskConical aria-hidden="true" />Researcher Portal</Link>
                </Button>
              </div>
            </div>

            <aside aria-labelledby="restricted-title" className="w-full max-w-md rounded-lg border border-line bg-surface p-6 lg:ml-auto">
              <p className="text-sm font-medium text-fg-secondary">Restricted access</p>
              <h2 id="restricted-title" className="mt-2 text-xl font-semibold text-fg">Admin &amp; Staff login</h2>
              <p className="mt-2 text-sm text-fg-secondary">Authorized management tools for the MPA management office.</p>
              <Button type="button" className="mt-5 h-12 w-full text-base" onClick={() => navigate('/login')}>
                <LogIn aria-hidden="true" />Log in
              </Button>
            </aside>
          </div>
        </section>

        <section aria-labelledby="understand-title" className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
          <h2 id="understand-title" className="text-sm font-semibold uppercase tracking-[0.14em] text-fg-secondary">Understand protected waters</h2>
          <ul className="mt-6 grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-2 lg:grid-cols-5">
            {exploreItems.map((item) => (
              <li key={item.title} className="bg-surface p-5">
                <span className="flex items-center gap-2 text-base font-semibold text-fg"><item.icon className="size-5 text-link" aria-hidden="true" />{item.title}</span>
                <span className="mt-3 block text-sm leading-6 text-fg-secondary">{item.description}</span>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="border-t border-line pb-[var(--safe-bottom)]">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-6 text-sm text-fg-secondary sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <p>&copy; 2026 Marine Protected Areas</p>
        </div>
      </footer>

      <Dialog open={showAbout} onOpenChange={setShowAbout}>
        <DialogContent className="max-w-2xl">
          <DialogHeader className="text-left">
            <DialogTitle>About This System</DialogTitle>
            <DialogDescription>{settings.systemInformation.description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 text-sm leading-6">
            <div>
              <h3 className="mb-1 font-semibold">Purpose</h3>
              <p className="text-fg-secondary">This Web-GIS platform provides spatial information and management tools for Puerto Princesa&apos;s marine protected areas.</p>
            </div>
            <div>
              <h3 className="mb-1 font-semibold">Available information</h3>
              <p className="text-fg-secondary">Explore published MPA boundaries, locations, ecosystems, management effectiveness, and ordinance information through the public map.</p>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
