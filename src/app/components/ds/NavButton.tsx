import { ArrowLeft } from "lucide-react";
import type { ComponentProps } from "react";
import { Link } from "react-router";

import { Button } from "../ui/button";
import { cn } from "../ui/utils";

/**
 * A page-level "go back" navigation control (Login's Back to Home, the Researcher section's Back to main site): a real button surface with the arrow
 * BEFORE the label, never floating text. It is a link (`<a>`), so it navigates like one, and it is a `secondary` button, so it is always visually
 * quieter than the primary action next to it. `quiet` uses the ghost style for places that already sit in a row of text links.
 * Stage actions inside a card (Login's "Back to Login") are not page navigation and keep their own treatment.
 */
export function NavButton({ to, quiet = false, className, children, ...props }: { to: string; quiet?: boolean } & Omit<ComponentProps<typeof Link>, "to">) {
  return (
    <Button asChild variant={quiet ? "ghost" : "secondary"} size={quiet ? "sm" : "default"} className={cn("group", !quiet && "h-10 px-4", className)}>
      <Link to={to} {...props}>
        <ArrowLeft aria-hidden="true" className="transition-transform duration-[var(--motion-fast)] group-hover:-translate-x-0.5 motion-reduce:transition-none" />
        {children}
      </Link>
    </Button>
  );
}
