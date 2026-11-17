import { RouterProvider } from 'react-router';
import { ThemeProvider } from './lib/theme';
import { router } from './routes';
import { DocumentTitle } from './components/DocumentTitle';
import { ShellWallpaper } from './components/ShellWallpaper';
import { Toaster } from './components/ui/sonner';
import { PwaUpdatePrompt } from './components/PwaUpdatePrompt';
import { AuthProvider } from './contexts/AuthContext';
import { MpaProvider } from './contexts/MpaContext';
import { SpatialProvider } from './contexts/SpatialContext';
import { OrdinanceProvider } from './contexts/OrdinanceContext';
import { ApprovalProvider } from './contexts/ApprovalContext';
import { EcosystemProvider } from './contexts/EcosystemContext';

export default function App() {
  return (
    // data-theme on <html>; dark is the default; the preference lives in localStorage (key `mpa-theme`); no transition runs while the theme swaps
    <ThemeProvider>
    <AuthProvider>
      <MpaProvider>
        <SpatialProvider>
          <OrdinanceProvider>
            <ApprovalProvider>
              <EcosystemProvider>
                {/* the marine wallpaper is the foundation of EVERY route (fixed, z-index -1, outside the router): see styles/wallpaper.css */}
                <ShellWallpaper />
                <DocumentTitle router={router} />
                <RouterProvider router={router} />
                <Toaster />
                <PwaUpdatePrompt />
              </EcosystemProvider>
            </ApprovalProvider>
          </OrdinanceProvider>
        </SpatialProvider>
      </MpaProvider>
    </AuthProvider>
    </ThemeProvider>
  );
}