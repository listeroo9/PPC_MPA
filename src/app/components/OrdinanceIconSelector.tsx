import { useEffect, useMemo, useState } from "react";
import type { UserRole } from "../contexts/AuthContext";
import {
  deleteCustomOrdinanceIcon,
  isOrdinanceIconInUse,
  loadOrdinanceIconLibrary,
  saveOrdinanceIcon,
  type OrdinanceIconCategory,
  type OrdinanceIconRecord,
} from "../lib/ordinanceIconLibrary";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";
import { Check, ImagePlus, Pencil, Plus, Search, ShieldAlert } from "lucide-react";
import { eventIsFromNestedModalPortal, hasOpenNestedModalPortal } from "../lib/nestedModalPortal";

const MAX_ICON_BYTES = 5 * 1024 * 1024;
const SUPPORTED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

type CategoryFilter = "all" | OrdinanceIconCategory;

interface IconSelectorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  category: OrdinanceIconCategory;
  selectedIconKey?: string;
  darkTheme?: boolean;
  role: UserRole;
  actorId?: string;
  onSelect: (icon: OrdinanceIconRecord) => void;
}

interface IconEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: UserRole;
  actorId?: string;
  icon?: OrdinanceIconRecord;
  onSaved: () => void;
}

function useIconRecords(open: boolean) {
  const [icons, setIcons] = useState<OrdinanceIconRecord[]>([]);
  const [refreshToken, setRefreshToken] = useState(0);
  const reload = () => setRefreshToken((token) => token + 1);

  useEffect(() => {
    if (!open) return;
    let active = true;
    let release: (() => void) | undefined;
    loadOrdinanceIconLibrary().then((result) => {
      release = result.release;
      if (active) setIcons(result.icons);
      else release();
    }).catch(() => {
      if (active) setIcons([]);
    });
    return () => {
      active = false;
      release?.();
    };
  }, [open, refreshToken]);

  return { icons, reload };
}

function validateImage(file: File): string | undefined {
  if (!SUPPORTED_IMAGE_TYPES.has(file.type)) return "Choose a PNG, JPEG, WebP, or GIF image.";
  if (file.size > MAX_ICON_BYTES) return "Icon images must be 5 MB or smaller.";
  if (file.size === 0) return "Choose a non-empty image file.";
  return undefined;
}

