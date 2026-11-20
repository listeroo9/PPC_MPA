import { Suspense, lazy } from "react";
import { createBrowserRouter, Navigate } from "react-router";
import { RootLayout } from "./layouts/RootLayout";
import { PublicRouteLayout } from "./layouts/PublicRouteLayout";
import { installPageTransition } from "./lib/pageTransition";
import { AuthenticatedMap } from "./pages/AuthenticatedMap";
import { EcosystemInventory } from "./pages/EcosystemInventory";
import { ManagementEffectiveness } from "./pages/ManagementEffectiveness";
import { BackendOrdinances } from "./pages/BackendOrdinances";
import { Login } from "./pages/Login";
import { Profile } from "./pages/Profile";
import { AccessDenied } from "./pages/AccessDenied";
import { ProtectedRoute } from "./components/ProtectedRoute";
import AdminApprovals from "./pages/AdminApprovals";
import FieldIncidentLog from "./pages/FieldIncidentLog";
import FieldIncidentManagement from "./pages/FieldIncidentManagement";
import UserManagement from "./pages/UserManagement";
import SystemSettings from "./pages/SystemSettings";
import AuditLogs from "./pages/AuditLogs";
import ResearchApiAccess from "./pages/ResearchApiAccess";
import ResearchDataRequests from "./pages/ResearchDataRequests";
import ResearchClaim from "./pages/ResearchClaim";
import ResearcherPortal from "./pages/ResearcherPortal";
import ResearcherRequestAccess from "./pages/ResearcherRequestAccess";
import ResearcherDataAccess from "./pages/ResearcherDataAccess";
import ResearcherRequestStatus from "./pages/ResearcherRequestStatus";
import ResearcherApiGuide from "./pages/ResearcherApiGuide";
import Landing from "./pages/Landing";
import StaffNotifications from "./pages/StaffNotifications";
import NotFound from "./pages/NotFound";
import { RequiredPasswordChange } from "./pages/RequiredPasswordChange";
import { RouteFallback } from "./components/ds/RouteFallback";
import { ChunkErrorBoundary } from "./components/ChunkErrorBoundary";

// Route-level code splitting for the heaviest screens (map editor, public map, reports, dashboard charts). The
// shell wraps the dashboard <Outlet/> in <Suspense>; the public map, which has no shell, is wrapped here.
const Dashboard = lazy(() => import("./pages/Dashboard").then((module) => ({ default: module.Dashboard })));
const MapEditor = lazy(() => import("./pages/MapEditor").then((module) => ({ default: module.MapEditor })));
const Reports = lazy(() => import("./pages/Reports").then((module) => ({ default: module.Reports })));
const PublicMapViewer = lazy(() => import("./pages/PublicMapViewer"));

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
        <RootLayout />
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