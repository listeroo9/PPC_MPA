import { ArrowLeft } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Link } from "react-router";

import logo from "../../../assets/logo.png";
import { cn } from "../ui/utils";

/**
 * The brand block at the top of an auth card: the project logo, then the system name. It is decorative-plus-text (the logo has no alt, the
 * name beside it identifies the system), has fixed dimensions so nothing shifts while it loads, and is meant to sit OUTSIDE any
 * transitioning content so it stays still while the form underneath changes.
 */
export function AuthBrand({ systemName }: { systemName?: string }) {
  return (
    <div className="mb-6 flex flex-col items-center gap-2 text-center" data-auth-brand="">
      <img src={logo} alt="" aria-hidden="true" width={56} height={56} className="size-12 shrink-0 object-contain sm:size-14" />
      <p className="text-sm font-medium text-fg-secondary">{systemName ?? "Marine Protected Areas"}</p>
    </div>
  );
}

/**
 * Frame for the login family of pages (login, verification, access denied, not found, required password change): a calm
 * canvas, one restrained panel, a link home. No media, no gradients; safe-area padding keeps the panel clear of notches.
 */
export function AuthShell({ systemName, children, width = "md", showHome = true, cardRef }: {
  systemName?: string;
  /** The card element, for feedback that moves the whole card (see useShake). */
  cardRef?: Ref<HTMLDivElement>;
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
        <div ref={cardRef} className={cn("w-full rounded-lg border border-line bg-surface p-6 sm:p-8", width === "md" ? "max-w-[26rem]" : "max-w-xl")}>{children}</div>
      </main>
    </div>
  );
}
