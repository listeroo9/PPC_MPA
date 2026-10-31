import { Outlet, Link, useLocation } from "react-router";
import {
  LayoutDashboard,
  Map,
  Sprout,
  BarChart3,
  FileText,
  ScrollText,
  Waves,
  LogIn,
  LogOut,
  User as UserIcon,
  Database,
  CheckCircle,
  Eye,
  AlertCircle,
  Shield,
  Users,
  Settings,
  Menu,
  Info,
  Inbox
} from "lucide-react";
import { Bell, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Button } from "../components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "../components/ui/sheet";
import { useAuth } from "../contexts/AuthContext";
import { useMpa } from "../contexts/MpaContext";
import { useApprovals } from "../contexts/ApprovalContext";
import { useNavigate } from "react-router";
import { useEffect, useState } from "react";
import { formatArea } from "../lib/formatArea";
import { currentMpaAreaHa } from "../lib/dashboardReportSelectors";
import { normalizeOrdinance } from "../data/mockData";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../components/ui/tooltip";
import { toast } from "sonner";

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'mpa_sidebar_collapsed';

export function RootLayout() {
  const location = useLocation();
  const { user, isAuthenticated, logout } = useAuth();
  const {
    allMpas,
    unreadNotificationCount,
    notificationError,
    isLoadingMpas,
    mpaError,
    mpaCount,
    refreshMpas,
  } = useMpa();
  const { pendingCount, listLoading: approvalLoading, listError: approvalError } = useApprovals();
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true');
  const [touchStartX, setTouchStartX] = useState<number | null>(null);
  const [touchStartY, setTouchStartY] = useState<number | null>(null);
  const [activeOrdinanceCount, setActiveOrdinanceCount] = useState<number>();

  const notificationCount = user ? unreadNotificationCount : 0;
  const activeMpas = allMpas.filter((mpa) => mpa.status === "active" && !mpa.archived && !mpa.archivedAt);
  const knownActiveAreas = activeMpas
    .map(currentMpaAreaHa)
    .filter((area): area is number => area !== undefined);
  const totalProtectedArea = knownActiveAreas.length
    ? `${formatArea(knownActiveAreas.reduce((sum, area) => sum + area, 0))} ha`
    : "Not available";

  useEffect(() => {
    const reloadActiveOrdinanceCount = () => {
      try {
        const parsed: unknown = JSON.parse(localStorage.getItem("mpa_ordinances") || "[]");
        if (!Array.isArray(parsed)) throw new TypeError("Saved ordinances must be a list.");
        const ordinances = parsed.map(normalizeOrdinance);
        setActiveOrdinanceCount(ordinances.filter((ordinance) =>
          ordinance.isActive && !ordinance.isRetired && !ordinance.isRepealed && !ordinance.isReplaced,
        ).length);
      } catch (error) {
        console.error("Unable to load saved ordinances for dashboard metrics.", error);
        setActiveOrdinanceCount(undefined);
      }
    };
    reloadActiveOrdinanceCount();
    window.addEventListener("ordinance-updated", reloadActiveOrdinanceCount);
    window.addEventListener("storage", reloadActiveOrdinanceCount);
    return () => {
      window.removeEventListener("ordinance-updated", reloadActiveOrdinanceCount);
      window.removeEventListener("storage", reloadActiveOrdinanceCount);
    };
  }, []);

  const navSections: { title: string; items: NavItem[] }[] = [
    {
      title: "Core",
      items: [
        { path: "/dashboard", label: user?.role === 'staff' ? "Staff Overview" : "Management Overview", icon: LayoutDashboard, roles: ['admin', 'staff'] },
        { path: "/dashboard/notifications", label: "Notifications", icon: Bell, roles: ['admin', 'staff'], notificationBadge: true },
      ],
    },
    {
      title: "Field Staff",
      items: [
        { path: "/dashboard/field-incident-log", label: "Field Incident Log", icon: Shield, roles: ['staff'] },
        { path: "/dashboard/field-incidents", label: "Field Incident Management", icon: AlertCircle, roles: ['admin', 'staff'] },
          { path: "/dashboard/map", label: "View Map", icon: Map, roles: ['admin', 'staff'] },
        { path: "/dashboard/ecosystem", label: "Ecosystem Inventory", icon: Sprout, roles: ['admin', 'staff'] },
        { path: "/dashboard/effectiveness", label: "Management Effectiveness", icon: BarChart3, roles: ['admin', 'staff'] },
      ],
    },
    {
      title: "Resources",
      items: [
        { path: "/dashboard/admin-approvals", label: "Admin Approvals", icon: CheckCircle, roles: ['admin'], hasBadge: true },
        { path: "/dashboard/reports", label: "Analytics & Reports", icon: FileText, roles: ['admin'] },
        { path: "/dashboard/ordinances", label: "Ordinances", icon: ScrollText, roles: ['staff', 'admin'] },
      ],
    },
    {
      title: "Administration",
      items: [
        { path: "/dashboard/user-management", label: "User Management", icon: Users, roles: ['admin'] },
        { path: "/dashboard/system-settings", label: "System Settings", icon: Settings, roles: ['admin'] },
        { path: "/dashboard/audit-logs", label: "Audit Logs", icon: FileText, roles: ['admin'] },
      ],
    },
  ];

  const filteredNavSections = navSections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => user && item.roles.includes(user.role)),
    }))
    .filter((section) => section.items.length > 0);

  const approvalBadgeCount = approvalError ? "!" : approvalLoading ? "…" : pendingCount;

  const toggleSidebar = () => {
    setSidebarCollapsed((collapsed) => {
      const next = !collapsed;
      localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
      return next;
    });
  };

  const isActive = (path: string) => {
    if (path === "/dashboard") {
      return location.pathname === "/dashboard";
    }
    return location.pathname === path || location.pathname.startsWith(path + "/");
  };

  const handleLogout = async () => {
    try {
      await logout();
    } catch {
      toast.error("You were signed out on this device, but the server could not confirm session revocation.");
    } finally {
      navigate('/login', { replace: true });
    }
  };

  const getInitials = (name: string) => {
    return name
      .split(' ')
      .map(n => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  };

  type NavItem = {
    path: string;
    label: string;
    icon: typeof LayoutDashboard;
    roles: string[];
    hasBadge?: boolean;
    notificationBadge?: boolean;
  };

  // Reusable navigation menu component
  const NavigationMenu = ({ onItemClick, collapsed = false }: { onItemClick?: () => void; collapsed?: boolean }) => (
    <nav className="space-y-6">
      {filteredNavSections.map((section) => (
        <div key={section.title} className="space-y-2">
          {!collapsed && <p className="px-2 text-xs font-semibold uppercase tracking-wider text-slate-500">{section.title}</p>}
          <div className="space-y-1">
            {section.items.map((item) => {
              const Icon = item.icon;
              const active = isActive(item.path);
              const badgeCount = item.hasBadge
                ? approvalBadgeCount
                : item.notificationBadge
                  ? notificationError ? "!" : notificationCount
                : 0;
              const navigationButton = (
                <Button
                    type="button"
                    variant={active ? "default" : "ghost"}
                    aria-label={item.label}
                    title={collapsed ? undefined : item.label}
                    className={`w-full min-w-0 ${collapsed ? 'justify-center px-2' : 'justify-start overflow-hidden'} relative ${
                      active
                        ? "bg-gradient-to-r from-blue-600 to-teal-600 text-white"
                        : "text-gray-700 hover:bg-gray-100"
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${collapsed ? '' : 'mr-3'}`} />
                    {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>}
                    {badgeCount !== 0 && (
                      <Badge className={`${collapsed ? 'absolute -right-1 -top-1 h-4 min-w-4 px-1 text-[10px]' : 'ml-auto shrink-0'} bg-yellow-500 text-white`}>
                        {badgeCount}
                      </Badge>
                    )}
                </Button>
              );
              return (
                <Link key={item.path} to={item.path} onClick={onItemClick}>
                  {collapsed ? (
                    <Tooltip>
                      <TooltipTrigger asChild>{navigationButton}</TooltipTrigger>
                      <TooltipContent side="right">{item.label}</TooltipContent>
                    </Tooltip>
                  ) : navigationButton}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="mpa-shell flex h-screen min-h-0 flex-col overflow-hidden bg-gradient-to-br from-blue-50 via-teal-50 to-green-50">
      {/* Header */}
      <header className="shrink-0 bg-white border-b border-gray-200 shadow-sm z-50">
        {/* Desktop Header */}
        <div className="hidden lg:block px-6 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="bg-gradient-to-br from-blue-600 to-teal-600 p-2 rounded-lg">
                <Waves className="w-6 h-6 text-white" />
              </div>
              <div>
                <h1 className="text-xl font-bold text-gray-900">
                  Puerto Princesa MPA System
                </h1>
                <p className="text-sm text-gray-600">
                  Dynamic Management & Spatial Information Platform
                </p>
              </div>
            </div>
            <div className="flex items-center gap-4">
              {/* Login Button */}
              {!isAuthenticated && (
                <Button
                  onClick={() => navigate('/login')}
                  variant="outline"
                  className="flex items-center gap-2"
                >
                  <LogIn className="w-4 h-4" />
                  Sign In
                </Button>
              )}

              {/* User Profile */}
              {isAuthenticated && user && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button className="flex items-center gap-3 hover:bg-gray-50 rounded-lg p-2 transition-colors" aria-label={`Account: ${user.name}`}>
                      <div className="text-right">
                        <p className="text-sm font-medium text-gray-900">{user.name}</p>
                        <div className="flex items-center gap-2">
                          <p className="text-xs text-gray-600">{user.role === "admin" ? "Admin" : "Staff"}</p>
                          {notificationError ? (
                            <Badge className="bg-red-500 text-white text-[10px] uppercase px-2 py-1" title={notificationError}>
                              !
                            </Badge>
                          ) : notificationCount > 0 && (
                            <Badge className="bg-green-500 text-white text-[10px] uppercase px-2 py-1">
                              {notificationCount} new
                            </Badge>
                          )}
                        </div>
                      </div>
                      <Avatar className="w-10 h-10 border-2 border-gray-200">
                        <AvatarImage src={user.avatar} alt={user.name} />
                        <AvatarFallback className="bg-gradient-to-br from-blue-600 to-teal-600 text-white">
                          {getInitials(user.name)}
                        </AvatarFallback>
                      </Avatar>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuLabel>My Account</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => navigate('/dashboard/profile')}>
                      <UserIcon className="w-4 h-4 mr-2" />
                      Profile
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={handleLogout} className="text-red-600">
                      <LogOut className="w-4 h-4 mr-2" />
                      Sign Out
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}

              <span className="text-sm text-gray-600">Metrics use saved records</span>
            </div>
          </div>
        </div>

        {/* Mobile Header - Simplified */}
        <div
          className="lg:hidden px-4 py-3"
          onTouchStart={(e) => {
            const t = e.touches[0];
            setTouchStartX(t.clientX);
            setTouchStartY(t.clientY);
          }}
          onTouchMove={() => { /* intentionally empty to allow detection on end */ }}
          onTouchEnd={(e) => {
            if (touchStartX === null) return;
            const t = e.changedTouches[0];
            const dx = t.clientX - (touchStartX || 0);
            const dy = Math.abs(t.clientY - (touchStartY || 0));
            // if swipe right from very left edge, open menu
            if ((touchStartX || 0) < 30 && dx > 60 && dy < 40) {
              setMobileMenuOpen(true);
            }
            setTouchStartX(null);
            setTouchStartY(null);
          }}
        >
          <div className="flex items-center justify-between">
            {/* Left: Hamburger Menu */}
            <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
              <SheetTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9"
                  aria-label="Open navigation menu"
                  data-testid="mobile-menu-trigger"
                >
                  <Menu className="h-5 w-5" />
                </Button>
              </SheetTrigger>
              <SheetContent
                side="left"
                className="w-64 p-0"
                onTouchStart={(e) => {
                  const t = e.touches[0];
                  setTouchStartX(t.clientX);
                  setTouchStartY(t.clientY);
                }}
                onTouchEnd={(e) => {
                  if (touchStartX === null) return;
                  const t = e.changedTouches[0];
                  const dx = t.clientX - (touchStartX || 0);
                  const dy = Math.abs(t.clientY - (touchStartY || 0));
                  // if swipe left inside sheet, close menu
                  if (dx < -60 && dy < 40) {
                    setMobileMenuOpen(false);
                  }
                  setTouchStartX(null);
                  setTouchStartY(null);
                }}
              >
                <div className="flex flex-col h-screen max-h-screen">
                  <SheetHeader className="p-4 border-b">
                  <SheetTitle>Navigation</SheetTitle>
                  <SheetDescription>Access system features and reports</SheetDescription>
                </SheetHeader>

                  {/* User Info in Mobile Menu */}
                {isAuthenticated && user && (
                  <div className="p-4 border-b bg-gradient-to-br from-blue-50 to-teal-50">
                    <div className="flex items-center gap-3">
                      <Avatar className="w-10 h-10 border-2 border-blue-200">
                        <AvatarImage src={user.avatar} alt={user.name} />
                        <AvatarFallback className="bg-gradient-to-br from-blue-600 to-teal-600 text-white">
                          {getInitials(user.name)}
                        </AvatarFallback>
                      </Avatar>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-gray-900 truncate">{user.name}</p>
                        <p className="text-xs text-gray-600 capitalize">{user.role}</p>
                      </div>
                    </div>
                  </div>
                )}
                  <div className="p-4 flex-1 overflow-y-auto" style={{ WebkitOverflowScrolling: 'touch' }}>
                    <NavigationMenu onItemClick={() => setMobileMenuOpen(false)} />

                    {/* Quick Stats in Mobile Menu */}
                    <div className="mt-6 border-t border-gray-200 pt-4">
                      <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
                        Quick Stats
                      </h3>
                      <div className="space-y-3">
                        <div>
                          <p className="text-xs text-gray-600">Total MPAs</p>
                          <p className="text-2xl font-bold text-blue-600">{allMpas.length}</p>
                        </div>
                        <div>
                          <p className="text-xs text-gray-600">Known Calculated Area</p>
                          <p className="text-2xl font-bold text-teal-600">{totalProtectedArea}</p>
                        </div>
                        <div>
                          <p className="text-xs text-gray-600">Pending Approvals</p>
                          <p className="text-2xl font-bold text-amber-600">{approvalBadgeCount}</p>
                        </div>
                        <div>
                          <p className="text-xs text-gray-600">Active Ordinances</p>
                          <p className="text-2xl font-bold text-green-600">{activeOrdinanceCount ?? "Not available"}</p>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Sign Out (pinned footer) */}
                  {isAuthenticated && (
                    <div className="p-4 border-t">
                      <Button
                        onClick={() => {
                          void handleLogout();
                          setMobileMenuOpen(false);
                        }}
                        variant="outline"
                        className="w-full gap-2 text-red-600 hover:bg-red-50"
                        data-testid="mobile-signout-button"
                      >
                        <LogOut className="w-4 h-4" />
                        Sign Out
                      </Button>
                    </div>
                  )}
                </div>
              </SheetContent>
            </Sheet>

            {/* Center: Logo + Short Title */}
            <div className="flex items-center gap-2">
              <div className="bg-gradient-to-br from-blue-600 to-teal-600 p-1.5 rounded-lg">
                <Waves className="w-4 h-4 text-white" />
              </div>
              <h1 className="text-sm font-bold text-gray-900">PP MPA</h1>
            </div>

            {/* Right: Profile Icon Only */}
            {isAuthenticated && user ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="flex items-center gap-3 hover:bg-gray-50 rounded-lg p-2 transition-colors" aria-label={`Account: ${user.name}`}>
                    <Avatar className="w-9 h-9 border-2 border-gray-200">
                      <AvatarImage src={user.avatar} alt={user.name} />
                      <AvatarFallback className="bg-gradient-to-br from-blue-600 to-teal-600 text-white text-xs">
                        {getInitials(user.name)}
                      </AvatarFallback>
                    </Avatar>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuItem onClick={() => navigate('/dashboard/profile')}>
                    <UserIcon className="w-4 h-4 mr-2" />
                    Profile
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={handleLogout} className="text-red-600">
                    <LogOut className="w-4 h-4 mr-2" />
                    Sign Out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Button
                onClick={() => navigate('/login')}
                variant="ghost"
                size="icon"
                className="h-9 w-9"
              >
                <LogIn className="h-5 w-5" />
              </Button>
            )}
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Sidebar Navigation - Desktop Only */}
        <aside className={`hidden lg:block h-full shrink-0 overflow-y-auto bg-white border-r border-gray-200 transition-[width] duration-200 ease-linear ${sidebarCollapsed ? 'w-16' : 'w-64'}`} style={{ WebkitOverflowScrolling: 'touch' }}>
          <div className={`flex items-center border-b border-gray-100 p-3 ${sidebarCollapsed ? 'justify-center' : 'justify-between'}`}>
            {!sidebarCollapsed && <div className="flex items-center gap-2"><Waves className="h-5 w-5 text-blue-600" /><span className="text-sm font-semibold text-slate-800">MPA System</span></div>}
            <TooltipProvider delayDuration={200}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="ghost" size="icon" onClick={toggleSidebar} aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
                    {sidebarCollapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">{sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
          <div className={`p-3 ${sidebarCollapsed ? 'px-2' : 'p-4'}`}>
            <NavigationMenu collapsed={sidebarCollapsed} />
          </div>

          {/* Quick Stats in Sidebar */}
          {!sidebarCollapsed && (user?.role === 'admin' || user?.role === 'staff' ? (
            <div className="p-4 mt-6 border-t border-gray-200">
              <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
                Quick Stats
              </h3>
              <div className="space-y-3">
                <div>
                  <p className="text-xs text-gray-600">Total MPAs</p>
                  <p className="text-2xl font-bold text-blue-600">{allMpas.length}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-600">Known Calculated Area</p>
                  <p className="text-2xl font-bold text-teal-600">{totalProtectedArea}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-600">Pending Approvals</p>
                  <p className="text-2xl font-bold text-amber-600">{approvalBadgeCount}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-600">Active Ordinances</p>
                  <p className="text-2xl font-bold text-green-600">{activeOrdinanceCount ?? "Not available"}</p>
                </div>
              </div>
            </div>
          ) : null)}
        </aside>

        {/* Main Content */}
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 md:p-6 lg:p-8">
          {isLoadingMpas && (
            <div className="mb-4 rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900" role="status" aria-live="polite">
              Loading current MPA records from the management service…
            </div>
          )}
          {mpaError && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900" role="alert">
              <span>MPA records could not be loaded: {mpaError}</span>
              <Button size="sm" variant="outline" disabled={isLoadingMpas} onClick={() => void refreshMpas()}>
                Retry
              </Button>
            </div>
          )}
          {!isLoadingMpas && !mpaError && mpaCount === 0 && (
            <div className="mb-4 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700" role="status">
              No MPAs are currently available from the management service.
            </div>
          )}
          <Outlet />
        </main>
      </div>
    </div>
  );
}