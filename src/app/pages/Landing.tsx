import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../contexts/AuthContext';
import { Button } from '../components/ui/button';
import { Anchor, CheckCircle2, FlaskConical, Leaf, LogIn, Map, MapPinned, Shield, Waves } from 'lucide-react';
import logo from '../../assets/logo.png';
import whaleVideo from '../../assets/whale.mp4';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { usePublicSystemSettings } from '../lib/systemSettings';

const exploreItems = [
  { title: 'MPA Information', description: 'Explore protected area locations, boundaries, zone types, and public descriptions.', icon: MapPinned, color: 'bg-blue-100 text-blue-700' },
  { title: 'Marine Ecosystems', description: 'Learn about mangrove, seagrass, and coral reef coverage where information is available.', icon: Leaf, color: 'bg-emerald-100 text-emerald-700' },
  { title: 'Management Zones', description: 'Understand how protected areas are organized into different conservation and use zones.', icon: Anchor, color: 'bg-amber-100 text-amber-700' },
  { title: 'Conservation Guidance', description: 'Review practical guidance for responsible activity in and around protected areas.', icon: Shield, color: 'bg-teal-100 text-teal-700' },
  { title: 'Legal Basis', description: 'View public ordinance and legal-basis information when it is available for an MPA.', icon: CheckCircle2, color: 'bg-slate-100 text-slate-700' },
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
    <div className="mpa-public min-h-screen bg-slate-50 text-slate-900">
      <header className="mpa-home-header absolute inset-x-0 top-0 z-50 border-b border-white/10 bg-transparent">
        <div className="mx-auto flex min-h-16 max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <a href="#home" className="flex min-w-0 items-center gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
            <img src={logo} alt={`${settings.systemInformation.name} dolphin logo`} className="h-10 w-10 object-contain" />
            <span className="hidden min-w-0 sm:block"><span className="block truncate text-sm font-bold uppercase tracking-[0.16em] text-white">Marine Protected Areas</span></span>
            <span className="text-sm font-bold uppercase tracking-[0.12em] text-white sm:hidden">MPA</span>
          </a>
          <nav aria-label="Public navigation" className="flex items-center gap-1 sm:gap-2">
            <a href="#home" className="mpa-home-nav hidden rounded-md px-3 py-2 text-sm text-white/80 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white md:inline-flex">Home</a>
            <button type="button" onClick={() => navigate('/view-map')} className="mpa-home-nav hidden rounded-md px-3 py-2 text-sm text-white/80 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:inline-flex">Explore MPAs</button><button type="button" onClick={() => navigate('/researchers')} className="mpa-home-nav hidden rounded-md px-3 py-2 text-sm text-white/80 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:inline-flex">Researcher Portal</button>
            <button type="button" onClick={() => setShowAbout(true)} className="mpa-home-nav mpa-home-about rounded-md px-3 py-2 text-sm text-white hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">About</button>
          </nav>
        </div>
      </header>

      <main>
        <section id="home" className="mpa-home-hero relative overflow-hidden border-b border-white/10 bg-slate-950">
          <video className="mpa-home-video" autoPlay muted loop playsInline aria-hidden="true">
            <source src={whaleVideo} type="video/mp4" />
          </video>
          <div className="relative mx-auto flex min-h-screen max-w-7xl flex-col justify-between px-4 pb-6 pt-32 sm:px-6 sm:pb-8 lg:px-8 lg:pt-36">
            <div className="grid flex-1 items-center gap-12 lg:grid-cols-[1.15fr_.85fr]">
              <div className="max-w-2xl"><p className="mb-5 flex items-center gap-3 text-xs font-medium uppercase tracking-[0.22em] text-white/75">Puerto Princesa<span className="h-px w-8 bg-white/45" /></p>
              
               {/* TITLE */}
              <h1 className="mpa-home-title max-w-xl text-6xl uppercase text-white sm:text-7xl lg:text-[clamp(4.5rem,7.5vw,7.4rem)]">
                <span className="title-main">Marine</span>
                <br />
                <span className="title-main">Protected</span>
                <br />
                <span className="title-accent">Areas</span>
                </h1><p className="mt-8 max-w-lg text-sm leading-6 text-white/75 sm:text-base">Explore the spatial and public management information behind Puerto Princesa's Marine Protected Areas, including locations, boundaries, ecosystems, conservation guidance, and available legal information.</p></div>
              
              {/* LOGIN BOX */}
              <div className="mpa-access-card ml-auto w-full max-w-md rounded-xl border border-white/20 bg-transparent p-6 shadow-2xl backdrop-blur-md sm:p-7"><p className="text-[10px] font-bold uppercase tracking-[0.28em] text-white/65">Restricted access</p><h2 className="mt-4 text-2xl font-light text-white">Admin &amp; Staff Login</h2><div className="mt-8 space-y-3"><p className="text-[10px] font-bold uppercase tracking-wider text-white/70">Authorized management tools</p><Button type="button" className="h-12 w-full rounded-sm bg-white text-slate-700 hover:bg-cyan-50" onClick={() => navigate('/login')}><LogIn className="mr-2 h-4 w-4" />Login</Button><div className="flex items-center gap-3 text-xs text-white/50"><span className="h-px flex-1 bg-white/20" />or<span className="h-px flex-1 bg-white/20" /></div><Button type="button" variant="outline" className="h-12 w-full rounded-sm border-white/40 bg-transparent text-white hover:bg-white/10" onClick={() => navigate('/view-map')}><Map className="mr-2 h-4 w-4" />Explore Map</Button><Button type="button" variant="outline" className="h-12 w-full rounded-sm border-white/40 bg-transparent text-white hover:bg-white/10" onClick={() => navigate('/researchers')}><FlaskConical className="mr-2 h-4 w-4" />Researcher Portal</Button></div></div>
            </div>
            <div className="mt-12"><p className="mb-3 text-[10px] font-bold uppercase tracking-[0.22em] text-white/70">Understand protected waters</p><div className="mpa-feature-grid grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">{exploreItems.map((item) => <div key={item.title} className="mpa-feature-card min-h-[128px] border border-white/20 bg-slate-950/45 p-3 text-left backdrop-blur-sm"><span className="flex items-center gap-2 text-xs font-semibold text-white"><item.icon className="h-4 w-4 text-cyan-200" />{item.title}</span><span className="mt-4 block text-[11px] leading-4 text-white/65">{item.description}</span></div>)}</div><p className="mpa-feature-copyright mt-4 text-[10px] font-semibold uppercase tracking-[0.18em] text-white/55">© 2026 Marine Protected Areas</p></div>
          </div>
        </section>
      </main>

             {/* "ABOUT" BOX */}
     <Dialog open={showAbout} onOpenChange={setShowAbout}>
  <DialogContent className="max-w-2xl bg-slate-950 text-white">
    <DialogHeader>
      <DialogTitle className="text-white">About This System</DialogTitle>

      <DialogDescription className="text-white/70">
        {settings.systemInformation.description}
      </DialogDescription>
    </DialogHeader>

    <div className="space-y-4 text-sm leading-6 text-white">
      <div>
        <h3 className="mb-1 font-semibold text-white">
          Purpose
        </h3>
        <p>
          This Web-GIS platform provides spatial information and management tools for Puerto Princesa's marine protected areas.
        </p>
      </div>

      <div>
        <h3 className="mb-1 font-semibold text-white">
          Available information
        </h3>
        <p>
          Explore published MPA boundaries, locations, ecosystems, management effectiveness, and ordinance information through the public map.
        </p>
      </div>
    </div>
  </DialogContent>
</Dialog>
    </div>
  );
}
