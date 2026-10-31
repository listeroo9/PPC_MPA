import { ReactNode } from 'react';
import { Navigate } from 'react-router';
import { useAuth, type UserRole } from '../contexts/AuthContext';

interface ProtectedRouteProps {
  children: ReactNode;
  requiredRole?: UserRole;
  allowMustChangePassword?: boolean;
}

export function ProtectedRoute({
  children,
  requiredRole,
  allowMustChangePassword = false,
}: ProtectedRouteProps) {
  const { isAuthenticated, isLoading, user, hasPermission, sessionExpired } = useAuth();

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center" role="status" aria-live="polite">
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
