import { RouterProvider } from 'react-router';
import { ThemeProvider } from './lib/theme';
import { router } from './routes';
import { DocumentTitle } from './components/DocumentTitle';
import { Toaster } from './components/ui/sonner';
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
                <DocumentTitle router={router} />
                <RouterProvider router={router} />
                <Toaster />
              </EcosystemProvider>
            </ApprovalProvider>
          </OrdinanceProvider>
        </SpatialProvider>
      </MpaProvider>
    </AuthProvider>
    </ThemeProvider>
  );
}