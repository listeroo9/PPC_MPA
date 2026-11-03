import { useEffect, useRef } from "react";
import { ArrowLeft, Compass, Home, ShieldAlert } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "../components/ui/card";
import { useAuth } from "../contexts/AuthContext";

export default function NotFound() {
  const { isAuthenticated } = useAuth();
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
    <main className="flex min-h-screen items-center justify-center bg-[#071521] px-4 py-12 text-slate-100">
      <Card className="w-full max-w-xl border-white/15 bg-slate-900/90 text-slate-100 shadow-2xl">
        <CardHeader className="space-y-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-full border border-cyan-300/20 bg-cyan-300/10 text-cyan-200">
            <ShieldAlert className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-200/75">404 · Page unavailable</p>
            <h1 className="mt-2 text-3xl font-semibold text-white">Page not found</h1>
          </div>
          <CardDescription className="text-base leading-6 text-slate-300">
            The page you requested doesn&apos;t exist, may have moved, or is no longer available.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 sm:flex-row">
          {isAuthenticated ? (
            <Button asChild className="gap-2">
              <Link to="/dashboard">
                <Home className="h-4 w-4" aria-hidden="true" />
                Go to Dashboard
              </Link>
            </Button>
          ) : (
            <Button asChild className="gap-2">
              <Link to="/view-map">
                <Compass className="h-4 w-4" aria-hidden="true" />
                Go to Public Map
              </Link>
            </Button>
          )}
          {isAuthenticated ? (
            <Button type="button" variant="outline" className="gap-2 border-white/25 bg-transparent text-slate-100 hover:bg-white/10 hover:text-white" onClick={goBack}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Go Back
            </Button>
          ) : (
            <Button asChild type="button" variant="outline" className="gap-2 border-white/25 bg-transparent text-slate-100 hover:bg-white/10 hover:text-white">
              <Link to="/">
                <Home className="h-4 w-4" aria-hidden="true" />
                Go Home
              </Link>
            </Button>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
