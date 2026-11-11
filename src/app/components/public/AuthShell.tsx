import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";

import logo from "../../../assets/logo.png";
import { cn } from "../ui/utils";

/**
 * Frame for the login family of pages (login, verification, access denied, not found, required password change): a calm
 * canvas, one restrained panel, a link home. No media, no gradients; safe-area padding keeps the panel clear of notches.
 */
export function AuthShell({ systemName, children, width = "md", showHome = true }: {
  systemName?: string;
  children: ReactNode;
  width?: "md" | "lg";
  showHome?: boolean;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)] pt-[var(--safe-top)] text-fg">
      <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <Link to="/" className="flex min-w-0 items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-brand">
          <img src={logo} alt="" className="size-9 shrink-0 object-contain" />
          <span className="min-w-0 truncate text-sm font-semibold">{systemName ?? "Marine Protected Areas"}</span>
        </Link>
        {showHome && (
          <Link to="/" className="inline-flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-sm text-fg-secondary outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-brand pointer-coarse:min-h-11">
            <ArrowLeft className="size-4" aria-hidden="true" />
            Back to Home
          </Link>
        )}
      </div>
      <main id="auth-main" className="flex flex-1 items-center justify-center px-4 py-8 sm:py-12">
        <div className={cn("w-full rounded-lg border border-line bg-surface p-6 sm:p-8", width === "md" ? "max-w-[26rem]" : "max-w-xl")}>{children}</div>
      </main>
    </div>
  );
}
