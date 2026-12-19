import { LogIn, Menu } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";

import { followAboutAnchor } from "../../lib/sectionAnchor";

import logo from "../../../assets/logo.png";
import { ThemeToggle } from "../ds/ThemeToggle";
import { Button } from "../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { cn } from "../ui/utils";

export type PublicNavKey = "home" | "map" | "researchers";

const NAV: Array<{ key: PublicNavKey; label: string; to: string }> = [
  { key: "home", label: "Home", to: "/" },
  { key: "map", label: "Explore MPAs", to: "/view-map" },
  { key: "researchers", label: "Researcher Portal", to: "/researchers" },
];

const ALL_LINKS: PublicNavKey[] = ["home", "map", "researchers"];

const linkClass = (active: boolean) => cn(
  "inline-flex min-h-10 items-center rounded-md px-3 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand",
  active ? "bg-selected text-fg" : "text-fg-secondary hover:bg-hover hover:text-fg",
);

/**
 * Compact public navigation. Only routes that exist are linked. Below 768px the links move into a menu sheet (modal, so focus
 * is trapped while it is open); every target is at least 44px tall on touch.
 */
export function PublicHeader({ systemName, current, about, trailing, signedIn = false, wide = false, links = ALL_LINKS, showAccount = true, accountLabel = "Log in", accountVariant = "default", navPlacement = "center", sticky = true }: {
  systemName: string;
  current?: PublicNavKey;
  /** "page": the Landing itself (scrolls to its #about section); "link": any other public page (goes to /#about on the Landing). */
  about?: "page" | "link";
  /** Page-specific controls (for example the public map Reporting Info button). */
  trailing?: ReactNode;
  /** When someone is already logged in, the login link becomes a Dashboard link. */
  signedIn?: boolean;
  /** Match a full-width page (the public map) instead of the 1280px marketing column. */
  wide?: boolean;
  /** Which destination links this page offers. A page must not repeat an action it already shows in its body. */
  links?: PublicNavKey[];
  /** Show the Log in / Dashboard link. Off where the page body already presents it. */
  showAccount?: boolean;
  /** What the login link is called ("Dashboard" when someone is signed in). */
  accountLabel?: string;
  /** `secondary` where the page's own actions lead (the Landing hero). */
  accountVariant?: "default" | "secondary";
  /** `end`: the desktop links join the controls on the right (the Landing, whose only link is About, would leave it alone in the middle). */
  navPlacement?: "center" | "end";
  /** Stays at the top while the page scrolls (default). The public map turns this off on a constrained phone screen only (MOBILE-01 D),
   *  so the header scrolls away with the page and the map and its sheet get the screen; it comes back with normal scrolling. */
  sticky?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  // About chosen in the menu, on the Landing itself: the open sheet traps focus and gives it back to its button when it closes, so the move waits for that.
  const aboutAfterClose = useRef(false);
  const items = NAV.filter((item) => links.includes(item.key));
  // With nothing but About to offer, a menu would only hide one control: show it directly instead.
  const hasMenu = items.length > 0 || showAccount;
  const aboutLink = (className: string, onNavigate?: () => void) => about === "page"
    ? (
      <a href="#about" className={className} onClick={(event) => followAboutAnchor(event, onNavigate)}>About</a>
    )
    : <Link to={{ pathname: "/", hash: "#about" }} className={className} onClick={onNavigate}>About</Link>;
  const accountLink = signedIn ? { to: "/dashboard", label: "Dashboard" } : { to: "/login", label: accountLabel };
  const desktopNav = hasMenu && (
    <nav aria-label="Public navigation" className="hidden items-center gap-1 md:flex">
      {items.map((item) => (
        <Link key={item.key} to={item.to} aria-current={current === item.key ? "page" : undefined} className={linkClass(current === item.key)}>{item.label}</Link>
      ))}
      {about && aboutLink(linkClass(false))}
    </nav>
  );
  return (
    <header data-shell="canvas" className={cn(sticky ? "sticky top-0" : "relative", "z-40 border-b border-line pl-[var(--safe-left)] pr-[var(--safe-right)] pt-[var(--safe-top)]")}>
      <div className={cn("mx-auto flex min-h-14 items-center justify-between gap-3 px-4 sm:px-6", wide ? "max-w-[1600px]" : "max-w-7xl")}>
        <Link to="/" className="flex min-h-9 min-w-0 items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-brand pointer-coarse:min-h-11">
          <img src={logo} alt="" className="size-9 shrink-0 object-contain" />
          <span className="min-w-0 truncate text-sm font-semibold text-fg">{systemName}</span>
        </Link>

        {navPlacement === "center" && desktopNav}

        <div className="flex items-center gap-2">
          {navPlacement === "end" && desktopNav}
          {trailing}
          <ThemeToggle />
          {!hasMenu && about && aboutLink(cn(linkClass(false), "pointer-coarse:min-h-11"))}
          {showAccount && (
            <Button asChild size="sm" variant={accountVariant} className="hidden md:inline-flex">
              <Link to={accountLink.to}><LogIn aria-hidden="true" />{accountLink.label}</Link>
            </Button>
          )}
          {hasMenu && (
            <Button type="button" variant="secondary" size="icon" className="md:hidden" aria-label="Open menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}>
              <Menu aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent
          side="right"
          onCloseAutoFocus={(event) => {
            if (!aboutAfterClose.current) return;
            aboutAfterClose.current = false;
            followAboutAnchor(event);
          }}
          className="w-[min(20rem,100%)] gap-0 border-line bg-surface p-0 pb-[var(--safe-bottom)] pr-[var(--safe-right)] pt-[var(--safe-top)]"
        >
          <SheetHeader className="border-b border-line pr-14 text-left">
            <SheetTitle>Menu</SheetTitle>
            <SheetDescription className="sr-only">Public navigation links.</SheetDescription>
          </SheetHeader>
          <nav aria-label="Public menu" className="flex flex-col p-2">
            {items.map((item) => (
              <Link key={item.key} to={item.to} aria-current={current === item.key ? "page" : undefined} onClick={() => setMenuOpen(false)} className={cn(linkClass(current === item.key), "min-h-12 text-base")}>{item.label}</Link>
            ))}
            {about === "page"
              ? <a href="#about" className={cn(linkClass(false), "min-h-12 text-left text-base")} onClick={(event) => { event.preventDefault(); aboutAfterClose.current = true; setMenuOpen(false); }}>About</a>
              : about && aboutLink(cn(linkClass(false), "min-h-12 text-left text-base"), () => setMenuOpen(false))}
            {showAccount && (
              <Link to={accountLink.to} onClick={() => setMenuOpen(false)} className={cn(linkClass(false), "mt-2 min-h-12 border-t border-line pt-1 text-base")}>
                {accountVariant === "secondary" && <LogIn className="mr-2 size-4" aria-hidden="true" />}{accountLink.label}
              </Link>
            )}
          </nav>
        </SheetContent>
      </Sheet>
    </header>
  );
}
