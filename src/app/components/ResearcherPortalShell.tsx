import type { ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { Waves } from "lucide-react";

import { NavButton } from "./ds/NavButton";
import { ThemeToggle } from "./ds/ThemeToggle";
import { cn } from "./ui/utils";

/**
 * Dedicated layout for the public Researcher Portal: a slim top bar, one content column and a short footer. It
 * deliberately has no Admin/Staff links, sidebar or account chrome.
 *
 * `minimal` is for the one-time claim page: brand only, not a link, so a stray click cannot navigate away
 * (and discard) the unclaimed link before the researcher has revealed the token.
 */
export default function ResearcherPortalShell({
  title,
  lead,
  minimal = false,
  children,
}: {
  title: string;
  lead?: ReactNode;
  minimal?: boolean;
  children: ReactNode;
}) {
  const link = ({ isActive }: { isActive: boolean }) =>
    cn(
      "inline-flex min-h-9 items-center rounded-md px-3 text-sm transition-colors pointer-coarse:min-h-11",
      isActive ? "bg-selected font-medium text-link" : "text-fg-secondary hover:bg-hover hover:text-fg",
    );
  const brand = (
    <>
      <Waves className="size-6 shrink-0 text-link" aria-hidden="true" />
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate text-xs text-fg-muted">Puerto Princesa MPA</span>{" "}
        <span className="truncate text-base font-semibold text-fg">Research Data Portal</span>
      </span>
    </>
  );
  return (
    // min-h-dvh (not 100vh): on phones 100vh is the height with the browser toolbars hidden, which pushes the footer
    // below the visible area. The side safe-area padding is 0 in normal browsers; it keeps content clear of a
    // landscape notch if the page ever opts in to viewport-fit=cover. Header and footer bleed back out to the edges.
    <div className="page-wash flex min-h-dvh flex-col pl-[var(--safe-left)] pr-[var(--safe-right)] text-fg">
      <a
        href="#researcher-main"
        className="sr-only z-50 rounded-md bg-overlay px-4 py-2 text-sm text-fg focus:not-sr-only focus:fixed focus:left-[max(1rem,var(--safe-left))] focus:top-[max(1rem,var(--safe-top))]"
      >
        Skip to main content
      </a>
      <header data-shell="surface" className="-ml-[var(--safe-left)] -mr-[var(--safe-right)] border-b border-line pl-[var(--safe-left)] pr-[var(--safe-right)] pt-[var(--safe-top)]">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 sm:flex-nowrap sm:px-6 lg:px-8">
          {minimal ? (
            <div className="flex items-center gap-3">{brand}</div>
          ) : (
            <Link to="/researchers" className="flex min-h-9 min-w-0 items-center gap-3 rounded-md pointer-coarse:min-h-11">
              {brand}
            </Link>
          )}
          {!minimal && (
            <nav aria-label="Researcher portal" className="flex flex-wrap items-center gap-1 sm:shrink-0 sm:flex-nowrap">
              <NavLink to="/researchers" end className={link}>Portal</NavLink>
              <NavLink to="/researchers/request" className={link}>Request access</NavLink>
              <NavLink to="/researchers/request-status" className={link}>Request status</NavLink>
              <NavLink to="/researchers/data" className={link}>Download data</NavLink>
              <NavLink to="/researchers/api-guide" className={link}>API guide</NavLink>
              <NavButton to="/" quiet className="sm:ml-2">Back to main site</NavButton>
              <ThemeToggle />
            </nav>
          )}
        </div>
      </header>
      <main id="researcher-main" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 focus:outline-none sm:px-6 sm:py-10 lg:px-8">
        <h1 className="text-2xl font-semibold leading-tight text-fg sm:text-[1.75rem]">{title}</h1>
        {lead && <p className="mt-2 max-w-2xl text-base text-fg-secondary">{lead}</p>}
        <div className="mt-8">{children}</div>
      </main>
      <footer className="-ml-[var(--safe-left)] -mr-[var(--safe-right)] border-t border-line pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)]">
        <div className="mx-auto w-full max-w-6xl px-4 py-5 text-sm text-fg-muted sm:px-6 lg:px-8">
          Puerto Princesa Marine Protected Areas · Research Data Portal. Data is provided for research use.
        </div>
      </footer>
    </div>
  );
}
