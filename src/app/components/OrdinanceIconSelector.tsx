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
        overlayClassName="!z-[2100] bg-black/60"
        className={`manual-mpa-modal ${darkTheme ? "manual-mpa-dark" : ""} !z-[2110] flex max-h-[78vh] w-[calc(100%-2rem)] max-w-2xl flex-col gap-0 overflow-hidden rounded-sm border border-slate-400 bg-white p-0 text-slate-900 shadow-2xl`}
        onPointerDownOutside={(event) => {
          if (libraryOpen || hasOpenNestedModalPortal() || eventIsFromNestedModalPortal(event)) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (libraryOpen || hasOpenNestedModalPortal() || eventIsFromNestedModalPortal(event)) event.preventDefault();
        }}
      >
        <DialogHeader className="shrink-0 border-b border-slate-300 bg-slate-100 px-5 py-4 pr-14 text-left sm:px-7 sm:pr-16">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <DialogTitle className="text-lg font-bold text-slate-900">{title}</DialogTitle>
              <DialogDescription className="mt-1 text-sm text-slate-700">
                Choose from bundled icons.{allowManagement ? "" : " Custom icon management is unavailable until backend persistence is supported."}
              </DialogDescription>
            </div>
            {allowManagement && role === "admin" && (
              <Button type="button" className="mr-8 shrink-0 rounded-sm bg-blue-800 text-white hover:!bg-blue-900 hover:!text-white" onClick={() => setLibraryOpen(true)}>
                Icon Library
              </Button>
            )}
          </div>
        </DialogHeader>
        <div className="min-h-0 space-y-3 overflow-y-auto bg-white p-4 sm:p-5">
          <div className="relative h-10">
            <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${darkTheme ? "text-slate-400" : "text-slate-500"}`} />
            <Input
              aria-label="Search icon names"
              className={`h-10 w-full pl-9 ${darkTheme ? "border-slate-400 bg-white text-slate-900 placeholder:text-slate-500 focus-visible:border-blue-700 focus-visible:ring-blue-700/20" : "border-slate-400 bg-white text-slate-900 placeholder:text-slate-500"}`}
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
                  className={`flex w-full items-center gap-3 rounded-sm border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 ${darkTheme ? "focus-visible:ring-sky-400" : "focus-visible:ring-blue-700"} ${selected ? darkTheme ? "border-sky-500 bg-sky-950 ring-1 ring-sky-500" : "border-blue-800 bg-blue-50 ring-1 ring-blue-700" : "border-slate-300 bg-white hover:bg-slate-50"}`}
                >
                  {icon.imageUrl
                    ? <img src={icon.imageUrl} alt="" className="size-12 shrink-0 rounded-sm border border-slate-200 bg-white object-contain p-1" />
                    : <div className="flex size-12 shrink-0 items-center justify-center rounded-sm border border-slate-300 bg-slate-100"><ImagePlus className="size-5 text-slate-500" /></div>}
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-sm font-semibold ${darkTheme ? "text-slate-100" : "text-slate-900"}`}>{icon.name}</span>
                    <span className={`block text-xs capitalize ${darkTheme ? "text-slate-400" : "text-slate-600"}`}>{icon.category}</span>
                  </span>
                  {selected && <Check aria-label="Selected" className={`size-5 shrink-0 ${darkTheme ? "text-sky-300" : "text-blue-800"}`} />}
                </button>
              );
            })}
            {loadError && <p role="alert" className="py-8 text-center text-sm text-red-700">{loadError}</p>}
            {!loadError && filteredIcons.length === 0 && (
              <p className={`py-8 text-center text-sm ${darkTheme ? "text-slate-400" : "text-slate-600"}`}>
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
