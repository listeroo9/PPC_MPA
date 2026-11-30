import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  createActivityIcon,
  deleteActivityIcon,
  getActivityIconUsage,
  setActivityIconActive,
  updateActivityIcon,
  type ActivityIconDto,
  type ActivityIconUsage,
} from "../api/activityIcons";
import { ApiError, getApiErrorMessage } from "../api/errors";
import { useActivityIcons } from "../hooks/useActivityIcons";
import { blobToBase64, IconImageError, prepareIconImage, type PreparedIconImage } from "../lib/iconImage";
import type { OrdinanceIconCategory, OrdinanceIconRecord } from "../lib/ordinanceIconLibrary";
import { ICON_NAME_MAX_LENGTH, ICON_SOURCE_TYPES } from "../lib/ordinanceIconValidation";
import { eventIsFromNestedModalPortal, hasOpenNestedModalPortal } from "../lib/nestedModalPortal";
import { Archive, ArchiveRestore, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";
import { InlineAlert } from "./ds/InlineAlert";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";

// The Library marks itself as a nested layer (so the dialog beneath it ignores presses), so its own guards must skip its own content.
const LIBRARY_CONTENT = "[data-icon-library-content]";

type IconFilter = "all" | OrdinanceIconCategory | "archived";

interface OrdinanceIconLibraryManagerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const isGone = (error: unknown) => error instanceof ApiError && error.status === 404;
/** The library no longer is what this screen shows: fetch it again after reporting. */
const isStale = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.status === 409);
const failureMessage = (error: unknown) => isGone(error) ? "This icon no longer exists. Another administrator may have deleted it." : getApiErrorMessage(error);

