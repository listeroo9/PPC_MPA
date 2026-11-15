import logo from "../../../assets/logo.png";
import { cn } from "../../components/ui/utils";

/**
 * The project logo in a defined tile at the top of the authenticated sidebar / drawer. Decorative: the system name always sits beside it
 * (or, in the collapsed rail, the page's landmark and the header already name the system), so it adds no announcement.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span data-shell-brand="" className={cn("flex shrink-0 items-center justify-center rounded-xl border border-[var(--nav-selected-edge)] bg-[var(--nav-selected)] p-1.5 shadow-[inset_0_1px_0_var(--nav-selected-sheen)]", className)}>
      <img src={logo} alt="" aria-hidden="true" width={48} height={48} className="size-full object-contain" />
    </span>
  );
}
