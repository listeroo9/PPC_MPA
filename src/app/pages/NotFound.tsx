import { Link } from "react-router";
import { ArrowLeft, Compass, Home, ShieldAlert } from "lucide-react";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { useAuth } from "../contexts/AuthContext";

export default function NotFound() {
  const { isAuthenticated, user } = useAuth();

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
      <Card className="w-full max-w-xl border-slate-200 shadow-sm">
        <CardHeader className="space-y-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-amber-100 text-amber-700">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Navigation</p>
            <CardTitle className="mt-2 text-3xl font-semibold text-slate-950">Page not found</CardTitle>
          </div>
          <CardDescription className="text-base text-slate-600">
            The page you requested is not part of the current MPA management workflow or may have been retired from active navigation.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            <p className="font-medium text-slate-900">Suggested next steps:</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>Return to the dashboard</li>
              <li>Open the relevant management module</li>
              <li>Use the public map for guest access</li>
            </ul>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            {isAuthenticated ? (
              <Button asChild className="gap-2">
                <Link to="/dashboard">
                  <Home className="h-4 w-4" />
                  Go to dashboard
                </Link>
              </Button>
            ) : (
              <Button asChild className="gap-2">
                <Link to="/view-map">
                  <Compass className="h-4 w-4" />
                  Open public map
                </Link>
              </Button>
            )}
            <Button variant="outline" asChild className="gap-2">
              <Link to={isAuthenticated ? (user?.role === "admin" ? "/dashboard/admin-approvals" : "/dashboard") : "/login"}>
                <ArrowLeft className="h-4 w-4" />
                {isAuthenticated ? "Back to latest section" : "Go to login"}
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
