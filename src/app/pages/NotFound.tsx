import { useEffect, useRef } from "react";
import { ArrowLeft, Compass, Home, ShieldAlert } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router";
import { Button } from "../components/ui/button";
import { AuthShell } from "../components/public/AuthShell";
import { usePublicSystemSettings } from "../lib/systemSettings";
import { useAuth } from "../contexts/AuthContext";

export default function NotFound() {
  const { isAuthenticated } = useAuth();
  const { settings } = usePublicSystemSettings();
  const navigate = useNavigate();
  const location = useLocation();
  const fallbackPath = isAuthenticated ? "/dashboard" : "/";
  const pendingBackNavigation = useRef(false);
  const canGoBack = typeof window !== "undefined"
    && window.history.length > 1
    && window.history.state?.idx > 0;

  useEffect(() => {
    if (!pendingBackNavigation.current) return;
    pendingBackNavigation.current = false;
    navigate(fallbackPath, { replace: true });
  }, [fallbackPath, location.key, navigate]);

  function goBack() {
    if (canGoBack) {
      pendingBackNavigation.current = true;
      navigate(-1);
      return;
    }
    navigate(fallbackPath, { replace: true });
  }

  return (
    <AuthShell systemName={settings.systemInformation.name} showHome={false}>
      <div className="flex size-12 items-center justify-center rounded-full border border-line-strong bg-surface-raised text-link">
        <ShieldAlert className="size-6" aria-hidden="true" />
      </div>
      <p className="mt-5 text-sm font-medium text-fg-secondary">404 · Page unavailable</p>
      <h1 className="mt-1 text-2xl font-semibold text-fg">Page not found</h1>
      <p className="mt-2 text-sm leading-6 text-fg-secondary">
        The page you requested doesn&apos;t exist, may have moved, or is no longer available.
      </p>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        {isAuthenticated ? (
          <Button asChild className="h-11 flex-1">
            <Link to="/dashboard"><Home aria-hidden="true" />Go to Dashboard</Link>
          </Button>
        ) : (
          <Button asChild className="h-11 flex-1">
            <Link to="/view-map"><Compass aria-hidden="true" />Go to Public Map</Link>
          </Button>
        )}
        {isAuthenticated ? (
          <Button type="button" variant="secondary" className="h-11 flex-1" onClick={goBack}>
            <ArrowLeft aria-hidden="true" />
            Go Back
          </Button>
        ) : (
          <Button asChild variant="secondary" className="h-11 flex-1">
            <Link to="/"><Home aria-hidden="true" />Go Home</Link>
          </Button>
        )}
      </div>
    </AuthShell>
  );
}