function IconEditor({ open, onOpenChange, role, actorId, icon, onSaved }: IconEditorProps) {
  const [name, setName] = useState(icon?.name || "");
  const [category, setCategory] = useState<OrdinanceIconCategory>(icon?.category || "prohibited");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");
  const [deleteBlocked, setDeleteBlocked] = useState(false);
  const isAdmin = role === "admin";

  useEffect(() => {
    if (!open) return;
    setName(icon?.name || "");
    setCategory(icon?.category || "prohibited");
    setFile(null);
    setError("");
  }, [open, icon]);

  useEffect(() => {
    if (!file) {
      setPreviewUrl(icon?.imageUrl || "");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file, icon]);

  const save = async () => {
    if (!isAdmin) return;
    if (!name.trim()) {
      setError("Icon name is required.");
      return;
    }
    if (file) {
      const validation = validateImage(file);
      if (validation) {
        setError(validation);
        return;
      }
    } else if (!icon?.imageUrl && !icon?.imageBlob) {
      setError("Choose a valid icon image.");
      return;
    }

    setSaving(true);
    setError("");
    try {
      const timestamp = new Date().toISOString();
      const id = icon?.id || `custom:${crypto.randomUUID()}`;
      const record: OrdinanceIconRecord = {
        id,
        iconKey: icon?.iconKey || id,
        name: name.trim(),
        category,
        source: icon?.source || "custom",
        isActive: icon?.isActive ?? true,
        imageUrl: file ? undefined : icon?.imageUrl,
        imageBlob: file || icon?.imageBlob,
        createdBy: icon?.createdBy || actorId,
        createdAt: icon?.createdAt || timestamp,
        updatedAt: timestamp,
      };
      await saveOrdinanceIcon(record);
      onSaved();
      onOpenChange(false);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save this icon.");
    } finally {
      setSaving(false);
    }
  };

  const deleteIcon = async () => {
    if (!icon || !isAdmin) return;
    const used = await isOrdinanceIconInUse(icon.iconKey);
    if (used) {
      setDeleteBlocked(true);
      setError("This icon is currently in use by saved ordinance or activity records and cannot be deleted.");
      return;
    }
    if (icon.source === "bundled") {
      setDeleteBlocked(true);
      setError("Bundled system icons cannot be deleted from the library.");
      return;
    }
    await deleteCustomOrdinanceIcon(icon.id);
    onSaved();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent overlayClassName="!z-[2300] bg-black/60" className="manual-mpa-modal manual-mpa-dark !z-[2310] max-h-[84vh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-sm border border-slate-400 bg-white text-slate-900 shadow-2xl">
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="text-lg font-bold text-slate-900">{icon ? "Edit Icon" : "Add Icon"}</DialogTitle>
          <DialogDescription className="text-slate-700">Manage a reusable activity icon for ordinance entries.</DialogDescription>
        </DialogHeader>
        {!isAdmin ? <p className="text-sm text-slate-700">Only Admin users can manage the shared Icon Library.</p> : <div className="space-y-5 pt-1">
          <div className="space-y-2">
            <Label className="text-sm font-semibold text-slate-800">Icon Category</Label>
            <Tabs value={category} onValueChange={(value) => setCategory(value as OrdinanceIconCategory)}>
              <TabsList className="grid h-10 w-full grid-cols-2 gap-0 overflow-hidden rounded-sm border border-slate-700 bg-slate-900 p-0">
                <TabsTrigger value="allowed" className="h-full min-h-0 w-full rounded-none border-0 px-3 py-0 text-sm font-medium text-slate-300 hover:!bg-slate-700 hover:!text-white data-[state=active]:bg-blue-700 data-[state=active]:text-white data-[state=active]:hover:!bg-blue-700 data-[state=active]:hover:!text-white data-[state=active]:shadow-none">Allowed</TabsTrigger>
                <TabsTrigger value="prohibited" className="h-full min-h-0 w-full rounded-none border-0 px-3 py-0 text-sm font-medium text-slate-300 hover:!bg-slate-700 hover:!text-white data-[state=active]:bg-red-800 data-[state=active]:text-white data-[state=active]:hover:!bg-red-800 data-[state=active]:hover:!text-white data-[state=active]:shadow-none">Prohibited</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          <div className="space-y-2">
            <Label htmlFor="ordinance-icon-name" className="text-sm font-semibold text-slate-800">Icon Name</Label>
            <Input id="ordinance-icon-name" className="h-10 border-slate-400 bg-white text-slate-900 placeholder:text-slate-500 focus-visible:border-blue-700 focus-visible:ring-2 focus-visible:ring-blue-700/20" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ordinance-icon-file" className="text-sm font-semibold text-slate-800">Icon Image</Label>
            <Input id="ordinance-icon-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="h-10 border-slate-400 bg-white text-slate-900 file:mr-3 file:rounded-sm file:border-0 file:bg-slate-100 file:px-2 file:py-1 file:text-sm file:font-medium file:text-slate-800" onChange={(event) => { const next = event.target.files?.[0] || null; setFile(next); setError(next ? validateImage(next) || "" : ""); }} />
            <p className="text-xs text-slate-600">PNG, JPEG, WebP, or GIF; maximum 5 MB.</p>
          </div>
          {previewUrl && <div className="flex items-center gap-3 rounded-sm border border-slate-300 bg-slate-50 p-3"><img src={previewUrl} alt="Icon preview" className="size-14 rounded-sm border border-slate-200 bg-white object-contain p-1" /><span className="text-sm font-medium text-slate-900">{name || "Icon preview"}</span></div>}
          {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
          <div className="flex items-center justify-between gap-2 border-t border-slate-300 pt-3">
            <div>
              {icon && <Button type="button" variant="ghost" className="rounded-sm border border-transparent text-red-700 hover:!bg-red-50 hover:!text-red-700 disabled:border-slate-300 disabled:bg-slate-100 disabled:text-slate-400 disabled:hover:!bg-slate-100 disabled:hover:!text-slate-400" onClick={() => void deleteIcon()} disabled={!isAdmin}>Delete</Button>}
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="rounded-sm border-slate-500 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900 disabled:bg-slate-100 disabled:text-slate-400 disabled:hover:!bg-slate-100 disabled:hover:!text-slate-400" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="button" className="rounded-sm bg-blue-800 text-white hover:!bg-blue-900 hover:!text-white disabled:bg-blue-900 disabled:text-blue-100 disabled:hover:!bg-blue-900 disabled:hover:!text-blue-100" disabled={saving || !name.trim() || Boolean(file && validateImage(file))} onClick={() => void save()}>{saving ? "Saving..." : "Save Icon"}</Button>
            </div>
          </div>
        </div>}
      </DialogContent>
    </Dialog>
  );
}

function IconLibraryManager({ open, onOpenChange, role, actorId, onCatalogChanged }: { open: boolean; onOpenChange: (open: boolean) => void; role: UserRole; actorId?: string; onCatalogChanged: () => void }) {
  const { icons, reload } = useIconRecords(open);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CategoryFilter>("all");
  const [editingIcon, setEditingIcon] = useState<OrdinanceIconRecord | undefined>();
  const [editorOpen, setEditorOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<OrdinanceIconRecord | null>(null);
  const [deleteUsed, setDeleteUsed] = useState(false);
  const [notice, setNotice] = useState("");
  const isAdmin = role === "admin";

  const filteredIcons = useMemo(() => icons.filter((icon) => {
    const matchesSearch = icon.name.toLowerCase().includes(query.trim().toLowerCase());
    const matchesFilter = filter === "all" || icon.category.toLowerCase() === filter;
    return matchesSearch && matchesFilter;
  }), [icons, query, filter]);

  const beginDelete = async (icon: OrdinanceIconRecord) => {
    if (!isAdmin) return;
    setPendingDelete(icon);
    setDeleteUsed(await isOrdinanceIconInUse(icon.iconKey));
  };

  const confirmDelete = async () => {
    if (!isAdmin || !pendingDelete) return;
    if (deleteUsed) {
      setNotice("This icon is already in use and cannot be deleted.");
      setPendingDelete(null);
      return;
    }
    if (pendingDelete.source === "bundled") {
      setNotice("Bundled system icons cannot be deleted from the library.");
      setPendingDelete(null);
      return;
    }
    await deleteCustomOrdinanceIcon(pendingDelete.id);
    setNotice("Icon deleted.");
    setPendingDelete(null);
    reload();
    onCatalogChanged();
  };

  return <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName="!z-[2190] bg-black/60"
        className="manual-mpa-modal manual-mpa-dark !z-[2200] flex h-[82vh] w-[calc(100%-2rem)] max-w-5xl flex-col gap-0 overflow-hidden rounded-sm border border-slate-400 bg-white p-0 text-slate-900 shadow-2xl [&>button:last-child]:right-5 [&>button:last-child]:top-3"
        onPointerDownOutside={(event) => {
          if (hasOpenNestedModalPortal() || eventIsFromNestedModalPortal(event)) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (hasOpenNestedModalPortal() || eventIsFromNestedModalPortal(event)) event.preventDefault();
        }}
      >
        <DialogHeader className="relative shrink-0 border-b border-slate-300 bg-slate-100 px-5 py-4 pr-5 text-left sm:px-7 sm:pr-7">
          <div className="grid min-h-12 grid-cols-[minmax(0,1fr)_12rem] items-center gap-3">
            <div className="min-w-0 self-start">
              <DialogTitle className="text-lg font-bold text-slate-900">Icon Library</DialogTitle>
              <DialogDescription className="mt-1 text-sm text-slate-700">Reusable icons for permitted and prohibited activities.</DialogDescription>
            </div>
            {isAdmin && <Button type="button" className="justify-self-center rounded-sm bg-blue-800 text-white hover:!bg-blue-900 hover:!text-white disabled:bg-blue-900 disabled:text-blue-100 disabled:hover:!bg-blue-900 disabled:hover:!text-blue-100" onClick={() => { setEditingIcon(undefined); setEditorOpen(true); }}><Plus className="mr-2 size-4" />Add Icon</Button>}
          </div>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 sm:px-7">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
              <Input aria-label="Search icon library" className="h-10 border-slate-400 bg-white pl-9 text-slate-900 placeholder:text-slate-500" placeholder="Search icon names" value={query} onChange={(event) => setQuery(event.target.value)} />
            </div>
            <Select value={filter} onValueChange={(value) => setFilter(value as CategoryFilter)}>
              <SelectTrigger aria-label="Filter icon library" data-filter-value={filter} className="manual-icon-library-filter-trigger h-10 border-slate-700 bg-slate-900 text-slate-100 hover:!bg-slate-800 hover:!text-slate-100 focus-visible:border-sky-400 focus-visible:ring-2 focus-visible:ring-sky-400/30 data-[state=open]:border-sky-400"><SelectValue /></SelectTrigger>
              <SelectContent className="manual-mpa-select-content manual-icon-library-filter-content">
                <SelectItem data-filter-option="all" value="all">All</SelectItem>
                <SelectItem data-filter-option="allowed" value="allowed">Allowed</SelectItem>
                <SelectItem data-filter-option="prohibited" value="prohibited">Prohibited</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {notice && <p role="status" className="border border-blue-200 bg-blue-50 p-2 text-sm font-medium text-blue-950">{notice}</p>}
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
            {filteredIcons.map((icon) => (
              <div key={icon.id} className="flex items-center justify-between gap-3 rounded-sm border border-slate-300 bg-white p-3">
                <div className="flex min-w-0 items-center gap-3">
                  {icon.imageUrl ? <img src={icon.imageUrl} alt="" className="size-12 rounded-sm border border-slate-200 bg-white object-contain p-1" /> : <div className="flex size-12 items-center justify-center rounded-sm border border-slate-300 bg-slate-100"><ImagePlus className="size-5 text-slate-500" /></div>}
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">{icon.name}</p>
                    <p className="mt-0.5 text-xs text-slate-600">{icon.source === "bundled" ? "Bundled" : "Uploaded"}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-700">{icon.category}</span>
                  {isAdmin && <div className="flex items-center gap-1"><Button type="button" variant="outline" size="sm" className="h-8 rounded-sm border-slate-400 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900 disabled:bg-slate-100 disabled:text-slate-400 disabled:hover:!bg-slate-100 disabled:hover:!text-slate-400" onClick={() => { setEditingIcon(icon); setEditorOpen(true); }}><Pencil className="mr-1 size-3.5" />Edit</Button><Button type="button" variant="ghost" size="sm" className="h-8 rounded-sm text-red-700 hover:!bg-red-50 hover:!text-red-700 disabled:border-slate-300 disabled:bg-slate-100 disabled:text-slate-400 disabled:hover:!bg-slate-100 disabled:hover:!text-slate-400" onClick={() => void beginDelete(icon)}><ShieldAlert className="mr-1 size-3.5" />Delete</Button></div>}
                </div>
              </div>
            ))}
            {filteredIcons.length === 0 && <p className="py-10 text-center text-sm text-slate-600">No icons match this filter.</p>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
    <IconEditor open={editorOpen} onOpenChange={setEditorOpen} role={role} actorId={actorId} icon={editingIcon} onSaved={() => { reload(); onCatalogChanged(); }} />
    <AlertDialog open={Boolean(pendingDelete)} onOpenChange={(open) => { if (!open) setPendingDelete(null); }}>
      <AlertDialogContent className="manual-mpa-dark border-slate-400 bg-white text-slate-900">
        <AlertDialogHeader><AlertDialogTitle className="text-slate-900">{deleteUsed ? "Icon is in use" : "Delete icon?"}</AlertDialogTitle><AlertDialogDescription className="text-slate-700">{deleteUsed ? "This icon is already referenced by saved ordinance or activity records. It cannot be deleted while in use." : "This will permanently remove this icon from the library. Continue?"}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="border-slate-400 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900 disabled:bg-slate-100 disabled:text-slate-400">Cancel</AlertDialogCancel>
          {!deleteUsed && <AlertDialogAction className="bg-red-700 text-white hover:!bg-red-800 hover:!text-white disabled:bg-red-200 disabled:text-red-900" onClick={(event) => { event.preventDefault(); void confirmDelete(); }}>Yes, Delete</AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}

export function OrdinanceIconSelector({ open, onOpenChange, category, selectedIconKey, darkTheme = false, role, actorId, onSelect }: IconSelectorProps) {
  const { icons, reload } = useIconRecords(open);
  const [query, setQuery] = useState("");
  const [libraryOpen, setLibraryOpen] = useState(false);

  useEffect(() => {
    if (open) {
      setQuery("");
    }
  }, [open, category]);

  const categoryIcons = useMemo(
    () => icons.filter((icon) => icon.isActive && icon.category === category),
    [icons, category],
  );
  const filteredIcons = useMemo(
    () => categoryIcons.filter((icon) => icon.name.toLowerCase().includes(query.trim().toLowerCase())),
    [categoryIcons, query],
  );
  const title = category === "allowed" ? "Allowed Icons" : "Prohibited Icons";
  const emptyMessage = filteredIcons.length > 0
    ? null
    : category === "allowed"
      ? query.trim() ? "No matching allowed icons found." : "No allowed icons available."
      : query.trim() ? "No matching prohibited icons found." : "No prohibited icons available.";
  const canManage = role === "admin";

  return <>
    <Dialog open={open && !libraryOpen} onOpenChange={onOpenChange}>
      <DialogContent overlayClassName="!z-[2100] bg-black/60" className={`manual-mpa-modal ${darkTheme ? "manual-mpa-dark" : ""} !z-[2110] flex max-h-[78vh] w-[calc(100%-2rem)] max-w-2xl flex-col gap-0 overflow-hidden rounded-sm border border-slate-400 bg-white p-0 text-slate-900 shadow-2xl`}>
        <DialogHeader className="shrink-0 border-b border-slate-300 bg-slate-100 px-5 py-4 pr-14 text-left sm:px-7 sm:pr-16">
          <div className="flex flex-col items-start gap-3 sm:grid sm:grid-cols-2 sm:items-center sm:gap-3">
            <div className="min-w-0">
              <DialogTitle className="text-lg font-bold text-slate-900">{title}</DialogTitle>
              <DialogDescription className="mt-1 text-sm text-slate-700">Choose an icon for this ordinance activity.</DialogDescription>
            </div>
            {canManage && <div className="flex w-full justify-center pr-10">
              <Button type="button" className="shrink-0 rounded-sm bg-blue-800 text-white hover:!bg-blue-900 hover:!text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 disabled:bg-blue-900 disabled:text-blue-100 disabled:hover:!bg-blue-900 disabled:hover:!text-blue-100" onClick={() => setLibraryOpen(true)}>Icon Library</Button>
            </div>}
          </div>
        </DialogHeader>
        <div className="min-h-0 space-y-3 overflow-y-auto bg-white p-4 sm:p-5">
          <div className="flex">
            <div className="relative h-10 flex-1">
              <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${darkTheme ? "text-slate-400" : "text-slate-500"}`} />
              <Input aria-label="Search icon names" className={`h-10 w-full pl-9 ${darkTheme ? "border-slate-400 bg-white text-slate-900 placeholder:text-slate-500 focus-visible:border-blue-700 focus-visible:ring-blue-700/20" : "border-slate-400 bg-white text-slate-900 placeholder:text-slate-500"}`} placeholder="Search icon names" value={query} onChange={(event) => setQuery(event.target.value)} />
            </div>
          </div>
          <div className="space-y-2">
            {filteredIcons.map((icon) => {
              const selected = icon.iconKey === selectedIconKey;
              return <button type="button" key={icon.id} onClick={() => { onSelect(icon); onOpenChange(false); }} className={`flex w-full items-center gap-3 rounded-sm border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 ${darkTheme ? "focus-visible:ring-sky-400" : "focus-visible:ring-blue-700"} ${selected ? darkTheme ? "border-sky-500 bg-sky-950 ring-1 ring-sky-500" : "border-blue-800 bg-blue-50 ring-1 ring-blue-700" : darkTheme ? "border-slate-300 bg-white hover:bg-slate-50" : "border-slate-300 bg-white hover:bg-slate-50"}`}>
                {icon.imageUrl ? <img src={icon.imageUrl} alt="" className="size-12 shrink-0 rounded-sm border border-slate-200 bg-white object-contain p-1" /> : <div className="flex size-12 shrink-0 items-center justify-center rounded-sm border border-slate-300 bg-slate-100"><ImagePlus className="size-5 text-slate-500" /></div>}
                <span className="min-w-0 flex-1"><span className={`block truncate text-sm font-semibold ${darkTheme ? "text-slate-100" : "text-slate-900"}`}>{icon.name}</span><span className={`block text-xs capitalize ${darkTheme ? "text-slate-400" : "text-slate-600"}`}>{icon.category}</span></span>
                {selected && <Check aria-label="Selected" className={`size-5 shrink-0 ${darkTheme ? "text-sky-300" : "text-blue-800"}`} />}
              </button>;
            })}
            {emptyMessage && <p className={`py-8 text-center text-sm ${darkTheme ? "text-slate-400" : "text-slate-600"}`}>{emptyMessage}</p>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
    <IconLibraryManager open={libraryOpen} onOpenChange={setLibraryOpen} role={role} actorId={actorId} onCatalogChanged={reload} />
  </>;
}
