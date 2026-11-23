import { Suspense, lazy } from "react";
import { createBrowserRouter, Navigate } from "react-router";
import { PublicRouteLayout } from "./layouts/PublicRouteLayout";
import { installPageTransition } from "./lib/pageTransition";
import { Login } from "./pages/Login";
import { AccessDenied } from "./pages/AccessDenied";
import { ProtectedRoute } from "./components/ProtectedRoute";
import Landing from "./pages/Landing";
import NotFound from "./pages/NotFound";
import { RequiredPasswordChange } from "./pages/RequiredPasswordChange";
import { RouteFallback } from "./components/ds/RouteFallback";
import { ChunkErrorBoundary } from "./components/ChunkErrorBoundary";
import { preloadForPath, routeLoaders } from "./lib/routeChunks";

// Route-level code splitting (loaders and preloading live in lib/routeChunks.ts). Only the entry pages (Landing, Login, access denied, not found,
// the forced password change) are part of the main bundle; every other page, and the dashboard shell, is its own chunk. The dashboard shell
// wraps its <Outlet/> in <Suspense>, the public/auth layout does the same, and the public map (no shell) is wrapped below.
const RootLayout = lazy(routeLoaders.rootLayout);
const Dashboard = lazy(routeLoaders.dashboard);
const AuthenticatedMap = lazy(routeLoaders.authenticatedMap);
const MapEditor = lazy(routeLoaders.mapEditor);
const EcosystemInventory = lazy(routeLoaders.ecosystem);
const ManagementEffectiveness = lazy(routeLoaders.effectiveness);
const Reports = lazy(routeLoaders.reports);
const BackendOrdinances = lazy(routeLoaders.ordinances);
const AdminApprovals = lazy(routeLoaders.adminApprovals);
const FieldIncidentLog = lazy(routeLoaders.fieldIncidentLog);
const FieldIncidentManagement = lazy(routeLoaders.fieldIncidents);
const StaffNotifications = lazy(routeLoaders.notifications);
const UserManagement = lazy(routeLoaders.userManagement);
const SystemSettings = lazy(routeLoaders.systemSettings);
const AuditLogs = lazy(routeLoaders.auditLogs);
const ResearchApiAccess = lazy(routeLoaders.researchApiAccess);
const ResearchDataRequests = lazy(routeLoaders.researchDataRequests);
const Profile = lazy(routeLoaders.profile);
const PublicMapViewer = lazy(routeLoaders.publicMap);
const ResearcherPortal = lazy(routeLoaders.researcherPortal);
const ResearcherRequestAccess = lazy(routeLoaders.researcherRequest);
const ResearcherDataAccess = lazy(routeLoaders.researcherData);
const ResearcherRequestStatus = lazy(routeLoaders.researcherStatus);
const ResearcherApiGuide = lazy(routeLoaders.researcherGuide);
const ResearchClaim = lazy(routeLoaders.researchClaim);

// A direct load (or refresh) of a lazy route starts that route's chunk now, in parallel with the session check, instead of after it.
if (typeof window !== "undefined") preloadForPath(window.location.pathname);

