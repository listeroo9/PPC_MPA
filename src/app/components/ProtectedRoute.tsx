import { ReactNode } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useAuth, type SessionRestoreState, type UserRole } from '../contexts/AuthContext';
import { InlineAlert } from './ds/InlineAlert';
import { Button } from './ui/button';

interface ProtectedRouteProps {
  children: ReactNode;
  requiredRole?: UserRole;
  allowMustChangePassword?: boolean;
}

/**
 * The saved session could not be restored because the server was unreachable, failing or throttling. The session is kept and
 * retried (AuthContext); nothing protected renders until the account is verified. "Sign in again" drops the saved session on
 * this device only (the server cannot be reached to revoke it; it ends at its normal expiry).
 */
function SessionRestoreUnavailable({ state, onRetry, onSignIn }: {
  state: Extract<SessionRestoreState, { phase: 'unavailable' }>;
  onRetry: () => void;
  onSignIn: () => void;
}) {
  const progress = state.retrying
    ? 'Reconnecting…'
    : state.nextRetryAt !== null
      ? 'We will try again automatically.'
      : 'Automatic retries have stopped. Try again when your connection is back.';
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-md space-y-4">
        <InlineAlert tone="warning" role="alert" motion="enter">
          <p className="font-medium">
            {state.reason === 'busy' ? 'The server is busy right now.' : 'We can’t reach the server right now.'}
          </p>
          <p>Your sign-in information is still saved in this browser. The system will attempt to restore your session when the connection becomes available.</p>
        </InlineAlert>
        <p className="text-sm text-fg-secondary" role="status" aria-live="polite">{progress}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={onRetry} disabled={state.retrying}>
            {state.retrying ? 'Reconnecting…' : 'Try again'}
          </Button>
          <Button type="button" variant="secondary" onClick={onSignIn}>Sign in again</Button>
        </div>
      </div>
    </main>
  );
}

export function ProtectedRoute({
  children,
  requiredRole,
  allowMustChangePassword = false,
}: ProtectedRouteProps) {
  const {
    isAuthenticated,
    isLoading,
    user,
    hasPermission,
    sessionExpired,
    sessionRestore,
    retrySessionRestore,
    clearLocalSession,
  } = useAuth();
  const navigate = useNavigate();

  if (isLoading) {
    if (sessionRestore.phase === 'unavailable') {
      return (
        <SessionRestoreUnavailable
          state={sessionRestore}
          onRetry={retrySessionRestore}
          onSignIn={() => {
            clearLocalSession();
            navigate('/login', { replace: true });
          }}
        />
      );
    }
    return (
      <div className="flex min-h-dvh items-center justify-center" role="status" aria-live="polite">
        Checking your session…
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ sessionExpired }} />;
  }

  if (user?.mustChangePassword && !allowMustChangePassword) {
    return <Navigate to="/password-change" replace />;
  }

  if (!user?.mustChangePassword && allowMustChangePassword) {
    return <Navigate to="/dashboard" replace />;
  }

  if (requiredRole && !hasPermission(requiredRole)) {
    return <Navigate to="/access-denied" replace />;
  }

  return <>{children}</>;
}