function usageText(usage: ActivityIconUsage): string {
  const parts = [
    usage.rules > 0 ? `${usage.rules} ordinance rule${usage.rules === 1 ? "" : "s"}` : "",
    usage.pendingProposals > 0 ? `${usage.pendingProposals} pending proposal${usage.pendingProposals === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return parts.join(" and ");
}

const isUsed = (usage: ActivityIconUsage | null) => usage !== null && usage.rules + usage.pendingProposals > 0;

/** How many rules and pending proposals use an icon; null until known (or if it could not be checked: the server decides anyway). */
function useIconUsage(id: string | undefined) {
  const [result, setResult] = useState<{ id: string; usage: ActivityIconUsage | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!id) { setResult(null); return; }
    let active = true;
    setResult(null);
    getActivityIconUsage(id).then(
      (usage) => { if (active) setResult({ id, usage, error: null }); },
      (error: unknown) => { if (active) setResult({ id, usage: null, error: failureMessage(error) }); },
    );
    return () => { active = false; };
  }, [id]);
  const current = result && result.id === id ? result : null;
  return { usage: current?.usage ?? null, error: current?.error ?? null, checking: Boolean(id) && !current };
}

interface IconEditorProps {
  open: boolean;
  icon?: OrdinanceIconRecord;
  onOpenChange: (open: boolean) => void;
  onSaved: (icon: ActivityIconDto, created: boolean) => void;
  onStale: () => void;
}

function IconEditor({ open, icon, onOpenChange, onSaved, onStale }: IconEditorProps) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState<OrdinanceIconCategory | "">("");
  const [image, setImage] = useState<PreparedIconImage | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [imageError, setImageError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");
  const selection = useRef(0);
  const errorRef = useRef<HTMLDivElement>(null);
  const { usage } = useIconUsage(open ? icon?.id : undefined);
  const categoryLocked = isUsed(usage);

  useEffect(() => {
    selection.current += 1; // abandons an image still being prepared for an earlier opening
    if (!open) { setImage(null); return; }
    setName(icon?.name ?? "");
    setCategory(icon?.category ?? "");
    setImage(null);
    setPreparing(false);
    setImageError("");
    setError("");
  }, [icon, open]);

  useEffect(() => {
    if (!image) {
      setPreviewUrl(icon?.imageUrl ?? "");
      return;
    }
    const url = URL.createObjectURL(image.blob);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [image, icon]);

  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);

  const selectFile = async (file: File | null) => {
    const token = ++selection.current;
    setImage(null);
    setImageError("");
    setError("");
    setPreparing(Boolean(file));
    if (!file) return;
    try {
      const prepared = await prepareIconImage(file);
      if (token === selection.current) { setImage(prepared); setPreparing(false); }
    } catch (problem) {
      if (token === selection.current) setImageError(problem instanceof IconImageError ? problem.message : "The image could not be prepared. Choose another file.");
    } finally {
      if (token === selection.current) setPreparing(false);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation(); // React events cross portals: never submit the record form this dialog was opened from
    if (saving || preparing) return;
    setError("");
    if (!category) { setError("Select an icon category."); return; }
    if (!name.trim()) { setError("Icon name is required."); return; }
    if (!icon && !image) { setError(imageError ? "Choose a different icon image." : "Choose an icon image."); return; }
    setSaving(true);
    try {
      const saved = icon
        ? await updateActivityIcon(icon.id, { name: name.trim(), ...(category !== icon.category ? { category } : {}) })
        : await createActivityIcon({ name: name.trim(), category, imageBase64: await blobToBase64(image!.blob) });
      onSaved(saved, !icon);
      onOpenChange(false);
    } catch (problem) {
      setError(failureMessage(problem));
      if (isStale(problem)) onStale();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent
        data-modal-nested-content="true"
        overlayClassName="!z-[2300] bg-surface"
        className="manual-mpa-modal manual-mpa-dark !z-[2310] max-h-[84dvh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-sm border border-line-strong bg-surface text-fg shadow-2xl"
      >
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="text-lg font-bold text-fg">{icon ? "Edit Icon" : "Add Icon"}</DialogTitle>
          <DialogDescription className="text-fg-secondary">Manage a reusable activity icon for ordinance entries.</DialogDescription>
        </DialogHeader>
        <form className="space-y-5 pt-1" onSubmit={(event) => void save(event)} noValidate aria-busy={saving}>
          {!icon && (
            <InlineAlert tone="info">
              <p>Icon images may be publicly visible. Do not upload confidential images.</p>
            </InlineAlert>
          )}
          {error && <div ref={errorRef} tabIndex={-1} className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-brand"><InlineAlert tone="danger" role="alert"><p>{error}</p></InlineAlert></div>}
          <div className="space-y-2">
            {/* These tabs choose a value and have no panels, so the trigger must not point `aria-controls` at a panel that does not exist (axe: aria-valid-attr-value). */}
            {/* A <label> cannot carry aria-required (axe: aria-allowed-attr). The group is named by this label, and the requirement is spoken as part of that name. */}
            <Label id="ordinance-icon-category-label" className="text-sm font-semibold text-fg">Icon Category<span aria-hidden="true" className="ml-0.5 text-danger">*</span><span className="sr-only"> (required)</span></Label>
            <Tabs value={category} onValueChange={(value) => setCategory(value as OrdinanceIconCategory)}>
              <TabsList aria-labelledby="ordinance-icon-category-label" className="grid h-10 w-full grid-cols-2 gap-0 overflow-hidden rounded-sm border border-line-strong bg-surface p-0">
                <TabsTrigger value="allowed" disabled={categoryLocked} aria-controls={undefined} className="h-full min-h-0 w-full rounded-none border-0 px-3 py-0 text-sm font-medium text-fg-secondary data-[state=inactive]:hover:!bg-surface-raised data-[state=inactive]:hover:!text-fg data-[state=active]:bg-brand data-[state=active]:text-brand-fg data-[state=active]:hover:!bg-brand data-[state=active]:hover:!text-brand-fg data-[state=active]:shadow-none">Allowed</TabsTrigger>
                <TabsTrigger value="prohibited" disabled={categoryLocked} aria-controls={undefined} className="h-full min-h-0 w-full rounded-none border-0 px-3 py-0 text-sm font-medium text-fg-secondary hover:!bg-surface hover:!text-fg data-[state=active]:bg-danger-bg data-[state=active]:text-fg data-[state=active]:hover:!bg-danger-bg data-[state=active]:hover:!text-fg data-[state=active]:shadow-none">Prohibited</TabsTrigger>
              </TabsList>
            </Tabs>
            {categoryLocked && usage && <p className="text-xs text-fg-secondary">The category cannot change while this icon is used by {usageText(usage)}.</p>}
          </div>
          <div className="space-y-2">
            <Label htmlFor="ordinance-icon-name" className="text-sm font-semibold text-fg">Icon Name<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
            <Input
              id="ordinance-icon-name"
              className="h-10 border-line-strong bg-surface text-fg placeholder:text-fg-muted focus-visible:border-info-line focus-visible:ring-2 focus-visible:ring-info-line"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={ICON_NAME_MAX_LENGTH}
              required
            />
          </div>
          {icon
            ? <p className="text-xs text-fg-secondary">A saved image cannot be replaced. To use another image, add a new icon and archive this one.</p>
            : (
              <div className="space-y-2">
                <Label htmlFor="ordinance-icon-file" className="text-sm font-semibold text-fg">Icon Image<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
                <Input
                  id="ordinance-icon-file"
                  type="file"
                  accept={ICON_SOURCE_TYPES.join(",")}
                  required
                  aria-describedby="ordinance-icon-file-help"
                  aria-invalid={imageError ? true : undefined}
                  className="h-10 border-line-strong bg-surface text-fg file:mr-3 file:rounded-sm file:border-0 file:bg-surface-raised file:px-2 file:py-1 file:text-sm file:font-medium file:text-fg"
                  onChange={(event) => void selectFile(event.target.files?.[0] ?? null)}
                />
                <p id="ordinance-icon-file-help" className="text-xs text-fg-secondary">PNG, JPEG, or WebP; maximum 5 MB. Saved as a PNG of at most 256 × 256 pixels, without stretching or cropping.</p>
                {preparing && <p role="status" className="text-xs text-fg-secondary">Preparing image…</p>}
                {imageError && <p role="alert" className="text-sm text-danger">{imageError}</p>}
              </div>
            )}
          {previewUrl && (
            <div className="flex items-center gap-3 rounded-sm border border-line bg-surface-raised p-3">
              <img src={previewUrl} alt="Icon preview" className="size-14 rounded-sm border border-line bg-surface object-contain p-1" />
              <span className="min-w-0 break-words text-sm font-medium text-fg">{name || "Icon preview"}{image && <span className="block text-xs font-normal text-fg-secondary">{image.width} × {image.height} pixels</span>}</span>
            </div>
          )}
          <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
            <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving || preparing}>{saving ? "Saving…" : "Save Icon"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function OrdinanceIconLibraryManager({ open, onOpenChange }: OrdinanceIconLibraryManagerProps) {
  const { icons, ready, loading, error, reload, saved, removed } = useActivityIcons({ load: open });
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<IconFilter>("all");
  const [editingIcon, setEditingIcon] = useState<OrdinanceIconRecord | undefined>();
  const [editorOpen, setEditorOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<OrdinanceIconRecord | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const deletion = useIconUsage(pendingDelete?.id);
  const addButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) { setActionError(""); setQuery(""); setFilter("all"); }
  }, [open]);

  const filteredIcons = useMemo(() => icons.filter((icon) =>
    icon.name.toLowerCase().includes(query.trim().toLowerCase())
    && (filter === "archived" ? !icon.isActive : filter === "all" || icon.category === filter),
  ), [filter, icons, query]);

  const refreshAfter = (problem: unknown) => { if (isStale(problem)) void reload(); };

  const setActive = async (icon: OrdinanceIconRecord, active: boolean) => {
    if (busyId) return;
    setBusyId(icon.id);
    setActionError("");
    try {
      saved(await setActivityIconActive(icon.id, active));
      toast.success(active ? `${icon.name} was restored.` : `${icon.name} was archived. Existing rules keep showing it.`);
    } catch (problem) {
      setActionError(failureMessage(problem));
      refreshAfter(problem);
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete || busyId) return;
    const icon = pendingDelete;
    setBusyId(icon.id);
    setDeleteError("");
    try {
      await deleteActivityIcon(icon.id);
      removed(icon.id);
      setPendingDelete(null);
      toast.success(`${icon.name} was deleted.`);
      window.requestAnimationFrame(() => addButton.current?.focus()); // the row and its buttons are gone
    } catch (problem) {
      if (isGone(problem)) {
        removed(icon.id);
        setPendingDelete(null);
        setActionError(failureMessage(problem));
      } else {
        setDeleteError(failureMessage(problem));
      }
      refreshAfter(problem);
    } finally {
      setBusyId(null);
    }
  };

  const deletable = !deletion.checking && !deletion.error && !isUsed(deletion.usage);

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
            <div className="flex min-h-12 flex-wrap items-center justify-between gap-3 pr-10">
              <div className="min-w-0 self-start">
                <DialogTitle className="text-lg font-bold text-fg">Icon Library</DialogTitle>
                <DialogDescription className="mt-1 text-sm text-fg-secondary">Reusable icons for permitted and prohibited activities.</DialogDescription>
              </div>
              <Button ref={addButton} type="button" disabled={!ready} className="rounded-sm bg-info-bg text-fg hover:!bg-info-bg hover:!text-fg" onClick={() => {
                setEditingIcon(undefined);
                setEditorOpen(true);
              }}>
                <Plus className="mr-2 size-4" />Add Icon
              </Button>
            </div>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 sm:px-7">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
                <Input aria-label="Search icon library" className="h-10 border-line-strong bg-surface pl-9 text-fg placeholder:text-fg-muted" placeholder="Search icon names" value={query} onChange={(event) => setQuery(event.target.value)} />
              </div>
              <Select value={filter} onValueChange={(value) => setFilter(value as IconFilter)}>
                <SelectTrigger aria-label="Filter icon library" className="manual-icon-library-filter-trigger h-10 border-line-strong bg-surface text-fg">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="manual-mpa-select-content manual-icon-library-filter-content">
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="allowed">Allowed</SelectItem>
                  <SelectItem value="prohibited">Prohibited</SelectItem>
                  <SelectItem value="archived">Archived</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {error && (
              <InlineAlert tone="warning" role="alert">
                <p>{ready ? "The icon list could not be refreshed." : "Custom icons could not be loaded. Built-in icons are still available."} {error}</p>
                <Button type="button" size="sm" variant="secondary" className="mt-2" disabled={loading} onClick={() => void reload()}>Try again</Button>
              </InlineAlert>
            )}
            {actionError && <InlineAlert tone="danger" role="alert"><p>{actionError}</p></InlineAlert>}
            {!ready && loading && <p role="status" className="text-sm text-fg-secondary">Loading custom icons…</p>}
            <ul className="space-y-2 sm:min-h-0 sm:flex-1 sm:overflow-y-auto" aria-label="Icons">
              {filteredIcons.map((icon) => (
                <li key={icon.id} className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-line bg-surface p-3">
                  <div className="flex min-w-0 flex-1 basis-56 items-center gap-3">
                    <img src={icon.imageUrl} alt="" className="size-12 shrink-0 rounded-sm border border-line bg-surface object-contain p-1" />
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold text-fg">{icon.name}</p>
                      <p className="mt-0.5 text-xs text-fg-secondary">{icon.source === "bundled" ? "Bundled" : "Uploaded"}{icon.isActive ? "" : " · archived"}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full border border-line bg-surface-raised px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-fg-secondary">{icon.category}</span>
                    {icon.source === "custom" && (
                      <div className="flex flex-wrap items-center gap-1">
                        <Button type="button" variant="secondary" size="sm" aria-label={`Edit icon ${icon.name}`} disabled={busyId !== null} onClick={() => {
                          setEditingIcon(icon);
                          setEditorOpen(true);
                        }}>
                          <Pencil aria-hidden="true" />Edit
                        </Button>
                        {/* One button for both states, so keyboard focus stays on it after the change. */}
                        <Button type="button" variant="secondary" size="sm" aria-label={`${icon.isActive ? "Archive" : "Restore"} icon ${icon.name}`} aria-disabled={busyId !== null || undefined} onClick={() => void setActive(icon, !icon.isActive)}>
                          {icon.isActive ? <Archive aria-hidden="true" /> : <ArchiveRestore aria-hidden="true" />}{icon.isActive ? "Archive" : "Restore"}
                        </Button>
                        {/* Delete only opens the confirmation (the confirmation owns the destructive treatment), so it is a secondary action with a trash icon and a verb. */}
                        <Button type="button" variant="secondary" size="sm" aria-label={`Delete icon ${icon.name}`} disabled={busyId !== null} onClick={() => { setDeleteError(""); setPendingDelete(icon); }}>
                          <Trash2 aria-hidden="true" />Delete
                        </Button>
                      </div>
                    )}
                  </div>
                </li>
              ))}
              {filteredIcons.length === 0 && <li className="py-10 text-center text-sm text-fg-secondary">No icons match this filter.</li>}
            </ul>
          </div>
        </DialogContent>
      </Dialog>
      <IconEditor
        open={editorOpen}
        onOpenChange={setEditorOpen}
        icon={editingIcon}
        onStale={() => void reload()}
        onSaved={(icon, created) => {
          saved(icon);
          setActionError("");
          toast.success(created ? `${icon.name} was added to the icon library.` : `${icon.name} was updated.`);
        }}
      />
      <AlertDialog open={Boolean(pendingDelete)} onOpenChange={(nextOpen) => {
        if (!nextOpen && !busyId) setPendingDelete(null);
      }}>
        <AlertDialogContent overlayClassName="!z-[2400] bg-surface" className="manual-mpa-dark !z-[2410] border-line-strong bg-surface text-fg">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-fg">Delete icon?</AlertDialogTitle>
            <AlertDialogDescription className="text-fg-secondary">
              {deletion.checking
                ? "Checking where this icon is used…"
                : deletion.error
                  ? deletion.error
                  : isUsed(deletion.usage) && deletion.usage
                    ? `${pendingDelete?.name} cannot be deleted because it is used by ${usageText(deletion.usage)}. ${pendingDelete?.isActive ? "Archive it instead: existing rules keep showing it, and it can no longer be selected." : "It is already archived."}`
                    : `${pendingDelete?.name} will be permanently deleted. It is not used by any rule or pending proposal. This cannot be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && <InlineAlert tone="danger" role="alert"><p>{deleteError}</p></InlineAlert>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busyId !== null}>Cancel</AlertDialogCancel>
            {deletable && (
              <AlertDialogAction
                disabled={busyId !== null}
                className="bg-danger-solid text-danger-solid-fg hover:!bg-danger-solid/90 hover:!text-danger-solid-fg"
                onClick={(event) => { event.preventDefault(); void confirmDelete(); }}
              >
                {busyId ? "Deleting…" : "Delete icon"}
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
