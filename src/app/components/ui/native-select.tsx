import * as React from "react";

import { cn } from "./utils";

/**
 * Shared styling for a native `<select>` (src/styles/native-select.css supplies the theme-aware chevron).
 * It keeps native semantics (keyboard, screen readers, the OS option list) and matches the Radix `Select` trigger: 40px
 * (44px on coarse pointers), `rounded-md`, the same `border-input` / `bg-input-background` tokens as the shared `Input`, and a 16px chevron 12px from the edge.
 * Inside the dashboard shell the legacy `.mpa-shell input/textarea/[role=combobox]` rule repaints fields with --input-bg / --mpa-line but does not
 * list `select`; native-select.css applies the same two values to `.native-select` so a select sits level with its neighbours there.
 * Width is the caller's choice: add `w-full` in forms, or leave it content-sized in filter bars. Size variants (e.g. `h-9`)
 * can be passed through `className` and win over the defaults.
 */
export const nativeSelectClass =
  "native-select h-10 pointer-coarse:h-11 rounded-md border border-input bg-input-background pl-3 text-sm text-fg outline-none transition-controls focus-visible:border-ring focus-visible:ring-ring/70 focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50";

const NativeSelect = React.forwardRef<HTMLSelectElement, React.ComponentProps<"select">>(
  ({ className, ...props }, ref) => (
    <select ref={ref} data-slot="native-select" className={cn(nativeSelectClass, className)} {...props} />
  ),
);
NativeSelect.displayName = "NativeSelect";

export { NativeSelect };
