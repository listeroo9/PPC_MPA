import { useEffect, useMemo, useState } from "react";
import type { UserRole } from "../contexts/AuthContext";
import { useActivityIcons } from "../hooks/useActivityIcons";
import type { OrdinanceIconCategory, OrdinanceIconRecord } from "../lib/ordinanceIconLibrary";
import { Ban, Check, Search } from "lucide-react";
import { InlineAlert } from "./ds/InlineAlert";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { eventIsFromNestedModalPortal, hasOpenNestedModalPortal } from "../lib/nestedModalPortal";
import { OrdinanceIconLibraryManager } from "./OrdinanceIconLibraryManager";

interface IconSelectorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  category: OrdinanceIconCategory;
  selectedIconKey?: string;
  darkTheme?: boolean;
  role: UserRole;
  onSelect: (icon: OrdinanceIconRecord) => void;
  /** Remove the rule's icon. */
  onClear: () => void;
}

const ROW = "flex w-full items-center gap-3 rounded-sm border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-info-line";
const SELECTED = "border-info-line bg-info-bg ring-1 ring-info-line";
const PLAIN = "border-line bg-surface hover:bg-surface-raised";

export function OrdinanceIconSelector({
  open,
  onOpenChange,
  category,
  selectedIconKey,
  darkTheme = false,
  role,
  onSelect,
  onClear,
}: IconSelectorProps) {
  const { icons, ready, loading, error, reload } = useActivityIcons({ load: open });
  const [query, setQuery] = useState("");
  const [libraryOpen, setLibraryOpen] = useState(false);

  useEffect(() => {
    if (open) setQuery("");
  }, [open, category]);

  const filteredIcons = useMemo(
    () => icons.filter((icon) =>
      icon.isActive &&
      icon.category === category &&
      icon.name.toLowerCase().includes(query.trim().toLowerCase())
    ),
    [icons, category, query],
  );
  const title = category === "allowed" ? "Allowed Icons" : "Prohibited Icons";

  return (
    <>
    <Dialog open={open && !libraryOpen} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName="!z-[2100] bg-surface"
        className={`manual-mpa-modal ${darkTheme ? "manual-mpa-dark" : ""} !z-[2110] flex max-h-[78dvh] w-[calc(100%-2rem)] max-w-2xl flex-col gap-0 overflow-hidden rounded-sm border border-line-strong bg-surface p-0 text-fg shadow-2xl`}
        onPointerDownOutside={(event) => {
          if (libraryOpen || hasOpenNestedModalPortal() || eventIsFromNestedModalPortal(event)) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (libraryOpen || hasOpenNestedModalPortal() || eventIsFromNestedModalPortal(event)) event.preventDefault();
        }}
      >
        <DialogHeader className="shrink-0 border-b border-line bg-surface-raised px-5 py-4 pr-14 text-left sm:px-7 sm:pr-16">
          <div className="flex flex-col items-start gap-3 sm:flex-row sm:justify-between">
            <div className="min-w-0">
              <DialogTitle className="text-lg font-bold text-fg">{title}</DialogTitle>
              <DialogDescription className="mt-1 text-sm text-fg-secondary">
                Choose a built-in or custom icon for {category === "allowed" ? "a permitted" : "a prohibited"} activity.
              </DialogDescription>
            </div>
            {role === "admin" && (
              <Button type="button" className="shrink-0 sm:mr-8 rounded-sm bg-info-bg text-fg hover:!bg-info-bg hover:!text-fg" onClick={() => setLibraryOpen(true)}>
                Icon Library
              </Button>
            )}
          </div>
        </DialogHeader>
        <div className="min-h-0 space-y-3 overflow-y-auto bg-surface p-4 sm:p-5">
          <div className="relative h-10">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
            <Input
              aria-label="Search icon names"
              className={`h-10 w-full pl-9 border-line-strong bg-surface text-fg placeholder:text-fg-muted ${darkTheme ? "focus-visible:border-info-line focus-visible:ring-info-line" : ""}`}
              placeholder="Search icon names"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {error && (
            <InlineAlert tone="warning" role="alert">
              <p>{ready ? "The icon list could not be refreshed." : "Custom icons could not be loaded."} {error}</p>
              <Button type="button" size="sm" variant="secondary" className="mt-2" disabled={loading} onClick={() => void reload()}>Try again</Button>
            </InlineAlert>
          )}
          <div className="space-y-2">
            <button type="button" onClick={() => { onClear(); onOpenChange(false); }} className={`${ROW} ${selectedIconKey ? PLAIN : SELECTED}`}>
              <span className="flex size-12 shrink-0 items-center justify-center rounded-sm border border-line bg-surface-raised"><Ban className="size-5 text-fg-muted" aria-hidden="true" /></span>
              <span className="min-w-0 flex-1 text-sm font-semibold text-fg">No icon</span>
              {!selectedIconKey && <Check aria-label="Selected" className="size-5 shrink-0 text-info" />}
            </button>
            {filteredIcons.map((icon) => {
              const selected = icon.iconKey === selectedIconKey?.trim().replace(/^bundled:/, "");
              return (
                <button
                  type="button"
                  key={icon.id}
                  onClick={() => {
                    onSelect(icon);
                    onOpenChange(false);
                  }}
                  className={`${ROW} ${selected ? SELECTED : PLAIN}`}
                >
                  <img src={icon.imageUrl} alt="" className="size-12 shrink-0 rounded-sm border border-line bg-surface object-contain p-1" />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-semibold text-fg">{icon.name}</span>
                    <span className="block text-xs capitalize text-fg-secondary">{icon.category}{icon.source === "custom" ? " · custom" : ""}</span>
                  </span>
                  {selected && <Check aria-label="Selected" className="size-5 shrink-0 text-info" />}
                </button>
              );
            })}
            {!ready && loading && <p role="status" className="py-4 text-center text-sm text-fg-secondary">Loading custom icons…</p>}
            {filteredIcons.length === 0 && (ready || !loading) && !(error && !ready) && (
              <p className="py-8 text-center text-sm text-fg-secondary">
                {query.trim() ? "No matching icons found." : `No ${category} icons available.${category === "allowed" && role === "admin" ? " Add one in the Icon Library." : ""}`}
              </p>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
    {role === "admin" && (
      <OrdinanceIconLibraryManager
        open={open && libraryOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setLibraryOpen(false);
        }}
      />
    )}
    </>
  );
}
