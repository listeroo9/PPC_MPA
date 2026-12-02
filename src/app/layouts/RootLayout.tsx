import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type TouchEvent } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router";
import { RouteStage, RouteTransition } from "../components/ds/RouteTransition";
import { skipNextExit } from "../lib/pageTransition";
import { preloadDashboardWhenIdle } from "../lib/routeChunks";
import { hasSeenWelcome, markWelcomeSeen } from "../lib/welcomeSession";
import { WelcomeOverlay } from "../components/WelcomeOverlay";
import { LogoutConfirmDialog } from "../components/LogoutConfirmDialog";
import { Bell, CheckCircle, LogIn, LogOut, Menu, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { toast } from "sonner";

import { InlineAlert } from "../components/ds/InlineAlert";
import { PageContainer } from "../components/ds/PageContainer";
import { PageHeader } from "../components/ds/PageHeader";
import { RouteFallback } from "../components/ds/RouteFallback";
import { ChunkErrorBoundary } from "../components/ChunkErrorBoundary";
import { Avatar, AvatarFallback, AvatarImage } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "../components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../components/ui/tooltip";
import { useApprovals } from "../contexts/ApprovalContext";
import { useAuth } from "../contexts/AuthContext";
import { useMpa } from "../contexts/MpaContext";
import { useSystemSettings } from "../lib/systemSettings";
import { visibleNavGroups, routeMeta, type ShellRole } from "./navigation";
import { AccountMenu, initialsOf } from "./shell/AccountMenu";
import { BrandMark } from "./shell/BrandMark";
import { ThemeToggle } from "../components/ds/ThemeToggle";
import { SidebarNav, type NavCounts } from "./shell/SidebarNav";

const SIDEBAR_COLLAPSED_STORAGE_KEY = "mpa_sidebar_collapsed";
const DRAWER_MEDIA = "(max-width: 1023px)";

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function RootLayout() {
  const location = useLocation();
  // Once the shell is up, warm every dashboard page chunk when idle so moving between modules never waits on a download.
  useEffect(() => preloadDashboardWhenIdle(), []);
  const navigate = useNavigate();
  const { user, isAuthenticated, logout } = useAuth();
  const systemSettings = useSystemSettings(true);
  const { unreadNotificationCount, notificationError, isLoadingMpas, mpaError, mpaCount, refreshMpas } = useMpa();
  const { pendingCount, listLoading: approvalLoading, listError: approvalError } = useApprovals();

  const role: ShellRole | undefined = user?.role === "admin" || user?.role === "staff" ? user.role : undefined;
  const groups = useMemo(() => visibleNavGroups(role), [role]);
  const meta = routeMeta(location.pathname, role);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const loggingOut = useRef(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readCollapsed);
  const mainRef = useRef<HTMLElement | null>(null);
  const drawerNavigated = useRef(false);
  // The one-time Welcome: decided once, when the authenticated app first mounts in this session (after login, or after the mandatory password change).
  const [welcomeActive, setWelcomeActive] = useState(() => !hasSeenWelcome());
  const shellRef = useRef<HTMLDivElement>(null);
  const welcomeJustClosed = useRef(false);
  const lastPath = useRef(location.pathname);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  const notificationCount = user ? unreadNotificationCount : 0;
  const counts: NavCounts = {
    approvals: approvalError ? "!" : approvalLoading ? "…" : pendingCount,
    notifications: notificationError ? "!" : notificationCount,
  };

  /** Move keyboard/screen-reader focus to the page start (its <h1>, else <main>) and scroll the page to the top. */
  const focusPageStart = useCallback(() => {
    const main = mainRef.current;
    if (!main) return;
    main.scrollTo({ top: 0 });
    const heading = main.querySelector<HTMLElement>("h1");
    if (heading && !heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
    (heading ?? main).focus({ preventScroll: true });
  }, []);

  // While the Welcome is up the shell is inert: nothing underneath can take focus or be read, but it keeps mounting and loading as normal.
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    if (welcomeActive) shell.setAttribute("inert", "");
    else shell.removeAttribute("inert");
  }, [welcomeActive]);
  const finishWelcome = useCallback(() => {
    markWelcomeSeen();
    welcomeJustClosed.current = true;
    setWelcomeActive(false);
  }, []);
  // After it closes (and the shell is interactive again): the existing logical page-start focus.
  useEffect(() => {
    if (!welcomeActive && welcomeJustClosed.current) {
      welcomeJustClosed.current = false;
      focusPageStart();
    }
  }, [welcomeActive, focusPageStart]);

  // Orientation on route change: scroll to top and focus the page start (the tab title is DocumentTitle's job). Skipped while the
  // researcher is typing in a field, and for drawer navigation (the drawer hands focus over once it has closed).
  useEffect(() => {
    if (lastPath.current === location.pathname) return;
    lastPath.current = location.pathname;
    setMobileMenuOpen(false);
    if (drawerNavigated.current) return;
    const active = document.activeElement;
    const typing = active instanceof HTMLElement && mainRef.current?.contains(active) && active.matches("input, textarea, select, [contenteditable='true']");
    if (!typing) focusPageStart();
  }, [location.pathname, focusPageStart]);

  const toggleSidebar = () => {
    setSidebarCollapsed((collapsed) => {
      const next = !collapsed;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
      } catch {
        /* storage unavailable: the choice just isn't remembered */
      }
      return next;
    });
  };

  const handleLogout = async () => {
    try {
      await logout();
    } catch {
      toast.error("You were logged out on this device, but the server could not confirm session revocation.");
    } finally {
      navigate("/login", { replace: true });
    }
  };

  const logoutOpener = useRef<"account" | "drawer">("account");
  const requestLogout = (from: "account" | "drawer" = "account") => { logoutOpener.current = from; setLogoutOpen(true); };
  /** Cancel/Escape hand focus back to the control that led here (the Log out item itself is gone by then). */
  const logoutReturnFocus = () => document.querySelector<HTMLElement>(logoutOpener.current === "drawer" ? 'button[aria-label="Open navigation menu"]' : "[data-account-trigger]");
  const cancelLogout = () => setLogoutOpen(false);
  /** Confirmed: run the EXISTING handleLogout exactly once. The ref (not only state) blocks a second call in the same tick. */
  const confirmLogout = async () => {
    if (loggingOut.current) return;
    loggingOut.current = true;
    setLogoutBusy(true);
    try {
      await handleLogout();
    } finally {
      loggingOut.current = false;
      setLogoutBusy(false);
      setLogoutOpen(false);
    }
  };

  const onTouchStart = (event: TouchEvent) => {
    const touch = event.touches[0];
    touchStart.current = { x: touch.clientX, y: touch.clientY };
  };
  const onHeaderTouchEnd = (event: TouchEvent) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || !window.matchMedia(DRAWER_MEDIA).matches) return;
    const touch = event.changedTouches[0];
    // Swipe right from the very left edge opens the drawer.
    if (start.x < 30 && touch.clientX - start.x > 60 && Math.abs(touch.clientY - start.y) < 40) setMobileMenuOpen(true);
  };
  const onDrawerTouchEnd = (event: TouchEvent) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start) return;
    const touch = event.changedTouches[0];
    // Swipe left inside the drawer closes it.
    if (touch.clientX - start.x < -60 && Math.abs(touch.clientY - start.y) < 40) setMobileMenuOpen(false);
  };

  const showCount = (value: number | string) => (typeof value === "number" && value > 99 ? "99+" : value);

  return (
    <TooltipProvider delayDuration={200}>
      <div ref={shellRef} className="mpa-shell relative flex h-dvh min-h-0 flex-col overflow-hidden pl-[var(--safe-left)] pr-[var(--safe-right)] text-fg">
        <a
          href="#app-main"
          onClick={(event) => { event.preventDefault(); focusPageStart(); }}
          className="sr-only z-[60] rounded-md bg-overlay px-4 py-2 text-sm text-fg focus:not-sr-only focus:fixed focus:left-[max(1rem,var(--safe-left))] focus:top-[max(1rem,var(--safe-top))]"
        >
          Skip to main content
        </a>

        <header
          data-shell="app-header"
          className="z-40 -ml-[var(--safe-left)] -mr-[var(--safe-right)] shrink-0 border-b border-line pl-[var(--safe-left)] pr-[var(--safe-right)] pt-[var(--safe-top)]"
          onTouchStart={onTouchStart}
          onTouchEnd={onHeaderTouchEnd}
        >
          <div className="flex min-h-14 items-center gap-2 px-3 md:px-6 lg:px-8">
            <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="size-10 shrink-0 pointer-coarse:size-11 lg:hidden" aria-label="Open navigation menu" data-testid="mobile-menu-trigger">
                  <Menu className="size-5" aria-hidden="true" />
                </Button>
              </SheetTrigger>
              <SheetContent
                side="left"
                className="shell-marine w-[min(20rem,85vw)] max-w-none gap-0 p-0"
                onTouchStart={onTouchStart}
                onTouchEnd={onDrawerTouchEnd}
                onCloseAutoFocus={(event) => {
                  if (!drawerNavigated.current) return; // closed with Escape/overlay/swipe: Radix returns focus to the menu button
                  event.preventDefault();
                  drawerNavigated.current = false;
                  focusPageStart();
                }}
              >
                <SheetTitle className="sr-only">Navigation menu</SheetTitle>
                <SheetDescription className="sr-only">Pages you can open with your role</SheetDescription>
                <div className="flex h-full min-h-0 flex-col pb-[var(--safe-bottom)] pl-[var(--safe-left)] pt-[var(--safe-top)]">
                  <div data-shell-divider="" className="flex items-center gap-3 border-b px-4 py-3 pr-14">
                    <BrandMark className="size-11" />
                    <span className="min-w-0 leading-tight">
                      <span className="line-clamp-2 break-words text-sm font-semibold text-fg" title={systemSettings.systemInformation.name}>{systemSettings.systemInformation.name}</span>
                      <span className="block truncate text-xs text-fg-muted" title={systemSettings.systemInformation.organization}>{systemSettings.systemInformation.organization}</span>
                    </span>
                  </div>
                  {isAuthenticated && user && (
                    <div data-shell-divider="" className="flex items-center gap-3 border-b px-4 py-3">
                      <Avatar className="size-9 border border-line-strong">
                        <AvatarImage src={user.avatar} alt="" />
                        <AvatarFallback className="bg-surface-raised text-xs font-semibold text-fg">{initialsOf(user.name)}</AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-fg">{user.name}</p>
                        <p className="text-xs text-fg-muted">{user.role === "admin" ? "Admin" : "Staff"}</p>
                      </div>
                    </div>
                  )}
                  <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4">
                    <SidebarNav
                      groups={groups}
                      role={role}
                      pathname={location.pathname}
                      counts={counts}
                      touch
                      onNavigate={() => { drawerNavigated.current = true; skipNextExit(); setMobileMenuOpen(false); }}
                    />
                  </div>
                  <div data-shell-divider="" className="space-y-3 border-t p-4">
                    <p data-shell-label="" className="text-xs">Metrics use saved records.</p>
                    {isAuthenticated && (
                      <Button
                        variant="secondary"
                        className="w-full gap-2 border-danger-line text-danger hover:bg-danger-bg hover:text-danger"
                        data-testid="mobile-signout-button"
                        onClick={() => { setMobileMenuOpen(false); requestLogout("drawer"); }}
                      >
                        <LogOut aria-hidden="true" />
                        Log out
                      </Button>
                    )}
                  </div>
                </div>
              </SheetContent>
            </Sheet>

            {/* Desktop: the system identity sits at the left of the bar (quieter than the page's <h1>); the logo itself belongs to the sidebar. */}
            <p className="hidden min-w-0 max-w-[22rem] shrink-0 truncate text-sm font-semibold text-fg-secondary lg:block xl:max-w-none" data-testid="header-system-name" title={systemSettings.systemInformation.name}>{systemSettings.systemInformation.name}</p>
            {/* On desktop the page's own <h1> is the title, so the bar repeats it only below lg, where the sidebar is hidden. */}
            <PageHeader title={meta.title} breadcrumbs={meta.breadcrumbs} as="p" titleClassName="lg:hidden" className="min-w-0 flex-1" />

            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              {role === "admin" && (approvalError || pendingCount > 0) && (
                <Link
                  to="/dashboard/admin-approvals"
                  className="motion-pop inline-flex min-h-10 min-w-10 items-center justify-center gap-1.5 rounded-md border border-warning-line bg-warning-bg px-2 text-sm font-medium text-warning transition-colors hover:brightness-110 pointer-coarse:min-h-11 xl:px-2.5"
                >
                  <CheckCircle className="size-4 shrink-0" aria-hidden="true" />
                  <span className="sr-only">Admin approvals: </span>
                  {approvalError ? (
                    <>
                      <span aria-hidden="true">!</span>
                      <span className="sr-only">error, could not load the pending count</span>
                    </>
                  ) : (
                    <>
                      <span>{showCount(pendingCount)}</span>
                      <span className="hidden xl:inline">{" "}pending</span>
                    </>
                  )}
                </Link>
              )}

              {isAuthenticated && user ? (
                <>
                  <Link
                    to="/dashboard/notifications"
                    className="relative inline-flex size-10 items-center justify-center rounded-md text-fg-secondary transition-colors hover:bg-hover hover:text-fg pointer-coarse:size-11"
                    aria-label={notificationError ? "Notifications: could not load the unread count" : notificationCount > 0 ? `Notifications: ${notificationCount} unread` : "Notifications"}
                    title={notificationError ?? undefined}
                  >
                    <Bell className="size-5" aria-hidden="true" />
                    {(notificationError || notificationCount > 0) && (
                      <Badge variant={notificationError ? "danger" : "info"} aria-hidden="true" className="motion-pop absolute -right-0.5 -top-0.5 h-5 min-w-5 px-1">
                        {notificationError ? "!" : showCount(notificationCount)}
                      </Badge>
                    )}
                  </Link>
                  <ThemeToggle className="size-10 pointer-coarse:size-11" />
                  <AccountMenu user={user} onSignOut={() => requestLogout("account")} />
                </>
              ) : (
                <Button onClick={() => navigate("/login")} variant="secondary" className="gap-2">
                  <LogIn aria-hidden="true" />
                  Log in
                </Button>
              )}
            </div>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div
            data-shell="app-sidebar"
            className={`shell-marine relative z-30 hidden shrink-0 flex-col border-r transition-[width] duration-200 ease-linear motion-reduce:transition-none lg:flex ${sidebarCollapsed ? "w-16" : "w-[15.5rem]"}`}
          >
            <div data-shell-divider="" className={`flex shrink-0 border-b px-3 py-3 ${sidebarCollapsed ? "flex-col items-center gap-2" : "items-center justify-between gap-2"}`}>
              <div className={`flex min-w-0 items-center gap-3 ${sidebarCollapsed ? "justify-center" : ""}`}>
                <BrandMark className={sidebarCollapsed ? "size-10" : "size-12"} />
                {!sidebarCollapsed && (
                  <span className="min-w-0 leading-tight">
                    <span className="line-clamp-2 break-words text-sm font-semibold text-fg" title={systemSettings.systemInformation.name}>{systemSettings.systemInformation.name}</span>
                    <span className="block truncate text-xs" data-shell-label="" title={systemSettings.systemInformation.organization}>{systemSettings.systemInformation.organization}</span>
                  </span>
                )}
              </div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="ghost" size="icon" onClick={toggleSidebar} aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!sidebarCollapsed}>
                    {sidebarCollapsed ? <PanelLeftOpen className="size-4" aria-hidden="true" /> : <PanelLeftClose className="size-4" aria-hidden="true" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">{sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}</TooltipContent>
              </Tooltip>
            </div>
            <div className={`min-h-0 flex-1 overflow-y-auto overscroll-contain py-4 ${sidebarCollapsed ? "px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" : "px-3"}`}>
              <SidebarNav groups={groups} role={role} pathname={location.pathname} counts={counts} collapsed={sidebarCollapsed} />
            </div>
            {!sidebarCollapsed && <p data-shell-divider="" data-shell-label="" className="border-t px-4 py-3 text-xs">Metrics use saved records.</p>}
          </div>

          {/* A Tab stop: a page with nothing focusable in it (an error or empty state) must still scroll by keyboard. The ring is inset because the shell clips what is outside main. */}
          <main id="app-main" ref={mainRef} data-scroll-root="" tabIndex={0} className="shell-main relative min-h-0 min-w-0 flex-1 overflow-y-auto focus-visible:-outline-offset-2">
            <RouteStage className="min-h-full">
            <PageContainer fullBleed={meta.fullBleed}>
              {isLoadingMpas && (
                <InlineAlert tone="info" role="status" className="mb-4">
                  <p>Loading current MPA records from the management service…</p>
                </InlineAlert>
              )}
              {mpaError && (
                <InlineAlert tone="danger" role="alert" className="mb-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span>MPA records could not be loaded: {mpaError}</span>
                    <Button size="sm" variant="secondary" disabled={isLoadingMpas} onClick={() => void refreshMpas()}>
                      Retry
                    </Button>
                  </div>
                </InlineAlert>
              )}
              {!isLoadingMpas && !mpaError && mpaCount === 0 && (
                <InlineAlert tone="info" role="status" className="mb-4">
                  <p>No MPAs are currently available from the management service.</p>
                </InlineAlert>
              )}
              {/* The routed page only (never the shell or the alerts above): it closes before the router swaps it and opens after.
                  Pages with a Leaflet map (fullBleed) use the opacity-only category so no transform ever wraps the map.
                  The drawer skips the closing phase (its sheet already closes) via skipNextExit. */}
              <RouteTransition motion={meta.fullBleed ? "fade" : "enter"}>
                <ChunkErrorBoundary resetKey={location.pathname}>
                  <Suspense fallback={<RouteFallback />}>
                    <Outlet />
                  </Suspense>
                </ChunkErrorBoundary>
              </RouteTransition>
            </PageContainer>
            </RouteStage>
          </main>
        </div>
      </div>
      {/* The one-time Welcome: a layer above the (inert) shell, not a modal; the shell above keeps mounting and loading underneath. Toasts sit above it. */}
      {welcomeActive && user && <WelcomeOverlay name={user.name} role={user.role === "admin" ? "Admin" : "Staff"} systemName={systemSettings.systemInformation.name} onDone={finishWelcome} />}
      <LogoutConfirmDialog open={logoutOpen} busy={logoutBusy} onCancel={cancelLogout} onConfirm={() => void confirmLogout()} returnFocusTo={logoutReturnFocus} />
    </TooltipProvider>
  );
}
