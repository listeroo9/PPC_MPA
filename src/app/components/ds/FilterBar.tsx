import { Search, X } from "lucide-react";
import type { FormEvent, ReactNode } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { cn } from "../ui/utils";

/** One compact toolbar: search, the filters a screen already has, a reset, and the result count. */
export function FilterBar({ search, onSubmit, onReset, resetVisible, resultCount, className, children }: {
  search?: { id?: string; label: string; value: string; onChange: (value: string) => void; placeholder?: string; maxLength?: number };
  /** For screens whose search runs on submit (the bar then renders as a <form>). */
  onSubmit?: () => void;
  /** Shows "Clear filters" when `resetVisible` (the caller knows whether any filter is active). */
  onReset?: () => void;
  resetVisible?: boolean;
  /** Already-available count, e.g. "12 results". */
  resultCount?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const Root = onSubmit ? "form" : "div";
  return (
    <Root
      role="search"
      onSubmit={onSubmit ? (event: FormEvent) => { event.preventDefault(); onSubmit(); } : undefined}
      className={cn("flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2.5", className)}
    >
      {search && (
        <div className="relative min-w-[14rem] flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden="true" />
          <Input
            id={search.id}
            type="search"
            maxLength={search.maxLength}
            aria-label={search.label}
            placeholder={search.placeholder ?? search.label}
            value={search.value}
            onChange={(event) => search.onChange(event.target.value)}
            className="pl-9"
          />
        </div>
      )}
      {children}
      {onReset && resetVisible && (
        <Button type="button" variant="ghost" size="sm" onClick={onReset}>
          <X aria-hidden="true" />
          Clear filters
        </Button>
      )}
      {resultCount !== undefined && <p role="status" className="ml-auto text-sm text-fg-muted">{resultCount}</p>}
    </Root>
  );
}
