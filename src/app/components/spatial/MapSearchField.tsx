import { Search } from "lucide-react";
import type { ReactNode } from "react";

import { Input } from "../ui/input";
import { Label } from "../ui/label";

/**
 * The MPA search above the list of every map (POL-02 shared map interface; the public map's design). The caller owns the query and what
 * it searches (the public map filters published MPAs, View Map asks the backend, the Map Editor filters its own records); `children` holds
 * any status line (searching, failed).
 */
export function MapSearchField({ id, label, value, onChange, placeholder = "Search by name or barangay", children }: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-1.5 border-b border-line p-4">
      <Label htmlFor={id} className="text-xs font-medium text-fg-secondary">{label}</Label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden="true" />
        <Input id={id} type="search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} className="pl-8" />
      </div>
      {children}
    </div>
  );
}