// Pages that hold a Leaflet map (or a media background) declare `handle.pageMotion: "fade"`: they open and close with opacity only.
export const router = installPageTransition(createBrowserRouter([
  {
    // One shared page surface for every public, auth and Researcher route (the close -> open page transition).
    Component: PublicRouteLayout,
    children: [
      {
        path: "/",
        Component: Landing,
        handle: { pageMotion: "fade", depth: 0 },
      },
      {
        path: "/view-map",
        element: <ChunkErrorBoundary><Suspense fallback={<RouteFallback />}><PublicMapViewer /></Suspense></ChunkErrorBoundary>,
        handle: { pageMotion: "fade", depth: 1 },
      },
      {
        path: "/login",
        Component: Login,
        handle: { depth: 1 },
      },
      {
        path: "/access-denied",
        Component: AccessDenied,
      },
      {
        // Public, minimal one-time claim page for approved research access (the claim
        // secret arrives in the URL fragment and is never sent to the server in a URL).
        path: "/research/claim",
        Component: ResearchClaim,
        handle: { depth: 2 },
      },
      // `layer: "/"`: the portal root drops in over Landing and lifts away to reveal it (the rest of the Researcher section uses forward/back)
      { path: "/researchers", Component: ResearcherPortal, handle: { depth: 1, layer: "/" } },
      { path: "/researchers/request", Component: ResearcherRequestAccess, handle: { depth: 2 } },
      { path: "/researchers/data", Component: ResearcherDataAccess, handle: { depth: 2 } },
      { path: "/researchers/request-status", Component: ResearcherRequestStatus, handle: { depth: 2 } },
      { path: "/researchers/api-guide", Component: ResearcherApiGuide, handle: { depth: 2 } },
      {
        path: "/password-change",
        element: (
          <ProtectedRoute allowMustChangePassword>
            <RequiredPasswordChange />
          </ProtectedRoute>
        ),
      },
    ],
  },
  {
    path: "/field-incidents",
    element: <Navigate to="/dashboard/field-incidents" replace />,
  },
  {
    path: "/dashboard",
    element: (
      <ProtectedRoute>
        <ChunkErrorBoundary><Suspense fallback={<RouteFallback />}><RootLayout /></Suspense></ChunkErrorBoundary>
      </ProtectedRoute>
    ),
    children: [
      { index: true, element: <Dashboard /> },
      {
        path: "map",
        element: (
          <ProtectedRoute requiredRole="staff">
            <AuthenticatedMap />
          </ProtectedRoute>
        )
      },
      { path: "map/edit", element: <ProtectedRoute requiredRole="staff"><MapEditor /></ProtectedRoute> },
      { path: "ecosystem", Component: EcosystemInventory },
      { path: "effectiveness", Component: ManagementEffectiveness },
      {
        path: "reports",
        element: (
          <ProtectedRoute requiredRole="admin">
            <Reports />
          </ProtectedRoute>
        ),
      },
      {
        path: "ordinances",
        element: (
          <ProtectedRoute>
            <BackendOrdinances />
          </ProtectedRoute>
        )
      },
      {
        path: "admin-approvals",
        element: (
          <ProtectedRoute requiredRole="admin">
            <AdminApprovals />
          </ProtectedRoute>
        )
      },
      { path: "public-data", element: <Navigate to="/dashboard" replace /> },
      { path: "management-effectiveness", element: <Navigate to="/dashboard/effectiveness" replace /> },
      { path: "ecosystem-inventory", element: <Navigate to="/dashboard/ecosystem" replace /> },
      { path: "map-viewer", element: <Navigate to="/dashboard/map" replace /> },
      {
        path: "field-incident-log",
        element: (
          <ProtectedRoute requiredRole="staff">
            <FieldIncidentLog />
          </ProtectedRoute>
        )
      },
      {
        path: "field-incidents",
        element: (
          <ProtectedRoute>
            <FieldIncidentManagement />
          </ProtectedRoute>
        ),
      },
      {
        path: "notifications",
        element: (
          <ProtectedRoute>
            <StaffNotifications />
          </ProtectedRoute>
        ),
      },
      { path: "staff-notifications", element: <Navigate to="/dashboard/notifications" replace /> },
      {
        path: "user-management",
        element: (
          <ProtectedRoute requiredRole="admin">
            <UserManagement />
          </ProtectedRoute>
        )
      },
      {
        path: "system-settings",
        element: (
          <ProtectedRoute requiredRole="admin">
            <SystemSettings />
          </ProtectedRoute>
        )
      },
      {
        path: "audit-logs",
        element: (
          <ProtectedRoute requiredRole="admin">
            <AuditLogs />
          </ProtectedRoute>
        )
      },
      {
        path: "research-api-access",
        element: (
          <ProtectedRoute requiredRole="admin">
            <ResearchApiAccess />
          </ProtectedRoute>
        )
      },
      {
        path: "research-data-requests",
        element: (
          <ProtectedRoute requiredRole="admin">
            <ResearchDataRequests />
          </ProtectedRoute>
        )
      },
      {
        path: "research-data-requests/:requestId",
        element: (
          <ProtectedRoute requiredRole="admin">
            <ResearchDataRequests />
          </ProtectedRoute>
        )
      },
      { path: "profile", Component: Profile },
    ],
  },
  {
    Component: PublicRouteLayout,
    children: [{ path: "*", element: <NotFound /> }],
  },
]));