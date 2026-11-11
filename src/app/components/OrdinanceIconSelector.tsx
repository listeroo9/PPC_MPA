import { useEffect, useMemo, useState } from "react";
import type { UserRole } from "../contexts/AuthContext";
import { loadOrdinanceIconLibrary, type OrdinanceIconCategory, type OrdinanceIconRecord } from "../lib/ordinanceIconLibrary";
import { Check, ImagePlus, Search } from "lucide-react";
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
  allowManagement?: boolean;
  role: UserRole;
  actorId?: string;
  onSelect: (icon: OrdinanceIconRecord) => void;
}

export function OrdinanceIconSelector({
  open,
  onOpenChange,
  category,
  selectedIconKey,
  darkTheme = false,
  allowManagement = false,
  role,
  onSelect,
}: IconSelectorProps) {
  const [icons, setIcons] = useState<OrdinanceIconRecord[]>([]);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
  const [libraryOpen, setLibraryOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoadError("");
    loadOrdinanceIconLibrary().then(({ icons: loadedIcons, release }) => {
      if (active) setIcons(loadedIcons);
      else release();
    }).catch((error: unknown) => {
      if (!active) return;
      setIcons([]);
      setLoadError(error instanceof Error ? error.message : "Unable to load ordinance icons.");
    });
    return () => {
      active = false;
    };
  }, [open]);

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
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <DialogTitle className="text-lg font-bold text-fg">{title}</DialogTitle>
              <DialogDescription className="mt-1 text-sm text-fg-secondary">
                Choose from bundled icons.{allowManagement ? "" : " Custom icon management is unavailable until backend persistence is supported."}
              </DialogDescription>
            </div>
            {allowManagement && role === "admin" && (
              <Button type="button" className="mr-8 shrink-0 rounded-sm bg-info-bg text-fg hover:!bg-info-bg hover:!text-fg" onClick={() => setLibraryOpen(true)}>
                Icon Library
              </Button>
            )}
          </div>
        </DialogHeader>
        <div className="min-h-0 space-y-3 overflow-y-auto bg-surface p-4 sm:p-5">
          <div className="relative h-10">
            <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${darkTheme ? "text-fg-muted" : "text-fg-muted"}`} />
            <Input
              aria-label="Search icon names"
              className={`h-10 w-full pl-9 ${darkTheme ? "border-line-strong bg-surface text-fg placeholder:text-fg-muted focus-visible:border-info-line focus-visible:ring-info-line" : "border-line-strong bg-surface text-fg placeholder:text-fg-muted"}`}
              placeholder="Search icon names"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            {filteredIcons.map((icon) => {
              const selected = icon.iconKey === selectedIconKey;
              return (
                <button
                  type="button"
                  key={icon.id}
                  onClick={() => {
                    onSelect(icon);
                    onOpenChange(false);
                  }}
                  className={`flex w-full items-center gap-3 rounded-sm border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 ${darkTheme ? "focus-visible:ring-info-line" : "focus-visible:ring-info-line"} ${selected ? darkTheme ? "border-info-line bg-info-bg ring-1 ring-info-line" : "border-info-line bg-info-bg ring-1 ring-info-line" : "border-line bg-surface hover:bg-surface-raised"}`}
                >
                  {icon.imageUrl
                    ? <img src={icon.imageUrl} alt="" className="size-12 shrink-0 rounded-sm border border-line bg-surface object-contain p-1" />
                    : <div className="flex size-12 shrink-0 items-center justify-center rounded-sm border border-line bg-surface-raised"><ImagePlus className="size-5 text-fg-muted" /></div>}
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-sm font-semibold ${darkTheme ? "text-fg" : "text-fg"}`}>{icon.name}</span>
                    <span className={`block text-xs capitalize ${darkTheme ? "text-fg-muted" : "text-fg-secondary"}`}>{icon.category}</span>
                  </span>
                  {selected && <Check aria-label="Selected" className={`size-5 shrink-0 ${darkTheme ? "text-info" : "text-info"}`} />}
                </button>
              );
            })}
            {loadError && <p role="alert" className="py-8 text-center text-sm text-danger">{loadError}</p>}
            {!loadError && filteredIcons.length === 0 && (
              <p className={`py-8 text-center text-sm ${darkTheme ? "text-fg-muted" : "text-fg-secondary"}`}>
                {query.trim() ? "No matching icons found." : `No ${category} icons available.`}
              </p>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
    {allowManagement && role === "admin" && (
      <OrdinanceIconLibraryManager
        open={open && libraryOpen}
        role={role}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setLibraryOpen(false);
        }}
      />
    )}
    </>
  );
}
