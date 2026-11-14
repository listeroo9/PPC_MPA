import { RouterProvider } from 'react-router';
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
  );
}