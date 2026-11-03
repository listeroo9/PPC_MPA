import { useEffect, useMemo, useState } from "react";
import type { UserRole } from "../contexts/AuthContext";
import {
  loadOrdinanceIconLibrary,
  validateOrdinanceIconEditor,
  validateOrdinanceIconImage,
  type OrdinanceIconCategory,
  type OrdinanceIconRecord,
} from "../lib/ordinanceIconLibrary";
import { eventIsFromNestedModalPortal, hasOpenNestedModalPortal } from "../lib/nestedModalPortal";
import { ImagePlus, Pencil, Plus, Search, ShieldAlert } from "lucide-react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";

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
  const validationError = validateOrdinanceIconEditor({
    category,
    name,
    file,
    hasExistingImage: Boolean(icon?.imageUrl || icon?.imageBlob),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-modal-nested-content="true"
        overlayClassName="!z-[2300] bg-black/60"
        className="manual-mpa-modal manual-mpa-dark !z-[2310] max-h-[84vh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-sm border border-slate-400 bg-white text-slate-900 shadow-2xl"
      >
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="text-lg font-bold text-slate-900">{icon ? "Edit Icon" : "Add Icon"}</DialogTitle>
          <DialogDescription className="text-slate-700">Manage a reusable activity icon for ordinance entries.</DialogDescription>
        </DialogHeader>
        <div className="space-y-5 pt-1">
          <div className="space-y-2">
            <Label className="text-sm font-semibold text-slate-800" aria-required="true">Icon Category *</Label>
            <Tabs value={category} onValueChange={(value) => setCategory(value as OrdinanceIconCategory)}>
              <TabsList aria-label="Icon Category" className="grid h-10 w-full grid-cols-2 gap-0 overflow-hidden rounded-sm border border-slate-700 bg-slate-900 p-0">
                <TabsTrigger value="allowed" className="h-full min-h-0 w-full rounded-none border-0 px-3 py-0 text-sm font-medium text-slate-300 hover:!bg-slate-700 hover:!text-white data-[state=active]:bg-blue-700 data-[state=active]:text-white data-[state=active]:hover:!bg-blue-700 data-[state=active]:hover:!text-white data-[state=active]:shadow-none">Allowed</TabsTrigger>
                <TabsTrigger value="prohibited" className="h-full min-h-0 w-full rounded-none border-0 px-3 py-0 text-sm font-medium text-slate-300 hover:!bg-slate-700 hover:!text-white data-[state=active]:bg-red-800 data-[state=active]:text-white data-[state=active]:hover:!bg-red-800 data-[state=active]:hover:!text-white data-[state=active]:shadow-none">Prohibited</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          <div className="space-y-2">
            <Label htmlFor="ordinance-icon-name" className="text-sm font-semibold text-slate-800">Icon Name *</Label>
            <Input
              id="ordinance-icon-name"
              className="h-10 border-slate-400 bg-white text-slate-900 placeholder:text-slate-500 focus-visible:border-blue-700 focus-visible:ring-2 focus-visible:ring-blue-700/20"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ordinance-icon-file" className="text-sm font-semibold text-slate-800">Icon Image *</Label>
            <Input
              id="ordinance-icon-file"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              required={!icon?.imageUrl && !icon?.imageBlob}
              className="h-10 border-slate-400 bg-white text-slate-900 file:mr-3 file:rounded-sm file:border-0 file:bg-slate-100 file:px-2 file:py-1 file:text-sm file:font-medium file:text-slate-800"
              onChange={(event) => selectFile(event.target.files?.[0] ?? null)}
            />
            <p className="text-xs text-slate-600">PNG, JPEG, WebP, or GIF; maximum 5 MB.</p>
            {file && <p className="text-xs text-slate-700">Selected file: {file.name}</p>}
            {(fileError || validationError) && (
              <p role={fileError ? "alert" : "status"} className={`text-sm ${fileError ? "text-red-800" : "text-amber-700"}`}>
                {fileError || validationError}
              </p>
            )}
            {!validationError && null}
          </div>
          {previewUrl && (
            <div className="flex items-center gap-3 rounded-sm border border-slate-300 bg-slate-50 p-3">
              <img src={previewUrl} alt="Icon preview" className="size-14 rounded-sm border border-slate-200 bg-white object-contain p-1" />
              <span className="text-sm font-medium text-slate-900">{name || "Icon preview"}</span>
            </div>
          )}
          <p role="status" className="rounded-sm border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            Icon storage is not available yet. This preview will not be saved.
          </p>
          <div className="flex items-center justify-between gap-2 border-t border-slate-300 pt-3">
            <div>{icon && <Button type="button" variant="ghost" className="rounded-sm text-red-700" disabled title="Icon deletion is not available yet">Delete</Button>}</div>
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="rounded-sm border-slate-500 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="button" className="rounded-sm bg-blue-800 text-white" disabled title="Icon storage is not available yet">Save Icon</Button>
            </div>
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
          overlayClassName="!z-[2190] bg-black/60"
          className="manual-mpa-modal manual-mpa-dark !z-[2200] flex h-[82vh] w-[calc(100%-2rem)] max-w-5xl flex-col gap-0 overflow-hidden rounded-sm border border-slate-400 bg-white p-0 text-slate-900 shadow-2xl"
          onPointerDownOutside={(event) => {
            if (editorOpen || pendingDelete || hasOpenNestedModalPortal() || eventIsFromNestedModalPortal(event)) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (editorOpen || pendingDelete || hasOpenNestedModalPortal() || eventIsFromNestedModalPortal(event)) event.preventDefault();
          }}
        >
          <DialogHeader className="shrink-0 border-b border-slate-300 bg-slate-100 px-5 py-4 text-left sm:px-7">
            <div className="grid min-h-12 grid-cols-[minmax(0,1fr)_12rem] items-center gap-3">
              <div className="min-w-0 self-start">
                <DialogTitle className="text-lg font-bold text-slate-900">Icon Library</DialogTitle>
                <DialogDescription className="mt-1 text-sm text-slate-700">Reusable icons for permitted and prohibited activities.</DialogDescription>
              </div>
              {isAdmin && (
                <Button type="button" className="justify-self-center rounded-sm bg-blue-800 text-white hover:!bg-blue-900 hover:!text-white" onClick={() => {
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
                <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
                <Input aria-label="Search icon library" className="h-10 border-slate-400 bg-white pl-9 text-slate-900 placeholder:text-slate-500" placeholder="Search icon names" value={query} onChange={(event) => setQuery(event.target.value)} />
              </div>
              <Select value={filter} onValueChange={(value) => setFilter(value as IconCategoryFilter)}>
                <SelectTrigger aria-label="Filter icon library" className="manual-icon-library-filter-trigger h-10 border-slate-700 bg-slate-900 text-slate-100">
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
              {loadError && <p role="alert" className="py-8 text-center text-sm text-red-700">{loadError}</p>}
              {!loadError && filteredIcons.map((icon) => (
                <div key={icon.id} className="flex items-center justify-between gap-3 rounded-sm border border-slate-300 bg-white p-3">
                  <div className="flex min-w-0 items-center gap-3">
                    {icon.imageUrl
                      ? <img src={icon.imageUrl} alt="" className="size-12 rounded-sm border border-slate-200 bg-white object-contain p-1" />
                      : <div className="flex size-12 items-center justify-center rounded-sm border border-slate-300 bg-slate-100"><ImagePlus className="size-5 text-slate-500" /></div>}
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900">{icon.name}</p>
                      <p className="mt-0.5 text-xs text-slate-600">{icon.source === "bundled" ? "Bundled" : "Uploaded"}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-700">{icon.category}</span>
                    {isAdmin && (
                      <div className="flex items-center gap-1">
                        <Button type="button" variant="outline" size="sm" className="h-8 rounded-sm border-slate-400 bg-white text-slate-900" onClick={() => {
                          setEditingIcon(icon);
                          setEditorOpen(true);
                        }}>
                          <Pencil className="mr-1 size-3.5" />Edit
                        </Button>
                        <Button type="button" variant="ghost" size="sm" className="h-8 rounded-sm text-red-700" onClick={() => setPendingDelete(icon)}>
                          <ShieldAlert className="mr-1 size-3.5" />Delete
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {!loadError && filteredIcons.length === 0 && <p className="py-10 text-center text-sm text-slate-600">No icons match this filter.</p>}
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <IconEditor open={editorOpen} onOpenChange={setEditorOpen} icon={editingIcon} />
      <AlertDialog open={Boolean(pendingDelete)} onOpenChange={(nextOpen) => {
        if (!nextOpen) setPendingDelete(null);
      }}>
        <AlertDialogContent overlayClassName="!z-[2400] bg-black/60" className="manual-mpa-dark !z-[2410] border-slate-400 bg-white text-slate-900">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-slate-900">Delete icon?</AlertDialogTitle>
            <AlertDialogDescription className="text-slate-700">
              {pendingDelete?.source === "bundled"
                ? "Bundled system icons are protected and cannot be deleted."
                : "Icon deletion is unavailable until custom icon persistence is supported."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-slate-400 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900">Cancel</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
