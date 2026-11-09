import { createBrowserRouter, Navigate } from "react-router";
import { RootLayout } from "./layouts/RootLayout";
import { Dashboard } from "./pages/Dashboard";
import { MapEditor } from "./pages/MapEditor";
import { AuthenticatedMap } from "./pages/AuthenticatedMap";
import { EcosystemInventory } from "./pages/EcosystemInventory";
import { ManagementEffectiveness } from "./pages/ManagementEffectiveness";
import { Reports } from "./pages/Reports";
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
import Landing from "./pages/Landing";
import PublicMapViewer from "./pages/PublicMapViewer";
import StaffNotifications from "./pages/StaffNotifications";
import NotFound from "./pages/NotFound";
import { RequiredPasswordChange } from "./pages/RequiredPasswordChange";

export const router = createBrowserRouter([
  {
    path: "/",
    Component: Landing,
  },
  {
    path: "/view-map",
    Component: PublicMapViewer,
  },
  {
    path: "/login",
    Component: Login,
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
  },
  { path: "/researchers", Component: ResearcherPortal },
  { path: "/researchers/request", Component: ResearcherRequestAccess },
  { path: "/researchers/data", Component: ResearcherDataAccess },
  {
    path: "/password-change",
    element: (
      <ProtectedRoute allowMustChangePassword>
        <RequiredPasswordChange />
      </ProtectedRoute>
    ),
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
      { index: true, Component: Dashboard },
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
    path: "*",
    element: <NotFound />,
  },
]);