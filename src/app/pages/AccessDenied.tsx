import { ArrowLeft, LogIn, ShieldAlert } from 'lucide-react';
import { useNavigate } from 'react-router';

import { AuthShell } from '../components/public/AuthShell';
import { Button } from '../components/ui/button';
import { useAuth } from '../contexts/AuthContext';
import { usePublicSystemSettings } from '../lib/systemSettings';

export function AccessDenied() {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const { settings } = usePublicSystemSettings();

  return (
    <AuthShell systemName={settings.systemInformation.name} showHome={false}>
      <div className="flex size-12 items-center justify-center rounded-full border border-warning-line bg-warning-bg text-warning">
        <ShieldAlert className="size-6" aria-hidden="true" />
      </div>
      <h1 className="mt-5 text-2xl font-semibold text-fg">Access denied</h1>
      <p className="mt-2 text-sm leading-6 text-fg-secondary">
        {isAuthenticated
          ? 'Your account does not have permission to open this page.'
          : 'You need to log in to open this page.'}
      </p>
      <p className="mt-3 text-sm leading-6 text-fg-secondary">
        {isAuthenticated
          ? 'If you believe you should have access, contact the system administrator.'
          : 'Log in with your management account, or go back to continue browsing.'}
      </p>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        <Button type="button" variant="secondary" className="h-11 flex-1" onClick={() => navigate(-1)}>
          <ArrowLeft aria-hidden="true" />
          Go back
        </Button>
        <Button type="button" className="h-11 flex-1" onClick={() => navigate(isAuthenticated ? '/dashboard' : '/login')}>
          {isAuthenticated ? 'Go to Dashboard' : (<><LogIn aria-hidden="true" />Log in</>)}
        </Button>
      </div>
    </AuthShell>
  );
}
