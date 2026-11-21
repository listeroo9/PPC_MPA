import { useEffect, useMemo, useState } from "react";
import type { UserRole } from "../contexts/AuthContext";
import {
  loadOrdinanceIconLibrary,
  validateOrdinanceIconImage,
  type OrdinanceIconCategory,
  type OrdinanceIconRecord,
} from "../lib/ordinanceIconLibrary";
import { eventIsFromNestedModalPortal, hasOpenNestedModalPortal } from "../lib/nestedModalPortal";
import { ImagePlus, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";
import { InlineAlert } from "./ds/InlineAlert";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";

// The Library marks itself as a nested layer (so the dialog beneath it ignores presses), so its own guards must skip its own content.
const LIBRARY_CONTENT = "[data-icon-library-content]";

type IconCategoryFilter = "all" | OrdinanceIconCategory;

interface OrdinanceIconLibraryManagerProps {
  open: boolean;
  role: UserRole;
  onOpenChange: (open: boolean) => void;
}

interface IconEditorProps {
  open: boolean;
  icon?: OrdinanceIconRecord;
  onOpenChange: (open: boolean) => void;
}

function IconEditor({ open, icon, onOpenChange }: IconEditorProps) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState<OrdinanceIconCategory | "">("");
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [previewUrl, setPreviewUrl] = useState("");

  useEffect(() => {
    if (!open) return;
    setName(icon?.name ?? "");
    setCategory(icon?.category ?? "");
    setFile(null);
    setFileError("");
  }, [icon, open]);

  useEffect(() => {
    if (!file) {
      setPreviewUrl(icon?.imageUrl ?? "");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file, icon]);

  const selectFile = (nextFile: File | null) => {
    setFile(nextFile);
    setFileError(nextFile ? validateOrdinanceIconImage(nextFile) ?? "" : "");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-modal-nested-content="true"
        overlayClassName="!z-[2300] bg-surface"
        className="manual-mpa-modal manual-mpa-dark !z-[2310] max-h-[84dvh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-sm border border-line-strong bg-surface text-fg shadow-2xl"
      >
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="text-lg font-bold text-fg">{icon ? "Edit Icon" : "Add Icon"}</DialogTitle>
          <DialogDescription className="text-fg-secondary">Manage a reusable activity icon for ordinance entries.</DialogDescription>
        </DialogHeader>
        <div className="space-y-5 pt-1">
          {/* Icon storage does not exist yet (the library only reads the bundled icons), so say so first, before anything is entered. */}
          <InlineAlert tone="warning">
            <p className="font-semibold">{icon ? "Editing icons is not available yet." : "Adding icons is not available yet."}</p>
            <p>Icon storage has not been set up, so nothing entered here can be saved. You can still check an image to preview it.</p>
          </InlineAlert>
          <div className="space-y-2">
            {/* These tabs choose a value and have no panels, so the trigger must not point `aria-controls` at a panel that does not exist (axe: aria-valid-attr-value). */}
            {/* A <label> cannot carry aria-required (axe: aria-allowed-attr). The group is named by this label, and the requirement is spoken as part of that name. */}
            <Label id="ordinance-icon-category-label" className="text-sm font-semibold text-fg">Icon Category<span aria-hidden="true" className="ml-0.5 text-danger">*</span><span className="sr-only"> (required)</span></Label>
            <Tabs value={category} onValueChange={(value) => setCategory(value as OrdinanceIconCategory)}>
              <TabsList aria-labelledby="ordinance-icon-category-label" className="grid h-10 w-full grid-cols-2 gap-0 overflow-hidden rounded-sm border border-line-strong bg-surface p-0">
                <TabsTrigger value="allowed" aria-controls={undefined} className="h-full min-h-0 w-full rounded-none border-0 px-3 py-0 text-sm font-medium text-fg-secondary data-[state=inactive]:hover:!bg-surface-raised data-[state=inactive]:hover:!text-fg data-[state=active]:bg-brand data-[state=active]:text-brand-fg data-[state=active]:hover:!bg-brand data-[state=active]:hover:!text-brand-fg data-[state=active]:shadow-none">Allowed</TabsTrigger>
                <TabsTrigger value="prohibited" aria-controls={undefined} className="h-full min-h-0 w-full rounded-none border-0 px-3 py-0 text-sm font-medium text-fg-secondary hover:!bg-surface hover:!text-fg data-[state=active]:bg-danger-bg data-[state=active]:text-fg data-[state=active]:hover:!bg-danger-bg data-[state=active]:hover:!text-fg data-[state=active]:shadow-none">Prohibited</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          <div className="space-y-2">
            <Label htmlFor="ordinance-icon-name" className="text-sm font-semibold text-fg">Icon Name<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
            <Input
              id="ordinance-icon-name"
              className="h-10 border-line-strong bg-surface text-fg placeholder:text-fg-muted focus-visible:border-info-line focus-visible:ring-2 focus-visible:ring-info-line"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ordinance-icon-file" className="text-sm font-semibold text-fg">Icon Image{!icon?.imageUrl && !icon?.imageBlob && <span aria-hidden="true" className="ml-0.5 text-danger">*</span>}</Label>
            <Input
              id="ordinance-icon-file"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              required={!icon?.imageUrl && !icon?.imageBlob}
              className="h-10 border-line-strong bg-surface text-fg file:mr-3 file:rounded-sm file:border-0 file:bg-surface-raised file:px-2 file:py-1 file:text-sm file:font-medium file:text-fg"
              onChange={(event) => selectFile(event.target.files?.[0] ?? null)}
            />
            <p className="text-xs text-fg-secondary">PNG, JPEG, WebP, or GIF; maximum 5 MB.</p>
            {file && <p className="text-xs text-fg-secondary">Selected file: {file.name}</p>}
            {fileError && <p role="alert" className="text-sm text-danger">{fileError}</p>}
          </div>
          {previewUrl && (
            <div className="flex items-center gap-3 rounded-sm border border-line bg-surface-raised p-3">
              <img src={previewUrl} alt="Icon preview" className="size-14 rounded-sm border border-line bg-surface object-contain p-1" />
              <span className="text-sm font-medium text-fg">{name || "Icon preview"}</span>
            </div>
          )}
          <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function OrdinanceIconLibraryManager({ open, role, onOpenChange }: OrdinanceIconLibraryManagerProps) {
  const [icons, setIcons] = useState<OrdinanceIconRecord[]>([]);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<IconCategoryFilter>("all");
  const [editingIcon, setEditingIcon] = useState<OrdinanceIconRecord | undefined>();
  const [editorOpen, setEditorOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<OrdinanceIconRecord | null>(null);
  const isAdmin = role === "admin";

  useEffect(() => {
    if (!open) return;
    let active = true;
    let release: (() => void) | undefined;
    setLoadError("");
    loadOrdinanceIconLibrary().then((library) => {
      release = library.release;
      if (active) setIcons(library.icons);
      else release();
    }).catch((error: unknown) => {
      if (active) {
        setIcons([]);
        setLoadError(error instanceof Error ? error.message : "Unable to load the icon library.");
      }
    });
    return () => {
      active = false;
      release?.();
    };
  }, [open]);

  const filteredIcons = useMemo(() => icons.filter((icon) =>
    icon.name.toLowerCase().includes(query.trim().toLowerCase())
    && (filter === "all" || icon.category === filter),
  ), [filter, icons, query]);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          data-modal-nested-content="true"
          data-icon-library-content=""
          overlayClassName="!z-[2190] bg-surface"
          className="manual-mpa-modal manual-mpa-dark !z-[2200] flex h-[82dvh] w-[calc(100%-2rem)] max-w-5xl flex-col gap-0 overflow-hidden rounded-sm border border-line-strong bg-surface p-0 text-fg shadow-2xl"
          onPointerDownOutside={(event) => {
            if (editorOpen || pendingDelete || hasOpenNestedModalPortal(LIBRARY_CONTENT) || eventIsFromNestedModalPortal(event, LIBRARY_CONTENT)) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (editorOpen || pendingDelete || hasOpenNestedModalPortal(LIBRARY_CONTENT) || eventIsFromNestedModalPortal(event, LIBRARY_CONTENT)) event.preventDefault();
          }}
        >
          <DialogHeader className="shrink-0 border-b border-line bg-surface-raised px-5 py-4 text-left sm:px-7">
            <div className="grid min-h-12 grid-cols-[minmax(0,1fr)_12rem] items-center gap-3">
              <div className="min-w-0 self-start">
                <DialogTitle className="text-lg font-bold text-fg">Icon Library</DialogTitle>
                <DialogDescription className="mt-1 text-sm text-fg-secondary">Reusable icons for permitted and prohibited activities.</DialogDescription>
              </div>
              {isAdmin && (
                <Button type="button" className="justify-self-center rounded-sm bg-info-bg text-fg hover:!bg-info-bg hover:!text-fg" onClick={() => {
                  setEditingIcon(undefined);
                  setEditorOpen(true);
                }}>
                  <Plus className="mr-2 size-4" />Add Icon
                </Button>
              )}
            </div>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 sm:px-7">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
                <Input aria-label="Search icon library" className="h-10 border-line-strong bg-surface pl-9 text-fg placeholder:text-fg-muted" placeholder="Search icon names" value={query} onChange={(event) => setQuery(event.target.value)} />
              </div>
              <Select value={filter} onValueChange={(value) => setFilter(value as IconCategoryFilter)}>
                <SelectTrigger aria-label="Filter icon library" className="manual-icon-library-filter-trigger h-10 border-line-strong bg-surface text-fg">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="manual-mpa-select-content manual-icon-library-filter-content">
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="allowed">Allowed</SelectItem>
                  <SelectItem value="prohibited">Prohibited</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
              {loadError && <p role="alert" className="py-8 text-center text-sm text-danger">{loadError}</p>}
              {!loadError && filteredIcons.map((icon) => (
                <div key={icon.id} className="flex items-center justify-between gap-3 rounded-sm border border-line bg-surface p-3">
                  <div className="flex min-w-0 items-center gap-3">
                    {icon.imageUrl
                      ? <img src={icon.imageUrl} alt="" className="size-12 rounded-sm border border-line bg-surface object-contain p-1" />
                      : <div className="flex size-12 items-center justify-center rounded-sm border border-line bg-surface-raised"><ImagePlus className="size-5 text-fg-muted" /></div>}
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-fg">{icon.name}</p>
                      <p className="mt-0.5 text-xs text-fg-secondary">{icon.source === "bundled" ? "Bundled" : "Uploaded"}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-full border border-line bg-surface-raised px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-fg-secondary">{icon.category}</span>
                    {isAdmin && (
                      <div className="flex items-center gap-1">
                        <Button type="button" variant="secondary" size="sm" aria-label={`Edit icon ${icon.name}`} onClick={() => {
                          setEditingIcon(icon);
                          setEditorOpen(true);
                        }}>
                          <Pencil aria-hidden="true" />Edit
                        </Button>
                        {/* Delete only opens the confirmation (the confirmation owns the destructive treatment), so it is a secondary action with a trash icon and a verb. */}
                        <Button type="button" variant="secondary" size="sm" aria-label={`Delete icon ${icon.name}`} onClick={() => setPendingDelete(icon)}>
                          <Trash2 aria-hidden="true" />Delete
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {!loadError && filteredIcons.length === 0 && <p className="py-10 text-center text-sm text-fg-secondary">No icons match this filter.</p>}
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <IconEditor open={editorOpen} onOpenChange={setEditorOpen} icon={editingIcon} />
      <AlertDialog open={Boolean(pendingDelete)} onOpenChange={(nextOpen) => {
        if (!nextOpen) setPendingDelete(null);
      }}>
        <AlertDialogContent overlayClassName="!z-[2400] bg-surface" className="manual-mpa-dark !z-[2410] border-line-strong bg-surface text-fg">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-fg">Delete icon?</AlertDialogTitle>
            <AlertDialogDescription className="text-fg-secondary">
              {pendingDelete?.source === "bundled"
                ? "Bundled system icons are protected and cannot be deleted."
                : "Icon deletion is unavailable until custom icon persistence is supported."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
