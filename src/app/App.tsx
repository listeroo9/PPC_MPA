import { RouterProvider } from 'react-router';
import { router } from './routes';
import { Toaster } from './components/ui/sonner';
import { AuthProvider } from './contexts/AuthContext';
import { AuditProvider } from './contexts/AuditContext';
import { DataProvider } from './contexts/DataContext';
import { MpaProvider } from './contexts/MpaContext';
import { SpatialProvider } from './contexts/SpatialContext';
import { OrdinanceProvider } from './contexts/OrdinanceContext';
import { ApprovalProvider } from './contexts/ApprovalContext';
import { EcosystemProvider } from './contexts/EcosystemContext';

export default function App() {
  return (
    <AuthProvider>
      <AuditProvider>
        <DataProvider>
          <MpaProvider>
            <SpatialProvider>
              <OrdinanceProvider>
                <ApprovalProvider>
                  <EcosystemProvider>
                    <RouterProvider router={router} />
                    <Toaster />
                  </EcosystemProvider>
                </ApprovalProvider>
              </OrdinanceProvider>
            </SpatialProvider>
          </MpaProvider>
        </DataProvider>
      </AuditProvider>
    </AuthProvider>
  );
}